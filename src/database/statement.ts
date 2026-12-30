// SPDX-License-Identifier: MIT
import type { DatabaseSync, StatementSync } from "node:sqlite";

type ColumnName<Key extends string> = Key extends `${infer Head}${infer Tail}`
  ? `${Head extends Lowercase<Head> ? Head : `_${Lowercase<Head>}`}${ColumnName<Tail>}`
  : Key;

type StoredValue<T> = T extends number | boolean ? number | bigint : T;

// Only for direct scalar columns. Aliases, nullable joins and encoded values
// belong in the query's own row type. Keep runtime validation in the mapper.
export type StoredColumns<T extends Record<keyof T, string | number | boolean | null>> = {
  readonly [K in keyof T & string as ColumnName<K>]: StoredValue<T[K]>;
};

/** Declare a fixed hot query once. Each connection binds fresh inputs on every synchronous call. */
export function statementFor(sql: string) {
  const statements = new WeakMap<DatabaseSync, StatementSync>();
  return (db: DatabaseSync) => {
    let statement = statements.get(db);
    if (!statement) {
      statement = db.prepare(sql);
      statements.set(db, statement);
    }
    return statement;
  };
}

/** For changing filters, keep only the last statement per connection. Never cache rows or bindings. */
export function lastStatement() {
  const previous = new WeakMap<DatabaseSync, StatementSync>();
  return (db: DatabaseSync, sql: string) => {
    const cached = previous.get(db);
    if (cached?.sourceSQL === sql) return cached;
    const statement = db.prepare(sql);
    previous.set(db, statement);
    return statement;
  };
}

/** Map the current row on every lookup, including repeat reads in a write transaction. */
export function readByKey<Row, Value>(sql: string, map: (row: Row) => Value) {
  const statement = statementFor(sql);
  return (connection: DatabaseSync, key: string): Value | null => {
    const row = statement(connection).get(key) as Row | undefined;
    return row ? map(row) : null;
  };
}

export function assertChangedOnce(changes: bigint | number, action: string): void {
  if (Number(changes) !== 1) throw new Error(`${action} changed ${String(changes)} rows`);
}
