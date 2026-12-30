import { Worker } from "node:worker_threads";

const HANDOFF_TIMEOUT = 10_000;
const CLEANUP_TIMEOUT = 1_000;

export type HeartbeatMessage =
  | { readonly kind: "ready" | "stopped" }
  | { readonly kind: "lost"; readonly message: string };

export interface StartupLeaseHeartbeatOptions {
  readonly databasePath: string;
  readonly leaseKey: number;
  readonly leaseToken: string;
  readonly leaseTtlMilliseconds: number;
  readonly intervalMilliseconds: number;
  readonly sqliteTimeoutMilliseconds: number;
}

/** Keeps the database lease alive while synchronous startup work blocks the main thread. */
export class StartupLeaseHeartbeat {
  readonly #worker: Worker;
  #failure: Error | null = null;
  #stopping?: Promise<void>;
  #stopped = false;
  #waiting: { kind: "ready" | "stopped"; resolve(): void; reject(error: Error): void } | undefined;

  private constructor(options: StartupLeaseHeartbeatOptions) {
    this.#worker = new Worker(new URL("./startup-lease-worker.js", import.meta.url), {
      workerData: options,
      execArgv: [],
    });
    const fail = (error: Error) => {
      this.#failure ??= error;
      this.#waiting?.reject(error);
    };
    this.#worker.on("message", (message: HeartbeatMessage) => {
      if (message.kind === "lost") fail(new Error(message.message));
      else if (this.#waiting?.kind === message.kind) this.#waiting.resolve();
    });
    this.#worker.on("error", fail);
    this.#worker.once("exit", code => {
      if (this.#waiting) {
        fail(new Error(`startup lease heartbeat exited before ${this.#waiting.kind} with code ${code}`));
      } else if (!this.#stopped) {
        fail(new Error(`startup lease heartbeat exited with code ${code}`));
      }
    });
  }

  static async start(options: StartupLeaseHeartbeatOptions): Promise<StartupLeaseHeartbeat> {
    validateOptions(options);
    const heartbeat = new StartupLeaseHeartbeat(options);
    try {
      await heartbeat.#wait("ready");
      heartbeat.assertHealthy();
      return heartbeat;
    } catch (error) {
      await heartbeat.#terminate();
      throw error;
    }
  }

  assertHealthy(): void {
    if (this.#failure) throw new Error("database lease was lost during startup", { cause: this.#failure });
    if (this.#stopped) throw new Error("startup lease heartbeat is already stopped");
  }

  async #wait(kind: "ready" | "stopped", renewBeforeStopping = true): Promise<void> {
    const pending = Promise.withResolvers<void>();
    this.#waiting = { kind, resolve: pending.resolve, reject: pending.reject };
    const timeout = setTimeout(() => {
      pending.reject(new Error(`startup lease heartbeat timed out waiting for ${kind}`));
    }, renewBeforeStopping ? HANDOFF_TIMEOUT : CLEANUP_TIMEOUT);
    timeout.unref();
    try {
      if (kind === "stopped") this.#worker.postMessage({ kind: "stop", renewBeforeStopping });
      await pending.promise;
    } finally {
      clearTimeout(timeout);
      this.#waiting = undefined;
    }
  }

  async stop(renewBeforeStopping: boolean): Promise<void> {
    if (this.#stopped) return;
    if (!renewBeforeStopping) {
      this.#stopped = true;
      if (this.#stopping) {
        // Share the pending reply, but give cleanup its shorter deadline.
        // Only the handoff caller needs its renewal error.
        const timeout = setTimeout(() => {
          this.#waiting?.reject(new Error("startup lease heartbeat timed out waiting for stopped"));
        }, CLEANUP_TIMEOUT);
        timeout.unref();
        return this.#stopping.catch(() => undefined).finally(() => clearTimeout(timeout));
      }
    }
    return this.#stopping ??= this.#shutdown(renewBeforeStopping);
  }

  async #shutdown(renew: boolean): Promise<void> {
    const alreadyLost = this.#failure !== null;
    try {
      if (!alreadyLost) await this.#wait("stopped", renew);
      if (renew) this.assertHealthy();
    } catch (error) {
      if (renew) throw error;
    } finally {
      // A lost lease has no handoff to acknowledge. Keep rejecting renewals until explicit cleanup.
      if (!alreadyLost) this.#stopped = true;
      await this.#terminate();
    }
  }

  async #terminate(): Promise<void> {
    await this.#worker.terminate().catch(() => undefined);
  }
}

function validateOptions(options: StartupLeaseHeartbeatOptions): void {
  if (options.databasePath.length === 0 || options.leaseToken.length === 0) {
    throw new TypeError("startup lease heartbeat requires a database path and token");
  }
  for (const [label, value] of [
    ["lease key", options.leaseKey],
    ["lease TTL", options.leaseTtlMilliseconds],
    ["heartbeat interval", options.intervalMilliseconds],
    ["SQLite timeout", options.sqliteTimeoutMilliseconds],
  ] as const) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new RangeError(`${label} must be a positive safe integer`);
    }
  }
  if (options.intervalMilliseconds * 2 >= options.leaseTtlMilliseconds) {
    throw new RangeError("startup lease heartbeat interval must be less than half the lease TTL");
  }
}
