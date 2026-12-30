import { on } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import { ListQueryError } from "../shared/list-query.ts";
import { configureTemporaryStorage } from "./connection.ts";
import type { ReadJob } from "./search.ts";

const port = parentPort!;
let pages: DatabaseSync | undefined;

function openReader() {
  const db = new DatabaseSync(workerData, { readOnly: true, defensive: true, readBigInts: true });
  try {
    configureTemporaryStorage(db);
    db.exec("PRAGMA query_only = ON; PRAGMA trusted_schema = OFF");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

async function run(job: ReadJob) {
  if (job.kind === "sql") {
    // A caller-supplied statement can change connection-local settings.
    // Never let those survive a request or reach the ledger connection.
    const db = openReader();
    const { prefix } = job;
    let rows;
    try {
      const page = prefix && db.prepare(prefix.sql).all(...prefix.parameters);
      rows = page && page.length > prefix.limit ? page : db.prepare(job.sql).all(...job.parameters);
    } finally {
      db.close();
    }
    return job.csv ? (await import("../http/order-csv.ts")).renderOrderCsv(rows, job.csv) : rows;
  }

  const { readAdminLedgerPage } = await import("../ledger/admin-query.ts");
  const db = pages ??= openReader();
  // Source identities, custom functions and the grouped page must all see
  // one WAL snapshot. Leave no read transaction open between requests.
  db.exec("BEGIN");
  try {
    return readAdminLedgerPage({ read: operation => operation(db) }, job.query);
  } finally {
    if (db.isTransaction) db.exec("ROLLBACK");
  }
}

try {
  for await (const [job] of on(port, "message")) {
    if (job === null) break;
    try {
      port.postMessage({ value: await run(job) });
    } catch (error) {
      if (!(error instanceof ListQueryError)) throw error;
      port.postMessage({ validation: error.message });
    }
  }
} finally {
  pages?.close();
  port.close();
}
