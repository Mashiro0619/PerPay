import type { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import type { AppDatabase } from "./database.ts";

const CHUNK_SIZE = 512n;
type Source = "outbox_events" | "payment_orders" | "webhook_deliveries" | "financial_exceptions" | "ledger_conflicts";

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
export function prepareRowidScan(connection: DatabaseSync, table: Source, insertSql: string) {
  const latest = connection.prepare(`SELECT COALESCE(MAX(rowid), 0) AS last FROM main.${table}`);
  latest.setReadBigInts(true);
  const insert = connection.prepare(insertSql);
  return {
    table,
    maximum: () => latest.get()!.last as bigint,
    append(last: bigint, maximum: bigint) {
      if (last >= maximum) return last;
      const end = last + CHUNK_SIZE < maximum ? last + CHUNK_SIZE : maximum;
      insert.run(last, end);
      return end;
    },
  };
}

export async function warmIndex(
  database: AppDatabase,
  advance: (connection: DatabaseSync, onePage: boolean) => boolean,
): Promise<void> {
  while (database.read(connection => advance(connection, true))) await setImmediate();
}
