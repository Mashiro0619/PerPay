// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { ReconciliationHttpFixture } from "../test/reconciliation-http-fixture.ts";

type Row = Record<string, SQLInputValue>;
const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';

function prepareClone(db: DatabaseSync, table: string) {
  const template = db.prepare(`SELECT * FROM ${quote(table)} LIMIT 1`).get() as Row | undefined;
  assert.ok(template, table);
  const columns = Object.keys(template);
  const statement = db.prepare(
    `INSERT INTO ${quote(table)} (${columns.map(quote).join(",")}) VALUES (${columns.map(() => "?").join(",")})`,
  );
  return {
    template,
    insert(changes: Row) {
      statement.run(...columns.map(key => Object.hasOwn(changes, key) ? changes[key]! : template[key]!));
    },
  };
}

// Only for disposable read benchmarks. Restoring the triggers is part of the same
// transaction as loading the rows. Any failure rolls the entire projection back.
export function loadReadProjections(
  fixture: ReconciliationHttpFixture,
  load: (clone: (table: string) => ReturnType<typeof prepareClone>) => void,
) {
  fixture.database.write(db => {
    const triggers = db.prepare("SELECT name, sql FROM sqlite_master WHERE type='trigger'").all() as { name: string; sql: string }[];
    for (const { name } of triggers) db.exec("DROP TRIGGER " + quote(name));
    load(table => prepareClone(db, table));
    for (const { sql } of triggers) db.exec(sql);
  });
}
