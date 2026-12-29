import { on } from "node:events";
import type { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import type { OrderCsvOptions } from "../http/order-csv.ts";

export class SearchBusyError extends Error {}

interface SearchQueue {
  tail: Promise<void>;
  size: number;
  reader?: ReturnType<typeof startReader>;
}

const queues = new WeakMap<DatabaseSync, SearchQueue>();

function startReader() {
  const source = import.meta.url.endsWith(".ts");
  const worker = new Worker(new URL(source ? "./search-worker.ts" : "./search-worker.js", import.meta.url), {
    execArgv: source ? ["--experimental-strip-types"] : [],
  });
  return { worker, replies: on(worker, "message", { close: ["exit"] }) };
}

function stopReader(queue: SearchQueue) {
  const reader = queue.reader;
  delete queue.reader;
  return reader?.worker.terminate();
}

interface SearchPrefix {
  sql: string;
  parameters: (string | number)[];
  limit: number;
}

export function searchRows<Row>(
  connection: DatabaseSync,
  sql: string,
  parameters: (string | number)[],
  signal: AbortSignal,
  prefix?: SearchPrefix,
): Promise<Row[]> {
  return readInWorker<Row[]>(connection, sql, parameters, signal, { prefix });
}

export function readOrderCsv(
  connection: DatabaseSync,
  sql: string,
  parameters: (string | number)[],
  signal: AbortSignal,
  csv: OrderCsvOptions,
): Promise<string | null> {
  return readInWorker<string | null>(connection, sql, parameters, signal, { csv });
}

// Bound concurrent scans across keyword listings and exports on the same database.
async function readInWorker<Result>(
  connection: DatabaseSync,
  sql: string,
  parameters: (string | number)[],
  signal: AbortSignal,
  options: { csv?: OrderCsvOptions; prefix?: SearchPrefix | undefined },
): Promise<Result> {
  const queue: SearchQueue = queues.get(connection) ?? { tail: Promise.resolve(), size: 0 };
  if (queue.size >= 8) throw new SearchBusyError();
  queues.set(connection, queue);
  queue.size++;
  const result = queue.tail.then(async () => {
    signal.throwIfAborted();
    const path = connection.location();
    if (!path) throw new Error("search requires a file-backed database");
    const reader = queue.reader ??= startReader();
    try {
      reader.worker.postMessage({ path, sql, parameters, ...options });
      const reply = await reader.replies.next();
      if (reply.done || reply.value[0] === undefined) throw new Error("read worker exited before returning a result");
      return reply.value[0] as Result;
    } catch (error) {
      await stopReader(queue);
      throw error;
    }
  });
  queue.tail = result.then(() => {}, () => {});

  let value: Result;
  try {
    value = await result;
  } finally {
    if (--queue.size === 0) {
      queues.delete(connection);
      await stopReader(queue);
    }
  }
  signal.throwIfAborted();
  return value;
}
