import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { AppDatabase, sha256FileSync } from "../src/database/database.ts";

describe("AppDatabase", () => {
  it("migrates once and preserves the instance identity", async () => {
    const directory = mkdtempSync(join(tmpdir(), "perpay-db-"));
    const databasePath = join(directory, "database.sqlite3");
    try {
      const first = await AppDatabase.open(databasePath);
      const instanceId = first.instanceId();
      const checkoutTokenKey = first.read((connection) =>
        (connection
          .prepare(
            `SELECT hex(key_material) AS value
               FROM checkout_token_keys
              WHERE retired_at IS NULL`,
          )
          .get() as { value: string }).value,
      );
      assert.match(checkoutTokenKey, /^[0-9A-F]{64}$/);
      assert.deepEqual(first.health(), { ok: true, result: "ok" });
      assert.deepEqual(first.integrityCheck(), {
        ok: true,
        quickCheck: "ok",
        foreignKeyViolations: 0,
        domainViolations: 0,
        schema: "ok",
      });

      await assert.rejects(() => AppDatabase.open(databasePath), /already owns the database lease/);
      first.close();

      const reopened = await AppDatabase.open(databasePath);
      assert.equal(reopened.instanceId(), instanceId);
      assert.equal(
        reopened.read((connection) =>
          (connection
            .prepare(
              `SELECT hex(key_material) AS value
                 FROM checkout_token_keys
                WHERE retired_at IS NULL`,
            )
            .get() as { value: string }).value,
        ),
        checkoutTokenKey,
      );
      assert.deepEqual(reopened.health(), { ok: true, result: "ok" });
      reopened.close();
    } finally {
      rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("creates a consistent online backup that can be reopened", async () => {
    const directory = mkdtempSync(join(tmpdir(), "perpay-backup-"));
    const databasePath = join(directory, "database.sqlite3");
    const backupPath = join(directory, "backup", "database.sqlite3");
    try {
      const source = await AppDatabase.open(databasePath);
      const instanceId = source.instanceId();
      const backup = await source.backupDetailed(backupPath);
      assert.ok(backup.pages > 0);
      assert.match(backup.sha256, /^[0-9a-f]{64}$/);
      assert.equal(backup.targetPath, backupPath);
      assert.equal(
        readdirSync(join(directory, "backup")).some(
          (name) => name.includes(".tmp") || name.endsWith("-wal") || name.endsWith("-shm"),
        ),
        false,
      );
      source.close();

      const restored = await AppDatabase.open(backupPath);
      assert.equal(restored.instanceId(), instanceId);
      assert.deepEqual(restored.health(), { ok: true, result: "ok" });
      restored.close();
    } finally {
      rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("compacts reclaimed pages in a restorable backup without rewriting the live database", async () => {
    const directory = mkdtempSync(join(tmpdir(), "perpay-compact-backup-"));
    const databasePath = join(directory, "database.sqlite3");
    const backupPath = join(directory, "backup", "database.sqlite3");
    const source = await AppDatabase.open(databasePath);
    try {
      const instanceId = source.instanceId();
      source.write(connection => {
        connection.exec("CREATE TABLE backup_padding(value BLOB); INSERT INTO backup_padding VALUES (zeroblob(12582912)); DROP TABLE backup_padding");
      });
      const sourcePages = source.read(connection => Number(connection.prepare("PRAGMA page_count").get()!.page_count));
      const sourceFreePages = source.read(connection => Number(connection.prepare("PRAGMA freelist_count").get()!.freelist_count));
      assert.ok(sourceFreePages > sourcePages / 2);

      const backup = await source.backupDetailed(backupPath);
      assert.ok(backup.pages < sourcePages / 2);
      assert.equal(backup.sha256, sha256FileSync(backupPath));
      assert.equal(source.read(connection => Number(connection.prepare("PRAGMA page_count").get()!.page_count)), sourcePages);
      assert.equal(source.read(connection => Number(connection.prepare("PRAGMA freelist_count").get()!.freelist_count)), sourceFreePages);
      assert.deepEqual(readdirSync(join(directory, "backup")), ["database.sqlite3"]);

      const restored = await AppDatabase.open(backupPath);
      try {
        assert.equal(restored.instanceId(), instanceId);
        assert.equal(restored.integrityCheck().ok, true);
        assert.equal(restored.read(connection => Number(connection.prepare("PRAGMA freelist_count").get()!.freelist_count)), 0);
        const pageSize = restored.read(connection => Number(connection.prepare("PRAGMA page_size").get()!.page_size));
        assert.equal(statSync(backupPath).size, backup.pages * pageSize);
      } finally { restored.close(); }
    } finally {
      source.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("does not amplify a valid long backup target into an overlong temporary path", async () => {
    const directory = mkdtempSync(join(tmpdir(), "perpay-long-backup-"));
    const databasePath = join(directory, "database.sqlite3");
    const backupDirectory = join(directory, "backup");
    const targetLength = 230;
    const suffix = ".sqlite3";
    const nameLength = targetLength - backupDirectory.length - 1;
    assert.ok(nameLength > suffix.length);
    const name = `${"b".repeat(nameLength - suffix.length)}${suffix}`;
    const backupPath = join(backupDirectory, name);
    assert.equal(backupPath.length, targetLength);
    assert.ok(join(backupDirectory, `.${name}.${"0".repeat(36)}.tmp`).length >= 260);

    const database = await AppDatabase.open(databasePath);
    try {
      const backup = await database.backupDetailed(backupPath);
      assert.equal(backup.targetPath, backupPath);
      assert.equal(existsSync(backupPath), true);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("recovers an expired lease left by a crashed process", async () => {
    const directory = mkdtempSync(join(tmpdir(), "perpay-stale-lease-"));
    const databasePath = join(directory, "database.sqlite3");
    try {
      const database = await AppDatabase.open(databasePath);
      database.close();
      const raw = new DatabaseSync(databasePath);
      raw.prepare(
        "INSERT INTO app_lease(lease_key, owner_token, owner_pid, owner_host, acquired_at, expires_at) VALUES (1, 'stale', 1, 'old', 0, ?)",
      ).run(Date.now() - 1);
      raw.close();

      const recovered = await AppDatabase.open(databasePath);
      assert.deepEqual(recovered.health(), { ok: true, result: "ok" });
      recovered.close();
    } finally {
      rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("renews its lease before committing a long synchronous write", async () => {
    const directory = mkdtempSync(join(tmpdir(), "perpay-write-lease-"));
    const databasePath = join(directory, "database.sqlite3");
    try {
      const database = await AppDatabase.open(databasePath);
      database.write((connection) => {
        connection.prepare(
          "UPDATE app_lease SET expires_at = ? WHERE lease_key = 1",
        ).run(Date.now() - 1);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
      });
      assert.deepEqual(database.health(), { ok: true, result: "ok" });
      database.close();
    } finally {
      rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("reports not ready when the persisted order clock is too far ahead", async () => {
    const directory = mkdtempSync(join(tmpdir(), "perpay-order-clock-health-"));
    const databasePath = join(directory, "database.sqlite3");
    try {
      const database = await AppDatabase.open(databasePath);
      database.write((connection) => {
        connection
          .prepare("UPDATE order_clock SET last_now_ms = ? WHERE singleton_key = 1")
          .run(Date.now() + 10 * 60 * 1000);
      });
      assert.deepEqual(database.health(), { ok: false, result: "order_clock_ahead" });
      database.close();
    } finally {
      rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("returns a stable code instead of exposing database probe errors", async () => {
    const directory = mkdtempSync(join(tmpdir(), "perpay-database-health-error-"));
    const databasePath = join(directory, "database.sqlite3");
    try {
      const database = await AppDatabase.open(databasePath);
      database.read((connection) => {
        connection.exec("ALTER TABLE app_lease RENAME TO app_lease_probe_failure");
      });
      try {
        assert.deepEqual(database.health(), { ok: false, result: "database_probe_failed" });
      } finally {
        const repair = new DatabaseSync(databasePath);
        try {
          repair.exec("ALTER TABLE app_lease_probe_failure RENAME TO app_lease");
        } finally {
          repair.close();
          database.close();
        }
      }
    } finally {
      rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("rejects a changed applied migration checksum", async () => {
    const directory = mkdtempSync(join(tmpdir(), "perpay-checksum-"));
    const databasePath = join(directory, "database.sqlite3");
    try {
      const database = await AppDatabase.open(databasePath);
      database.close();
      const raw = new DatabaseSync(databasePath);
      const updated = raw.prepare("UPDATE schema_migrations SET checksum = 'changed' WHERE version = (SELECT MAX(version) FROM schema_migrations)").run();
      assert.equal(Number(updated.changes), 1);
      raw.close();
      await assert.rejects(() => AppDatabase.open(databasePath), /migration checksum mismatch/);
      assert.equal(existsSync(`${databasePath}-wal`), false);
    } finally {
      rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("refuses startup when cross-table domain state has been externally damaged", async () => {
    const directory = mkdtempSync(join(tmpdir(), "perpay-domain-integrity-"));
    const databasePath = join(directory, "database.sqlite3");
    try {
      const database = await AppDatabase.open(databasePath);
      database.close();
      const raw = new DatabaseSync(databasePath);
      raw.exec("DROP TRIGGER order_clock_no_delete");
      raw.exec("DELETE FROM order_clock");
      raw.close();

      await assert.rejects(
        () => AppDatabase.open(databasePath),
        /schema=invalid/,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("rolls back the entire pending migration batch atomically when a later migration fails", async () => {
    const directory = mkdtempSync(join(tmpdir(), "perpay-atomic-migration-"));
    const databasePath = join(directory, "database.sqlite3");
    try {
      const { createV1Database } = await import("./v1-schema-fixture.ts");
      const { UPGRADE_MIGRATIONS } = await import("../src/database/migrations.ts");
      const fixture = createV1Database(databasePath, { schemaVersion: 51 });
      fixture.owner.close();

      // Inject invalid SQL into v53 so v52 runs first inside the batch and v53 fails.
      const v53 = UPGRADE_MIGRATIONS.find((migration) => migration.version === 53) as { sql: string };
      const originalSql = v53.sql;
      v53.sql = `${originalSql}\nTHIS IS NOT VALID SQL;`;
      try {
        await assert.rejects(() => AppDatabase.open(databasePath), /database migration 53/u);
      } finally {
        v53.sql = originalSql;
      }

      // Verify v52 was rolled back atomically along with v53 — schema stays at v51!
      const inspect = new DatabaseSync(databasePath, { readOnly: true, readBigInts: true });
      try {
        const maxVersion = Number((inspect.prepare("SELECT max(version) AS version FROM schema_migrations").get() as { version: bigint }).version);
        assert.equal(maxVersion, 51);
        const marker = inspect.prepare("SELECT value FROM system_metadata WHERE key = 'site_display_schema_version'").get();
        assert.equal(marker, undefined);
      } finally {
        inspect.close();
      }

      // Reopening with valid migrations subsequently upgrades the untouched v51 DB cleanly.
      const upgraded = await AppDatabase.open(databasePath);
      try {
        assert.equal(upgraded.integrityCheck().ok, true);
        assert.equal(
          upgraded.read((connection) => Number((connection.prepare("SELECT max(version) AS version FROM schema_migrations").get() as { version: bigint }).version)),
          54,
        );
      } finally {
        upgraded.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });
});
