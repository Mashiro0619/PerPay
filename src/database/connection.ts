import { DatabaseSync, type DatabaseSyncOptions } from "node:sqlite";
import { statementFor } from "./statement.ts";

/** Keep integrity-query intermediates under the same policy as the application. */
export function configureTemporaryStorage(connection: DatabaseSync): void {
  connection.exec("PRAGMA temp_store = MEMORY");
  const row = connection.prepare("PRAGMA temp_store").get() as { temp_store: bigint | number };
  if (Number(row.temp_store) !== 2) throw new Error("SQLite temp_store assertion failed: expected MEMORY");
}

export function openIntegrityDatabase(path: string, options: DatabaseSyncOptions): DatabaseSync {
  const connection = new DatabaseSync(path, options);
  try {
    configureTemporaryStorage(connection);
    return connection;
  } catch (error) {
    connection.close();
    throw error;
  }
}

const tableProbe = statementFor("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");

export function tableExists(database: DatabaseSync, name: string): boolean {
  return tableProbe(database).get(name) !== undefined;
}

export function hasTables(database: DatabaseSync, names: readonly string[]): boolean {
  return names.every(name => tableExists(database, name));
}

/** Synchronous maintenance and bootstrap writes. AppDatabase.write also
 * enforces application ownership and rolls back audit context. */
export function immediateTransaction(database: DatabaseSync, operation: () => undefined): void {
  database.exec("BEGIN IMMEDIATE");
  try {
    operation();
    database.exec("COMMIT");
  } catch (error) {
    if (database.isTransaction) database.exec("ROLLBACK");
    throw error;
  }
}
