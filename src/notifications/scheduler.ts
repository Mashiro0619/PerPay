import {
  type WebhookProcessResult,
} from "./service.ts";
import type { ActivityRecorder } from "../audit/activity.ts";

export type WebhookSchedulerState = "idle" | "running" | "healthy" | "degraded" | "stopped";

export interface WebhookSchedulerHealth {
  readonly enabled: boolean;
  readonly state: WebhookSchedulerState;
  readonly inFlight: boolean;
  readonly lastAttemptAt: number | null;
  readonly lastSuccessAt: number | null;
  readonly lastErrorCode: string | null;
  readonly consecutiveFailures: number;
  readonly pendingDeliveries: number;
  readonly deadLetters: number;
  readonly queuedDeliveries?: number | undefined;
  readonly leasedDeliveries?: number | undefined;
  readonly retryWaitDeliveries?: number | undefined;
}

export interface WebhookSchedulerOptions {
  readonly activity?: ActivityRecorder | undefined;
  readonly service: WebhookProcessor;
  readonly store: WebhookCountStore;
  readonly intervalMilliseconds?: number | undefined;
  readonly maximumDeliveriesPerRun?: number | undefined;
  readonly clock?: (() => number) | undefined;
  readonly onResult?: ((result: WebhookRunResult, health: WebhookSchedulerHealth) => void) | undefined;
  readonly onUnexpectedError?: ((error: unknown) => void) | undefined;
}

export interface WebhookProcessor {
  readonly concurrency?: number;
  processOne(signal?: AbortSignal): Promise<WebhookProcessResult>;
}

export interface WebhookCountStore {
  counts(options?: { readonly activePendingOnly?: boolean }): {
    readonly pending: number;
    readonly dead: number;
    readonly queued?: number | undefined;
    readonly leased?: number | undefined;
    readonly retryWait?: number | undefined;
  };
  detailedCounts?(options?: { readonly activePendingOnly?: boolean }): {
    readonly pending: number;
    readonly dead: number;
    readonly queued: number;
    readonly leased: number;
    readonly retryWait: number;
  };
}

export interface WebhookRunResult {
  readonly reason: string;
  readonly processed: number;
  readonly acknowledged: number;
  readonly failed: number;
  readonly pending: boolean;
}

interface WebhookStoreCounts {
  readonly pending: number;
  readonly dead: number;
  readonly queued?: number | undefined;
  readonly leased?: number | undefined;
  readonly retryWait?: number | undefined;
}

export class WebhookScheduler {
  readonly #activity: ActivityRecorder | undefined;
  readonly #service: WebhookProcessor;
  readonly #store: WebhookCountStore;
  readonly #intervalMilliseconds: number;
  readonly #maximumDeliveriesPerRun: number;
  readonly #clock: () => number;
  readonly #onResult: WebhookSchedulerOptions["onResult"];
  readonly #onUnexpectedError: WebhookSchedulerOptions["onUnexpectedError"];
  #timer: NodeJS.Timeout | null = null;
  #current: Promise<WebhookRunResult> | null = null;
  #started = false;
  #stopped = false;
  #state: WebhookSchedulerState = "idle";
  #lastAttemptAt: number | null = null;
  #lastSuccessAt: number | null = null;
  #lastErrorCode: string | null = null;
  #consecutiveFailures = 0;
  #abortController: AbortController | null = null;
  #refill: (() => void) | null = null;

  constructor(options: WebhookSchedulerOptions) {
    this.#activity = options.activity;
    this.#service = options.service;
    this.#store = options.store;
    this.#intervalMilliseconds = options.intervalMilliseconds ?? 1_000;
    this.#maximumDeliveriesPerRun = options.maximumDeliveriesPerRun ?? 32;
    this.#clock = options.clock ?? (() => Date.now());
    this.#onResult = options.onResult;
    this.#onUnexpectedError = options.onUnexpectedError;
    if (!Number.isSafeInteger(this.#intervalMilliseconds) || this.#intervalMilliseconds < 250 || this.#intervalMilliseconds > 3_600_000) {
      throw new RangeError("webhook interval is invalid");
    }
    if (!Number.isSafeInteger(this.#maximumDeliveriesPerRun) || this.#maximumDeliveriesPerRun < 1 || this.#maximumDeliveriesPerRun > 1_000) {
      throw new RangeError("webhook run budget is invalid");
    }
  }

  start(): Promise<WebhookRunResult> {
    if (this.#stopped) return Promise.reject(new Error("webhook scheduler is stopped"));
    if (!this.#started) {
      this.#started = true;
      this.#timer = setInterval(() => {
        void this.trigger("scheduled").catch(() => undefined);
      }, this.#intervalMilliseconds);
      this.#timer.unref();
    }
    return this.trigger("startup");
  }

  trigger(reason = "manual"): Promise<WebhookRunResult> {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(reason)) {
      return Promise.reject(new RangeError("webhook reason is invalid"));
    }
    if (this.#stopped) return Promise.reject(new Error("webhook scheduler is stopped"));
    if (this.#current) {
      // A new merchant may have work while a previous site's connection is still open.
      this.#refill?.();
      return this.#current;
    }
    const previousErrorCode = this.#lastErrorCode;
    const previousConsecutiveFailures = this.#consecutiveFailures;
    this.#lastAttemptAt = safeNow(this.#clock());
    this.#state = "running";
    this.#abortController = new AbortController();
    const runSignal = this.#abortController.signal;
    let lastCounts: WebhookStoreCounts | null = null;
    const runWithCounts = async () => {
      const outcome = await this.#run(reason, runSignal);
      lastCounts = outcome.counts;
      return outcome.result;
    };
    const execution = this.#activity
      ? this.#activity.runTask("webhook.dispatch", { details: { reason } }, runWithCounts, result => ({
        outcome: result.failed > 0 ? "FAILURE" : "SUCCESS", aggregate: result.processed === 0 && result.failed === 0 ? "hour" : false,
        details: { processed: result.processed, acknowledged: result.acknowledged, failed: result.failed, pending: result.pending },
      }))
      : runWithCounts();
    const operation = execution
      .then((result) => {
        const counts = lastCounts ?? this.#storeCounts();
        if (result.failed > 0) {
          this.#state = "degraded";
          this.#lastErrorCode = "webhook_delivery_failed";
          this.#consecutiveFailures = previousConsecutiveFailures + 1;
        } else if (
          result.processed === 0 &&
          counts.pending > 0 &&
          previousErrorCode !== null
        ) {
          this.#state = "degraded";
          this.#lastErrorCode = previousErrorCode;
          this.#consecutiveFailures = previousConsecutiveFailures;
        } else {
          this.#state = "healthy";
          this.#lastErrorCode = null;
          this.#consecutiveFailures = 0;
        }
        notify(this.#onResult, result, this.#healthFromCounts(counts));
        return result;
      })
      .catch((error) => {
        this.#state = "degraded";
        this.#lastErrorCode = "webhook_scheduler_failed";
        this.#consecutiveFailures += 1;
        notify(this.#onUnexpectedError, error);
        throw error;
      })
      .finally(() => {
        this.#current = null;
        this.#abortController = null;
      });
    this.#current = operation;
    return operation;
  }

  async stop(): Promise<void> {
    if (this.#stopped) {
      await this.#current;
      return;
    }
    this.#stopped = true;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    this.#abortController?.abort();
    try {
      await this.#current;
    } catch {
      // The terminal health state and attempt evidence retain the failure.
    }
    this.#state = "stopped";
  }

  health(): WebhookSchedulerHealth {
    return this.#healthFromCounts(this.#storeCounts());
  }

  #healthFromCounts(counts: WebhookStoreCounts): WebhookSchedulerHealth {
    return Object.freeze({
      enabled: true,
      state: this.#state,
      inFlight: this.#current !== null,
      lastAttemptAt: this.#lastAttemptAt,
      lastSuccessAt: this.#lastSuccessAt,
      lastErrorCode: this.#lastErrorCode,
      consecutiveFailures: this.#consecutiveFailures,
      pendingDeliveries: counts.pending,
      deadLetters: counts.dead,
      ...(counts.queued !== undefined ? { queuedDeliveries: counts.queued } : {}),
      ...(counts.leased !== undefined ? { leasedDeliveries: counts.leased } : {}),
      ...(counts.retryWait !== undefined ? { retryWaitDeliveries: counts.retryWait } : {}),
    });
  }

  #storeCounts(): WebhookStoreCounts {
    return this.#storeCountsFromDatabase();
  }

  #storeCountsFromDatabase(): WebhookStoreCounts {
    // The store intentionally exposes only bounded operational counts here;
    // this read is cheap and does not participate in a business transaction.
    return this.#store.detailedCounts
      ? this.#store.detailedCounts({ activePendingOnly: true })
      : this.#store.counts({ activePendingOnly: true });
  }

  async #run(reason: string, signal: AbortSignal): Promise<{
    readonly result: WebhookRunResult;
    readonly counts: WebhookStoreCounts;
  }> {
    let processed = 0;
    let acknowledged = 0;
    let failed = 0;
    const concurrency = this.#service.concurrency ?? 1;
    const workers = new Set<Promise<void>>();
    let remaining = this.#maximumDeliveriesPerRun;
    let failure: { error: unknown } | undefined;
    const worker = async () => {
      while (remaining > 0 && !signal.aborted && !failure) {
        remaining -= 1;
        const result = await this.#service.processOne(signal);
        if (!result.processed) {
          remaining += 1;
          return;
        }
        processed += 1;
        if (result.outcome === "ACKNOWLEDGED") {
          acknowledged += 1;
          this.#lastSuccessAt = safeNow(this.#clock());
        } else failed += 1;
        if (remaining > 0 && !signal.aborted) await yieldToEventLoop();
      }
    };
    this.#refill = () => {
      // A later trigger has its own bounded batch, even if a slow site still
      // occupies a previous slot. Never accumulate unused budgets across ticks.
      if (workers.size < concurrency) {
        remaining = Math.max(remaining, this.#maximumDeliveriesPerRun - workers.size);
      }
      while (workers.size < concurrency && remaining > 0 && !signal.aborted && !failure) {
        const task = worker().catch(error => { failure ??= { error }; }).finally(() => workers.delete(task));
        workers.add(task);
      }
    };
    try {
      this.#refill();
      // Also wait for workers added by a trigger during this run.
      while (workers.size) await Promise.all(workers);
      if (failure) throw failure.error;
    } finally {
      this.#refill = null;
    }
    const counts = this.#storeCounts();
    return {
      counts,
      result: Object.freeze({
        reason,
        processed,
        acknowledged,
        failed,
        pending: counts.pending > 0,
      }),
    };
  }
}

function notify<T extends readonly unknown[]>(observer: ((...args: T) => void) | undefined, ...args: T): void {
  try {
    observer?.(...args);
  } catch {
    // Observers must not change delivery state or reject scheduler promises.
  }
}

function safeNow(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError("webhook scheduler clock is invalid");
  return value;
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
