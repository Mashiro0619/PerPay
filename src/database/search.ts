import type { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";

export class SearchBusyError extends Error {}

const queues = new WeakMap<DatabaseSync, { tail: Promise<void>; size: number }>();

// Only use for the two authenticated, parameterized keyword listings. Keep
// one scan per database and skip superseded searches before opening a reader.
export async function searchRows<Row>(
  connection: DatabaseSync,
  sql: string,
  parameters: (string | number)[],
  signal: AbortSignal,
): Promise<Row[]> {
  const queue = queues.get(connection) ?? { tail: Promise.resolve(), size: 0 };
  if (queue.size >= 8) throw new SearchBusyError();
  queues.set(connection, queue);
  queue.size++;
  const result = queue.tail.then(() => {
    signal.throwIfAborted();
    const path = connection.location();
    if (!path) throw new Error("search requires a file-backed database");
    return new Promise<Row[]>((resolve, reject) => {
      const source = import.meta.url.endsWith(".ts");
      const worker = new Worker(new URL(source ? "./search-worker.ts" : "./search-worker.js", import.meta.url), {
        workerData: { path, sql, parameters },
        execArgv: source ? ["--experimental-strip-types"] : [],
      });
      let rows: Row[] | undefined;
      let failure: Error | undefined;
      worker.once("message", (value: Row[]) => { rows = value; });
      worker.once("error", error => { failure = error; });
      worker.once("exit", code => {
        if (failure) reject(failure);
        else if (code !== 0 || !rows) reject(new Error("search worker exited before returning a page"));
        else resolve(rows);
      });
    });
  });
  queue.tail = result.then(() => {}, () => {});
  try {
    return await result;
  } finally {
    queue.size--;
  }
}
