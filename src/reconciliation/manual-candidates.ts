import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { listSearch } from "../database/list-query.ts";
import { siteClientIdSchema } from "../sites/model.ts";
import { accountGenerationKeysSql, readPaymentHistories } from "./payment-identity.ts";
import { otherSiteLedgerEvidenceSql } from "../sites/admin-scope.ts";
import { manualLedgerEligibilitySql, manualOrderEligibilitySql } from "./manual-eligibility.ts";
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
function numericKey(value: string | undefined): number {
  if (
    !value ||
    !/^(0|[1-9][0-9]*)$/.test(value) ||
    !Number.isSafeInteger(Number(value))
  )
    throw new ListQueryError("可能匹配的记录分页游标无效");
  return Number(value);
}
function keywordAmount(q: string): number | null {
  if (!/^\d+(?:\.\d{1,2})?$/.test(q)) return null;
  const [whole, fraction = ""] = q.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(cents) && cents > 0 && cents <= 999_999_999_999
    ? cents
    : null;
}
/** Read-only discovery, not automatic matching. Eligibility is rechecked by settleManually's transaction. */
export function readManualCandidates(
  connection: DatabaseSync,
  kind: ManualCandidateKind,
  query: ManualCandidateQuery,
) {
  const q = normalizeKeyword(query.q);
  if (
    !Number.isInteger(query.limit) ||
    query.limit < 1 ||
    query.limit > 100 ||
    !["recommended", "all"].includes(query.view) ||
    (query.contextId !== null && !uuid.test(query.contextId)) ||
    (query.contextId === null &&
      (kind === "ledger-entries" || query.view === "recommended"))
  ) {
    throw new ListQueryError("人工关联可能匹配的记录查询无效");
  }
  const orders = kind === "orders";
  const siteClientId = query.siteClientId;
  if (siteClientId !== undefined && (!siteClientIdSchema.safeParse(siteClientId).success || orders)) {
    throw new ListQueryError("人工关联可能匹配的记录查询无效");
  }
  const paired = query.contextId !== null;
  let receiptEnd: SQLInputValue = null;
  const probeSize = Math.max(64, query.limit + 1);
  let providers: string[] = [];
  if (paired) {
    // Resolve the fixed side once. A single source can seek in the time index
    // without grouping, and a fixed receipt only needs one eligibility check.
    const keys = accountGenerationKeysSql(connection, orders ? "entry" : "profile_provider");
    const context = connection.prepare(orders ? `
      SELECT (SELECT json_group_array(provider_account_key) FROM (${keys})) AS providers,
             ${manualLedgerEligibilitySql(connection, "entry")} AS eligible,
             ${query.view === "recommended" ? `CASE WHEN EXISTS (
               SELECT 1 FROM payment_orders WHERE payable_amount_cents = entry.amount_cents
               LIMIT 1 OFFSET ${probeSize}
             ) THEN entry.occurred_at + entry.occurred_at_precision_ms END` : "NULL"} AS receipt_end
        FROM ledger_entries entry WHERE entry.ledger_entry_id = ?` : `
      SELECT (SELECT json_group_array(provider_account_key) FROM (${keys})) AS providers
        FROM payment_orders o JOIN collection_profile_provider_accounts profile_provider
          ON profile_provider.profile_id = o.collection_profile_id
       WHERE o.order_id = ?`).get(query.contextId);
    if (!context) return null;
    if (orders && !context.eligible) return { selections: [], nextPosition: null };
    if (orders) receiptEnd = context.receipt_end!;
    providers = JSON.parse(String(context.providers)) as string[];
  }
  // A fixed order limits candidates to one receiving account and gateway.
  // Collapse its identical source copies *after* search, so an exception can
  // still select its precise ledger entry when searching by internal ID.
  const groupCopies = !orders && providers.length > 1;
  const id = orders ? "o.order_id" : groupCopies ? "min(l.ledger_entry_id)" : "l.ledger_entry_id";
  let grouping = groupCopies ? " GROUP BY l.external_event_id" : "";
  const time = orders ? "o.created_at" : "l.occurred_at";
  const predicates = [manualOrderEligibilitySql("o")];
  const parameters: SQLInputValue[] = [];
  let joins = "";
  if (paired) {
    joins =
      " JOIN ledger_entries l ON " +
      (orders ? "l.ledger_entry_id = ?" : "o.order_id = ?") +
      // Each order has at most one slot. Its covered fields define the payment window.
      " LEFT JOIN amount_slots s INDEXED BY amount_slots_order_interval_idx ON s.order_id = o.order_id";
    parameters.push(query.contextId!);
    if (orders) {
      predicates.push(`o.collection_profile_id IN (
        SELECT profile_id FROM collection_profile_provider_accounts
         WHERE provider_account_key IN (SELECT value FROM json_each(?)))`);
      parameters.push(JSON.stringify(providers));
    } else {
      predicates.push(groupCopies ? "l.provider_account_key IN (SELECT value FROM json_each(?))" : "l.provider_account_key = ?");
      parameters.push(groupCopies ? JSON.stringify(providers) : providers[0]!);
      predicates.push(manualLedgerEligibilitySql(connection, "l"));
    }
    if (query.view === "recommended") {
      // Use the indexed range first. The exact interval check below also
      // handles lower precision and slots released before expiry.
      predicates.push("l.amount_cents = o.payable_amount_cents",
        "l.occurred_at > o.eligible_from - 1000", "l.occurred_at < o.expires_at");
    }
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
    predicates.push(
      "(" +
        search.where +
        (amount === null
          ? ""
          : " OR " +
            (orders ? "o.payable_amount_cents" : "l.amount_cents") +
            " = ?") +
        ")",
    );
    parameters.push(...search.parameters);
    if (amount !== null) parameters.push(amount);
  }
  // Exactly the order/slot intersection used by automatic amount inference, including timestamp precision.
  const start = "max(o.eligible_from, s.occupied_from)";
  const end = "min(o.expires_at, coalesce(s.released_at, o.expires_at))";
  const validWindow = start + " < " + end;
  const overlap =
    "l.occurred_at + l.occurred_at_precision_ms > " +
    start +
    " AND l.occurred_at < " +
    end;
  if (query.view === "recommended") predicates.push(validWindow, overlap);
  const overlaps = paired
    ? "CASE WHEN " +
      validWindow +
      " AND " +
      overlap +
      " THEN 1 ELSE 0 END"
    : "0";
  const distance = paired
    ? "CASE WHEN " +
      validWindow +
      " THEN CASE WHEN " +
      overlap +
      " THEN 0 WHEN l.occurred_at + l.occurred_at_precision_ms <= " +
      start +
      " THEN " +
      start +
      " - (l.occurred_at + l.occurred_at_precision_ms) ELSE l.occurred_at - " +
      end +
      " END ELSE abs(l.occurred_at - o.created_at) END"
    : "0";
  // Every recommendation now overlaps the payment window. Both views page by
  // time and ID, retaining the two zero fields in the existing opaque cursor.
  const cursorParameters: SQLInputValue[] = [];
  if (query.position) {
    const { value, keys } = query.position;
    const priority = numericKey(keys[0]);
    const recordTime = numericKey(keys[1]);
    if (
      keys.length !== 3 ||
      priority !== 0 ||
      value !== 0 ||
      !uuid.test(keys[2] ?? "")
    )
      throw new ListQueryError("可能匹配的记录分页游标无效");
    const seek = `(${time}, ${id}) < (?, ?)`;
    if (groupCopies) grouping += " HAVING " + seek;
    else predicates.push(seek);
    cursorParameters.push(recordTime, keys[2]!);
  }
  parameters.push(...cursorParameters, query.limit + 1);
  const select = (source: string, args: SQLInputValue[]) => connection
    .prepare(
      "SELECT " +
        id +
        " AS id, o.version AS order_version, o.payment_status, " +
        time +
        " AS record_time, " +
        (paired ? "(o.payable_amount_cents = l.amount_cents)" : "0") +
        " AS amount_match, " +
        overlaps +
        " AS overlaps, " +
        distance +
        " AS distance FROM " +
        source + " o" + joins +
        " WHERE " +
        predicates.join(" AND ") +
        grouping +
        " ORDER BY record_time DESC, id DESC LIMIT ?",
    )
    .all(...args) as unknown as CandidateRow[];
  // created_at = eligible_from. No later order can overlap this receipt.
  // Probe a bounded prefix in cursor order before sorting a large same-price history.
  let rows: CandidateRow[] = [];
  if (receiptEnd !== null && query.view === "recommended") {
    const recent = `(SELECT * FROM payment_orders WHERE created_at < ?
      ${query.position ? "AND (created_at, order_id) < (?, ?)" : ""}
      ORDER BY created_at DESC, order_id DESC LIMIT ?)`;
    rows = select(recent, [receiptEnd, ...cursorParameters, probeSize, ...parameters]);
  }
  // Only a full page plus its lookahead proves that older rows cannot affect this page.
  if (rows.length <= query.limit) rows = select("payment_orders", parameters);
  const selected = rows.slice(0, query.limit);
  const last = selected.at(-1);
  const histories = readPaymentHistories(connection, !paired ? [] : orders ? [query.contextId!] : selected.map(row => row.id));
  return {
    selections: selected.map((row) => ({
      id: row.id,
      recommendation: paired
        ? {
            ...histories.get(orders ? query.contextId! : row.id)!,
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
