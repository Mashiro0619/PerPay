import { siteClientIdSchema } from "../sites/model.ts";
import type { DatabaseSync } from "node:sqlite";

import type { AppDatabase } from "../database/database.ts";

export const ANALYTICS_RANGES = [7, 30, 90] as const;
export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];

const DAY_MILLISECONDS = 86_400_000;
const CHINA_OFFSET_MILLISECONDS = 8 * 60 * 60 * 1000;

export interface SystemAnalytics {
  readonly range_days: AnalyticsRange;
  readonly from: string;
  readonly to: string;
  readonly orders: {
    readonly created: number;
    readonly unpaid: number;
    readonly confirmed: number;
    readonly disputed: number;
    readonly ever_confirmed: number;
    readonly closed: number;
    readonly expired: number;
  };
  readonly confirmations: {
    readonly count: number;
    readonly amount_cents: number;
  };
  readonly notifications: {
    readonly acknowledged: number;
    readonly failed: number;
    readonly pending: number;
  };
  readonly pending: {
    readonly orders: number;
    readonly exceptions: number;
    readonly conflicts: number | null;
    readonly notifications: number;
  };
  readonly daily: readonly {
    readonly date: string;
    readonly orders_created: number;
    readonly confirmations: number;
    readonly confirmed_amount_cents: number;
    readonly notifications_acknowledged: number;
    readonly notifications_failed: number;
  }[];
}

interface CountRow {
  readonly count: number | bigint;
}

interface AmountRow extends CountRow {
  readonly amount_cents: number | bigint | null;
}

interface DailyRow {
  readonly date: string;
  readonly orders_created: number | bigint;
  readonly confirmations: number | bigint;
  readonly confirmed_amount_cents: number | bigint | null;
  readonly notifications_acknowledged: number | bigint;
  readonly notifications_failed: number | bigint;
}

function integer(value: number | bigint | null | undefined): number {
  const result = Number(value ?? 0);
  return Number.isSafeInteger(result) && result >= 0 ? result : 0;
}

function chinaDayStart(now: number): number {
  return Math.floor((now + CHINA_OFFSET_MILLISECONDS) / DAY_MILLISECONDS) * DAY_MILLISECONDS - CHINA_OFFSET_MILLISECONDS;
}

function dateKey(timestamp: number): string {
  return new Date(timestamp + CHINA_OFFSET_MILLISECONDS).toISOString().slice(0, 10);
}

function rangeDays(value: number): AnalyticsRange {
  if (value === 7 || value === 90) return value;
  return 30;
}

export function systemAnalytics(
  database: AppDatabase,
  requestedRange: number,
  now = Date.now(),
  clientId: string | null = null,
): SystemAnalytics {
  if (clientId !== null) siteClientIdSchema.parse(clientId);
  const days = rangeDays(requestedRange);
  const end = chinaDayStart(now) + DAY_MILLISECONDS;
  const start = end - days * DAY_MILLISECONDS;
  return database.read((connection) => readAnalytics(connection, days, start, end, clientId, now));
}

function readAnalytics(
  connection: DatabaseSync,
  days: AnalyticsRange,
  start: number,
  end: number,
  clientId: string | null,
  now: number,
): SystemAnalytics {
  const orders = connection.prepare(`
    SELECT
      COUNT(*) AS created,
      SUM(CASE WHEN payment_status = 'UNPAID' THEN 1 ELSE 0 END) AS unpaid,
      SUM(CASE WHEN payment_status = 'CONFIRMED' THEN 1 ELSE 0 END) AS confirmed,
      SUM(CASE WHEN payment_status = 'DISPUTED' THEN 1 ELSE 0 END) AS disputed,
      SUM(CASE WHEN payment_status IN ('CONFIRMED', 'DISPUTED') THEN 1 ELSE 0 END) AS ever_confirmed,
      SUM(CASE WHEN checkout_status = 'CLOSED' THEN 1 ELSE 0 END) AS closed,
      SUM(CASE WHEN checkout_status = 'EXPIRED' OR (checkout_status = 'OPEN' AND expires_at <= ?) THEN 1 ELSE 0 END) AS expired
    FROM payment_orders
    WHERE created_at >= ? AND created_at < ?
      AND (? IS NULL OR api_client_id = ?)
  `).get(now, start, end, clientId, clientId) as Record<string, number | bigint | null>;

  // Every confirmation has an immutable outbox snapshot, including historical
  // orders created before websites existed. A later re-confirmation can change
  // the order's current received amount without changing earlier daily totals.
  const confirmations = connection.prepare(`
    SELECT COUNT(*) AS count,
           COALESCE(SUM(json_extract(events.payload_json, '$.received_amount_cents')), 0) AS amount_cents
      FROM outbox_events AS events
      JOIN payment_orders AS orders ON orders.order_id = events.aggregate_id
     WHERE events.event_type = 'PAYMENT_CONFIRMED'
       AND events.created_at >= ? AND events.created_at < ?
       AND (? IS NULL OR orders.api_client_id = ?)
  `).get(start, end, clientId, clientId) as unknown as AmountRow;

  const notifications = connection.prepare(`
    SELECT
      SUM(CASE WHEN status = 'ACKNOWLEDGED' THEN 1 ELSE 0 END) AS acknowledged,
      SUM(CASE WHEN status = 'DEAD_LETTER' THEN 1 ELSE 0 END) AS failed,
      SUM(CASE WHEN status IN ('PENDING', 'LEASED', 'RETRY_WAIT') THEN 1 ELSE 0 END) AS pending
      FROM webhook_deliveries
     WHERE created_at >= ? AND created_at < ?
       AND (? IS NULL OR target_id IN (SELECT target_id FROM webhook_targets WHERE api_client_id = ?))
  `).get(start, end, clientId, clientId) as Record<string, number | bigint | null>;

  const pending = connection.prepare(`
    SELECT
      (SELECT COUNT(*) FROM payment_orders
        WHERE checkout_status = 'OPEN' AND payment_status = 'UNPAID'
          AND expires_at > ?
          AND (? IS NULL OR api_client_id = ?)) AS orders,
      (SELECT COUNT(*) FROM financial_exceptions
         WHERE status = 'OPEN' AND exception_type NOT IN ('UNMATCHED_DEBIT', 'UNLINKED_REFUND')
           AND (? IS NULL OR order_id IN (SELECT order_id FROM payment_orders WHERE api_client_id = ?))) AS exceptions,
      CASE WHEN ? IS NULL THEN (SELECT COUNT(*) FROM ledger_conflicts WHERE status = 'OPEN') ELSE NULL END AS conflicts,
      (SELECT COUNT(*) FROM webhook_deliveries
        WHERE status IN ('PENDING', 'LEASED', 'RETRY_WAIT')
           AND (? IS NULL OR target_id IN (SELECT target_id FROM webhook_targets WHERE api_client_id = ?))) AS notifications
  `).get(now, clientId, clientId, clientId, clientId, clientId, clientId, clientId) as Record<string, number | bigint | null>;

  const dailyRows = connection.prepare(`
    WITH order_daily AS (
      SELECT strftime('%Y-%m-%d', created_at / 1000, 'unixepoch', '+08:00') AS date,
             COUNT(*) AS orders_created
        FROM payment_orders
       WHERE created_at >= ? AND created_at < ?
         AND (? IS NULL OR api_client_id = ?)
       GROUP BY date
    ), confirmation_daily AS (
      SELECT strftime('%Y-%m-%d', events.created_at / 1000, 'unixepoch', '+08:00') AS date,
             COUNT(*) AS confirmations,
             COALESCE(SUM(json_extract(events.payload_json, '$.received_amount_cents')), 0) AS confirmed_amount_cents
        FROM outbox_events AS events
        JOIN payment_orders AS orders ON orders.order_id = events.aggregate_id
       WHERE events.event_type = 'PAYMENT_CONFIRMED'
         AND events.created_at >= ? AND events.created_at < ?
         AND (? IS NULL OR orders.api_client_id = ?)
       GROUP BY date
    ), notification_daily AS (
      SELECT strftime('%Y-%m-%d', created_at / 1000, 'unixepoch', '+08:00') AS date,
             SUM(CASE WHEN status = 'ACKNOWLEDGED' THEN 1 ELSE 0 END) AS notifications_acknowledged,
             SUM(CASE WHEN status = 'DEAD_LETTER' THEN 1 ELSE 0 END) AS notifications_failed
        FROM webhook_deliveries
       WHERE created_at >= ? AND created_at < ?
         AND (? IS NULL OR target_id IN (SELECT target_id FROM webhook_targets WHERE api_client_id = ?))
       GROUP BY date
    )
    SELECT COALESCE(order_daily.date, confirmation_daily.date, notification_daily.date) AS date,
           COALESCE(order_daily.orders_created, 0) AS orders_created,
           COALESCE(confirmation_daily.confirmations, 0) AS confirmations,
           COALESCE(confirmation_daily.confirmed_amount_cents, 0) AS confirmed_amount_cents,
           COALESCE(notification_daily.notifications_acknowledged, 0) AS notifications_acknowledged,
           COALESCE(notification_daily.notifications_failed, 0) AS notifications_failed
      FROM order_daily
      FULL OUTER JOIN confirmation_daily ON confirmation_daily.date = order_daily.date
      FULL OUTER JOIN notification_daily
        ON notification_daily.date = COALESCE(order_daily.date, confirmation_daily.date)
     ORDER BY date
  `).all(start, end, clientId, clientId, start, end, clientId, clientId, start, end, clientId, clientId) as unknown as DailyRow[];

  const byDate = new Map(dailyRows.map((row) => [row.date, row]));
  const daily = Array.from({ length: days }, (_, index) => {
    const timestamp = start + index * DAY_MILLISECONDS;
    const date = dateKey(timestamp);
    const row = byDate.get(date);
    return {
      date,
      orders_created: integer(row?.orders_created),
      confirmations: integer(row?.confirmations),
      confirmed_amount_cents: integer(row?.confirmed_amount_cents),
      notifications_acknowledged: integer(row?.notifications_acknowledged),
      notifications_failed: integer(row?.notifications_failed),
    };
  });

  return {
    range_days: days,
    from: new Date(start).toISOString(),
    to: new Date(end).toISOString(),
    orders: {
      created: integer(orders.created),
      unpaid: integer(orders.unpaid),
      confirmed: integer(orders.confirmed),
      disputed: integer(orders.disputed),
      ever_confirmed: integer(orders.ever_confirmed),
      closed: integer(orders.closed),
      expired: integer(orders.expired),
    },
    confirmations: {
      count: integer(confirmations.count),
      amount_cents: integer(confirmations.amount_cents),
    },
    notifications: {
      acknowledged: integer(notifications.acknowledged),
      failed: integer(notifications.failed),
      pending: integer(notifications.pending),
    },
    pending: {
      orders: integer(pending.orders),
      exceptions: integer(pending.exceptions),
      conflicts: clientId === null ? integer(pending.conflicts) : null,
      notifications: integer(pending.notifications),
    },
    daily,
  };
}
