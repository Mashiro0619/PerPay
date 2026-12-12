import type { DatabaseSync, StatementSync } from "node:sqlite";

/**
 * Both journals are append-only. Index new rows in insertion order, even if a
 * receipt was backdated. TEMP triggers track changes to already indexed work
 * in the transaction that made the change. On reopen, rebuild from the journal.
 */
export function queueIndex(
  source: "outbox_events" | "ledger_entries",
  initialize: string,
  append: string,
) {
  const indexes = new WeakMap<DatabaseSync, {
    last: bigint;
    readonly latest: StatementSync;
    readonly append: StatementSync;
  }>();
  return (db: DatabaseSync, onePage = false): boolean => {
    // The in-memory cursor must never advance over rows that may roll back.
    // Each append runs as a single autocommit statement on this connection.
    if (db.isTransaction) throw new Error("queue refresh must run outside a transaction");
    let index = indexes.get(db);
    if (!index) {
      db.exec("SAVEPOINT initialize_queue");
      try {
        db.exec(initialize);
        const latest = db.prepare(`SELECT COALESCE(MAX(rowid), 0) AS last FROM ${source}`);
        latest.setReadBigInts(true);
        index = { last: 0n, latest, append: db.prepare(append) };
        db.exec("RELEASE initialize_queue");
      } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
      }
      indexes.set(db, index);
    }
    const last = index.latest.get()!.last as bigint;
    while (index.last < last) {
      const end = index.last + 256n < last ? index.last + 256n : last;
      index.append.run(index.last, end);
      index.last = end;
      if (onePage) break;
    }
    return index.last < last;
  };
}
