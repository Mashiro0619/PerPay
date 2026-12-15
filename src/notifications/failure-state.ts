import { LIVE_NOTIFICATION_TARGET } from "./live-target.ts";

// These expressions use the internal delivery, target, outbox and orders aliases.
const REVOKED_PAYMENT_CONFIRMATION = `(outbox.event_type = 'PAYMENT_CONFIRMED' AND (
  orders.payment_status != 'CONFIRMED' OR NOT EXISTS (
    SELECT 1 FROM payment_matches AS confirmation
     WHERE confirmation.created_by_operation_id = outbox.financial_operation_id
       AND confirmation.status = 'SETTLED'
  )
))`;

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

export const ACTIONABLE_NOTIFICATION_FAILURE = actionableNotificationFailureSql(false);

export const ENDED_NOTIFICATION_FAILURE = endedNotificationFailureSql(false);

export const ACTIVE_NOTIFICATION_FAILURE = `(${ACTIONABLE_NOTIFICATION_FAILURE} AND NOT EXISTS (
  SELECT 1 FROM admin_work_item_states AS reminder
   WHERE reminder.kind = 'NOTIFICATION_FAILURE' AND reminder.item_id = delivery.delivery_id
     AND reminder.ignored = 1
))`;
