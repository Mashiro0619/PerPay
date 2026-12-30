import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs, {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, it } from "node:test";

import type { BackupConfig } from "../src/backup/config.ts";
import {
  createLocalBackup,
  deleteLocalBackupArtifact,
  inspectLocalBackup,
  listLocalBackupArtifacts,
  listLocalBackups,
  pruneLocalBackups,
  recoverInterruptedBackupFiles,
  restoreLocalBackup,
  type LocalBackup,
} from "../src/backup/repository.ts";
import {
  AppDatabase,
  createVerifiedDatabaseBackup,
} from "../src/database/database.ts";
import { DATABASE_COMPATIBILITY } from "../src/version.ts";
import { IdentityService } from "../src/identity/service.ts";
import { RuntimeSettingsStore } from "../src/settings/store.ts";
import {
  createV1Database,
  seedV1Admin,
} from "./v1-schema-fixture.ts";

const RESTORE_MASTER_KEY = Buffer.alloc(32, 0x41);

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function configuration(): BackupConfig {
  const root = mkdtempSync(join(tmpdir(), "perpay-local-backup-repository-"));
  directories.push(root);
  const dataDirectory = join(root, "data");
  const backupDirectory = join(root, "backups");
  mkdirSync(dataDirectory);
  mkdirSync(backupDirectory);
  return Object.freeze({
    dataDirectory,
    backupDirectory,
    intervalMilliseconds: 86_400_000,
    keepCount: 7,
  });
}

describe("local SQLite backup repository", () => {
  it("requires the deployment master key before restoring", async () => {
    const config = configuration();
    const database = await AppDatabase.open(join(config.dataDirectory, "perpay.sqlite3"));
    const backup = await createLocalBackup(config);
    database.close();
    assert.throws(
      () => restoreLocalBackup(config, backup.name, backup.sha256, backup.instanceId),
      /master key is required/u,
    );
  });

  it("writes a verified online backup directly into the separate backup directory", async () => {
    const config = configuration();
    const database = await AppDatabase.open(join(config.dataDirectory, "perpay.sqlite3"));
    database.write((connection) => {
      connection.prepare(
        "INSERT INTO system_metadata(key, value, updated_at) VALUES ('backup_marker', 'live-state', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
      ).run();
    });
    const instanceId = database.instanceId();
    let backup;
    try {
      backup = await createLocalBackup(config, {
        now: Date.parse("2026-08-17T01:00:00.000Z"),
        expectedInstanceId: instanceId,
      });
    } finally {
      database.close();
    }

    assert.equal(backup.instanceId, instanceId);
    assert.equal(backup.schemaVersion, DATABASE_COMPATIBILITY.maximum);
    assert.match(backup.sha256, /^[0-9a-f]{64}$/u);
    assert.equal(existsSync(join(config.backupDirectory, backup.name)), true);
    assert.equal(existsSync(join(config.dataDirectory, backup.name)), false);

    const reopened = new DatabaseSync(join(config.backupDirectory, backup.name), {
      readOnly: true,
      readBigInts: true,
    });
    try {
      assert.equal(
        (reopened.prepare(
          "SELECT value FROM system_metadata WHERE key = 'backup_marker'",
        ).get() as { value: string }).value,
        "live-state",
      );
      assert.equal(
        Number((reopened.prepare("SELECT COUNT(*) AS count FROM app_lease").get() as {
          count: bigint;
        }).count),
        0,
      );
    } finally {
      reopened.close();
    }
  });

  it("lists only fully verified backups and rejects tampering", async () => {
    const config = configuration();
    const database = await AppDatabase.open(join(config.dataDirectory, "perpay.sqlite3"));
    let backup;
    try {
      backup = await createLocalBackup(config, {
        now: Date.parse("2026-08-17T02:00:00.000Z"),
      });
    } finally {
      database.close();
    }
    assert.deepEqual(
      listLocalBackups(
        config.backupDirectory,
        Date.parse("2026-08-17T02:00:00.000Z"),
      ).map((entry) => entry.name),
      [backup.name],
    );

    writeFileSync(join(config.backupDirectory, backup.name), "not-sqlite");
    assert.throws(
      () => inspectLocalBackup(
        config.backupDirectory,
        backup.name,
        Date.parse("2026-08-17T02:00:00.000Z"),
      ),
      /database|integrity|file is not a database|schema/u,
    );
  });

  it("keeps the newest configured number after preflighting every deletion", async () => {
    const config = configuration();
    const database = await AppDatabase.open(join(config.dataDirectory, "perpay.sqlite3"));
    const backups = [];
    try {
      for (const timestamp of [
        "2026-08-17T03:00:00.000Z",
        "2026-08-17T04:00:00.000Z",
        "2026-08-17T05:00:00.000Z",
      ]) {
        backups.push(await createLocalBackup(config, { now: Date.parse(timestamp) }));
      }
    } finally {
      database.close();
    }

    const result = pruneLocalBackups(
      config.backupDirectory,
      2,
      Date.parse("2026-08-17T06:00:00.000Z"),
    );
    assert.deepEqual(
      result.kept.map((backup) => backup.createdAt),
      ["2026-08-17T05:00:00.000Z", "2026-08-17T04:00:00.000Z"],
    );
    assert.deepEqual(result.deleted.map((backup) => backup.name), [backups[0]?.name]);
    assert.equal(existsSync(join(config.backupDirectory, backups[0]!.name)), false);
  });

  it("retains both failures if a partial prune and its directory sync fail", async () => {
    const config = configuration();
    const database = await AppDatabase.open(join(config.dataDirectory, "perpay.sqlite3"));
    const { backupDirectory } = config;
    const now = Date.now();
    try {
      const oldest = await createLocalBackup(config, { now: now - 2 });
      const middle = await createLocalBackup(config, { now: now - 1 });
      await createLocalBackup(config, { now });

      const denied = Object.assign(new Error("unlink"), { code: "EACCES" });
      const io = Object.assign(new Error("directory"), { code: "EIO" });
      const { unlinkSync, openSync } = fs;
      fs.unlinkSync = path => {
        if (path === join(backupDirectory, oldest.name)) throw denied;
        unlinkSync(path);
      };
      fs.openSync = (path, ...args) => {
        if (path === backupDirectory) throw io;
        return openSync(path, ...args);
      };
      syncBuiltinESMExports();
      try {
        assert.throws(() => pruneLocalBackups(backupDirectory, 1, now), error => {
          assert.ok(error instanceof AggregateError);
          assert.deepEqual(error.errors, [denied, io]);
          return true;
        });
        assert.equal(existsSync(join(backupDirectory, oldest.name)), true);
        assert.equal(existsSync(join(backupDirectory, middle.name)), false);
      } finally {
        Object.assign(fs, { unlinkSync, openSync });
        syncBuiltinESMExports();
      }
    } finally {
      database.close();
    }
  });

  it("keeps a verified backup if a SQLite sidecar appears during retention planning", async () => {
    const config = configuration();
    const database = await AppDatabase.open(join(config.dataDirectory, "perpay.sqlite3"));
    const now = Date.now();
    let older: LocalBackup;
    try {
      older = await createLocalBackup(config, { now: now - 1 });
      await createLocalBackup(config, { now });
    } finally {
      database.close();
    }
    const path = join(config.backupDirectory, older.name);
    const original = fs.existsSync;
    fs.existsSync = entry => {
      if (entry === path + ".restore-safety") writeFileSync(path + "-wal", "busy");
      return original(entry);
    };
    syncBuiltinESMExports();
    try {
      assert.throws(() => pruneLocalBackups(config.backupDirectory, 1, now), /self-contained/u);
      assert.equal(existsSync(path), true);
    } finally {
      fs.existsSync = original;
      syncBuiltinESMExports();
    }
  });

  it("never deletes the state-referenced recovery point", async () => {
    const config = configuration();
    const database = await AppDatabase.open(join(config.dataDirectory, "perpay.sqlite3"));
    const backups = [];
    try {
      for (const timestamp of [
        "2026-08-17T03:00:00.000Z",
        "2026-08-17T04:00:00.000Z",
        "2026-08-17T05:00:00.000Z",
      ]) {
        backups.push(await createLocalBackup(config, { now: Date.parse(timestamp) }));
      }
    } finally {
      database.close();
    }
    const protectedBackup = backups[0]!;
    const result = pruneLocalBackups(
      config.backupDirectory,
      1,
      Date.parse("2026-08-17T06:00:00.000Z"),
      protectedBackup.name,
      protectedBackup.instanceId,
    );
    assert.deepEqual(result.kept.map((backup) => backup.name), [protectedBackup.name]);
    assert.equal(existsSync(join(config.backupDirectory, protectedBackup.name)), true);
    assert.equal(result.deleted.length, 2);
  });

  it("preserves a damaged old file without blocking newer recovery points or exact cleanup", async () => {
    const config = configuration();
    const database = await AppDatabase.open(join(config.dataDirectory, "perpay.sqlite3"));
    let older;
    let newer;
    try {
      older = await createLocalBackup(config, {
        now: Date.parse("2026-08-17T05:10:00.000Z"),
      });
      newer = await createLocalBackup(config, {
        now: Date.parse("2026-08-17T05:20:00.000Z"),
      });
    } finally {
      database.close();
    }
    writeFileSync(join(config.backupDirectory, older.name), "damaged-backup", {
      mode: 0o600,
    });

    const retention = pruneLocalBackups(
      config.backupDirectory,
      1,
      Date.parse("2026-08-17T05:30:00.000Z"),
      newer.name,
      newer.instanceId,
    );
    assert.deepEqual(retention.kept.map(({ name }) => name), [newer.name]);
    assert.deepEqual(retention.blocked.map(({ name }) => name), [older.name]);
    assert.equal(retention.retainedCount, 2);
    assert.equal(retention.deleted.length, 0);

    const artifacts = listLocalBackupArtifacts(
      config.backupDirectory,
      Date.parse("2026-08-17T05:30:00.000Z"),
    );
    const damaged = artifacts.find(({ name }) => name === older.name);
    assert.equal(damaged?.status, "invalid");
    assert.match(damaged?.sha256 ?? "", /^[0-9a-f]{64}$/u);
    assert.throws(
      () => deleteLocalBackupArtifact(
        config.backupDirectory,
        older.name,
        "0".repeat(64),
        newer.name,
      ),
      /SHA-256/u,
    );
    const deleted = deleteLocalBackupArtifact(
      config.backupDirectory,
      older.name,
      damaged!.sha256!,
      newer.name,
    );
    assert.equal(deleted.name, older.name);
    assert.equal(existsSync(join(config.backupDirectory, older.name)), false);
    assert.throws(
      () => deleteLocalBackupArtifact(
        config.backupDirectory,
        newer.name,
        newer.sha256,
        newer.name,
      ),
      /state-referenced/u,
    );
  });

  it("does not let a damaged state-referenced backup displace the last verified recovery point", async () => {
    const config = configuration();
    const database = await AppDatabase.open(join(config.dataDirectory, "perpay.sqlite3"));
    let older;
    let newer;
    try {
      older = await createLocalBackup(config, {
        now: Date.parse("2026-08-17T05:40:00.000Z"),
      });
      newer = await createLocalBackup(config, {
        now: Date.parse("2026-08-17T05:50:00.000Z"),
      });
    } finally {
      database.close();
    }
    writeFileSync(join(config.backupDirectory, newer.name), "damaged-backup", {
      mode: 0o600,
    });

    const retention = pruneLocalBackups(
      config.backupDirectory,
      1,
      Date.parse("2026-08-17T06:00:00.000Z"),
      newer.name,
      older.instanceId,
    );
    assert.deepEqual(retention.kept.map(({ name }) => name), [older.name]);
    assert.deepEqual(retention.blocked.map(({ name }) => name), [newer.name]);
    assert.equal(retention.deleted.length, 0);
    assert.equal(retention.retainedCount, 2);
    assert.equal(existsSync(join(config.backupDirectory, older.name)), true);
    assert.equal(existsSync(join(config.backupDirectory, newer.name)), true);
  });

  it("does not let a newer foreign-instance backup consume the verified retention quota", async () => {
    const config = configuration();
    const primary = await AppDatabase.open(join(config.dataDirectory, "perpay.sqlite3"));
    let primaryBackup;
    try {
      primaryBackup = await createLocalBackup(config, {
        now: Date.parse("2026-08-17T06:10:00.000Z"),
      });
    } finally {
      primary.close();
    }

    const foreignDataDirectory = join(config.dataDirectory, "foreign");
    mkdirSync(foreignDataDirectory);
    const foreignConfig = Object.freeze({ ...config, dataDirectory: foreignDataDirectory });
    const foreign = await AppDatabase.open(join(foreignDataDirectory, "perpay.sqlite3"));
    let foreignBackup;
    try {
      foreignBackup = await createLocalBackup(foreignConfig, {
        now: Date.parse("2026-08-17T06:20:00.000Z"),
      });
    } finally {
      foreign.close();
    }

    const retention = pruneLocalBackups(
      config.backupDirectory,
      1,
      Date.parse("2026-08-17T06:30:00.000Z"),
      undefined,
      primaryBackup.instanceId,
    );
    assert.deepEqual(retention.kept.map(({ name }) => name), [primaryBackup.name]);
    assert.deepEqual(retention.blocked.map(({ name }) => name), [foreignBackup.name]);
    assert.equal(retention.deleted.length, 0);
    assert.equal(retention.retainedCount, 2);
  });

  it("requires the state-referenced digest and size when protecting a replaced file", async () => {
    const config = configuration();
    const database = await AppDatabase.open(join(config.dataDirectory, "perpay.sqlite3"));
    let protectedBackup;
    let replacement;
    try {
      protectedBackup = await createLocalBackup(config, {
        now: Date.parse("2026-08-17T06:40:00.000Z"),
      });
      database.write((connection) => {
        connection.prepare(
          "INSERT INTO system_metadata(key, value, updated_at) VALUES ('replacement_marker', 'changed', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
        ).run();
      });
      replacement = await createLocalBackup(config, {
        now: Date.parse("2026-08-17T06:50:00.000Z"),
      });
    } finally {
      database.close();
    }
    copyFileSync(
      join(config.backupDirectory, replacement.name),
      join(config.backupDirectory, protectedBackup.name),
    );

    const retention = pruneLocalBackups(
      config.backupDirectory,
      1,
      Date.parse("2026-08-17T07:00:00.000Z"),
      protectedBackup.name,
      protectedBackup.instanceId,
      protectedBackup.sha256,
      protectedBackup.sizeBytes,
    );
    assert.deepEqual(retention.kept.map(({ name }) => name), [replacement.name]);
    assert.deepEqual(retention.blocked.map(({ name }) => name), [protectedBackup.name]);
    assert.equal(retention.deleted.length, 0);
    assert.equal(existsSync(join(config.backupDirectory, protectedBackup.name)), true);
    assert.equal(existsSync(join(config.backupDirectory, replacement.name)), true);
  });

  it("restores through verified staging on the data volume and preserves the displaced database", async () => {
    const config = Object.freeze({ ...configuration(), masterKey: RESTORE_MASTER_KEY });
    const path = join(config.dataDirectory, "perpay.sqlite3");
    const database = await AppDatabase.open(path);
    new RuntimeSettingsStore(database, RESTORE_MASTER_KEY).initialize();
    await new IdentityService(database).setupAdmin("a-test-only-backup-password");
    database.write((connection) => {
      connection.prepare(
        "INSERT INTO system_metadata(key, value, updated_at) VALUES ('restore_marker', 'backup-state', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
      ).run();
    });
    const instanceId = database.instanceId();
    let backup;
    try {
      backup = await createLocalBackup(config, {
        now: Date.parse("2026-08-17T07:00:00.000Z"),
      });
    } finally {
      database.close();
    }

    const changed = await AppDatabase.open(path);
    try {
      changed.write((connection) => {
        connection.prepare(
          "UPDATE system_metadata SET value = 'newer-state' WHERE key = 'restore_marker'",
        ).run();
      });
    } finally {
      changed.close();
    }

    const restored = restoreLocalBackup(
      config,
      backup.name,
      backup.sha256,
      instanceId,
      Date.parse("2026-08-17T08:00:00.000Z"),
    );
    assert.equal(restored.restoredSchemaVersion, DATABASE_COMPATIBILITY.maximum);
    assert.notEqual(restored.quarantinedDatabaseName, null);
    assert.equal(
      existsSync(join(config.dataDirectory, restored.quarantinedDatabaseName!)),
      true,
    );
    const verification = new DatabaseSync(path, { readOnly: true });
    try {
      assert.equal(
        (verification.prepare(
          "SELECT value FROM system_metadata WHERE key = 'restore_marker'",
        ).get() as { value: string }).value,
        "backup-state",
      );
    } finally {
      verification.close();
    }
  });

  it("rejects the wrong hash or application instance before replacing data", async () => {
    const config = configuration();
    const path = join(config.dataDirectory, "perpay.sqlite3");
    const database = await AppDatabase.open(path);
    let backup;
    try {
      backup = await createLocalBackup(config, {
        now: Date.parse("2026-08-17T09:00:00.000Z"),
      });
    } finally {
      database.close();
    }

    assert.throws(
      () => restoreLocalBackup(
        config,
        backup.name,
        "0".repeat(64),
        backup.instanceId,
        Date.parse("2026-08-17T10:00:00.000Z"),
      ),
      /SHA-256/u,
    );
    assert.throws(
      () => restoreLocalBackup(
        config,
        backup.name,
        backup.sha256,
        "f".repeat(32),
        Date.parse("2026-08-17T10:00:00.000Z"),
      ),
      /another application instance/u,
    );
    assert.equal(existsSync(path), true);
  });

  it("restores a compatible older schema without migrating it", { timeout: 30_000 }, async () => {
    const config = { ...configuration(), masterKey: RESTORE_MASTER_KEY };
    const path = join(config.dataDirectory, "perpay.sqlite3");
    const backupName = "perpay.sqlite3.backup-2026-08-17T09-00-00.000Z-12345678-1234-4123-8123-123456789abc.sqlite3";
    const backupPath = join(config.backupDirectory, backupName);
    const legacy = createV1Database(path, { schemaVersion: 54 });
    let backup: LocalBackup;
    try {
      new RuntimeSettingsStore(legacy.owner, RESTORE_MASTER_KEY).initialize();
      await seedV1Admin(legacy.connection);
      await createVerifiedDatabaseBackup(legacy.connection, path, backupPath);
      backup = inspectLocalBackup(config.backupDirectory, backupName);
    } finally {
      legacy.owner.close();
    }
    assert.equal(backup.schemaVersion, 54);
    assert.ok(backup.schemaVersion >= DATABASE_COMPATIBILITY.minimum);
    assert.ok(backup.schemaVersion < DATABASE_COMPATIBILITY.maximum);

    const current = await AppDatabase.open(path, { masterKey: RESTORE_MASTER_KEY });
    try {
      current.write(connection => connection.prepare(
        "INSERT INTO system_metadata(key, value, updated_at) VALUES ('restore_marker', 'after-upgrade', ?)",
      ).run(new Date().toISOString()));
    } finally {
      current.close();
    }

    const restored = restoreLocalBackup(config, backup.name, backup.sha256, backup.instanceId);
    assert.equal(restored.restoredSchemaVersion, backup.schemaVersion);
    assert.equal(restored.sha256, backup.sha256);
    assert.notEqual(restored.quarantinedDatabaseName, null);
    assert.deepEqual(readFileSync(path), readFileSync(backupPath));
    const quarantine = new DatabaseSync(join(config.dataDirectory, restored.quarantinedDatabaseName!), {
      readOnly: true,
    });
    try {
      assert.equal(quarantine.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()!.version,
        DATABASE_COMPATIBILITY.maximum);
      assert.equal(quarantine.prepare("SELECT value FROM system_metadata WHERE key = 'restore_marker'").get()!.value,
        "after-upgrade");
    } finally {
      quarantine.close();
    }
    assert.equal(existsSync(`${path}.maintenance-lock`), false);
  });

  it("rejects a schema below compatibility before changing the active database", async () => {
    const config = { ...configuration(), masterKey: RESTORE_MASTER_KEY };
    const path = join(config.dataDirectory, "perpay.sqlite3");
    const current = await AppDatabase.open(path, { masterKey: RESTORE_MASTER_KEY });
    current.close();
    const before = readFileSync(path);
    const dataFiles = readdirSync(config.dataDirectory);
    const backupName = "perpay.sqlite3.backup-2026-08-17T09-00-00.000Z-12345678-1234-4123-8123-123456789abc.sqlite3";
    const backupPath = join(config.backupDirectory, backupName);
    const schemaVersion = DATABASE_COMPATIBILITY.minimum - 1;
    createV1Database(backupPath, { schemaVersion: 53, journalMode: "DELETE" }).owner.close();
    const sourceBytes = readFileSync(backupPath);
    const digest = createHash("sha256").update(sourceBytes).digest("hex");
    assert.throws(
      () => restoreLocalBackup(config, backupName, digest),
      new RegExp(`backup schema ${schemaVersion} is outside application compatibility`, "u"),
    );
    assert.deepEqual(readFileSync(path), before);
    assert.deepEqual(readdirSync(config.dataDirectory), dataFiles);
    assert.deepEqual(readFileSync(backupPath), sourceBytes);
  });

  it("rejects future schema metadata before changing the active database", async () => {
    const config = { ...configuration(), masterKey: RESTORE_MASTER_KEY };
    const path = join(config.dataDirectory, "perpay.sqlite3");
    const current = await AppDatabase.open(path, { masterKey: RESTORE_MASTER_KEY });
    let backup: LocalBackup;
    try {
      new RuntimeSettingsStore(current, RESTORE_MASTER_KEY).initialize();
      backup = await createLocalBackup(config);
    } finally {
      current.close();
    }
    const before = readFileSync(path);
    const dataFiles = readdirSync(config.dataDirectory);
    const backupPath = join(config.backupDirectory, backup.name);
    const source = new DatabaseSync(backupPath);
    try {
      source.prepare("INSERT INTO schema_migrations(version, name, checksum, applied_at) VALUES (?, ?, ?, ?)").run(
        DATABASE_COMPATIBILITY.maximum + 1, "future_schema", "0".repeat(64), new Date().toISOString(),
      );
    } finally {
      source.close();
    }
    const sourceBytes = readFileSync(backupPath);
    const digest = createHash("sha256").update(sourceBytes).digest("hex");
    assert.throws(
      () => restoreLocalBackup(config, backup.name, digest, backup.instanceId),
      /backup failed application integrity checks:.*schema=invalid/u,
    );
    assert.deepEqual(readFileSync(path), before);
    assert.deepEqual(readdirSync(config.dataDirectory), dataFiles);
    assert.deepEqual(readFileSync(backupPath), sourceBytes);
  });

  it("cleans only exact interrupted temporary backup files", () => {
    const config = configuration();
    const temporary =
      ".creating-12345678-1234-4123-8123-123456789abc.tmp";
    const stateTemporary =
      ".perpay-local-backup-state-12345678-1234-4123-8123-123456789abc.tmp";
    writeFileSync(join(config.backupDirectory, temporary), "partial", { mode: 0o600 });
    writeFileSync(join(config.backupDirectory, stateTemporary), "partial", { mode: 0o600 });
    writeFileSync(join(config.backupDirectory, "operator-note.txt"), "keep", { mode: 0o600 });
    assert.deepEqual(
      recoverInterruptedBackupFiles(config.backupDirectory),
      [stateTemporary, temporary].sort(),
    );
    assert.deepEqual(readdirSync(config.backupDirectory), ["operator-note.txt"]);
  });

  it("finishes an interrupted hard-link publication without deleting the backup", async () => {
    const config = configuration();
    const database = await AppDatabase.open(join(config.dataDirectory, "perpay.sqlite3"));
    let backup: Awaited<ReturnType<typeof createLocalBackup>>;
    try {
      backup = await createLocalBackup(config, {
        now: Date.parse("2026-08-17T10:30:00.000Z"),
      });
    } finally {
      database.close();
    }
    const temporary = ".creating-12345678-1234-4123-8123-123456789abc.tmp";
    linkSync(
      join(config.backupDirectory, backup.name),
      join(config.backupDirectory, temporary),
    );
    assert.equal(recoverInterruptedBackupFiles(config.backupDirectory)[0], temporary);
    assert.equal(existsSync(join(config.backupDirectory, backup.name)), true);
    assert.equal(existsSync(join(config.backupDirectory, temporary)), false);
  });

  it("cancels an in-progress SQLite copy and removes every unpublished artifact", async () => {
    const config = configuration();
    const database = await AppDatabase.open(join(config.dataDirectory, "perpay.sqlite3"));
    database.write((connection) => {
      connection.exec("CREATE TABLE cancellation_payload(bytes BLOB NOT NULL)");
      connection.prepare(
        "INSERT INTO cancellation_payload(bytes) VALUES (zeroblob(16777216))",
      ).run();
    });
    const controller = new AbortController();
    try {
      const pending = createLocalBackup(config, {
        now: Date.parse("2026-08-17T11:00:00.000Z"),
        signal: controller.signal,
      });
      controller.abort();
      await assert.rejects(pending, { name: "AbortError" });
      assert.deepEqual(readdirSync(config.backupDirectory), []);
    } finally {
      database.close();
    }
  });

  it("never overwrites an existing final name during publication", async () => {
    const config = configuration();
    const database = await AppDatabase.open(join(config.dataDirectory, "perpay.sqlite3"));
    const originalLinkSync = fs.linkSync;
    let collisionPath: string | null = null;
    const hookedLinkSync = ((existingPath: fs.PathLike, newPath: fs.PathLike) => {
      const target = String(newPath);
      if (target.includes(".backup-") && target.endsWith(".sqlite3")) {
        collisionPath = target;
        writeFileSync(target, "operator-owned", { flag: "wx", mode: 0o600 });
      }
      return originalLinkSync(existingPath, newPath);
    }) as typeof fs.linkSync;
    assert.equal(Reflect.set(fs, "linkSync", hookedLinkSync), true);
    syncBuiltinESMExports();
    try {
      await assert.rejects(
        createLocalBackup(config, {
          now: Date.parse("2026-08-17T12:00:00.000Z"),
        }),
        /EEXIST|exist/u,
      );
      assert.notEqual(collisionPath, null);
      assert.equal(readFileSync(collisionPath!, "utf8"), "operator-owned");
    } finally {
      assert.equal(Reflect.set(fs, "linkSync", originalLinkSync), true);
      syncBuiltinESMExports();
      database.close();
    }
  });
});
