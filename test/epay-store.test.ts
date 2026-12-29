// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { randomUUID, sign, verify } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { assertDatabaseIntegrity } from "../src/database/database.ts";
import { EpayStore, insertEpayOrder } from "../src/epay/store.ts";
import { LedgerStore } from "../src/ledger/store.ts";
import { ReconciliationStore } from "../src/reconciliation/store.ts";
import { recordLedgerEntry } from "./reconciliation-http-fixture.ts";
import { createSitePaymentFixture } from "./site-payment-fixture.ts";

const audit = { actorId: "admin" };

test("epay merchant identity survives public ID changes and website deletion", async () => {
  const f = await createSitePaymentFixture();
  try {
    const store = f.settings.epayStore()!;
    assert.ok(store.get("default").pid);
    const site = f.createSite("接入网站");
    const initial = store.get(site.clientId);
    assert.match(initial.pid, /^[1-9]\d*$/);
    assert.equal(initial.revision, 1);
    assert.equal(initial.v1Enabled, true);
    assert.equal(initial.v2Enabled, true);
    assert.equal(initial.v1KeyVersion, 1);
    assert.equal(initial.merchantKeyVersion, 1);
    assert.equal(initial.platformKeyVersion, 1);
    assert.ok(initial.merchantPublicKey);
    const renamed = f.sites.changeClientId(site.clientId, { operation_id: randomUUID(), revision: site.revision, client_id: "renamed-shop" }, audit);
    assert.equal(store.get(site.clientId).pid, initial.pid);
    assert.equal(store.get(site.clientId).clientId, "renamed-shop");
    f.sites.delete(site.clientId, renamed.revision, audit);
    assert.equal(store.credential(initial.pid), null);
    const next = f.createSite("下一个网站");
    assert.notEqual(store.get(next.clientId).pid, initial.pid);
    assert.equal(f.database.read(db => db.prepare("SELECT site_id FROM epay_sites WHERE pid = ?").get(initial.pid)?.site_id), site.clientId);
    assert.equal(f.database.integrityCheck().ok, true);
  } finally { f.close(); }
});

test("epay key material is encrypted, versioned, auditable and reloadable", async () => {
  const f = await createSitePaymentFixture();
  try {
    const store = f.settings.epayStore()!;
    const site = f.createSite("密钥网站");
    const configured = store.get(site.clientId);
    const credential = store.credential(configured.pid, { protocol: "epay_v2", forCreation: true })!;
    assert.match(credential.v1Key!, /^[a-f0-9]{32}$/);
    assert.equal(credential.merchantKeyVersion, 1);
    assert.equal(credential.platformKeyVersion, 1);
    const message = Buffer.from("key directions stay independent");
    const signature = sign("RSA-SHA256", message, credential.merchantPrivateKey!);
    assert.equal(verify("RSA-SHA256", message, credential.merchantPublicKey!, signature), true);
    assert.equal(verify("RSA-SHA256", message, credential.platformPublicKey!, signature), false);
    const encrypted = f.database.read(db => db.prepare("SELECT ciphertext FROM epay_credentials WHERE site_id = ?").all(site.clientId));
    assert.equal(encrypted.length, 3);
    for (const row of encrypted) {
      const text = Buffer.from(row.ciphertext as Uint8Array).toString();
      assert.ok(!text.includes("PRIVATE KEY"));
      assert.notEqual(text, credential.v1Key);
    }
    const reloaded = new EpayStore(f.database, f.config.masterKey);
    assert.equal(reloaded.reveal(site.clientId, "v2_merchant", audit).secret, credential.merchantPrivateKey);
    assert.throws(() => new EpayStore(f.database, Buffer.alloc(32, 99)).credential(configured.pid), /could not be decrypted/);
    assert.throws(() => store.update(site.clientId, { revision: 0, v1_enabled: false, v2_enabled: false }, audit), { code: "epay_revision_conflict" });
    const rotated = store.rotate(site.clientId, "v1_key", configured.revision, audit);
    assert.equal(rotated.configuration.v1KeyVersion, 2);
    assert.notEqual(rotated.credentials.v1Key, credential.v1Key);
    assert.notEqual(rotated.credentials.v1KeyId, credential.v1KeyId);
    assert.equal(f.database.read(db => db.prepare("SELECT retired_at FROM epay_credentials WHERE credential_id = ?").get(credential.v1KeyId!)?.retired_at) !== null, true);
    const disabled = store.update(site.clientId, { revision: rotated.configuration.revision, v1_enabled: false, v2_enabled: false }, audit);
    assert.equal(store.credential(disabled.pid, { protocol: "epay_v1", forCreation: true }), null);
    assert.ok(store.credential(disabled.pid, { protocol: "epay_v1" }));
    const logs = JSON.stringify(f.database.read(db => db.prepare("SELECT details_json FROM audit_events WHERE subject_id = ?").all(site.clientId)));
    assert.ok(!logs.includes(credential.v1Key!));
    assert.ok(!logs.includes("PRIVATE KEY"));
    assert.equal(f.database.integrityCheck().ok, true);
  } finally { f.close(); }
});

test("complete native and epay exports validate one versioned snapshot and audit atomically", async () => {
  const f = await createSitePaymentFixture();
  try {
    const store = f.settings.epayStore()!;
    let site = f.createSite("导出网站");
    const api = f.sites.rotateSecret(site.clientId, "api_secret", site.revision, audit);
    const webhook = f.sites.rotateSecret(site.clientId, "webhook_secret", api.site.revision, audit);
    site = webhook.site;
    const initial = store.get(site.clientId);
    const native = store.exportConfiguration(site.clientId, { protocol: "native", siteRevision: site.revision, epayRevision: initial.revision }, audit);
    assert.equal(native.apiSecret, api.secret);
    assert.equal(native.webhookSecret, webhook.secret);
    const config = store.update(site.clientId, { revision: initial.revision, v1_enabled: false, v2_enabled: true }, audit);
    const input = { protocol: "epay_v2" as const, siteRevision: site.revision, epayRevision: config.revision };
    const exported = store.exportConfiguration(site.clientId, input, audit);
    assert.equal(store.exportConfiguration(site.clientId, input, audit).credentials!.merchantPrivateKey, exported.credentials!.merchantPrivateKey);
    assert.throws(() => store.exportConfiguration(site.clientId, { ...input, siteRevision: site.revision - 1 }, audit), { code: "site_revision_conflict" });
    assert.throws(() => store.exportConfiguration(site.clientId, { ...input, epayRevision: 0 }, audit), { code: "epay_revision_conflict" });
    const before = f.database.read(db => db.prepare("SELECT count(*) AS count FROM audit_events").get()!.count);
    f.database.read(db => db.exec("CREATE TEMP TRIGGER reject_epay_export BEFORE INSERT ON audit_events WHEN NEW.action = 'epay.configuration_exported' BEGIN SELECT RAISE(ABORT, 'export audit failed'); END"));
    assert.throws(() => store.exportConfiguration(site.clientId, input, audit), /export audit failed/);
    assert.equal(f.database.read(db => db.prepare("SELECT count(*) AS count FROM audit_events").get()!.count), before);
  } finally { f.close(); }
});

test("failed epay credential rotation preserves configuration and existing secrets", async () => {
  const f = await createSitePaymentFixture();
  try {
    const store = f.settings.epayStore()!;
    const site = f.createSite("回滚网站");
    const before = store.credentialsForSite(site.clientId)!;
    f.database.read(db => db.exec("CREATE TEMP TRIGGER reject_epay_key BEFORE INSERT ON audit_events WHEN NEW.action = 'epay.secret_rotated' BEGIN SELECT RAISE(ABORT, 'key audit failed'); END"));
    assert.throws(() => store.rotate(site.clientId, "v1_key", before.revision, audit), /key audit failed/);
    assert.deepEqual(store.credentialsForSite(site.clientId), before);
    assert.equal(f.database.read(db => db.prepare("SELECT count(*) AS count FROM epay_credentials WHERE site_id = ?").get(site.clientId)!.count), 3n);
  } finally { f.close(); }
});

test("ignored EasyPay key and revision writes cannot leave a partial site or a success audit", async () => {
  const f = await createSitePaymentFixture();
  try {
    const store = f.settings.epayStore()!;
    const site = f.createSite("易支付事务");
    const before = store.credentialsForSite(site.clientId)!;
    const counts = () => f.database.read(db => db.prepare(`
      SELECT (SELECT count(*) FROM sites) AS sites,
             (SELECT count(*) FROM epay_credentials) AS credentials,
             (SELECT count(*) FROM audit_events) AS audits
    `).get());
    const initial = counts();
    for (const action of ["INSERT ON epay_credentials", "UPDATE ON epay_sites"]) {
      f.database.write(db => db.exec(`CREATE TEMP TRIGGER skip_epay BEFORE ${action} BEGIN SELECT RAISE(IGNORE); END`));
      assert.throws(() => store.rotate(site.clientId, "v1_key", before.revision, audit), /epay/i);
      assert.throws(() => f.createSite("中断初始化"), /epay/i);
      assert.deepEqual(store.credentialsForSite(site.clientId), before);
      assert.deepEqual(counts(), initial);
      f.database.write(db => db.exec("DROP TRIGGER temp.skip_epay"));
    }
    const rotated = store.rotate(site.clientId, "v1_key", before.revision, audit);
    assert.equal(rotated.configuration.revision, before.revision + 1);
    assert.equal(rotated.configuration.v1KeyVersion, before.v1KeyVersion + 1);
  } finally { f.close(); }
});

test("compatibility metadata commits with the core order and is preserved in verified backups", async () => {
  const f = await createSitePaymentFixture();
  try {
    const store = f.settings.epayStore()!;
    const site = f.createSite("订单网站");
    const config = store.get(site.clientId);
    const request = { idempotency_key: "epay-order-one", merchant_order_no: "USR1NOabc123", amount_cents: 1000, product_name: "商品" };
    const metadata = { siteId: site.clientId, protocol: "epay_v1" as const, configurationRevision: config.revision,
      requestFingerprint: "a".repeat(64), param: "0", returnUrl: null };
    const created = f.orders.forSite(site.clientId).create(request, undefined, metadata);
    const stored = store.order(created.order.orderId)!;
    assert.equal(stored.param, "0");
    assert.equal(stored.pid, config.pid);
    assert.match(stored.tradeNo, /^[1-9]\d*$/);
    assert.equal(store.findOrder(site.clientId, { outTradeNo: request.merchant_order_no })!.orderId, created.order.orderId);
    assert.equal(store.findOrder(site.clientId, { tradeNo: stored.tradeNo, outTradeNo: "ignored" })!.orderId, created.order.orderId);
    assert.equal(store.findOrder("default", { tradeNo: stored.tradeNo }), null);
    const sameNumber = f.orders.forSite("default").create({ ...request, amount_cents: 2400 }, undefined, {
      ...metadata, siteId: "default", configurationRevision: store.get("default").revision,
    });
    const lookup = { outTradeNo: request.merchant_order_no };
    assert.equal(store.findOrder("default", lookup)?.orderId, sameNumber.order.orderId);
    assert.equal(store.findOrder(site.clientId, lookup)?.orderId, created.order.orderId);
    assert.equal(store.findOrder(site.clientId, { ...lookup, tradeNo: "00" }), null);
    assert.equal(store.stats(site.clientId).total, 1);
    assert.equal(store.orders(site.clientId).length, 1);
    assert.equal(f.orders.forSite(site.clientId).create(request, undefined, metadata).created, false);
    assert.throws(() => f.orders.forSite(site.clientId).create(request, undefined, { ...metadata, param: "changed", requestFingerprint: "b".repeat(64) }), { code: "idempotency_conflict" });
    assert.throws(() => f.database.write(db => insertEpayOrder(db, { ...metadata, orderId: created.order.orderId, createdAt: stored.createdAt })), /uncommitted order/);
    const before = f.database.read(db => db.prepare("SELECT count(*) AS count FROM payment_orders").get()!.count);
    f.database.read(db => db.exec("CREATE TEMP TRIGGER fail_epay_order AFTER INSERT ON epay_orders BEGIN SELECT RAISE(ABORT, 'metadata failed'); END"));
    assert.throws(() => f.orders.forSite(site.clientId).create({ ...request, idempotency_key: "second", merchant_order_no: "USR2NOabc123" }, undefined, metadata), /metadata failed/);
    assert.equal(f.database.read(db => db.prepare("SELECT count(*) AS count FROM payment_orders").get()!.count), before);
    f.database.read(db => db.exec("DROP TRIGGER fail_epay_order"));
    f.database.write(db => db.exec("CREATE TEMP TRIGGER ignore_epay BEFORE INSERT ON epay_orders BEGIN SELECT RAISE(IGNORE); END"));
    const retry = { ...request, idempotency_key: "retry", merchant_order_no: "retry", amount_cents: 1234 };
    const create = () => f.orders.forSite(site.clientId).create(retry, undefined, metadata);
    assert.throws(create, /epay/i);
    assert.equal(f.database.read(db => db.prepare("SELECT count(*) AS count FROM payment_orders").get()!.count), before);
    f.database.write(db => db.exec("DROP TRIGGER temp.ignore_epay"));
    const recovered = create();
    assert.ok(recovered.created);
    assert.equal(store.order(recovered.order.orderId)?.pid, config.pid);
    assert.equal(create().created, false);
    assert.equal(f.database.integrityCheck().ok, true);
    const path = join(f.config.backupDir, "epay-verified.sqlite3");
    await f.database.backup(path);
    const backup = new DatabaseSync(path, { readOnly: true, enableForeignKeyConstraints: true, readBigInts: true });
    try {
      assertDatabaseIntegrity(backup, "epay backup");
      assert.equal(backup.prepare("SELECT param FROM epay_orders WHERE order_id = ?").get(created.order.orderId)!.param, "0");
      assert.equal(backup.prepare("SELECT count(*) AS count FROM epay_credentials WHERE site_id = ?").get(site.clientId)!.count, 3n);
    } finally { backup.close(); }
  } finally { f.close(); }
});

test("paginates sparse EasyPay statuses by trade number on tied dates and excludes native payments", () => {
  const db = new DatabaseSync(":memory:", { readBigInts: true });
  try {
    db.exec(`
      CREATE TABLE payment_orders (order_id TEXT PRIMARY KEY, api_client_id TEXT, payment_status TEXT);
      WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM ids WHERE n < 601)
      INSERT INTO payment_orders
        SELECT 'order-' || n, 'default', CASE WHEN n IN (5, 28, 601) THEN 'CONFIRMED' ELSE 'UNPAID' END FROM ids;
      CREATE TABLE epay_orders AS
        SELECT rowid trade_no, order_id, api_client_id site_id, 1 pid, 'epay_v1' protocol,
               NULL param, '' request_fingerprint, NULL return_url, 1234 created_at
        FROM payment_orders WHERE rowid <= 600;
    `);
    const store = new EpayStore({
      read: fn => fn(db), write: () => assert.fail("read only"), instanceId: () => randomUUID(),
    }, new Uint8Array(32));
    const page = (status: 0 | 1, offset: number) =>
      store.orders("default", { status, offset, limit: 1 }).map(order => order.tradeNo);
    assert.deepEqual(page(1, 0), ["28"]);
    assert.deepEqual(page(1, 1), ["5"]);
    assert.deepEqual(page(1, 2), []);
    db.exec("UPDATE payment_orders SET payment_status = CASE rowid WHEN 1 THEN 'DISPUTED' WHEN 3 THEN 'UNPAID' ELSE 'CONFIRMED' END");
    assert.deepEqual(page(0, 0), ["3"]);
    assert.deepEqual(page(0, 1), ["1"]);
    assert.deepEqual(page(0, 2), []);
  } finally { db.close(); }
});

test("payment confirmation time follows the active settlement through checkout closure and reassignment", async () => {
  const f = await createSitePaymentFixture();
  try {
    const store = f.settings.epayStore()!;
    const site = f.createSite("确认时间网站");
    const configuration = store.get(site.clientId);
    const orders = f.orders.forSite(site.clientId);
    const reconciliation = new ReconciliationStore(f.database);
    const ledger = new LedgerStore(f.database);
    const providerTime = (time: number) => new Date(time + 8 * 3_600_000).toISOString().slice(0, 19).replace("T", " ");
    const createOrder = (suffix: string) => orders.create({
      idempotency_key: suffix, merchant_order_no: suffix, amount_cents: 1000, product_name: "确认时间商品",
    }, undefined, {
      siteId: site.clientId, protocol: "epay_v1", configurationRevision: configuration.revision,
      requestFingerprint: "a".repeat(64), param: null, returnUrl: null,
    }).order;
    assert.equal(store.paymentConfirmedAt(randomUUID()), null);
    for (const mode of ["automatic", "manual"] as const) {
      const order = createOrder(`confirmation-${mode}`);
      assert.equal(store.paymentConfirmedAt(order.orderId), null);
      const recordedAt = order.createdAt + 2000;
      const entry = recordLedgerEntry(ledger, {
        start: providerTime(order.createdAt - 60000), end: providerTime(order.createdAt + 60000),
      }, `confirmation-${mode}`, order.payableAmountCents, order.createdAt + 1000, recordedAt,
      "CREDIT", f.snapshot.activeProviderAccountKey!);
      const confirmedAt = recordedAt + 1000;
      let paymentMatchId: string;
      if (mode === "automatic") {
        const result = reconciliation.reconcileEntry(entry.ledgerEntryId, confirmedAt);
        assert.equal(result.kind, "auto_settled");
        if (result.kind !== "auto_settled") throw new Error("fixture payment was not settled");
        paymentMatchId = result.paymentMatchId;
      } else {
        const result = reconciliation.settleManually({
          financialOperationId: randomUUID(), orderId: order.orderId, ledgerEntryId: entry.ledgerEntryId,
          actorId: "admin", now: confirmedAt,
        });
        paymentMatchId = result.paymentMatch.paymentMatchId;
      }
      assert.equal(store.paymentConfirmedAt(order.orderId), confirmedAt);
      f.setNow(confirmedAt + 5000);
      const stillOpen = orders.close(order.orderId);
      assert.equal(stillOpen.checkout.status, "OPEN");
      f.setNow(order.checkout.expiresAt + 1000);
      const expired = orders.get(order.orderId);
      assert.equal(expired.checkout.status, "EXPIRED");
      assert.ok(expired.updatedAt > confirmedAt);
      assert.equal(new EpayStore(f.database, f.config.masterKey).paymentConfirmedAt(order.orderId), confirmedAt);
      reconciliation.reverseSettlement({
        financialOperationId: randomUUID(), paymentMatchId, actorId: "admin", reason: "更正款项归属",
        now: f.now() + 1000,
      });
      assert.equal(store.paymentConfirmedAt(order.orderId), null);
      f.setNow(f.now() + 2000);
      const corrected = createOrder(`confirmation-${mode}-corrected`);
      const correctedAt = f.now() + 1000;
      reconciliation.settleManually({
        financialOperationId: randomUUID(), orderId: corrected.orderId, ledgerEntryId: entry.ledgerEntryId,
        actorId: "admin", reason: "确认至正确订单", now: correctedAt,
      });
      assert.equal(store.paymentConfirmedAt(order.orderId), null);
      assert.equal(store.paymentConfirmedAt(corrected.orderId), correctedAt);
      f.setNow(correctedAt + 1000);
    }
    assert.equal(f.database.integrityCheck().ok, true);
  } finally { f.close(); }
});
