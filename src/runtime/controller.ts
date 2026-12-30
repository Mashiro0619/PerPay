import type { EpayStore } from "../epay/store.ts";
import {
  SiteWebhookProcessor, type PreparedWebhookRetry, type SiteRetryWebhookInput, type WebhookDiagnosticInput,
} from "../notifications/site-processor.ts";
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
import { CHECKOUT_DEADLINE_SQL } from "../database/order-clock.ts";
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
import { SettingsError } from "../settings/validation.ts";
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

type QueuedRetry = SiteRetryWebhookInput & { siteId: string };

interface WebhookWorker {
  readonly scheduler: WebhookScheduler;
  readonly service: SiteWebhookProcessor;
  readonly abort: AbortController;
  readonly tasks: Set<Promise<unknown>>;
  readonly inFlight: Set<string>;
  readonly queue: Map<string, QueuedRetry>;
}

function assertNotRetrying(worker: WebhookWorker, deliveryId: string) {
  if (worker.inFlight.has(deliveryId) || worker.queue.has(deliveryId)) {
    throw new WebhookStoreError("webhook_delivery_state_conflict", "该通知已在重试队列中");
  }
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
  #webhook: WebhookWorker | null = null;
  #snapshot: InstanceRuntimeSettingsSnapshot | null = null;
  #pausedReconciliationHealth: RevisionedReconciliationHealth | null = null;
  #started = false;
  #shutdown: Promise<void> | null = null;
  #transitioning = false;
  #pauseVersion = 0;
  #mutation: Promise<void> = Promise.resolve();

  constructor(options: RuntimeControllerOptions) {
    this.#services = { ...options };
    this.#clock = options.clock ?? (() => Date.now());
    this.#checkoutVerifier = new CheckoutVerifier(this.#clock);
    this.#ledgerManualScanner = new LedgerManualScanner(this.#clock);
  }

  start(snapshot: InstanceRuntimeSettingsSnapshot): Promise<void> {
    if (this.#started) return Promise.reject(new Error("runtime controller is already started"));
    if (this.#shutdown) return Promise.reject(new Error("runtime controller is stopped"));
    this.#started = true;
    return this.apply(snapshot);
  }

  #enqueue(change: () => Promise<void>): Promise<void> {
    this.#mutation = this.#mutation.catch(() => undefined).then(change);
    return this.#mutation;
  }

  apply(snapshot: InstanceRuntimeSettingsSnapshot): Promise<void> {
    if (this.#shutdown) return Promise.reject(new Error("runtime controller is stopped"));
    const pauseVersion = this.#pauseVersion;
    return this.#enqueue(() => this.#applySnapshot(snapshot, pauseVersion));
  }

  beginPaymentTransition(): Promise<void> {
    if (this.#shutdown) return Promise.reject(new Error("runtime controller is stopped"));
    this.#pauseVersion++;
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
      if (!this.#snapshot || this.#transitioning || this.#shutdown) return;
      await this.#applySnapshot(this.#snapshot, this.#pauseVersion, true);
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

  accountHealthMap(accounts = this.#services.accounts()): ReadonlyMap<string, AccountRuntimeHealth> {
    const result = new Map<string, AccountRuntimeHealth>();
    for (const account of accounts) {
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
    const changing = this.#accountTransitions.has(accountId);
    const ready = Boolean(account?.enabled && account.configured && health &&
      !changing && !this.#transitioning && !this.#shutdown && health.state !== "stopped" &&
      // Compensation progress preserves the last completed normal coverage.
      // The scheduler retains normal catch-up and actual errors separately.
      (health.lastErrorCode === null || health.lastErrorCode === "compensation_continuation") &&
      isFresh(lastSuccessAt, this.#clock(), account.provider!.maximumSuccessAgeMilliseconds));
    return { state: changing ? "transitioning" : health?.state ?? "unconfigured",
      lastSuccessAt, lastErrorCode: health?.lastErrorCode ?? null, collectionReady: ready };
  }

  #invalidateScans(failures?: unknown[]): void {
    function invalidate(scanner: LedgerManualScanner) {
      try { scanner.invalidate(); }
      catch (error) {
        if (!failures) throw error;
        failures.push(error);
      }
    }
    for (const worker of this.#accountWorkers.values()) invalidate(worker.manualScanner);
    const single = this.#accountWorker();
    if (single) this.#ledgerManualScanner = single.manualScanner;
    else invalidate(this.#ledgerManualScanner);
  }

  stop(): Promise<void> {
    if (this.#shutdown) return this.#shutdown;
    const failures: unknown[] = [];
    this.#shutdown = this.#enqueue(async () => {
      const results = await Promise.allSettled([this.#stopPaymentSchedulers(), this.#stopWebhookScheduler()]);
      for (const result of results) {
        if (result.status === "rejected") failures.push(result.reason);
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, "runtime workers could not be stopped");
    });
    this.#invalidateScans(failures);
    return this.#shutdown;
  }

  status(includeAccounts = false): PaymentRuntimeStatus {
    const revision = this.#snapshot?.paymentRevision ?? 0;
    const accounts = this.#services.accounts();
    const status = paymentRuntimeStatus(accounts, revision, this.#transitioning);
    if (!includeAccounts) return status;
    return Object.freeze({ ...status, accountHealthById: this.accountHealthMap(accounts) });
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
    if (this.#shutdown || !this.#started) reason = "stopped";
    else if (this.#transitioning || (worker && this.#accountTransitions.has(worker.account.id))) reason = "transitioning";
    else if (!health || !this.#snapshot) reason = "not_configured";
    else if (health.state === "stopped") reason = "stopped";
    else if (health.lastErrorCode === "scan_schedule_unavailable") reason = "storage_unavailable";
    return { available: reason === null, unavailable_reason: reason, request: (worker?.manualScanner ?? this.#ledgerManualScanner).get() };
  }

  requestLedgerScan(accountId?: string): LedgerManualScanRequest {
    const worker = this.#accountWorker(accountId);
    if (!worker || !this.ledgerManualScan(accountId).available) throw new Error("ledger scan unavailable");
    return worker.manualScanner.request(worker.scheduler, () => this.#isCurrentWorker(worker));
  }

  #isCurrentWorker(worker: AccountWorker) {
    const id = worker.account.id;
    return !this.#shutdown && !this.#transitioning && !this.#accountTransitions.has(id) &&
      this.#accountWorkers.get(id) === worker;
  }

  #accountWorker(accountId?: string): AccountWorker | null {
    if (accountId) return this.#accountWorkers.get(accountId) ?? null;
    return this.#accountWorkers.size === 1 ? this.#accountWorkers.values().next().value! : null;
  }

  reconciliationHealth(): RevisionedReconciliationHealth {
    return workerHealth(this.#reconciliationWorker);
  }

  webhookHealth(): WebhookSchedulerHealth {
    if (this.#webhook) return this.#webhook.scheduler.health();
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
    const worker = this.#accountWorkers.get(order.alipayAccountId);
    const reconciliation = this.#reconciliationWorker?.scheduler;
    if (!worker || !reconciliation || !this.#isCurrentWorker(worker)) throw new Error("payment runtime unavailable");
    if (order.checkout.status !== "OPEN" || order.payment.status !== "UNPAID") return this.#checkoutVerifier.get(orderId);
    return this.#checkoutVerifier.request(orderId, worker.scheduler, async () => {
      await reconciliation.verifyOrder(orderId);
      this.#services.orders.adminGet(orderId);
    }, () => this.#isCurrentWorker(worker) && this.#reconciliationWorker?.scheduler === reconciliation);
  }

  async triggerOrder(orderId: string): Promise<void> {
    this.#accountWorkers.get(this.#services.orders.adminGet(orderId).alipayAccountId)?.scheduler.refreshSchedule();
    await this.#reconciliationWorker?.scheduler.triggerOrder(orderId);
  }

  async triggerReconciliation(reason: string): Promise<void> {
    await this.#reconciliationWorker?.scheduler.triggerSweep(reason);
  }

  async triggerWebhook(reason: string): Promise<void> {
    await this.#webhook?.scheduler.trigger(reason);
  }

  #activeWebhook(): WebhookWorker {
    if (this.#shutdown || this.#transitioning || !this.#webhook) {
      throw new WebhookStoreError("webhook_unavailable", "通知投递服务未运行");
    }
    return this.#webhook;
  }

  async testSiteWebhook(input: WebhookDiagnosticInput) {
    const { service, abort, tasks } = this.#activeWebhook();
    const test = service.testWebhook({ ...input, signal: AbortSignal.any([input.signal, abort.signal]) });
    tasks.add(test);
    try { return await test; }
    finally { tasks.delete(test); }
  }

  retryWebhookDelivery(input: SiteRetryWebhookInput): WebhookDelivery {
    const worker = this.#activeWebhook();
    assertNotRetrying(worker, input.deliveryId);
    const retry = worker.service.retryDelivery(input);
    this.#launchManualWebhookRetry(worker, retry);
    return retry.delivery;
  }

  retryWebhookDeliveriesBatch(input: SiteBatchRetryWebhookInput): WebhookBatchRetryResult {
    const worker = this.#activeWebhook();
    const { deliveryIds, ...context } = input;
    const prepared: PreparedWebhookRetry[] = [];
    const queued: QueuedRetry[] = [];
    const reserved = new Set<string>();

    const result = this.#services.webhooks.acceptBatchRetry({ ...context, now: safeNow(this.#clock()) }, claim => {
      const items: WebhookBatchRetryItemResult[] = [];
      const siteIds = new Set<string>();
      for (const deliveryId of new Set(deliveryIds)) {
        try {
          assertNotRetrying(worker, deliveryId);
          const request = { ...context, deliveryId, recordAudit: false };
          const retry = worker.service.retryDelivery(request, claim, reserved);
          if (retry.execute) {
            reserved.add(retry.siteId);
            prepared.push(retry);
          } else {
            if (worker.queue.size + queued.length >= MAX_QUEUED_MANUAL_WEBHOOK_RETRIES) {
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
    for (const request of queued) worker.queue.set(request.deliveryId, request);
    for (const retry of prepared) this.#launchManualWebhookRetry(worker, retry);
    this.#drainManualWebhookRetryQueue();
    return result;
  }

  #launchManualWebhookRetry(worker: WebhookWorker, retry: PreparedWebhookRetry): void {
    const { deliveryId } = retry.delivery;
    worker.inFlight.add(deliveryId);
    const task = retry.execute(worker.abort.signal)
      .catch((error: unknown) => {
        this.#logError("webhook_manual_retry_failed", error, { delivery_id: deliveryId });
      })
      .finally(() => {
        worker.tasks.delete(task);
        worker.inFlight.delete(deliveryId);
        this.#drainManualWebhookRetryQueue();
      });
    worker.tasks.add(task);
  }

  #drainManualWebhookRetryQueue(): void {
    const worker = this.#webhook;
    if (!worker) return;
    for (const [deliveryId, request] of worker.queue) {
      if (this.#shutdown || this.#transitioning) return;
      if (!worker.service.canDispatch(request.siteId)) continue;
      worker.queue.delete(deliveryId);
      try {
        this.retryWebhookDelivery(request);
      } catch (error) {
        if (error instanceof WebhookStoreError || error instanceof AdminOperationError) continue;
        this.#logError("webhook_manual_retry_failed", error, { delivery_id: deliveryId });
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
    // Look up one deadline per profile in payment_orders_scan_tail_idx. For an expired
    // checkout this is the original deadline, even when expiry was recorded later.
    const history = this.#services.database.read(db => db.prepare(`
      SELECT EXISTS(SELECT 1 FROM ledger_entries WHERE provider_account_key = ?) AS has_ledger,
             EXISTS(SELECT 1 FROM ingest_runs WHERE provider_account_key = ? AND status = 'RUNNING') AS scanning,
             MAX(EXISTS(SELECT 1 FROM payment_orders
                         WHERE collection_profile_id = p.profile_id AND payment_status = 'UNPAID'
                           AND checkout_status = 'OPEN' AND expires_at > ?)) AS has_open,
             MAX((SELECT MAX(${CHECKOUT_DEADLINE_SQL})
                    FROM payment_orders AS orders
                   WHERE orders.collection_profile_id = p.profile_id AND orders.payment_status = 'UNPAID')) AS latest_deadline
        FROM collection_profile_provider_accounts p WHERE p.provider_account_key = ?`
    ).get(accountKey, accountKey, now, accountKey)!);
    // Once open orders have been ruled out, every unpaid deadline above belongs to an ended order.
    if (history.has_open) {
      throw providerSwitchBlocked("当前查账账户仍有未支付订单");
    }
    const worker = alipayAccountId ? this.#accountWorkers.get(alipayAccountId) : null;
    const ledger = alipayAccountId ? this.#pausedAccountHealth.get(alipayAccountId) ?? (worker
      ? { enabled: true, paymentRevision: worker.account.revision, ...worker.scheduler.health() }
      : disabledLedgerHealth) : this.ledgerHealth();
    const reconciliation = this.#pausedReconciliationHealth ?? this.reconciliationHealth();
    if (history.scanning || ledger.inFlight || (!alipayAccountId && reconciliation.inFlight)) {
      throw providerSwitchBlocked("当前查账或自动确认收款任务尚未结束");
    }
    // No recorded income does not prove that the last order has no late-visible payment.
    // Only an unused account can skip the final collection/confirmation checks.
    if (!history.has_ledger && history.latest_deadline === null) return;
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
    if (history.latest_deadline !== null) {
      const deadline = Number(history.latest_deadline);
      // Success time records when a request started. Only the completed normal
      // cursor proves that its actual safe-tail window covered the deadline.
      const cursor = this.#services.ledger.getCursor(accountKey, "NORMAL");
      if (
        !cursor?.complete ||
        cursor.lastCompletedAt === null ||
        parseOccurredAt(cursor.windowEnd) < deadline ||
        ledger.lastSuccessAt === null ||
        reconciliation.lastSuccessAt === null ||
        ledger.lastSuccessAt < deadline ||
        reconciliation.lastSuccessAt < deadline ||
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

  async #applySnapshot(snapshot: InstanceRuntimeSettingsSnapshot, pauseVersion: number, forceInitializeOrders = false) {
    const previous = this.#snapshot;
    const paymentChanged = previous?.paymentRevision !== snapshot.paymentRevision;
    const workersToStop = new Map(this.#accountWorkers);
    const accountsToStart: AlipayAccountSnapshot[] = [];
    const canStart = (id: string) => !this.#accountTransitions.has(id) && !this.#shutdown;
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
      if (!this.#reconciliationWorker && this.#started && !this.#shutdown) {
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
      if (!this.#webhook) await this.#installWebhookScheduler();
      // Paused snapshots belong to the stopped workers; resumed guards must read
      // the new workers' actual scan and reconciliation progress.
      this.#pausedReconciliationHealth = null;
      for (const id of this.#pausedAccountHealth.keys()) {
        if (this.#accountWorkers.has(id)) this.#pausedAccountHealth.delete(id);
      }
      // A later pause closes admission immediately, before its queued stop runs.
      if (this.#pauseVersion === pauseVersion) {
        this.#transitioning = false;
        this.#drainManualWebhookRetryQueue();
      }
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
    const worker = this.#webhook;
    if (!worker) return;
    this.#webhook = null;
    worker.queue.clear();
    worker.abort.abort();
    await Promise.allSettled([worker.scheduler.stop(), ...worker.tasks]);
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

  async #installWebhookScheduler(): Promise<void> {
    if (!this.#started || this.#shutdown) return;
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
    this.#webhook = {
      service, scheduler, abort: new AbortController(),
      tasks: new Set(), inFlight: new Set(), queue: new Map(),
    };
    try {
      void scheduler.start().catch(error => this.#logError("webhook_scheduler_startup_failed", error));
    } catch (error) {
      this.#webhook = null;
      await scheduler.stop().catch(() => undefined);
      throw error;
    }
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
