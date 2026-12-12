import type { DatabaseSync, StatementSync } from "node:sqlite";
import { archiveIdentityDigest } from "../database/archived-keys.ts";
import { collectionCodeId } from "../shared/collection-code.ts";

const archiveDigestConnections = new WeakSet<DatabaseSync>();

function ensureArchiveDigestFunction(connection: DatabaseSync): void {
  if (archiveDigestConnections.has(connection)) return;
  connection.function(
    "perpay_archive_identity_digest",
    { deterministic: true, directOnly: true },
    (value) => archiveIdentityDigest(value as string),
  );
  archiveDigestConnections.add(connection);
}

// The set of sources allowed to fund an order stays within its local account.
// Historical links between different accounts are only used to block reuse.
export function accountGenerationKeysSql(
  connection: DatabaseSync,
  entryAlias: "entry" | "l" | "ledger_entries" | "profile_provider",
): string {
  const hasAccounts =
    connection
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'alipay_account_generations'")
      .get() !== undefined;
  return hasAccounts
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

interface PaymentSources {
  revision: string;
  readonly groups: Map<string, string>;
  readonly members: Map<string, string>;
  rebound: boolean;
}

const sourceIndexes = new WeakMap<DatabaseSync, PaymentSources>();

// A provider key is local to one configuration. Build equivalence classes from
// immutable bindings and the codes actually used for orders, never from a buyer,
// an amount or the current (editable) account name. The external event ID is
// still required for every comparison. This does not grant access to other sites.
function paymentSources(db: DatabaseSync): PaymentSources | null {
  if (!db.prepare(`SELECT 1 FROM sqlite_schema WHERE name = 'alipay_account_generations'
    AND EXISTS (SELECT 1 FROM sqlite_schema WHERE name = 'collection_profile_provider_accounts')`).get()) return null;
  let index = sourceIndexes.get(db);
  if (!index) {
    const groups = new Map<string, string>();
    const members = new Map<string, string>();
    index = { revision: "", groups, members, rebound: false };
    sourceIndexes.set(db, index);
    db.function("perpay_source_group", { directOnly: true }, key => groups.get(String(key)) ?? key);
    db.function("perpay_source_keys", { directOnly: true }, key => members.get(String(key)) ?? JSON.stringify([key]));
  }

  // Both tables are append-only. Check the last immutable IDs, including after
  // a transaction rollback, instead of loading the configuration per receipt.
  const { revision } = db.prepare(`SELECT json_array(
    (SELECT provider_account_key FROM alipay_account_generations ORDER BY rowid DESC LIMIT 1),
    (SELECT profile_id FROM collection_profile_provider_accounts ORDER BY rowid DESC LIMIT 1)
  ) AS revision`).get() as { revision: string };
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
      if (!previous) aliases.set(alias, key);
      else if (root(key) !== root(previous)) parent.set(root(key), root(previous));
    }
  }
  const sets = new Map<string, Set<string>>();
  const accounts = new Map<string, string>();
  index.rebound = false;
  index.groups.clear();
  index.members.clear();
  for (const { key, account } of rows) {
    const group = root(key);
    if (accounts.has(group) && accounts.get(group) !== account) index.rebound = true;
    accounts.set(group, account);
    if (!sets.has(group)) sets.set(group, new Set());
    sets.get(group)!.add(key);
  }
  for (const [group, keys] of sets) {
    if (keys.size === 1) continue;
    const json = JSON.stringify([...keys]);
    for (const key of keys) {
      index.groups.set(key, group);
      index.members.set(key, json);
    }
  }
  index.revision = revision;
  return index;
}

export function paymentGroupSql(db: DatabaseSync): string {
  const group = paymentSources(db)?.rebound
    ? "perpay_source_group(scoped_ledger.provider_account_key)"
    : "generation.account_id";
  return `json_array(${group}, identity.provider_endpoint, scoped_ledger.external_event_id)`;
}

export function siblingProviderAccountKeys(db: DatabaseSync, key: string): readonly string[] {
  const members = paymentSources(db)?.members.get(key);
  return members ? JSON.parse(members) as string[] : [key];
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
  const hasArchives =
    connection
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'archived_ledger_keys'")
      .get() !== undefined;
  if (!hasArchives) return online;
  ensureArchiveDigestFunction(connection);
  return `(${online} OR EXISTS (
    SELECT 1 FROM archived_ledger_keys AS archived_identity
     WHERE archived_identity.provider_account_key IN (${sources})
       AND archived_identity.external_event_digest = perpay_archive_identity_digest(${entryAlias}.external_event_id)
       AND archived_identity.payment_settled = 1
  ))`;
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
  const columns = connection.prepare("PRAGMA table_info(ledger_entries)").all();
  const siblingDisagreement = columns.some(column => column.name === "semantic_fingerprint")
    ? `sibling_entry.semantic_fingerprint != ${entryAlias}.semantic_fingerprint
           OR sibling_entry.amount_cents != ${entryAlias}.amount_cents
           OR sibling_entry.direction != ${entryAlias}.direction
           OR sibling_entry.currency != ${entryAlias}.currency`
    : `sibling_entry.amount_cents != ${entryAlias}.amount_cents
           OR sibling_entry.direction != ${entryAlias}.direction
           OR sibling_entry.currency != ${entryAlias}.currency`;
  // Older builds normalized signed amounts to absolute cents. An isolated
  // rescan may be acknowledged, but the original negative credit stays invalid.
  const negativeCredit = columns.some(column => column.name === "raw_event_id")
    ? `OR (sibling_entry.direction = 'CREDIT' AND EXISTS (
        SELECT 1 FROM provider_raw_events AS raw
         WHERE raw.raw_event_id = sibling_entry.raw_event_id AND instr(raw.amount_text, '-') > 0
      ))`
    : "";
  const conflictColumns = new Set(
    (connection.prepare("PRAGMA table_info(ledger_conflicts)").all() as Array<{ name: string }>).map(
      (column) => column.name,
    ),
  );
  const keyedConflictCheck =
    conflictColumns.has("provider_account_key") && conflictColumns.has("external_event_id")
      ? `OR EXISTS (
          SELECT 1
            FROM ledger_conflicts AS keyed_conflict
           WHERE keyed_conflict.provider_account_key IN (${sources})
             AND keyed_conflict.external_event_id = ${entryAlias}.external_event_id
             AND keyed_conflict.status = 'OPEN'
        )`
      : "";
  const liveConflict = `(
    EXISTS (
      SELECT 1
        FROM ledger_conflicts AS direct_conflict
       WHERE direct_conflict.existing_ledger_entry_id = ${entryAlias}.ledger_entry_id
         AND direct_conflict.status = 'OPEN'
    )
    OR (
      ${entryAlias}.external_event_id != ''
      AND (
        EXISTS (
          SELECT 1
            FROM ledger_entries AS conflict_entry
            JOIN ledger_conflicts AS conflict
              ON conflict.existing_ledger_entry_id = conflict_entry.ledger_entry_id
           WHERE conflict_entry.provider_account_key IN (${sources})
             AND conflict_entry.external_event_id = ${entryAlias}.external_event_id
             AND conflict.status = 'OPEN'
        )
        ${keyedConflictCheck}
        OR EXISTS (
          SELECT 1
            FROM ledger_entries AS sibling_entry
           WHERE sibling_entry.provider_account_key IN (${sources})
             AND sibling_entry.external_event_id = ${entryAlias}.external_event_id
             AND (
               (sibling_entry.ledger_entry_id != ${entryAlias}.ledger_entry_id AND (${siblingDisagreement}))
               ${negativeCredit}
             )
        )
      )
    )
  )`;
  const hasArchives =
    connection
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'archived_ledger_keys'")
      .get() !== undefined;
  if (!hasArchives) return liveConflict;
  ensureArchiveDigestFunction(connection);
  return `(${liveConflict} OR EXISTS (
    SELECT 1
      FROM archived_ledger_keys AS archived_conflict
     WHERE archived_conflict.provider_account_key IN (${sources})
       AND archived_conflict.external_event_digest = perpay_archive_identity_digest(${entryAlias}.external_event_id)
       AND archived_conflict.semantic_fingerprint != ${entryAlias}.semantic_fingerprint
  ))`;
}

type IdentityCheck = "manual" | "automatic" | "conflict";
const checks = new WeakMap<DatabaseSync, {
  readonly schema: number;
  readonly grouped: boolean;
  readonly statements: Partial<Record<IdentityCheck, StatementSync>>;
}>();

// The queries are large. Reuse their plans, never their results. Refresh the
// source functions even when the SQL still has the same shape after a rebind.
function identityCheck(db: DatabaseSync, check: IdentityCheck, entryId: string): boolean {
  const schema = Number(db.prepare("PRAGMA schema_version").get()!.schema_version);
  const grouped = Boolean(paymentSources(db)?.members.size);
  let cache = checks.get(db);
  if (!cache || cache.schema !== schema || cache.grouped !== grouped) {
    cache = { schema, grouped, statements: {} };
    checks.set(db, cache);
  }
  const statement = cache.statements[check] ??= db.prepare(
    `SELECT 1 FROM ledger_entries AS entry WHERE entry.ledger_entry_id = ? AND ${
      check === "conflict" ? openLedgerConflictIdentitySql(db, "entry") : settledPaymentIdentitySql(db, "entry", check)
    }`,
  );
  return statement.get(entryId) !== undefined;
}

export function hasSettledPaymentIdentity(
  connection: DatabaseSync,
  ledgerEntryId: string,
  purpose: "manual" | "automatic" = "manual",
): boolean {
  return identityCheck(connection, purpose, ledgerEntryId);
}

export interface PaymentHistory {
  ledgerMatchCount: number;
  previousRefundOrderIds: string[];
}

// Read the review context for a page in one query, including reversals that
// were recorded against a different source copy of the same receipt.
export function readPaymentHistories(db: DatabaseSync, ids: readonly string[]): Map<string, PaymentHistory> {
  const histories = new Map<string, PaymentHistory>();
  if (!ids.length) return histories;
  for (const id of ids) histories.set(id, { ledgerMatchCount: 0, previousRefundOrderIds: [] });
  const rows = db.prepare(`
    SELECT entry.ledger_entry_id AS id, m.order_id, mark.marked
      FROM ledger_entries entry
      JOIN ledger_entries copy ON copy.external_event_id = entry.external_event_id
       AND copy.provider_account_key IN (${siblingProviderAccountKeysSql(db, "entry")})
      JOIN payment_matches m ON m.ledger_entry_id = copy.ledger_entry_id
      LEFT JOIN admin_refund_marks current ON current.order_id = m.order_id
      LEFT JOIN admin_refund_mark_events mark ON mark.order_id = current.order_id AND mark.version = current.version
     WHERE entry.ledger_entry_id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(ids));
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

export function hasOpenLedgerConflictIdentity(
  connection: DatabaseSync,
  ledgerEntryId: string,
): boolean {
  return identityCheck(connection, "conflict", ledgerEntryId);
}
