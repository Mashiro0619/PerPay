import type { AppDatabase } from "../database/database.ts";
import { statementFor } from "../database/statement.ts";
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

const orderFields = [
  "orders_created", "orders_unpaid", "orders_confirmed",
  "orders_disputed", "orders_ever_confirmed", "current_received_amount_cents",
] as const;
const confirmationFields = ["confirmed_count", "confirmed_amount_cents"] as const;
const notificationFields = [
  "notifications_acknowledged", "notifications_failed", "notifications_pending",
] as const;
type Metric = typeof orderFields[number] | typeof confirmationFields[number] | typeof notificationFields[number];
type ReportRow = Record<Metric | "pending_orders" | "pending_notifications", number | bigint | null> & {
  day_index: number | bigint;
};
export type SystemAnalytics = ReturnType<typeof systemAnalytics>;

function integer(value: number | bigint | null | undefined): number {
  const result = Number(value ?? 0);
  return Number.isSafeInteger(result) && result >= 0 ? result : 0;
}

const reports = new Map<string, ReturnType<typeof statementFor>>();

// The three projections can be at different stages of warm-up. Cache only the
// eight SQL shapes, never the site, the index readiness or a result.
function reportQuery(scoped: boolean, daily: boolean, confirmed: boolean) {
  const key = [scoped, daily, confirmed].join();
  const prepared = reports.get(key);
  if (prepared) return prepared;

  const site = scoped ? " AND api_client_id = :site" : "";
  const target = scoped ? " AND target_id IN (SELECT target_id FROM webhook_targets WHERE api_client_id = :site)" : "";
  const pending = "status IN ('PENDING', 'LEASED', 'RETRY_WAIT')";

  // Site queries probe the (day_index, api_client_id) primary key once per day.
  function totals(table: string, fields: readonly Metric[]) {
    if (scoped) return `SELECT day_index, ${fields.join(", ")} FROM ${table} WHERE api_client_id = :site`;
    const sums = fields.map(field => `SUM(${field}) AS ${field}`);
    return `SELECT day_index, ${sums.join(", ")} FROM ${table}
              WHERE day_index >= :first AND day_index < :last GROUP BY day_index`;
  }

  const orders = daily ? totals("order_daily_totals", orderFields) : `
    SELECT :first + CAST((created_at - :start) / ${DAY_MILLISECONDS} AS INTEGER) AS day_index,
           COUNT(*) AS orders_created,
           SUM(payment_status = 'UNPAID') AS orders_unpaid,
           SUM(payment_status = 'CONFIRMED') AS orders_confirmed,
           SUM(payment_status = 'DISPUTED') AS orders_disputed,
           SUM(payment_status IN ('CONFIRMED', 'DISPUTED')) AS orders_ever_confirmed,
           SUM(CASE WHEN payment_status = 'CONFIRMED' THEN received_amount_cents ELSE 0 END) AS current_received_amount_cents
      FROM payment_orders
     WHERE created_at >= :start AND created_at < :end${site}
     GROUP BY day_index`;

  // Historical orders retain their immutable confirmation amounts in the outbox.
  const confirmations = confirmed ? totals("confirmed_daily_totals", confirmationFields) : `
    SELECT :first + CAST((e.created_at - :start) / ${DAY_MILLISECONDS} AS INTEGER) AS day_index,
           COUNT(*) AS confirmed_count,
           SUM(json_extract(e.payload_json, '$.received_amount_cents')) AS confirmed_amount_cents
      FROM outbox_events e JOIN payment_orders o ON o.order_id = e.aggregate_id
     WHERE e.event_type = 'PAYMENT_CONFIRMED' AND e.created_at >= :start AND e.created_at < :end${scoped ? " AND o.api_client_id = :site" : ""}
     GROUP BY day_index`;

  const notifications = daily ? totals("notification_daily_totals", notificationFields) : `
    SELECT :first + CAST((created_at - :start) / ${DAY_MILLISECONDS} AS INTEGER) AS day_index,
           SUM(status = 'ACKNOWLEDGED') AS notifications_acknowledged,
           SUM(status = 'DEAD_LETTER') AS notifications_failed,
           SUM(${pending}) AS notifications_pending
      FROM webhook_deliveries
     WHERE created_at >= :start AND created_at < :end${target}
     GROUP BY day_index`;

  const pendingNotifications = daily
    ? `SELECT SUM(notifications_pending) FROM notification_daily_totals${scoped ? " WHERE api_client_id = :site" : ""}`
    : `SELECT COUNT(*) FROM webhook_deliveries WHERE ${pending}${target}`;

  // Always keep the first row for all-time pending counts. Other empty days
  // need only a date label, so we can fill them without transferring SQL rows.
  const statement = statementFor(`
    WITH RECURSIVE days(day_index) AS (
      SELECT :first UNION ALL SELECT day_index + 1 FROM days WHERE day_index + 1 < :last
    )
    SELECT days.day_index, ${[...orderFields, ...confirmationFields, ...notificationFields].join(", ")},
           (SELECT COUNT(*) FROM payment_orders
             WHERE checkout_status = 'OPEN' AND payment_status = 'UNPAID'${site}
               AND ${scoped ? "" : "+"}expires_at > :now) AS pending_orders,
           (${pendingNotifications}) AS pending_notifications
      FROM days
      LEFT JOIN (${orders}) USING (day_index)
      LEFT JOIN (${confirmations}) USING (day_index)
      LEFT JOIN (${notifications}) USING (day_index)
     WHERE days.day_index = :first OR orders_created IS NOT NULL
        OR confirmed_count IS NOT NULL OR notifications_acknowledged IS NOT NULL
     ORDER BY days.day_index
  `);
  reports.set(key, statement);
  return statement;
}

export function systemAnalytics(
  database: AppDatabase,
  requestedRange: number,
  now = Date.now(),
  clientId: string | null = null,
) {
  if (clientId !== null) siteClientIdSchema.parse(clientId);
  const days = ANALYTICS_RANGES.find(value => value === requestedRange) ?? 30;
  const last = Math.floor((now + CHINA_OFFSET_MILLISECONDS) / DAY_MILLISECONDS) + 1;
  const first = last - days;
  const start = first * DAY_MILLISECONDS - CHINA_OFFSET_MILLISECONDS;
  const end = last * DAY_MILLISECONDS - CHINA_OFFSET_MILLISECONDS;
  const rows = database.read(connection => {
    const aligned = confirmedTotalsDayRange(start, end) !== null;
    const confirmed = aligned && ensureConfirmedTotalsIndex(connection);
    const daily = aligned && ensureAnalyticsDailyIndex(connection);
    const query = reportQuery(clientId !== null, daily, confirmed);
    return query(connection).all({
      first, last, now,
      ...(clientId === null ? {} : { site: clientId }),
      ...(daily && confirmed ? {} : { start, end }),
    }) as ReportRow[];
  });

  const byDay = new Map(rows.map(row => [Number(row.day_index), row]));
  const sum = (field: Metric) => rows.reduce((value, row) => value + integer(row[field]), 0);
  return {
    orders: {
      created: sum("orders_created"),
      unpaid: sum("orders_unpaid"),
      confirmed: sum("orders_confirmed"),
      disputed: sum("orders_disputed"),
      ever_confirmed: sum("orders_ever_confirmed"),
      current_received_amount_cents: sum("current_received_amount_cents"),
    },
    confirmations: {
      count: sum("confirmed_count"),
      amount_cents: sum("confirmed_amount_cents"),
    },
    notifications: {
      acknowledged: sum("notifications_acknowledged"),
      failed: sum("notifications_failed"),
      pending: sum("notifications_pending"),
    },
    pending: {
      orders: integer(rows[0]!.pending_orders),
      notifications: integer(rows[0]!.pending_notifications),
    },
    daily: Array.from({ length: days }, (_, i) => {
      const day = first + i;
      const row = byDay.get(day);
      return {
        date: new Date(day * DAY_MILLISECONDS).toISOString().slice(0, 10),
        orders_created: integer(row?.orders_created),
        confirmations: integer(row?.confirmed_count),
        confirmed_amount_cents: integer(row?.confirmed_amount_cents),
        notifications_acknowledged: integer(row?.notifications_acknowledged),
        notifications_failed: integer(row?.notifications_failed),
      } as const;
    }),
  } as const;
}
