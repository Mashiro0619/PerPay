import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, it } from "node:test";

import { AlipayAccountService, AlipayAccountStore } from "../src/alipay-accounts/index.ts";
import { serializeAuditContext } from "../src/audit/context.ts";
import { queryAuditEvents } from "../src/audit/query.ts";
import { createAsyncBackupHealthProvider } from "../src/backup/health.ts";
import {
  deleteLocalBackupArtifact,
  inspectLocalBackup,
  listLocalBackupArtifacts,
  pruneLocalBackups,
} from "../src/backup/repository.ts";
import { inspectBackupHealth, runBackupCommand } from "../src/backup/runner.ts";
import { AppDatabase } from "../src/database/database.ts";
import { archiveIdentityDigest, findArchivedOrderForRequest, legacyOrderDigests } from "../src/database/archived-keys.ts";
import {
  clearStaleMaintenanceLock,
  createOperationalBackup,
  publicationLockPath,
  restoreMigrationBackup,
  restoreOperationalBackup,
  runMaintenanceCommand,
} from "../src/database/maintenance.ts";
import { acquireDatabaseMaintenanceLock } from "../src/database/maintenance-lock.ts";
import { createApp } from "../src/http/app.ts";
import { disableAdministratorAllowlist } from "../src/identity/allowlist-recovery.ts";
import { IdentityService } from "../src/identity/service.ts";
import { createIpPolicy } from "../src/infrastructure/network/ip-policy.ts";
import { normalizeProviderIdentity, semanticFingerprint } from "../src/ledger/model.ts";
import { LedgerStore } from "../src/ledger/store.ts";
import { PRODUCTION_PROVIDER_ENDPOINT } from "../src/settings/model.ts";
import { WebhookStore } from "../src/notifications/store.ts";
import { collectionCandidates } from "../src/orders/account-allocation.ts";
import { digestIdempotencyKey } from "../src/orders/model.ts";
import { OrderService } from "../src/orders/service.ts";
import { ReconciliationStore } from "../src/reconciliation/store.ts";
import { RuntimeController } from "../src/runtime/controller.ts";
import { signFixtureRequest } from "./native-requests.ts";
import { RuntimeSecretCipher } from "../src/settings/crypto.ts";
import { ensureRuntimeMasterKeyGuard } from "../src/settings/master-key-guard.ts";
import { RuntimeSettingsStore } from "../src/settings/store.ts";
import { keyAudit, keyMaster, platformPem, privatePem } from "./application-key-fixture.ts";
import { HTTP_TEST_ADMIN_PASSWORD } from "./http-fixture.ts";
import { createSitePaymentFixture } from "./site-payment-fixture.ts";
import { advanceV1Fixture, createV1Database } from "./v1-schema-fixture.ts";

const directories: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  directories.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of directories.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function shanghaiTime(ms: number): string {
  return new Date(ms + 8 * 3_600_000).toISOString().slice(0, 19).replace("T", " ");
}

describe("pre-release audit regressions", () => {
  it("preserves archived order & ledger keys across v52 -> v54 -> v55 upgrade and blocks duplicate orders and duplicate settlements", async () => {
    const dir = tempDir("perpay-reg-archive-upgrade-");
    const dbPath = join(dir, "perpay.sqlite3");
    const legacy = createV1Database(dbPath, { schemaVersion: 52 });
    const now = Date.now();
    const clientId = `site_${randomUUID()}`;
    const legacyAccountId = `alipay_${randomUUID()}`;
    const gen1ProviderKey = `alipay-account:${randomUUID()}`;
    const archivedIdemKey = "archived-idem-key-001";
    const archivedMerchantOrderNo = "ARCHIVED-ORD-001";
    const archivedExternalId = "archived-alipay-log-001";
    const archiveId = randomUUID();
    const archivedOccurredAt = 1_760_000_000_000;
    const archivedSemanticFp = semanticFingerprint({
      externalEventId: archivedExternalId,
      occurredAt: archivedOccurredAt,
      occurredAtPrecisionMilliseconds: 1_000,
      amountCents: 1000,
      direction: "CREDIT",
      currency: "CNY",
      alipayOrderNo: "ao-archived-1",
      merchantOrderNo: null,
      transMemo: null,
      otherAccount: null,
    });
    try {
      new RuntimeSettingsStore(legacy.owner, keyMaster).initialize();
      // Bind legacyAccountId to gen1ProviderKey on v52 so it starts as active Gen 1.
      const gen1Identity = normalizeProviderIdentity({
        providerAccountKey: gen1ProviderKey,
        providerKind: "alipay",
        endpoint: PRODUCTION_PROVIDER_ENDPOINT,
        externalAccountId: "archive-app-gen1",
      });
      legacy.connection
        .prepare(
          `INSERT INTO provider_account_bindings(
             provider_account_key, provider_kind, provider_endpoint, external_account_id,
             identity_fingerprint_version, identity_fingerprint, bound_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          gen1ProviderKey,
          gen1Identity.providerKind,
          gen1Identity.endpoint,
          gen1Identity.externalAccountId,
          gen1Identity.identityFingerprintVersion,
          gen1Identity.identityFingerprint,
          now - 10_000,
        );
      legacy.connection
        .prepare(
          `INSERT INTO alipay_accounts(
             account_id, revision, name, enabled, code_payload, environment, app_id,
             provider_account_key, created_at, updated_at, deleted_at
           ) VALUES (?, 0, 'Legacy Archive Wallet', 1, 'https://qr.alipay.com/archive-reg-test', 'PRODUCTION', 'archive-app-gen1', ?, ?, ?, NULL)`,
        )
        .run(legacyAccountId, gen1ProviderKey, now, now);
      legacy.connection
        .prepare(
          `INSERT INTO alipay_account_generations(provider_account_key, account_id, created_at)
           VALUES (?, ?, ?)`,
        )
        .run(gen1ProviderKey, legacyAccountId, now - 10_000);
      const defaultsRow = legacy.connection
        .prepare("SELECT policy FROM site_defaults WHERE singleton_key = 1")
        .get() as { policy: string };
      const initialSiteConfig = JSON.stringify({
        name: "Archive Site",
        accepting_orders: true,
        notifications_enabled: false,
        notification_origin: null,
        return_origin: null,
        collection: { mode: "FIXED", accounts: [{ account_id: legacyAccountId, weight: 1 }] },
        policy: JSON.parse(defaultsRow.policy),
      });
      legacy.connection
        .prepare(
          `INSERT INTO api_client_config(client_id, enabled, created_at, updated_at)
           VALUES (?, 0, ?, ?)`,
        )
        .run(clientId, now, now);
      legacy.connection
        .prepare(
          `INSERT INTO sites(client_id, revision, configuration, created_at, updated_at, deleted_at)
           VALUES (?, 0, ?, ?, ?, NULL)`,
        )
        .run(clientId, initialSiteConfig, now, now);
      legacy.connection
        .prepare(
          `INSERT INTO site_api_client_ids(api_client_id, client_id, is_current, created_at, retired_at)
           VALUES (?, ?, 1, ?, NULL)`,
        )
        .run(clientId, clientId, now);
      legacy.connection
        .prepare(
          `INSERT INTO history_archives(
             archive_id, created_at, before_timestamp, schema_version, size_bytes, sha256,
             order_count, ledger_count, record_count, payment_match_event_count, status, deleted_at
           ) VALUES (?, ?, ?, 52, 1024, ?, 1, 1, 2, 1, 'AVAILABLE', NULL)`,
        )
        .run(archiveId, now, now, "b".repeat(64));
      legacy.connection
        .prepare(
          `INSERT INTO archived_order_keys(
             order_id, archive_id, api_client_id, merchant_order_digest, idempotency_key_digest
           ) VALUES (?, ?, ?, ?, ?)`,
        )
        .run(
          randomUUID(),
          archiveId,
          clientId,
          archiveIdentityDigest(archivedMerchantOrderNo),
          digestIdempotencyKey(clientId, archivedIdemKey),
        );
      legacy.connection
        .prepare(
          `INSERT INTO archived_ledger_keys(
             ledger_entry_id, archive_id, provider_account_key, external_event_digest,
             semantic_fingerprint, payment_settled
           ) VALUES (?, ?, ?, ?, ?, 1)`,
        )
        .run(
          randomUUID(),
          archiveId,
          gen1ProviderKey,
          archiveIdentityDigest(archivedExternalId),
          archivedSemanticFp,
        );
    } finally {
      advanceV1Fixture(legacy.connection);
      legacy.owner.close();
    }

    const upgraded = await AppDatabase.open(dbPath, { masterKey: keyMaster });
    try {
      assert.equal(upgraded.integrityCheck().ok, true);
      const surviving = upgraded.read((conn) => ({
        orders: Number((conn.prepare("SELECT COUNT(*) AS c FROM archived_order_keys").get() as { c: bigint }).c),
        ledgers: Number((conn.prepare("SELECT COUNT(*) AS c FROM archived_ledger_keys").get() as { c: bigint }).c),
        historyTable: conn.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'history_archives'").get(),
      }));
      assert.equal(surviving.orders, 1);
      assert.equal(surviving.ledgers, 1);
      assert.equal(surviving.historyTable, undefined);

      // Immutability triggers remain intact.
      assert.throws(() => upgraded.write((conn) => conn.exec("DELETE FROM archived_order_keys")));
      assert.throws(() => upgraded.write((conn) => conn.exec("DELETE FROM archived_ledger_keys")));

      const settings = new RuntimeSettingsStore(upgraded, keyMaster);
      const accountStore = new AlipayAccountStore(upgraded, keyMaster);
      const accountService = new AlipayAccountService({ store: accountStore });
      // Attach valid keys to legacyAccountId (still on gen1ProviderKey).
      const gen1Acc = accountService.get(legacyAccountId);
      await accountService.update(
        legacyAccountId,
        {
          revision: gen1Acc.revision,
          name: gen1Acc.name,
          enabled: true,
          code_payload: gen1Acc.code_payload,
          environment: "PRODUCTION",
          app_id: "archive-app-gen1",
          private_key: privatePem,
          platform_public_key: platformPem,
        },
        keyAudit(),
      );

      const sites = settings.siteStore()!;
      let clock = Date.now();
      const orderService = new OrderService(
        upgraded,
        () => settings.instanceSnapshot(),
        () => clock,
        sites,
        undefined,
        { accounts: () => accountStore.snapshots() },
      ).forSite(clientId);

      // Retrying archived idempotency_key or merchant_order_no must reject with order_archived (409).
      assert.throws(
        () =>
          orderService.create({
            merchant_order_no: "NEW-MERCHANT-NO",
            idempotency_key: archivedIdemKey,
            amount_cents: 1000,
            product_name: "Retry archived idem",
          }),
        (error: unknown) =>
          error instanceof Error &&
          "code" in error &&
          (error as { code: string }).code === "order_archived",
      );
      assert.throws(
        () =>
          orderService.create({
            merchant_order_no: archivedMerchantOrderNo,
            idempotency_key: "brand-new-idem-key",
            amount_cents: 1000,
            product_name: "Retry archived order no",
          }),
        (error: unknown) =>
          error instanceof Error &&
          "code" in error &&
          (error as { code: string }).code === "order_archived",
      );

      // Re-ingesting archived settled ledger entry on Gen 1 never inserts a new UNALLOCATED entry.
      const ledger = new LedgerStore(upgraded);
      const run1 = ledger.startIngestRun({
        providerAccountKey: gen1ProviderKey,
        pageSize: 20,
        start: shanghaiTime(clock - 10_000),
        end: shanghaiTime(clock + 10_000),
        now: clock,
      });
      const rec1 = ledger.recordPage({
        ingestRunId: run1.ingestRunId,
        page: {
          pageNo: 1,
          pageSize: 20,
          totalSize: 1,
          hasMore: false,
          details: [
            {
              accountLogId: archivedExternalId,
              occurredAt: shanghaiTime(clock),
              amount: "10.01",
              direction: "CREDIT",
              alipayOrderNo: "ao-archived-1",
              merchantOrderNo: null,
              transMemo: null,
              otherAccount: null,
              raw: { account_log_id: archivedExternalId, amount: "10.01" },
            },
          ],
        },
        evidence: {
          httpStatus: 200,
          headers: {},
          body: "{}",
          traceId: "t1",
          signatureVerified: true,
        },
        now: clock,
      });
      assert.notEqual(rec1.kind, "variant");
      if (rec1.kind !== "variant") {
        assert.notEqual(rec1.normalized[0]?.kind, "created");
      }
      assert.equal(
        upgraded.read((c) => Number((c.prepare("SELECT COUNT(*) AS c FROM ledger_entries").get() as { c: bigint }).c)),
        0,
      );

      // Now rotate legacyAccountId to Gen 2, create an active order, and ingest same archivedExternalId on Gen 2:
      // settledPaymentIdentitySql (checking archived_ledger_keys) must block BOTH auto and manual settlement!
      const beforeRotate = accountService.get(legacyAccountId);
      const rotated = await accountService.update(
        legacyAccountId,
        {
          revision: beforeRotate.revision,
          name: beforeRotate.name,
          enabled: true,
          code_payload: beforeRotate.code_payload,
          environment: "PRODUCTION",
          app_id: "archive-app-gen2",
          platform_public_key: platformPem,
        },
        keyAudit(),
      );
      const freshOrder = orderService.create({
        merchant_order_no: "FRESH-ORDER-AFTER-ARCHIVE",
        idempotency_key: "fresh-idem-after-archive",
        amount_cents: 1000,
        product_name: "Fresh order",
      }).order;
      clock += 1_000;
      const run2 = ledger.startIngestRun({
        providerAccountKey: rotated.provider_account_key!,
        pageSize: 20,
        start: shanghaiTime(clock - 10_000),
        end: shanghaiTime(clock + 10_000),
        now: clock,
      });
      const rec2 = ledger.recordPage({
        ingestRunId: run2.ingestRunId,
        page: {
          pageNo: 1,
          pageSize: 20,
          totalSize: 1,
          hasMore: false,
          details: [
            {
              accountLogId: archivedExternalId,
              occurredAt: shanghaiTime(clock),
              amount: (freshOrder.payableAmountCents / 100).toFixed(2),
              direction: "CREDIT",
              alipayOrderNo: "ao-archived-gen2",
              merchantOrderNo: null,
              transMemo: null,
              otherAccount: null,
              raw: { account_log_id: archivedExternalId },
            },
          ],
        },
        evidence: {
          httpStatus: 200,
          headers: {},
          body: "{}",
          traceId: "t2",
          signatureVerified: true,
        },
        now: clock,
      });
      // Cross-generation re-ingest with divergent facts MUST surface an OPEN DUPLICATE_EXTERNAL_ID conflict
      // instead of silently swallowing it as an ignored live row!
      assert.notEqual(rec2.kind, "variant");
      assert.equal(rec2.kind !== "variant" && rec2.normalized[0]?.kind, "conflict");
      assert.equal(ledger.listOpenConflicts(rotated.provider_account_key!).length >= 1, true);

      // Cross-generation re-ingest with matching facts returns archived_duplicate directly (no live resurrection).
      const run3 = ledger.startIngestRun({
        providerAccountKey: rotated.provider_account_key!,
        pageSize: 20,
        start: shanghaiTime(1_760_000_000_000 - 10_000),
        end: shanghaiTime(1_760_000_000_000 + 10_000),
        now: clock + 100,
      });
      const rec3 = ledger.recordPage({
        ingestRunId: run3.ingestRunId,
        page: {
          pageNo: 1,
          pageSize: 20,
          totalSize: 1,
          hasMore: false,
          details: [
            {
              accountLogId: archivedExternalId,
              occurredAt: shanghaiTime(1_760_000_000_000),
              amount: "10.00",
              direction: "CREDIT",
              alipayOrderNo: "ao-archived-1",
              merchantOrderNo: null,
              transMemo: null,
              otherAccount: null,
              raw: { account_log_id: archivedExternalId },
            },
          ],
        },
        evidence: {
          httpStatus: 200,
          headers: {},
          body: "{}",
          traceId: "t3",
          signatureVerified: true,
        },
        now: clock + 100,
      });
      assert.notEqual(rec3.kind, "variant");
      assert.equal(rec3.kind !== "variant" && rec3.normalized[0]?.kind, "archived_duplicate");

      // Legacy api_client_idempotency_namespaces lookup against archived_order_keys MUST still block retries!
      // api_client_idempotency_namespaces applies strictly to client_id = 'default' (pre-v14 migrated client).
      const legacyNamespaceId = "legacy-pre-v14-client";
      const legacyIdemKey = "legacy-archived-idem-key";
      const legacyArchivedOrderId = randomUUID();
      upgraded.write((conn) => {
        const defaultSiteConfig = JSON.stringify({
          name: "Legacy Default Site",
          accepting_orders: false,
          notifications_enabled: false,
          notification_origin: null,
          return_origin: null,
          collection: { mode: "FIXED", accounts: [{ account_id: legacyAccountId, weight: 1 }] },
          policy: sites.defaults().policy,
        });
        conn
          .prepare("INSERT INTO api_client_config(client_id, enabled, created_at, updated_at) VALUES ('default', 0, ?, ?)")
          .run(clock, clock);
        conn
          .prepare("INSERT INTO sites(client_id, revision, configuration, created_at, updated_at, deleted_at) VALUES ('default', 0, ?, ?, ?, NULL)")
          .run(defaultSiteConfig, clock, clock);
        conn
          .prepare("INSERT INTO site_api_client_ids(api_client_id, client_id, is_current, created_at, retired_at) VALUES ('default', 'default', 1, ?, NULL)")
          .run(clock);
        conn
          .prepare("INSERT INTO site_api_client_ids(api_client_id, client_id, is_current, created_at, retired_at) VALUES (?, 'default', 0, ?, ?)")
          .run(legacyNamespaceId, clock, clock);
        conn
          .prepare(
            "INSERT INTO api_client_idempotency_namespaces(client_id, namespace_id, recorded_at) VALUES ('default', ?, ?)",
          )
          .run(legacyNamespaceId, clock);
        conn
          .prepare(
            `INSERT INTO archived_order_keys(
               order_id, archive_id, api_client_id, merchant_order_digest, idempotency_key_digest
             ) VALUES (?, ?, 'default', ?, ?)`,
          )
          .run(
            legacyArchivedOrderId,
            archiveId,
            archiveIdentityDigest("LEGACY-ARCHIVED-MNO"),
            digestIdempotencyKey(legacyNamespaceId, legacyIdemKey),
          );
      });
      const legacyHit = upgraded.read((conn) =>
        findArchivedOrderForRequest(
          conn,
          "default",
          digestIdempotencyKey("default", legacyIdemKey),
          "BRAND-NEW-MNO-LEGACY-IDEM",
          legacyOrderDigests(conn, "default", legacyIdemKey),
        ),
      );
      assert.deepEqual(legacyHit, { orderId: legacyArchivedOrderId, archiveId });

      // Account & site with ONLY archived history MUST NOT be deletable (both store & DB trigger)!
      const archivedOnlyAcc = await accountService.create(
        {
          name: "Archived Only Wallet",
          app_id: "archived-only-app",
          code_payload: "https://qr.alipay.com/archived-only-wallet",
          private_key: privatePem,
          platform_public_key: platformPem,
        },
        keyAudit(),
      );
      const archivedOnlySite = sites.create(
        {
          operation_id: randomUUID(),
          configuration: {
            name: "Archived Only Site",
            accepting_orders: false,
            notifications_enabled: false,
            notification_origin: null,
            return_origin: null,
            collection: { mode: "FIXED", accounts: [{ account_id: legacyAccountId, weight: 1 }] },
            policy: sites.defaults().policy,
          },
        },
        keyAudit(),
      );
      upgraded.write((conn) => {
        conn
          .prepare(
            `INSERT INTO archived_ledger_keys(
               ledger_entry_id, archive_id, provider_account_key, external_event_digest, semantic_fingerprint, payment_settled
             ) VALUES (?, ?, ?, ?, ?, 1)`,
          )
          .run(randomUUID(), archiveId, archivedOnlyAcc.provider_account_key!, archiveIdentityDigest("EXT-ONLY-ARCH"), "e".repeat(64));
        conn
          .prepare(
            `INSERT INTO archived_order_keys(
               order_id, archive_id, api_client_id, merchant_order_digest, idempotency_key_digest
             ) VALUES (?, ?, ?, ?, ?)`,
          )
          .run(
            randomUUID(),
            archiveId,
            archivedOnlySite.clientId,
            archiveIdentityDigest("MNO-ONLY-ARCH"),
            digestIdempotencyKey(archivedOnlySite.clientId, "IDEM-ONLY-ARCH"),
          );
      });
      assert.equal(accountStore.list().find((a) => a.id === archivedOnlyAcc.id)?.deletable, false);
      assert.throws(() => accountStore.remove(archivedOnlyAcc.id, archivedOnlyAcc.revision, keyAudit()), /不能删除/);
      assert.throws(
        () =>
          upgraded.write((conn) =>
            conn.prepare("UPDATE alipay_accounts SET deleted_at = ? WHERE account_id = ?").run(clock + 500, archivedOnlyAcc.id),
          ),
        /archived history cannot be deleted/,
      );
      assert.throws(() => sites.delete(archivedOnlySite.clientId, archivedOnlySite.revision, keyAudit()), /不能删除/);
      assert.throws(
        () =>
          upgraded.write((conn) =>
            conn
              .prepare(
                "UPDATE sites SET deleted_at = max(updated_at, ?), updated_at = max(updated_at, ?), revision = revision + 1 WHERE client_id = ?",
              )
              .run(clock + 500, clock + 500, archivedOnlySite.clientId),
          ),
        /archived history cannot be deleted/,
      );
      assert.equal(upgraded.integrityCheck().ok, true);
    } finally {
      upgraded.close();
    }
  });

  it("blocks manual and automatic settlement across App generations when a sibling copy has an OPEN conflict or conflicting amount", async () => {
    const dir = tempDir("perpay-reg-sibling-conflict-");
    const db = await AppDatabase.open(join(dir, "perpay.sqlite3"), { masterKey: keyMaster });
    try {
      const settings = new RuntimeSettingsStore(db, keyMaster);
      settings.initialize();
      const accountStore = new AlipayAccountStore(db, keyMaster);
      const accounts = new AlipayAccountService({ store: accountStore });
      const acc = await accounts.create(
        {
          name: "Rotate Wallet",
          app_id: "rotate-app-1",
          code_payload: "https://qr.alipay.com/rotate-conflict-reg",
          private_key: privatePem,
          platform_public_key: platformPem,
        },
        keyAudit(),
      );
      const sites = settings.siteStore()!;
      const site = sites.create(
        {
          operation_id: randomUUID(),
          configuration: {
            name: "Rotate Site",
            accepting_orders: true,
            notifications_enabled: false,
            notification_origin: null,
            return_origin: null,
            collection: { mode: "FIXED", accounts: [{ account_id: acc.id, weight: 1 }] },
            policy: sites.defaults().policy,
          },
        },
        keyAudit(),
      );
      let now = Date.now();
      const orders = new OrderService(db, () => settings.instanceSnapshot(), () => now, sites, undefined, {
        accounts: () => accountStore.snapshots(),
      }).forSite(site.clientId);
      const ledger = new LedgerStore(db);
      const recon = new ReconciliationStore(db);

      // Gen 1 ingests external_event_id with amount 99.99 (different from Gen 2's amount).
      const run1 = ledger.startIngestRun({
        providerAccountKey: acc.provider_account_key!,
        pageSize: 20,
        start: shanghaiTime(now - 5_000),
        end: shanghaiTime(now + 5_000),
        now,
      });
      ledger.recordPage({
        ingestRunId: run1.ingestRunId,
        page: {
          pageNo: 1,
          pageSize: 20,
          totalSize: 1,
          hasMore: false,
          details: [
            {
              accountLogId: "shared-log-conflict",
              occurredAt: shanghaiTime(now),
              amount: "99.99",
              direction: "CREDIT",
              alipayOrderNo: "ao-conflict-1",
              merchantOrderNo: null,
              transMemo: null,
              otherAccount: null,
              raw: { account_log_id: "shared-log-conflict", amount: "99.99" },
            },
          ],
        },
        evidence: { httpStatus: 200, headers: {}, body: "{}", traceId: "c1", signatureVerified: true },
        now,
      });

      // Rotate to Gen 2, then create order and ingest SAME external_event_id with order's exact payable amount!
      const gen2 = await accounts.update(
        acc.id,
        {
          revision: acc.revision,
          name: acc.name,
          enabled: true,
          code_payload: acc.code_payload,
          environment: "PRODUCTION",
          app_id: "rotate-app-2",
          platform_public_key: platformPem,
        },
        keyAudit(),
      );
      const order = orders.create({
        merchant_order_no: "SIBLING-CONFLICT-ORD",
        idempotency_key: "sibling-conflict-idem",
        amount_cents: 1000,
        product_name: "Conflict test",
      }).order;
      now += 1_000;
      const run2 = ledger.startIngestRun({
        providerAccountKey: gen2.provider_account_key!,
        pageSize: 20,
        start: shanghaiTime(now - 5_000),
        end: shanghaiTime(now + 5_000),
        now,
      });
      const rec2 = ledger.recordPage({
        ingestRunId: run2.ingestRunId,
        page: {
          pageNo: 1,
          pageSize: 20,
          totalSize: 1,
          hasMore: false,
          details: [
            {
              accountLogId: "shared-log-conflict",
              occurredAt: shanghaiTime(now),
              amount: (order.payableAmountCents / 100).toFixed(2),
              direction: "CREDIT",
              alipayOrderNo: "ao-conflict-2",
              merchantOrderNo: null,
              transMemo: null,
              otherAccount: null,
              raw: { account_log_id: "shared-log-conflict", amount: (order.payableAmountCents / 100).toFixed(2) },
            },
          ],
        },
        evidence: { httpStatus: 200, headers: {}, body: "{}", traceId: "c2", signatureVerified: true },
        now,
      });
      assert.notEqual(rec2.kind, "variant");
      const gen2EntryId = rec2.kind !== "variant" && rec2.normalized[0]?.kind === "created"
        ? rec2.normalized[0].entry.ledgerEntryId
        : "";
      assert.ok(gen2EntryId);

      // Both auto-settlement AND manual settlement MUST fail closed due to sibling semantic/amount conflict!
      const auto = recon.reconcileEntry(gen2EntryId, now);
      assert.notEqual(auto.kind, "auto_settled");
      assert.throws(
        () =>
          recon.settleManually({
            financialOperationId: randomUUID(),
            orderId: order.orderId,
            ledgerEntryId: gen2EntryId,
            actorId: "admin",
            reason: "Must fail closed across sibling generations",
            now,
          }),
        /manual settlement facts are not eligible|conflict|冲突/iu,
      );
    } finally {
      db.close();
    }
  });

  it("never auto-settles an order created and closed within the same logical millisecond ([T, T) empty payment window)", async () => {
    const dir = tempDir("perpay-reg-empty-window-");
    const db = await AppDatabase.open(join(dir, "perpay.sqlite3"), { masterKey: keyMaster });
    try {
      const settings = new RuntimeSettingsStore(db, keyMaster);
      settings.initialize();
      const accountStore = new AlipayAccountStore(db, keyMaster);
      const accounts = new AlipayAccountService({ store: accountStore });
      const acc = await accounts.create(
        {
          name: "Window Wallet",
          app_id: "window-app-1",
          code_payload: "https://qr.alipay.com/empty-window-reg",
          private_key: privatePem,
          platform_public_key: platformPem,
        },
        keyAudit(),
      );
      const sites = settings.siteStore()!;
      const site = sites.create(
        {
          operation_id: randomUUID(),
          configuration: {
            name: "Window Site",
            accepting_orders: true,
            notifications_enabled: false,
            notification_origin: null,
            return_origin: null,
            collection: { mode: "FIXED", accounts: [{ account_id: acc.id, weight: 1 }] },
            policy: sites.defaults().policy,
          },
        },
        keyAudit(),
      );
      // Fixed logical timestamp T inside a whole-second bucket [S, S + 1000).
      const fixedNow = Math.floor(Date.now() / 1_000) * 1_000 + 500;
      const orders = new OrderService(db, () => settings.instanceSnapshot(), () => fixedNow, sites, undefined, {
        accounts: () => accountStore.snapshots(),
      });
      const created = orders.forSite(site.clientId).create({
        merchant_order_no: "SAME-MS-CLOSE-ORD",
        idempotency_key: "same-ms-close-idem",
        amount_cents: 1000,
        product_name: "Instant close",
      }).order;
      // Close at the exact same logical ms T -> eligible_from == closed_at == released_at == T!
      orders.forSite(site.clientId).close(created.orderId);

      const ledger = new LedgerStore(db);
      const run = ledger.startIngestRun({
        providerAccountKey: acc.provider_account_key!,
        pageSize: 20,
        start: shanghaiTime(fixedNow - 5_000),
        end: shanghaiTime(fixedNow + 5_000),
        now: fixedNow + 2_000,
      });
      const rec = ledger.recordPage({
        ingestRunId: run.ingestRunId,
        page: {
          pageNo: 1,
          pageSize: 20,
          totalSize: 1,
          hasMore: false,
          details: [
            {
              accountLogId: "same-second-credit",
              occurredAt: shanghaiTime(fixedNow), // second-precision [S, S + 1000) straddling T
              amount: (created.payableAmountCents / 100).toFixed(2),
              direction: "CREDIT",
              alipayOrderNo: "ao-empty-window",
              merchantOrderNo: null,
              transMemo: null,
              otherAccount: null,
              raw: { account_log_id: "same-second-credit" },
            },
          ],
        },
        evidence: { httpStatus: 200, headers: {}, body: "{}", traceId: "ew1", signatureVerified: true },
        now: fixedNow + 2_000,
      });
      assert.notEqual(rec.kind, "variant");
      const entryId = rec.kind !== "variant" && rec.normalized[0]?.kind === "created"
        ? rec.normalized[0].entry.ledgerEntryId
        : "";
      assert.ok(entryId);

      const recon = new ReconciliationStore(db);
      const settled = recon.reconcileEntry(entryId, fixedNow + 2_000);
      assert.notEqual(settled.kind, "auto_settled");
      const reloaded = orders.adminGet(created.orderId);
      assert.equal(reloaded.payment.status, "UNPAID");
      assert.equal(db.integrityCheck().ok, true);
    } finally {
      db.close();
    }
  });

  it("revokes active pre-restore admin sessions during CLI operational & migration restores", async () => {
    const dir = tempDir("perpay-reg-cli-session-revoke-");
    const dataDir = join(dir, "data");
    const backupDir = join(dir, "backups");
    mkdirSync(dataDir, { mode: 0o700 });
    mkdirSync(backupDir, { mode: 0o700 });
    const dbPath = join(dataDir, "perpay.sqlite3");

    const db = await AppDatabase.open(dbPath, { masterKey: keyMaster });
    let sessionToken!: string;
    let backup!: Awaited<ReturnType<typeof createOperationalBackup>>;
    try {
      new RuntimeSettingsStore(db, keyMaster).initialize();
      const identity = new IdentityService(db);
      await identity.initialize();
      await identity.setupAdmin(HTTP_TEST_ADMIN_PASSWORD);
      const loggedIn = await identity.login(HTTP_TEST_ADMIN_PASSWORD);
      sessionToken = loggedIn.sessionToken;
      const authSession = identity.authenticate(sessionToken);
      assert.ok(authSession);

      // Take backup while session is active, then log out!
      backup = await createOperationalBackup({ dataDirectory: dataDir, backupDirectory: backupDir });
      identity.logout(authSession);
      assert.equal(identity.authenticate(sessionToken), undefined);
    } finally {
      db.close();
    }

    // Restore operational backup via CLI helper -> session MUST NOT revive!
    restoreOperationalBackup({
      dataDirectory: dataDir,
      backupDirectory: backupDir,
      backupName: backup.name,
      expectedSha256: backup.sha256,
      confirmReplaceCurrentDatabase: true,
      masterKey: keyMaster,
    });

    const reopened = await AppDatabase.open(dbPath, { masterKey: keyMaster });
    try {
      const identity = new IdentityService(reopened);
      assert.equal(identity.authenticate(sessionToken), undefined);
      const activeCount = reopened.read((c) =>
        Number((c.prepare("SELECT COUNT(*) AS c FROM admin_sessions WHERE revoked_at IS NULL").get() as { c: bigint }).c),
      );
      assert.equal(activeCount, 0);
      assert.equal(reopened.integrityCheck().ok, true);
    } finally {
      reopened.close();
    }

    // Also verify migration backup restore revokes active sessions.
    const migDir = tempDir("perpay-reg-mig-session-revoke-");
    const migPath = join(migDir, "perpay.sqlite3");
    const legacy = createV1Database(migPath, { schemaVersion: 52 });
    const migNow = Date.now();
    try {
      new RuntimeSettingsStore(legacy.owner, keyMaster).initialize();
      legacy.connection
        .prepare(
          `INSERT INTO admin_identity(
             singleton_key, username, password_hash, session_generation,
             password_changed_at, created_at, updated_at
           ) VALUES (1, 'admin', ?, 1, ?, ?, ?)`,
        )
        .run(`$perpay$scrypt$16384$8$1$${"a".repeat(32)}$${"b".repeat(64)}`, migNow, migNow, migNow);
      legacy.connection
        .prepare(
          `INSERT INTO admin_sessions(
             session_id, admin_key, token_digest, csrf_digest, generation,
             created_at, last_seen_at, idle_expires_at, absolute_expires_at,
             revoked_at, revoke_reason
           ) VALUES (?, 1, ?, ?, 1, ?, ?, ?, ?, NULL, NULL)`,
        )
        .run(
          randomUUID(),
          "c".repeat(64),
          "d".repeat(64),
          migNow,
          migNow,
          migNow + 3_600_000,
          migNow + 86_400_000,
        );
    } finally {
      advanceV1Fixture(legacy.connection);
      legacy.owner.close();
    }
    // Upgrade creates pre-migration-v54-to-v55.sqlite3 containing the active session!
    const upgraded = await AppDatabase.open(migPath, { masterKey: keyMaster });
    upgraded.close();
    restoreMigrationBackup({
      dataDirectory: migDir,
      backupName: "perpay.sqlite3.pre-migration-v54-to-v55.sqlite3",
      confirmReplaceCurrentDatabase: true,
      masterKey: keyMaster,
    });
    const raw = new DatabaseSync(migPath, { readOnly: true, readBigInts: true });
    try {
      const remainingActive = Number(
        (raw.prepare("SELECT COUNT(*) AS c FROM admin_sessions WHERE revoked_at IS NULL").get() as { c: bigint }).c,
      );
      const gen = Number(
        (raw.prepare("SELECT session_generation AS g FROM admin_identity WHERE singleton_key = 1").get() as { g: bigint }).g,
      );
      assert.equal(remainingActive, 0);
      assert.equal(gen, 2);
    } finally {
      raw.close();
    }
  });

  it("upgrades v52 DB with disabled legacy wildcard IPv6 allowlist and recovers enabled legacy wildcard allowlist offline", async () => {
    // Case 1: Disabled legacy wildcard allowlist must NOT block v52 -> v54 -> v55 upgrade.
    const dir1 = tempDir("perpay-reg-legacy-acl-disabled-");
    const dbPath1 = join(dir1, "perpay.sqlite3");
    const legacy1 = createV1Database(dbPath1, { schemaVersion: 52 });
    try {
      new RuntimeSettingsStore(legacy1.owner, keyMaster).initialize();
      legacy1.connection
        .prepare("UPDATE runtime_configuration SET revision = revision + 1, admin_access = ? WHERE singleton_key = 1")
        .run(JSON.stringify({ enabled: false, cidrs: ["::ffff:0.0.0.0/96", "::/32"] }));
    } finally {
      advanceV1Fixture(legacy1.connection);
      legacy1.owner.close();
    }
    const upgraded = await AppDatabase.open(dbPath1, { masterKey: keyMaster });
    try {
      assert.equal(upgraded.integrityCheck().ok, true);
    } finally {
      upgraded.close();
    }

    // Case 2: Enabled legacy wildcard allowlist can still be disabled offline via allowlist recovery!
    const dir2 = tempDir("perpay-reg-legacy-acl-recover-");
    const dbPath2 = join(dir2, "perpay.sqlite3");
    const db2 = await AppDatabase.open(dbPath2, { masterKey: keyMaster });
    try {
      new RuntimeSettingsStore(db2, keyMaster).initialize();
      const id2 = new IdentityService(db2);
      await id2.initialize();
      await id2.setupAdmin(HTTP_TEST_ADMIN_PASSWORD);
      db2.write((c) => {
        c.prepare("UPDATE runtime_configuration SET revision = revision + 1, admin_access = ? WHERE singleton_key = 1").run(
          JSON.stringify({ enabled: true, cidrs: ["::ffff:0.0.0.0/96"] }),
        );
      });
    } finally {
      db2.close();
    }
    await disableAdministratorAllowlist({ dataDirectory: dir2, confirmed: true });
    const recovered = await AppDatabase.open(dbPath2, { masterKey: keyMaster });
    try {
      assert.equal(recovered.integrityCheck().ok, true);
    } finally {
      recovered.close();
    }
  });

  it("refuses clearing maintenance lock or initializing an empty DB when an unreadable DB was quarantined and never replaced", async () => {
    const dir = tempDir("perpay-reg-missing-quarantined-");
    const dbPath = join(dir, "perpay.sqlite3");
    mkdirSync(join(dir, "perpay-unreadable-before-restore-2026-09-01T00-00-00.000Z-11111111-1111-4111-8111-111111111111"), {
      mode: 0o700,
    });
    const lock = acquireDatabaseMaintenanceLock(dbPath, "restore-backup:test", Date.now());

    // Default clearStaleMaintenanceLock refuses!
    assert.throws(
      () =>
        clearStaleMaintenanceLock({
          dataDirectory: dir,
          lockToken: lock.token,
          confirmNoMaintenanceProcess: true,
        }),
      /interrupted restore evidence/u,
    );

    // Even after explicitly clearing with allowMissingDatabase (to unblock re-running restore),
    // AppDatabase.open STILL refuses to create an empty database beside the quarantine!
    clearStaleMaintenanceLock({
      dataDirectory: dir,
      lockToken: lock.token,
      confirmNoMaintenanceProcess: true,
      allowMissingDatabase: true,
    });
    await assert.rejects(
      AppDatabase.open(dbPath, { masterKey: keyMaster }),
      /refusing to initialize an empty database/u,
    );
    assert.equal(existsSync(dbPath), false);
  });

  it("preserves backup state on failed preflight restore, lists healthy backups despite corrupt DB/copy, and flags sidecar-polluted backups unhealthy", async () => {
    const dir = tempDir("perpay-reg-backup-resilience-");
    const dataDir = join(dir, "data");
    const backupDir = join(dir, "backups");
    mkdirSync(dataDir, { mode: 0o700 });
    mkdirSync(backupDir, { mode: 0o700 });
    const dbPath = join(dataDir, "perpay.sqlite3");

    const db = await AppDatabase.open(dbPath, { masterKey: keyMaster });
    const identity = new IdentityService(db);
    await identity.initialize();
    await identity.setupAdmin(HTTP_TEST_ADMIN_PASSWORD);
    new RuntimeSettingsStore(db, keyMaster).initialize();
    db.close();

    const env = {
      PERPAY_DATA_DIR: dataDir,
      PERPAY_BACKUP_DIR: backupDir,
      PERPAY_BACKUP_INTERVAL_SECONDS: "86400",
      PERPAY_BACKUP_KEEP_COUNT: "7",
      PERPAY_MASTER_KEY: keyMaster.toString("hex"),
    };

    const runOut = await captureStdout(() => runBackupCommand(["run-once"], env));
    const first = JSON.parse(runOut) as { backup: { name: string; sha256: string } };
    const stateBefore = readFileSync(join(backupDir, "perpay-local-backup-state.json"), "utf8");

    // Failed preflight restore (wrong master key) MUST NOT overwrite state file, and subsequent run-once succeeds!
    await assert.rejects(
      runBackupCommand(
        ["restore", first.backup.name, first.backup.sha256, "--confirm-replace-current-database"],
        { ...env, PERPAY_MASTER_KEY: Buffer.alloc(32, 0x99).toString("hex") },
      ),
    );
    assert.equal(readFileSync(join(backupDir, "perpay-local-backup-state.json"), "utf8"), stateBefore);
    await captureStdout(() => runBackupCommand(["run-once"], env));

    // Sidecar beside state-referenced backup must make BOTH sync and async health report unavailable/unhealthy.
    const latestState = JSON.parse(readFileSync(join(backupDir, "perpay-local-backup-state.json"), "utf8")) as {
      backupName: string;
    };
    const sidecarPath = `${join(backupDir, latestState.backupName)}-wal`;
    writeFileSync(sidecarPath, "stray-wal", { mode: 0o600 });
    try {
      const syncHealth = inspectBackupHealth(
        { backupDirectory: backupDir, intervalMilliseconds: 86_400_000, keepCount: 7 },
        Date.now(),
      );
      assert.equal(syncHealth.ok, false);
      assert.equal(syncHealth.backup_available, false);

      const asyncProvider = createAsyncBackupHealthProvider({
        backupDirectory: backupDir,
        dataDirectory: dataDir,
        intervalMilliseconds: 86_400_000,
        keepCount: 7,
      });
      const asyncHealth = await asyncProvider();
      assert.equal(asyncHealth.ok, false);
      assert.equal(asyncHealth.backup_available, false);
    } finally {
      rmSync(sidecarPath, { force: true });
    }

    // Corrupt main DB AND drop a damaged backup copy -> list-backups MUST STILL succeed and list valid backups!
    writeFileSync(dbPath, "corrupt-main-db", { mode: 0o600 });
    const damagedName =
      "perpay.sqlite3.backup-2026-08-17T01-00-00.000Z-12345678-1234-4123-8123-123456789abc.sqlite3";
    writeFileSync(join(backupDir, damagedName), "not-a-sqlite-file", { mode: 0o600 });

    const listOut = await captureStdout(() => runBackupCommand(["list-backups"], env));
    const listed = JSON.parse(listOut) as {
      backups: Array<{ name: string }>;
      invalid_backups?: Array<{ name: string }>;
    };
    assert.ok(listed.backups.some((b) => b.name === first.backup.name));
    assert.ok(listed.invalid_backups?.some((b) => b.name === damagedName));
  });

  it("allows checkout and QR payment entry during compensation_continuation without returning 503", async () => {
    const f = await createSitePaymentFixture();
    try {
      const site = f.createSite("Compensation Ready Site");
      const now = f.now();
      const created = f.orders.forSite(site.clientId).create({
        merchant_order_no: "COMP-READY-001",
        idempotency_key: "comp-ready-idem",
        amount_cents: 1000,
        product_name: "Compensation item",
      });
      const healthy = () => ({
        enabled: true,
        state: "healthy" as const,
        inFlight: false,
        lastAttemptAt: now - 1_000,
        lastSuccessAt: now - 1_000,
        lastErrorCode: null,
        consecutiveFailures: 0,
      });
      const app = createApp({
        ...f,
        startedAt: new Date(now),
        clock: f.now,
        ledgerHealth: () => ({
          ...healthy(),
          state: "catching_up" as const,
          lastErrorCode: "compensation_continuation",
        }),
        reconciliationHealth: () => ({
          ...healthy(),
          pendingOrders: 0,
          continuationPending: false,
        }),
        accountHealth: () => ({
          state: "catching_up",
          lastSuccessAt: now - 1_000,
          lastErrorCode: "compensation_continuation",
          collectionReady: true,
        }),
      });

      const checkoutRes = await app.request(`/api/public/v1/checkouts/${created.order.checkoutToken}`);
      assert.equal(checkoutRes.status, 200);
      const qrRes = await app.request(`/api/public/v1/checkouts/${created.order.checkoutToken}/qr.svg`);
      assert.equal(qrRes.status, 200);
    } finally {
      f.close();
    }
  });

  it("reads 50 Alipay accounts and their runtime health in O(1) SQL statements rather than O(N^2)", async () => {
    const dir = tempDir("perpay-reg-account-perf-");
    const db = await AppDatabase.open(join(dir, "perpay.sqlite3"), { masterKey: keyMaster });
    try {
      const settings = new RuntimeSettingsStore(db, keyMaster);
      settings.initialize();
      const accountStore = new AlipayAccountStore(db, keyMaster);
      const accountService = new AlipayAccountService({ store: accountStore });
      const sites = settings.siteStore()!;
      const webhooks = new WebhookStore(db);
      const ledger = new LedgerStore(db);
      const recon = new ReconciliationStore(db);
      const orders = new OrderService(db, () => settings.instanceSnapshot(), undefined, sites, undefined, {
        accounts: () => accountStore.snapshots(),
      });

      for (let i = 0; i < 50; i++) {
        await accountService.create(
          {
            name: `Account ${i}`,
            app_id: `app-perf-${i}`,
            code_payload: `https://qr.alipay.com/perf-test-${i}`,
            private_key: privatePem,
            platform_public_key: platformPem,
          },
          keyAudit(),
        );
      }

      const controller = new RuntimeController({
        database: db,
        orders,
        ledger,
        reconciliation: recon,
        webhooks,
        sites,
        accounts: () => accountStore.snapshots(),
        accountById: (id) => accountStore.snapshotById(id),
      });

      // Instrument db.read to count DatabaseSync.prepare calls during snapshots(), list(), and accountHealthMap()!
      let prepareCalls = 0;
      const originalRead = db.read.bind(db);
      db.read = ((operation: (conn: DatabaseSync) => unknown) =>
        originalRead((conn) => {
          const proxy = new Proxy(conn, {
            get(target, prop, receiver) {
              if (prop === "prepare") {
                return (...args: unknown[]) => {
                  prepareCalls += 1;
                  return (target.prepare as (...a: unknown[]) => unknown)(...args);
                };
              }
              const value = Reflect.get(target, prop, receiver);
              return typeof value === "function" ? value.bind(target) : value;
            },
          });
          return operation(proxy);
        })) as typeof db.read;

      prepareCalls = 0;
      const snapshots = accountStore.snapshots();
      assert.equal(snapshots.length, 50);
      assert.ok(prepareCalls <= 6, `expected O(1) SQL for snapshots(), got ${prepareCalls}`);

      prepareCalls = 0;
      const list = accountStore.list();
      assert.equal(list.length, 50);
      assert.ok(prepareCalls <= 10, `expected O(1) SQL for list(), got ${prepareCalls}`);

      prepareCalls = 0;
      const healthMap = controller.accountHealthMap();
      assert.equal(healthMap.size, 50);
      assert.ok(prepareCalls <= 6, `expected O(1) SQL for accountHealthMap(), got ${prepareCalls}`);

      prepareCalls = 0;
      assert.deepEqual(controller.status(true).accountHealthById, healthMap);
      assert.ok(prepareCalls <= 6, `expected one account read for runtime and health, got ${prepareCalls}`);
    } finally {
      db.close();
    }
  });

  it("never drops searchable activity rows or non-http.request HTTP rows in deduplicated merged audit view", async () => {
    const dir = tempDir("perpay-reg-audit-dedup-");
    const db = await AppDatabase.open(join(dir, "perpay.sqlite3"), { masterKey: keyMaster });
    try {
      const now = Date.UTC(2026, 8, 5, 10, 0, 0);
      const coreEventId = randomUUID();
      const httpActivityId = randomUUID();
      const httpEventId = randomUUID();
      const fallbackEventId = randomUUID();
      db.write((conn) => {
        conn
          .prepare(
            `INSERT INTO audit_events(
               event_id, occurred_at, actor_type, actor_id, action, outcome,
               subject_type, subject_id, request_id, remote_address_hash, details_json
             ) VALUES (?, ?, 'ADMIN', 'admin', 'site.updated', 'SUCCESS', 'website', 'site_1', 'req-1', NULL, '{}')`,
          )
          .run(coreEventId, now);
        const serializedContext = serializeAuditContext({
          activityId: httpActivityId,
          siteId: "site_1",
          siteName: "Site 1",
          sourceAddress: "127.0.0.1",
          userAgent: "test",
          changes: [],
        });
        conn
          .prepare(
            `INSERT INTO audit_event_context(
               event_id, activity_id, site_id, site_name, source_address, user_agent, context_json, context_fingerprint
             ) VALUES (?, ?, 'site_1', 'Site 1', '127.0.0.1', 'test', ?, ?)`,
          )
          .run(coreEventId, httpActivityId, serializedContext.json, serializedContext.fingerprint);
        conn
          .prepare(
            `INSERT INTO activity_events(
               event_id, occurred_at, first_occurred_at, last_occurred_at, source_type,
               action, outcome, actor_type, actor_id, subject_type, subject_id,
               request_id, activity_id, site_id, site_name, source_address, user_agent,
               event_count, is_aggregate, duration_ms, http_method, route, http_status,
               details_json, core_event_ids_json
             ) VALUES (?, ?, ?, ?, 'HTTP', 'http.request', 'SUCCESS', 'ADMIN', 'admin', 'website', 'site_1',
               'req-1', ?, 'site_1', 'Site 1', '127.0.0.1', 'test', 1, 0, 12, 'PUT', '/api/admin/v1/sites/site_1', 200, '{}', ?)`,
          )
          .run(httpEventId, now + 10, now + 10, now + 10, httpActivityId, JSON.stringify([coreEventId]));
        conn
          .prepare(
            `INSERT INTO activity_events(
               event_id, occurred_at, first_occurred_at, last_occurred_at, source_type,
               action, outcome, actor_type, actor_id, subject_type, subject_id,
               request_id, activity_id, site_id, site_name, source_address, user_agent,
               event_count, is_aggregate, duration_ms, http_method, route, http_status,
               details_json, core_event_ids_json
             ) VALUES (?, ?, ?, ?, 'HTTP', 'http.audit_fallback', 'FAILURE', 'ADMIN', 'admin', 'website', 'site_1',
               'req-2', ?, 'site_1', 'Site 1', '127.0.0.1', 'test', 1, 0, 15, 'POST', '/api/admin/v1/sites/site_1', 500, '{}', ?)`,
          )
          .run(fallbackEventId, now + 20, now + 20, now + 20, randomUUID(), JSON.stringify([coreEventId]));
      });

      // Unfiltered merged deduplicated view: http.request is deduplicated, but non-http.request HTTP row is preserved!
      const unfiltered = queryAuditEvents(db, { cursor: null, limit: 50, filters: { deduplicate_http: true } }, now + 1_000);
      assert.equal(unfiltered.data.some((r) => r.event_id === coreEventId), true);
      assert.equal(unfiltered.data.some((r) => r.event_id === httpEventId), false);
      assert.equal(unfiltered.data.some((r) => r.event_id === fallbackEventId), true);

      // Searching specifically by the http.request activity's own event_id MUST find it!
      const byActivityId = queryAuditEvents(
        db,
        { cursor: null, limit: 50, filters: { deduplicate_http: true, q: httpEventId } },
        now + 1_000,
      );
      assert.equal(byActivityId.data.some((r) => r.event_id === httpEventId), true);
    } finally {
      db.close();
    }
  });

  it("pins the v1.2.0 release commit for Linux validation and exports DEMO_PORT=6196", () => {
    const validationScript = readFileSync(
      resolve("scripts/validation/run-linux-validation.mjs"),
      "utf8",
    );
    assert.ok(validationScript.includes('"1.2.0": "6f950cb4ead902bc314a148d184bb68e920c6ca3"'));
    assert.equal(validationScript.includes("191f2139f41c8692fb360214a7a84c843f06ea3f"), false);

    const epayHttp = readFileSync(resolve("src/epay/http.ts"), "utf8");
    assert.ok(epayHttp.includes('DEMO_PORT: "6196"'));
  });

  it("blocks settlement across generations when a sibling OPEN ledger_conflict has existing_ledger_entry_id IS NULL", async () => {
    const dir = tempDir("perpay-reg-null-entry-conflict-");
    const db = await AppDatabase.open(join(dir, "perpay.sqlite3"), { masterKey: keyMaster });
    try {
      const settings = new RuntimeSettingsStore(db, keyMaster);
      settings.initialize();
      const accountStore = new AlipayAccountStore(db, keyMaster);
      const accounts = new AlipayAccountService({ store: accountStore });
      const acc = await accounts.create(
        {
          name: "Null Conflict Wallet",
          app_id: "null-conflict-app-1",
          code_payload: "https://qr.alipay.com/null-conflict-wallet",
          private_key: privatePem,
          platform_public_key: platformPem,
        },
        keyAudit(),
      );
      const gen1Key = acc.provider_account_key!;
      const sites = settings.siteStore()!;
      const site = sites.create(
        {
          operation_id: randomUUID(),
          configuration: {
            name: "Null Conflict Site",
            accepting_orders: true,
            notifications_enabled: false,
            notification_origin: null,
            return_origin: null,
            collection: { mode: "FIXED", accounts: [{ account_id: acc.id, weight: 1 }] },
            policy: sites.defaults().policy,
          },
        },
        keyAudit(),
      );
      let clock = Date.now();
      const ledger = new LedgerStore(db);
      const externalId = "NULL-EXISTING-CONFLICT-EVT";
      // Seed an unsettled archived key on gen1, then ingest a divergent payload on gen1 ->
      // creates OPEN DUPLICATE_EXTERNAL_ID conflict with existing_ledger_entry_id = NULL.
      db.write((conn) => {
        conn
          .prepare(
            `INSERT INTO archived_ledger_keys(
               ledger_entry_id, archive_id, provider_account_key, external_event_digest, semantic_fingerprint, payment_settled
             ) VALUES (?, ?, ?, ?, ?, 0)`,
          )
          .run(randomUUID(), randomUUID(), gen1Key, archiveIdentityDigest(externalId), "d".repeat(64));
      });
      const run1 = ledger.startIngestRun({
        providerAccountKey: gen1Key,
        pageSize: 20,
        start: shanghaiTime(clock - 10_000),
        end: shanghaiTime(clock + 10_000),
        now: clock,
      });
      const rec1 = ledger.recordPage({
        ingestRunId: run1.ingestRunId,
        page: {
          pageNo: 1,
          pageSize: 20,
          totalSize: 1,
          hasMore: false,
          details: [
            {
              accountLogId: externalId,
              occurredAt: shanghaiTime(clock),
              amount: "19.99",
              direction: "CREDIT",
              alipayOrderNo: "ao-null-1",
              merchantOrderNo: null,
              transMemo: null,
              otherAccount: null,
              raw: { account_log_id: externalId },
            },
          ],
        },
        evidence: { httpStatus: 200, headers: {}, body: "{}", traceId: "null-c1", signatureVerified: true },
        now: clock,
      });
      assert.notEqual(rec1.kind, "variant");
      assert.equal(rec1.kind !== "variant" && rec1.normalized[0]?.kind, "conflict");
      const openConflict = ledger.listOpenConflicts(gen1Key)[0];
      assert.ok(openConflict);
      assert.equal(openConflict.existingLedgerEntryId, null);

      // Rotate account to gen2, remove the archive key (so ONLY the OPEN NULL-entry conflict on gen1 remains),
      // ingest externalId on gen2, and verify both app layer and DB trigger block settlement!
      const rotated = await accounts.update(
        acc.id,
        {
          revision: acc.revision,
          name: "Null Conflict Wallet",
          enabled: true,
          app_id: "null-conflict-app-2",
          code_payload: "https://qr.alipay.com/null-conflict-wallet",
          private_key: privatePem,
          platform_public_key: platformPem,
        },
        keyAudit(),
      );
      const gen2Key = rotated.provider_account_key!;
      db.write((conn) => {
        conn.exec("DROP TRIGGER archived_ledger_keys_no_delete");
        conn.exec("DELETE FROM archived_ledger_keys");
        conn.exec(
          `CREATE TRIGGER archived_ledger_keys_no_delete
           BEFORE DELETE ON archived_ledger_keys
           BEGIN
             SELECT RAISE(ABORT, 'archived ledger identities cannot be reused');
           END;`,
        );
      });

      const orderService = new OrderService(db, () => settings.instanceSnapshot(), () => clock, sites, site.clientId, {
        accounts: () => accountStore.snapshots(),
      });
      const order = orderService.create({
        merchant_order_no: "NULL-CONFLICT-ORD",
        idempotency_key: "null-conflict-idem",
        amount_cents: 1999,
        product_name: "Blocked by null-entry conflict",
      }).order;
      clock += 1_000;
      const run2 = ledger.startIngestRun({
        providerAccountKey: gen2Key,
        pageSize: 20,
        start: shanghaiTime(clock - 10_000),
        end: shanghaiTime(clock + 10_000),
        now: clock,
      });
      const rec2 = ledger.recordPage({
        ingestRunId: run2.ingestRunId,
        page: {
          pageNo: 1,
          pageSize: 20,
          totalSize: 1,
          hasMore: false,
          details: [
            {
              accountLogId: externalId,
              occurredAt: shanghaiTime(clock),
              amount: (order.payableAmountCents / 100).toFixed(2),
              direction: "CREDIT",
              alipayOrderNo: "ao-null-2",
              merchantOrderNo: null,
              transMemo: null,
              otherAccount: null,
              raw: { account_log_id: externalId },
            },
          ],
        },
        evidence: { httpStatus: 200, headers: {}, body: "{}", traceId: "null-c2", signatureVerified: true },
        now: clock,
      });
      assert.notEqual(rec2.kind, "variant");
      const gen2EntryId = rec2.kind !== "variant" && rec2.normalized[0]?.kind === "created"
        ? rec2.normalized[0].entry.ledgerEntryId
        : "";
      assert.ok(gen2EntryId);

      const reconciliation = new ReconciliationStore(db);
      assert.notEqual(reconciliation.reconcileEntry(gen2EntryId, clock).kind, "auto_settled");
      assert.throws(
        () =>
          reconciliation.settleManually({
            financialOperationId: randomUUID(),
            orderId: order.orderId,
            ledgerEntryId: gen2EntryId,
            actorId: "admin",
            reason: "Must be blocked by gen1 NULL-entry OPEN conflict",
            now: clock,
          }),
        /conflict|eligible|冲突/iu,
      );
    } finally {
      db.close();
    }
  });

  it("finalizes an interrupted fresh restore whose backup had active admin sessions and rejects byte tampering", async () => {
    const dataDir = tempDir("perpay-reg-finalize-data-");
    const backupDir = tempDir("perpay-reg-finalize-bak-");
    const dbPath = join(dataDir, "perpay.sqlite3");
    const db = await AppDatabase.open(dbPath, { masterKey: keyMaster });
    try {
      new RuntimeSettingsStore(db, keyMaster).initialize();
      const identity = new IdentityService(db);
      await identity.initialize();
      await identity.setupAdmin(HTTP_TEST_ADMIN_PASSWORD);
      const login = await identity.login(HTTP_TEST_ADMIN_PASSWORD);
      assert.ok(login.sessionToken);
    } finally {
      db.close();
    }

    const createdAt = Date.now() + 5_000;
    const backup = await createOperationalBackup({
      dataDirectory: dataDir,
      backupDirectory: backupDir,
      now: createdAt,
    });
    function inspectAccess(path: string) {
      const connection = new DatabaseSync(path, { readOnly: true });
      try {
        const activeSession = connection.prepare("SELECT 1 FROM admin_sessions WHERE revoked_at IS NULL").get();
        const generation = connection.prepare("SELECT value FROM system_metadata WHERE key='native_cursor_generation'").get()?.value;
        assert.equal(typeof generation, "string");
        return { hasActiveSession: Boolean(activeSession), generation };
      } finally {
        connection.close();
      }
    }
    const original = inspectAccess(join(backupDir, backup.name));
    assert.equal(original.hasActiveSession, true);

    // Use the actual restored bytes, including session and cursor invalidation.
    const freshDataDir = tempDir("perpay-reg-finalize-fresh-");
    const freshTarget = join(freshDataDir, "perpay.sqlite3");
    const restoreNow = createdAt + 10_000;
    restoreOperationalBackup({
      dataDirectory: freshDataDir,
      backupDirectory: backupDir,
      backupName: backup.name,
      expectedSha256: backup.sha256,
      confirmReplaceCurrentDatabase: true,
      masterKey: keyMaster,
      now: restoreNow,
    });

    // Recreate the two links present after publication but before staging cleanup.
    const lock = acquireDatabaseMaintenanceLock(freshTarget, `restore-backup:${backup.name}`, restoreNow);
    const stagingPath = join(freshDataDir, `.perpay.sqlite3.restore-${randomUUID()}.tmp`);
    linkSync(freshTarget, stagingPath);
    const finalize = () => clearStaleMaintenanceLock({
      dataDirectory: freshDataDir,
      backupDirectory: backupDir,
      lockToken: lock.token,
      confirmNoMaintenanceProcess: true,
      finalizeInterruptedFreshRestore: true,
      now: restoreNow + 1_000,
    });

    const published = readFileSync(freshTarget);
    const altered = Buffer.from(published);
    altered[altered.length - 1] = altered[altered.length - 1]! ^ 1;
    writeFileSync(stagingPath, altered);
    assert.throws(finalize, /interrupted restored database bytes differ from the selected backup/);
    assert.equal(existsSync(stagingPath), true);
    writeFileSync(stagingPath, published);
    finalize();
    assert.equal(existsSync(stagingPath), false);
    assert.equal(existsSync(freshTarget), true);
    const restored = inspectAccess(freshTarget);
    assert.equal(restored.hasActiveSession, false);
    assert.notEqual(restored.generation, original.generation);

    // Also verify CLI 4-arg --force-unreadable-lock --confirm-no-maintenance-process --allow-missing-database works!
    const brokenDir = tempDir("perpay-reg-force-missing-");
    mkdirSync(join(brokenDir, `perpay-unreadable-before-restore-2026-01-01T00-00-00.000Z-${randomUUID()}`));
    writeFileSync(join(brokenDir, "perpay.sqlite3.maintenance-lock"), "corrupt-lock-json");
    await assert.rejects(
      () =>
        runMaintenanceCommand(
          ["clear-stale-maintenance-lock", "--force-unreadable-lock", "--confirm-no-maintenance-process"],
          { PERPAY_DATA_DIR: brokenDir, PERPAY_BACKUP_DIR: backupDir },
        ),
      /allow-missing-database/iu,
    );
    await captureStdout(() =>
      runMaintenanceCommand(
        [
          "clear-stale-maintenance-lock",
          "--force-unreadable-lock",
          "--confirm-no-maintenance-process",
          "--allow-missing-database",
        ],
        { PERPAY_DATA_DIR: brokenDir, PERPAY_BACKUP_DIR: backupDir },
      ),
    );
    assert.equal(existsSync(join(brokenDir, "perpay.sqlite3.maintenance-lock")), false);
  });

  it("migrates v52 DB with ENABLED legacy wildcard IPv6 allowlist cleanly so offline recovery unlocks it, and blocks split-CIDR IPv4 wildcards", async () => {
    // Split-CIDR full-IPv4 bypasses MUST be rejected by createIpPolicy(..., true, true)
    assert.throws(() => createIpPolicy(["0.0.0.0/1", "128.0.0.0/1"], true, true), /entire IPv4 space/iu);
    assert.throws(() => createIpPolicy(["::ffff:0.0.0.0/97", "::ffff:128.0.0.0/97"], true, true), /entire IPv4 space/iu);
    assert.throws(() => createIpPolicy(["0.0.0.0/1", "::ffff:128.0.0.0/97"], true, true), /entire IPv4 space/iu);
    // Distinct endpoints like 0.0.0.0/32 + 255.255.255.255/32 MUST NOT false-positive!
    assert.doesNotThrow(() => createIpPolicy(["0.0.0.0/32", "255.255.255.255/32"], true, true));

    // v52 DB with ENABLED legacy ::ffff:0.0.0.0/96:
    const dir = tempDir("perpay-reg-v52-enabled-allowlist-");
    const dbPath = join(dir, "perpay.sqlite3");
    const legacyV52 = createV1Database(dbPath, { schemaVersion: 52 });
    try {
      const now = Date.now();
      legacyV52.connection
        .prepare(
          `INSERT INTO admin_identity(singleton_key, username, password_hash, session_generation, password_changed_at, created_at, updated_at)
           VALUES (1, 'admin', ?, 1, ?, ?, ?)`,
        )
        .run(`$perpay$scrypt$16384$8$1$${"a".repeat(32)}$${"b".repeat(64)}`, now, now, now);
      legacyV52.connection
        .prepare(
          "UPDATE runtime_configuration SET admin_access = ?, revision = revision + 1, updated_at = max(updated_at, ?) WHERE singleton_key = 1",
        )
        .run(JSON.stringify({ enabled: true, cidrs: ["::ffff:0.0.0.0/96"] }), now);
    } finally {
      advanceV1Fixture(legacyV52.connection);
      legacyV52.owner.close();
    }
    // 1. AppDatabase.open migrates v52 -> v54 -> v55 durably, then still fails closed on the enabled wildcard allowlist!
    await assert.rejects(() => AppDatabase.open(dbPath, { masterKey: keyMaster }), /access_settings/iu);
    // 2. Now schema is v55 on disk, so offline disableAdministratorAllowlist succeeds cleanly!
    await disableAdministratorAllowlist({
      dataDirectory: dir,
      confirmed: true,
    });
    // 3. Re-opening succeeds cleanly!
    const reopened = await AppDatabase.open(dbPath, { masterKey: keyMaster });
    reopened.close();
  });

  it("excludes lazily expired orders from reconciliation.unpaid_orders and detects backup publication lock / instance mismatch in health", async () => {
    const f = await createSitePaymentFixture();
    try {
      let currentNow = f.now();
      const site = f.createSite("Expiry Count Site");
      const orderService = new OrderService(
        f.database,
        () => f.settings.instanceSnapshot(),
        () => currentNow,
        f.sites,
        site.clientId,
        { accounts: () => f.accountStore.snapshots() },
      );
      const created = orderService.create({
        merchant_order_no: "LAZY-EXPIRE-COUNT-ORD",
        idempotency_key: "lazy-expire-count-idem",
        amount_cents: 1000,
        product_name: "Lazy expire count",
      }).order;
      const expiresAtMs = created.checkout.expiresAt;

      const app = createApp({
        config: f.config,
        database: f.database,
        identity: f.identity,
        settings: f.settings,
        sites: f.sites,
        orders: orderService,
        alipayAccounts: new AlipayAccountService({ store: f.accountStore }),
        webhookStore: new WebhookStore(f.database),
        startedAt: new Date(currentNow),
        clock: () => currentNow,
        runtimeStatus: () => ({
          configured: true,
          transitioning: false,
          paymentRevision: 1,
          activeProviderAccountKey: f.snapshot.activeProviderAccountKey,
          scanIntervalMilliseconds: 10_000,
          maximumSuccessAgeMilliseconds: 60_000,
        }),
      });
      const login = await f.identity.login(HTTP_TEST_ADMIN_PASSWORD);
      const cookie = `perpay_session=${login.sessionToken}`;

      // Before expiry: unpaid_orders === 1; disabled webhook does NOT report non-zero queued_deliveries!
      const beforeRes = await app.fetch(
        new Request("http://127.0.0.1/api/admin/v1/system/status", { headers: { cookie } }),
      );
      assert.equal(beforeRes.status, 200);
      const beforeJson = (await beforeRes.json()) as {
        data: {
          reconciliation: { unpaid_orders?: number };
          webhook: { enabled: boolean; pending_deliveries: number; queued_deliveries?: number };
        };
      };
      assert.equal(beforeJson.data.reconciliation.unpaid_orders, 1);
      assert.equal(beforeJson.data.webhook.enabled, false);
      assert.equal(beforeJson.data.webhook.queued_deliveries, undefined);

      // Advance clock past expires_at WITHOUT reading/sweeping the order -> unpaid_orders MUST drop to 0!
      currentNow = expiresAtMs + 5_000;
      const afterRes = await app.fetch(
        new Request("http://127.0.0.1/api/admin/v1/system/status", { headers: { cookie } }),
      );
      assert.equal(afterRes.status, 200);
      const afterJson = (await afterRes.json()) as { data: { reconciliation: { unpaid_orders?: number } } };
      assert.equal(afterJson.data.reconciliation.unpaid_orders, 0);
    } finally {
      f.close();
    }

    // Verify backup health tolerates a non-existent backupDirectory (fresh deployment, read-only)
    const missingBackupDir = join(tempDir("perpay-reg-health-missing-"), "not-created-yet");
    const freshHealth = inspectBackupHealth(
      { backupDirectory: missingBackupDir, intervalMilliseconds: 86_400_000, keepCount: 7 },
      Date.now(),
    );
    assert.equal(freshHealth.ok, false);
    assert.equal(freshHealth.status, "unhealthy");
    assert.equal(freshHealth.recovery_required, false);

    // Verify backup health detects stale publication lock & active DB instance_id mismatch
    const dataDir = tempDir("perpay-reg-health-data-");
    const backupDir = tempDir("perpay-reg-health-bak-");
    const db = await AppDatabase.open(join(dataDir, "perpay.sqlite3"), { masterKey: keyMaster });
    db.write((connection) => {
      ensureRuntimeMasterKeyGuard(connection, new RuntimeSecretCipher(keyMaster, db.instanceId()));
    });
    const now = Date.now();
    try {
      const backup = await createOperationalBackup({ dataDirectory: dataDir, backupDirectory: backupDir, now });
      writeFileSync(
        join(backupDir, "perpay-local-backup-state.json"),
        `${JSON.stringify({
          version: 2,
          intervalMilliseconds: 86_400_000,
          keepCount: 7,
          lastAttemptAt: now,
          lastSuccessAt: now,
          lastErrorAt: null,
          lastErrorStage: null,
          backupName: backup.name,
          backupRequired: false,
          backupSha256: backup.sha256,
          backupSizeBytes: backup.sizeBytes,
          instanceId: "f".repeat(32), // mismatched vs active DB instance_id!
          schemaVersion: backup.schemaVersion,
          retainedCount: 1,
        })}\n`,
      );
      const mismatchHealth = inspectBackupHealth(
        { dataDirectory: dataDir, backupDirectory: backupDir, intervalMilliseconds: 86_400_000, keepCount: 7 },
        now + 1_000,
      );
      assert.equal(mismatchHealth.backup_available, false);
      assert.equal(mismatchHealth.ok, false);

      // Restore matching instance_id, then plant an unreadable publication lock -> recovery_required: true
      writeFileSync(
        join(backupDir, "perpay-local-backup-state.json"),
        `${JSON.stringify({
          version: 2,
          intervalMilliseconds: 86_400_000,
          keepCount: 7,
          lastAttemptAt: now,
          lastSuccessAt: now,
          lastErrorAt: null,
          lastErrorStage: null,
          backupName: backup.name,
          backupRequired: false,
          backupSha256: backup.sha256,
          backupSizeBytes: backup.sizeBytes,
          instanceId: backup.instanceId,
          schemaVersion: backup.schemaVersion,
          retainedCount: 1,
        })}\n`,
      );
      writeFileSync(publicationLockPath(backupDir), "corrupt-publication-lock");
      const lockedHealth = inspectBackupHealth(
        { dataDirectory: dataDir, backupDirectory: backupDir, intervalMilliseconds: 86_400_000, keepCount: 7 },
        now + 1_000,
      );
      assert.equal(lockedHealth.recovery_required, true);
      assert.equal(lockedHealth.ok, false);
    } finally {
      db.close();
    }
  });

  it("keeps read-only backup health side-effect free and isolates invalid-calendar-date filenames", async () => {
    const missingBackupDir = join(tempDir("perpay-reg-ro-health-"), "never-created");
    const syncHealth = inspectBackupHealth(
      { backupDirectory: missingBackupDir, intervalMilliseconds: 86_400_000, keepCount: 7 },
      Date.now(),
    );
    assert.equal(syncHealth.ok, false);
    assert.equal(existsSync(missingBackupDir), false, "inspectBackupHealth must not create missing dir");

    const cliHealthCode = await captureStdout(async () => {
      const code = await runBackupCommand(["health"], {
        PERPAY_DATA_DIR: tempDir("perpay-reg-ro-data-"),
        PERPAY_BACKUP_DIR: missingBackupDir,
      });
      assert.equal(code, 1);
    });
    assert.ok(cliHealthCode.length > 0);
    assert.equal(existsSync(missingBackupDir), false, "CLI backup-runner health must not create missing dir");

    // Plant an invalid calendar date filename (2026-02-31) alongside a valid backup.
    const dataDir = tempDir("perpay-reg-bad-date-data-");
    const backupDir = tempDir("perpay-reg-bad-date-bak-");
    const db = await AppDatabase.open(join(dataDir, "perpay.sqlite3"), { masterKey: keyMaster });
    await new IdentityService(db).setupAdmin(HTTP_TEST_ADMIN_PASSWORD);
    db.write((connection) => {
      ensureRuntimeMasterKeyGuard(connection, new RuntimeSecretCipher(keyMaster, db.instanceId()));
    });
    const now = Date.now();
    try {
      const validBackup = await createOperationalBackup({
        dataDirectory: dataDir,
        backupDirectory: backupDir,
        now,
      });
      const invalidDateName = `perpay.sqlite3.backup-2026-02-31T00-00-00.000Z-${randomUUID()}.sqlite3`;
      const invalidDatePath = join(backupDir, invalidDateName);
      writeFileSync(invalidDatePath, "not-a-valid-date-backup", { mode: 0o600 });

      const artifacts = listLocalBackupArtifacts(backupDir, now + 1_000);
      assert.equal(artifacts.length, 2);
      const validArtifact = artifacts.find((a) => a.name === validBackup.name);
      const invalidArtifact = artifacts.find((a) => a.name === invalidDateName);
      assert.equal(validArtifact?.status, "verified");
      assert.equal(invalidArtifact?.status, "invalid");
      assert.ok(invalidArtifact?.sha256);

      // Retention must also survive invalid calendar date filenames without crashing.
      const pruned = pruneLocalBackups(
        backupDir,
        7,
        now + 1_000,
        validBackup.name,
        validBackup.instanceId ?? undefined,
      );
      assert.equal(pruned.kept.some((k) => k.name === validBackup.name), true);
      assert.equal(pruned.blocked.some((b) => b.name === invalidDateName), true);

      // Explicit operator deletion of the invalid-calendar-date artifact must succeed cleanly.
      const deleted = deleteLocalBackupArtifact(backupDir, invalidDateName, invalidArtifact!.sha256!);
      assert.equal(deleted.name, invalidDateName);
      assert.equal(existsSync(invalidDatePath), false);
    } finally {
      db.close();
    }
  });

  it("aligns CLI and async backup health with restore preflight (future filename, bitflip, masterKey, instance mismatch)", async () => {
    const dataDir = tempDir("perpay-reg-health-parity-data-");
    const backupDir = tempDir("perpay-reg-health-parity-bak-");
    const db = await AppDatabase.open(join(dataDir, "perpay.sqlite3"), { masterKey: keyMaster });
    const identity = new IdentityService(db);
    await identity.initialize();
    await identity.setupAdmin(HTTP_TEST_ADMIN_PASSWORD);
    db.write((connection) => {
      ensureRuntimeMasterKeyGuard(connection, new RuntimeSecretCipher(keyMaster, db.instanceId()));
    });
    const now = Date.now();
    try {
      const backup = await createOperationalBackup({
        dataDirectory: dataDir,
        backupDirectory: backupDir,
        now,
      });
      const writeState = (overrides: Record<string, unknown> = {}) => {
        writeFileSync(
          join(backupDir, "perpay-local-backup-state.json"),
          `${JSON.stringify({
            version: 2,
            intervalMilliseconds: 86_400_000,
            keepCount: 7,
            lastAttemptAt: now,
            lastSuccessAt: now,
            lastErrorAt: null,
            lastErrorStage: null,
            backupName: backup.name,
            backupRequired: false,
            backupSha256: backup.sha256,
            backupSizeBytes: backup.sizeBytes,
            instanceId: backup.instanceId,
            schemaVersion: backup.schemaVersion,
            retainedCount: 1,
            ...overrides,
          })}\n`,
          { mode: 0o600 },
        );
      };
      writeState();

      // 1. Future-dated backup filename must report backup_available: false even when state.lastSuccessAt <= now.
      const futureHealth = inspectBackupHealth(
        { dataDirectory: dataDir, backupDirectory: backupDir, intervalMilliseconds: 86_400_000, keepCount: 7 },
        now - 10_000,
      );
      assert.equal(futureHealth.backup_available, false);
      assert.equal(futureHealth.ok, false);

      // 2. Async provider with WRONG masterKey must report backup_available: false, ok: false!
      const wrongMasterKey = Buffer.alloc(32, 0x77);
      const wrongKeyProvider = createAsyncBackupHealthProvider(
        { dataDirectory: dataDir, backupDirectory: backupDir, masterKey: wrongMasterKey, intervalMilliseconds: 86_400_000, keepCount: 7 },
        { clock: () => now + 1_000 },
      );
      const wrongKeyHealth = await wrongKeyProvider();
      assert.equal(wrongKeyHealth.backup_available, false);
      assert.equal(wrongKeyHealth.ok, false);

      // 3. Async provider with MATCHING masterKey must report healthy + content_verified_at!
      const rightKeyProvider = createAsyncBackupHealthProvider(
        { dataDirectory: dataDir, backupDirectory: backupDir, masterKey: keyMaster, intervalMilliseconds: 86_400_000, keepCount: 7 },
        { clock: () => now + 1_000 },
      );
      const rightKeyHealth = await rightKeyProvider();
      assert.equal(rightKeyHealth.backup_available, true);
      assert.equal(rightKeyHealth.ok, true);
      assert.equal(typeof rightKeyHealth.content_verified_at, "number");

      // 4. HTTP currentBackupHealth must force backup_available: false when instance_matches === false.
      const f = await createSitePaymentFixture();
      try {
        const login = await f.identity.login(HTTP_TEST_ADMIN_PASSWORD);
        const cookie = `perpay_session=${login.sessionToken}`;
        const app = createApp({
          ...f,
          startedAt: new Date(now),
          backupHealth: async () => ({
            ...rightKeyHealth,
            instance_id: "e".repeat(32), // foreign instance
            backup_available: true,
            ok: true,
          }),
        });
        const statusRes = await app.request("/api/admin/v1/system/status", { headers: { cookie } });
        assert.equal(statusRes.status, 200);
        const body = (await statusRes.json()) as {
          data: { backup: { ok: boolean; instance_matches: boolean; backup_available: boolean } };
        };
        assert.equal(body.data.backup.instance_matches, false);
        assert.equal(body.data.backup.ok, false);
        assert.equal(body.data.backup.backup_available, false);
      } finally {
        f.close();
      }

      // 5. CLI `backup-runner health` must detect same-size in-place bitflip corruption and exit 1.
      const backupPath = join(backupDir, backup.name);
      const originalBytes = readFileSync(backupPath);
      const corruptedBytes = Buffer.from(originalBytes);
      corruptedBytes[corruptedBytes.length - 1] = corruptedBytes[corruptedBytes.length - 1]! ^ 0xff;
      writeFileSync(backupPath, corruptedBytes, { mode: 0o600 });

      let cliExitCode = 0;
      const cliOut = await captureStdout(async () => {
        cliExitCode = await runBackupCommand(["health"], {
          PERPAY_DATA_DIR: dataDir,
          PERPAY_BACKUP_DIR: backupDir,
        });
      });
      assert.equal(cliExitCode, 1);
      const parsedCli = JSON.parse(cliOut) as { ok: boolean; backup_available: boolean };
      assert.equal(parsedCli.ok, false);
      assert.equal(parsedCli.backup_available, false);
    } finally {
      db.close();
    }
  });

  it("defers onBeforePublish until after current-DB quarantine copy completes", async () => {
    const dataDir = tempDir("perpay-reg-quarantine-order-data-");
    const backupDir = tempDir("perpay-reg-quarantine-order-bak-");
    const dbPath = join(dataDir, "perpay.sqlite3");
    const db = await AppDatabase.open(dbPath, { masterKey: keyMaster });
    db.write((connection) => {
      ensureRuntimeMasterKeyGuard(connection, new RuntimeSecretCipher(keyMaster, db.instanceId()));
    });
    const now = Date.now();
    const backup = await createOperationalBackup({
      dataDirectory: dataDir,
      backupDirectory: backupDir,
      now,
    });
    db.close();

    let quarantinePresentBeforePublish = false;
    restoreOperationalBackup({
      dataDirectory: dataDir,
      backupDirectory: backupDir,
      backupName: backup.name,
      expectedSha256: backup.sha256,
      masterKey: keyMaster,
      confirmReplaceCurrentDatabase: true,
      preserveCurrentDatabase: true,
      now: now + 5_000,
      onBeforePublish: () => {
        quarantinePresentBeforePublish = readdirSync(dataDir).some((name) =>
          name.startsWith("perpay.sqlite3.before-restore-"),
        );
      },
    });
    assert.equal(
      quarantinePresentBeforePublish,
      true,
      "onBeforePublish must run only after the safety quarantine copy is durable",
    );
  });

  it("blocks IPv6 full/global-unicast wildcards, supports pre-upgrade allowlist recovery through v54 and restores v54 legacy-allowlist backups", async () => {
    // 1. IPv6 full-space and global-unicast bypasses must be rejected by createIpPolicy(..., true, true).
    assert.throws(() => createIpPolicy(["2000::/3"], true, true), /entire IPv6 space/iu);
    assert.throws(() => createIpPolicy(["2000::/4", "3000::/4"], true, true), /entire IPv6 space/iu);
    assert.throws(
      () => createIpPolicy(["2000::/3", "fc00::/7", "fe80::/10", "::1/128"], true, true),
      /entire IPv6 space/iu,
    );
    assert.doesNotThrow(() => createIpPolicy(["2001:db8::/32", "fc00::/7", "::1/128"], true, true));

    // 2. Build a v52 database with an ENABLED legacy wildcard allowlist (::ffff:0.0.0.0/96)
    //    and updated_at ahead of wall clock (simulating clock rollback).
    const dataDir = tempDir("perpay-reg-v52-legacy-bak-data-");
    const backupDir = tempDir("perpay-reg-v52-legacy-bak-dir-");
    const dbPath = join(dataDir, "perpay.sqlite3");
    const v52 = createV1Database(dbPath, { schemaVersion: 52 });
    const v52InstanceId = v52.owner.instanceId();
    try {
      new RuntimeSettingsStore(v52.owner, keyMaster).initialize();
      const seedNow = Date.now();
      v52.connection
        .prepare(
          `INSERT INTO admin_identity(singleton_key, username, password_hash, session_generation, password_changed_at, created_at, updated_at)
           VALUES (1, 'admin', ?, 1, ?, ?, ?)`,
        )
        .run(`$perpay$scrypt$16384$8$1$${"a".repeat(32)}$${"b".repeat(64)}`, seedNow, seedNow, seedNow);
      v52.connection
        .prepare(
          "UPDATE runtime_configuration SET admin_access = ?, revision = revision + 1, updated_at = ? WHERE singleton_key = 1",
        )
        .run(
          JSON.stringify({ enabled: true, cidrs: ["::ffff:0.0.0.0/96"] }),
          seedNow + 120_000, // ahead of wall clock
        );
    } finally {
      advanceV1Fixture(v52.connection);
      v52.owner.close();
    }
    const raw = new DatabaseSync(dbPath);
    try {
      raw.exec("PRAGMA journal_mode = DELETE;");
    } finally {
      raw.close();
    }

    // 3. Create an operational backup of the v54 DB and verify inspectLocalBackup + restoreOperationalBackup accept it!
    const now = Date.now();
    const backupName = `perpay.sqlite3.backup-${new Date(now).toISOString().replaceAll(":", "-")}-${randomUUID()}.sqlite3`;
    const backupPath = join(backupDir, backupName);
    copyFileSync(dbPath, backupPath);
    const inspected = inspectLocalBackup(backupDir, backupName, now + 1_000);
    assert.equal(inspected.schemaVersion, 54);

    const restoreDir = tempDir("perpay-reg-v52-legacy-restore-");
    const restored = restoreOperationalBackup({
      dataDirectory: restoreDir,
      backupDirectory: backupDir,
      backupName,
      expectedSha256: inspected.sha256,
      masterKey: keyMaster,
      confirmReplaceCurrentDatabase: true,
      now: now + 2_000,
    });
    assert.equal(restored.restoredSchemaVersion, 54);

    // 3b. Also verify interrupted fresh restore finalize succeeds on that v54 legacy-allowlist backup!
    const interruptedDir = tempDir("perpay-reg-v52-legacy-interrupted-");
    const interruptedTarget = join(interruptedDir, "perpay.sqlite3");
    const interruptedStaging = join(interruptedDir, `.perpay.sqlite3.restore-${randomUUID()}.tmp`);
    copyFileSync(backupPath, interruptedStaging);
    linkSync(interruptedStaging, interruptedTarget);
    const interruptedNow = now + 2_000;
    const staleLock = acquireDatabaseMaintenanceLock(
      interruptedTarget,
      `restore-backup:${backupName}`,
      interruptedNow - 7 * 60 * 60 * 1_000,
    );
    const finalizedLock = clearStaleMaintenanceLock({
      dataDirectory: interruptedDir,
      backupDirectory: backupDir,
      lockToken: staleLock.token,
      confirmNoMaintenanceProcess: true,
      finalizeInterruptedFreshRestore: true,
      now: interruptedNow,
    });
    assert.equal(finalizedLock.token, staleLock.token);
    assert.equal(existsSync(interruptedStaging), false);
    assert.equal(existsSync(interruptedTarget), true);

    // 4. First AppDatabase.open migrates v52 -> v54 -> v55 durably, then fails closed with actionable guidance.
    const restoredPath = join(restoreDir, "perpay.sqlite3");
    await assert.rejects(
      () => AppDatabase.open(restoredPath, { masterKey: keyMaster }),
      /disable-admin-allowlist.*inspection_stage=access_settings$/u,
    );

    // 5. Offline disableAdministratorAllowlist succeeds on the migrated v55 DB EVEN when
    //    runtime_configuration.updated_at is ahead of wall clock!
    await disableAdministratorAllowlist({ dataDirectory: restoreDir, confirmed: true });

    // 6. Now AppDatabase.open starts cleanly on the recovered v55 DB!
    const opened = await AppDatabase.open(restoredPath, {
      masterKey: keyMaster,
    });
    try {
      assert.equal(opened.health().ok, true);
      assert.equal(opened.instanceId(), v52InstanceId);
    } finally {
      opened.close();
    }
  });

  it("checks 50-account site readiness in O(1) SQL on GET /api/v2/system/status and 0 extra SQL in collectionCandidates", async () => {
    const f = await createSitePaymentFixture();
    try {
      const site = f.createSite("50-Account Site");
      const accountRefs: Array<{ account_id: string; weight: number }> = [];
      for (let i = 0; i < 50; i += 1) {
        const created = f.accountStore.create(
          {
            name: `Site50 Acc ${i}`,
            enabled: true,
            code_payload: `https://qr.alipay.com/site50_${i}`,
            environment: "PRODUCTION",
            app_id: `202699${String(i).padStart(4, "0")}`,
            platform_public_key: platformPem,
            private_key: privatePem,
          },
          keyAudit(),
        );
        accountRefs.push({ account_id: created.id, weight: 1 });
      }
      const updatedSite = f.sites.update(
        site.clientId,
        {
          revision: site.revision,
          configuration: {
            ...site.configuration,
            collection: { mode: "WEIGHTED", accounts: accountRefs },
          },
        },
        keyAudit(),
      );
      const apiKey = f.sites.rotateSecret(updatedSite.clientId, "api_secret", updatedSite.revision, keyAudit());

      const controller = new RuntimeController({
        epay: f.settingsStore.epayStore()!,
        database: f.database,
        orders: f.orders,
        ledger: new LedgerStore(f.database),
        reconciliation: new ReconciliationStore(f.database),
        webhooks: new WebhookStore(f.database),
        sites: f.sites,
        accounts: () => f.accountStore.snapshots(),
        accountById: (id) => f.accountStore.snapshotById(id),
      });
      const now = f.now();
      const healthy = () => ({
        enabled: true,
        state: "healthy" as const,
        inFlight: false,
        lastAttemptAt: now - 1_000,
        lastSuccessAt: now - 1_000,
        lastErrorCode: null,
        consecutiveFailures: 0,
      });
      const app = createApp({
        ...f,
        startedAt: new Date(now),
        clock: f.now,
        ledgerHealth: healthy,
        reconciliationHealth: () => ({ ...healthy(), pendingOrders: 0, continuationPending: false }),
        accountHealth: (id) => controller.accountHealth(id),
        accountHealthMap: () => controller.accountHealthMap(),
      });

      const originalPrepare = DatabaseSync.prototype.prepare;
      let preparedCount = 0;
      DatabaseSync.prototype.prepare = function patchedPrepare(...args: Parameters<typeof originalPrepare>) {
        preparedCount += 1;
        return originalPrepare.apply(this, args);
      };
      try {
        const measureStatusSql = async () => {
          const target = "/api/v2/system/status";
          const signed = signFixtureRequest({
            clientId: updatedSite.clientId,
            secret: apiKey.secret,
            method: "GET",
            target,
            body: Buffer.alloc(0),
            timestamp: String(Math.floor(Date.now() / 1000)),
            nonce: randomBytes(32).toString("base64url"),
          });
          preparedCount = 0;
          const res = await app.request(target, {
            headers: {
              "x-perpay-key-id": signed.keyId,
              "x-perpay-client-id": signed.clientId,
              "x-perpay-timestamp": signed.timestamp,
              "x-perpay-nonce": signed.nonce,
              "x-perpay-signature": signed.signature,
            },
          });
          assert.equal(res.status, 200);
          const body = (await res.json()) as { data: { status: string; code: string } };
          assert.equal(body.data.status, "not_ready");
          assert.equal(body.data.code, "alipay_accounts_unavailable");
          return preparedCount;
        };

        // 1. Worst-case GET /api/v2/system/status with 50 unavailable accounts (must be O(1), far below 300+ per-account loop)
        const sqlAt50 = await measureStatusSql();
        // Add 30 more accounts to the site (total 80) and confirm prepared SQL stays constant (O(1))!
        const extraRefs: Array<{ account_id: string; weight: number }> = [...accountRefs];
        DatabaseSync.prototype.prepare = originalPrepare;
        for (let i = 50; i < 80; i += 1) {
          const created = f.accountStore.create(
            {
              name: `Site80 Acc ${i}`,
              enabled: true,
              code_payload: `https://qr.alipay.com/site80_${i}`,
              environment: "PRODUCTION",
              app_id: `202699${String(i).padStart(4, "0")}`,
              platform_public_key: platformPem,
              private_key: privatePem,
            },
            keyAudit(),
          );
          extraRefs.push({ account_id: created.id, weight: 1 });
        }
        const site80 = f.sites.update(
          updatedSite.clientId,
          {
            revision: updatedSite.revision + 1,
            configuration: {
              ...updatedSite.configuration,
              collection: { mode: "WEIGHTED", accounts: extraRefs },
            },
          },
          keyAudit(),
        );
        DatabaseSync.prototype.prepare = function patchedPrepare2(...args: Parameters<typeof originalPrepare>) {
          preparedCount += 1;
          return originalPrepare.apply(this, args);
        };
        const sqlAt80 = await measureStatusSql();
        assert.ok(
          sqlAt80 - sqlAt50 <= 5,
          `expected O(1) SQL growth from 50 to 80 accounts on /api/v2/system/status, got ${sqlAt50} -> ${sqlAt80}`,
        );

        // 2. collectionCandidates using accountHealthForSnapshot must prepare 0 extra SQL after snapshots().
        const allSnapshots = f.accountStore.snapshots();
        preparedCount = 0;
        collectionCandidates(
          site80.configuration.collection,
          allSnapshots,
          (id, snap) => (snap ? controller.accountHealthForSnapshot(snap) : controller.accountHealth(id)).collectionReady,
        );
        assert.equal(preparedCount, 0, "accountHealthForSnapshot must prepare 0 SQL statements");
      } finally {
        DatabaseSync.prototype.prepare = originalPrepare;
        await controller.stop();
      }
    } finally {
      f.close();
    }
  });
});

async function captureStdout(action: () => Promise<unknown>): Promise<string> {
  const originalWrite = process.stdout.write;
  let output = "";
  const replacement = ((chunk: string | Uint8Array) => {
    output += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    return true;
  }) as typeof process.stdout.write;
  Reflect.set(process.stdout, "write", replacement);
  try {
    await action();
  } finally {
    Reflect.set(process.stdout, "write", originalWrite);
  }
  return output.trim();
}
