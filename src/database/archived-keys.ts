import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { digestIdempotencyKey } from "../orders/model.ts";

export function archiveIdentityDigest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

// Only the original installation can have orders written under a pre-v14 client ID.
// Read these namespaces in the order transaction, once for both live and archived keys.
export function legacyOrderDigests(
  connection: DatabaseSync,
  apiClientId: string,
  idempotencyKey: string,
): string[] {
  if (apiClientId !== "default") return [];
  const rows = connection.prepare(
    "SELECT namespace_id FROM api_client_idempotency_namespaces WHERE client_id = ? ORDER BY namespace_id",
  ).all(apiClientId) as Array<{ namespace_id: string }>;
  return rows.map(({ namespace_id }) => digestIdempotencyKey(namespace_id, idempotencyKey));
}

export function findArchivedOrderForRequest(
  connection: DatabaseSync,
  apiClientId: string,
  idempotencyKeyDigest: string,
  merchantOrderNo: string,
  legacyDigests: readonly string[],
): { readonly orderId: string; readonly archiveId: string } | undefined {
  type ArchivedOrder = { order_id: string; archive_id: string };
  let row = connection.prepare(
    `SELECT order_id, archive_id
       FROM archived_order_keys
      WHERE api_client_id = ? AND (idempotency_key_digest = ? OR merchant_order_digest = ?)
      LIMIT 1`,
  ).get(apiClientId, idempotencyKeyDigest, archiveIdentityDigest(merchantOrderNo)) as ArchivedOrder | undefined;

  if (!row && legacyDigests.length) {
    const legacy = connection.prepare(
      "SELECT order_id, archive_id FROM archived_order_keys WHERE api_client_id = ? AND idempotency_key_digest = ?",
    );
    for (const digest of legacyDigests) {
      row = legacy.get(apiClientId, digest) as ArchivedOrder | undefined;
      if (row) break;
    }
  }
  return row && { orderId: row.order_id, archiveId: row.archive_id };
}

export function prepareArchivedLedgerLookup(connection: DatabaseSync, providerAccountKeys: readonly string[]) {
  if (!connection.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'archived_ledger_keys'").get()) {
    return () => undefined;
  }
  const keys = JSON.stringify(providerAccountKeys);
  const statement = connection.prepare(`
    SELECT ledger_entry_id, archive_id, semantic_fingerprint
      FROM archived_ledger_keys
     WHERE provider_account_key IN (SELECT value FROM json_each(?))
       AND external_event_digest = ?
     ORDER BY payment_settled DESC, ledger_entry_id ASC
     LIMIT 1`);
  return (externalEventId: string) => {
    const row = statement.get(keys, archiveIdentityDigest(externalEventId)) as
      { ledger_entry_id: string; archive_id: string; semantic_fingerprint: string } | undefined;
    return row && {
      ledgerEntryId: row.ledger_entry_id,
      archiveId: row.archive_id,
      semanticFingerprint: row.semantic_fingerprint,
    };
  };
}
