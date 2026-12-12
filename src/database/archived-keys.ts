import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { digestIdempotencyKey } from "../orders/model.ts";

export function archiveIdentityDigest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

export function findArchivedOrderForRequest(
  connection: DatabaseSync,
  apiClientId: string,
  idempotencyKeyDigest: string,
  merchantOrderNo: string,
  rawIdempotencyKey?: string,
): { readonly orderId: string; readonly archiveId: string } | undefined {
  if (
    !connection
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'archived_order_keys'")
      .get()
  ) {
    return undefined;
  }
  const direct = connection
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
  if (direct) return { orderId: direct.order_id, archiveId: direct.archive_id };

  if (
    rawIdempotencyKey !== undefined &&
    connection
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'api_client_idempotency_namespaces'")
      .get()
  ) {
    const namespaces = connection
      .prepare(
        `SELECT namespace_id
           FROM api_client_idempotency_namespaces
          WHERE client_id = ?
          ORDER BY namespace_id`,
      )
      .all(apiClientId) as Array<{ namespace_id: string }>;
    for (const namespace of namespaces) {
      const legacyDigest = digestIdempotencyKey(namespace.namespace_id, rawIdempotencyKey);
      if (legacyDigest === idempotencyKeyDigest) continue;
      const legacy = connection
        .prepare(
          `SELECT order_id, archive_id
             FROM archived_order_keys
            WHERE api_client_id = ?
              AND idempotency_key_digest = ?
            LIMIT 1`,
        )
        .get(apiClientId, legacyDigest) as
        | { order_id: string; archive_id: string }
        | undefined;
      if (legacy) return { orderId: legacy.order_id, archiveId: legacy.archive_id };
    }
  }
  return undefined;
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
