import { performance } from "node:perf_hooks";
import type { DatabaseSync } from "node:sqlite";
import { MAX_ORDER_CLOCK_AHEAD_MILLISECONDS } from "../orders/model.ts";
import type { AppDatabase } from "./database.ts";
import { statementFor } from "./statement.ts";

type DatabaseOwner = Pick<AppDatabase, "read" | "write">;

// Keep the expression aligned with payment_orders_scan_tail_idx. A delayed
// expiry sweep updates closed_at, but only an explicit close shortens the window.
export const CHECKOUT_DEADLINE_SQL =
  "(CASE WHEN orders.checkout_status = 'CLOSED' THEN orders.closed_at ELSE orders.expires_at END)";

export class OrderClockError extends Error {
  constructor() {
    super("order clock is out of sync with the system clock");
    this.name = "OrderClockError";
  }
}

const wallTime = statementFor("SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER) AS now_ms");
const savedTime = statementFor("SELECT last_now_ms FROM order_clock WHERE singleton_key = 1");
const stepTime = statementFor(`
  UPDATE order_clock SET last_now_ms = max(last_now_ms, $now)
   WHERE singleton_key = 1 AND last_now_ms <= ${Number.MAX_SAFE_INTEGER}
     AND last_now_ms - $now <= ${MAX_ORDER_CLOCK_AHEAD_MILLISECONDS}
  RETURNING last_now_ms
`);

function checkedTime(now: number): number {
  if (!Number.isSafeInteger(now) || now < 0) {
    throw new RangeError("order clock must return a non-negative safe integer");
  }
  return now;
}

export function databaseTimeMilliseconds(connection: DatabaseSync): number {
  return checkedTime(Number(wallTime(connection).get()!.now_ms));
}

export function storedOrderTime(connection: DatabaseSync): number | bigint | undefined {
  return savedTime(connection).get()?.last_now_ms as number | bigint | undefined;
}

// Guard and advance under the same write lock. On failure the caller re-reads
// the clock to distinguish a missing row, excessive drift and a skipped update.
export function advanceOrderTime(connection: DatabaseSync, now: number): number | bigint | undefined {
  return stepTime(connection).get({ $now: now })?.last_now_ms as number | bigint | undefined;
}

export class OrderClock {
  readonly #wallClockAnchorMs = Date.now();
  readonly #monotonicAnchorMs = performance.now();

  hasDrifted(now: number): boolean {
    const expected = this.#wallClockAnchorMs + (performance.now() - this.#monotonicAnchorMs);
    return Math.abs(now - expected) > MAX_ORDER_CLOCK_AHEAD_MILLISECONDS;
  }

  read(connection: DatabaseSync): number {
    const now = databaseTimeMilliseconds(connection);
    if (this.hasDrifted(now)) throw new OrderClockError();
    return now;
  }
}

export type OrderTimeSource = Pick<OrderClock, "read">;
const clocks = new WeakMap<DatabaseOwner, OrderClock>();

/** 同一数据库的订单和对账共用时间锚，重建网站作用域不会刷新它。 */
export function orderClockForDatabase(database: DatabaseOwner, simulatedTime?: () => number): OrderTimeSource {
  let clock = clocks.get(database);
  if (!clock) {
    clock = new OrderClock();
    clocks.set(database, clock);
  }
  // Never put a preview or test timeline into the shared database clock.
  return simulatedTime ? { read: () => checkedTime(simulatedTime()) } : clock;
}
