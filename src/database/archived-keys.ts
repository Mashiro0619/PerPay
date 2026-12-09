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

export function findArchivedLedgerEntry(
  connection: DatabaseSync,
  providerAccountKey: string,
  externalEventId: string,
):
  | {
      readonly ledgerEntryId: string;
      readonly archiveId: string;
      readonly semanticFingerprint: string;
      readonly paymentSettled: boolean;
    }
  | undefined {
  if (
    !connection
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'archived_ledger_keys'")
      .get()
  ) {
    return undefined;
  }
  const digest = archiveIdentityDigest(externalEventId);
  const hasAccounts =
    connection
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'alipay_account_generations'")
      .get() !== undefined;
  const row = (
    hasAccounts
      ? connection
          .prepare(
            `SELECT ledger_entry_id, archive_id, semantic_fingerprint, payment_settled
               FROM archived_ledger_keys
              WHERE provider_account_key IN (
                SELECT ?
                UNION
                SELECT sibling.provider_account_key
                  FROM alipay_account_generations AS original
                  JOIN alipay_account_generations AS sibling
                    ON sibling.account_id = original.account_id
                  JOIN provider_account_bindings AS original_binding
                    ON original_binding.provider_account_key = original.provider_account_key
                  JOIN provider_account_bindings AS sibling_binding
                    ON sibling_binding.provider_account_key = sibling.provider_account_key
                 WHERE original.provider_account_key = ?
                   AND sibling_binding.provider_endpoint = original_binding.provider_endpoint
              )
                AND external_event_digest = ?
              ORDER BY payment_settled DESC, ledger_entry_id ASC
              LIMIT 1`,
          )
          .get(providerAccountKey, providerAccountKey, digest)
      : connection
          .prepare(
            `SELECT ledger_entry_id, archive_id, semantic_fingerprint, payment_settled
               FROM archived_ledger_keys
              WHERE provider_account_key = ?
                AND external_event_digest = ?`,
          )
          .get(providerAccountKey, digest)
  ) as
    | {
        ledger_entry_id: string;
        archive_id: string;
        semantic_fingerprint: string;
        payment_settled: number | bigint;
      }
    | undefined;
  return row
    ? {
        ledgerEntryId: row.ledger_entry_id,
        archiveId: row.archive_id,
        semanticFingerprint: row.semantic_fingerprint,
        paymentSettled: Number(row.payment_settled) === 1,
      }
    : undefined;
}
