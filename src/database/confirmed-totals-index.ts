import type { DatabaseSync, StatementSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";

import type { AppDatabase } from "./database.ts";

const DAY_MILLISECONDS = 86_400_000;
const CHINA_OFFSET_MILLISECONDS = 8 * 3_600_000;
const CHUNK_SIZE = 512n;

interface ConfirmedTotalsIndexState {
  last: bigint;
  readonly latest: StatementSync;
  readonly append: StatementSync;
}

const supportCache = new WeakMap<DatabaseSync, boolean>();
const indexStates = new WeakMap<DatabaseSync, ConfirmedTotalsIndexState>();

/**
 * Check whether the current database enforces append-only outbox_events and immutable
 * payment_orders.api_client_id (true for all v51-v54 application databases, false for
 * minimal unit-test fixtures that omit production triggers).
 */
export function supportsConfirmedTotalsIndex(connection: DatabaseSync): boolean {
  const cached = supportCache.get(connection);
  if (cached !== undefined) return cached;
  const row = connection.prepare(`
    SELECT (
      EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'trigger' AND name = 'outbox_events_no_update')
      AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'trigger' AND name = 'outbox_events_no_delete')
      AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'trigger' AND name = 'payment_orders_snapshot_immutable')
      AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'trigger' AND name = 'payment_orders_no_delete')
    ) AS supported
  `).get() as { supported?: number | bigint } | undefined;
  const supported = Number(row?.supported ?? 0) === 1;
  if (supported) supportCache.set(connection, true);
  return supported;
}

/**
 * Record an already-evaluated capability result from a caller's combined sqlite_schema check
 * so minimal-schema tests do not incur extra schema probes.
 */
export function recordConfirmedTotalsIndexSupport(connection: DatabaseSync, supported: boolean): void {
  if (supported) supportCache.set(connection, true);
}

/**
 * Convert an exact Beijing-midnight [start, end) millisecond range into [startDay, endDay)
 * day indices matching `(created_at + 28800000) / 86400000`.
 */
export function confirmedTotalsDayRange(
  start: number,
  end: number,
): { readonly startDay: number; readonly endDay: number } | null {
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start ||
    (start + CHINA_OFFSET_MILLISECONDS) % DAY_MILLISECONDS !== 0 ||
    (end + CHINA_OFFSET_MILLISECONDS) % DAY_MILLISECONDS !== 0
  ) {
    return null;
  }
  return {
    startDay: (start + CHINA_OFFSET_MILLISECONDS) / DAY_MILLISECONDS,
    endDay: (end + CHINA_OFFSET_MILLISECONDS) / DAY_MILLISECONDS,
  };
}

function getOrInitializeState(connection: DatabaseSync): ConfirmedTotalsIndexState {
  let state = indexStates.get(connection);
  if (state) return state;
  connection.exec("SAVEPOINT initialize_confirmed_totals");
  try {
    connection.exec(`
      CREATE TEMP TABLE confirmed_daily_totals (
        day_index INTEGER NOT NULL,
        api_client_id TEXT NOT NULL,
        confirmed_count INTEGER NOT NULL,
        confirmed_amount_cents INTEGER NOT NULL,
        PRIMARY KEY (day_index, api_client_id)
      ) WITHOUT ROWID;
    `);
    const latest = connection.prepare("SELECT COALESCE(MAX(rowid), 0) AS last FROM main.outbox_events");
    latest.setReadBigInts(true);
    const append = connection.prepare(`
      INSERT INTO confirmed_daily_totals (day_index, api_client_id, confirmed_count, confirmed_amount_cents)
      SELECT (e.created_at + ${CHINA_OFFSET_MILLISECONDS}) / ${DAY_MILLISECONDS},
             o.api_client_id,
             COUNT(*),
             COALESCE(SUM(json_extract(e.payload_json, '$.received_amount_cents')), 0)
        FROM main.outbox_events AS e
        CROSS JOIN main.payment_orders AS o ON o.order_id = e.aggregate_id
       WHERE e.rowid > ? AND e.rowid <= ?
         AND e.event_type = 'PAYMENT_CONFIRMED'
       GROUP BY (e.created_at + ${CHINA_OFFSET_MILLISECONDS}) / ${DAY_MILLISECONDS}, o.api_client_id
      ON CONFLICT(day_index, api_client_id) DO UPDATE SET
        confirmed_count = confirmed_count + excluded.confirmed_count,
        confirmed_amount_cents = confirmed_amount_cents + excluded.confirmed_amount_cents
    `);
    state = { last: 0n, latest, append };
    connection.exec("RELEASE initialize_confirmed_totals");
  } catch (error) {
    if (connection.isTransaction) connection.exec("ROLLBACK TO initialize_confirmed_totals; RELEASE initialize_confirmed_totals");
    throw error;
  }
  indexStates.set(connection, state);
  return state;
}

/**
 * Incrementally advance the connection-scoped confirmed_daily_totals projection.
 * When `onePage` is true, indexes at most one chunk and returns whether more rows remain.
 */
export function indexConfirmedTotals(connection: DatabaseSync, onePage = false): boolean {
  if (connection.isTransaction || !supportsConfirmedTotalsIndex(connection)) return false;
  const state = getOrInitializeState(connection);
  const last = state.latest.get()!.last as bigint;
  while (state.last < last) {
    const end = state.last + CHUNK_SIZE < last ? state.last + CHUNK_SIZE : last;
    state.append.run(state.last, end);
    state.last = end;
    if (onePage) break;
  }
  return state.last < last;
}

/** Ensure confirmed_daily_totals is caught up and usable for the current read. */
export function ensureConfirmedTotalsIndex(connection: DatabaseSync): boolean {
  if (connection.isTransaction || !supportsConfirmedTotalsIndex(connection)) return false;
  indexConfirmedTotals(connection, false);
  return true;
}

/** Warm confirmed_daily_totals in short event-loop-yielding slices before an HTTP read. */
export async function warmConfirmedTotalsIndex(database: AppDatabase): Promise<void> {
  while (database.read((connection) => indexConfirmedTotals(connection, true))) {
    await setImmediate();
  }
}
