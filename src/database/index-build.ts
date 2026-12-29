import type { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import type { AppDatabase } from "./database.ts";

type Source = "ledger_entries" | "outbox_events" | "payment_orders" | "webhook_deliveries" | "financial_exceptions" | "ledger_conflicts";

/** Index setup and each multi-statement slice must either finish or be retryable. */
export function indexSavepoint<T>(connection: DatabaseSync, apply: () => T): T {
  connection.exec("SAVEPOINT build_temp_index");
  try {
    const result = apply();
    connection.exec("RELEASE build_temp_index");
    return result;
  } catch (error) {
    if (connection.isTransaction) connection.exec("ROLLBACK TO build_temp_index; RELEASE build_temp_index");
    throw error;
  }
}

/** The caller decides when to sample the upper bound and publish a completed slice. */
export function prepareRowidScan(connection: DatabaseSync, table: Source, insertSql: string, pageSize: 256n | 512n = 512n) {
  const latest = connection.prepare(`SELECT COALESCE(MAX(rowid), 0) AS last FROM main.${table}`);
  latest.setReadBigInts(true);
  const insert = connection.prepare(insertSql);
  return {
    table,
    maximum: () => latest.get()!.last as bigint,
    append(last: bigint, maximum: bigint) {
      if (last >= maximum) return last;
      const end = last + pageSize < maximum ? last + pageSize : maximum;
      insert.run(last, end);
      return end;
    },
  };
}

// Unlike a one-time build, a queue must consume later inserts, including
// backdated entries. Triggers keep rows already seen by this connection current.
export function queueIndex(source: Source, initialize: string, append: string) {
  const indexes = new WeakMap<DatabaseSync, { last: bigint; scan: ReturnType<typeof prepareRowidScan> }>();
  return (db: DatabaseSync, onePage = false) => {
    if (db.isTransaction) throw new Error("queue refresh must run outside a transaction");
    let index = indexes.get(db);
    if (!index) {
      index = indexSavepoint(db, () => {
        db.exec(initialize);
        return { last: 0n, scan: prepareRowidScan(db, source, append, 256n) };
      });
      indexes.set(db, index);
    }
    const maximum = index.scan.maximum();
    while (index.last < maximum) {
      index.last = index.scan.append(index.last, maximum);
      if (onePage) break;
    }
    return index.last < maximum;
  };
}

export async function warmIndex(
  database: AppDatabase,
  advance: (connection: DatabaseSync, onePage: boolean) => boolean,
): Promise<void> {
  while (database.read(connection => advance(connection, true))) await setImmediate();
}

/** A confirmed capability lasts for the connection. Retry missing features after initialization. */
export function indexRequirement(sql: string) {
  const verified = new WeakSet<DatabaseSync>();
  return {
    sql,
    supports(connection: DatabaseSync, observed?: boolean): boolean {
      if (observed === undefined && verified.has(connection)) return true;
      const available = observed ?? Number(connection.prepare(`SELECT (${sql}) AS supported`).get()?.supported) === 1;
      if (available) verified.add(connection);
      return available;
    },
  };
}

/** A step returns true if it needs another slice. A thrown step stays pending. */
export type IndexStep = () => boolean | void;

/** Once built, these indexes are kept current by triggers on the same connection. */
export function triggerIndex(
  requirement: ReturnType<typeof indexRequirement> | null,
  initialize: (connection: DatabaseSync) => IndexStep[],
) {
  // Missing means cold. An empty queue is ready and retains no build statements.
  const queues = new WeakMap<DatabaseSync, IndexStep[]>();
  const ready = (connection: DatabaseSync) => queues.get(connection)?.length === 0;

  function advance(connection: DatabaseSync, onePage = false): boolean {
    let steps = queues.get(connection);
    if (steps?.length === 0 || connection.isTransaction || (requirement && !requirement.supports(connection))) return false;
    if (!steps) {
      steps = indexSavepoint(connection, () => initialize(connection));
      queues.set(connection, steps);
    }
    while (steps.length) {
      const more = steps[0]!();
      if (!more) steps.shift();
      if (onePage) break;
    }
    return steps.length > 0;
  }

  return {
    advance,
    ready,
    ensure(connection: DatabaseSync) {
      advance(connection);
      return ready(connection);
    },
    warm: (database: AppDatabase) => warmIndex(database, advance),
  };
}

/** A single transaction installs both the projection and its maintenance triggers. */
export function immediateIndex(sql: string) {
  return triggerIndex(null, connection => {
    connection.exec(sql);
    return [];
  });
}
