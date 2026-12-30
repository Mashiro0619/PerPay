// SPDX-License-Identifier: MIT
import type { ActivityRecorder } from "../audit/activity.ts";
import { AdminOperationError } from "../database/admin-operation-store.ts";
import type { EpayStore } from "../epay/store.ts";
import { SchedulerRuns, schedulerClock } from "../infrastructure/scheduling.ts";
import {
  WebhookScheduler,
  WebhookStoreError,
  type WebhookBatchRetryItemResult,
  type WebhookBatchRetryResult,
  type WebhookDelivery,
  type WebhookSchedulerHealth,
  type WebhookStore,
} from "../notifications/index.ts";
import {
  SiteWebhookProcessor,
  type PreparedWebhookRetry,
  type SiteRetryWebhookInput,
  type WebhookDiagnosticInput,
} from "../notifications/site-processor.ts";
import type { SiteStore } from "../sites/store.ts";

const MAX_QUEUED_MANUAL_WEBHOOK_RETRIES = 200;
type QueuedRetry = SiteRetryWebhookInput & { readonly siteId: string };

export interface SiteBatchRetryWebhookInput {
  readonly expectedClientId?: string | undefined;
  readonly deliveryIds: readonly string[];
  readonly actorId: string;
  readonly requestId?: string | undefined;
  readonly remoteAddressHash?: string | undefined;
}

interface WebhookWorkerOptions {
  readonly activity?: ActivityRecorder | undefined;
  readonly webhooks: WebhookStore;
  readonly sites: SiteStore;
  readonly epay?: EpayStore | undefined;
  readonly clock: () => number;
  readonly canDispatch: () => boolean;
  readonly onError: (event: string, error: unknown, details?: Readonly<Record<string, unknown>>) => void;
}

/** Owns one webhook generation: scheduler, diagnostics, manual retries, and queue. */
export class WebhookWorker {
  readonly #webhooks: WebhookStore;
  readonly #readNow: () => number;
  readonly #canDispatch: () => boolean;
  readonly #onError: WebhookWorkerOptions["onError"];
  readonly #service: SiteWebhookProcessor;
  readonly #scheduler: WebhookScheduler;
  readonly #abort = new AbortController();
  readonly #runs = new SchedulerRuns<unknown>();
  readonly #inFlight = new Set<string>();
  readonly #queue = new Map<string, QueuedRetry>();

  constructor(options: WebhookWorkerOptions) {
    this.#webhooks = options.webhooks;
    this.#readNow = schedulerClock(options.clock, "runtime controller clock");
    this.#canDispatch = options.canDispatch;
    this.#onError = options.onError;
    this.#service = new SiteWebhookProcessor({
      // A completed send frees exactly one slot. Resume can release several.
      onAvailable: () => this.drain(1),
      sites: options.sites, webhooks: options.webhooks, epay: options.epay,
      clock: options.clock, activity: options.activity,
    });
    this.#scheduler = new WebhookScheduler({
      activity: options.activity, service: this.#service, store: options.webhooks,
      intervalMilliseconds: 1_000, maximumDeliveriesPerRun: 32, clock: options.clock,
      onResult: (result, health) => {
        if (result.reason === "scheduled" && result.processed === 0) return;
        console.log(JSON.stringify({
          level: result.failed > 0 || health.state === "degraded" ? "warn" : "info",
          event: "webhook_delivery_finished", reason: result.reason,
          processed: result.processed, acknowledged: result.acknowledged,
          failed: result.failed, pending: result.pending, dead_letters: health.deadLetters,
        }));
      },
      onUnexpectedError: (error) => this.#onError("webhook_scheduler_failed", error),
    });
  }

  start(): void {
    void this.#scheduler.start().catch((error) => this.#onError("webhook_scheduler_startup_failed", error));
  }

  health(): WebhookSchedulerHealth { return this.#scheduler.health(); }

  async trigger(reason: string): Promise<void> {
    await this.#scheduler.trigger(reason);
  }

  stop(): Promise<void> {
    return this.#runs.stop(() => {
      this.#queue.clear();
      this.#abort.abort();
      return this.#scheduler.stop();
    });
  }

  testWebhook(input: WebhookDiagnosticInput) {
    return this.#runs.run(() => this.#service.testWebhook({
      ...input, signal: AbortSignal.any([input.signal, this.#abort.signal]),
    }));
  }

  retryDelivery(input: SiteRetryWebhookInput): WebhookDelivery {
    this.#assertNotRetrying(input.deliveryId);
    const retry = this.#service.retryDelivery(input);
    this.#launchRetry(retry);
    return retry.delivery;
  }

  retryBatch(input: SiteBatchRetryWebhookInput): WebhookBatchRetryResult {
    const { deliveryIds, ...context } = input;
    const prepared: PreparedWebhookRetry[] = [];
    const queued: QueuedRetry[] = [];
    const reserved = new Set<string>();

    const result = this.#webhooks.acceptBatchRetry({ ...context, now: this.#readNow() }, claim => {
      const items: WebhookBatchRetryItemResult[] = [];
      const siteIds = new Set<string>();
      for (const deliveryId of new Set(deliveryIds)) {
        try {
          this.#assertNotRetrying(deliveryId);
          const request = { ...context, deliveryId, recordAudit: false };
          const retry = this.#service.retryDelivery(request, claim, reserved);
          if (retry.execute) {
            reserved.add(retry.siteId);
            prepared.push(retry);
          } else {
            if (this.#queue.size + queued.length >= MAX_QUEUED_MANUAL_WEBHOOK_RETRIES) {
              throw new WebhookStoreError("webhook_unavailable", "批量重试队列已满，请稍后再试");
            }
            queued.push({ ...request, siteId: retry.siteId });
          }
          siteIds.add(retry.siteId);
          items.push({
            deliveryId,
            outcome: retry.execute ? "started" : "queued",
            delivery: retry.delivery,
            code: null,
            message: null,
          });
        } catch (error) {
          if (!(error instanceof WebhookStoreError || error instanceof AdminOperationError)) throw error;
          items.push({ deliveryId, outcome: "skipped", delivery: null, code: error.code, message: error.message });
        }
      }
      const startedCount = prepared.length;
      const queuedCount = queued.length;
      const acceptedCount = startedCount + queuedCount;
      return {
        result: { acceptedCount, startedCount, queuedCount, skippedCount: items.length - acceptedCount, items },
        siteIds,
      };
    });

    // Publish only after the transaction commits. Queued requests retain no credentials.
    for (const request of queued) this.#queue.set(request.deliveryId, request);
    for (const retry of prepared) this.#launchRetry(retry);
    this.drain();
    return result;
  }

  drain(slots = this.#service.concurrency): void {
    for (const [deliveryId, request] of this.#queue) {
      if (this.#runs.stopped || !this.#canDispatch()) return;
      if (!this.#service.canDispatch(request.siteId)) continue;
      this.#queue.delete(deliveryId);
      try {
        this.retryDelivery(request);
        if (--slots === 0) return;
      } catch (error) {
        if (error instanceof WebhookStoreError || error instanceof AdminOperationError) continue;
        this.#onError("webhook_manual_retry_failed", error, { delivery_id: deliveryId });
      }
    }
  }

  #assertNotRetrying(deliveryId: string): void {
    if (this.#inFlight.has(deliveryId) || this.#queue.has(deliveryId)) {
      throw new WebhookStoreError("webhook_delivery_state_conflict", "该通知已在重试队列中");
    }
  }

  #launchRetry(retry: PreparedWebhookRetry): void {
    const { deliveryId } = retry.delivery;
    this.#inFlight.add(deliveryId);
    void this.#runs.run(() => retry.execute(this.#abort.signal), () => {
      this.#inFlight.delete(deliveryId);
    }).catch(error => this.#onError("webhook_manual_retry_failed", error, { delivery_id: deliveryId }));
  }
}
