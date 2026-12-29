import type { AppDatabase } from "../database/database.ts";
import { lastStatement, statementFor } from "../database/statement.ts";

export interface AdminOrderNotificationSummary {
  status:
    | "NOT_CONFIGURED"
    | "NO_EVENT"
    | "UNMATERIALIZED"
    | "PENDING"
    | "LEASED"
    | "RETRY_WAIT"
    | "ACKNOWLEDGED"
    | "DEAD_LETTER";
  total_events: number;
  acknowledged_events: number;
}

interface NotificationSummaryRow {
  order_id: string;
  status: AdminOrderNotificationSummary["status"];
  total_events: number | bigint;
  acknowledged_events: number | bigint;
}

// Both the list and detail use the latest generation of each applicable event.
// Seek the unique (event, target, generation) index without scanning older generations.
const notificationEvents = `JOIN outbox_events AS event ON event.aggregate_id = target.order_id
    AND (target.target_format = 'NATIVE_JSON_V2' OR event.event_type = 'PAYMENT_CONFIRMED')
  LEFT JOIN webhook_deliveries AS delivery
    ON delivery.outbox_event_id = event.outbox_event_id
   AND delivery.target_id = target.target_id
   AND delivery.generation = (
     SELECT MAX(generation) FROM webhook_deliveries
      WHERE outbox_event_id = event.outbox_event_id AND target_id = target.target_id
   )`;

const pageQuery = lastStatement();
const latestNotification = statementFor(`
  SELECT event.event_type, COALESCE(delivery.status, 'UNMATERIALIZED') AS status,
         COALESCE(delivery.acknowledged_at, delivery.dead_lettered_at) AS completed_at
    FROM webhook_targets AS target
    ${notificationEvents}
   WHERE target.order_id = ?
   ORDER BY event.aggregate_version DESC, delivery.generation DESC
   LIMIT 1`);

/** Event order follows the order version. An older event can be replayed later. */
export function latestOrderNotification(database: AppDatabase, orderId: string) {
  return database.read((connection) => {
    const row = latestNotification(connection).get(orderId);
    if (!row) return null;
    return {
      event_type: row.event_type,
      status: row.status,
      completed_at: row.completed_at === null ? null : new Date(Number(row.completed_at)).toISOString(),
    };
  });
}

/** Summarizes one page without reading payloads, attempts or signing secrets. */
export function adminOrderNotificationSummaries(
  database: AppDatabase,
  orderIds: readonly string[],
): Map<string, AdminOrderNotificationSummary> {
  const ids = [...new Set(orderIds)];
  if (!ids.length) return new Map();

  return database.read((connection) => {
    const placeholders = ids.map(() => "?").join(",");
    const rows = pageQuery(connection,
      `SELECT orders.order_id,
              CASE
                WHEN target.target_id IS NULL THEN 'NOT_CONFIGURED'
                WHEN COUNT(event.outbox_event_id) = 0 THEN 'NO_EVENT'
                WHEN MAX(delivery.status = 'DEAD_LETTER') = 1 THEN 'DEAD_LETTER'
                WHEN MAX(delivery.status = 'RETRY_WAIT') = 1 THEN 'RETRY_WAIT'
                WHEN MAX(delivery.status = 'LEASED') = 1 THEN 'LEASED'
                WHEN MAX(delivery.status = 'PENDING') = 1 THEN 'PENDING'
                WHEN COUNT(*) FILTER (WHERE delivery.status = 'ACKNOWLEDGED')
                     = COUNT(event.outbox_event_id) THEN 'ACKNOWLEDGED'
                ELSE 'UNMATERIALIZED'
              END AS status,
              COUNT(event.outbox_event_id) AS total_events,
              COUNT(*) FILTER (WHERE delivery.status = 'ACKNOWLEDGED')
                AS acknowledged_events
         FROM payment_orders AS orders
         LEFT JOIN webhook_targets AS target ON target.order_id = orders.order_id
         LEFT ${notificationEvents}
        WHERE orders.order_id IN (${placeholders})
        GROUP BY orders.order_id, target.target_id`,
    ).all(...ids) as unknown as NotificationSummaryRow[];

    return new Map(rows.map((row) => [row.order_id, {
      status: row.status,
      total_events: Number(row.total_events),
      acknowledged_events: Number(row.acknowledged_events),
    }]));
  });
}
