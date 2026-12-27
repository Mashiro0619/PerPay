import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { statementFor } from "../database/statement.ts";
import { SANDBOX_PROVIDER_ENDPOINT } from "../settings/model.ts";
import {
  WEBHOOK_DELIVERY_REQUEST_FINGERPRINT_VERSION,
  webhookDeliveryRequestFingerprint,
  type WebhookDeliveryRequest,
} from "./model.ts";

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

const liveTarget = statementFor(`
  SELECT target_id, created_at FROM webhook_targets AS target
   WHERE target.order_id = ? AND (? OR target.target_format = 'NATIVE_JSON_V2')
     AND ${LIVE_NOTIFICATION_TARGET}
`);
const addDelivery = statementFor(`
  INSERT INTO webhook_deliveries(
    delivery_id, outbox_event_id, target_id, generation, predecessor_delivery_id,
    request_key, request_fingerprint, request_fingerprint_version,
    requested_by_type, requested_by_actor_id, reason, status,
    attempt_count, next_attempt_at, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', 0, ?, ?, ?)
`);

/** Called inside the settlement transaction. Delivery itself runs after commit. */
export function enqueueFirstDelivery(db: DatabaseSync, orderId: string, eventId: string, confirmed: boolean, now: number): void {
  const target = liveTarget(db).get(orderId, confirmed ? 1 : 0) as
    { target_id: string; created_at: number | bigint } | undefined;
  if (!target) return;
  const createdAt = Math.max(now, Number(target.created_at));
  enqueueDelivery(db, {
    eventId, targetId: target.target_id, generation: 1, predecessorDeliveryId: null,
    requestedByType: "SYSTEM", requestedByActorId: null, reason: null,
  }, eventId, createdAt);
}

export function enqueueDelivery(db: DatabaseSync, request: WebhookDeliveryRequest, requestKey: string, now: number): string {
  const id = randomUUID();
  const result = addDelivery(db).run(
    id, request.eventId, request.targetId, request.generation, request.predecessorDeliveryId,
    requestKey, webhookDeliveryRequestFingerprint(request), WEBHOOK_DELIVERY_REQUEST_FINGERPRINT_VERSION,
    request.requestedByType, request.requestedByActorId, request.reason, now, now, now,
  );
  if (Number(result.changes) !== 1) {
    throw new Error(request.predecessorDeliveryId === null
      ? "initial notification was not enqueued"
      : "webhook replay delivery insert changed an unexpected number of rows");
  }
  return id;
}
