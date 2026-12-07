// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { assertIsolation, loadImageModules, seedBusinessData, growObservationHistory, captureSnapshot, verifyBusinessData, advanceBusinessData, verifyHttpIdentity } from "../scripts/validation/upgrade-fixture.mjs";
import { createApp } from "../src/http/app.ts";
import { EpayStore } from "../src/epay/store.ts";

describe("isolated cross-version business fixture", () => {
  it("refuses missing isolation and non-Linux command execution before accessing a volume", () => {
    assert.throws(() => assertIsolation({}, "linux"), /explicit_isolation_required/);
    assert.throws(() => assertIsolation({ PERPAY_UPGRADE_ISOLATED: "1" }, "win32"), /linux_container_required/);
    assert.throws(() => assertIsolation({ PERPAY_UPGRADE_ISOLATED: "1", PERPAY_UPGRADE_RUN_ID: "upgrade-test-20261105", PERPAY_DATA_DIR: "./data" }, "linux"), /isolated_volume_paths_required/);
  });

  it("seeds real services, preserves secret capabilities across reopen, and detects changed historical business rows", async () => {
    const directory = mkdtempSync(join(tmpdir(), "perpay-upgrade-fixture-"));
    const m = await loadImageModules(fileURLToPath(new URL("../src/", import.meta.url)), ".ts");
    const config = m.loadConfig({ PERPAY_MASTER_KEY: "42".repeat(32), PERPAY_DATA_DIR: join(directory, "data"), PERPAY_BACKUP_DIR: join(directory, "backups"), PERPAY_PUBLIC_URL: "http://127.0.0.1:6190" });
    let database;
    try {
      database = await m.AppDatabase.open(config.databasePath, { masterKey: config.masterKey });
      const seeded = await seedBusinessData({ modules: m, database, config });
      const history = growObservationHistory({ modules: m, database, providerAccountKey: seeded.providerAccountKey, count: 201 });
      assert.equal(history.count, 208);
      const baseline = captureSnapshot(database, seeded.fixture, m.APP_VERSION);
      const serialized = JSON.stringify(baseline);
      for (const secret of [seeded.fixture.adminPassword, seeded.fixture.apiSecret, seeded.fixture.webhookSecret,
        ...Object.values(seeded.fixture.orders).map(order => order.checkoutToken)]) assert.equal(serialized.includes(secret), false);
      assert.ok(baseline.audit.length > 0);
      assert.equal(baseline.tables.payment_orders.rows.length, 2);
      assert.equal(baseline.schemaVersion, m.DATABASE_COMPATIBILITY.maximum);
      assert.ok(baseline.tables.epay_sites.rows.length > 0);
      assert.ok(baseline.tables.epay_credentials.columns.includes("ciphertext"));
      assert.ok(baseline.tables.epay_orders.columns.includes("protocol"));
      assert.ok(baseline.tables.webhook_attempts.columns.includes("request_method"));
      database.close();
      database = await m.AppDatabase.open(config.databasePath, { masterKey: config.masterKey });
      const verified = await verifyBusinessData({ modules: m, database, config, fixture: seeded.fixture, baseline, expectedSchema: m.DATABASE_COMPATIBILITY.maximum });
      assert.equal(verified.originalCredentialsVerified, true);
      assert.equal(verified.originalCheckoutTokensVerified, true);
      const legacySnapshot = { ...baseline };
      delete legacySnapshot.observationHistory;
      await verifyBusinessData({ modules: m, database, config, fixture: seeded.fixture, baseline: legacySnapshot, expectedSchema: m.DATABASE_COMPATIBILITY.maximum });
      const changedEpayIdentity = structuredClone(baseline);
      changedEpayIdentity.tables.epay_sites.rows[0].digest = "0".repeat(64);
      await assert.rejects(verifyBusinessData({ modules: m, database, config, fixture: seeded.fixture, baseline: changedEpayIdentity,
        expectedSchema: m.DATABASE_COMPATIBILITY.maximum }), /preserved_row_changed:epay_sites/);
      const changedHistory = { ...baseline, observationHistory: { ...baseline.observationHistory, sha256: "0".repeat(64) } };
      await assert.rejects(verifyBusinessData({ modules: m, database, config, fixture: seeded.fixture, baseline: changedHistory, expectedSchema: m.DATABASE_COMPATIBILITY.maximum }), /historical_observations_changed/);
      const advanced = await advanceBusinessData({ modules: m, database, config, fixture: seeded.fixture });
      assert.notEqual(advanced.orders.upgraded.orderId, seeded.fixture.orders.paid.orderId);
      const upgraded = captureSnapshot(database, advanced, m.APP_VERSION);
      assert.equal(upgraded.tables.payment_orders.rows.length, 3);
      assert.ok(upgraded.audit.length > baseline.audit.length);
      await verifyBusinessData({ modules: m, database, config, fixture: advanced, baseline: upgraded, expectedSchema: m.DATABASE_COMPATIBILITY.maximum });
      const settingsStore = new m.RuntimeSettingsStore(database, config.masterKey), sites = settingsStore.siteStore();
      const settings = new m.RuntimeSettingsService({ store: settingsStore });
      const identity = new m.IdentityService(database); await identity.initialize();
      const orders = new m.OrderService(database, () => settings.instanceSnapshot(), undefined, sites, seeded.siteId,
        { accounts: () => settingsStore.accountStore().snapshots() });
      const app = createApp({ config, database, identity, settings, sites, orders, startedAt: new Date(),
        accountHealth: () => ({ state: "stopped", lastSuccessAt: null, lastErrorCode: "isolated_no_provider", collectionReady: false }) });
      const httpVerified = await verifyHttpIdentity({ modules: m, config, fixture: advanced, request: (url, options) => app.request(url, options) });
      assert.equal(httpVerified.orders.length, 3);
      assert.deepEqual(httpVerified.orders.map(order => order.idempotentReplayStatus), [200, 200, 200]);
      assert.equal(httpVerified.orders.find(order => order.kind === "paid").checkoutHttpStatus, 200);
      assert.equal(httpVerified.orders.find(order => order.kind === "open").checkoutHttpStatus, 503);
      const invalidCheckout = await app.request("http://127.0.0.1:6190/api/public/v1/checkouts/" + "A".repeat(43));
      assert.equal(invalidCheckout.status, 404, "provider unavailability must not mask an invalid capability");
      const site = sites.get(seeded.siteId);
      sites.update(site.clientId, { revision: site.revision, configuration: { ...site.configuration, name: "Intentional changed fixture" } }, { actorId: "admin" });
      await assert.rejects(verifyBusinessData({ modules: m, database, config, fixture: seeded.fixture, baseline, expectedSchema: m.DATABASE_COMPATIBILITY.maximum }), /preserved_row_changed:sites/);
    } finally {
      database?.close();
      assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
      assert.match(directory, /perpay-upgrade-fixture-/);
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("accepts one audited default initialization and preserves its credentials and the historical audit prefix", async t => {
    const directory = mkdtempSync(join(tmpdir(), "perpay-upgrade-fixture-"));
    const m = await loadImageModules(fileURLToPath(new URL("../src/", import.meta.url)), ".ts");
    const config = m.loadConfig({ PERPAY_MASTER_KEY: "43".repeat(32), PERPAY_DATA_DIR: join(directory, "data"), PERPAY_BACKUP_DIR: join(directory, "backups"), PERPAY_PUBLIC_URL: "http://127.0.0.1:6190" });
    let database;
    try {
      database = await m.AppDatabase.open(config.databasePath, { masterKey: config.masterKey });
      const deferredDefaults = t.mock.method(EpayStore.prototype, "initializeSite", () => undefined);
      const seeded = await seedBusinessData({ modules: m, database, config });
      const baseline = captureSnapshot(database, seeded.fixture, m.APP_VERSION);
      assert.equal(baseline.tables.epay_credentials.rows.length, 0);
      deferredDefaults.mock.restore();
      const verify = snapshot => verifyBusinessData({ modules: m, database, config, fixture: seeded.fixture,
        baseline: snapshot, expectedSchema: m.DATABASE_COMPATIBILITY.maximum });
      const verified = await verify(baseline);
      const initialized = captureSnapshot(database, seeded.fixture, m.APP_VERSION);
      assert.equal(verified.initializedEpaySites, initialized.tables.epay_sites.rows.length);
      assert.equal(initialized.tables.epay_credentials.rows.length, initialized.tables.epay_sites.rows.length * 3);
      assert.equal(initialized.audit.length - baseline.audit.length, initialized.tables.epay_sites.rows.length * 4);
      await verify(baseline);
      await verify(initialized);
      assert.deepEqual(captureSnapshot(database, seeded.fixture, m.APP_VERSION), initialized);
      const legacySnapshot = { ...baseline, schemaVersion: 40, tables: { ...baseline.tables } };
      for (const table of ["epay_sites", "epay_credentials", "epay_orders"]) delete legacySnapshot.tables[table];
      await verify(legacySnapshot);
      const epay = new m.RuntimeSettingsStore(database, config.masterKey).epayStore();
      const current = epay.get(seeded.siteId);
      epay.update(seeded.siteId, { revision: current.revision, v1_enabled: false, v2_enabled: true }, { actorId: "admin" });
      await assert.rejects(verify(baseline), /preserved_row_changed:epay_sites/);
    } finally {
      database?.close();
      assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
      assert.match(directory, /perpay-upgrade-fixture-/);
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("verifies v52-to-v53 snapshots with dropped raw payload columns and removed checkout_show_qr_tools", async () => {
    const { createHash } = await import("node:crypto");
    const canonical = value => {
      if (typeof value === "bigint") return { integer: value.toString() };
      if (value instanceof Uint8Array) return { bytes: Buffer.from(value).toString("hex") };
      if (Array.isArray(value)) return value.map(canonical);
      if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
      return value;
    };
    const hashRow = row => createHash("sha256").update(JSON.stringify(canonical(row))).digest("hex");
    const directory = mkdtempSync(join(tmpdir(), "perpay-upgrade-fixture-"));
    const m = await loadImageModules(fileURLToPath(new URL("../src/", import.meta.url)), ".ts");
    const config = m.loadConfig({ PERPAY_MASTER_KEY: "44".repeat(32), PERPAY_DATA_DIR: join(directory, "data"), PERPAY_BACKUP_DIR: join(directory, "backups"), PERPAY_PUBLIC_URL: "http://127.0.0.1:6190" });
    let database;
    try {
      database = await m.AppDatabase.open(config.databasePath, { masterKey: config.masterKey });
      const seeded = await seedBusinessData({ modules: m, database, config });
      const v52Baseline = structuredClone(captureSnapshot(database, seeded.fixture, "1.1.0"));
      v52Baseline.schemaVersion = 52;
      v52Baseline.tables.provider_raw_pages.columns.push("headers_json", "raw_body", "raw_body_reference");
      v52Baseline.tables.provider_raw_events.columns.push("raw_payload", "raw_payload_reference");
      const siteRow = database.read(db => db.prepare("SELECT * FROM sites WHERE client_id = ?").get(seeded.siteId));
      const parsedConfig = JSON.parse(siteRow.configuration);
      parsedConfig.policy.display.checkout_show_qr_tools = true;
      v52Baseline.tables.sites.rows[0].digest = hashRow({ ...siteRow, configuration: JSON.stringify(parsedConfig) });
      const withoutInspect = { ...m, inspectAuditContexts: undefined };
      const verified = await verifyBusinessData({
        modules: withoutInspect, database, config, fixture: seeded.fixture,
        baseline: v52Baseline, expectedSchema: m.DATABASE_COMPATIBILITY.maximum,
      });
      assert.equal(verified.ok, true);

      // Unexpected non-v53 column removal must still fail.
      const unexpectedDrop = structuredClone(v52Baseline);
      unexpectedDrop.tables.payment_orders.columns.push("unexpected_missing_col");
      await assert.rejects(verifyBusinessData({
        modules: m, database, config, fixture: seeded.fixture,
        baseline: unexpectedDrop, expectedSchema: m.DATABASE_COMPATIBILITY.maximum,
      }), /preserved_column_missing:payment_orders/);

      // Tampering with site name must still fail even across v52 -> v53.
      const tamperedSite = structuredClone(v52Baseline);
      parsedConfig.name = "Tampered Name";
      tamperedSite.tables.sites.rows[0].digest = hashRow({ ...siteRow, configuration: JSON.stringify(parsedConfig) });
      await assert.rejects(verifyBusinessData({
        modules: m, database, config, fixture: seeded.fixture,
        baseline: tamperedSite, expectedSchema: m.DATABASE_COMPATIBILITY.maximum,
      }), /preserved_row_changed:sites/);
    } finally {
      database?.close();
      assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
      assert.match(directory, /perpay-upgrade-fixture-/);
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
