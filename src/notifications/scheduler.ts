import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import {
  checkedInteger, notifyObserver, schedulerClock, startInterval, TRIGGER_REASON,
} from "../infrastructure/scheduling.ts";
import type { WebhookProcessResult } from "./service.ts";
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
  counts(options?: { readonly activePendingOnly?: boolean }): WebhookStoreCounts;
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
  readonly #options: WebhookSchedulerOptions;
  readonly #intervalMilliseconds: number;
  readonly #maximumDeliveriesPerRun: number;
  readonly #clock: () => number;
  #timer: NodeJS.Timeout | null = null;
  readonly #runs = new Set<Promise<WebhookRunResult>>();
  #workers = 0;
  #stopped = false;
  #state: WebhookSchedulerState = "idle";
  #lastAttemptAt: number | null = null;
  #lastSuccessAt: number | null = null;
  #lastErrorCode: string | null = null;
  #consecutiveFailures = 0;
  readonly #abortController = new AbortController();

  constructor(options: WebhookSchedulerOptions) {
    this.#options = { ...options };
    this.#clock = schedulerClock(options.clock, "webhook scheduler clock");
    this.#intervalMilliseconds = checkedInteger(options.intervalMilliseconds ?? 1_000, 250, 3_600_000, "webhook interval");
    this.#maximumDeliveriesPerRun = checkedInteger(options.maximumDeliveriesPerRun ?? 32, 1, 1_000, "webhook run budget");
  }

  start(): Promise<WebhookRunResult> {
    if (this.#stopped) return Promise.reject(new Error("webhook scheduler is stopped"));
    this.#timer ??= startInterval(this.#intervalMilliseconds, () => this.trigger("scheduled"));
    return this.trigger("startup");
  }

  trigger(reason = "manual"): Promise<WebhookRunResult> {
    if (!TRIGGER_REASON.test(reason)) {
      return Promise.reject(new RangeError("webhook reason is invalid"));
    }
    if (this.#stopped) return Promise.reject(new Error("webhook scheduler is stopped"));
    // Free slots can serve other sites without extending a slow batch's lifetime.
    const available = (this.#options.service.concurrency ?? 1) - this.#workers;
    const current = this.#runs.values().next().value;
    if (available <= 0 && current) return current;
    this.#lastAttemptAt = this.#clock();
    if (this.#lastErrorCode === null) this.#state = "running";
    const run = () => this.#run(reason, this.#abortController.signal, available);
    const { activity } = this.#options;
    const execution = activity
      ? activity.runTask("webhook.dispatch", { details: { reason } }, run, ({ result }) => ({
        outcome: result.failed > 0 ? "FAILURE" : "SUCCESS", aggregate: result.processed === 0 && result.failed === 0 ? "hour" : false,
        details: { processed: result.processed, acknowledged: result.acknowledged, failed: result.failed, pending: result.pending },
      }))
      : run();
    const operation = execution
      .then(({ result, counts }) => {
        // A concurrent empty poll cannot clear another batch's failure.
        if (this.#runs.size === 1) {
          if (result.processed === 0 && counts.pending === 0) {
            this.#lastErrorCode = null;
            this.#consecutiveFailures = 0;
          }
          if (this.#lastErrorCode === null) this.#state = "healthy";
        }
        notifyObserver(this.#options.onResult, result, this.#healthFromCounts(counts));
        return result;
      })
      .catch((error) => {
        this.#state = "degraded";
        this.#lastErrorCode = "webhook_scheduler_failed";
        this.#consecutiveFailures += 1;
        notifyObserver(this.#options.onUnexpectedError, error);
        throw error;
      })
      .finally(() => {
        this.#runs.delete(operation);
        if (!this.#runs.size && this.#state === "running") this.#state = "healthy";
      });
    this.#runs.add(operation);
    return operation;
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    this.#abortController.abort();
    await Promise.allSettled(this.#runs);
    this.#state = "stopped";
  }

  health(): WebhookSchedulerHealth {
    return this.#healthFromCounts(this.#storeCounts());
  }

  #healthFromCounts(counts: WebhookStoreCounts): WebhookSchedulerHealth {
    return Object.freeze({
      enabled: true,
      state: this.#state,
      inFlight: this.#runs.size > 0,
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
    const { store } = this.#options;
    return store.detailedCounts
      ? store.detailedCounts({ activePendingOnly: true })
      : store.counts({ activePendingOnly: true });
  }

  async #run(reason: string, signal: AbortSignal, available: number): Promise<{
    readonly result: WebhookRunResult;
    readonly counts: WebhookStoreCounts;
  }> {
    let processed = 0;
    let acknowledged = 0;
    let failed = 0;
    let remaining = this.#maximumDeliveriesPerRun;
    let failure: { error: unknown } | undefined;
    const worker = async () => {
      while (remaining > 0 && !signal.aborted && !failure) {
        remaining -= 1;
        const result = await this.#options.service.processOne(signal);
        if (!result.processed) {
          remaining += 1;
          return;
        }
        processed += 1;
        if (result.outcome === "ACKNOWLEDGED") {
          acknowledged += 1;
          this.#lastSuccessAt = this.#clock();
          this.#lastErrorCode = null;
          this.#consecutiveFailures = 0;
          this.#state = "running";
        } else {
          failed += 1;
          this.#state = "degraded";
          this.#lastErrorCode = "webhook_delivery_failed";
          this.#consecutiveFailures += 1;
        }
        if (remaining > 0 && !signal.aborted) await yieldToEventLoop();
      }
    };
    await Promise.all(Array.from({ length: Math.min(available, remaining) }, async () => {
      this.#workers++;
      try {
        await worker();
      } catch (error) {
        failure ??= { error };
      } finally {
        this.#workers--;
      }
    }));
    if (failure) throw failure.error;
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
