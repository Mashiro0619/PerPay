import type { LedgerScanGate } from "./scan-gate.ts";
import type { ActivityRecorder } from "../audit/activity.ts";
import { currentAuditContext } from "../audit/context.ts";
import { LedgerIngestService, type LedgerScanResult } from "./service.ts";

export type LedgerSchedulerState =
  | "idle"
  | "running"
  | "healthy"
  | "catching_up"
  | "degraded"
  | "stopped";

export interface LedgerSchedulerHealth {
  readonly state: LedgerSchedulerState;
  readonly inFlight: boolean;
  readonly lastAttemptAt: number | null;
  readonly lastSuccessAt: number | null;
  readonly lastErrorCode: string | null;
  readonly consecutiveFailures: number;
}

type LedgerScheduleKind = "normal" | "continuation" | "retry" | "manual" | "storage";
interface Schedule {
  nextRunAt: number;
  interval: number;
  kind: LedgerScheduleKind;
}
interface PendingSchedule extends Schedule {
  gate: LedgerScanGate;
  clearProtection: boolean;
}

const MAX_RETRY_MS = 24 * 60 * 60 * 1_000;
const NON_RETRYABLE_MS = 15 * 60 * 1_000;

function checkedInterval(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1_000 || value > 3_600_000) {
    throw new RangeError("ledger scan interval is invalid");
  }
  return value;
}

// A persisted cooldown or a page confirmation has its own deadline.
// Other failures must respect both the configured cadence and Retry-After.
function retryDelay(result: LedgerScanResult | null, interval: number, failures: number): number {
  const seconds = result?.retryAfterSeconds;
  if (result?.cooldownActive || (result?.retryable && result.errorCode === "pagination_variant")) {
    return Math.min(MAX_RETRY_MS, Math.max(1_000, (seconds ?? 1) * 1_000));
  }
  if (result && !result.retryable) {
    const cooldown = seconds == null ? NON_RETRYABLE_MS : seconds * 1_000;
    return Math.min(MAX_RETRY_MS, Math.max(interval, cooldown));
  }
  const hint = seconds != null && Number.isFinite(seconds) ? seconds * 1_000 : 0;
  return Math.min(MAX_RETRY_MS, Math.max(interval * 2 ** Math.max(0, failures - 1), hint));
}

export interface LedgerIngestSchedulerOptions {
  readonly activity?: ActivityRecorder | undefined;
  readonly providerAccountKey?: string | undefined;
  readonly minimumIntervalMilliseconds?: number;
  readonly gate?: { read(): LedgerScanGate | null; write(state: LedgerScanGate): void };
  readonly service: LedgerIngestService;
  readonly intervalMilliseconds: number;
  /** Re-evaluated after scans and when order activity changes. */
  readonly getIntervalMilliseconds?: () => number;
  readonly clock?: () => number;
  /** Injectable only for deterministic scheduler tests. */
  readonly setTimeout?: (callback: () => void, delayMilliseconds: number) => NodeJS.Timeout;
  /** Injectable counterpart for the scheduler timer. */
  readonly clearTimeout?: (timer: NodeJS.Timeout) => void;
  readonly onResult?: (result: LedgerScanResult, health: LedgerSchedulerHealth) => void;
  readonly onUnexpectedError?: (error: unknown, health: LedgerSchedulerHealth) => void;
}

/** One timer and one in-flight promise own all automatic and manual scans. */
export class LedgerIngestScheduler {
  readonly #options: LedgerIngestSchedulerOptions;
  readonly #minimumIntervalMilliseconds: number;
  #lastGate: LedgerScanGate | null = null;
  #unpersistedSchedule: PendingSchedule | null = null;
  #beforeStorageFailure: { state: LedgerSchedulerState; errorCode: string | null } | null = null;
  #pending: PromiseWithResolvers<LedgerScanResult> | null = null;
  readonly #clock: () => number;
  readonly #setTimeout: NonNullable<LedgerIngestSchedulerOptions["setTimeout"]>;
  readonly #clearTimeout: NonNullable<LedgerIngestSchedulerOptions["clearTimeout"]>;
  #resolvedIntervalMilliseconds: number;
  #scheduled: (Schedule & { timer: NodeJS.Timeout }) | null = null;
  #lastCompletedAt: number | null = null;
  #current: Promise<LedgerScanResult> | null = null;
  #started = false;
  #stopped = false;
  #state: LedgerSchedulerState = "idle";
  #lastAttemptAt: number | null = null;
  #lastSuccessAt: number | null = null;
  #lastErrorCode: string | null = null;
  #normalContinuationCode: "normal_continuation" | "request_budget_exhausted" | null = null;
  #consecutiveFailures = 0;
  #recordRecovery = false;

  constructor(options: LedgerIngestSchedulerOptions) {
    this.#options = { ...options };
    this.#resolvedIntervalMilliseconds = checkedInterval(options.intervalMilliseconds);
    const minimum = options.minimumIntervalMilliseconds ?? 0;
    if (!Number.isSafeInteger(minimum) || minimum < 0 || minimum > options.intervalMilliseconds) {
      throw new RangeError("minimum scan interval is invalid");
    }
    this.#minimumIntervalMilliseconds = minimum;
    this.#clock = options.clock ?? (() => Date.now());
    this.#setTimeout = options.setTimeout ?? ((callback, delayMilliseconds) =>
      setTimeout(callback, delayMilliseconds));
    this.#clearTimeout = options.clearTimeout ?? ((timer) => clearTimeout(timer));
  }

  start(): void {
    if (this.#started) throw new Error("ledger scheduler is already started");
    if (this.#stopped) throw new Error("ledger scheduler cannot be restarted after stop");
    this.#started = true;
    void this.trigger("startup").catch(() => undefined);
  }

  /** Order activity may change a normal wait, never a continuation or retry deadline. */
  refreshSchedule(): void {
    const previous = this.#scheduled;
    if (!this.#started || this.#stopped || this.#current || previous?.kind !== "normal") return;
    const interval = this.#readIntervalMilliseconds();
    if (interval === previous.interval) return;
    const now = safeNow(this.#clock());
    const nextRunAt = interval < previous.interval
      ? Math.min(previous.nextRunAt, now + interval)
      : Math.max(now, (this.#lastCompletedAt ?? now) + interval);
    this.#armSchedule({ nextRunAt, interval, kind: "normal" });
  }

  trigger(reason = "manual"): Promise<LedgerScanResult> {
    if (!this.#started || this.#stopped) {
      return Promise.reject(new Error("ledger scheduler is not running"));
    }
    if (this.#current) return this.#current;
    try {
      return this.#trigger(reason);
    } catch (error) {
      this.#storageFailed(error);
      return Promise.reject(error);
    }
  }

  #trigger(reason: string): Promise<LedgerScanResult> {
    const now = safeNow(this.#clock());
    if (this.#awaitingStorage(now)) {
      return Promise.reject(new Error("ledger schedule storage is awaiting retry"));
    }
    if (this.#unpersistedSchedule !== null) {
      const restored = this.#persistSchedule();
      if (reason !== "admin_manual") {
        this.#armSchedule(restored);
        return this.#waitForNextScan();
      }
    }
    const gate = this.#options.gate?.read() ?? this.#lastGate;
    this.#lastGate = gate;
    this.#storageRecovered();
    if (this.#minimumIntervalMilliseconds > 0 && reason !== "admin_manual") {
      const completedAt = gate?.completedAt ?? this.#lastCompletedAt;
      const scheduled = this.#scheduled;
      const protectedUntil = Math.max(gate?.protectedUntil ?? 0, scheduled?.kind === "retry" ? scheduled.nextRunAt : 0);
      const pendingContinuation = scheduled?.kind === "continuation";
      const continuing = gate?.continuation ?? pendingContinuation;
      const minimum = continuing || completedAt === null ? 0 : completedAt + this.#minimumIntervalMilliseconds;
      const earliest = Math.max(protectedUntil, minimum);
      if (earliest > now || (reason !== "scheduled" && pendingContinuation)) {
        if (!pendingContinuation) this.#armSchedule({
          nextRunAt: earliest, interval: this.#readIntervalMilliseconds(), kind: protectedUntil > now ? "retry" : "manual",
        });
        return this.#waitForNextScan();
      }
    }
    // A manual trigger is an explicit operator action. Cancel a pending
    // automatic timer so it cannot race the requested scan.
    if (reason !== "scheduled") this.#clearTimer();
    const attemptStartedAt = safeNow(this.#clock());
    this.#lastAttemptAt = attemptStartedAt;
    const previousState = this.#state;
    this.#state = "running";
    const { activity, service, providerAccountKey } = this.#options;
    const scan = () => service.run(reason);
    const execution = activity
      ? activity.runTask("ledger.scan", { subjectType: "provider_account", subjectId: providerAccountKey, details: { reason } }, scan,
        result => {
          const unchanged = reason === "scheduled" && previousState === "healthy" && !this.#recordRecovery &&
            isUnchangedLedgerScan(result) && !currentAuditContext()?.coreEventIds.length;
          return { outcome: result.status === "FAILED" ? "FAILURE" : "SUCCESS",
            aggregate: unchanged ? "hour" : result.status === "SKIPPED",
            details: unchanged ? { status: result.status } : {
              status: result.status, ingest_run_id: result.ingestRunId, pages: result.pages, created_entries: result.createdEntries,
              duplicate_entries: result.duplicateEntries, isolated_details: result.isolatedDetails, conflicts: result.conflicts, error_code: result.errorCode,
            } };
        })
      : scan();
    const operation = execution
      .then((result) => {
        if (result.status === "SKIPPED" || result.errorCode === "scan_aborted") {
          this.#state = previousState;
        } else if (result.status === "COMPLETED" || result.status === "PARTIAL") {
          if (result.normalCompleted) {
            // Only a normal scan reaching its starting safe tail renews
            // collection freshness. Completing compensation never renews it.
            this.#lastSuccessAt = attemptStartedAt;
            this.#normalContinuationCode = null;
          } else if (result.errorCode === "normal_continuation" || result.errorCode === "request_budget_exhausted") {
            this.#normalContinuationCode = result.errorCode;
          }
          // A compensation turn may interleave while normal catch-up remains.
          // Keep that admission barrier until a normal scan reaches the tail.
          this.#lastErrorCode = this.#normalContinuationCode ?? result.errorCode;
          this.#state = result.status === "PARTIAL" || this.#normalContinuationCode !== null
            ? "catching_up" : "healthy";
          this.#consecutiveFailures = 0;
          if (this.#state === "healthy") this.#recordRecovery = false;
        } else {
          this.#state = "degraded";
          this.#lastErrorCode = result.errorCode;
          this.#consecutiveFailures += 1;
        }
        try {
          this.#options.onResult?.(result, this.health());
        } catch (error) {
          this.#notifyUnexpected(error);
        }
        this.#scheduleNext(result);
        this.#pending?.resolve(result);
        this.#pending = null;
        return result;
      }, (error: unknown) => {
        this.#state = "degraded";
        this.#lastErrorCode = "scan_failed";
        this.#consecutiveFailures += 1;
        this.#notifyUnexpected(error);
        this.#scheduleNext(null);
        this.#rejectPending(error);
        throw error;
      })
      .finally(() => {
        this.#current = null;
      });
    this.#current = operation;
    return operation;
  }

  async stop(): Promise<void> {
    if (this.#stopped) {
      if (this.#unpersistedSchedule !== null && this.#current === null) this.#persistSchedule();
      return;
    }
    this.#stopped = true;
    this.#rejectPending(new Error("ledger scheduler stopped"));
    this.#clearTimer();
    this.#options.service.stop();
    try {
      await this.#current;
      await this.#options.service.waitForIdle();
    } catch {
      // Health and the configured error observer already retain the failure.
    }
    this.#state = "stopped";
    // A graceful stop must not silently discard an uncommitted provider deadline.
    if (this.#unpersistedSchedule !== null) this.#persistSchedule();
  }

  nextRunAt(): number | null { return this.#scheduled?.nextRunAt ?? null; }

  /** Join the next scheduled result without accelerating the account cadence. */
  waitForNextScan(): Promise<LedgerScanResult> {
    if (!this.#started || this.#stopped) return Promise.reject(new Error("ledger scheduler is not running"));
    return this.#waitForNextScan();
  }

  /** Diagnostic scan deadline; a storage recovery timer is not a provider attempt. */
  nextScanAt(): number | null {
    if (!this.#started || this.#stopped || this.#current ||
        this.#scheduled?.kind === "storage" || this.#unpersistedSchedule) return null;
    return this.nextRunAt();
  }

  health(): LedgerSchedulerHealth {
    return Object.freeze({
      state: this.#state,
      inFlight: this.#current !== null,
      lastAttemptAt: this.#lastAttemptAt,
      lastSuccessAt: this.#lastSuccessAt,
      lastErrorCode: this.#lastErrorCode,
      consecutiveFailures: this.#consecutiveFailures,
    });
  }

  #waitForNextScan(): Promise<LedgerScanResult> {
    this.#pending ??= Promise.withResolvers<LedgerScanResult>();
    return this.#pending.promise;
  }

  #rejectPending(error: unknown): void {
    const pending = this.#pending;
    this.#pending = null;
    pending?.reject(error);
  }

  #awaitingStorage(now: number): boolean {
    return this.#scheduled?.kind === "storage" && this.#scheduled.nextRunAt > now;
  }

  #storageFailed(error: unknown): void {
    this.#recordRecovery = true;
    this.#beforeStorageFailure ??= { state: this.#state, errorCode: this.#lastErrorCode };
    this.#state = "degraded";
    this.#lastErrorCode = "scan_schedule_unavailable";
    this.#rejectPending(error);
    this.#notifyUnexpected(error);
    if (!this.#started || this.#stopped) return;
    // Retry storage, not the provider. Explicit requests cannot hammer the store
    // or postpone an already scheduled recovery attempt.
    try {
      const now = safeNow(this.#clock());
      if (!this.#awaitingStorage(now)) {
        this.#armSchedule({ nextRunAt: now + 5_000, interval: this.#resolvedIntervalMilliseconds, kind: "storage" });
      }
    } catch (schedulingError) {
      // Even an invalid clock/timer must never escape the public Promise API.
      this.#notifyUnexpected(schedulingError);
    }
  }

  #storageRecovered(): void {
    if (!this.#beforeStorageFailure) return;
    if (!this.#stopped) this.#state = this.#beforeStorageFailure.state;
    this.#lastErrorCode = this.#beforeStorageFailure.errorCode;
    this.#beforeStorageFailure = null;
  }

  #persistSchedule(): PendingSchedule {
    const pending = this.#unpersistedSchedule!;
    const saved = this.#options.gate ? this.#options.gate.read() ?? this.#lastGate : null;
    const completedAt = Math.max(pending.gate.completedAt, saved?.completedAt ?? 0);
    const protectedUntil = pending.clearProtection
      ? pending.gate.protectedUntil
      : Math.max(pending.gate.protectedUntil, saved?.protectedUntil ?? 0);
    pending.gate = {
      completedAt, protectedUntil,
      continuation: completedAt === pending.gate.completedAt && pending.gate.continuation,
    };
    const nextRunBeforeProtection = Math.max(
      pending.nextRunAt,
      pending.gate.continuation ? 0 : completedAt + this.#minimumIntervalMilliseconds,
    );
    if (protectedUntil > nextRunBeforeProtection) {
      pending.kind = "retry";
    }
    pending.nextRunAt = Math.max(nextRunBeforeProtection, protectedUntil);
    // Leave pending intact on failure; recovery never turns this into a synthetic
    // provider failure or resets the deadline from the time storage recovers.
    this.#options.gate?.write(pending.gate);
    this.#lastGate = pending.gate;
    this.#unpersistedSchedule = null;
    this.#storageRecovered();
    return pending;
  }

  #notifyUnexpected(error: unknown): void {
    try {
      this.#options.onUnexpectedError?.(error, this.health());
    } catch {
      // Operational observers cannot change scanner state or create rejections.
    }
  }

  #readIntervalMilliseconds(): number {
    try {
      const interval = this.#options.getIntervalMilliseconds?.() ?? this.#resolvedIntervalMilliseconds;
      this.#resolvedIntervalMilliseconds = checkedInterval(interval);
    } catch (error) {
      // A failed policy read must not strand the timer or break a committed order's notification.
      this.#notifyUnexpected(error);
    }
    return this.#resolvedIntervalMilliseconds;
  }

  #clearTimer(): void {
    if (this.#scheduled) this.#clearTimeout(this.#scheduled.timer);
    this.#scheduled = null;
  }

  #armSchedule({ nextRunAt, interval, kind }: Schedule): void {
    if (!this.#started || this.#stopped) return;
    this.#clearTimer();
    const timer = this.#setTimeout(() => {
      if (this.#scheduled?.timer !== timer) return;
      this.#scheduled = null;
      if (kind === "normal") {
        const currentInterval = this.#readIntervalMilliseconds();
        const now = safeNow(this.#clock());
        const dueAt = (this.#lastCompletedAt ?? now) + currentInterval;
        // Expiry, tail completion, and manual settlement may have happened without an event.
        if (currentInterval > interval && dueAt > now) {
          this.#armSchedule({ nextRunAt: dueAt, interval: currentInterval, kind });
          return;
        }
      }
      void this.trigger("scheduled").catch(() => undefined);
    }, Math.max(0, nextRunAt - safeNow(this.#clock())));
    this.#scheduled = { nextRunAt, interval, kind, timer };
    timer.unref?.();
  }

  #scheduleNext(result: LedgerScanResult | null): void {
    try {
      const completedAt = safeNow(this.#clock());
      this.#lastCompletedAt = completedAt;
      const interval = this.#readIntervalMilliseconds();
      let nextRunAt = completedAt + interval;
      let kind: LedgerScheduleKind = "normal";
      let protectedUntil = 0;
      if (result?.errorCode === "scan_aborted") {
        // A cancelled request may have reached the provider. Retain genuine
        // deadlines without inventing a non-retryable failure.
        const seconds = result.retryAfterSeconds;
        const hint = seconds !== null && Number.isFinite(seconds) && seconds > 0
          ? completedAt + Math.min(MAX_RETRY_MS, seconds * 1_000) : 0;
        protectedUntil = Math.max(this.#lastGate?.protectedUntil ?? 0, hint);
        if (protectedUntil > nextRunAt) {
          nextRunAt = protectedUntil;
          kind = "retry";
        }
      } else if (result?.status === "PARTIAL") {
        nextRunAt = completedAt;
        kind = "continuation";
      } else if (!result || result.status === "FAILED") {
        kind = "retry";
        nextRunAt = completedAt + retryDelay(result, interval, this.#consecutiveFailures);
        protectedUntil = nextRunAt;
      }
      // Keep the original deadline for storage recovery and graceful shutdown.
      this.#unpersistedSchedule = {
        gate: { completedAt, protectedUntil, continuation: kind === "continuation" },
        nextRunAt, interval, kind,
        clearProtection: result?.errorCode !== "scan_aborted" &&
          (result?.status === "COMPLETED" || result?.status === "PARTIAL"),
      };
      this.#armSchedule(this.#persistSchedule());
    } catch (error) {
      this.#storageFailed(error);
      throw error;
    }
  }
}

export function isUnchangedLedgerScan(result: LedgerScanResult): boolean {
  return result.status === "COMPLETED" && result.createdEntries === 0 && result.isolatedDetails === 0 &&
    result.conflicts === 0 && result.errorCode === null;
}

function safeNow(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError("ledger scheduler clock is invalid");
  }
  return value;
}
