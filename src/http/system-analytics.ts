import type { DatabaseSync } from "node:sqlite";

import type { AppDatabase } from "../database/database.ts";
import {
  ensureAnalyticsDailyIndex,
  warmAnalyticsDailyIndex,
} from "../database/analytics-daily-index.ts";
import {
  confirmedTotalsDayRange,
  ensureConfirmedTotalsIndex,
  warmConfirmedTotalsIndex,
} from "../database/confirmed-totals-index.ts";
import { siteClientIdSchema } from "../sites/model.ts";

export async function warmSystemAnalyticsIndexes(database: AppDatabase): Promise<void> {
  await warmConfirmedTotalsIndex(database);
  await warmAnalyticsDailyIndex(database);
}

export const ANALYTICS_RANGES = [7, 30, 90] as const;
export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];

const DAY_MILLISECONDS = 86_400_000;
const CHINA_OFFSET_MILLISECONDS = 8 * 60 * 60 * 1000;

export interface SystemAnalytics {
  readonly orders: {
    readonly created: number;
    readonly unpaid: number;
    readonly confirmed: number;
    readonly disputed: number;
    readonly ever_confirmed: number;
    readonly current_received_amount_cents: number;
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

interface DailyRow {
  readonly date: string;
  readonly orders_created: number | bigint;
  readonly orders_unpaid: number | bigint;
  readonly orders_confirmed: number | bigint;
  readonly orders_disputed: number | bigint;
  readonly orders_ever_confirmed: number | bigint;
  readonly current_received_amount_cents: number | bigint;
  readonly confirmations: number | bigint;
  readonly confirmed_amount_cents: number | bigint | null;
  readonly notifications_acknowledged: number | bigint;
  readonly notifications_failed: number | bigint;
  readonly notifications_pending: number | bigint;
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
  const dayRange = confirmedTotalsDayRange(start, end);
  const useConfirmedIndex = dayRange !== null && ensureConfirmedTotalsIndex(connection);
  const useAnalyticsDailyIndex = dayRange !== null && ensureAnalyticsDailyIndex(connection);

  const pending = (clientId === null
    ? connection.prepare(`
        SELECT
          (SELECT COUNT(*) FROM payment_orders
            WHERE checkout_status = 'OPEN' AND payment_status = 'UNPAID' AND +expires_at > ?) AS orders,
          ${useAnalyticsDailyIndex
            ? "(SELECT COALESCE(SUM(notifications_pending), 0) FROM notification_daily_totals)"
            : "(SELECT COUNT(*) FROM webhook_deliveries WHERE status IN ('PENDING', 'LEASED', 'RETRY_WAIT'))"} AS notifications
      `).get(now)
    : connection.prepare(`
        SELECT
          (SELECT COUNT(*) FROM payment_orders
            WHERE checkout_status = 'OPEN' AND payment_status = 'UNPAID'
              AND api_client_id = ? AND expires_at > ?) AS orders,
          ${useAnalyticsDailyIndex
            ? "(SELECT COALESCE(SUM(notifications_pending), 0) FROM notification_daily_totals WHERE api_client_id = ?)"
            : "(SELECT COUNT(*) FROM webhook_deliveries WHERE status IN ('PENDING', 'LEASED', 'RETRY_WAIT') AND target_id IN (SELECT target_id FROM webhook_targets WHERE api_client_id = ?))"} AS notifications
      `).get(clientId, now, clientId)) as Record<string, number | bigint | null>;

  const orderDailyCte = useAnalyticsDailyIndex
    ? `order_daily AS (
      SELECT strftime('%Y-%m-%d', day_index * 86400, 'unixepoch') AS date,
             SUM(orders_created) AS orders_created,
             SUM(orders_unpaid) AS orders_unpaid,
             SUM(orders_confirmed) AS orders_confirmed,
             SUM(orders_disputed) AS orders_disputed,
             SUM(orders_ever_confirmed) AS orders_ever_confirmed,
             SUM(current_received_amount_cents) AS current_received_amount_cents
        FROM order_daily_totals
       WHERE day_index >= ? AND day_index < ?
         AND (? IS NULL OR api_client_id = ?)
       GROUP BY day_index
    )`
    : `order_daily AS (
      SELECT strftime('%Y-%m-%d', created_at / 1000, 'unixepoch', '+08:00') AS date,
             COUNT(*) AS orders_created,
             SUM(CASE WHEN payment_status = 'UNPAID' THEN 1 ELSE 0 END) AS orders_unpaid,
             SUM(CASE WHEN payment_status = 'CONFIRMED' THEN 1 ELSE 0 END) AS orders_confirmed,
             SUM(CASE WHEN payment_status = 'DISPUTED' THEN 1 ELSE 0 END) AS orders_disputed,
             SUM(CASE WHEN payment_status IN ('CONFIRMED', 'DISPUTED') THEN 1 ELSE 0 END) AS orders_ever_confirmed,
             SUM(CASE WHEN payment_status = 'CONFIRMED' THEN received_amount_cents ELSE 0 END) AS current_received_amount_cents
        FROM payment_orders
       WHERE created_at >= ? AND created_at < ?
         AND (? IS NULL OR api_client_id = ?)
       GROUP BY date
    )`;
  const confirmationDailyCte = useConfirmedIndex
    ? `confirmation_daily AS (
      SELECT strftime('%Y-%m-%d', day_index * 86400, 'unixepoch') AS date,
             SUM(confirmed_count) AS confirmations,
             COALESCE(SUM(confirmed_amount_cents), 0) AS confirmed_amount_cents
        FROM confirmed_daily_totals
       WHERE day_index >= ? AND day_index < ?
         AND (? IS NULL OR api_client_id = ?)
       GROUP BY day_index
    )`
    : `confirmation_daily AS (
      SELECT strftime('%Y-%m-%d', events.created_at / 1000, 'unixepoch', '+08:00') AS date,
             COUNT(*) AS confirmations,
             COALESCE(SUM(json_extract(events.payload_json, '$.received_amount_cents')), 0) AS confirmed_amount_cents
        FROM outbox_events AS events
        JOIN payment_orders AS orders ON orders.order_id = events.aggregate_id
       WHERE events.event_type = 'PAYMENT_CONFIRMED'
         AND events.created_at >= ? AND events.created_at < ?
         AND (? IS NULL OR orders.api_client_id = ?)
       GROUP BY date
    )`;
  const notificationDailyCte = useAnalyticsDailyIndex
    ? `notification_daily AS (
      SELECT strftime('%Y-%m-%d', day_index * 86400, 'unixepoch') AS date,
             SUM(notifications_acknowledged) AS notifications_acknowledged,
             SUM(notifications_failed) AS notifications_failed,
             SUM(notifications_pending) AS notifications_pending
        FROM notification_daily_totals
       WHERE day_index >= ? AND day_index < ?
         AND (? IS NULL OR api_client_id = ?)
       GROUP BY day_index
    )`
    : `notification_daily AS (
      SELECT strftime('%Y-%m-%d', created_at / 1000, 'unixepoch', '+08:00') AS date,
             SUM(CASE WHEN status = 'ACKNOWLEDGED' THEN 1 ELSE 0 END) AS notifications_acknowledged,
             SUM(CASE WHEN status = 'DEAD_LETTER' THEN 1 ELSE 0 END) AS notifications_failed,
             SUM(CASE WHEN status IN ('PENDING', 'LEASED', 'RETRY_WAIT') THEN 1 ELSE 0 END) AS notifications_pending
        FROM webhook_deliveries
       WHERE created_at >= ? AND created_at < ?
         AND (? IS NULL OR target_id IN (SELECT target_id FROM webhook_targets WHERE api_client_id = ?))
       GROUP BY date
    )`;
  const orderFrom = useAnalyticsDailyIndex ? dayRange!.startDay : start;
  const orderTo = useAnalyticsDailyIndex ? dayRange!.endDay : end;
  const confirmedFrom = useConfirmedIndex ? dayRange!.startDay : start;
  const confirmedTo = useConfirmedIndex ? dayRange!.endDay : end;
  const notificationFrom = useAnalyticsDailyIndex ? dayRange!.startDay : start;
  const notificationTo = useAnalyticsDailyIndex ? dayRange!.endDay : end;

  // Single range scan per table: derive both period totals and daily series from grouped CTEs.
  // Every confirmation has an immutable outbox snapshot, including historical orders.
  const dailyRows = connection.prepare(`
    WITH ${orderDailyCte}, ${confirmationDailyCte}, ${notificationDailyCte}
    SELECT COALESCE(order_daily.date, confirmation_daily.date, notification_daily.date) AS date,
           COALESCE(order_daily.orders_created, 0) AS orders_created,
           COALESCE(order_daily.orders_unpaid, 0) AS orders_unpaid,
           COALESCE(order_daily.orders_confirmed, 0) AS orders_confirmed,
           COALESCE(order_daily.orders_disputed, 0) AS orders_disputed,
           COALESCE(order_daily.orders_ever_confirmed, 0) AS orders_ever_confirmed,
           COALESCE(order_daily.current_received_amount_cents, 0) AS current_received_amount_cents,
           COALESCE(confirmation_daily.confirmations, 0) AS confirmations,
           COALESCE(confirmation_daily.confirmed_amount_cents, 0) AS confirmed_amount_cents,
           COALESCE(notification_daily.notifications_acknowledged, 0) AS notifications_acknowledged,
           COALESCE(notification_daily.notifications_failed, 0) AS notifications_failed,
           COALESCE(notification_daily.notifications_pending, 0) AS notifications_pending
      FROM order_daily
      FULL OUTER JOIN confirmation_daily ON confirmation_daily.date = order_daily.date
      FULL OUTER JOIN notification_daily
        ON notification_daily.date = COALESCE(order_daily.date, confirmation_daily.date)
     ORDER BY date
  `).all(orderFrom, orderTo, clientId, clientId, confirmedFrom, confirmedTo, clientId, clientId, notificationFrom, notificationTo, clientId, clientId) as unknown as DailyRow[];

  let ordersCreated = 0;
  let ordersUnpaid = 0;
  let ordersConfirmed = 0;
  let ordersDisputed = 0;
  let ordersEverConfirmed = 0;
  let currentReceivedAmount = 0;
  let confirmationsCount = 0;
  let confirmationsAmountCents = 0;
  let notificationsAcknowledged = 0;
  let notificationsFailed = 0;
  let notificationsPending = 0;
  const byDate = new Map<string, DailyRow>();
  for (const row of dailyRows) {
    byDate.set(row.date, row);
    ordersCreated += integer(row.orders_created);
    ordersUnpaid += integer(row.orders_unpaid);
    ordersConfirmed += integer(row.orders_confirmed);
    ordersDisputed += integer(row.orders_disputed);
    ordersEverConfirmed += integer(row.orders_ever_confirmed);
    currentReceivedAmount += integer(row.current_received_amount_cents);
    confirmationsCount += integer(row.confirmations);
    confirmationsAmountCents += integer(row.confirmed_amount_cents);
    notificationsAcknowledged += integer(row.notifications_acknowledged);
    notificationsFailed += integer(row.notifications_failed);
    notificationsPending += integer(row.notifications_pending);
  }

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
    orders: {
      created: ordersCreated,
      unpaid: ordersUnpaid,
      confirmed: ordersConfirmed,
      disputed: ordersDisputed,
      ever_confirmed: ordersEverConfirmed,
      current_received_amount_cents: currentReceivedAmount,
    },
    confirmations: {
      count: confirmationsCount,
      amount_cents: confirmationsAmountCents,
    },
    notifications: {
      acknowledged: notificationsAcknowledged,
      failed: notificationsFailed,
      pending: notificationsPending,
    },
    pending: {
      orders: integer(pending.orders),
      notifications: integer(pending.notifications),
    },
    daily,
  };
}
