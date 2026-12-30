import { on } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import { preparePaymentIdentity } from "../reconciliation/payment-identity.ts";
import { ListQueryError } from "../shared/list-query.ts";
import { configureTemporaryStorage } from "./connection.ts";
import type { ReadJob } from "./search.ts";

const port = parentPort!;
let pages: DatabaseSync | undefined;
let audit: typeof import("../audit/query.ts") | undefined;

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

// The model owns a single synchronous read. End the snapshot before CPU-only
// CSV formatting or transferring data back to the HTTP thread.
function read<T>(operation: (connection: DatabaseSync) => T): T {
  if (!pages) {
    pages = openReader();
    preparePaymentIdentity(pages);
  }
  const db = pages;
  db.exec("BEGIN");
  try {
    return operation(db);
  } finally {
    if (db.isTransaction) db.exec("ROLLBACK");
  }
}

async function run(job: ReadJob, transfer: ArrayBuffer[]) {
  if (job.kind === "sql") {
    // A caller-supplied statement can change connection-local settings.
    // Never let those survive a request or reach the shared connection.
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

  if (job.kind === "ledger") {
    const { readAdminLedgerPage } = await import("../ledger/admin-query.ts");
    return readAdminLedgerPage({ read }, job.query);
  }
  if (job.kind === "manualOrderPage" || job.kind === "manualLedgerPage" || job.kind === "paymentMatchHistoryPage") {
    const { ReconciliationPages } = await import("../reconciliation/store.ts");
    const review = new ReconciliationPages({ read });
    if (job.kind === "manualOrderPage") return review.manualOrderPage(...job.args);
    if (job.kind === "manualLedgerPage") return review.manualLedgerPage(...job.args);
    return review.paymentMatchHistoryPage(...job.args);
  }
  audit ??= await import("../audit/query.ts");
  if (job.kind === "audit-page") return audit.queryAuditEvents({ read }, job.query, job.now);

  // Encode large reports here so the HTTP thread only receives ownership of the bytes.
  const { csv, summary } = audit.exportAuditEvents({ read }, job.input, job.now);
  const bytes = new TextEncoder().encode(csv);
  transfer.push(bytes.buffer);
  return { csv: bytes, summary };
}

try {
  for await (const [job] of on(port, "message")) {
    if (job === null) break;
    try {
      const transfer: ArrayBuffer[] = [];
      const value = await run(job, transfer);
      port.postMessage({ value }, transfer);
    } catch (error) {
      if (error instanceof ListQueryError) {
        port.postMessage({ validation: error.message });
      } else if (audit && error instanceof audit.AuditQueryError) {
        const { status, code, message } = error;
        port.postMessage({ auditError: { status, code, message } });
      } else {
        throw error;
      }
    }
  }
} finally {
  pages?.close();
  port.close();
}
