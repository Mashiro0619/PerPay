import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { listSearch } from "../database/list-query.ts";
import { lastStatement, statementFor } from "../database/statement.ts";
import { siteClientIdSchema } from "../sites/model.ts";
import { accountGenerationKeysSql, identityStatement, readPaymentHistories } from "./payment-identity.ts";
import { otherSiteLedgerEvidenceSql } from "../sites/admin-scope.ts";
import { MANUAL_LEDGER_STATES_SQL, manualLedgerEligibilitySql, manualOrderEligibilitySql } from "./manual-eligibility.ts";
import {
  ListQueryError,
  normalizeKeyword,
  type ListPosition,
} from "../shared/list-query.ts";

export type ManualCandidateKind = "orders" | "ledger-entries";
export interface ManualCandidateQuery {
  readonly contextId: string | null;
  readonly q: string;
  readonly view: "recommended" | "all";
  readonly limit: number;
  readonly position: ListPosition | null;
  /** Optional website scope used to filter ledger evidence before pagination. */
  readonly siteClientId?: string;
}
export interface ManualRecommendation {
  readonly orderVersion: number;
  readonly orderPaymentStatus: "UNPAID" | "DISPUTED";
  readonly ledgerMatchCount: number;
  readonly previousRefundOrderIds: readonly string[];
  readonly amountMatch: boolean;
  readonly timeWindowOverlap: boolean;
  readonly timeDistanceMilliseconds: number;
}
export interface ManualCandidatePage<T> {
  readonly items: readonly {
    readonly record: T;
    readonly recommendation: ManualRecommendation | null;
  }[];
  readonly nextPosition: ListPosition | null;
}
interface CandidateRow {
  id: string;
  order_version: number | bigint;
  payment_status: "UNPAID" | "DISPUTED";
  record_time: number | bigint;
  amount_match: number | bigint;
  overlaps: number | bigint;
  distance: number | bigint;
}

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// Recommendations already overlap. Keep the two legacy zero fields in the
// opaque cursor, and bind the same time/ID boundary in both reads.
function pageBoundary(position: ListPosition | null): SQLInputValue[] {
  if (!position) return [];
  const [priority, time, id] = position.keys;
  if (
    position.value !== 0 || position.keys.length !== 3 || priority !== "0" ||
    !time || !/^(0|[1-9][0-9]*)$/.test(time) || !Number.isSafeInteger(Number(time)) ||
    !id || !uuid.test(id)
  ) throw new ListQueryError("可能匹配的记录分页游标无效");
  return [Number(time), id];
}

function keywordAmount(q: string): number | null {
  if (!/^\d+(?:\.\d{1,2})?$/.test(q)) return null;
  const [whole, fraction = ""] = q.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(cents) && cents > 0 && cents <= 999_999_999_999
    ? cents
    : null;
}

// Resolve the fixed side first, so the page can use one account's time index.
// Probe dense same-price order histories in descending time order.
const receiptContext = identityStatement(db => `
  SELECT (SELECT json_group_array(provider_account_key) FROM (${accountGenerationKeysSql(db, "entry")})) AS providers,
         ${manualLedgerEligibilitySql(db, "entry")} AS eligible,
         CASE WHEN $probe > 0 AND EXISTS (
           SELECT 1 FROM payment_orders WHERE payable_amount_cents = entry.amount_cents LIMIT 1 OFFSET $probe
         ) THEN entry.occurred_at + entry.occurred_at_precision_ms END AS receipt_end
    FROM ledger_entries entry WHERE entry.ledger_entry_id = ?
`);

const orderContext = identityStatement(db => `
  SELECT (SELECT json_group_array(provider_account_key) FROM (
    ${accountGenerationKeysSql(db, "profile_provider")}
  )) AS providers
    FROM payment_orders o JOIN collection_profile_provider_accounts profile_provider
      ON profile_provider.profile_id = o.collection_profile_id
   WHERE o.order_id = ?
`);

const denseLedger = statementFor(`
  SELECT 1 FROM ledger_entries
   WHERE state IN ${MANUAL_LEDGER_STATES_SQL} LIMIT 1 OFFSET ?
`);

// Use the same coarse amount and time range in the index probe and the full
// query. Exact eligibility still depends on the occupied slot below.
const nearOrder = `l.amount_cents = o.payable_amount_cents
  AND l.occurred_at > o.eligible_from - 1000 AND l.occurred_at < o.expires_at`;
const start = "max(o.eligible_from, s.occupied_from)";
const end = "min(o.expires_at, coalesce(s.released_at, o.expires_at))";
const receiptEnd = "(l.occurred_at + l.occurred_at_precision_ms)";
const validWindow = `${start} < ${end}`;
const overlaps = `${validWindow} AND ${receiptEnd} > ${start} AND l.occurred_at < ${end}`;

// Touching intervals have zero distance but do not overlap. Missing or empty
// slots use the distance to order creation in the unfiltered view.
const comparison = `
  (o.payable_amount_cents = l.amount_cents) AS amount_match,
  CASE WHEN ${overlaps} THEN 1 ELSE 0 END AS overlaps,
  CASE WHEN ${validWindow}
       THEN max(0, ${start} - ${receiptEnd}, l.occurred_at - ${end})
       ELSE abs(l.occurred_at - o.created_at) END AS distance`;

// A bounded read and its full fallback can both recur on the next page.
const probeQuery = lastStatement();
const pageQuery = lastStatement();

/** Read-only discovery, not automatic matching. Eligibility is rechecked by settleManually's transaction. */
export function readManualCandidates(
  connection: DatabaseSync,
  kind: ManualCandidateKind,
  query: ManualCandidateQuery,
) {
  const q = normalizeKeyword(query.q);
  const recommended = query.view === "recommended";
  const orders = kind === "orders";
  const { contextId, siteClientId } = query;
  const paired = contextId !== null;
  if (
    !Number.isInteger(query.limit) ||
    query.limit < 1 ||
    query.limit > 100 ||
    !["recommended", "all"].includes(query.view) ||
    (paired ? !uuid.test(contextId) : !orders || recommended) ||
    (siteClientId !== undefined && (orders || !siteClientIdSchema.safeParse(siteClientId).success))
  ) {
    throw new ListQueryError("人工关联可能匹配的记录查询无效");
  }
  // Site-scoped pages discard other sites' evidence before grouping.
  const probeSize = Math.max(64, query.limit + 1) * (siteClientId === undefined ? 1 : 2);
  let probe: SQLInputValue[] | undefined;
  let groupCopies = false;
  const predicates = [manualOrderEligibilitySql("o")];
  const parameters: SQLInputValue[] = [];
  let joins = "";
  if (paired) {
    joins = `
      JOIN ledger_entries l ON ${orders ? "l.ledger_entry_id" : "o.order_id"} = ?
      LEFT JOIN amount_slots s INDEXED BY amount_slots_order_interval_idx ON s.order_id = o.order_id`;
    parameters.push(contextId);
    if (orders) {
      const receipt = receiptContext(connection).get({ $probe: recommended ? probeSize : 0 }, contextId);
      if (!receipt) return null;
      if (!receipt.eligible) return { selections: [], nextPosition: null };
      if (receipt.receipt_end != null) probe = [receipt.receipt_end];
      predicates.push(`o.collection_profile_id IN (
        SELECT profile_id FROM collection_profile_provider_accounts
         WHERE provider_account_key IN (SELECT value FROM json_each(?)))`);
      parameters.push(receipt.providers!);
    } else {
      const order = orderContext(connection).get(contextId);
      if (!order) return null;
      // Use the account's time index for one source. Across generations,
      // collapse copies only after search so a specific entry stays findable.
      const providers = JSON.parse(String(order.providers)) as string[];
      groupCopies = providers.length > 1;
      // Small histories cost less to group directly. A keyword can pick an
      // older copy by ID, so never limit that search to a recent prefix.
      if (groupCopies && !q && denseLedger(connection).get(4 * probeSize)) {
        probe = [contextId, order.providers!];
      }
      predicates.push(groupCopies ? "l.provider_account_key IN (SELECT value FROM json_each(?))" : "l.provider_account_key = ?");
      parameters.push(groupCopies ? order.providers! : providers[0]!);
      predicates.push(manualLedgerEligibilitySql(connection, "l"));
    }
    if (recommended) predicates.push(nearOrder, overlaps);
    predicates.push("l.currency = o.currency");
    if (siteClientId !== undefined) {
      // Site-scoped discovery must apply the same evidence boundary as
      // assertSiteLedger before keyset pagination, otherwise a page can be
      // filled by hidden records and return no usable candidates.
      predicates.push("NOT " + otherSiteLedgerEvidenceSql(connection, "l"));
      parameters.push(siteClientId);
    }
  }
  const search = listSearch(
    orders
      ? ["o.order_id", "o.merchant_order_no", "o.product_name"]
      : [
          "l.ledger_entry_id",
          "l.external_event_id",
          "l.alipay_order_no",
          "l.merchant_order_no",
          "l.trans_memo",
          "l.other_account",
        ],
    q,
  );
  if (search.where) {
    const amount = keywordAmount(q);
    const cents = orders ? "o.payable_amount_cents" : "l.amount_cents";
    predicates.push(amount === null ? search.where : `(${search.where} OR ${cents} = ?)`);
    parameters.push(...search.parameters);
    if (amount !== null) parameters.push(amount);
  }
  const facts = !paired
    ? "0 AS amount_match, 0 AS overlaps, 0 AS distance"
    : recommended ? "1 AS amount_match, 1 AS overlaps, 0 AS distance" : comparison;

  const id = orders ? "o.order_id" : groupCopies ? "min(l.ledger_entry_id)" : "l.ledger_entry_id";
  const time = orders ? "o.created_at" : "l.occurred_at";
  const boundary = pageBoundary(query.position);
  const seek = boundary.length ? `(${time}, ${id}) < (?, ?)` : "";
  if (seek && !groupCopies) predicates.push(seek);
  const where = predicates.join(" AND ");

  function select(probeParameters?: SQLInputValue[]) {
    const statement = probeParameters ? probeQuery : pageQuery;
    const prefix = probeParameters ? [...probeParameters, ...boundary, probeSize] : [];
    // Order creation is eligibility start. Later orders cannot overlap this receipt.
    const source = probeParameters && orders ? `(SELECT * FROM payment_orders WHERE created_at < ?
      ${boundary.length ? "AND (created_at, order_id) < (?, ?)" : ""}
      ORDER BY created_at DESC, order_id DESC LIMIT ?)` : "payment_orders";
    // Include every copy of each recent event before applying the canonical ID rule.
    // Only count a group if its chosen representative is itself inside the prefix.
    const recent = probeParameters && groupCopies;
    const scope = recent ? `WITH recent AS MATERIALIZED (
      SELECT l.ledger_entry_id, l.external_event_id
        FROM payment_orders o JOIN ledger_entries l ON o.order_id = ?
       WHERE l.provider_account_key IN (SELECT value FROM json_each(?))
         AND l.state IN ${MANUAL_LEDGER_STATES_SQL} AND l.direction = 'CREDIT'
         ${recommended ? "AND " + nearOrder : ""}
         ${boundary.length ? "AND (l.occurred_at, l.ledger_entry_id) < (?, ?)" : ""}
       ORDER BY l.occurred_at DESC, l.ledger_entry_id DESC LIMIT ?
    )` : "";
    const having = recent ? "min(l.ledger_entry_id) IN (SELECT ledger_entry_id FROM recent)" : seek;
    const cursor = recent ? [] : boundary;
    return statement(connection, `${scope}
      SELECT ${id} AS id, o.version AS order_version, o.payment_status, ${time} AS record_time,
             ${facts}
        FROM ${source} o ${joins}
       WHERE ${where}
         ${recent ? "AND l.external_event_id IN (SELECT external_event_id FROM recent)" : ""}
       ${groupCopies ? "GROUP BY l.external_event_id" : ""}
       ${groupCopies && having ? "HAVING " + having : ""}
       ORDER BY record_time DESC, id DESC LIMIT ?
    `).all(...prefix, ...parameters, ...cursor, query.limit + 1) as unknown as CandidateRow[];
  }
  // Only a full page plus its lookahead proves that older rows cannot affect this page.
  let rows = select(probe);
  if (probe && rows.length <= query.limit) rows = select();
  const selected = rows.slice(0, query.limit);
  const last = selected.at(-1);
  const historyIds = !paired ? [] : orders ? [contextId] : selected.map(row => row.id);
  const histories = readPaymentHistories(connection, historyIds);
  return {
    selections: selected.map((row) => ({
      id: row.id,
      recommendation: paired
        ? {
            ...histories.get(orders ? contextId : row.id)!,
            orderVersion: Number(row.order_version),
            orderPaymentStatus: row.payment_status,
            amountMatch: Boolean(row.amount_match),
            timeWindowOverlap: Boolean(row.overlaps),
            timeDistanceMilliseconds: Number(row.distance),
          }
        : null,
    })),
    nextPosition:
      rows.length > query.limit && last
        ? {
            value: 0,
            keys: ["0", String(last.record_time), last.id],
          }
        : null,
  };
}
