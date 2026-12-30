import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it } from "node:test";
import { AppDatabase } from "../src/database/database.ts";
import { RuntimeSettingsStore } from "../src/settings/store.ts";
import { AlipayAccountStore, AlipayAccountService } from "../src/alipay-accounts/index.ts";
import { OrderService } from "../src/orders/service.ts";
import { LedgerStore } from "../src/ledger/store.ts";
import { ReconciliationStore } from "../src/reconciliation/store.ts";
import { hasSettledPaymentIdentity, ledgerPageSources, requiresNativeEventLog } from "../src/reconciliation/payment-identity.ts";
import { keyMaster, privatePem, platformPem, keyAudit } from "./application-key-fixture.ts";

async function withCopies(test: (fixture: Awaited<ReturnType<typeof createCopies>>) => void, rebuild = false) {
  const fixture = await createCopies(rebuild);
  try { test(fixture); } finally {
    fixture.database.close();
    rmSync(fixture.directory, { recursive: true, force: true });
  }
}

async function createCopies(rebuild: boolean) {
  const directory = mkdtempSync(join(tmpdir(), "perpay-payment-identity-"));
  const database = await AppDatabase.open(join(directory, "database.sqlite3"));
  const settings = new RuntimeSettingsStore(database, keyMaster); settings.initialize();
  const accountStore = new AlipayAccountStore(database, keyMaster);
  const accounts = new AlipayAccountService({ store: accountStore });
  const account = await accounts.create({ name: "Stable wallet", app_id: "original-app",
    code_payload: "https://qr.alipay.com/payment-identity", private_key: privatePem,
    platform_public_key: platformPem }, keyAudit());
  const sites = settings.siteStore()!;
  const siteFor = (accountId: string, name: string) => sites.create({ operation_id: randomUUID(), configuration: {
    name, accepting_orders: true, notifications_enabled: false,
    notification_origin: null, return_origin: null,
    collection: { mode: "FIXED", accounts: [{ account_id: accountId, weight: 1 }] },
    policy: sites.defaults().policy,
  } }, keyAudit());
  const site = siteFor(account.id, "Identity test");
  let now = Date.now();
  const service = new OrderService(database, () => settings.instanceSnapshot(), () => now,
    sites, undefined, { accounts: () => accountStore.snapshots() });
  const orders = service.forSite(site.clientId);
  const ledger = new LedgerStore(database), reconciliation = new ReconciliationStore(database);
  const createOrder = (name: string, client = orders) => client.create({ merchant_order_no: name, idempotency_key: name,
    amount_cents: 1000, product_name: "Identity regression" }).order;
  const firstOrder = createOrder("first"); now += 1000;
  const occurredAt = now;
  const credit = (providerAccountKey: string) => {
    const timestamp = (value: number) => new Date(value + 8 * 3600000).toISOString().slice(0, 19).replace("T", " ");
    const run = ledger.startIngestRun({ providerAccountKey, pageSize: 100,
      start: timestamp(occurredAt - 10000), end: timestamp(occurredAt + 10000), now });
    const detail = { accountLogId: "one-real-payment", occurredAt: timestamp(occurredAt), amount: "10.01",
      direction: "CREDIT" as const, alipayOrderNo: "same-alipay-order", merchantOrderNo: null,
      transMemo: null, otherAccount: null, raw: { account_log_id: "one-real-payment", amount: "10.01" } };
    const recorded = ledger.recordPage({ ingestRunId: run.ingestRunId,
      page: { pageNo: 1, pageSize: 100, totalSize: 1, hasMore: false, details: [detail] },
      evidence: { httpStatus: 200, headers: {}, body: JSON.stringify(detail), traceId: "identity-test", signatureVerified: true }, now });
    assert.notEqual(recorded.kind, "variant");
    if (recorded.kind === "variant") throw new Error("unexpected page variant");
    const entry = recorded.normalized[0]; assert.equal(entry?.kind, "created");
    if (entry?.kind !== "created") throw new Error("expected new source copy");
    return entry.entry.ledgerEntryId;
  };
  const firstEntry = credit(account.provider_account_key!);
  const firstMatch = reconciliation.reconcileEntry(firstEntry, now);
  assert.equal(firstMatch.kind, "auto_settled");
  if (firstMatch.kind !== "auto_settled") throw new Error("expected first settlement");
  const updated = await accounts.update(account.id, { revision: account.revision, name: account.name,
    enabled: true, code_payload: rebuild ? null : account.code_payload, environment: "PRODUCTION", app_id: "replacement-app",
    platform_public_key: platformPem }, keyAudit());
  const destination = rebuild ? await accounts.create({
    name: "Rebuilt wallet", app_id: account.app_id, code_payload: account.code_payload,
    private_key: privatePem, platform_public_key: platformPem,
  }, keyAudit()) : updated;
  const nextSite = rebuild ? siteFor(destination.id, "Second site") : site;
  const secondEntry = credit(destination.provider_account_key!);
  now = firstOrder.checkout.expiresAt + 601_000;
  orders.get(firstOrder.orderId);
  const secondOrder = createOrder("second", service.forSite(nextSite.clientId));
  return { directory, database, reconciliation, orders, firstOrder, firstEntry,
    firstMatch, secondOrder, secondEntry, now, siteId: site.clientId };
}

it("prevents a rebuilt account on another site from confirming the original payment again", async () => {
  await withCopies(f => {
    const page = f.reconciliation.manualLedgerPage({
      contextId: f.secondOrder.orderId, q: "", view: "all", limit: 20, position: null,
    });
    assert.deepEqual(page?.items, []);
    assert.equal(f.reconciliation.reconcileEntry(f.secondEntry, f.now).kind, "ignored");
    assert.throws(() => f.reconciliation.settleManually({
      financialOperationId: randomUUID(), actorId: "admin", orderId: f.secondOrder.orderId,
      ledgerEntryId: f.secondEntry, now: f.now,
    }), { code: "match_state_conflict" });
    assert.equal(f.database.read(db => Number(db.prepare("SELECT COUNT(*) n FROM outbox_events").get()!.n)), 1);
  }, true);
});

it("excludes settled source copies from manual discovery, sweeps and automatic confirmation; permits reuse only after reversal", async () => {
  await withCopies(f => {
    for (const view of ["recommended", "all"] as const) {
      const query = { q: "", view, limit: 20, position: null };
      for (const siteClientId of [undefined, f.siteId]) {
        const page = f.reconciliation.manualLedgerPage({ ...query, contextId: f.secondOrder.orderId,
          ...(siteClientId === undefined ? {} : { siteClientId }) });
        assert.ok(page);
        assert.ok(!page.items.some(item => item.record.ledger_entry_id === f.secondEntry));
      }
      const orders = f.reconciliation.manualOrderPage({ ...query, contextId: f.secondEntry });
      assert.deepEqual(orders?.items, []);
    }
    assert.deepEqual(f.reconciliation.reconcileEntry(f.secondEntry, f.now), { kind: "ignored", ledgerEntryId: f.secondEntry });
    assert.ok(!f.reconciliation.pendingLedgerPage(null, 20).ledgerEntryIds.includes(f.secondEntry));
    const input = { financialOperationId: randomUUID(), actorId: "admin", orderId: f.secondOrder.orderId,
      ledgerEntryId: f.secondEntry, now: f.now };
    for (let attempt = 0; attempt < 2; attempt++) assert.throws(() => f.reconciliation.settleManually(input),
      { code: "match_state_conflict" });
    assert.equal(f.orders.get(f.secondOrder.orderId).payment.status, "UNPAID");
    assert.equal(f.database.read(db => Number(db.prepare("SELECT COUNT(*) n FROM outbox_events").get()!.n)), 1);
    assert.equal(f.database.integrityCheck().ok, true);

    f.reconciliation.reverseSettlement({ financialOperationId: randomUUID(), paymentMatchId: f.firstMatch.paymentMatchId,
      actorId: "admin", reason: "Correct the original allocation", now: f.now });
    // The second order was created after the original slot and its cooldown.
    // A reversal allows explicit reassignment, not an in-window recommendation.
    const query = { contextId: f.secondOrder.orderId, q: "", limit: 20, position: null };
    assert.deepEqual(f.reconciliation.manualLedgerPage({ ...query, view: "recommended" })!.items, []);
    const copies = f.reconciliation.manualLedgerPage({ ...query, view: "all" })!.items;
    assert.equal(copies.length, 1);
    assert.equal(copies[0]!.record.external_event_id, "one-real-payment");
    assert.equal(copies[0]!.recommendation!.timeWindowOverlap, false);
    const settled = f.reconciliation.settleManually(input);
    assert.equal(settled.replayed, false);
    assert.equal(f.reconciliation.settleManually(input).replayed, true);
    assert.equal(f.orders.get(f.firstOrder.orderId).payment.status, "DISPUTED");
    assert.equal(f.orders.get(f.secondOrder.orderId).payment.status, "CONFIRMED");
    assert.equal(f.database.integrityCheck().ok, true);
  });
});

it("detects an existing double allocation created by the former source-local settlement check", async () => {
  await withCopies(f => {
    // Reproduce the old eligibility check only. Keep the real transaction,
    // accounting, outbox and audit writes so no unrelated corruption explains
    // the integrity violation.
    const legacy = new ReconciliationStore({ read: f.database.read.bind(f.database),
      write: operation => f.database.write(connection => operation(new Proxy(connection, {
        get(target, property) {
          if (property === "prepare") return (sql: string) => {
            if (sql.startsWith("SELECT 1 FROM ledger_entries AS entry") && sql.includes("identity_match")) return { get: () => undefined };
            return target.prepare(sql);
          };
          const value = Reflect.get(target, property, target) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      }))),
    });
    assert.equal(f.database.integrityCheck().ok, true);
    legacy.settleManually({ financialOperationId: randomUUID(), actorId: "admin", orderId: f.secondOrder.orderId,
      ledgerEntryId: f.secondEntry, now: f.now });
    const integrity = f.database.integrityCheck();
    assert.equal(integrity.ok, false);
    assert.equal(integrity.foreignKeyViolations, 0);
    assert.equal(integrity.domainViolations, 2);
  });
});

it("keeps distinct accounts, environments and unmapped historical sources isolated", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE ledger_entries(ledger_entry_id TEXT, provider_account_key TEXT, external_event_id TEXT);
      CREATE TABLE payment_matches(payment_match_id TEXT, ledger_entry_id TEXT, status TEXT);
      INSERT INTO ledger_entries VALUES ('old','old-provider','payment'), ('new','new-provider','payment'),
        ('other-account','other-provider','payment'), ('sandbox','sandbox-provider','payment'), ('unmapped','unmapped-provider','payment');
      INSERT INTO payment_matches VALUES ('match','old','SETTLED');`);
    assert.equal(hasSettledPaymentIdentity(db, "old"), true);
    assert.equal(hasSettledPaymentIdentity(db, "new"), false, "legacy sources are isolated by provider key");
    db.exec(`CREATE TABLE alipay_account_generations(provider_account_key TEXT PRIMARY KEY, account_id TEXT);
      CREATE TABLE provider_account_bindings(provider_account_key TEXT PRIMARY KEY, provider_endpoint TEXT);
      INSERT INTO alipay_account_generations VALUES ('old-provider','wallet'),('new-provider','wallet'),
        ('other-provider','another-wallet'),('sandbox-provider','wallet');
      INSERT INTO provider_account_bindings VALUES ('old-provider','https://openapi.alipay.com'),('new-provider','https://openapi.alipay.com'),
        ('other-provider','https://openapi.alipay.com'),('sandbox-provider','https://openapi-sandbox.dl.alipaydev.com');`);
    assert.equal(hasSettledPaymentIdentity(db, "new"), true);
    for (const id of ["other-account", "sandbox", "unmapped"]) assert.equal(hasSettledPaymentIdentity(db, id), false, id);
    db.exec(`ALTER TABLE provider_account_bindings ADD COLUMN external_account_id TEXT;
      UPDATE provider_account_bindings SET external_account_id = provider_account_key;
      CREATE TABLE collection_profiles(profile_id TEXT PRIMARY KEY, code_payload TEXT);
      CREATE TABLE collection_profile_provider_accounts(profile_id TEXT PRIMARY KEY, provider_account_key TEXT);
      INSERT INTO collection_profiles VALUES ('first','https://qr.alipay.com/common'),('second','http://qr.alipay.com/common?ref=1');
      INSERT INTO collection_profile_provider_accounts VALUES ('first','old-provider');`);
    assert.equal(hasSettledPaymentIdentity(db, "other-account"), false);
    db.exec("SAVEPOINT bind_code; INSERT INTO collection_profile_provider_accounts VALUES ('second','other-provider')");
    assert.equal(hasSettledPaymentIdentity(db, "other-account"), true);
    db.exec("ROLLBACK TO bind_code; RELEASE bind_code");
    assert.equal(hasSettledPaymentIdentity(db, "other-account"), false);
    assert.equal(hasSettledPaymentIdentity(db, "new"), true);

    db.exec("UPDATE payment_matches SET status='REVERSED'");
    assert.equal(hasSettledPaymentIdentity(db, "new"), false);

    db.exec(`CREATE TABLE archived_ledger_keys(
      provider_account_key TEXT, ledger_entry_id TEXT, archive_id TEXT, external_event_digest BLOB,
      semantic_fingerprint TEXT, payment_settled INTEGER
    );
    INSERT INTO archived_ledger_keys(provider_account_key) VALUES ('other-provider'), ('sandbox-provider')`);
    const page = () => ledgerPageSources(db, "new-provider");
    assert.equal(page().archives, null);
    assert.deepEqual(JSON.parse(page().siblings!), ["old-provider"]);
    db.exec("SAVEPOINT history; INSERT INTO collection_profile_provider_accounts VALUES ('second','other-provider')");
    assert.deepEqual(JSON.parse(page().archives!), ["other-provider"]);
    assert.deepEqual(JSON.parse(page().siblings!).sort(), ["old-provider", "other-provider"]);
    db.exec("ROLLBACK TO history; RELEASE history");
    assert.equal(page().archives, null);
    assert.deepEqual(JSON.parse(page().siblings!), ["old-provider"]);
  } finally { db.close(); }
});

it("does not reuse a rolled-back schema when deciding whether to verify the merchant event", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const version = () => db.prepare("PRAGMA main.schema_version").get()!.schema_version;
    db.exec("SAVEPOINT trial; CREATE TABLE scratch (id TEXT)");
    const tentative = version();
    assert.equal(requiresNativeEventLog(db), false);
    db.exec("ROLLBACK TO trial; CREATE TABLE native_event_log (event_id TEXT)");
    assert.equal(version(), tentative);
    assert.equal(requiresNativeEventLog(db), true);
    db.exec("ROLLBACK TO trial; RELEASE trial; CREATE TABLE other (id TEXT)");
    assert.equal(version(), tentative);
    assert.equal(requiresNativeEventLog(db), false);
  } finally { db.close(); }
});
