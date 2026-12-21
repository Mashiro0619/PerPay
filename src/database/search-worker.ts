import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";

// Only return a single statement's WAL snapshot. Never mix prefix and full results.
const { path, sql, parameters, csv, prefix } = workerData;
const db = new DatabaseSync(path, { readOnly: true, defensive: true, readBigInts: true });
try {
  db.exec("PRAGMA query_only = ON; PRAGMA trusted_schema = OFF");
  const page = prefix && db.prepare(prefix.sql).all(...prefix.parameters);
  const rows = page && page.length > prefix.limit ? page : db.prepare(sql).all(...parameters);
  parentPort!.postMessage(csv ? (await import("../http/order-csv.ts")).renderOrderCsv(rows, csv) : rows);
} finally {
  db.close();
}
