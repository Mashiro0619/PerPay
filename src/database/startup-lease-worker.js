// SPDX-License-Identifier: MIT
// @ts-check
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
/** @import { HeartbeatMessage, StartupLeaseHeartbeatOptions } from "./startup-lease-heartbeat.ts" */

if (!parentPort) throw new Error("startup heartbeat requires a worker port");
const port = parentPort;
/** @type {StartupLeaseHeartbeatOptions} */
const options = workerData;
const connection = new DatabaseSync(options.databasePath, {
  timeout: options.sqliteTimeoutMilliseconds,
  readBigInts: true,
  defensive: true,
});
let stopped = false;
/** @type {NodeJS.Timeout | undefined} */
let timer;

/** @param {HeartbeatMessage} message */
function send(message) {
  port.postMessage(message);
}

/** @param {HeartbeatMessage} message */
function finish(message) {
  stopped = true;
  clearInterval(timer);
  try {
    connection.close();
  } catch (error) {
    if (message.kind !== "lost") throw error;
  }
  send(message);
}

function renew(handoff = false) {
  if (stopped) return false;
  try {
    const result = connection.prepare(
      "UPDATE app_lease SET expires_at = ? WHERE lease_key = ? AND owner_token = ?",
    ).run(Date.now() + options.leaseTtlMilliseconds, options.leaseKey, options.leaseToken);
    if (Number(result.changes) === 1) return true;
  } catch {
    if (handoff) finish({ kind: "lost", message: "database lease could not be renewed before heartbeat handoff" });
    return false;
  }
  finish({ kind: "lost", message: "database lease ownership changed during startup" });
  return false;
}

function start() {
  if (renew()) {
    timer = setInterval(renew, options.intervalMilliseconds);
    send({ kind: "ready" });
  } else if (!stopped) {
    // The regular interval can be as long as the entire startup handshake.
    timer = setTimeout(start, Math.min(options.intervalMilliseconds, 250));
  }
}

port.on("message", message => {
  if (message?.kind !== "stop" || stopped) return;
  if (message.renewBeforeStopping && !renew(true)) return;
  finish({ kind: "stopped" });
});

start();
