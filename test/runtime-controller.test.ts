import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { describe, it } from "node:test";

import type { AlipayAccountSnapshot } from "../src/alipay-accounts/model.ts";
import { RuntimeController } from "../src/runtime/controller.ts";
import {
  parseProviderKeys,
  type InstanceRuntimeSettingsSnapshot,
  type ProviderSettings,
} from "../src/settings/model.ts";
import { LedgerIngestScheduler } from "../src/ledger/scheduler.ts";
import { LedgerStore } from "../src/ledger/store.ts";
import { createSiteFixture } from "./site-fixture.ts";
import { ReconciliationScheduler } from "../src/reconciliation/scheduler.ts";
import { WebhookScheduler } from "../src/notifications/scheduler.ts";
import { SiteWebhookProcessor } from "../src/notifications/site-processor.ts";
import type { WebhookDelivery } from "../src/notifications/model.ts";
import { LedgerIngestService, type LedgerScanResult } from "../src/ledger/service.ts";
import { LedgerScanCadencePolicy } from "../src/ledger/cadence.ts";
import { privatePem, platformPem } from "./application-key-fixture.ts";

const unconfiguredSettings: InstanceRuntimeSettingsSnapshot = Object.freeze({
  adminAccess: { enabled: false, cidrs: [] },
  revision: 0,
  paymentRevision: 0,
  updatedAt: 0,
  collection: null,
  provider: null,
  advanced: Object.freeze({
    checkoutKeyRotationDays: 90,
    checkoutTerminalObservationSeconds: 86_400,
  }),
  backup: Object.freeze({ intervalSeconds: 86_400, keepCount: 7 }),
  display: Object.freeze({
    systemName: "PerPay",
    checkoutNotFoundDetail: null,
    dashboardChartType: "AREA" as const,
  }),
  activeProviderAccountKey: null,
});

function makeAccount(
  provider: ProviderSettings,
  overrides: Partial<AlipayAccountSnapshot> = {},
): AlipayAccountSnapshot {
  return {
    id: "default",
    revision: 1,
    name: "Default",
    enabled: true,
    codePayload: "https://qr.alipay.com/runtime-test",
    environment: provider.environment,
    appId: provider.appId,
    platformPublicKey: provider.publicKeyPem,
    providerAccountKey: "primary",
    provider,
    configured: provider.environment === "PRODUCTION",
    applicationKey: null,
    pendingApplicationKey: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe("runtime settings controller", () => {
  it("logs meaningful scan and reconciliation changes while keeping every scheduling callback", async t => {
    const provider = parseProviderKeys({ environment: "PRODUCTION", appId: "runtime-logging",
      privateKey: privatePem, publicKey: platformPem, timeoutMilliseconds: 8000, scanIntervalMilliseconds: 60000,
      activeScanIntervalMilliseconds: 8000, safetyLagMilliseconds: 10000, maximumSuccessAgeMilliseconds: 120000 });
    const snapshot: InstanceRuntimeSettingsSnapshot = { ...unconfiguredSettings, revision: 1, paymentRevision: 1 };
    const accounts = [makeAccount(provider, { codePayload: "https://qr.alipay.com/runtime-logging" })];
    let now = 2_000_000_000_000, ledger!: LedgerIngestScheduler, reconciliation!: ReconciliationScheduler;
    let wakeReconciliation = 0, refreshCadence = 0, failReconciliation = false;
    const completed: LedgerScanResult = { status: "COMPLETED", reason: "scheduled", ingestRunId: "test-run", pages: 1, details: 0,
      createdEntries: 0, duplicateEntries: 0, isolatedDetails: 0, conflicts: 0, errorCode: null,
      retryAfterSeconds: null, retryable: false, normalCompleted: true, cooldownActive: false };
    let outcome = completed;
    const logs: Array<{ event: string; status?: string; failures?: number }> = [];
    t.mock.method(console, "log", (line: string) => { logs.push(JSON.parse(line)); });
    t.mock.method(console, "error", () => {});
    t.mock.method(LedgerIngestService.prototype, "run", async (reason: string) => ({ ...outcome, reason }));
    t.mock.method(LedgerScanCadencePolicy.prototype, "current", () => ({ mode: "normal", intervalMilliseconds: 60000 }));
    const startLedger = LedgerIngestScheduler.prototype.start;
    t.mock.method(LedgerIngestScheduler.prototype, "start", function(this: LedgerIngestScheduler) { ledger = this; startLedger.call(this); });
    const startReconciliation = ReconciliationScheduler.prototype.start;
    t.mock.method(ReconciliationScheduler.prototype, "start", function(this: ReconciliationScheduler) { reconciliation = this; return startReconciliation.call(this); });
    t.mock.method(LedgerIngestScheduler.prototype, "refreshSchedule", () => { refreshCadence++; });
    t.mock.method(WebhookScheduler.prototype, "start", async () => ({
      reason: "startup", processed: 0, acknowledged: 0, failed: 0, pending: false,
    }));
    const fixture = createSiteFixture();
    t.after(fixture.close);
    const ledgerStore = new LedgerStore(fixture.owner);
    ledgerStore.bindProviderIdentity({
      providerAccountKey: "primary", providerKind: "alipay",
      endpoint: provider.endpoint, externalAccountId: provider.appId,
    }, 1);
    const runtime = new RuntimeController({
      database: fixture.owner as never, clock: () => now, orders: { initialize() {} } as never,
      sites: {} as never, accounts: () => accounts,
      ledger: ledgerStore,
      reconciliation: {
        pendingLedgerPage: () => ({ ledgerEntryIds: failReconciliation ? ["failed-entry"] : [], nextCursor: null, hasMore: false }),
        reconcileEntry: () => { throw new Error("reconciliation failed"); },
      } as never, webhooks: {} as never,
    });
    t.mock.method(runtime, "triggerReconciliation", async () => { wakeReconciliation++; });
    const scan = async (next: Partial<LedgerScanResult> = {}) => {
      now += 61_000; outcome = { ...completed, ...next }; await ledger.trigger("scheduled");
    };
    try {
      await runtime.start(snapshot);
      await new Promise(resolve => setImmediate(resolve));
      await reconciliation.triggerSweep("startup");
      logs.length = 0; wakeReconciliation = 0; refreshCadence = 0;
      await scan(); await reconciliation.triggerSweep("scheduled");
      assert.equal(logs.length, 0);
      await scan({ createdEntries: 1, details: 1 });
      await scan({ status: "FAILED", errorCode: "transport_network", retryable: true });
      await scan(); await scan();
      assert.deepEqual(logs.filter(log => log.event === "ledger_scan_finished").map(log => log.status), ["COMPLETED", "FAILED", "COMPLETED"]);
      assert.equal(wakeReconciliation, 5);
      assert.equal(runtime.ledgerHealth().lastSuccessAt, now);
      const gate = fixture.connection.prepare("SELECT * FROM ledger_scan_gate WHERE provider_account_key = 'primary'").get();
      assert.equal(gate?.completed_at, BigInt(now));
      assert.equal(gate?.protected_until, 0n);
      failReconciliation = true; await reconciliation.triggerSweep("scheduled");
      failReconciliation = false; await reconciliation.triggerSweep("scheduled");
      await reconciliation.triggerSweep("scheduled");
      assert.deepEqual(logs.filter(log => log.event === "reconciliation_finished").map(log => log.failures), [1, 0]);
      assert.equal(refreshCadence, 4);
      assert.equal(runtime.reconciliationHealth().lastSuccessAt, now);
    } finally { await runtime.stop(); }
  });

  it("keeps a historical sandbox account offline without preventing startup", async t => {
    const provider = parseProviderKeys({ environment: "SANDBOX", appId: "historical-runtime", privateKey: privatePem, publicKey: platformPem,
      timeoutMilliseconds: 8000, scanIntervalMilliseconds: 30000, activeScanIntervalMilliseconds: 8000, safetyLagMilliseconds: 10000, maximumSuccessAgeMilliseconds: 120000 });
    let started = 0;
    t.mock.method(LedgerIngestScheduler.prototype, "start", () => { started++; });
    t.mock.method(WebhookScheduler.prototype, "start", async () => ({
      reason: "startup", processed: 0, acknowledged: 0, failed: 0, pending: false,
    }));
    const sandboxAccount = makeAccount(provider, { providerAccountKey: "historical-sandbox", configured: false });
    const runtime = new RuntimeController({
      database: {} as never, orders: { initialize() {}, adminGet: () => ({ alipayAccountId: "default" }) } as never,
      sites: {} as never, accounts: () => [sandboxAccount],
      ledger: {} as never, reconciliation: {} as never, webhooks: {} as never,
    });
    try {
      await runtime.start(unconfiguredSettings);
      assert.equal(started, 0);
      assert.equal(runtime.status().configured, false);
      assert.equal(runtime.status().activeProviderAccountKey, null);
      assert.equal(runtime.ledgerHealth().enabled, false);
      assert.equal(runtime.ledgerManualScan().available, false);
      assert.throws(() => runtime.requestLedgerScan());
      assert.equal(provider.environment, "SANDBOX");
    } finally { await runtime.stop(); }
  });

  it("refreshes cadence before waiting for order reconciliation and replaces workers on timing updates", async (t) => {
    const applicationKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const platformKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
    let provider = parseProviderKeys({
      environment: "PRODUCTION", appId: "test-app",
      privateKey: applicationKey.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
      publicKey: platformKey.publicKey.export({ format: "pem", type: "spki" }).toString(),
      timeoutMilliseconds: 8_000, scanIntervalMilliseconds: 30_000, activeScanIntervalMilliseconds: 5_000,
      safetyLagMilliseconds: 10_000, maximumSuccessAgeMilliseconds: 120_000,
    });
    const snapshot: InstanceRuntimeSettingsSnapshot = { ...unconfiguredSettings, revision: 1, paymentRevision: 1 };
    const started: LedgerIngestScheduler[] = [];
    const events: string[] = [];
    let finishReconciliation!: () => void;
    const reconciliation = new Promise<void>((resolve) => { finishReconciliation = resolve; });
    t.mock.method(LedgerIngestScheduler.prototype, "start", function (this: LedgerIngestScheduler) {
      started.push(this);
    });
    t.mock.method(LedgerIngestScheduler.prototype, "refreshSchedule", function (this: LedgerIngestScheduler) {
      events.push("refresh:" + started.indexOf(this));
    });
    t.mock.method(ReconciliationScheduler.prototype, "start", async () => {});
    t.mock.method(ReconciliationScheduler.prototype, "triggerOrder", () => {
      events.push("reconcile");
      return reconciliation;
    });
    t.mock.method(WebhookScheduler.prototype, "start", async () => {});
    const runtime = new RuntimeController({
      sites: {} as never,
      accounts: () => [makeAccount(provider, { codePayload: "https://qr.alipay.com/runtime-cadence" })],
      database: {} as never, orders: { initialize() {}, adminGet: () => ({ alipayAccountId: "default" }) } as never,
      ledger: {
        activeProviderIdentity: () => ({ providerAccountKey: "primary", activatedAt: 1 }),
        providerIdentity: () => ({ providerAccountKey: "primary", boundAt: 1 }),
        providerIdentityHistory: () => [{ providerAccountKey: "primary", activatedAt: 1 }],
      } as never,
      reconciliation: {} as never, webhooks: {} as never,
    });
    try {
      assert.equal(runtime.ledgerNextRunAt(), null);
      t.mock.method(LedgerIngestScheduler.prototype, "nextScanAt", () => 123_456);
      await runtime.start(snapshot);
      assert.equal(runtime.ledgerNextRunAt(), 123_456);
      assert.equal(runtime.status().configured, true);
      const triggered = runtime.triggerOrder("11111111-1111-4111-8111-111111111111");
      assert.deepEqual(events, ["refresh:0", "reconcile"]);
      finishReconciliation();
      await triggered;
      provider = { ...provider, scanIntervalMilliseconds: 60_000, activeScanIntervalMilliseconds: 10_000 };
      await runtime.apply({ ...snapshot, revision: 2, paymentRevision: 2 });
      assert.equal(started.length, 2);
      assert.equal(started[0]?.health().state, "stopped");
      assert.equal(runtime.status().scanIntervalMilliseconds, 60_000);
      await runtime.triggerOrder("11111111-1111-4111-8111-111111111111");
      assert.deepEqual(events.slice(-2), ["refresh:1", "reconcile"]);
    } finally {
      finishReconciliation();
      await runtime.stop();
      assert.equal(runtime.ledgerNextRunAt(), null);
    }
  });

  it("pauses every scheduler before a payment configuration transaction proceeds", async (t) => {
    t.mock.method(WebhookScheduler.prototype, "start", async () => ({
      reason: "startup", processed: 0, acknowledged: 0, failed: 0, pending: false,
    }));
    const runtime = new RuntimeController({
      database: {} as never,
      sites: {} as never,
      accounts: () => [],
      orders: { initialize() {} } as never,
      ledger: {} as never,
      reconciliation: {} as never,
      webhooks: { counts: () => ({ pending: 0, dead: 0 }) } as never,
    });

    await runtime.start(unconfiguredSettings);
    await runtime.beginPaymentTransition();
    assert.equal(runtime.status().transitioning, true);
    assert.equal(runtime.ledgerHealth().enabled, false);
    assert.equal(runtime.reconciliationHealth().enabled, false);

    await runtime.apply(unconfiguredSettings);
    assert.equal(runtime.status().transitioning, false);

    const applying = runtime.apply(unconfiguredSettings);
    const pausing = runtime.beginPaymentTransition();
    await Promise.all([applying, pausing]);
    assert.equal(runtime.status().transitioning, true, "an older apply cannot release the new pause");
    assert.equal(runtime.reconciliationHealth().enabled, false);
    await runtime.apply(unconfiguredSettings);
    assert.equal(runtime.status().transitioning, false);
    await runtime.stop();
  });

  it("keeps payment entry closed when replacement fails", async () => {
    const runtime = new RuntimeController({
      database: {} as never,
      sites: {} as never,
      accounts: () => [],
      orders: {
        initialize() {
          throw new Error("injected order initialization failure");
        },
      } as never,
      ledger: {} as never,
      reconciliation: {} as never,
      webhooks: {} as never,
    });

    await assert.rejects(
      runtime.start(unconfiguredSettings),
      /injected order initialization failure/,
    );
    assert.equal(runtime.status().transitioning, true);
    await runtime.stop();
  });

  it("does not replace payment workers for a runtime-irrelevant revision change", async (t) => {
    t.mock.method(WebhookScheduler.prototype, "start", async () => ({
      reason: "startup", processed: 0, acknowledged: 0, failed: 0, pending: false,
    }));
    let initializations = 0;
    const runtime = new RuntimeController({
      database: {} as never,
      sites: {} as never,
      accounts: () => [],
      orders: {
        initialize() {
          initializations += 1;
        },
      } as never,
      ledger: {} as never,
      reconciliation: {} as never,
      webhooks: { counts: () => ({ pending: 0, dead: 0 }) } as never,
    });

    await runtime.start(unconfiguredSettings);
    assert.equal(initializations, 1);
    await runtime.apply(Object.freeze({
      ...unconfiguredSettings,
      revision: 1,
      advanced: Object.freeze({
        checkoutKeyRotationDays: 180,
        checkoutTerminalObservationSeconds: 172_800,
      }),
    }));
    assert.equal(initializations, 1);
    assert.equal(runtime.status().transitioning, false);
    await runtime.stop();
  });
});

it("does not replace a ledger worker that still cannot flush its stopped schedule", async (t) => {
  const application = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const platform = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const provider = parseProviderKeys({
    environment: "PRODUCTION", appId: "schedule-recovery-test",
    privateKey: application.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    publicKey: platform.publicKey.export({ format: "pem", type: "spki" }).toString(),
    timeoutMilliseconds: 8000, scanIntervalMilliseconds: 30000,
    activeScanIntervalMilliseconds: 8000, minimumScanIntervalMilliseconds: 5000,
    safetyLagMilliseconds: 10000, maximumSuccessAgeMilliseconds: 120000,
  });
  const snapshot: InstanceRuntimeSettingsSnapshot = { ...unconfiguredSettings, revision: 1, paymentRevision: 1 };
  const accounts = [makeAccount(provider, { codePayload: "https://qr.alipay.com/schedule-recovery" })];
  const workers: LedgerIngestScheduler[] = [];
  let blocked = true, oldStopAttempts = 0;
  t.mock.method(LedgerIngestScheduler.prototype, "start", function (this: LedgerIngestScheduler) { workers.push(this); });
  t.mock.method(LedgerIngestScheduler.prototype, "stop", async function (this: LedgerIngestScheduler) {
    if (this === workers[0]) oldStopAttempts++;
    if (blocked) throw new Error("unpersisted schedule");
  });
  t.mock.method(ReconciliationScheduler.prototype, "start", async () => {});
  t.mock.method(WebhookScheduler.prototype, "start", async () => {});
  const runtime = new RuntimeController({
    database: {} as never, orders: { initialize() {} } as never,
    sites: {} as never, accounts: () => accounts,
    ledger: {
      activeProviderIdentity: () => ({ providerAccountKey: "primary", activatedAt: 1 }),
      providerIdentity: () => ({ providerAccountKey: "primary", boundAt: 1 }),
      providerIdentityHistory: () => [{ providerAccountKey: "primary", activatedAt: 1 }],
    } as never,
    reconciliation: {} as never, webhooks: {} as never,
  });
  try {
    await runtime.start(snapshot);
    const updated = { ...snapshot, revision: 2, paymentRevision: 2 };
    await assert.rejects(runtime.apply(updated), /runtime replacement failed/);
    assert.equal(workers.length, 1);
    assert.equal(oldStopAttempts, 2, "rollback must retry the same worker, not silently discard it");
    assert.equal(runtime.status().transitioning, true);
    blocked = false;
    await runtime.applyAccounts("default");
    assert.equal(runtime.status().transitioning, true, "account changes cannot reopen a global transition");
    await runtime.apply(updated);
    assert.equal(workers.length, 2);
    assert.equal(oldStopAttempts, 3);
    assert.equal(runtime.status().transitioning, false);

    blocked = true;
    await assert.rejects(runtime.beginAccountTransition("default"), /unpersisted schedule/);
    await assert.rejects(runtime.applyAccounts("default"), /runtime replacement failed/);
    assert.equal(runtime.status().transitioning, true);
    assert.equal(workers.length, 2);
    blocked = false;
    await runtime.beginAccountTransition("default");
    await runtime.applyAccounts("default");
    assert.equal(runtime.status().transitioning, false, "the next account save can recover its own failed transition");
    assert.equal(workers.length, 3);
    assert.equal(runtime.ledgerManualScan("default").available, true);
  } finally { blocked = false; await runtime.stop(); }
});

it("retries a failed stop before restoring an unchanged account revision", async t => {
  const provider = parseProviderKeys({
    environment: "PRODUCTION", appId: "retry-stop", privateKey: privatePem, publicKey: platformPem,
    timeoutMilliseconds: 8000, scanIntervalMilliseconds: 60000, activeScanIntervalMilliseconds: 8000,
    safetyLagMilliseconds: 10000, maximumSuccessAgeMilliseconds: 120000,
  });
  const accounts = [makeAccount(provider)];
  const workers: LedgerIngestScheduler[] = [];
  t.mock.method(LedgerIngestScheduler.prototype, "start", function (this: LedgerIngestScheduler) { workers.push(this); });
  let attempts = 0;
  const stop = LedgerIngestScheduler.prototype.stop;
  t.mock.method(LedgerIngestScheduler.prototype, "stop", async function (this: LedgerIngestScheduler) {
    await stop.call(this);
    if (this === workers[0] && ++attempts === 1) throw new Error("deadline write failed");
  });
  t.mock.method(ReconciliationScheduler.prototype, "start", async () => {});
  t.mock.method(WebhookScheduler.prototype, "start", async () => {});
  const runtime = new RuntimeController({
    database: {} as never, orders: { initialize() {} } as never, accounts: () => accounts,
    sites: {} as never, reconciliation: {} as never, webhooks: {} as never,
    ledger: { providerIdentity: () => ({ providerAccountKey: "primary", boundAt: 1 }) } as never,
  });
  try {
    await runtime.start(unconfiguredSettings);
    await assert.rejects(runtime.beginPaymentTransition(), /deadline write failed/);
    assert.equal(runtime.status().transitioning, true);
    await runtime.apply(unconfiguredSettings);
    assert.equal(attempts, 2);
    assert.equal(workers.length, 2);
    assert.equal(runtime.ledgerManualScan("default").available, true);
  } finally { await runtime.stop(); }
});

it("gates manual scans on the active runtime and invalidates requests on transitions and shutdown", async t => {
  const application = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const platform = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const provider = parseProviderKeys({
    environment: "PRODUCTION", appId: "manual-runtime-test",
    privateKey: application.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    publicKey: platform.publicKey.export({ format: "pem", type: "spki" }).toString(),
    timeoutMilliseconds: 8000, scanIntervalMilliseconds: 30000, activeScanIntervalMilliseconds: 8000,
    minimumScanIntervalMilliseconds: 5000, safetyLagMilliseconds: 10000, maximumSuccessAgeMilliseconds: 120000,
  });
  const snapshot: InstanceRuntimeSettingsSnapshot = { ...unconfiguredSettings, revision: 1, paymentRevision: 1 };
  let activeAccounts: AlipayAccountSnapshot[] = [];
  let finish!: (value: LedgerScanResult) => void, calls = 0, storageFailed = false;
  t.mock.method(LedgerIngestScheduler.prototype, "start", () => {});
  t.mock.method(ReconciliationScheduler.prototype, "start", async () => {});
  t.mock.method(WebhookScheduler.prototype, "start", async () => {});
  t.mock.method(LedgerIngestScheduler.prototype, "trigger", (reason: string) => {
    assert.equal(reason, "admin_manual"); calls++;
    return new Promise<LedgerScanResult>(resolve => { finish = resolve; });
  });
  const originalHealth = LedgerIngestScheduler.prototype.health;
  t.mock.method(LedgerIngestScheduler.prototype, "health", function(this: LedgerIngestScheduler) {
    return { ...originalHealth.call(this), lastErrorCode: storageFailed ? "scan_schedule_unavailable" : null };
  });
  const runtime = new RuntimeController({
    database: {} as never,
    orders: {
      initialize() {},
      adminGet: () => ({ alipayAccountId: "default", checkout: { status: "OPEN" }, payment: { status: "UNPAID" } }),
    } as never,
    sites: {} as never, accounts: () => activeAccounts,
    ledger: {
      activeProviderIdentity: () => ({ providerAccountKey: "primary", activatedAt: 1 }),
      providerIdentity: () => ({ providerAccountKey: "primary", boundAt: 1 }),
      providerIdentityHistory: () => [{ providerAccountKey: "primary", activatedAt: 1 }],
    } as never,
    reconciliation: {} as never, webhooks: {} as never,
  });
  const completed = { status: "COMPLETED", errorCode: null, ingestRunId: "runtime-test" } as LedgerScanResult;
  try {
    assert.equal(runtime.ledgerManualScan().unavailable_reason, "stopped");
    assert.throws(() => runtime.requestLedgerScan());
    await runtime.start(unconfiguredSettings);
    assert.equal(runtime.ledgerManualScan().unavailable_reason, "not_configured");
    activeAccounts = [makeAccount(provider, { codePayload: "https://qr.alipay.com/manual-runtime" })];
    await runtime.apply(snapshot);
    assert.equal(runtime.ledgerManualScan().available, true);
    storageFailed = true;
    assert.equal(runtime.ledgerManualScan().unavailable_reason, "storage_unavailable");
    assert.throws(() => runtime.requestLedgerScan()); assert.equal(calls, 0);
    storageFailed = false;
    const changing = runtime.beginAccountTransition("default");
    assert.equal(runtime.ledgerManualScan().unavailable_reason, "transitioning");
    assert.throws(() => runtime.requestLedgerScan("default"));
    assert.throws(() => runtime.requestCheckoutVerification("pending"), /runtime unavailable/);
    assert.equal(runtime.checkoutVerification("pending"), undefined);
    await changing;
    await runtime.applyAccounts("default");
    assert.equal(calls, 0);
    const accepted = runtime.requestLedgerScan();
    assert.equal(runtime.requestLedgerScan().id, accepted.id); assert.equal(calls, 1);
    const transition = runtime.beginPaymentTransition();
    assert.equal(runtime.ledgerManualScan().unavailable_reason, "transitioning");
    assert.equal(runtime.ledgerManualScan().request?.error_code, "runtime_changed");
    assert.throws(() => runtime.requestLedgerScan());
    await transition; finish(completed); await new Promise(resolve => setImmediate(resolve));
    assert.equal(runtime.ledgerManualScan().request?.state, "FAILED");
    assert.equal(runtime.ledgerManualScan("unrelated").request, null);
    await runtime.apply({ ...snapshot, revision: 2, paymentRevision: 2 });
    const newer = runtime.requestLedgerScan(); assert.notEqual(newer.id, accepted.id);
    finish(completed); await new Promise(resolve => setImmediate(resolve));
    assert.equal(runtime.ledgerManualScan().request?.state, "COMPLETED");
    await runtime.apply({ ...snapshot, revision: 3, paymentRevision: 3 });
    assert.equal(runtime.ledgerManualScan().request, null, "old runtime success must not describe replacement workers");
    runtime.requestLedgerScan();
    const stopped = runtime.stop();
    assert.equal(runtime.ledgerManualScan().unavailable_reason, "stopped");
    assert.equal(runtime.ledgerManualScan().request?.error_code, "runtime_changed");
    finish(completed); await stopped;
    assert.equal(runtime.ledgerManualScan().request?.state, "FAILED");
    assert.throws(() => runtime.requestLedgerScan());
  } finally { await runtime.stop(); }
});

it("drains all workers and reports a failed scan invalidation to both shutdown callers", async t => {
  const provider = parseProviderKeys({
    environment: "PRODUCTION", appId: "stop-clock", privateKey: privatePem, publicKey: platformPem,
    timeoutMilliseconds: 8000, scanIntervalMilliseconds: 60000, activeScanIntervalMilliseconds: 8000,
    safetyLagMilliseconds: 10000, maximumSuccessAgeMilliseconds: 120000,
  });
  const accounts = ["a", "b"].map(id => makeAccount(provider, { id }));
  const pending = Promise.withResolvers<LedgerScanResult>();
  const stopped: string[] = [];
  t.mock.method(LedgerIngestScheduler.prototype, "trigger", () => pending.promise);
  for (const scheduler of [LedgerIngestScheduler, ReconciliationScheduler, WebhookScheduler]) {
    t.mock.method(scheduler.prototype, "start", async () => {});
    t.mock.method(scheduler.prototype, "stop", async () => { stopped.push(scheduler.name); });
  }
  let now = 2_000_000_000_000;
  const runtime = new RuntimeController({
    database: {} as never, orders: { initialize() {} } as never, clock: () => now,
    accounts: () => accounts, sites: {} as never, reconciliation: {} as never, webhooks: {} as never,
    ledger: { providerIdentity: () => ({ providerAccountKey: "primary", boundAt: 1 }) } as never,
  });
  await runtime.start(unconfiguredSettings);
  for (const { id } of accounts) runtime.requestLedgerScan(id);
  now = NaN;
  const [first, second] = await Promise.allSettled([runtime.stop(), runtime.stop()]);
  pending.reject(new Error("late scan failure"));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(first.status, "rejected");
  assert.equal(second.status, "rejected");
  assert.equal(first.reason, second.reason);
  assert(first.reason instanceof AggregateError);
  assert.equal(first.reason.errors.length, accounts.length);
  assert(first.reason.errors.every(error => error instanceof RangeError));
  assert.deepEqual(stopped.sort(), [
    "LedgerIngestScheduler", "LedgerIngestScheduler", "ReconciliationScheduler", "WebhookScheduler",
  ]);
});

it("drains diagnostics even when the automatic notification scheduler fails to stop", async t => {
  const pending = Promise.withResolvers<void>();
  const aborted = Promise.withResolvers<void>();
  t.mock.method(ReconciliationScheduler.prototype, "start", async () => {});
  t.mock.method(WebhookScheduler.prototype, "start", async () => {});
  t.mock.method(WebhookScheduler.prototype, "stop", async () => { throw new Error("notification stop failed"); });
  t.mock.method(SiteWebhookProcessor.prototype, "testWebhook", ({ signal }: { signal: AbortSignal }) => {
    signal.addEventListener("abort", () => aborted.resolve(), { once: true });
    return pending.promise;
  });
  const runtime = new RuntimeController({
    database: {} as never, orders: { initialize() {} } as never, accounts: () => [],
    ledger: {} as never, reconciliation: {} as never, webhooks: {} as never, sites: {} as never,
  });
  await runtime.start(unconfiguredSettings);
  const probe = runtime.testSiteWebhook({
    siteId: "test", revision: 1, notifyUrl: "https://example.test/", signal: new AbortController().signal,
  });
  let closed = false;
  const stop = assert.rejects(runtime.stop().finally(() => { closed = true; }), /notification stop failed/);
  await aborted.promise;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(closed, false);
  pending.resolve();
  await Promise.all([probe, stop]);
});

it("rejects concurrent retries of the same delivery and aborts in-flight retries on stop", async (t) => {
  t.mock.method(WebhookScheduler.prototype, "start", async () => ({
    reason: "startup", processed: 0, acknowledged: 0, failed: 0, pending: false,
  }));
  const pendingResolvers: Array<() => void> = [];
  const signals: Array<AbortSignal | undefined> = [];
  let retryCalls = 0;
  t.mock.method(SiteWebhookProcessor.prototype, "retryDelivery", (input: { deliveryId: string }) => {
    retryCalls += 1;
    return {
      delivery: { deliveryId: input.deliveryId, status: "LEASED" } as WebhookDelivery,
      execute: (signal?: AbortSignal) => new Promise((resolve) => {
        signals.push(signal);
        pendingResolvers.push(() => resolve({
          processed: true, deliveryId: input.deliveryId, status: "ACKNOWLEDGED", outcome: "ACKNOWLEDGED", errorCode: null,
        }));
      }),
    };
  });
  const runtime = new RuntimeController({
    database: {} as never,
    orders: { initialize() {} } as never,
    ledger: {} as never,
    reconciliation: {} as never,
    webhooks: {} as never,
    sites: {} as never,
    accounts: () => [],
  });
  try {
    assert.throws(
      () => runtime.retryWebhookDelivery({ deliveryId: "00000000-0000-4000-8000-000000000000", actorId: "admin" }),
      { code: "webhook_unavailable" },
    );
    await runtime.start(unconfiguredSettings);
    for (let index = 1; index <= 4; index += 1) {
      const id = `00000000-0000-4000-8000-00000000000${index}`;
      assert.equal(runtime.retryWebhookDelivery({ deliveryId: id, actorId: "admin" }).deliveryId, id);
    }
    assert.equal(retryCalls, 4);
    assert.throws(
      () => runtime.retryWebhookDelivery({ deliveryId: "00000000-0000-4000-8000-000000000001", actorId: "admin" }),
      { code: "webhook_delivery_state_conflict" },
    );
    assert.equal(retryCalls, 4);
    pendingResolvers.shift()!();
    await new Promise(resolve => setImmediate(resolve));
    const nextId = "00000000-0000-4000-8000-000000000005";
    assert.equal(runtime.retryWebhookDelivery({ deliveryId: nextId, actorId: "admin" }).deliveryId, nextId);
    assert.equal(retryCalls, 5);
    const stopping = runtime.stop();
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(signals.slice(1).every(signal => signal?.aborted === true));
    let closed = false;
    const waiting = runtime.stop().then(() => { closed = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(closed, false, "concurrent stop must also wait for pending retries");
    while (pendingResolvers.length > 0) pendingResolvers.shift()!();
    await Promise.all([stopping, waiting]);
    assert.equal(closed, true);
  } finally {
    await new Promise(resolve => setImmediate(resolve));
    while (pendingResolvers.length > 0) pendingResolvers.shift()!();
    await runtime.stop();
  }
});
