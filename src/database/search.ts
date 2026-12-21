import type { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import type { OrderCsvOptions } from "../http/order-csv.ts";

export class SearchBusyError extends Error {}

const queues = new WeakMap<DatabaseSync, { tail: Promise<void>; size: number }>();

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
  const queue = queues.get(connection) ?? { tail: Promise.resolve(), size: 0 };
  if (queue.size >= 8) throw new SearchBusyError();
  queues.set(connection, queue);
  queue.size++;
  const result = queue.tail.then(() => {
    signal.throwIfAborted();
    const path = connection.location();
    if (!path) throw new Error("search requires a file-backed database");
    return new Promise<Result>((resolve, reject) => {
      const source = import.meta.url.endsWith(".ts");
      const worker = new Worker(new URL(source ? "./search-worker.ts" : "./search-worker.js", import.meta.url), {
        workerData: { path, sql, parameters, ...options },
        execArgv: source ? ["--experimental-strip-types"] : [],
      });
      let output: Result | undefined;
      let failure: Error | undefined;
      worker.once("message", (value: Result) => { output = value; });
      worker.once("error", error => { failure = error; });
      worker.once("exit", code => {
        if (failure) reject(failure);
        else if (code !== 0 || output === undefined) reject(new Error("read worker exited before returning a result"));
        else resolve(output);
      });
    });
  });
  queue.tail = result.then(() => {}, () => {});
  try {
    const value = await result;
    signal.throwIfAborted();
    return value;
  } finally {
    queue.size--;
  }
}
