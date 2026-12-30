import type { DatabaseSync, StatementSync } from "node:sqlite";
import { archiveIdentityDigest } from "../infrastructure/evidence.ts";
import { statementFor } from "../database/statement.ts";
import { collectionCodeId } from "../shared/collection-code.ts";

const schemaVersion = statementFor("PRAGMA schema_version");
const schemas = new WeakMap<DatabaseSync, ReturnType<typeof inspectSchema>>();

function installIdentityFunctions(db: DatabaseSync) {
  const members = new Map<string, { group: string; keys: string }>();
  db.function("perpay_source_group", { directOnly: true }, key => members.get(String(key))?.group ?? key);
  db.function("perpay_source_keys", { directOnly: true }, key => members.get(String(key))?.keys ?? JSON.stringify([key]));
  db.function("perpay_archive_identity_digest", { deterministic: true, directOnly: true },
    value => archiveIdentityDigest(value as string));
  return members;
}

// Backup integrity checks and older standalone ledgers can lack some evidence.
function inspectSchema(db: DatabaseSync, version: number | null, members?: ReturnType<typeof installIdentityFunctions>) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(row => row.name));
  const columns = (table: "ledger_entries" | "ledger_conflicts" | "payment_orders") =>
    new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name));
  const conflicts = columns("ledger_conflicts");
  const generations = tables.has("alipay_account_generations");
  const linked = generations && tables.has("collection_profile_provider_accounts");
  const archives = tables.has("archived_ledger_keys");
  if (linked || archives) members ??= installIdentityFunctions(db);
  return {
    version,
    members,
    sources: linked && members ? { members, revision: "", rebound: false } : null,
    generations,
    archives,
    nativeEvents: tables.has("native_event_log") || columns("payment_orders").has("order_origin"),
    entries: columns("ledger_entries"),
    keyedConflicts: conflicts.has("provider_account_key") && conflicts.has("external_event_id"),
  };
}

function identitySchema(db: DatabaseSync) {
  const version = Number(schemaVersion(db).get()!.schema_version);
  const previous = schemas.get(db);
  if (previous?.version === version) return previous;
  // A savepoint rollback can reuse a tentative schema version for different tables.
  const schema = inspectSchema(db, db.isTransaction ? null : version, previous?.members);
  schemas.set(db, schema);
  return schema;
}

// Prime long-lived connections outside a transaction so reads can share the
// committed schema without trusting observations made inside a savepoint.
export function preparePaymentIdentity(db: DatabaseSync): void {
  identitySchema(db);
}

// Both the order origin and the merchant feed were introduced in v55.
// Recognize the schema even if one of the two is missing.
export function requiresNativeEventLog(db: DatabaseSync): boolean {
  return identitySchema(db).nativeEvents;
}

// The set of sources allowed to fund an order stays within its local account.
// Historical links between different accounts are only used to block reuse.
export function accountGenerationKeysSql(
  connection: DatabaseSync,
  entryAlias: "entry" | "l" | "ledger_entries" | "profile_provider",
): string {
  return identitySchema(connection).generations
    ? `
    SELECT ${entryAlias}.provider_account_key
    UNION
    SELECT sibling.provider_account_key
      FROM alipay_account_generations AS original
      JOIN alipay_account_generations AS sibling ON sibling.account_id = original.account_id
      JOIN provider_account_bindings AS original_binding ON original_binding.provider_account_key = original.provider_account_key
      JOIN provider_account_bindings AS sibling_binding ON sibling_binding.provider_account_key = sibling.provider_account_key
     WHERE original.provider_account_key = ${entryAlias}.provider_account_key
       AND sibling_binding.provider_endpoint = original_binding.provider_endpoint
  `
    : `SELECT ${entryAlias}.provider_account_key`;
}

const sourceRevision = statementFor(`
  SELECT json_array(
    (SELECT provider_account_key FROM alipay_account_generations ORDER BY rowid DESC LIMIT 1),
    (SELECT profile_id FROM collection_profile_provider_accounts ORDER BY rowid DESC LIMIT 1)
  ) AS revision
`);

// A provider key is local to one configuration. Build equivalence classes from
// immutable bindings and the codes actually used for orders, never from a buyer,
// an amount or the current (editable) account name. The external event ID is
// still required for every comparison. This does not grant access to other sites.
function paymentSources(db: DatabaseSync, schema = identitySchema(db)) {
  const index = schema.sources;
  if (!index) return null;
  // Both tables are append-only. Check the last immutable IDs, including after
  // a transaction rollback, instead of loading the configuration per receipt.
  const revision = String(sourceRevision(db).get()!.revision);
  if (index.revision === revision) return index;
  const rows = db.prepare(`SELECT g.provider_account_key AS key, g.account_id AS account,
      b.provider_endpoint AS endpoint, b.external_account_id AS app, p.code_payload AS code
    FROM alipay_account_generations g
    JOIN provider_account_bindings b USING (provider_account_key)
    LEFT JOIN collection_profile_provider_accounts link ON link.provider_account_key = g.provider_account_key
    LEFT JOIN collection_profiles p ON p.profile_id = link.profile_id
    ORDER BY g.rowid`).all() as { key: string; account: string; endpoint: string; app: string; code: string | null }[];

  const aliases = new Map<string, string>();
  const parent = new Map<string, string>();
  function root(key: string): string {
    while (parent.has(key)) key = parent.get(key)!;
    return key;
  }
  for (const { key, account, endpoint, app, code } of rows) {
    const identifiers = [`account:${account}`, `app:${app}`];
    const codeId = code && collectionCodeId(code);
    if (codeId) identifiers.push(`code:${codeId}`);
    for (const id of identifiers) {
      const alias = `${endpoint}/${id}`;
      const previous = aliases.get(alias);
      if (!previous) {
        aliases.set(alias, key);
      } else {
        const current = root(key);
        const first = root(previous);
        if (current !== first) parent.set(current, first);
      }
    }
  }
  const groups = new Map<string, { account: string; keys: Set<string> }>();
  index.rebound = false;
  index.members.clear();
  for (const { key, account } of rows) {
    const group = root(key);
    const set = groups.get(group);
    if (!set) {
      groups.set(group, { account, keys: new Set([key]) });
    } else {
      if (set.account !== account) index.rebound = true;
      set.keys.add(key);
    }
  }
  for (const [group, { keys }] of groups) {
    if (keys.size === 1) continue;
    const source = { group, keys: JSON.stringify([...keys]) };
    for (const key of keys) index.members.set(key, source);
  }
  index.revision = revision;
  return index;
}

export function paymentGrouping(db: DatabaseSync) {
  const rebound = paymentSources(db)?.rebound ?? false;
  const source = rebound ? "perpay_source_group(identity.provider_account_key)" : "generation.account_id";
  return { rebound, source, id: `json_array(${source}, identity.provider_endpoint, scoped_ledger.external_event_id)` };
}

// During a page write only the current source gains live entries. Check it per
// detail, but resolve all other live and archived sources once in the transaction.
const ingestSources = statementFor(`
  SELECT NULLIF(json_group_array(source.value) FILTER (
           WHERE source.value <> ? AND EXISTS (
             SELECT 1 FROM ledger_entries WHERE provider_account_key = source.value
           )
         ), '[]') AS siblings,
         NULLIF(json_group_array(source.value) FILTER (
           WHERE EXISTS (
             SELECT ledger_entry_id, archive_id, external_event_digest, semantic_fingerprint, payment_settled
               FROM archived_ledger_keys WHERE provider_account_key = source.value
           )
         ), '[]') AS archives
    FROM json_each(?) AS source
`);

export function ledgerPageSources(db: DatabaseSync, key: string) {
  const keys = paymentSources(db)?.members.get(key)?.keys ?? JSON.stringify([key]);
  return ingestSources(db).get(key, keys) as { siblings: string | null; archives: string | null };
}

export function siblingProviderAccountKeysSql(
  db: DatabaseSync,
  alias: "entry" | "l" | "ledger_entries",
): string {
  const index = paymentSources(db);
  if (!index) return accountGenerationKeysSql(db, alias);
  return index.members.size
    ? `SELECT value FROM json_each(perpay_source_keys(${alias}.provider_account_key))`
    : `SELECT ${alias}.provider_account_key`;
}

function withArchive(
  db: DatabaseSync,
  entry: "entry" | "l" | "ledger_entries",
  sources: string,
  live: string,
  condition: string,
): string {
  if (!identitySchema(db).archives) return live;
  return `(${live} OR EXISTS (
    SELECT 1 FROM archived_ledger_keys AS archived
     WHERE archived.provider_account_key IN (${sources})
       AND archived.external_event_digest = perpay_archive_identity_digest(${entry}.external_event_id)
       AND ${condition}
  ))`;
}

/**
 * The same payment can have several immutable source copies after an account's
 * application changes. Match the grouped ledger identity, not just one copy.
 * Unmapped sources retain their own provider key; historical schemas have no
 * account generations. Production and sandbox bindings remain separate.
 * All expressions below are internal SQL aliases, never request parameters.
 */
export function settledPaymentIdentitySql(
  connection: DatabaseSync,
  entryAlias: "entry" | "l" | "ledger_entries",
  purpose: "manual" | "automatic" | "integrity" = "manual",
): string {
  // Keep old double allocations across rebindings openable for manual review.
  const sources = purpose === "integrity"
    ? accountGenerationKeysSql(connection, entryAlias)
    : siblingProviderAccountKeysSql(connection, entryAlias);
  const online = `EXISTS (
    SELECT 1 FROM ledger_entries AS identity_entry
      JOIN payment_matches AS identity_match ON identity_match.ledger_entry_id = identity_entry.ledger_entry_id
     WHERE identity_entry.provider_account_key IN (${sources})
       AND identity_entry.external_event_id = ${entryAlias}.external_event_id
       ${purpose === "automatic" ? "" : "AND identity_match.status = 'SETTLED'"}
       ${purpose === "integrity" ? "AND identity_match.payment_match_id != payment_match.payment_match_id" : ""}
  )`;
  return withArchive(connection, entryAlias, sources, online, "archived.payment_settled = 1");
}

/**
 * Fail-closed evidence conflict check across all provider generations for the
 * same Alipay account & external event ID: blocks settlement if ANY sibling
 * copy has an OPEN ledger_conflict, if two live sibling copies disagree on
 * semantic_fingerprint / amount_cents, or if a live copy disagrees with an
 * archived tombstone's semantic_fingerprint.
 */
export function openLedgerConflictIdentitySql(
  connection: DatabaseSync,
  entryAlias: "entry" | "l" | "ledger_entries",
): string {
  const sources = siblingProviderAccountKeysSql(connection, entryAlias);
  const { entries, keyedConflicts } = identitySchema(connection);
  const fields = ["amount_cents", "direction", "currency"];
  if (entries.has("semantic_fingerprint")) fields.unshift("semantic_fingerprint");
  const siblingDisagreement = fields
    .map(field => `sibling_entry.${field} != ${entryAlias}.${field}`)
    .join(" OR ");
  // Older builds normalized signed amounts to absolute cents. An isolated
  // rescan may be acknowledged, but the original negative credit stays invalid.
  const negativeCredit = entries.has("raw_event_id")
    ? `OR (sibling_entry.direction = 'CREDIT' AND EXISTS (
        SELECT 1 FROM provider_raw_events AS raw
         WHERE raw.raw_event_id = sibling_entry.raw_event_id AND instr(raw.amount_text, '-') > 0
      ))`
    : "";
  const open = (entry: string) => `EXISTS (
    SELECT 1 FROM ledger_conflicts
     WHERE existing_ledger_entry_id = ${entry}.ledger_entry_id AND status = 'OPEN'
  )`;
  const keyedConflictCheck = keyedConflicts
    ? `OR EXISTS (
        SELECT 1 FROM ledger_conflicts AS keyed_conflict
         WHERE keyed_conflict.provider_account_key IN (${sources})
           AND keyed_conflict.external_event_id = ${entryAlias}.external_event_id
           AND keyed_conflict.status = 'OPEN'
      )`
    : "";
  const liveConflict = `(${open(entryAlias)} OR (
    ${entryAlias}.external_event_id != '' AND (
      EXISTS (
        SELECT 1 FROM ledger_entries AS sibling_entry
         WHERE sibling_entry.provider_account_key IN (${sources})
           AND sibling_entry.external_event_id = ${entryAlias}.external_event_id
           AND (
             ${open("sibling_entry")}
             OR (sibling_entry.ledger_entry_id != ${entryAlias}.ledger_entry_id AND (${siblingDisagreement}))
             ${negativeCredit}
           )
      )
      ${keyedConflictCheck}
    )
  ))`;
  return withArchive(connection, entryAlias, sources, liveConflict,
    `archived.semantic_fingerprint != ${entryAlias}.semantic_fingerprint`);
}

// Reuse a plan only while its tables and source grouping have the same shape.
// The registered functions must see new bindings and rolled-back links on every call.
export function identityStatement(build: (db: DatabaseSync) => string) {
  const plans = new WeakMap<ReturnType<typeof inspectSchema>, { grouped: boolean; statement: StatementSync }>();
  return (db: DatabaseSync): StatementSync => {
    const schema = identitySchema(db);
    const grouped = Boolean(paymentSources(db, schema)?.members.size);
    const cached = plans.get(schema);
    if (cached?.grouped === grouped) return cached.statement;
    const statement = db.prepare(build(db));
    plans.set(schema, { grouped, statement });
    return statement;
  };
}

export function identityEntryCheck(condition: (db: DatabaseSync) => string) {
  const query = identityStatement(db =>
    `SELECT 1 FROM ledger_entries AS entry WHERE entry.ledger_entry_id = ? AND ${condition(db)}`);
  return (db: DatabaseSync, entryId: string) => query(db).get(entryId) !== undefined;
}

const settled = {
  manual: identityEntryCheck(db => settledPaymentIdentitySql(db, "entry")),
  automatic: identityEntryCheck(db => settledPaymentIdentitySql(db, "entry", "automatic")),
};

export function hasSettledPaymentIdentity(
  connection: DatabaseSync,
  ledgerEntryId: string,
  purpose: "manual" | "automatic" = "manual",
): boolean {
  return settled[purpose](connection, ledgerEntryId);
}

export interface PaymentHistory {
  ledgerMatchCount: number;
  previousRefundOrderIds: string[];
}

const historyRows = identityStatement(db => `
  SELECT entry.ledger_entry_id AS id, m.order_id, mark.marked
    FROM ledger_entries entry
    JOIN ledger_entries copy ON copy.external_event_id = entry.external_event_id
     AND copy.provider_account_key IN (${siblingProviderAccountKeysSql(db, "entry")})
    JOIN payment_matches m ON m.ledger_entry_id = copy.ledger_entry_id
    LEFT JOIN admin_refund_marks current ON current.order_id = m.order_id
    LEFT JOIN admin_refund_mark_events mark ON mark.order_id = current.order_id AND mark.version = current.version
   WHERE entry.ledger_entry_id IN (SELECT value FROM json_each(?))`);

// Read the review context for a page in one query, including reversals that
// were recorded against a different source copy of the same receipt.
export function readPaymentHistories(db: DatabaseSync, ids: readonly string[]): Map<string, PaymentHistory> {
  const histories = new Map<string, PaymentHistory>();
  if (!ids.length) return histories;
  for (const id of ids) histories.set(id, { ledgerMatchCount: 0, previousRefundOrderIds: [] });
  const rows = historyRows(db).all(JSON.stringify(ids));
  for (const row of rows) {
    const history = histories.get(String(row.id))!;
    history.ledgerMatchCount++;
    if (row.marked && !history.previousRefundOrderIds.includes(String(row.order_id))) {
      history.previousRefundOrderIds.push(String(row.order_id));
    }
  }
  for (const history of histories.values()) history.previousRefundOrderIds.sort();
  return histories;
}

export function readPaymentHistory(db: DatabaseSync, id: string): PaymentHistory {
  return readPaymentHistories(db, [id]).get(id)!;
}

export const hasOpenLedgerConflictIdentity = identityEntryCheck(db => openLedgerConflictIdentitySql(db, "entry"));
