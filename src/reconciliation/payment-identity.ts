import type { DatabaseSync } from "node:sqlite";
import { archiveIdentityDigest } from "../database/archived-keys.ts";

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

/**
 * Resolves all provider_account_key generations belonging to the same Alipay
 * account and endpoint as `entryAlias`. Production and sandbox stay separate.
 */
export function siblingProviderAccountKeysSql(
  connection: DatabaseSync,
  entryAlias: "entry" | "l" | "ledger_entries",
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
  excludeMatchId?: "payment_match.payment_match_id",
): string {
  const sources = siblingProviderAccountKeysSql(connection, entryAlias);
  const online = `EXISTS (
    SELECT 1 FROM ledger_entries AS identity_entry
      JOIN payment_matches AS identity_match ON identity_match.ledger_entry_id = identity_entry.ledger_entry_id
     WHERE identity_entry.provider_account_key IN (${sources})
       AND identity_entry.external_event_id = ${entryAlias}.external_event_id
       AND identity_match.status = 'SETTLED'
       ${excludeMatchId ? `AND identity_match.payment_match_id != ${excludeMatchId}` : ""}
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
  const hasSemanticFingerprint = (
    connection.prepare("PRAGMA table_info(ledger_entries)").all() as Array<{ name: string }>
  ).some((column) => column.name === "semantic_fingerprint");
  const siblingDisagreement = hasSemanticFingerprint
    ? `sibling_entry.semantic_fingerprint != ${entryAlias}.semantic_fingerprint
           OR sibling_entry.amount_cents != ${entryAlias}.amount_cents
           OR sibling_entry.direction != ${entryAlias}.direction
           OR sibling_entry.currency != ${entryAlias}.currency`
    : `sibling_entry.amount_cents != ${entryAlias}.amount_cents
           OR sibling_entry.direction != ${entryAlias}.direction
           OR sibling_entry.currency != ${entryAlias}.currency`;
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
             AND sibling_entry.ledger_entry_id != ${entryAlias}.ledger_entry_id
             AND (
               ${siblingDisagreement}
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

export function hasSettledPaymentIdentity(connection: DatabaseSync, ledgerEntryId: string): boolean {
  return (
    connection
      .prepare(
        `SELECT 1 FROM ledger_entries AS entry
          WHERE entry.ledger_entry_id = ? AND ${settledPaymentIdentitySql(connection, "entry")}`,
      )
      .get(ledgerEntryId) !== undefined
  );
}

export function hasOpenLedgerConflictIdentity(
  connection: DatabaseSync,
  ledgerEntryId: string,
): boolean {
  return (
    connection
      .prepare(
        `SELECT 1 FROM ledger_entries AS entry
          WHERE entry.ledger_entry_id = ? AND ${openLedgerConflictIdentitySql(connection, "entry")}`,
      )
      .get(ledgerEntryId) !== undefined
  );
}
