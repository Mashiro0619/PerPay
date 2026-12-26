// SPDX-License-Identifier: MIT
import type { DatabaseSync, StatementSync } from "node:sqlite";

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
