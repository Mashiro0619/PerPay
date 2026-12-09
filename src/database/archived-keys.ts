import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export function archiveIdentityDigest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

export function findArchivedOrderForRequest(
  connection: DatabaseSync,
  apiClientId: string,
  idempotencyKeyDigest: string,
  merchantOrderNo: string,
): { readonly orderId: string; readonly archiveId: string } | undefined {
  if (
    !connection
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'archived_order_keys'")
      .get()
  ) {
    return undefined;
  }
  const row = connection
    .prepare(
      `SELECT order_id, archive_id
         FROM archived_order_keys
        WHERE api_client_id = ?
          AND (idempotency_key_digest = ? OR merchant_order_digest = ?)
        LIMIT 1`,
    )
    .get(apiClientId, idempotencyKeyDigest, archiveIdentityDigest(merchantOrderNo)) as
    | { order_id: string; archive_id: string }
    | undefined;
  return row ? { orderId: row.order_id, archiveId: row.archive_id } : undefined;
}

export function findArchivedLedgerEntry(
  connection: DatabaseSync,
  providerAccountKey: string,
  externalEventId: string,
):
  | {
      readonly ledgerEntryId: string;
      readonly archiveId: string;
      readonly semanticFingerprint: string;
    }
  | undefined {
  if (
    !connection
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'archived_ledger_keys'")
      .get()
  ) {
    return undefined;
  }
  const row = connection
    .prepare(
      `SELECT ledger_entry_id, archive_id, semantic_fingerprint
         FROM archived_ledger_keys
        WHERE provider_account_key = ?
          AND external_event_digest = ?`,
    )
    .get(providerAccountKey, archiveIdentityDigest(externalEventId)) as
    | { ledger_entry_id: string; archive_id: string; semantic_fingerprint: string }
    | undefined;
  return row
    ? {
        ledgerEntryId: row.ledger_entry_id,
        archiveId: row.archive_id,
        semanticFingerprint: row.semantic_fingerprint,
      }
    : undefined;
}
