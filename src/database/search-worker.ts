import { on } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { parentPort } from "node:worker_threads";

// The worker can serve a burst, but each read owns its connection and WAL snapshot.
// Reply only after close, so the caller may safely release the final worker.
const port = parentPort!;
for await (const [job] of on(port, "message")) {
  const { path, sql, parameters, csv, prefix } = job;
  const db = new DatabaseSync(path, { readOnly: true, defensive: true, readBigInts: true });
  let rows;
  try {
    db.exec("PRAGMA query_only = ON; PRAGMA trusted_schema = OFF");
    const page = prefix && db.prepare(prefix.sql).all(...prefix.parameters);
    rows = page && page.length > prefix.limit ? page : db.prepare(sql).all(...parameters);
  } finally {
    db.close();
  }
  port.postMessage(csv ? (await import("../http/order-csv.ts")).renderOrderCsv(rows, csv) : rows);
}
