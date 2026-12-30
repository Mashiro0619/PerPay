import { on } from "node:events";
import type { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import type { AuditExportSummary, AuditPageQuery } from "../audit/query.ts";
import type { AuditEventPage } from "../shared/audit.ts";
import type { OrderCsvOptions } from "../http/order-csv.ts";
import type { AdminLedgerPage, AdminLedgerQuery } from "../ledger/admin-query.ts";
import type { ReconciliationPages } from "../reconciliation/store.ts";
import { ListQueryError } from "../shared/list-query.ts";

export class SearchBusyError extends Error {}

interface SearchPrefix {
  sql: string;
  parameters: (string | number)[];
  limit: number;
}

// Only the read-only projection methods cross the worker boundary.
export type ReviewJob = {
  [K in keyof ReconciliationPages]: { kind: K; args: Parameters<ReconciliationPages[K]> }
}[keyof ReconciliationPages];

export type ReadJob =
  | ReviewJob
  | { kind: "sql"; sql: string; parameters: (string | number)[]; csv?: OrderCsvOptions; prefix?: SearchPrefix | undefined }
  | { kind: "ledger"; query: AdminLedgerQuery }
  | { kind: "audit-page"; query: AuditPageQuery; now: number }
  | { kind: "audit-export"; input: unknown; now: number };

interface ReadQueue {
  idle?: PromiseWithResolvers<void>;
  readonly waiting: Set<PromiseWithResolvers<void>>;
  searches: number;
  reader?: ReturnType<typeof startReader>;
  validate?: () => void;
  closing?: Promise<void>;
}

const queues = new WeakMap<DatabaseSync, ReadQueue>();
const emptyQueue = (): ReadQueue => ({ waiting: new Set(), searches: 0 });

function startReader(path: string) {
  const source = import.meta.url.endsWith(".ts");
  const worker = new Worker(new URL(source ? "./search-worker.ts" : "./search-worker.js", import.meta.url), {
    execArgv: source ? ["--experimental-strip-types"] : [],
    workerData: path,
  });
  const exited = new Promise<void>(resolve => worker.once("exit", () => resolve()));
  worker.on("messageerror", () => { void worker.terminate(); });
  return { worker, exited, replies: on(worker, "message", { close: ["exit"] }) };
}

async function stopReader(queue: ReadQueue) {
  const reader = queue.reader;
  if (!reader) return;
  delete queue.reader;
  reader.worker.ref();
  try {
    reader.worker.postMessage(null);
  } catch {
    await reader.worker.terminate();
  }
  await reader.exited;
}

// The HTTP host drains admitted requests before releasing its database.
// Standalone callers own no long-lived worker and release it after each burst.
export function retainReader(connection: DatabaseSync, validate: () => void) {
  if (queues.has(connection)) throw new Error("database reader is already in use");
  const queue: ReadQueue = { ...emptyQueue(), validate };
  queues.set(connection, queue);
  return () => queue.closing ??= (async () => {
    await queue.idle?.promise;
    await stopReader(queue);
  })();
}

export function readReviewPage<Job extends ReviewJob>(
  connection: DatabaseSync,
  job: Job,
  signal: AbortSignal,
): Promise<ReturnType<ReconciliationPages[Job["kind"]]>> {
  return readInWorker(connection, job, signal);
}

export function readLedgerPage(
  connection: DatabaseSync,
  query: AdminLedgerQuery,
  signal: AbortSignal,
): Promise<AdminLedgerPage> {
  return readInWorker(connection, { kind: "ledger", query }, signal);
}

export function readAuditPage(
  connection: DatabaseSync,
  query: AuditPageQuery,
  now: number,
  signal: AbortSignal,
): Promise<AuditEventPage> {
  return readInWorker(connection, { kind: "audit-page", query, now }, signal);
}

export function readAuditExport(
  connection: DatabaseSync,
  input: unknown,
  now: number,
  signal: AbortSignal,
): Promise<{ csv: Uint8Array<ArrayBuffer>; summary: AuditExportSummary }> {
  return readInWorker(connection, { kind: "audit-export", input, now }, signal);
}

export function searchRows<Row>(
  connection: DatabaseSync,
  sql: string,
  parameters: (string | number)[],
  signal: AbortSignal,
  prefix?: SearchPrefix,
): Promise<Row[]> {
  return readInWorker(connection, { kind: "sql", sql, parameters, prefix }, signal);
}

export function readOrderCsv(
  connection: DatabaseSync,
  sql: string,
  parameters: (string | number)[],
  signal: AbortSignal,
  csv: OrderCsvOptions,
): Promise<string | null> {
  return readInWorker(connection, { kind: "sql", sql, parameters, csv }, signal);
}

// Only the current reader owns the reply channel. Queued cancellations can
// leave immediately. An in-flight query consumes its reply even if discarded.
async function acquire(queue: ReadQueue, signal: AbortSignal) {
  if (!queue.idle) {
    queue.idle = Promise.withResolvers<void>();
    return;
  }
  const turn = Promise.withResolvers<void>();
  queue.waiting.add(turn);
  const cancel = () => {
    if (queue.waiting.delete(turn)) turn.reject(signal.reason);
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    await turn.promise;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

async function release(connection: DatabaseSync, queue: ReadQueue) {
  // A standalone reader may be closing when the next request arrives.
  // Keep its turn reserved until the old connection is actually gone.
  if (!queue.validate && !queue.waiting.size) await stopReader(queue);
  const next = queue.waiting.values().next().value;
  if (next) {
    queue.waiting.delete(next);
    next.resolve();
    return;
  }
  queue.idle!.resolve();
  delete queue.idle;
  if (queue.validate) queue.reader?.worker.unref();
  else queues.delete(connection);
}

async function readInWorker<Result>(connection: DatabaseSync, job: ReadJob, signal: AbortSignal): Promise<Result> {
  const queue = queues.get(connection) ?? emptyQueue();
  if (queue.closing) throw new Error("database reader is closing");
  // Read models do not consume the existing eight-slot search/export quota.
  const search = job.kind === "sql";
  if (search && queue.searches >= 8) throw new SearchBusyError();
  signal.throwIfAborted();
  queues.set(connection, queue);
  if (search) queue.searches++;
  let value: Result;
  let acquired = false;
  try {
    await acquire(queue, signal);
    acquired = true;
    signal.throwIfAborted();
    let reply;
    try {
      queue.validate?.();
      const path = connection.location();
      if (!path) throw new Error("search requires a file-backed database");
      const reader = queue.reader ??= startReader(path);
      reader.worker.ref();
      reader.worker.postMessage(job);
      reply = await reader.replies.next();
      if (reply.done || !reply.value[0]) throw new Error("read worker exited before returning a result");
      queue.validate?.();
    } catch (error) {
      await stopReader(queue);
      throw error;
    }
    signal.throwIfAborted();
    const message = reply.value[0];
    if (message.validation) throw new ListQueryError(message.validation);
    if (message.auditError) {
      const { AuditQueryError } = await import("../audit/query.ts");
      const { status, code, message: text } = message.auditError;
      throw new AuditQueryError(status, code, text);
    }
    value = message.value as Result;
  } finally {
    if (search) queue.searches--;
    if (acquired) await release(connection, queue);
  }
  signal.throwIfAborted();
  return value;
}
