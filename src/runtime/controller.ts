import type { EpayStore } from "../epay/store.ts";
import { SiteWebhookProcessor, type SiteRetryWebhookInput, type WebhookDiagnosticInput } from "../notifications/site-processor.ts";
import type { AlipayAccountSnapshot } from "../alipay-accounts/model.ts";
import type { SiteStore } from "../sites/store.ts";
import { CheckoutVerifier } from "./checkout-verification.ts";
import {
  LedgerManualScanner,
  type LedgerManualScanRequest,
  type LedgerManualScanStatus,
  type LedgerManualScanUnavailableReason,
} from "./ledger-manual-scan.ts";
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
import { isProductionProvider, type InstanceRuntimeSettingsSnapshot } from "../settings/model.ts";
import { SettingsError } from "../settings/store.ts";
import type { ActivityRecorder } from "../audit/activity.ts";
import { createAuditContext, currentAuditContext, runWithAuditContext } from "../audit/context.ts";
import {
  disabledLedgerHealth, disabledReconciliationHealth, disabledWebhookHealth, paymentRuntimeStatus,
  type AccountRuntimeHealth, type PaymentRuntimeStatus, type RevisionedLedgerHealth, type RevisionedReconciliationHealth,
} from "./health.ts";

export type {
  AccountRuntimeHealth, PaymentRuntimeStatus, RevisionedLedgerHealth, RevisionedReconciliationHealth,
} from "./health.ts";

interface RuntimeControllerOptions {
  readonly epay?: EpayStore;
  readonly activity?: ActivityRecorder | undefined;
  readonly database: AppDatabase;
  readonly orders: OrderService;
  readonly ledger: LedgerStore;
  readonly reconciliation: ReconciliationStore;
  readonly webhooks: WebhookStore;
  readonly sites: SiteStore;
  readonly clock?: (() => number) | undefined;
  readonly accounts: () => readonly AlipayAccountSnapshot[];
  readonly accountById?: ((accountId: string) => AlipayAccountSnapshot | null) | undefined;
}

interface AccountWorker {
  readonly account: AlipayAccountSnapshot;
  readonly scheduler: LedgerIngestScheduler;
  readonly manualScanner: LedgerManualScanner;
}

interface ReconciliationWorker {
  readonly scheduler: ReconciliationScheduler;
  readonly paymentRevision: number;
}

function workerHealth(worker: ReconciliationWorker | null): RevisionedReconciliationHealth {
  return worker
    ? Object.freeze({ enabled: true, paymentRevision: worker.paymentRevision, ...worker.scheduler.health() })
    : disabledReconciliationHealth;
}

const MAX_QUEUED_MANUAL_WEBHOOK_RETRIES = 200;

interface PreparedManualWebhookRetry {
  readonly delivery: WebhookDelivery;
  readonly siteId: string;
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
  readonly #services: RuntimeControllerOptions;
  readonly #clock: () => number;
  readonly #checkoutVerifier: CheckoutVerifier;
  #ledgerManualScanner: LedgerManualScanner;
  readonly #accountWorkers = new Map<string, AccountWorker>();
  readonly #accountTransitions = new Set<string>();
  readonly #pausedAccountHealth = new Map<string, RevisionedLedgerHealth>();
  #reconciliationWorker: ReconciliationWorker | null = null;
  #webhookScheduler: WebhookScheduler | null = null;
  #webhookService: SiteWebhookProcessor | null = null;
  #webhookRetryAbort: AbortController | null = null;
  readonly #webhookRetries = new Set<Promise<unknown>>();
  readonly #webhookTests = new Set<Promise<unknown>>();
  readonly #inFlightWebhookRetryIds = new Set<string>();
  readonly #queuedWebhookRetryIds = new Set<string>();
  readonly #webhookRetryQueue: Array<SiteRetryWebhookInput & { siteId: string }> = [];
  #snapshot: InstanceRuntimeSettingsSnapshot | null = null;
  #pausedReconciliationHealth: RevisionedReconciliationHealth | null = null;
  #started = false;
  #stopped = false;
  #transitioning = false;
  #mutation: Promise<void> = Promise.resolve();

  constructor(options: RuntimeControllerOptions) {
    this.#services = { ...options };
    this.#clock = options.clock ?? (() => Date.now());
    this.#checkoutVerifier = new CheckoutVerifier(this.#clock);
    this.#ledgerManualScanner = new LedgerManualScanner(this.#clock);
  }

  start(snapshot: InstanceRuntimeSettingsSnapshot): Promise<void> {
    if (this.#started) return Promise.reject(new Error("runtime controller is already started"));
    if (this.#stopped) return Promise.reject(new Error("runtime controller is stopped"));
    this.#started = true;
    return this.apply(snapshot);
  }

  #enqueue(change: () => Promise<void>): Promise<void> {
    this.#mutation = this.#mutation.catch(() => undefined).then(change);
    return this.#mutation;
  }

  apply(snapshot: InstanceRuntimeSettingsSnapshot): Promise<void> {
    if (this.#stopped) return Promise.reject(new Error("runtime controller is stopped"));
    return this.#enqueue(() => this.#applyMultiAccountSnapshot(snapshot));
  }

  beginPaymentTransition(): Promise<void> {
    if (this.#stopped) return Promise.reject(new Error("runtime controller is stopped"));
    this.#transitioning = true;
    this.#invalidateScans();
    return this.#enqueue(() => this.#pause());
  }

  beginAccountTransition(accountId: string): Promise<void> {
    this.#accountTransitions.add(accountId);
    return this.#enqueue(() => this.#pauseAccount(accountId));
  }

  async #pauseAccount(id: string): Promise<void> {
    const worker = this.#accountWorkers.get(id);
    if (!worker) return;
    worker.manualScanner.invalidate();
    await worker.scheduler.stop();
    this.#pausedAccountHealth.set(id, { enabled: true, paymentRevision: worker.account.revision, ...worker.scheduler.health() });
    this.#accountWorkers.delete(id);
  }

  applyAccounts(accountId: string): Promise<void> {
    return this.#enqueue(async () => {
      this.#accountTransitions.delete(accountId);
      this.#pausedAccountHealth.delete(accountId);
      if (!this.#snapshot || this.#transitioning || this.#stopped) return;
      await this.#applyMultiAccountSnapshot(this.#snapshot, true);
    });
  }

  accountHealth(accountId: string): AccountRuntimeHealth {
    const account = this.#services.accountById
      ? (this.#services.accountById(accountId) ?? undefined)
      : this.#services.accounts().find(item => item.id === accountId);
    return this.#accountHealthFromSnapshot(accountId, account);
  }

  accountHealthForSnapshot(account: AlipayAccountSnapshot): AccountRuntimeHealth {
    return this.#accountHealthFromSnapshot(account.id, account);
  }

  accountHealthMap(): ReadonlyMap<string, AccountRuntimeHealth> {
    const result = new Map<string, AccountRuntimeHealth>();
    for (const account of this.#services.accounts()) {
      result.set(account.id, this.#accountHealthFromSnapshot(account.id, account));
    }
    return result;
  }

  #accountHealthFromSnapshot(accountId: string, account: AlipayAccountSnapshot | undefined): AccountRuntimeHealth {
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

  #invalidateScans(): void {
    for (const worker of this.#accountWorkers.values()) worker.manualScanner.invalidate();
    const single = this.#accountWorker();
    if (single) this.#ledgerManualScanner = single.manualScanner;
    else this.#ledgerManualScanner.invalidate();
  }

  async stop(): Promise<void> {
    if (this.#stopped) {
      await this.#mutation.catch(() => undefined);
      return;
    }
    this.#stopped = true;
    this.#invalidateScans();
    await this.#mutation.catch(() => undefined);
    await this.#stopSchedulers();
  }

  status(): PaymentRuntimeStatus {
    const revision = this.#snapshot?.paymentRevision ?? 0;
    return paymentRuntimeStatus(this.#services.accounts(), revision, this.#transitioning);
  }

  ledgerHealth(): RevisionedLedgerHealth {
    if (!this.#accountWorkers.size) return disabledLedgerHealth;
    let degraded = false, inFlight = false, healthy = false;
    let lastAttemptAt: number | null = null;
    let lastSuccessAt: number | null = null;
    let lastErrorCode: string | null = null;
    let consecutiveFailures = 0;
    for (const { scheduler } of this.#accountWorkers.values()) {
      const health = scheduler.health();
      degraded ||= health.state === "degraded";
      inFlight ||= health.inFlight;
      healthy ||= health.state === "healthy";
      if (health.lastAttemptAt !== null) lastAttemptAt = Math.max(lastAttemptAt ?? 0, health.lastAttemptAt);
      if (health.lastSuccessAt !== null) lastSuccessAt = Math.max(lastSuccessAt ?? 0, health.lastSuccessAt);
      if ((!lastErrorCode || lastErrorCode === "compensation_continuation") && health.lastErrorCode) {
        lastErrorCode = health.lastErrorCode;
      }
      consecutiveFailures = Math.max(consecutiveFailures, health.consecutiveFailures);
    }
    return {
      enabled: true,
      paymentRevision: this.#snapshot?.paymentRevision ?? 0,
      state: degraded ? "degraded" : inFlight ? "running" : healthy ? "healthy" : "idle",
      inFlight, lastAttemptAt, lastSuccessAt, lastErrorCode, consecutiveFailures,
    };
  }

  ledgerNextRunAt(): number | null {
    let earliest: number | null = null;
    for (const { scheduler } of this.#accountWorkers.values()) {
      const next = scheduler.nextScanAt();
      if (next !== null && (earliest === null || next < earliest)) earliest = next;
    }
    return earliest;
  }

  ledgerManualScan(accountId?: string): LedgerManualScanStatus {
    const worker = this.#accountWorker(accountId);
    const health = worker?.scheduler.health();
    let reason: LedgerManualScanUnavailableReason | null = null;
    if (this.#stopped || !this.#started) reason = "stopped";
    else if (this.#transitioning) reason = "transitioning";
    else if (!health || !this.#snapshot) reason = "not_configured";
    else if (health.state === "stopped") reason = "stopped";
    else if (health.lastErrorCode === "scan_schedule_unavailable") reason = "storage_unavailable";
    return { available: reason === null, unavailable_reason: reason, request: (worker?.manualScanner ?? this.#ledgerManualScanner).get() };
  }

  requestLedgerScan(accountId?: string): LedgerManualScanRequest {
    const worker = this.#accountWorker(accountId);
    if (!worker || !this.ledgerManualScan(accountId).available) throw new Error("ledger scan unavailable");
    return worker.manualScanner.request(worker.scheduler,
      () => !this.#stopped && !this.#transitioning && this.#accountWorkers.get(worker.account.id) === worker);
  }

  #accountWorker(accountId?: string): AccountWorker | null {
    if (accountId) return this.#accountWorkers.get(accountId) ?? null;
    return this.#accountWorkers.size === 1 ? this.#accountWorkers.values().next().value! : null;
  }

  reconciliationHealth(): RevisionedReconciliationHealth {
    return workerHealth(this.#reconciliationWorker);
  }

  webhookHealth(): WebhookSchedulerHealth {
    if (this.#webhookScheduler) return this.#webhookScheduler.health();
    const counts = this.#services.webhooks.counts();
    return Object.freeze({
      ...disabledWebhookHealth,
      pendingDeliveries: counts.pending,
      deadLetters: counts.dead,
    });
  }

  checkoutVerification(orderId: string) { return this.#checkoutVerifier.get(orderId); }

  requestCheckoutVerification(orderId: string) {
    const order = this.#services.orders.adminGet(orderId);
    const worker = this.#accountWorkers.get(order.alipayAccountId) ?? null;
    const scheduler = worker?.scheduler, reconciliation = this.#reconciliationWorker?.scheduler;
    if (!worker || !scheduler || !reconciliation || this.#stopped || this.#transitioning) throw new Error("payment runtime unavailable");
    if (order.checkout.status !== "OPEN" || order.payment.status !== "UNPAID") return this.#checkoutVerifier.get(orderId);
    return this.#checkoutVerifier.request(orderId, scheduler, async () => { await reconciliation.verifyOrder(orderId); this.#services.orders.adminGet(orderId); },
      () => !this.#stopped && !this.#transitioning && this.#accountWorkers.get(order.alipayAccountId) === worker && this.#reconciliationWorker?.scheduler === reconciliation);
  }

  async triggerOrder(orderId: string): Promise<void> {
    this.#accountWorkers.get(this.#services.orders.adminGet(orderId).alipayAccountId)?.scheduler.refreshSchedule();
    await this.#reconciliationWorker?.scheduler.triggerOrder(orderId);
  }

  async triggerReconciliation(reason: string): Promise<void> {
    await this.#reconciliationWorker?.scheduler.triggerSweep(reason);
  }

  async triggerWebhook(reason: string): Promise<void> {
    await this.#webhookScheduler?.trigger(reason);
  }

  async testSiteWebhook(input: WebhookDiagnosticInput) {
    if (this.#stopped || this.#transitioning || !this.#webhookService || !this.#webhookRetryAbort) {
      throw new WebhookStoreError("webhook_unavailable", "通知投递服务未运行");
    }
    const test = this.#webhookService.testWebhook({
      ...input, signal: AbortSignal.any([input.signal, this.#webhookRetryAbort.signal]),
    });
    this.#webhookTests.add(test);
    try {
      return await test;
    } finally {
      this.#webhookTests.delete(test);
    }
  }

  retryWebhookDelivery(input: SiteRetryWebhookInput): WebhookDelivery {
    if (this.#stopped || this.#transitioning || !this.#webhookService || !this.#webhookRetryAbort) {
      throw new WebhookStoreError("webhook_unavailable", "通知投递服务未运行");
    }
    if (this.#inFlightWebhookRetryIds.has(input.deliveryId) || this.#queuedWebhookRetryIds.has(input.deliveryId)) {
      throw new WebhookStoreError("webhook_delivery_state_conflict", "该通知已在重试队列中");
    }
    return this.#startManualWebhookRetry(input);
  }

  retryWebhookDeliveriesBatch(input: SiteBatchRetryWebhookInput): WebhookBatchRetryResult {
    if (this.#stopped || this.#transitioning || !this.#webhookService || !this.#webhookRetryAbort) {
      throw new WebhookStoreError("webhook_unavailable", "通知投递服务未运行");
    }
    const { deliveryIds, ...context } = input;
    const preparedRetries: PreparedManualWebhookRetry[] = [];
    const queuedRetries: Array<SiteRetryWebhookInput & { siteId: string }> = [];
    const reserved = new Set<string>();
    const service = this.#webhookService;

    const result = this.#services.webhooks.acceptBatchRetry({ ...context, now: safeNow(this.#clock()) }, claim => {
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

        const itemInput: SiteRetryWebhookInput = { ...context, deliveryId, recordAudit: false };
        try {
          const inspected = service.inspectRetryEligibility(itemInput);
          const siteId = inspected.siteId;
          const startImmediately = service.canDispatch(siteId, reserved);
          if (!startImmediately && this.#webhookRetryQueue.length + queuedRetries.length >= MAX_QUEUED_MANUAL_WEBHOOK_RETRIES) {
            throw new WebhookStoreError("webhook_unavailable", "批量重试队列已满，请稍后再试");
          }
          const prepared = startImmediately ? this.#prepareManualWebhookRetry(itemInput, claim) : null;
          if (prepared) {
            reserved.add(siteId);
            preparedRetries.push(prepared);
          } else {
            queuedRetries.push({ ...itemInput, siteId });
          }
          siteIds.add(siteId);
          const delivery = prepared?.delivery ?? inspected.delivery;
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
    claim: WebhookStore["claimDeliveryForRetry"] = candidate => this.#services.webhooks.claimDeliveryForRetry(candidate),
  ): PreparedManualWebhookRetry {
    if (this.#stopped || this.#transitioning || !this.#webhookService || !this.#webhookRetryAbort) {
      throw new WebhookStoreError("webhook_unavailable", "通知投递服务未运行");
    }
    const signal = this.#webhookRetryAbort.signal;
    const { delivery, siteId, execute } = this.#webhookService.retryDelivery(input, claim);
    return { delivery, siteId, execute: () => execute(signal) };
  }

  #launchManualWebhookRetry(retry: PreparedManualWebhookRetry): void {
    const deliveryId = retry.delivery.deliveryId;
    this.#inFlightWebhookRetryIds.add(deliveryId);
    const task = retry.execute()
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


  #drainManualWebhookRetryQueue(): void {
    while (
      !this.#stopped &&
      !this.#transitioning &&
      this.#webhookService !== null &&
      this.#webhookRetryAbort !== null &&
      this.#webhookRetryQueue.length > 0
    ) {
      const service = this.#webhookService;
      const index = this.#webhookRetryQueue.findIndex(item => service.canDispatch(item.siteId));
      if (index < 0) break;
      const [next] = this.#webhookRetryQueue.splice(index, 1);
      if (!next) break;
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
    current: InstanceRuntimeSettingsSnapshot,
    accountKey = current.activeProviderAccountKey,
    alipayAccountId?: string,
  ): void {
    if (!accountKey) return;
    const now = safeNow(this.#clock());
    const counts = this.#services.database.read((connection) => {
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
      : disabledLedgerHealth) : this.ledgerHealth();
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
      const cursor = this.#services.ledger.getCursor(accountKey, "NORMAL");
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

  async #applyMultiAccountSnapshot(snapshot: InstanceRuntimeSettingsSnapshot, forceInitializeOrders = false): Promise<void> {
    const previous = this.#snapshot;
    const paymentChanged = previous?.paymentRevision !== snapshot.paymentRevision;
    const workersToStop = new Map(this.#accountWorkers);
    const accountsToStart: AlipayAccountSnapshot[] = [];
    const canStart = (id: string) => !this.#accountTransitions.has(id) && !this.#stopped;
    for (const account of this.#services.accounts()) {
      // Paused accounts still scan for payments on orders issued before the pause.
      if (account.environment !== "PRODUCTION" || !isProductionProvider(account.provider) || !account.providerAccountKey) continue;
      if (!paymentChanged && workersToStop.get(account.id)?.account.revision === account.revision) {
        workersToStop.delete(account.id);
      } else if (canStart(account.id)) accountsToStart.push(account);
    }
    if (paymentChanged || workersToStop.size || accountsToStart.length) this.#transitioning = true;
    try {
      if (paymentChanged || forceInitializeOrders) this.#services.orders.initialize();
      for (const [id, worker] of workersToStop) {
        worker.manualScanner.invalidate();
        await worker.scheduler.stop();
        this.#accountWorkers.delete(id);
      }
      if (!this.#reconciliationWorker && this.#started && !this.#stopped) {
        const scheduler = this.#createReconciliationScheduler(snapshot.paymentRevision);
        this.#reconciliationWorker = { scheduler, paymentRevision: snapshot.paymentRevision };
        void scheduler.start().catch(error => this.#logError("reconciliation_scheduler_startup_failed", error));
      }
      this.#snapshot = snapshot;
      for (const account of accountsToStart) {
        // Another change may have been requested while a previous worker was stopping.
        if (!canStart(account.id) || this.#accountWorkers.has(account.id)) continue;
        const scheduler = this.#createLedgerScheduler(account);
        this.#accountWorkers.set(account.id, { account, scheduler, manualScanner: new LedgerManualScanner(this.#clock) });
        scheduler.start();
      }
      if (!previous) await this.#stopWebhookScheduler();
      if (!this.#webhookScheduler) await this.#installWebhookScheduler();
      // Paused snapshots belong to the stopped workers; resumed guards must read
      // the new workers' actual scan and reconciliation progress.
      this.#pausedReconciliationHealth = null;
      for (const id of this.#pausedAccountHealth.keys()) {
        if (this.#accountWorkers.has(id)) this.#pausedAccountHealth.delete(id);
      }
      this.#transitioning = false;
      this.#drainManualWebhookRetryQueue();
    } catch (error) {
      this.#transitioning = true;
      for (const worker of workersToStop.values()) {
        try { await worker.scheduler.stop(); } catch { /* retry once on rollback */ }
      }
      if (workersToStop.size > 0) {
        throw new Error(`runtime replacement failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
      throw error;
    }
  }

  async #pause(): Promise<void> {
    const worker = this.#reconciliationWorker;
    try {
      await this.#stopPaymentSchedulers();
      this.#pausedReconciliationHealth = workerHealth(worker);
    } catch (error) {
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
    const failures: unknown[] = [];
    for (const id of this.#accountWorkers.keys()) {
      try { await this.#pauseAccount(id); }
      catch (error) { failures.push(error); }
    }
    this.#ledgerManualScanner.invalidate();
    const reconciliation = this.#reconciliationWorker;
    this.#reconciliationWorker = null;
    try {
      await reconciliation?.scheduler.stop();
    } catch (error) {
      this.#reconciliationWorker = reconciliation;
      failures.push(error);
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, "payment schedulers could not be stopped");
  }

  async #stopWebhookScheduler(): Promise<void> {
    const webhook = this.#webhookScheduler;
    const abort = this.#webhookRetryAbort;
    const retries = [...this.#webhookRetries, ...this.#webhookTests];
    this.#webhookScheduler = null;
    this.#webhookService = null;
    this.#webhookRetryAbort = null;
    this.#webhookRetryQueue.length = 0;
    this.#queuedWebhookRetryIds.clear();
    abort?.abort();
    await Promise.allSettled([webhook?.stop() ?? Promise.resolve(), ...retries]);
    this.#inFlightWebhookRetryIds.clear();
  }

  async #installWebhookScheduler(): Promise<void> {
    if (!this.#started || this.#stopped) return;
    const { scheduler: webhook, service } = this.#createWebhookScheduler();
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

  #createLedgerScheduler(account: AlipayAccountSnapshot): LedgerIngestScheduler {
    const { provider: providerSettings, providerAccountKey } = account;
    if (!isProductionProvider(providerSettings) || !providerAccountKey) {
      throw new Error("payment runtime was started without provider settings");
    }
    const activation = this.#services.ledger.providerIdentity(providerAccountKey);
    if (!activation || activation.providerAccountKey !== providerAccountKey) {
      throw new Error("active provider generation does not match runtime settings");
    }
    const cadence = new LedgerScanCadencePolicy({
      database: this.#services.database,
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
      store: this.#services.ledger,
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
      activity: this.#services.activity,
      providerAccountKey,
      service,
      minimumIntervalMilliseconds: providerSettings.minimumScanIntervalMilliseconds ?? providerSettings.activeScanIntervalMilliseconds,
      gate: ledgerScanGate(this.#services.database, providerAccountKey),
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
          payment_revision: account.revision,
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
        void this.triggerReconciliation("ledger_scan").catch((error: unknown) => {
          this.#logError("reconciliation_sweep_trigger_failed", error);
        });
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
      activity: this.#services.activity,
      store: this.#services.reconciliation,
      intervalMilliseconds: 60_000,
      batchSize: 64,
      maximumEntriesPerRun: 1_024,
      clock: this.#clock,
      onResult: (result, health) => {
        const stateChanged = health.state !== lastState;
        lastState = health.state;
        const changed = result.autoSettled > 0 || result.failures > 0 || result.continuationPending ||
          result.processedOrders > 0 || (currentAuditContext()?.coreEventIds.length ?? 0) > 0 ||
          (!this.#services.activity && result.processedEntries > 0);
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
        for (const worker of this.#accountWorkers.values()) worker.scheduler.refreshSchedule();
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

  #createWebhookScheduler(): {
    readonly scheduler: WebhookScheduler;
    readonly service: SiteWebhookProcessor;
  } {
    const service = new SiteWebhookProcessor({
      onAvailable: () => this.#drainManualWebhookRetryQueue(),
      sites: this.#services.sites,
      webhooks: this.#services.webhooks,
      epay: this.#services.epay,
      clock: this.#clock,
      activity: this.#services.activity,
    });
    const scheduler = new WebhookScheduler({
      activity: this.#services.activity,
      service,
      store: this.#services.webhooks,
      intervalMilliseconds: 1_000,
      maximumDeliveriesPerRun: 32,
      clock: this.#clock,
      onResult: (result, health) => {
        if (result.reason === "scheduled" && result.processed === 0) return;
        console.log(JSON.stringify({
          level: result.failed > 0 || health.state === "degraded" ? "warn" : "info",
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
    if (!this.#services.activity) return;
    runWithAuditContext(createAuditContext({ actorType: "SYSTEM", actorId: "runtime" }), () => {
      this.#services.activity?.record({ action: event, sourceType: "BACKGROUND", outcome: "FAILURE",
        details: { ...details, error_type: error instanceof Error ? error.name : "unknown_error" } });
    });
  }
}

function providerSwitchBlocked(message: string): SettingsError {
  return new SettingsError("provider_switch_blocked", message);
}

function isFresh(lastSuccessAt: number | null, now: number, maximumAge: number): boolean {
  if (lastSuccessAt === null) return false;
  const age = now - lastSuccessAt;
  return Number.isSafeInteger(age) && age >= 0 && age <= maximumAge;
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
