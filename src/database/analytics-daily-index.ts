import type { DatabaseSync, StatementSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";

import type { AppDatabase } from "./database.ts";

const DAY_MILLISECONDS = 86_400_000;
const CHINA_OFFSET_MILLISECONDS = 8 * 3_600_000;
const CHUNK_SIZE = 512n;
const CURSOR_CAUGHT_UP = 9223372036854775807n;

type AnalyticsBuildPhase = "orders" | "deliveries" | "ready";

interface AnalyticsDailyIndexState {
  phase: AnalyticsBuildPhase;
  ordersLast: bigint;
  deliveriesLast: bigint;
  readonly maxOrderRowid: StatementSync;
  readonly maxDeliveryRowid: StatementSync;
  readonly appendOrders: StatementSync;
  readonly appendDeliveries: StatementSync;
  readonly updateCursor: StatementSync;
}

const supportCache = new WeakMap<DatabaseSync, boolean>();
const indexStates = new WeakMap<DatabaseSync, AnalyticsDailyIndexState>();

/**
 * True on real application databases (v51-v54) whose immutability triggers guarantee
 * payment_orders.(created_at, api_client_id) and webhook_deliveries.(created_at, target_id)
 * never mutate and rows are never deleted.
 */
export function supportsAnalyticsDailyIndex(connection: DatabaseSync): boolean {
  const cached = supportCache.get(connection);
  if (cached !== undefined) return cached;
  const row = connection.prepare(`
    SELECT (
      EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'trigger' AND name = 'payment_orders_no_delete')
      AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'trigger' AND name = 'payment_orders_snapshot_immutable')
      AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'trigger' AND name = 'webhook_deliveries_no_delete')
      AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'trigger' AND name = 'webhook_deliveries_valid_update')
      AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'trigger' AND name = 'webhook_targets_no_update')
      AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'trigger' AND name = 'webhook_targets_no_delete')
    ) AS supported
  `).get() as { supported?: number | bigint } | undefined;
  const supported = Number(row?.supported ?? 0) === 1;
  if (supported) supportCache.set(connection, true);
  return supported;
}

function createSchemaAndTriggersSql(): string {
  const dayExpr = (column: string) => `(${column} + ${CHINA_OFFSET_MILLISECONDS}) / ${DAY_MILLISECONDS}`;
  return `
    CREATE TEMP TABLE analytics_daily_cursor (
      table_name TEXT PRIMARY KEY,
      last_rowid INTEGER NOT NULL
    ) WITHOUT ROWID;
    INSERT INTO analytics_daily_cursor(table_name, last_rowid)
    VALUES ('payment_orders', 0), ('webhook_deliveries', 0);

    CREATE TEMP TABLE order_daily_totals (
      day_index INTEGER NOT NULL,
      api_client_id TEXT NOT NULL,
      orders_created INTEGER NOT NULL,
      orders_unpaid INTEGER NOT NULL,
      orders_confirmed INTEGER NOT NULL,
      orders_disputed INTEGER NOT NULL,
      orders_ever_confirmed INTEGER NOT NULL,
      current_received_amount_cents INTEGER NOT NULL,
      PRIMARY KEY (day_index, api_client_id)
    ) WITHOUT ROWID;

    CREATE TEMP TABLE notification_daily_totals (
      day_index INTEGER NOT NULL,
      api_client_id TEXT NOT NULL,
      notifications_acknowledged INTEGER NOT NULL,
      notifications_failed INTEGER NOT NULL,
      notifications_pending INTEGER NOT NULL,
      PRIMARY KEY (day_index, api_client_id)
    ) WITHOUT ROWID;

    CREATE TEMP TRIGGER analytics_order_insert AFTER INSERT ON main.payment_orders
      WHEN NEW.rowid <= (SELECT last_rowid FROM analytics_daily_cursor WHERE table_name = 'payment_orders') BEGIN
        INSERT INTO order_daily_totals (
          day_index, api_client_id, orders_created, orders_unpaid, orders_confirmed,
          orders_disputed, orders_ever_confirmed, current_received_amount_cents
        ) VALUES (
          ${dayExpr("NEW.created_at")},
          NEW.api_client_id,
          1,
          CASE WHEN NEW.payment_status = 'UNPAID' THEN 1 ELSE 0 END,
          CASE WHEN NEW.payment_status = 'CONFIRMED' THEN 1 ELSE 0 END,
          CASE WHEN NEW.payment_status = 'DISPUTED' THEN 1 ELSE 0 END,
          CASE WHEN NEW.payment_status IN ('CONFIRMED', 'DISPUTED') THEN 1 ELSE 0 END,
          CASE WHEN NEW.payment_status = 'CONFIRMED' THEN COALESCE(NEW.received_amount_cents, 0) ELSE 0 END
        )
        ON CONFLICT(day_index, api_client_id) DO UPDATE SET
          orders_created = orders_created + excluded.orders_created,
          orders_unpaid = orders_unpaid + excluded.orders_unpaid,
          orders_confirmed = orders_confirmed + excluded.orders_confirmed,
          orders_disputed = orders_disputed + excluded.orders_disputed,
          orders_ever_confirmed = orders_ever_confirmed + excluded.orders_ever_confirmed,
          current_received_amount_cents = current_received_amount_cents + excluded.current_received_amount_cents;
      END;

    CREATE TEMP TRIGGER analytics_order_update AFTER UPDATE OF payment_status, received_amount_cents ON main.payment_orders
      WHEN (OLD.payment_status != NEW.payment_status OR OLD.received_amount_cents IS NOT NEW.received_amount_cents)
        AND NEW.rowid <= (SELECT last_rowid FROM analytics_daily_cursor WHERE table_name = 'payment_orders') BEGIN
        UPDATE order_daily_totals
           SET orders_unpaid = orders_unpaid
                 - CASE WHEN OLD.payment_status = 'UNPAID' THEN 1 ELSE 0 END
                 + CASE WHEN NEW.payment_status = 'UNPAID' THEN 1 ELSE 0 END,
               orders_confirmed = orders_confirmed
                 - CASE WHEN OLD.payment_status = 'CONFIRMED' THEN 1 ELSE 0 END
                 + CASE WHEN NEW.payment_status = 'CONFIRMED' THEN 1 ELSE 0 END,
               orders_disputed = orders_disputed
                 - CASE WHEN OLD.payment_status = 'DISPUTED' THEN 1 ELSE 0 END
                 + CASE WHEN NEW.payment_status = 'DISPUTED' THEN 1 ELSE 0 END,
               orders_ever_confirmed = orders_ever_confirmed
                 - CASE WHEN OLD.payment_status IN ('CONFIRMED', 'DISPUTED') THEN 1 ELSE 0 END
                 + CASE WHEN NEW.payment_status IN ('CONFIRMED', 'DISPUTED') THEN 1 ELSE 0 END,
               current_received_amount_cents = current_received_amount_cents
                 - CASE WHEN OLD.payment_status = 'CONFIRMED' THEN COALESCE(OLD.received_amount_cents, 0) ELSE 0 END
                 + CASE WHEN NEW.payment_status = 'CONFIRMED' THEN COALESCE(NEW.received_amount_cents, 0) ELSE 0 END
         WHERE day_index = ${dayExpr("NEW.created_at")}
           AND api_client_id = NEW.api_client_id;
      END;

    CREATE TEMP TRIGGER analytics_delivery_insert AFTER INSERT ON main.webhook_deliveries
      WHEN NEW.rowid <= (SELECT last_rowid FROM analytics_daily_cursor WHERE table_name = 'webhook_deliveries') BEGIN
        INSERT INTO notification_daily_totals (
          day_index, api_client_id, notifications_acknowledged, notifications_failed, notifications_pending
        )
        SELECT ${dayExpr("NEW.created_at")},
               target.api_client_id,
               CASE WHEN NEW.status = 'ACKNOWLEDGED' THEN 1 ELSE 0 END,
               CASE WHEN NEW.status = 'DEAD_LETTER' THEN 1 ELSE 0 END,
               CASE WHEN NEW.status IN ('PENDING', 'LEASED', 'RETRY_WAIT') THEN 1 ELSE 0 END
          FROM main.webhook_targets AS target
         WHERE target.target_id = NEW.target_id
        ON CONFLICT(day_index, api_client_id) DO UPDATE SET
          notifications_acknowledged = notifications_acknowledged + excluded.notifications_acknowledged,
          notifications_failed = notifications_failed + excluded.notifications_failed,
          notifications_pending = notifications_pending + excluded.notifications_pending;
      END;

    CREATE TEMP TRIGGER analytics_delivery_update AFTER UPDATE OF status ON main.webhook_deliveries
      WHEN OLD.status != NEW.status
        AND NEW.rowid <= (SELECT last_rowid FROM analytics_daily_cursor WHERE table_name = 'webhook_deliveries') BEGIN
        UPDATE notification_daily_totals
           SET notifications_acknowledged = notifications_acknowledged
                 - CASE WHEN OLD.status = 'ACKNOWLEDGED' THEN 1 ELSE 0 END
                 + CASE WHEN NEW.status = 'ACKNOWLEDGED' THEN 1 ELSE 0 END,
               notifications_failed = notifications_failed
                 - CASE WHEN OLD.status = 'DEAD_LETTER' THEN 1 ELSE 0 END
                 + CASE WHEN NEW.status = 'DEAD_LETTER' THEN 1 ELSE 0 END,
               notifications_pending = notifications_pending
                 - CASE WHEN OLD.status IN ('PENDING', 'LEASED', 'RETRY_WAIT') THEN 1 ELSE 0 END
                 + CASE WHEN NEW.status IN ('PENDING', 'LEASED', 'RETRY_WAIT') THEN 1 ELSE 0 END
         WHERE day_index = ${dayExpr("NEW.created_at")}
           AND api_client_id = (SELECT target.api_client_id FROM main.webhook_targets AS target WHERE target.target_id = NEW.target_id);
      END;
  `;
}

function getOrInitializeState(connection: DatabaseSync): AnalyticsDailyIndexState {
  let state = indexStates.get(connection);
  if (state) return state;
  connection.exec("SAVEPOINT initialize_analytics_daily");
  try {
    connection.exec(createSchemaAndTriggersSql());
    const maxOrderRowid = connection.prepare("SELECT COALESCE(MAX(rowid), 0) AS last FROM main.payment_orders");
    maxOrderRowid.setReadBigInts(true);
    const maxDeliveryRowid = connection.prepare("SELECT COALESCE(MAX(rowid), 0) AS last FROM main.webhook_deliveries");
    maxDeliveryRowid.setReadBigInts(true);
    const appendOrders = connection.prepare(`
      INSERT INTO order_daily_totals (
        day_index, api_client_id, orders_created, orders_unpaid, orders_confirmed,
        orders_disputed, orders_ever_confirmed, current_received_amount_cents
      )
      SELECT (created_at + ${CHINA_OFFSET_MILLISECONDS}) / ${DAY_MILLISECONDS},
             api_client_id,
             COUNT(*),
             SUM(CASE WHEN payment_status = 'UNPAID' THEN 1 ELSE 0 END),
             SUM(CASE WHEN payment_status = 'CONFIRMED' THEN 1 ELSE 0 END),
             SUM(CASE WHEN payment_status = 'DISPUTED' THEN 1 ELSE 0 END),
             SUM(CASE WHEN payment_status IN ('CONFIRMED', 'DISPUTED') THEN 1 ELSE 0 END),
             COALESCE(SUM(CASE WHEN payment_status = 'CONFIRMED' THEN received_amount_cents ELSE 0 END), 0)
        FROM main.payment_orders NOT INDEXED
       WHERE rowid > ? AND rowid <= ?
       GROUP BY (created_at + ${CHINA_OFFSET_MILLISECONDS}) / ${DAY_MILLISECONDS}, api_client_id
      ON CONFLICT(day_index, api_client_id) DO UPDATE SET
        orders_created = orders_created + excluded.orders_created,
        orders_unpaid = orders_unpaid + excluded.orders_unpaid,
        orders_confirmed = orders_confirmed + excluded.orders_confirmed,
        orders_disputed = orders_disputed + excluded.orders_disputed,
        orders_ever_confirmed = orders_ever_confirmed + excluded.orders_ever_confirmed,
        current_received_amount_cents = current_received_amount_cents + excluded.current_received_amount_cents
    `);
    const appendDeliveries = connection.prepare(`
      INSERT INTO notification_daily_totals (
        day_index, api_client_id, notifications_acknowledged, notifications_failed, notifications_pending
      )
      SELECT (delivery.created_at + ${CHINA_OFFSET_MILLISECONDS}) / ${DAY_MILLISECONDS},
             target.api_client_id,
             SUM(CASE WHEN delivery.status = 'ACKNOWLEDGED' THEN 1 ELSE 0 END),
             SUM(CASE WHEN delivery.status = 'DEAD_LETTER' THEN 1 ELSE 0 END),
             SUM(CASE WHEN delivery.status IN ('PENDING', 'LEASED', 'RETRY_WAIT') THEN 1 ELSE 0 END)
        FROM main.webhook_deliveries AS delivery NOT INDEXED
        CROSS JOIN main.webhook_targets AS target ON target.target_id = delivery.target_id
       WHERE delivery.rowid > ? AND delivery.rowid <= ?
       GROUP BY (delivery.created_at + ${CHINA_OFFSET_MILLISECONDS}) / ${DAY_MILLISECONDS}, target.api_client_id
      ON CONFLICT(day_index, api_client_id) DO UPDATE SET
        notifications_acknowledged = notifications_acknowledged + excluded.notifications_acknowledged,
        notifications_failed = notifications_failed + excluded.notifications_failed,
        notifications_pending = notifications_pending + excluded.notifications_pending
    `);
    const updateCursor = connection.prepare(
      "UPDATE analytics_daily_cursor SET last_rowid = ? WHERE table_name = ?",
    );
    state = {
      phase: "orders",
      ordersLast: 0n,
      deliveriesLast: 0n,
      maxOrderRowid,
      maxDeliveryRowid,
      appendOrders,
      appendDeliveries,
      updateCursor,
    };
    connection.exec("RELEASE initialize_analytics_daily");
  } catch (error) {
    if (connection.isTransaction) {
      connection.exec("ROLLBACK TO initialize_analytics_daily; RELEASE initialize_analytics_daily");
    }
    throw error;
  }
  indexStates.set(connection, state);
  return state;
}

function advanceOneStep(connection: DatabaseSync, state: AnalyticsDailyIndexState): boolean {
  if (state.phase === "ready") return false;
  if (state.phase === "orders") {
    let nextOrdersLast = state.ordersLast;
    let nextPhase: AnalyticsBuildPhase = state.phase;
    connection.exec("SAVEPOINT analytics_orders_slice");
    try {
      const maxRowid = state.maxOrderRowid.get()!.last as bigint;
      if (nextOrdersLast < maxRowid) {
        const end = nextOrdersLast + CHUNK_SIZE < maxRowid ? nextOrdersLast + CHUNK_SIZE : maxRowid;
        state.appendOrders.run(nextOrdersLast, end);
        nextOrdersLast = end;
      }
      if (nextOrdersLast >= maxRowid) {
        state.updateCursor.run(CURSOR_CAUGHT_UP, "payment_orders");
        nextPhase = "deliveries";
      } else {
        state.updateCursor.run(nextOrdersLast, "payment_orders");
      }
      connection.exec("RELEASE analytics_orders_slice");
    } catch (error) {
      if (connection.isTransaction) {
        connection.exec("ROLLBACK TO analytics_orders_slice; RELEASE analytics_orders_slice");
      }
      throw error;
    }
    state.ordersLast = nextOrdersLast;
    state.phase = nextPhase;
    return true;
  }
  if (state.phase === "deliveries") {
    let nextDeliveriesLast = state.deliveriesLast;
    let nextPhase: AnalyticsBuildPhase = state.phase;
    connection.exec("SAVEPOINT analytics_deliveries_slice");
    try {
      const maxRowid = state.maxDeliveryRowid.get()!.last as bigint;
      if (nextDeliveriesLast < maxRowid) {
        const end = nextDeliveriesLast + CHUNK_SIZE < maxRowid ? nextDeliveriesLast + CHUNK_SIZE : maxRowid;
        state.appendDeliveries.run(nextDeliveriesLast, end);
        nextDeliveriesLast = end;
      }
      if (nextDeliveriesLast >= maxRowid) {
        state.updateCursor.run(CURSOR_CAUGHT_UP, "webhook_deliveries");
        nextPhase = "ready";
      } else {
        state.updateCursor.run(nextDeliveriesLast, "webhook_deliveries");
      }
      connection.exec("RELEASE analytics_deliveries_slice");
    } catch (error) {
      if (connection.isTransaction) {
        connection.exec("ROLLBACK TO analytics_deliveries_slice; RELEASE analytics_deliveries_slice");
      }
      throw error;
    }
    state.deliveriesLast = nextDeliveriesLast;
    state.phase = nextPhase;
    return state.phase !== "ready";
  }
  return false;
}

export function indexAnalyticsDaily(connection: DatabaseSync, onePage = false): boolean {
  const existing = indexStates.get(connection);
  if (existing?.phase === "ready") return false;
  if (connection.isTransaction || !supportsAnalyticsDailyIndex(connection)) return false;
  const state = existing ?? getOrInitializeState(connection);
  if (onePage) return advanceOneStep(connection, state);
  while (advanceOneStep(connection, state)) {
    // Drain synchronously for direct non-async callers.
  }
  return false;
}

export function ensureAnalyticsDailyIndex(connection: DatabaseSync): boolean {
  const existing = indexStates.get(connection);
  if (existing?.phase === "ready") return true;
  if (connection.isTransaction || !supportsAnalyticsDailyIndex(connection)) return false;
  indexAnalyticsDaily(connection, false);
  return indexStates.get(connection)?.phase === "ready";
}

export async function warmAnalyticsDailyIndex(database: AppDatabase): Promise<void> {
  while (database.read((connection) => indexAnalyticsDaily(connection, true))) {
    await setImmediate();
  }
}
