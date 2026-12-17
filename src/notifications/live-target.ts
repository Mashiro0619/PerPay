import { SANDBOX_PROVIDER_ENDPOINT } from "../settings/model.ts";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { webhookDeliveryRequestFingerprint } from "./model.ts";

// Callers alias webhook_targets as target. Follow the original order's
// immutable source; an account's current environment must not relabel history.
export const LIVE_NOTIFICATION_TARGET = `NOT EXISTS (
  SELECT 1 FROM payment_orders AS source_order
    JOIN collection_profile_provider_accounts AS profile_source
      ON profile_source.profile_id = source_order.collection_profile_id
    JOIN provider_account_bindings AS source
      ON source.provider_account_key = profile_source.provider_account_key
   WHERE source_order.order_id = target.order_id
     AND source.provider_endpoint = '${SANDBOX_PROVIDER_ENDPOINT}'
)`;

/** Called inside the settlement transaction. Delivery itself runs after commit. */
export function enqueueFirstDelivery(db: DatabaseSync, orderId: string, eventId: string, confirmed: boolean, now: number): void {
  const target = db.prepare(`SELECT target_id, created_at FROM webhook_targets AS target
    WHERE target.order_id = ? AND (? OR target.target_format = 'NATIVE_JSON_V2')
      AND ${LIVE_NOTIFICATION_TARGET}`).get(orderId, confirmed ? 1 : 0) as { target_id: string; created_at: number | bigint } | undefined;
  if (!target) return;
  const createdAt = Math.max(now, Number(target.created_at));
  const fingerprint = webhookDeliveryRequestFingerprint({
    eventId, targetId: target.target_id, generation: 1, predecessorDeliveryId: null,
    requestedByType: "SYSTEM", requestedByActorId: null, reason: null,
  });
  const result = db.prepare(`INSERT INTO webhook_deliveries(
    delivery_id, outbox_event_id, target_id, generation, request_key, request_fingerprint,
    request_fingerprint_version, requested_by_type, status, attempt_count, next_attempt_at, created_at, updated_at
  ) VALUES (?, ?, ?, 1, ?, ?, 1, 'SYSTEM', 'PENDING', 0, ?, ?, ?)`)
    .run(randomUUID(), eventId, target.target_id, eventId, fingerprint, createdAt, createdAt, createdAt);
  if (Number(result.changes) !== 1) throw new Error("initial notification was not enqueued");
}
