import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import fs, { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { AlipayAccountStore } from "../src/alipay-accounts/store.ts";
import { loadConfig, type AppConfig } from "../src/config.ts";
import { AppDatabase } from "../src/database/database.ts";
import { UPGRADE_MIGRATIONS } from "../src/database/migrations.ts";
import { IdentityService } from "../src/identity/service.ts";
import { LedgerStore } from "../src/ledger/store.ts";
import { createOrderRequestSchema } from "../src/orders/model.ts";
import { OrderService } from "../src/orders/service.ts";
import {
  RuntimeSettingsService,
  RuntimeSettingsStore,
} from "../src/settings/index.ts";
import { DATABASE_COMPATIBILITY } from "../src/version.ts";
import { seedFixedSite } from "./fixed-site-fixture.ts";
import { createV1Database } from "./v1-schema-fixture.ts";

const COLLECTION_CODE = "https://qr.alipay.com/recovery-test";
const PROVIDER_IDENTITY = {
  providerAccountKey: "primary",
  providerKind: "alipay",
  endpoint: "https://openapi.alipay.com",
  externalAccountId: "2026000000000000",
} as const;
const RECOVERY_APPLICATION_KEYS = generateKeyPairSync("rsa", { modulusLength: 2_048 });
const RECOVERY_PLATFORM_KEYS = generateKeyPairSync("rsa", { modulusLength: 2_048 });

describe("database recovery boundaries", () => {
  it("rejects a conflict operation whose canonical request evidence was changed", async () => {
    await withDirectory("perpay-conflict-operation-tamper-", async (directory) => {
      const databasePath = join(directory, "database.sqlite3");
      const database = await AppDatabase.open(databasePath);
      try {
        const store = new LedgerStore(database);
        const now = Date.now();
        store.bindProviderIdentity({
          providerAccountKey: "primary",
          providerKind: "alipay",
          endpoint: "https://openapi.alipay.com",
          externalAccountId: "2026000000000000",
        }, now);
        const conflict = recordInvalidAmountConflict(store, now, "operation-tamper");
        store.resolveConflict({
          conflictOperationId: randomUUID(),
          conflictId: conflict.conflictId,
          action: "ACKNOWLEDGE_ISOLATED",
          actorId: "admin",
          reason: "retain malformed provider evidence without posting it",
          now: now + 2,
        });
      } finally {
        database.close();
      }

      const raw = new DatabaseSync(databasePath);
      try {
        const trigger = raw.prepare(
          `SELECT sql FROM sqlite_schema
            WHERE type = 'trigger' AND name = 'ledger_conflict_operations_no_update'`,
        ).get() as { sql: string } | undefined;
        assert.ok(trigger?.sql);
        raw.exec("DROP TRIGGER ledger_conflict_operations_no_update");
        try {
          raw.exec("UPDATE ledger_conflict_operations SET request_json = '{}'");
        } finally {
          raw.exec(trigger.sql);
        }
      } finally {
        raw.close();
      }

      await assert.rejects(
        () => AppDatabase.open(databasePath),
        /domain_violations=[1-9][0-9]*/,
      );
    });
  });

  it("rejects a missing migration-owned trigger even when migration checksums remain valid", async () => {
    await withDirectory("perpay-schema-catalog-", async (directory) => {
      const databasePath = join(directory, "database.sqlite3");
      const database = await AppDatabase.open(databasePath);
      database.close();

      const raw = new DatabaseSync(databasePath);
      raw.exec("DROP TRIGGER webhook_attempts_no_delete");
      raw.close();

      await assert.rejects(() => AppDatabase.open(databasePath), /schema=invalid/);
    });
  });

  it("does not replace a lost checkout token key after orders exist", async () => {
    await withOrderDatabase("perpay-key-loss-", async ({ databasePath, close }) => {
      close();
      const raw = new DatabaseSync(databasePath);
      try {
        raw.exec("PRAGMA foreign_keys = OFF");
        withTriggerDisabled(raw, "checkout_token_keys_no_delete", () => {
          raw.exec("DELETE FROM checkout_token_keys");
        });
      } finally {
        raw.close();
      }

      await assert.rejects(
        () => AppDatabase.open(databasePath),
        /checkout token key is missing from a database that already contains orders/,
      );
    });
  });

  it("rejects a checkout key that cannot reproduce persisted token digests", async () => {
    await withOrderDatabase("perpay-key-mismatch-", async ({ databasePath, close }) => {
      close();
      const raw = new DatabaseSync(databasePath);
      withTriggerDisabled(raw, "checkout_token_keys_valid_update", () => {
        raw.exec("UPDATE checkout_token_keys SET key_material = zeroblob(32)");
      });
      raw.close();

      await assert.rejects(
        () => AppDatabase.open(databasePath),
        /checkout token key history does not match persisted checkout sessions/,
      );
    });
  });

  it("rejects a checkout session rebound to a different valid key version", async () => {
    await withOrderDatabase("perpay-key-version-tamper-", async ({ databasePath, close }) => {
      close();
      const raw = new DatabaseSync(databasePath, { enableForeignKeyConstraints: true });
      try {
        const active = raw
          .prepare(
            `SELECT key_version, activated_at
               FROM checkout_token_keys
              WHERE retired_at IS NULL`,
          )
          .get() as { key_version: bigint | number; activated_at: bigint | number };
        const version = Number(active.key_version);
        const rotatedAt = Number(active.activated_at) + 1;
        raw.exec("BEGIN IMMEDIATE");
        try {
          raw.prepare(
            "UPDATE checkout_token_keys SET retired_at = ? WHERE key_version = ?",
          ).run(rotatedAt, version);
          raw.prepare(
            `INSERT INTO checkout_token_keys(
               key_version, key_material, activated_at, retired_at
             ) VALUES (?, ?, ?, NULL)`,
          ).run(version + 1, Buffer.alloc(32, 9), rotatedAt);
          raw.exec("COMMIT");
        } catch (error) {
          if (raw.isTransaction) raw.exec("ROLLBACK");
          throw error;
        }
        withTriggerDisabled(raw, "checkout_sessions_no_update", () => {
          raw.prepare("UPDATE checkout_sessions SET token_key_version = ?")
            .run(version + 1);
        });
      } finally {
        raw.close();
      }

      await assert.rejects(
        () => AppDatabase.open(databasePath),
        /checkout token key history does not match persisted checkout sessions/,
      );
    });
  });

  it("rejects a collection payload that no longer matches its persisted fingerprints", async () => {
    await withOrderDatabase("perpay-profile-mismatch-", async ({ databasePath, close }) => {
      close();
      const raw = new DatabaseSync(databasePath);
      withTriggerDisabled(raw, "collection_profiles_no_update", () => {
        raw.prepare("UPDATE collection_profiles SET code_payload = ?")
          .run("https://qr.local.invalid/tampered-payload");
      });
      raw.close();

      await assert.rejects(() => AppDatabase.open(databasePath), /domain_violations=1/);
    });
  });

  it("restores an order and its stable checkout token from a self-contained backup", async () => {
    await withOrderDatabase(
      "perpay-order-backup-",
      async ({ database, databasePath, config, order, close, directory }) => {
        const backupPath = join(directory, "backups", "order.sqlite3");
        await database.backupDetailed(backupPath);
        const backupNames = readdirSync(join(directory, "backups"));
        assert.deepEqual(backupNames, ["order.sqlite3"]);
        close();

        const restored = await AppDatabase.open(backupPath);
        try {
          const restoredSettings = runtimeSettings(restored, config);
          restoredSettings.initialize();
          const restoredOrders = new OrderService(
            restored,
            () => restoredSettings.instanceSnapshot(),
            undefined,
            restoredSettings.siteStore()!,
            "default",
            { accounts: () => restoredSettings.accountService()!.store().snapshots() },
          );
          restoredOrders.initialize();
          const restoredOrder = restoredOrders.getByMerchantOrderNumber("recovery-1");
          assert.equal(restoredOrder.orderId, order.orderId);
          assert.equal(restoredOrder.checkoutToken, order.checkoutToken);
        } finally {
          restored.close();
        }
        assert.equal(
          existsSync(
            `${databasePath}.pre-migration-v${DATABASE_COMPATIBILITY.maximum}-to-v${DATABASE_COMPATIBILITY.maximum}.sqlite3`,
          ),
          false,
        );
      },
    );
  });

  it("replaces one stable pre-migration backup instead of accumulating on restart failure", async () => {
    await withDirectory("perpay-migration-retry-", async (directory) => {
      const databasePath = join(directory, "database.sqlite3");
      createV1Database(databasePath, { schemaVersion: 54 }).owner.close();
      const migration = UPGRADE_MIGRATIONS.find((item) => item.version === 55) as { sql: string };
      const originalSql = migration.sql;
      migration.sql = `${originalSql}\nTHIS IS NOT VALID SQL;`;
      try {
        await assert.rejects(() => AppDatabase.open(databasePath), /database migration 55/);
        await assert.rejects(() => AppDatabase.open(databasePath), /database migration 55/);
      } finally {
        migration.sql = originalSql;
      }

      assert.deepEqual(
        readdirSync(directory).filter((name) => name.includes("pre-migration")),
        [`database.sqlite3.pre-migration-v54-to-v${DATABASE_COMPATIBILITY.maximum}.sqlite3`],
      );
    });
  });

  it("does not migrate when either pre-migration backup publication cannot be synced", async () => {
    for (const failingDirectorySync of [1, 2]) {
      await withDirectory(`perpay-migration-fsync-${failingDirectorySync}-`, async (directory) => {
        const databasePath = join(directory, "database.sqlite3");
        createV1Database(databasePath, { schemaVersion: 54 }).owner.close();

        const originalFsyncSync = fs.fsyncSync;
        let directorySyncs = 0;
        const hookedFsyncSync = ((fileDescriptor: number) => {
          if (fs.fstatSync(fileDescriptor).isDirectory()) {
            directorySyncs += 1;
            if (directorySyncs === failingDirectorySync) {
              throw Object.assign(new Error("injected directory fsync failure"), { code: "EIO" });
            }
          }
          return originalFsyncSync(fileDescriptor);
        }) as typeof fs.fsyncSync;
        assert.equal(Reflect.set(fs, "fsyncSync", hookedFsyncSync), true);
        syncBuiltinESMExports();
        try {
          await assert.rejects(
            () => AppDatabase.open(databasePath),
            /injected directory fsync failure/,
          );
        } finally {
          assert.equal(Reflect.set(fs, "fsyncSync", originalFsyncSync), true);
          syncBuiltinESMExports();
        }
        assert.equal(directorySyncs, failingDirectorySync);

        const unchanged = new DatabaseSync(databasePath, { readOnly: true, readBigInts: true });
        try {
          assert.equal(
            Number((unchanged.prepare(
              "SELECT MAX(version) AS version FROM schema_migrations",
            ).get() as { version: bigint }).version),
            54,
          );
          assert.equal(
            Number((unchanged.prepare(
              "SELECT COUNT(*) AS count FROM app_lease",
            ).get() as { count: bigint }).count),
            0,
          );
        } finally {
          unchanged.close();
        }
        const backupNames = readdirSync(directory)
          .filter((name) => name.includes("pre-migration"));
        assert.deepEqual(
          backupNames,
          failingDirectorySync === 1
            ? []
            : [`database.sqlite3.pre-migration-v54-to-v${DATABASE_COMPATIBILITY.maximum}.sqlite3`],
        );
      });
    }
  });
});

async function withOrderDatabase(
  prefix: string,
  operation: (context: {
    readonly directory: string;
    readonly databasePath: string;
    readonly database: AppDatabase;
    readonly config: AppConfig;
    readonly settings: RuntimeSettingsService;
    readonly order: ReturnType<OrderService["get"]>;
    readonly close: () => void;
  }) => Promise<void>,
): Promise<void> {
  await withDirectory(prefix, async (directory) => {
    const databasePath = join(directory, "database.sqlite3");
    const config = testConfig(directory);
    const database = await AppDatabase.open(databasePath);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      database.close();
    };
    try {
      const identity = new IdentityService(database, config);
      await identity.initialize();
      const settings = configureRuntimeSettings(database, config);
      const orders = new OrderService(
        database,
        () => settings.instanceSnapshot(),
        undefined,
        settings.siteStore() ?? undefined,
        "default",
        { accounts: () => settings.accountService()!.store().snapshots() },
      );
      orders.initialize();
      const created = orders.create(
        createOrderRequestSchema.parse({
          idempotency_key: "recovery-idempotency-1",
          merchant_order_no: "recovery-1",
          amount_cents: 10_000,
          product_name: "recovery boundary",
        }),
      );
      await operation({
        directory,
        databasePath,
        database,
        config,
        settings,
        order: created.order,
        close,
      });
    } finally {
      close();
    }
  });
}

async function withDirectory(
  prefix: string,
  operation: (directory: string) => Promise<void>,
): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  try {
    await operation(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function testConfig(directory: string): AppConfig {
  return loadConfig({
    PERPAY_MASTER_KEY: "31".repeat(32),
    PERPAY_DATA_DIR: join(directory, "data"),
    PERPAY_BACKUP_DIR: join(directory, "backup-volume"),
  });
}

function runtimeSettings(
  database: AppDatabase,
  config: AppConfig,
): RuntimeSettingsService {
  return new RuntimeSettingsService({
    store: new RuntimeSettingsStore(database, config.masterKey),
  });
}

function configureRuntimeSettings(
  database: AppDatabase,
  config: AppConfig,
): RuntimeSettingsService {
  const store = new RuntimeSettingsStore(database, config.masterKey);
  store.initialize();
  const audit = {
    actorId: "admin",
    requestId: "database-recovery-settings",
    remoteAddressHash: "a".repeat(64),
  };
  store.saveCollectionPolicy({
    revision: 0,
    timeout_milliseconds: 8_000,
    scan_interval_seconds: 10,
    active_scan_interval_seconds: 10,
    minimum_scan_interval_seconds: 10,
    safety_lag_seconds: 10,
    maximum_success_age_seconds: 60,
  }, audit);
  const accountStore = new AlipayAccountStore(database, config.masterKey);
  const createdAccount = accountStore.create({
    name: "Recovery Account",
    enabled: true,
    code_payload: COLLECTION_CODE,
    environment: "PRODUCTION",
    app_id: PROVIDER_IDENTITY.externalAccountId,
    private_key: RECOVERY_APPLICATION_KEYS.privateKey
      .export({ format: "pem", type: "pkcs8" })
      .toString(),
    platform_public_key: RECOVERY_PLATFORM_KEYS.publicKey
      .export({ format: "pem", type: "spki" })
      .toString(),
  }, audit);
  seedFixedSite(database, "default", Date.now(), config.masterKey);
  store.siteStore()!.rotateSecret("default", "api_secret", 0, audit);
  const site = store.siteStore()!.get("default")!;
  store.siteStore()!.update("default", {
    revision: site.revision,
    configuration: {
      ...site.configuration,
      collection: { mode: "FIXED", accounts: [{ account_id: createdAccount.id, weight: 1 }] },
    },
  }, audit);
  const settings = new RuntimeSettingsService({ store });
  settings.initialize();
  return settings;
}

function recordInvalidAmountConflict(
  store: LedgerStore,
  startedAt: number,
  suffix: string,
) {
  const run = store.startIngestRun({
    start: "2026-08-16 00:00:00",
    end: "2026-08-16 01:00:00",
    pageSize: 1,
    now: startedAt,
  });
  const externalEventId = `invalid-amount-${suffix}`;
  const result = store.recordPage({
    ingestRunId: run.ingestRunId,
    page: {
      pageNo: 1,
      pageSize: 1,
      totalSize: 1,
      hasMore: false,
      details: [{
        raw: {
          account_log_id: externalEventId,
          amount: "1.001",
          direction: "CREDIT",
          occurred_at: "2026-08-16 00:01:00",
        },
        accountLogId: externalEventId,
        occurredAt: "2026-08-16 00:01:00",
        amount: "1.001",
        direction: "CREDIT",
        alipayOrderNo: `platform-${externalEventId}`,
        merchantOrderNo: null,
        transMemo: null,
        otherAccount: null,
      }],
    },
    evidence: {
      httpStatus: 200,
      headers: { "alipay-request-id": `trace-${suffix}` },
      body: JSON.stringify({ external_event_id: externalEventId, amount: "1.001" }),
      traceId: `trace-${suffix}`,
      signatureVerified: true,
    },
    now: startedAt + 1,
  });
  const normalized = result.normalized[0];
  if (!normalized || normalized.kind !== "isolated") {
    throw new Error(`expected an isolated conflict, received ${normalized?.kind ?? "missing"}`);
  }
  return normalized.conflict;
}

function withTriggerDisabled(
  connection: DatabaseSync,
  triggerName: string,
  mutation: () => void,
): void {
  const row = connection
    .prepare("SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND name = ?")
    .get(triggerName) as { sql: string } | undefined;
  assert.ok(row?.sql);
  connection.exec(`DROP TRIGGER ${triggerName}`);
  try {
    mutation();
  } finally {
    connection.exec(row.sql);
  }
}
