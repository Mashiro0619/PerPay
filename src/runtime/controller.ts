import type { EpayStore } from "../epay/store.ts";
import type { SiteRetryWebhookInput, WebhookDiagnosticInput } from "../notifications/site-processor.ts";
import { WebhookWorker, type SiteBatchRetryWebhookInput } from "./webhook-worker.ts";
export type { SiteBatchRetryWebhookInput } from "./webhook-worker.ts";
import type { AlipayAccountSnapshot } from "../alipay-accounts/model.ts";
import type { SiteStore } from "../sites/store.ts";
import { CheckoutVerifier } from "./checkout-verification.ts";
import { AccountWorkers, type AccountWorker } from "./account-workers.ts";
import type { LedgerManualScanRequest, LedgerManualScanStatus } from "./ledger-manual-scan.ts";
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
  WebhookStoreError,
  type WebhookBatchRetryResult,
  type WebhookDelivery,
  type WebhookSchedulerHealth,
  type WebhookStore,
} from "../notifications/index.ts";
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

type Transition = "settings" | "accounts";

interface ReconciliationWorker {
  readonly scheduler: ReconciliationScheduler;
  readonly paymentRevision: number;
}

function workerHealth(worker: ReconciliationWorker | null): RevisionedReconciliationHealth {
  return worker
    ? Object.freeze({ enabled: true, paymentRevision: worker.paymentRevision, ...worker.scheduler.health() })
    : disabledReconciliationHealth;
}

/** Owns every background worker that depends on mutable business settings. */
export class RuntimeController {
  readonly #services: RuntimeControllerOptions;
  readonly #clock: () => number;
  readonly #checkoutVerifier: CheckoutVerifier;
  readonly #accountWorkers = new AccountWorkers();
  #reconciliationWorker: ReconciliationWorker | null = null;
  #webhook: WebhookWorker | null = null;
  #snapshot: InstanceRuntimeSettingsSnapshot | null = null;
  #pausedReconciliationHealth: RevisionedReconciliationHealth | null = null;
  #started = false;
  #shutdown: Promise<void> | null = null;
  #transition: Transition | null = null;
  #pauseVersion = 0;
  #mutation: Promise<void> = Promise.resolve();

  constructor(options: RuntimeControllerOptions) {
    this.#services = { ...options };
    this.#clock = options.clock ?? (() => Date.now());
    this.#checkoutVerifier = new CheckoutVerifier(this.#clock);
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
    this.#transition = "settings";
    this.#accountWorkers.invalidate();
    return this.#enqueue(() => this.#pause());
  }

  beginAccountTransition(accountId: string): Promise<void> {
    if (this.#shutdown) return Promise.reject(new Error("runtime controller is stopped"));
    this.#accountWorkers.begin(accountId);
    return this.#enqueue(() => this.#accountWorkers.pause(accountId));
  }

  applyAccounts(accountId: string): Promise<void> {
    const resume = this.#accountWorkers.resume(accountId);
    return this.#enqueue(async () => {
      // Only a matching settings snapshot may reopen a global pause.
      if (!resume() || !this.#snapshot || this.#transition === "settings" || this.#shutdown) return;
      await this.#applySnapshot(this.#snapshot, this.#pauseVersion, "accounts");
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
    const changing = this.#accountWorkers.changing(accountId);
    const ready = Boolean(account?.enabled && account.configured && health &&
      !changing && !this.#transition && !this.#shutdown && health.state !== "stopped" &&
      // Compensation progress preserves the last completed normal coverage.
      // The scheduler retains normal catch-up and actual errors separately.
      (health.lastErrorCode === null || health.lastErrorCode === "compensation_continuation") &&
      isFresh(lastSuccessAt, this.#clock(), account.provider!.maximumSuccessAgeMilliseconds));
    return { state: changing ? "transitioning" : health?.state ?? "unconfigured",
      lastSuccessAt, lastErrorCode: health?.lastErrorCode ?? null, collectionReady: ready };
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
    this.#accountWorkers.invalidate(failures);
    return this.#shutdown;
  }

  status(includeAccounts = false): PaymentRuntimeStatus {
    const revision = this.#snapshot?.paymentRevision ?? 0;
    const accounts = this.#services.accounts();
    const status = paymentRuntimeStatus(accounts, revision, this.#transition !== null);
    if (!includeAccounts) return status;
    return Object.freeze({ ...status, accountHealthById: this.accountHealthMap(accounts) });
  }

  ledgerHealth(): RevisionedLedgerHealth {
    let enabled = false;
    let degraded = false, inFlight = false, healthy = false;
    let lastAttemptAt: number | null = null;
    let lastSuccessAt: number | null = null;
    let lastErrorCode: string | null = null;
    let consecutiveFailures = 0;
    for (const { scheduler } of this.#accountWorkers.active()) {
      enabled = true;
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
    if (!enabled) return disabledLedgerHealth;
    return {
      enabled: true,
      paymentRevision: this.#snapshot?.paymentRevision ?? 0,
      state: degraded ? "degraded" : inFlight ? "running" : healthy ? "healthy" : "idle",
      inFlight, lastAttemptAt, lastSuccessAt, lastErrorCode, consecutiveFailures,
    };
  }

  ledgerNextRunAt(): number | null {
    let earliest: number | null = null;
    for (const { scheduler } of this.#accountWorkers.active()) {
      const next = scheduler.nextScanAt();
      if (next !== null && (earliest === null || next < earliest)) earliest = next;
    }
    return earliest;
  }

  ledgerManualScan(accountId?: string): LedgerManualScanStatus {
    const blocked = this.#shutdown || !this.#started ? "stopped" : this.#transition ? "transitioning" : null;
    return this.#accountWorkers.manualStatus(accountId, blocked);
  }

  requestLedgerScan(accountId?: string): LedgerManualScanRequest {
    const selected = this.#accountWorkers.selectedId(accountId);
    const worker = selected && this.#accountWorkers.get(selected);
    if (!worker || !this.ledgerManualScan(selected).available) throw new Error("ledger scan unavailable");
    return worker.manualScanner.request(worker.scheduler, () => this.#isCurrentWorker(worker));
  }

  #isCurrentWorker(worker: AccountWorker) {
    const id = worker.account.id;
    return !this.#shutdown && !this.#transition && !this.#accountWorkers.changing(id) &&
      this.#accountWorkers.get(id) === worker;
  }

  reconciliationHealth(): RevisionedReconciliationHealth {
    return workerHealth(this.#reconciliationWorker);
  }

  webhookHealth(): WebhookSchedulerHealth {
    if (this.#webhook) return this.#webhook.health();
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
    await this.#webhook?.trigger(reason);
  }

  #activeWebhook(): WebhookWorker {
    if (this.#shutdown || this.#transition || !this.#webhook) {
      throw new WebhookStoreError("webhook_unavailable", "通知投递服务未运行");
    }
    return this.#webhook;
  }

  async testSiteWebhook(input: WebhookDiagnosticInput) {
    return this.#activeWebhook().testWebhook(input);
  }

  retryWebhookDelivery(input: SiteRetryWebhookInput): WebhookDelivery {
    return this.#activeWebhook().retryDelivery(input);
  }

  retryWebhookDeliveriesBatch(input: SiteBatchRetryWebhookInput): WebhookBatchRetryResult {
    return this.#activeWebhook().retryBatch(input);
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
    const ledger = alipayAccountId ? this.#accountWorkers.switchHealth(alipayAccountId) : this.ledgerHealth();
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

  async #applySnapshot(snapshot: InstanceRuntimeSettingsSnapshot, pauseVersion: number, source: Transition = "settings") {
    const previous = this.#snapshot;
    const paymentChanged = previous?.paymentRevision !== snapshot.paymentRevision;
    const { stop: workersToStop, start: accountsToStart } = this.#accountWorkers.replacements(
      this.#services.accounts(), paymentChanged,
    );
    if (paymentChanged || workersToStop.size || accountsToStart.length) this.#transition = source;
    try {
      if (paymentChanged || source === "accounts") this.#services.orders.initialize();
      for (const id of workersToStop) await this.#accountWorkers.pause(id);
      if (!this.#reconciliationWorker && this.#started && !this.#shutdown) {
        const scheduler = this.#createReconciliationScheduler(snapshot.paymentRevision);
        this.#reconciliationWorker = { scheduler, paymentRevision: snapshot.paymentRevision };
        void scheduler.start().catch(error => this.#logError("reconciliation_scheduler_startup_failed", error));
      }
      this.#snapshot = snapshot;
      for (const account of accountsToStart) {
        // Another change may have been requested while a previous worker was stopping.
        if (this.#shutdown || this.#pauseVersion !== pauseVersion || this.#accountWorkers.changing(account.id)) continue;
        await this.#accountWorkers.install(account, this.#createLedgerScheduler(account), this.#clock);
      }
      if (!previous) await this.#stopWebhookScheduler();
      if (!this.#webhook) await this.#installWebhookScheduler();
      // Paused snapshots belong to the stopped workers; resumed guards must read
      // the new workers' actual scan and reconciliation progress.
      this.#pausedReconciliationHealth = null;
      this.#accountWorkers.discardPaused();
      // A later pause closes admission immediately, before its queued stop runs.
      if (this.#pauseVersion === pauseVersion) {
        this.#transition = null;
        this.#webhook?.drain();
      }
    } catch (error) {
      if (this.#pauseVersion === pauseVersion) this.#transition = source;
      await this.#accountWorkers.retryStops();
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
    await this.#accountWorkers.pauseAll(failures);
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
    await worker.stop();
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
        for (const worker of this.#accountWorkers.active()) worker.scheduler.refreshSchedule();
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
    const worker: WebhookWorker = new WebhookWorker({
      sites: this.#services.sites,
      webhooks: this.#services.webhooks,
      epay: this.#services.epay,
      activity: this.#services.activity,
      clock: this.#clock,
      canDispatch: () => this.#webhook === worker && !this.#shutdown && !this.#transition,
      onError: (event, error, details) => this.#logError(event, error, details),
    });
    this.#webhook = worker;
    try {
      worker.start();
    } catch (error) {
      this.#webhook = null;
      await worker.stop().catch(() => undefined);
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
