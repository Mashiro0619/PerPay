import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";

// One statement, one WAL snapshot. No shared writer, lease or TEMP state.
const { path, sql, parameters } = workerData;
const db = new DatabaseSync(path, { readOnly: true, defensive: true, readBigInts: true });
try {
  db.exec("PRAGMA query_only = ON; PRAGMA trusted_schema = OFF");
  parentPort!.postMessage(db.prepare(sql).all(...parameters));
} finally {
  db.close();
}
