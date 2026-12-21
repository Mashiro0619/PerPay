import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";

// Each export or search reads a single WAL snapshot.
const { path, sql, parameters, csv } = workerData;
const db = new DatabaseSync(path, { readOnly: true, defensive: true, readBigInts: true });
try {
  db.exec("PRAGMA query_only = ON; PRAGMA trusted_schema = OFF");
  const rows = db.prepare(sql).all(...parameters);
  parentPort!.postMessage(csv ? (await import("../http/order-csv.ts")).renderOrderCsv(rows, csv) : rows);
} finally {
  db.close();
}
