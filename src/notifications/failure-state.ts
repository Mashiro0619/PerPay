import { LIVE_NOTIFICATION_TARGET } from "./live-target.ts";

// A later confirmation of the same order cannot revive an older event.
// Resolve the original operation again in each caller's current snapshot.
const ACTIVE_CONFIRMATION = `(orders.payment_status = 'CONFIRMED' AND EXISTS (
  SELECT 1 FROM payment_matches AS confirmation
   WHERE confirmation.created_by_operation_id = outbox.financial_operation_id
     AND confirmation.status = 'SETTLED'
))`;

// Reminder queries already join the order. The delivery and pre-send
// lookups start at the event and must also reject a missing order.
const REVOKED_PAYMENT_CONFIRMATION = `(outbox.event_type = 'PAYMENT_CONFIRMED' AND NOT ${ACTIVE_CONFIRMATION})`;

export const REDELIVERY_BLOCKED_REASON_SQL = `CASE
  WHEN outbox.event_type = 'REFUND_UPDATED' THEN 'historical_refund'
  WHEN outbox.event_type = 'PAYMENT_CONFIRMED' AND NOT EXISTS (
    SELECT 1 FROM payment_orders AS orders
     WHERE orders.order_id = outbox.aggregate_id AND ${ACTIVE_CONFIRMATION}
  ) THEN 'payment_confirmation_revoked'
  ELSE NULL
END AS redelivery_blocked_reason`;

const TARGET_ORIGIN_INACTIVE = `EXISTS (
  SELECT 1 FROM sites AS site
   WHERE site.client_id = target.api_client_id
     AND (
       site.deleted_at IS NOT NULL OR
       json_extract(site.configuration, '$.notification_origin') IS NOT target.allowed_origin
     )
)`;

const HAS_SUCCESSOR = `EXISTS (
  SELECT 1 FROM webhook_deliveries AS successor
   WHERE successor.predecessor_delivery_id = delivery.delivery_id
)`;

const FAILED_NOTIFICATION_STATUS = `(delivery.status IN ('RETRY_WAIT', 'DEAD_LETTER', 'LEASED')
  AND (delivery.status != 'LEASED' OR (delivery.attempt_count >= 1 AND delivery.last_error_code IS NOT NULL)))`;

export function actionableNotificationFailureCoreSql(): string {
  return `(${FAILED_NOTIFICATION_STATUS}
  AND NOT ${REVOKED_PAYMENT_CONFIRMATION} AND NOT ${HAS_SUCCESSOR})`;
}

export function actionableNotificationFailureSql(includeInactiveOrigin = false): string {
  return `(${FAILED_NOTIFICATION_STATUS}
  AND ${LIVE_NOTIFICATION_TARGET}
  ${includeInactiveOrigin ? `AND NOT ${TARGET_ORIGIN_INACTIVE}` : ""}
  AND NOT ${REVOKED_PAYMENT_CONFIRMATION} AND NOT ${HAS_SUCCESSOR})`;
}

export function endedNotificationFailureSql(includeInactiveOrigin = false): string {
  return `(delivery.status = 'ACKNOWLEDGED'
  OR NOT ${LIVE_NOTIFICATION_TARGET}
  ${includeInactiveOrigin ? `OR ${TARGET_ORIGIN_INACTIVE}` : ""}
  OR ${REVOKED_PAYMENT_CONFIRMATION} OR ${HAS_SUCCESSOR})`;
}
