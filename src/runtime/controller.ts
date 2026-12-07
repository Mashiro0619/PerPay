import type { EpayStore } from "../epay/store.ts";
import { SiteWebhookProcessor, type SiteRetryWebhookInput } from "../notifications/site-processor.ts";
import type { AlipayAccountSnapshot } from "../alipay-accounts/model.ts";
import type { SiteStore } from "../sites/store.ts";
import { CheckoutVerifier } from "./checkout-verification.ts";
import { LedgerManualScanner } from "./ledger-manual-scan.ts";
import type { LedgerManualScanRequest, LedgerManualScanStatus, LedgerManualScanUnavailableReason } from "../shared/ledger-manual-scan.ts";
import { ledgerScanGate } from "../ledger/scan-gate.ts";
import type { AppDatabase } from "../database/database.ts";
import {
  SdkAlipayLedgerProvider,
  DEFAULT_ACCOUNT_LOG_PAGE_SIZE,
  NodeV3Transport,
} from "../infrastructure/alipay/index.ts";
import {
  LedgerIngestScheduler,
  LedgerIngestService,
  LedgerScanCadencePolicy,
  normalLedgerOverlapMilliseconds,
  isUnchangedLedgerScan,
  parseOccurredAt,
  type LedgerSchedulerHealth,
  type LedgerStore,
} from "../ledger/index.ts";
import {
  NodeWebhookTransport,
  WebhookDeliveryService,
  WebhookScheduler,
  WebhookStoreError,
  type WebhookBatchRetryItemResult,
  type WebhookBatchRetryResult,
  type WebhookDelivery,
  type WebhookSchedulerHealth,
  type WebhookStore,
} from "../notifications/index.ts";
import { AdminOperationError } from "../database/admin-operation-store.ts";
import type { OrderService } from "../orders/service.ts";
import {
  ReconciliationScheduler,
  type ReconciliationSchedulerHealth,
  type ReconciliationStore,
} from "../reconciliation/index.ts";
import { isProductionProvider, type InstanceRuntimeSettingsSnapshot, type RuntimeSettingsSnapshot } from "../settings/model.ts";
type PaymentRuntimeSnapshot = RuntimeSettingsSnapshot | InstanceRuntimeSettingsSnapshot;
import { SettingsError } from "../settings/store.ts";
import { collectionCodeError } from "../shared/collection-code.ts";
import type { ActivityRecorder } from "../audit/activity.ts";
import { createAuditContext, currentAuditContext, runWithAuditContext } from "../audit/context.ts";

export interface RevisionedLedgerHealth extends LedgerSchedulerHealth {
  readonly enabled: boolean;
  readonly paymentRevision: number | null;
}

export interface RevisionedReconciliationHealth extends ReconciliationSchedulerHealth {
  readonly enabled: boolean;
  readonly paymentRevision: number | null;
}

export interface PaymentRuntimeStatus {
  readonly configured: boolean;
  readonly transitioning: boolean;
  readonly paymentRevision: number;
  readonly activeProviderAccountKey: string | null;
  readonly scanIntervalMilliseconds: number | null;
  readonly maximumSuccessAgeMilliseconds: number | null;
}

interface RuntimeControllerOptions {
  readonly epay?: EpayStore;
  readonly activity?: ActivityRecorder | undefined;
  readonly database: AppDatabase;
  readonly orders: OrderService;
  readonly ledger: LedgerStore;
  readonly reconciliation: ReconciliationStore;
  readonly webhooks: WebhookStore;
  readonly sites?: SiteStore | null;
  readonly clock?: (() => number) | undefined;
  readonly accounts?: (() => readonly AlipayAccountSnapshot[]) | undefined;
}

interface AccountWorker {
  readonly account: AlipayAccountSnapshot;
  readonly scheduler: LedgerIngestScheduler;
  readonly manualScanner: LedgerManualScanner;
}

export interface AccountRuntimeHealth {
  readonly state: string;
  readonly lastSuccessAt: number | null;
  readonly lastErrorCode: string | null;
  readonly collectionReady: boolean;
}

const disabledLedgerHealth: RevisionedLedgerHealth = Object.freeze({
  enabled: false,
  paymentRevision: null,
  state: "idle",
  inFlight: false,
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastErrorCode: null,
  consecutiveFailures: 0,
});

const disabledReconciliationHealth: RevisionedReconciliationHealth = Object.freeze({
  enabled: false,
  paymentRevision: null,
  state: "idle",
  inFlight: false,
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastErrorCode: null,
  consecutiveFailures: 0,
  pendingOrders: 0,
  continuationPending: false,
});

const MAX_IN_FLIGHT_MANUAL_WEBHOOK_RETRIES = 4;
const MAX_QUEUED_MANUAL_WEBHOOK_RETRIES = 200;

interface PreparedManualWebhookRetry {
  readonly delivery: WebhookDelivery;
  readonly siteId: string | null;
  readonly execute: () => Promise<unknown>;
}

export interface SiteBatchRetryWebhookInput {
  readonly expectedClientId?: string | undefined;
  readonly deliveryIds: readonly string[];
  readonly actorId: string;
  readonly requestId?: string | undefined;
  readonly remoteAddressHash?: string | undefined;
}

/** Owns every background worker that depends on mutable business settings. */
export class RuntimeController {
  readonly #epay: EpayStore | undefined;
  readonly #activity: ActivityRecorder | undefined;
  readonly #database: AppDatabase;
  readonly #orders: OrderService;
  readonly #ledger: LedgerStore;
  readonly #reconciliation: ReconciliationStore;
  readonly #webhooks: WebhookStore;
  readonly #sites: SiteStore | null;
  readonly #clock: () => number;
  readonly #checkoutVerifier: CheckoutVerifier;
  readonly #ledgerManualScanner: LedgerManualScanner;
  readonly #accounts: (() => readonly AlipayAccountSnapshot[]) | undefined;
  readonly #accountWorkers = new Map<string, AccountWorker>();
  readonly #accountTransitions = new Set<string>();
  readonly #pausedAccountHealth = new Map<string, RevisionedLedgerHealth>();
  #ledgerScheduler: LedgerIngestScheduler | null = null;
  #reconciliationScheduler: ReconciliationScheduler | null = null;
  #webhookScheduler: WebhookScheduler | null = null;
  #webhookService: WebhookDeliveryService | SiteWebhookProcessor | null = null;
  #webhookRetryAbort: AbortController | null = null;
  readonly #webhookRetries = new Set<Promise<unknown>>();
  readonly #inFlightWebhookRetryIds = new Set<string>();
  readonly #queuedWebhookRetryIds = new Set<string>();
  readonly #webhookRetryQueue: SiteRetryWebhookInput[] = [];
  #snapshot: PaymentRuntimeSnapshot | null = null;
  #ledgerRevision: number | null = null;
  #reconciliationRevision: number | null = null;
  #pausedLedgerHealth: RevisionedLedgerHealth | null = null;
  #pausedReconciliationHealth: RevisionedReconciliationHealth | null = null;
  #started = false;
  #stopped = false;
  #transitioning = false;
  #mutation: Promise<void> = Promise.resolve();

  constructor(options: RuntimeControllerOptions) {
    this.#epay = options.epay;
    this.#activity = options.activity;
    this.#database = options.database;
    this.#orders = options.orders;
    this.#ledger = options.ledger;
    this.#reconciliation = options.reconciliation;
    this.#webhooks = options.webhooks;
    this.#sites = options.sites ?? null;
    this.#clock = options.clock ?? (() => Date.now());
    this.#checkoutVerifier = new CheckoutVerifier(this.#clock);
    this.#ledgerManualScanner = new LedgerManualScanner(this.#clock);
    this.#accounts = options.accounts;
  }

  start(snapshot: PaymentRuntimeSnapshot): Promise<void> {
    if (this.#started) return Promise.reject(new Error("runtime controller is already started"));
    if (this.#stopped) return Promise.reject(new Error("runtime controller is stopped"));
    this.#started = true;
    return this.apply(snapshot);
  }

  apply(snapshot: PaymentRuntimeSnapshot): Promise<void> {
    if (this.#stopped) return Promise.reject(new Error("runtime controller is stopped"));
    const operation = this.#mutation.catch(() => undefined).then(() => this.#applySnapshot(snapshot));
    this.#mutation = operation;
    return operation;
  }

  beginPaymentTransition(): Promise<void> {
    if (this.#stopped) return Promise.reject(new Error("runtime controller is stopped"));
    this.#transitioning = true;
    this.#ledgerManualScanner.invalidate();
    const operation = this.#mutation.catch(() => undefined).then(() => this.#pause());
    this.#mutation = operation;
    return operation;
  }

  beginAccountTransition(accountId: string): Promise<void> {
    this.#accountTransitions.add(accountId);
    const operation = this.#mutation.catch(() => undefined).then(async () => {
      const worker = this.#accountWorkers.get(accountId);
      if (!worker) return;
      worker.manualScanner.invalidate();
      await worker.scheduler.stop();
      this.#pausedAccountHealth.set(accountId, { enabled: true, paymentRevision: worker.account.revision, ...worker.scheduler.health() });
      this.#accountWorkers.delete(accountId);
    });
    this.#mutation = operation;
    return operation;
  }

  applyAccounts(accountId: string): Promise<void> {
    const operation = this.#mutation.catch(() => undefined).then(async () => {
      this.#accountTransitions.delete(accountId);
      this.#pausedAccountHealth.delete(accountId);
      if (!this.#snapshot || this.#transitioning || this.#stopped) return;
      await this.#applyMultiAccountSnapshot(this.#snapshot);
    });
    this.#mutation = operation;
    return operation;
  }

  accountHealth(accountId: string): AccountRuntimeHealth {
    const account = this.#accounts?.().find(account => account.id === accountId);
    if (account && account.environment !== "PRODUCTION") {
      return { state: "unsupported", lastSuccessAt: null, lastErrorCode: "provider_environment_unsupported", collectionReady: false };
    }
    const worker = this.#accountWorkers.get(accountId);
    const health = worker?.scheduler.health();
    const lastSuccessAt = health?.lastSuccessAt ?? null;
    const ready = Boolean(account?.enabled && account.configured && health &&
      !this.#accountTransitions.has(accountId) && !this.#transitioning && !this.#stopped && health.state !== "stopped" &&
      // Compensation progress preserves the last completed normal coverage.
      // The scheduler retains normal catch-up and actual errors separately.
      (health.lastErrorCode === null || health.lastErrorCode === "compensation_continuation") &&
      isFresh(lastSuccessAt, this.#clock(), account.provider!.maximumSuccessAgeMilliseconds));
    return { state: this.#accountTransitions.has(accountId) ? "transitioning" : health?.state ?? "unconfigured",
      lastSuccessAt, lastErrorCode: health?.lastErrorCode ?? null, collectionReady: ready };
  }

  async stop(): Promise<void> {
    if (this.#stopped) {
      await this.#mutation.catch(() => undefined);
      return;
    }
    this.#stopped = true;
    this.#ledgerManualScanner.invalidate();
    await this.#mutation.catch(() => undefined);
    await this.#stopSchedulers();
  }

  status(): PaymentRuntimeStatus {
    const snapshot = this.#snapshot;
    const accounts = this.#accounts?.() ?? null;
    const primaryAccount = accounts
      ? accounts.find(account => account.enabled && account.configured && isProductionProvider(account.provider))
        ?? accounts.find(account => isProductionProvider(account.provider))
        ?? null
      : null;
    const provider = accounts
      ? primaryAccount?.provider ?? null
      : isProductionProvider(snapshot?.provider) ? snapshot.provider : null;
    return Object.freeze({
      configured: accounts ? accounts.some(account => account.environment === "PRODUCTION" && account.configured && account.enabled && isProductionProvider(account.provider)) : snapshot !== null && isPaymentConfigured(snapshot),
      transitioning: this.#transitioning,
      paymentRevision: snapshot?.paymentRevision ?? 0,
      activeProviderAccountKey: accounts
        ? primaryAccount?.providerAccountKey ?? null
        : isProductionProvider(snapshot?.provider) ? snapshot.activeProviderAccountKey : null,
      scanIntervalMilliseconds: provider?.scanIntervalMilliseconds ?? null,
      maximumSuccessAgeMilliseconds: provider?.maximumSuccessAgeMilliseconds ?? null,
    });
  }

  ledgerHealth(): RevisionedLedgerHealth {
    if (this.#accounts) {
      const workers = [...this.#accountWorkers.values()];
      if (!workers.length) return disabledLedgerHealth;
      const health = workers.map(worker => worker.scheduler.health());
      return { enabled: true, paymentRevision: this.#snapshot?.paymentRevision ?? 0,
        state: health.some(item => item.state === "degraded") ? "degraded" : health.some(item => item.inFlight) ? "running" : "idle",
        inFlight: health.some(item => item.inFlight),
        lastAttemptAt: maximumTimestamp(health.map(item => item.lastAttemptAt)),
        lastSuccessAt: maximumTimestamp(health.map(item => item.lastSuccessAt)),
        lastErrorCode: health.find(item => item.lastErrorCode && item.lastErrorCode !== "compensation_continuation")?.lastErrorCode ??
          health.find(item => item.lastErrorCode)?.lastErrorCode ?? null,
        consecutiveFailures: Math.max(...health.map(item => item.consecutiveFailures)) };
    }
    if (!this.#ledgerScheduler) return disabledLedgerHealth;
    return Object.freeze({
      enabled: true,
      paymentRevision: this.#ledgerRevision,
      ...this.#ledgerScheduler.health(),
    });
  }

  ledgerNextRunAt(): number | null {
    if (this.#accounts) {
      const times = [...this.#accountWorkers.values()].flatMap(worker => {
        const next = worker.scheduler.nextScanAt();
        return worker.scheduler.health().inFlight || next === null ? [] : [next];
      });
      return times.length ? Math.min(...times) : null;
    }
    if (!this.#ledgerScheduler || this.#transitioning) return null;
    const health = this.#ledgerScheduler.health();
    return health.inFlight || health.state === "stopped" ? null : this.#ledgerScheduler.nextScanAt();
  }

  ledgerManualScan(accountId?: string): LedgerManualScanStatus {
    const worker = this.#accounts ? this.#accountWorker(accountId) : null;
    const scheduler = this.#accounts ? worker?.scheduler : this.#ledgerScheduler;
    let reason: LedgerManualScanUnavailableReason | null = null;
    if (this.#stopped || !this.#started) reason = "stopped";
    else if (this.#transitioning) reason = "transitioning";
    else if (!scheduler || !this.#snapshot || (!this.#accounts && !isPaymentConfigured(this.#snapshot))) reason = "not_configured";
    else if (scheduler.health().state === "stopped") reason = "stopped";
    else if (scheduler.health().lastErrorCode === "scan_schedule_unavailable") reason = "storage_unavailable";
    return { available: reason === null, unavailable_reason: reason, request: (worker?.manualScanner ?? this.#ledgerManualScanner).get() };
  }

  requestLedgerScan(accountId?: string): LedgerManualScanRequest {
    const worker = this.#accounts ? this.#accountWorker(accountId) : null;
    const scheduler = this.#accounts ? worker?.scheduler : this.#ledgerScheduler;
    if (!scheduler || !this.ledgerManualScan(accountId).available) throw new Error("ledger scan unavailable");
    return (worker?.manualScanner ?? this.#ledgerManualScanner).request(scheduler,
      () => !this.#stopped && !this.#transitioning && (worker ? this.#accountWorkers.get(worker.account.id) === worker : this.#ledgerScheduler === scheduler));
  }

  #accountWorker(accountId?: string): AccountWorker | null {
    if (accountId) return this.#accountWorkers.get(accountId) ?? null;
    return this.#accountWorkers.size === 1 ? this.#accountWorkers.values().next().value! : null;
  }

  reconciliationHealth(): RevisionedReconciliationHealth {
    if (!this.#reconciliationScheduler) return disabledReconciliationHealth;
    return Object.freeze({
      enabled: true,
      paymentRevision: this.#reconciliationRevision,
      ...this.#reconciliationScheduler.health(),
    });
  }

  webhookHealth(): WebhookSchedulerHealth {
    if (this.#webhookScheduler) return this.#webhookScheduler.health();
    const counts = this.#webhooks.counts();
    return Object.freeze({
      enabled: false,
      state: "idle",
      inFlight: false,
      lastAttemptAt: null,
      lastSuccessAt: null,
      lastErrorCode: null,
      consecutiveFailures: 0,
      pendingDeliveries: counts.pending,
      deadLetters: counts.dead,
    });
  }

  checkoutVerification(orderId: string) { return this.#checkoutVerifier.get(orderId); }

  requestCheckoutVerification(orderId: string) {
    const order = this.#orders.adminGet(orderId);
    const worker = this.#accounts ? this.#accountWorkers.get(order.alipayAccountId) : null;
    const scheduler = this.#accounts ? worker?.scheduler : this.#ledgerScheduler, reconciliation = this.#reconciliationScheduler;
    if (!scheduler || !reconciliation || this.#stopped || this.#transitioning) throw new Error("payment runtime unavailable");
    if (order.checkout.status !== "OPEN" || order.payment.status !== "UNPAID") return this.#checkoutVerifier.get(orderId);
    return this.#checkoutVerifier.request(orderId, scheduler, async () => { await reconciliation.verifyOrder(orderId); this.#orders.adminGet(orderId); },
      () => !this.#stopped && !this.#transitioning && (worker ? this.#accountWorkers.get(order.alipayAccountId) === worker : this.#ledgerScheduler === scheduler) && this.#reconciliationScheduler === reconciliation);
  }

  async triggerOrder(orderId: string): Promise<void> {
    if (this.#accounts) this.#accountWorkers.get(this.#orders.adminGet(orderId).alipayAccountId)?.scheduler.refreshSchedule();
    else this.#ledgerScheduler?.refreshSchedule();
    await this.#reconciliationScheduler?.triggerOrder(orderId);
  }

  async triggerReconciliation(reason: string): Promise<void> {
    await this.#reconciliationScheduler?.triggerSweep(reason);
  }

  async triggerWebhook(reason: string): Promise<void> {
    await this.#webhookScheduler?.trigger(reason);
  }

  retryWebhookDelivery(input: SiteRetryWebhookInput): WebhookDelivery {
    if (this.#stopped || this.#transitioning || !this.#webhookService || !this.#webhookRetryAbort) {
      throw new WebhookStoreError("webhook_unavailable", "通知投递服务未运行");
    }
    if (this.#webhookRetries.size >= MAX_IN_FLIGHT_MANUAL_WEBHOOK_RETRIES) {
      throw new WebhookStoreError("webhook_unavailable", "当前并发重试通知过多，请稍后重试");
    }
    return this.#startManualWebhookRetry(input);
  }

  retryWebhookDeliveriesBatch(input: SiteBatchRetryWebhookInput): WebhookBatchRetryResult {
    if (this.#stopped || this.#transitioning || !this.#webhookService || !this.#webhookRetryAbort) {
      throw new WebhookStoreError("webhook_unavailable", "通知投递服务未运行");
    }
    const { deliveryIds, ...context } = input;
    const preparedRetries: PreparedManualWebhookRetry[] = [];
    const queuedRetries: SiteRetryWebhookInput[] = [];

    const result = this.#webhooks.acceptBatchRetry({ ...context, now: safeNow(this.#clock()) }, claim => {
      const items: WebhookBatchRetryItemResult[] = [];
      const siteIds = new Set<string>();
      for (const deliveryId of new Set(deliveryIds)) {
        if (this.#inFlightWebhookRetryIds.has(deliveryId) || this.#queuedWebhookRetryIds.has(deliveryId)) {
          items.push({
            deliveryId,
            outcome: "skipped",
            delivery: null,
            code: "webhook_delivery_state_conflict",
            message: "该通知已在重试队列中",
          });
          continue;
        }

        const startImmediately =
          this.#webhookRetries.size + preparedRetries.length < MAX_IN_FLIGHT_MANUAL_WEBHOOK_RETRIES;
        if (!startImmediately && this.#webhookRetryQueue.length + queuedRetries.length >= MAX_QUEUED_MANUAL_WEBHOOK_RETRIES) {
          items.push({
            deliveryId,
            outcome: "skipped",
            delivery: null,
            code: "webhook_unavailable",
            message: "批量重试队列已满，请稍后再试",
          });
          continue;
        }

        const itemInput: SiteRetryWebhookInput = { ...context, deliveryId, recordAudit: false };
        try {
          const prepared = startImmediately ? this.#prepareManualWebhookRetry(itemInput, claim) : null;
          const { delivery, siteId } = prepared ?? this.#inspectManualWebhookRetry(itemInput);
          if (prepared) preparedRetries.push(prepared);
          else queuedRetries.push(itemInput);
          if (siteId) siteIds.add(siteId);
          items.push({
            deliveryId,
            outcome: startImmediately ? "started" : "queued",
            delivery,
            code: null,
            message: null,
          });
        } catch (error) {
          if (!(error instanceof WebhookStoreError || error instanceof AdminOperationError)) throw error;
          items.push({
            deliveryId,
            outcome: "skipped",
            delivery: null,
            code: error.code,
            message: error.message,
          });
        }
      }
      const startedCount = preparedRetries.length;
      const queuedCount = queuedRetries.length;
      const acceptedCount = startedCount + queuedCount;
      return {
        result: { acceptedCount, startedCount, queuedCount, skippedCount: items.length - acceptedCount, items },
        siteIds,
      };
    });

    // Publish the in-memory queue and launch delivery only after the claims and audit commit.
    for (const queued of queuedRetries) {
      this.#webhookRetryQueue.push(queued);
      this.#queuedWebhookRetryIds.add(queued.deliveryId);
    }
    for (const prepared of preparedRetries) this.#launchManualWebhookRetry(prepared);
    this.#drainManualWebhookRetryQueue();
    return result;
  }

  #startManualWebhookRetry(input: SiteRetryWebhookInput): WebhookDelivery {
    const prepared = this.#prepareManualWebhookRetry(input);
    this.#launchManualWebhookRetry(prepared);
    return prepared.delivery;
  }

  #prepareManualWebhookRetry(
    input: SiteRetryWebhookInput,
    claim: WebhookStore["claimDeliveryForRetry"] = candidate => this.#webhooks.claimDeliveryForRetry(candidate),
  ): PreparedManualWebhookRetry {
    if (this.#stopped || this.#transitioning || !this.#webhookService || !this.#webhookRetryAbort) {
      throw new WebhookStoreError("webhook_unavailable", "通知投递服务未运行");
    }
    const signal = this.#webhookRetryAbort.signal;
    const service = this.#webhookService;
    if (service instanceof SiteWebhookProcessor) {
      const { delivery, siteId, execute } = service.retryDelivery(input, claim);
      return { delivery, siteId, execute: () => execute(signal) };
    }
    const snapshot = this.#snapshot;
    if (!snapshot || !isWebhookConfigured(snapshot)) {
      throw new WebhookStoreError("webhook_disabled", "通知功能未启用");
    }
    const claimed = claim({
      ...input,
      activeAllowedOrigin: snapshot.webhook.allowedOrigin,
      now: safeNow(this.#clock()),
      leaseMilliseconds: 30_000,
      maximumAttempts: snapshot.webhook.maximumAttempts,
      secretFingerprint: snapshot.webhook.signingKeyFingerprint,
    });
    return { delivery: claimed.delivery, siteId: claimed.target.apiClientId, execute: () => service.deliverClaimed(claimed, signal) };
  }

  #launchManualWebhookRetry(retry: PreparedManualWebhookRetry): void {
    const deliveryId = retry.delivery.deliveryId;
    this.#inFlightWebhookRetryIds.add(deliveryId);
    const task = Promise.resolve()
      .then(retry.execute)
      .catch((error: unknown) => {
        this.#logError("webhook_manual_retry_failed", error, { delivery_id: deliveryId });
      })
      .finally(() => {
        this.#webhookRetries.delete(task);
        this.#inFlightWebhookRetryIds.delete(deliveryId);
        this.#drainManualWebhookRetryQueue();
      });
    this.#webhookRetries.add(task);
  }

  #inspectManualWebhookRetry(input: SiteRetryWebhookInput): {
    readonly delivery: WebhookDelivery;
    readonly siteId: string | null;
  } {
    if (this.#stopped || this.#transitioning || !this.#webhookService || !this.#webhookRetryAbort) {
      throw new WebhookStoreError("webhook_unavailable", "通知投递服务未运行");
    }
    if (this.#webhookService instanceof SiteWebhookProcessor) {
      return this.#webhookService.inspectRetryEligibility(input);
    }
    const snapshot = this.#snapshot;
    if (!snapshot || !isWebhookConfigured(snapshot)) {
      throw new WebhookStoreError("webhook_disabled", "通知功能未启用");
    }
    const delivery = this.#webhooks.inspectRetryEligibility({
      expectedClientId: input.expectedClientId,
      deliveryId: input.deliveryId,
      actorId: input.actorId,
      activeAllowedOrigin: snapshot.webhook.allowedOrigin,
      now: safeNow(this.#clock()),
      maximumAttempts: snapshot.webhook.maximumAttempts,
      secretFingerprint: snapshot.webhook.signingKeyFingerprint,
    });
    return { delivery, siteId: null };
  }

  #drainManualWebhookRetryQueue(): void {
    while (
      !this.#stopped &&
      !this.#transitioning &&
      this.#webhookService !== null &&
      this.#webhookRetryAbort !== null &&
      this.#webhookRetries.size < MAX_IN_FLIGHT_MANUAL_WEBHOOK_RETRIES &&
      this.#webhookRetryQueue.length > 0
    ) {
      const next = this.#webhookRetryQueue.shift()!;
      this.#queuedWebhookRetryIds.delete(next.deliveryId);
      if (this.#inFlightWebhookRetryIds.has(next.deliveryId)) continue;
      try {
        this.#startManualWebhookRetry(next);
      } catch (error) {
        if (error instanceof WebhookStoreError || error instanceof AdminOperationError) continue;
        this.#logError("webhook_manual_retry_failed", error, { delivery_id: next.deliveryId });
      }
    }
  }

  assertProviderSwitchAllowed(
    current: PaymentRuntimeSnapshot,
    accountKey = current.activeProviderAccountKey,
    alipayAccountId?: string,
  ): void {
    if (!accountKey) return;
    const now = safeNow(this.#clock());
    const counts = this.#database.read((connection) => {
      const row = connection.prepare(
        `SELECT
           (SELECT COUNT(*) FROM ledger_entries
             WHERE provider_account_key = ?) AS ledger_entries,
           (SELECT COUNT(*)
              FROM payment_orders AS orders
              JOIN collection_profile_provider_accounts AS link
                ON link.profile_id = orders.collection_profile_id
             WHERE link.provider_account_key = ?
               AND orders.checkout_status = 'OPEN'
               AND orders.expires_at > ?
               AND orders.payment_status = 'UNPAID') AS open_orders,
           -- EXPIRED.closed_at is the later materialization time, not the payment deadline.
           (SELECT MAX(CASE WHEN orders.checkout_status = 'CLOSED' THEN orders.closed_at ELSE orders.expires_at END)
              FROM payment_orders AS orders
              JOIN collection_profile_provider_accounts AS link
                ON link.profile_id = orders.collection_profile_id
             WHERE link.provider_account_key = ?
               AND (orders.checkout_status != 'OPEN' OR orders.expires_at <= ?)
               AND orders.payment_status = 'UNPAID') AS latest_ended_order_at,
           (SELECT COUNT(*) FROM ingest_runs
             WHERE provider_account_key = ? AND status = 'RUNNING') AS running_scans`,
      ).get(accountKey, accountKey, now, accountKey, now, accountKey) as {
        readonly ledger_entries: bigint | number;
        readonly open_orders: bigint | number;
        readonly latest_ended_order_at: bigint | number | null;
        readonly running_scans: bigint | number;
      };
      return {
        ledgerEntries: Number(row.ledger_entries),
        openOrders: Number(row.open_orders),
        latestEndedOrderAt: row.latest_ended_order_at === null
          ? null
          : Number(row.latest_ended_order_at),
        runningScans: Number(row.running_scans),
      };
    });
    if (counts.openOrders > 0) {
      throw providerSwitchBlocked("当前查账账户仍有未支付订单");
    }
    const worker = alipayAccountId ? this.#accountWorkers.get(alipayAccountId) : null;
    const ledger = alipayAccountId ? this.#pausedAccountHealth.get(alipayAccountId) ?? (worker
      ? { enabled: true, paymentRevision: worker.account.revision, ...worker.scheduler.health() }
      : disabledLedgerHealth) : this.#pausedLedgerHealth ?? this.ledgerHealth();
    const reconciliation = this.#pausedReconciliationHealth ?? this.reconciliationHealth();
    if (counts.runningScans > 0 || ledger.inFlight || (!alipayAccountId && reconciliation.inFlight)) {
      throw providerSwitchBlocked("当前查账或自动确认收款任务尚未结束");
    }
    // No recorded income does not prove that the last order has no late-visible payment.
    // Only an unused account can skip the final collection/confirmation checks.
    if (counts.ledgerEntries === 0 && counts.latestEndedOrderAt === null) return;
    const maximumAge = current.provider?.maximumSuccessAgeMilliseconds;
    if (
      maximumAge === undefined ||
      !isFresh(ledger.lastSuccessAt, now, maximumAge) ||
      !isFresh(reconciliation.lastSuccessAt, now, maximumAge) ||
      ledger.paymentRevision !== current.paymentRevision ||
      (!alipayAccountId && reconciliation.paymentRevision !== current.paymentRevision)
    ) {
      throw providerSwitchBlocked("切换前需要当前查账账户完成近期查账和自动确认收款");
    }
    if (counts.latestEndedOrderAt !== null) {
      // Success time records when a request started. Only the completed normal
      // cursor proves that its actual safe-tail window covered the deadline.
      const cursor = this.#ledger.getCursor(accountKey, "NORMAL");
      if (
        !cursor?.complete ||
        cursor.lastCompletedAt === null ||
        parseOccurredAt(cursor.windowEnd) < counts.latestEndedOrderAt ||
        ledger.lastSuccessAt === null ||
        reconciliation.lastSuccessAt === null ||
        ledger.lastSuccessAt < counts.latestEndedOrderAt ||
        reconciliation.lastSuccessAt < counts.latestEndedOrderAt ||
        reconciliation.lastSuccessAt < cursor.lastCompletedAt ||
        reconciliation.inFlight ||
        reconciliation.continuationPending
      ) {
        throw providerSwitchBlocked("最近结束的未支付订单尚未经过查账和自动确认收款复核");
      }
    }
  }

  assertAccountProviderSwitchAllowed(account: AlipayAccountSnapshot): void {
    if (!this.#snapshot) throw providerSwitchBlocked("收款服务尚未启动，请稍后重试。");
    this.assertProviderSwitchAllowed({ ...this.#snapshot, provider: account.provider,
      activeProviderAccountKey: account.providerAccountKey, paymentRevision: account.revision }, account.providerAccountKey, account.id);
  }

  async #applySnapshot(snapshot: PaymentRuntimeSnapshot): Promise<void> {
    if (this.#accounts) return this.#applyMultiAccountSnapshot(snapshot);
    const previous = this.#snapshot;
    const paymentChanged = previous === null ||
      previous.paymentRevision !== snapshot.paymentRevision ||
      previous.activeProviderAccountKey !== snapshot.activeProviderAccountKey ||
      isPaymentConfigured(previous) !== isPaymentConfigured(snapshot);
    const paymentNeedsReplacement = this.#transitioning || paymentChanged ||
      (isPaymentConfigured(snapshot) &&
        (this.#ledgerScheduler === null || this.#reconciliationScheduler === null)) ||
      (!isPaymentConfigured(snapshot) &&
        (this.#ledgerScheduler !== null || this.#reconciliationScheduler !== null));
    const webhookConfigured = this.#sites !== null || isWebhookConfigured(snapshot);
    const webhookNeedsReplacement = previous === null ||
      (this.#sites === null && !sameWebhookConfiguration(previous, snapshot)) ||
      (webhookConfigured && this.#webhookScheduler === null) ||
      (!webhookConfigured && this.#webhookScheduler !== null);
    if (paymentNeedsReplacement) this.#transitioning = true;

    try {
      if (paymentNeedsReplacement) await this.#stopPaymentSchedulers();
      if (webhookNeedsReplacement) await this.#stopWebhookScheduler();
      if (paymentNeedsReplacement) await this.#installPaymentSchedulers(snapshot, true);
      if (webhookNeedsReplacement) await this.#installWebhookScheduler(snapshot);
      this.#snapshot = snapshot;
      if (paymentNeedsReplacement) {
        this.#pausedLedgerHealth = null;
        this.#pausedReconciliationHealth = null;
        this.#transitioning = false;
      }
      this.#drainManualWebhookRetryQueue();
    } catch (error) {
      const recoveryErrors: unknown[] = [];
      if (paymentNeedsReplacement) {
        try {
          await this.#stopPaymentSchedulers();
          if (previous) await this.#installPaymentSchedulers(previous, false);
        } catch (recoveryError) {
          recoveryErrors.push(recoveryError);
        }
      }
      if (webhookNeedsReplacement) {
        try {
          await this.#stopWebhookScheduler();
          if (previous) await this.#installWebhookScheduler(previous);
        } catch (recoveryError) {
          recoveryErrors.push(recoveryError);
        }
      }
      if (recoveryErrors.length > 0) {
        throw new AggregateError(
          [error, ...recoveryErrors],
          "runtime replacement failed and the previous workers could not be restored",
        );
      }
      throw error;
    }
  }

  async #applyMultiAccountSnapshot(snapshot: PaymentRuntimeSnapshot): Promise<void> {
    const accounts = this.#accounts!();
    const previous = this.#snapshot;
    this.#orders.initialize();
    for (const [id, worker] of this.#accountWorkers) {
      const account = accounts.find(account => account.id === id);
      if (account?.environment === "PRODUCTION" && isProductionProvider(account.provider) && account.providerAccountKey && account.revision === worker.account.revision &&
        previous?.paymentRevision === snapshot.paymentRevision) continue;
      worker.manualScanner.invalidate();
      await worker.scheduler.stop();
      this.#accountWorkers.delete(id);
    }
    if (!this.#reconciliationScheduler && this.#started && !this.#stopped) {
      const reconciliation = this.#createReconciliationScheduler(snapshot.paymentRevision);
      this.#reconciliationScheduler = reconciliation;
      this.#reconciliationRevision = snapshot.paymentRevision;
      void reconciliation.start().catch(error => this.#logError("reconciliation_scheduler_startup_failed", error));
    }
    this.#snapshot = snapshot;
    for (const account of accounts) {
      if (account.environment !== "PRODUCTION" || !isProductionProvider(account.provider) || !account.providerAccountKey || this.#accountWorkers.has(account.id) ||
        this.#accountTransitions.has(account.id) || this.#stopped) continue;
      const accountSnapshot: PaymentRuntimeSnapshot = { ...snapshot,
        provider: account.provider, activeProviderAccountKey: account.providerAccountKey,
        paymentRevision: account.revision };
      const scheduler = this.#createLedgerScheduler(accountSnapshot);
      this.#accountWorkers.set(account.id, { account, scheduler, manualScanner: new LedgerManualScanner(this.#clock) });
      scheduler.start();
    }
    const webhookConfigured = this.#sites !== null || isWebhookConfigured(snapshot);
    if (!previous || (!this.#sites && !sameWebhookConfiguration(previous, snapshot))) await this.#stopWebhookScheduler();
    if (webhookConfigured && !this.#webhookScheduler) await this.#installWebhookScheduler(snapshot);
    // Paused snapshots belong to the stopped workers; resumed guards must read
    // the new workers' actual scan and reconciliation progress.
    this.#pausedLedgerHealth = null;
    this.#pausedReconciliationHealth = null;
    for (const id of this.#accountWorkers.keys()) this.#pausedAccountHealth.delete(id);
    this.#transitioning = false;
    this.#drainManualWebhookRetryQueue();
  }

  async #pause(): Promise<void> {
    const ledger = this.#ledgerScheduler;
    const reconciliation = this.#reconciliationScheduler;
    const ledgerRevision = this.#ledgerRevision;
    const reconciliationRevision = this.#reconciliationRevision;
    try {
      await this.#stopPaymentSchedulers();
      this.#pausedLedgerHealth = ledger === null
        ? disabledLedgerHealth
        : Object.freeze({
            enabled: true,
            paymentRevision: ledgerRevision,
            ...ledger.health(),
          });
      this.#pausedReconciliationHealth = reconciliation === null
        ? disabledReconciliationHealth
        : Object.freeze({
            enabled: true,
            paymentRevision: reconciliationRevision,
            ...reconciliation.health(),
          });
    } catch (error) {
      this.#pausedLedgerHealth = null;
      this.#pausedReconciliationHealth = null;
      throw error;
    }
  }

  async #stopSchedulers(): Promise<void> {
    const results = await Promise.allSettled([
      this.#stopPaymentSchedulers(),
      this.#stopWebhookScheduler(),
    ]);
    const failures = results
      .filter((result): result is PromiseRejectedResult => result.status === "rejected")
      .map((result) => result.reason);
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, "runtime workers could not be stopped");
  }

  async #stopPaymentSchedulers(): Promise<void> {
    for (const [id, worker] of this.#accountWorkers) {
      worker.manualScanner.invalidate();
      await worker.scheduler.stop();
      this.#pausedAccountHealth.set(id, { enabled: true, paymentRevision: worker.account.revision, ...worker.scheduler.health() });
      this.#accountWorkers.delete(id);
    }
    this.#ledgerManualScanner.invalidate();
    const ledger = this.#ledgerScheduler;
    const reconciliation = this.#reconciliationScheduler;
    const ledgerRevision = this.#ledgerRevision;
    const reconciliationRevision = this.#reconciliationRevision;
    this.#ledgerScheduler = null;
    this.#reconciliationScheduler = null;
    this.#ledgerRevision = null;
    this.#reconciliationRevision = null;
    const results = await Promise.allSettled([
      ledger?.stop() ?? Promise.resolve(),
      reconciliation?.stop() ?? Promise.resolve(),
    ]);
    // Keep failed workers reachable: a stopped ledger may still hold an
    // unpersisted cooldown that must be flushed before replacement is allowed.
    if (results[0]?.status === "rejected") {
      this.#ledgerScheduler = ledger;
      this.#ledgerRevision = ledgerRevision;
    }
    if (results[1]?.status === "rejected") {
      this.#reconciliationScheduler = reconciliation;
      this.#reconciliationRevision = reconciliationRevision;
    }
    const failures = results
      .filter((result): result is PromiseRejectedResult => result.status === "rejected")
      .map((result) => result.reason);
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, "payment workers could not be stopped");
  }

  async #stopWebhookScheduler(): Promise<void> {
    const webhook = this.#webhookScheduler;
    const abort = this.#webhookRetryAbort;
    const retries = [...this.#webhookRetries];
    this.#webhookScheduler = null;
    this.#webhookService = null;
    this.#webhookRetryAbort = null;
    this.#webhookRetryQueue.length = 0;
    this.#queuedWebhookRetryIds.clear();
    abort?.abort();
    await Promise.allSettled([webhook?.stop() ?? Promise.resolve(), ...retries]);
    this.#inFlightWebhookRetryIds.clear();
  }

  async #installPaymentSchedulers(
    snapshot: PaymentRuntimeSnapshot,
    initializeOrders: boolean,
  ): Promise<void> {
    if (initializeOrders) this.#orders.initialize();
    if (!this.#started || this.#stopped || !isPaymentConfigured(snapshot)) return;
    const ledger = this.#createLedgerScheduler(snapshot);
    const reconciliation = this.#createReconciliationScheduler(snapshot.paymentRevision);
    this.#ledgerScheduler = ledger;
    this.#reconciliationScheduler = reconciliation;
    this.#ledgerRevision = snapshot.paymentRevision;
    this.#reconciliationRevision = snapshot.paymentRevision;
    try {
      ledger.start();
      void reconciliation.start().catch((error: unknown) => {
        this.#logError("reconciliation_scheduler_startup_failed", error);
      });
    } catch (error) {
      await this.#stopPaymentSchedulers().catch(() => undefined);
      throw error;
    }
  }

  async #installWebhookScheduler(snapshot: PaymentRuntimeSnapshot): Promise<void> {
    if (!this.#started || this.#stopped || (this.#sites === null && !isWebhookConfigured(snapshot))) return;
    const { scheduler: webhook, service } = this.#createWebhookScheduler(snapshot);
    this.#webhookScheduler = webhook;
    this.#webhookService = service;
    this.#webhookRetryAbort = new AbortController();
    try {
      void webhook.start().catch((error: unknown) => {
        this.#logError("webhook_scheduler_startup_failed", error);
      });
    } catch (error) {
      this.#webhookScheduler = null;
      this.#webhookService = null;
      this.#webhookRetryAbort = null;
      await webhook.stop().catch(() => undefined);
      throw error;
    }
  }

  #createLedgerScheduler(snapshot: PaymentRuntimeSnapshot): LedgerIngestScheduler {
    const providerSettings = snapshot.provider;
    const providerAccountKey = snapshot.activeProviderAccountKey;
    if (!isProductionProvider(providerSettings) || !providerAccountKey) {
      throw new Error("payment runtime was started without provider settings");
    }
    const activation = this.#accounts ? this.#ledger.providerIdentity(providerAccountKey) : this.#ledger.activeProviderIdentity();
    if (!activation || activation.providerAccountKey !== providerAccountKey) {
      throw new Error("active provider generation does not match runtime settings");
    }
    const cadence = new LedgerScanCadencePolicy({
      database: this.#database,
      providerAccountKey,
      normalIntervalMilliseconds: providerSettings.scanIntervalMilliseconds,
      activeIntervalMilliseconds: providerSettings.activeScanIntervalMilliseconds,
      safetyLagMilliseconds: providerSettings.safetyLagMilliseconds,
      clock: this.#clock,
    });
    const getIntervalMilliseconds = () => cadence.current().intervalMilliseconds;
    const provider = new SdkAlipayLedgerProvider({
      appId: providerSettings.appId,
      privateKey: providerSettings.privateKey,
      alipayPublicKey: providerSettings.publicKey,
      transport: new NodeV3Transport({ endpoint: providerSettings.endpoint }),
      timeoutMilliseconds: providerSettings.timeoutMilliseconds,
      pageSize: DEFAULT_ACCOUNT_LOG_PAGE_SIZE,
    });
    const service = new LedgerIngestService({
      provider,
      store: this.#ledger,
      providerAccountKey,
      pageSize: DEFAULT_ACCOUNT_LOG_PAGE_SIZE,
      overlapMilliseconds: normalLedgerOverlapMilliseconds(providerSettings.scanIntervalMilliseconds),
      windowMilliseconds: 24 * 60 * 60 * 1_000,
      safetyLagMilliseconds: providerSettings.safetyLagMilliseconds,
      scanIntervalMilliseconds: providerSettings.scanIntervalMilliseconds,
      getScanIntervalMilliseconds: getIntervalMilliseconds,
      maxRequestsPerRun: 32,
      initialWindowStartMilliseconds: "activatedAt" in activation ? activation.activatedAt as number : activation.boundAt,
      clock: this.#clock,
    });
    let lastScanState: LedgerSchedulerHealth["state"] | null = null;
    let lastScanMode: string | null = null;
    return new LedgerIngestScheduler({
      activity: this.#activity,
      providerAccountKey,
      service,
      minimumIntervalMilliseconds: providerSettings.minimumScanIntervalMilliseconds ?? providerSettings.activeScanIntervalMilliseconds,
      gate: ledgerScanGate(this.#database, providerAccountKey),
      intervalMilliseconds: providerSettings.scanIntervalMilliseconds,
      getIntervalMilliseconds,
      clock: this.#clock,
      onResult: (result, health) => {
        const currentCadence = cadence.current();
        const stateChanged = health.state !== lastScanState || currentCadence.mode !== lastScanMode;
        lastScanState = health.state;
        lastScanMode = currentCadence.mode;
        if (stateChanged || result.reason !== "scheduled" || result.errorCode !== null ||
            (!isUnchangedLedgerScan(result) && result.status !== "SKIPPED")) console.log(JSON.stringify({
          level: result.status === "FAILED" ? "warn" : "info",
          event: "ledger_scan_finished",
          scan_mode: currentCadence.mode,
          scan_interval_milliseconds: currentCadence.intervalMilliseconds,
          payment_revision: snapshot.paymentRevision,
          provider_account_key: providerAccountKey,
          status: result.status,
          reason: result.reason,
          ingest_run_id: result.ingestRunId,
          pages: result.pages,
          details: result.details,
          created_entries: result.createdEntries,
          isolated_details: result.isolatedDetails,
          conflicts: result.conflicts,
          error_code: result.errorCode,
          consecutive_failures: health.consecutiveFailures,
        }));
        if (this.#accounts || this.#reconciliationRevision === snapshot.paymentRevision) {
          void this.triggerReconciliation("ledger_scan").catch((error: unknown) => {
            this.#logError("reconciliation_sweep_trigger_failed", error);
          });
        }
      },
      onUnexpectedError: (error, health) => {
        lastScanState = health.state;
        this.#logError("ledger_scheduler_failed", error);
      },
    });
  }

  #createReconciliationScheduler(paymentRevision: number): ReconciliationScheduler {
    let lastState: ReconciliationSchedulerHealth["state"] | null = null;
    return new ReconciliationScheduler({
      activity: this.#activity,
      store: this.#reconciliation,
      intervalMilliseconds: 60_000,
      batchSize: 64,
      maximumEntriesPerRun: 1_024,
      clock: this.#clock,
      onResult: (result, health) => {
        const stateChanged = health.state !== lastState;
        lastState = health.state;
        const changed = result.autoSettled > 0 || result.failures > 0 || result.continuationPending ||
          result.processedOrders > 0 || (currentAuditContext()?.coreEventIds.length ?? 0) > 0 ||
          (!this.#activity && result.processedEntries > 0);
        if (stateChanged || changed || !["scheduled", "ledger_scan", "coalesced"].includes(result.reason)) console.log(JSON.stringify({
          level: result.failures === 0 ? "info" : "warn",
          event: "reconciliation_finished",
          payment_revision: paymentRevision,
          reason: result.reason,
          processed_entries: result.processedEntries,
          processed_orders: result.processedOrders,
          auto_settled: result.autoSettled,
          failures: result.failures,
          continuation_pending: result.continuationPending,
          consecutive_failures: health.consecutiveFailures,
        }));
        if (this.#accounts) for (const worker of this.#accountWorkers.values()) worker.scheduler.refreshSchedule();
        else if (this.#ledgerRevision === paymentRevision) this.#ledgerScheduler?.refreshSchedule();
      },
      onAutoSettled: () => {
        void this.triggerWebhook("auto_settlement").catch((error: unknown) => {
          this.#logError("webhook_delivery_trigger_failed", error);
        });
      },
      onEntryError: (error, ledgerEntryId) => {
        this.#logError("reconciliation_entry_failed", error, { ledger_entry_id: ledgerEntryId });
      },
      onOrderError: (error, orderId) => {
        this.#logError("reconciliation_order_failed", error, { order_id: orderId });
      },
    });
  }

  #createWebhookScheduler(snapshot: PaymentRuntimeSnapshot): {
    readonly scheduler: WebhookScheduler;
    readonly service: WebhookDeliveryService | SiteWebhookProcessor;
  } {
    let service: WebhookDeliveryService | SiteWebhookProcessor;
    if (this.#sites) {
      service = new SiteWebhookProcessor({ sites: this.#sites, webhooks: this.#webhooks, epay: this.#epay, clock: this.#clock, activity: this.#activity });
    } else {
    if (!isWebhookConfigured(snapshot)) {
      throw new Error("webhook runtime was started without complete settings");
    }
    const config = snapshot.webhook;
    const key = this.#webhooks.syncSigningKey({
      secretFingerprint: config.signingKeyFingerprint,
      now: safeNow(this.#clock()),
    });
    if (key.secretFingerprint !== config.signingKeyFingerprint) {
      throw new Error("webhook signing key synchronization failed");
    }
    service = new WebhookDeliveryService({
      activity: this.#activity,
      store: this.#webhooks,
      config: {
        secret: config.secret,
        timeoutMilliseconds: config.timeoutMilliseconds,
        maximumAttempts: config.maximumAttempts,
        retryBaseMilliseconds: config.retryBaseMilliseconds,
        retryMaximumMilliseconds: config.retryMaximumMilliseconds,
      },
      transport: new NodeWebhookTransport(config.allowedOrigin),
      clock: this.#clock,
    });
    }
    const scheduler = new WebhookScheduler({
      activity: this.#activity,
      service,
      store: this.#webhooks,
      intervalMilliseconds: 1_000,
      maximumDeliveriesPerRun: 32,
      clock: this.#clock,
      onResult: (result, health) => {
        if (result.reason === "scheduled" && result.processed === 0) return;
        console.log(JSON.stringify({
          level: health.state === "degraded" ? "warn" : "info",
          event: "webhook_delivery_finished",
          reason: result.reason,
          processed: result.processed,
          acknowledged: result.acknowledged,
          failed: result.failed,
          pending: result.pending,
          dead_letters: health.deadLetters,
        }));
      },
      onUnexpectedError: (error) => this.#logError("webhook_scheduler_failed", error),
    });
    return { scheduler, service };
  }

  #logError(event: string, error: unknown, details: Readonly<Record<string, unknown>> = {}): void {
    logRuntimeError(event, error, details);
    if (!this.#activity) return;
    runWithAuditContext(createAuditContext({ actorType: "SYSTEM", actorId: "runtime" }), () => {
      this.#activity?.record({ action: event, sourceType: "BACKGROUND", outcome: "FAILURE",
        details: { ...details, error_type: error instanceof Error ? error.name : "unknown_error" } });
    });
  }
}

function isPaymentConfigured(snapshot: PaymentRuntimeSnapshot): boolean {
  return snapshot.collection !== null && collectionCodeError(snapshot.collection.codePayload) === null &&
    isProductionProvider(snapshot.provider) &&
    snapshot.activeProviderAccountKey !== null;
}

function isWebhookConfigured(snapshot: PaymentRuntimeSnapshot): snapshot is RuntimeSettingsSnapshot & {
  readonly webhook: RuntimeSettingsSnapshot["webhook"] & {
    readonly enabled: true;
    readonly allowedOrigin: string;
    readonly secret: string;
    readonly signingKeyFingerprint: string;
  };
} {
  return "webhook" in snapshot && snapshot.webhook.enabled &&
    snapshot.webhook.allowedOrigin !== null &&
    snapshot.webhook.secret !== null &&
    snapshot.webhook.signingKeyFingerprint !== null;
}

function sameWebhookConfiguration(
  left: PaymentRuntimeSnapshot,
  right: PaymentRuntimeSnapshot,
): boolean {
  if (!("webhook" in left) || !("webhook" in right)) return !("webhook" in left) && !("webhook" in right);
  return left.webhook.enabled === right.webhook.enabled &&
    left.webhook.allowedOrigin === right.webhook.allowedOrigin &&
    left.webhook.signingKeyFingerprint === right.webhook.signingKeyFingerprint &&
    left.webhook.timeoutMilliseconds === right.webhook.timeoutMilliseconds &&
    left.webhook.maximumAttempts === right.webhook.maximumAttempts &&
    left.webhook.retryBaseMilliseconds === right.webhook.retryBaseMilliseconds &&
    left.webhook.retryMaximumMilliseconds === right.webhook.retryMaximumMilliseconds;
}

function providerSwitchBlocked(message: string): SettingsError {
  return new SettingsError("provider_switch_blocked", message);
}

function isFresh(lastSuccessAt: number | null, now: number, maximumAge: number): boolean {
  if (lastSuccessAt === null) return false;
  const age = now - lastSuccessAt;
  return Number.isSafeInteger(age) && age >= 0 && age <= maximumAge;
}

function maximumTimestamp(values: readonly (number | null)[]): number | null {
  const timestamps = values.filter((value): value is number => value !== null);
  return timestamps.length ? Math.max(...timestamps) : null;
}

function safeNow(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError("runtime controller clock is invalid");
  }
  return value;
}

function logRuntimeError(
  event: string,
  error: unknown,
  details: Readonly<Record<string, unknown>> = {},
): void {
  console.error(JSON.stringify({
    level: "error",
    event,
    ...details,
    error_type: error instanceof Error ? error.name : "unknown_error",
  }));
}
