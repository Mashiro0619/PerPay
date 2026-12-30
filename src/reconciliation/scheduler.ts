import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import {
  checkedInteger, notifyObserver, schedulerClock, SchedulerProgress, SchedulerRuns,
  startInterval, TRIGGER_REASON, type SchedulerHealth,
} from "../infrastructure/scheduling.ts";
import { MAX_RECONCILIATION_BATCH_SIZE } from "./model.ts";
import type { ActivityRecorder } from "../audit/activity.ts";
import { currentAuditContext } from "../audit/context.ts";
import {
  ReconciliationStore,
  type ReconciliationSweepCursor,
} from "./store.ts";

export type ReconciliationSchedulerState = SchedulerHealth["state"];

export interface ReconciliationRunResult {
  readonly reason: string;
  readonly processedEntries: number;
  readonly processedOrders: number;
  readonly autoSettled: number;
  readonly failures: number;
  readonly continuationPending: boolean;
}

export interface ReconciliationSchedulerHealth extends SchedulerHealth {
  readonly pendingOrders: number;
  readonly continuationPending: boolean;
}

export interface ReconciliationSchedulerOptions {
  readonly activity?: ActivityRecorder | undefined;
  readonly store: ReconciliationStore;
  readonly intervalMilliseconds?: number | undefined;
  readonly batchSize?: number | undefined;
  readonly maximumEntriesPerRun?: number | undefined;
  readonly orderRetryBaseMilliseconds?: number | undefined;
  readonly maximumOrderRetryAttempts?: number | undefined;
  readonly clock?: (() => number) | undefined;
  readonly onResult?: (
    result: ReconciliationRunResult,
    health: ReconciliationSchedulerHealth,
  ) => void;
  readonly onEntryError?: ((error: unknown, ledgerEntryId: string) => void) | undefined;
  readonly onOrderError?: ((error: unknown, orderId: string) => void) | undefined;
  readonly onAutoSettled?: ((count: number) => void) | undefined;
}

// An interrupted order page must repeat its lookup. A sweep can yield at
// any transaction boundary and keep consuming the page already in memory.
const ORDER_SLICE_MILLISECONDS = 16;
const SWEEP_SLICE_MILLISECONDS = 1;
const MAXIMUM_ORDER_RETRY_DELAY_MILLISECONDS = 60_000;
const IDENTIFIER_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

interface OrderWork {
  previousFailures: number;
  cursor: ReconciliationSweepCursor | null;
  failed: boolean;
}

/**
 * Coalesces startup, order, ingest, and periodic reconciliation triggers into
 * one bounded worker. A stable ledger cursor prevents old unmatched entries
 * from starving later entries during long-term compensation sweeps.
 */
export class ReconciliationScheduler {
  readonly #options: ReconciliationSchedulerOptions;
  readonly #store: ReconciliationStore;
  readonly #intervalMilliseconds: number;
  readonly #batchSize: number;
  readonly #maximumEntriesPerRun: number;
  readonly #orderRetryBaseMilliseconds: number;
  readonly #maximumOrderRetryAttempts: number;
  readonly #clock: () => number;
  readonly #pendingOrders = new Map<string, OrderWork>();
  readonly #scheduledOrderRetries = new Map<
    string,
    { readonly retryNumber: number; readonly timer: NodeJS.Timeout }
  >();
  #timer: NodeJS.Timeout | null = null;
  #sweepRetryTimer: NodeJS.Timeout | null = null;
  readonly #runs = new SchedulerRuns<ReconciliationRunResult>();
  #sweepRequested = false;
  #cursor: ReconciliationSweepCursor | null = null;
  readonly #progress = new SchedulerProgress();

  constructor(options: ReconciliationSchedulerOptions) {
    this.#options = { ...options };
    this.#store = options.store;
    this.#clock = schedulerClock(options.clock, "reconciliation clock");
    this.#intervalMilliseconds = checkedInteger(
      options.intervalMilliseconds ?? 60_000, 1_000, 86_400_000, "reconciliation interval",
    );
    this.#batchSize = checkedInteger(
      options.batchSize ?? 64, 1, MAX_RECONCILIATION_BATCH_SIZE, "reconciliation batch size",
    );
    this.#maximumEntriesPerRun = checkedInteger(
      options.maximumEntriesPerRun ?? 1_024, this.#batchSize, 100_000, "reconciliation run budget",
    );
    this.#orderRetryBaseMilliseconds = checkedInteger(
      options.orderRetryBaseMilliseconds ?? 1_000, 1, MAXIMUM_ORDER_RETRY_DELAY_MILLISECONDS,
      "reconciliation order retry delay",
    );
    this.#maximumOrderRetryAttempts = checkedInteger(
      options.maximumOrderRetryAttempts ?? 3, 0, 10, "reconciliation order retry limit",
    );
  }

  start(): Promise<ReconciliationRunResult> {
    if (this.#runs.stopped) return Promise.reject(new Error("reconciliation scheduler is stopped"));
    this.#timer ??= startInterval(this.#intervalMilliseconds, () => this.triggerSweep("scheduled"));
    return this.triggerSweep("startup");
  }

  triggerSweep(reason = "manual"): Promise<ReconciliationRunResult> {
    if (!TRIGGER_REASON.test(reason)) throw new RangeError("reconciliation reason is invalid");
    if (this.#runs.stopped) return Promise.reject(new Error("reconciliation scheduler is stopped"));
    this.#sweepRequested = true;
    return this.#ensureRun(reason);
  }

  triggerOrder(orderId: string): Promise<ReconciliationRunResult> {
    if (!IDENTIFIER_PATTERN.test(orderId)) {
      return Promise.reject(new RangeError("reconciliation order ID is invalid"));
    }
    if (this.#runs.stopped) return Promise.reject(new Error("reconciliation scheduler is stopped"));
    const scheduled = this.#scheduledOrderRetries.get(orderId);
    if (scheduled) {
      clearTimeout(scheduled.timer);
      this.#scheduledOrderRetries.delete(orderId);
    }
    if (!this.#pendingOrders.has(orderId)) {
      this.#pendingOrders.set(orderId, { previousFailures: scheduled?.retryNumber ?? 0, cursor: null, failed: false });
    }
    return this.#ensureRun("order_created");
  }

  /** Wait for this order, including when it was queued after an existing sweep began. */
  async verifyOrder(orderId: string): Promise<void> {
    const run = this.triggerOrder(orderId);
    const work = this.#pendingOrders.get(orderId);
    // Newly scanned entries can precede a cursor started before the buyer clicked.
    if (work) work.cursor = null;
    await run;
    while (!this.#runs.stopped && work && this.#pendingOrders.get(orderId) === work) {
      await this.#ensureRun("checkout_check");
    }
    if (this.#runs.stopped || !work || work.failed) {
      throw new Error("order reconciliation did not complete");
    }
  }

  #hasContinuation(): boolean {
    if (this.#runs.stopped) return false;
    return this.#sweepRequested || this.#cursor !== null ||
      this.#pendingOrders.size > 0 || this.#scheduledOrderRetries.size > 0;
  }

  health(): ReconciliationSchedulerHealth {
    return Object.freeze({
      ...this.#progress.snapshot(this.#runs.size > 0),
      pendingOrders: this.#pendingOrders.size + this.#scheduledOrderRetries.size,
      continuationPending: this.#hasContinuation(),
    });
  }

  stop(): Promise<void> {
    return this.#runs.stop(() => {
      if (this.#timer) clearInterval(this.#timer);
      this.#timer = null;
      if (this.#sweepRetryTimer) clearTimeout(this.#sweepRetryTimer);
      this.#sweepRetryTimer = null;
      for (const retry of this.#scheduledOrderRetries.values()) clearTimeout(retry.timer);
      this.#scheduledOrderRetries.clear();
      this.#pendingOrders.clear();
      this.#sweepRequested = false;
    }, () => {
      this.#sweepRequested = false;
      this.#cursor = null;
      this.#progress.state = "stopped";
    });
  }

  #ensureRun(reason: string): Promise<ReconciliationRunResult> {
    const current = this.#runs.current;
    if (current) return current;
    const previousState = this.#progress.state;
    const { activity } = this.#options;
    const execute = () => Promise.resolve().then(() => activity
      ? activity.runTask("reconciliation.sweep", {}, () => this.#run(reason), result => {
        const unchanged = previousState === "healthy" && this.#progress.state === "healthy" &&
          ["scheduled", "ledger_scan", "coalesced"].includes(reason) && result.failures === 0 && result.autoSettled === 0 &&
          result.processedOrders === 0 && !result.continuationPending && !currentAuditContext()?.coreEventIds.length;
        return { outcome: result.failures > 0 ? "FAILURE" : "SUCCESS", aggregate: unchanged ? "hour" : false,
          details: unchanged ? {} : { reason, processed_entries: result.processedEntries, processed_orders: result.processedOrders,
            auto_settled: result.autoSettled, failures: result.failures, continuation_pending: result.continuationPending },
        };
      })
      : this.#run(reason));
    return this.#runs.run(execute, () => {
      if (!this.#runs.stopped && (this.#canSweep() || this.#pendingOrders.size > 0)) {
        queueMicrotask(() => {
          if (!this.#runs.stopped) void this.#ensureRun("coalesced").catch(() => undefined);
        });
      }
    });
  }

  #canSweep(): boolean {
    return !this.#runs.stopped && (this.#sweepRequested || this.#cursor !== null) && this.#sweepRetryTimer === null;
  }

  async #run(reason: string): Promise<ReconciliationRunResult> {
    this.#progress.lastAttemptAt = this.#clock();
    this.#progress.state = "running";
    let processedEntries = 0;
    let processedOrders = 0;
    let autoSettled = 0;
    let failures = 0;
    let runErrorCode: string | null = null;
    const settled = (count: number) => {
      autoSettled += count;
      if (count > 0) notifyObserver(this.#options.onAutoSettled, count);
    };

    // Each queued order gets at most one page per turn. Leave unfinished
    // work at the back, including pages whose entries remain unmatched.
    const deadline = performance.now() + ORDER_SLICE_MILLISECONDS;
    let remaining = this.#maximumEntriesPerRun;
    let turns = this.#pendingOrders.size;
    for (const [orderId, work] of this.#pendingOrders) {
      this.#pendingOrders.delete(orderId);
      try {
        const result = this.#store.reconcileOrder(
          orderId, Math.min(this.#batchSize, remaining), undefined, work.cursor, deadline,
        );
        remaining -= Math.max(1, result.processed);
        settled(result.results.filter((item) => item.kind === "auto_settled").length);
        if (result.hasMore && !this.#runs.stopped) {
          work.cursor = result.nextCursor;
          this.#pendingOrders.set(orderId, work);
        }
        processedOrders += 1;
      } catch (error) {
        work.failed = true;
        remaining--;
        failures += 1;
        runErrorCode ??= "reconciliation_item_failed";
        this.#scheduleOrderRetry(orderId, work.previousFailures + 1);
        notifyObserver(this.#options.onOrderError, error, orderId);
      }
      if (--turns === 0 || remaining <= 0 || performance.now() >= deadline) break;
    }
    if (this.#pendingOrders.size > 0 || (remaining < this.#maximumEntriesPerRun && this.#canSweep())) {
      await yieldToEventLoop();
    }

    if (this.#canSweep()) {
      // A continuation must not consume a new scan request. New receipts may
      // sort before the cursor and need a pass from the head after we finish.
      if (this.#cursor === null) this.#sweepRequested = false;
      while (!this.#runs.stopped && processedEntries < this.#maximumEntriesPerRun) {
        let sliceDeadline = performance.now() + SWEEP_SLICE_MILLISECONDS;
        const limit = Math.min(
          this.#batchSize,
          this.#maximumEntriesPerRun - processedEntries,
        );
        let page;
        try {
          while (!this.#runs.stopped && this.#store.indexPendingPage?.()) {
            await yieldToEventLoop();
            sliceDeadline = performance.now() + SWEEP_SLICE_MILLISECONDS;
          }
          if (this.#runs.stopped) break;
          page = this.#store.pendingLedgerPage(this.#cursor, limit);
        } catch (error) {
          failures += 1;
          runErrorCode = "pending_page_failed";
          if (this.#cursor === null) this.#sweepRequested = true;
          this.#scheduleSweepRetry();
          break;
        }
        for (const ledgerEntryId of page.ledgerEntryIds) {
          if (performance.now() >= sliceDeadline) {
            // Never yield inside the payment transaction. Finish this page
            // before moving the cursor, even if another sweep was requested.
            await yieldToEventLoop();
            sliceDeadline = performance.now() + SWEEP_SLICE_MILLISECONDS;
          }
          if (this.#runs.stopped) break;
          try {
            const result = this.#store.reconcileEntry(ledgerEntryId);
            if (result.kind === "auto_settled") settled(1);
          } catch (error) {
            failures += 1;
            runErrorCode ??= "reconciliation_item_failed";
            notifyObserver(this.#options.onEntryError, error, ledgerEntryId);
          }
          processedEntries += 1;
        }
        if (this.#runs.stopped) break;
        if (!page.hasMore) {
          this.#cursor = null;
          break;
        }
        this.#cursor = page.nextCursor;
        await yieldToEventLoop();
        if (this.#pendingOrders.size > 0) break;
      }
    }

    if (failures > 0) {
      this.#progress.fail(runErrorCode ?? "reconciliation_item_failed");
    } else if (this.#runs.stopped) {
      // A paused provider checks the last completed run before it can switch.
      this.#progress.state = "stopped";
    } else if (this.#sweepRetryTimer !== null) {
      // A successful order-only run cannot clear an outstanding sweep failure.
      this.#progress.state = "degraded";
    } else {
      this.#progress.state = "healthy";
      this.#progress.lastSuccessAt = this.#clock();
      this.#progress.resetFailures();
    }
    const result = Object.freeze({
      reason,
      processedEntries,
      processedOrders,
      autoSettled,
      failures,
      continuationPending: this.#hasContinuation(),
    });
    notifyObserver(this.#options.onResult, result, this.health());
    return result;
  }

  #scheduleSweepRetry(): void {
    if (this.#runs.stopped || this.#sweepRetryTimer !== null) return;
    // Retry failed reads at the configured sweep cadence, preserving the cursor.
    const timer = setTimeout(() => {
      if (this.#sweepRetryTimer !== timer) return;
      this.#sweepRetryTimer = null;
      if (!this.#runs.stopped) void this.#ensureRun("sweep_retry").catch(() => undefined);
    }, this.#intervalMilliseconds);
    timer.unref();
    this.#sweepRetryTimer = timer;
  }

  #scheduleOrderRetry(orderId: string, retryNumber: number): void {
    if (this.#runs.stopped || retryNumber > this.#maximumOrderRetryAttempts) return;
    const delay = Math.min(
      this.#orderRetryBaseMilliseconds * 2 ** (retryNumber - 1),
      MAXIMUM_ORDER_RETRY_DELAY_MILLISECONDS,
    );
    const timer = setTimeout(() => {
      const scheduled = this.#scheduledOrderRetries.get(orderId);
      if (!scheduled || scheduled.timer !== timer) return;
      this.#scheduledOrderRetries.delete(orderId);
      if (this.#runs.stopped) return;
      this.#pendingOrders.set(orderId, { previousFailures: retryNumber, cursor: null, failed: false });
      void this.#ensureRun("order_retry").catch(() => undefined);
    }, delay);
    timer.unref();
    this.#scheduledOrderRetries.set(orderId, { retryNumber, timer });
  }
}
