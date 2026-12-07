import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { afterEach, describe, it } from "node:test";
import { runBackupCommand, type BackupOperations } from "../src/backup/runner.ts";
import { acquireBackupLock } from "../src/backup/lock.ts";
import { AppDatabase } from "../src/database/database.ts";
import { acquireDatabaseMaintenanceLock } from "../src/database/maintenance-lock.ts";
import { listPreRestoreQuarantines, runMaintenanceCommand } from "../src/database/maintenance.ts";
import { RuntimeSettingsStore } from "../src/settings/store.ts";
import { DATABASE_COMPATIBILITY } from "../src/version.ts";

const roots: string[] = [];
const instanceId = "c".repeat(32), sha256 = "d".repeat(64), masterKey = "42".repeat(32);
const backupName = "perpay.sqlite3.backup-2026-08-17T00-00-00.000Z-12345678-1234-4123-8123-123456789abc.sqlite3";
const backup = { name: backupName, sha256, sizeBytes: 15, createdAt: "2026-08-17T00:00:00.000Z", schemaVersion: DATABASE_COMPATIBILITY.maximum, instanceId };
afterEach(() => {
  for (const root of roots.splice(0)) {
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep) && basename(root).startsWith("perpay-maint-audit-"));
    rmSync(root, { recursive: true, force: true });
  }
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "perpay-maint-audit-")); roots.push(root);
  const dataDirectory = join(root, "data"), backupDirectory = join(root, "backups");
  mkdirSync(dataDirectory); mkdirSync(backupDirectory);
  return { dataDirectory, backupDirectory, env: { PERPAY_DATA_DIR: dataDirectory, PERPAY_BACKUP_DIR: backupDirectory, PERPAY_MASTER_KEY: masterKey } };
}
function operations(overrides: Partial<BackupOperations> = {}): BackupOperations {
  const unexpected = () => { throw new Error("unexpected operation"); };
  return { create: unexpected, inspect: () => backup, list: () => [], listArtifacts: () => [], prune: unexpected, recover: () => [],
    deleteArtifact: () => ({ ...backup, status: "verified", error: null }),
    restore: () => ({ backupName, sha256, restoredSchemaVersion: backup.schemaVersion, quarantinedDatabaseName: "preserved-current-database" }), ...overrides };
}
interface MaintenanceAuditLog {
  event: string;
  level: string;
  action: string;
  outcome: string;
  subject_type: string | null;
  subject_id: string | null;
  details: Record<string, unknown>;
}
async function captureLogs(operation: () => Promise<unknown>): Promise<MaintenanceAuditLog[]> {
  const lines: string[] = [];
  const original = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array) => {
    lines.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  }) as typeof process.stderr.write;
  try {
    await operation();
  } finally {
    process.stderr.write = original;
  }
  return lines
    .join("")
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => JSON.parse(line) as MaintenanceAuditLog)
    .filter(entry => entry.event === "maintenance_audit");
}

describe("structured CLI maintenance audit logs", () => {
  it("logs verified restore and foreign-backup deletion targets to stderr without leaking secrets", async () => {
    const test = fixture();
    const foreignBackup = { ...backup, instanceId: "f".repeat(32), status: "verified" as const, error: "private diagnostic is not projected" };
    const logs = await captureLogs(async () => {
      await runBackupCommand(["delete-backup-file", backupName, sha256, "--confirm-delete-backup-file"], test.env, operations({
        listArtifacts: () => [foreignBackup],
        deleteArtifact: () => foreignBackup,
      }));
      await runBackupCommand(["restore", backupName, sha256, "--confirm-replace-current-database"], test.env, operations());
    });
    assert.equal(logs.length, 2);
    for (const entry of logs) {
      assert.equal(entry.outcome, "SUCCESS");
      assert.equal(entry.subject_id, backupName);
      assert.equal(entry.details.backup_name, backupName);
      assert.equal(entry.details.backup_sha256, sha256);
      assert.equal(JSON.stringify(entry).includes(masterKey), false);
      assert.equal(JSON.stringify(entry).includes("private diagnostic"), false);
    }
    const restored = logs.find(entry => entry.action === "backup.restore")!;
    assert.equal(restored.details.quarantined_database_name, "preserved-current-database");
    assert.equal(restored.details.restore_completed, true);
    assert.equal(logs.find(entry => entry.action === "backup.delete")?.details.instance_id, "f".repeat(32));
  });

  it("does not echo unverified targets before validation and retains verified selection on failure", async () => {
    const test = fixture();
    const first = await captureLogs(() => assert.rejects(
      runBackupCommand(["restore", "unverified-secret-name", "bad-hash", "--confirm-replace-current-database"], test.env, operations()),
    ));
    assert.equal(first[0]?.subject_id, null);
    assert.equal(JSON.stringify(first).includes("unverified-secret-name"), false);
    const second = await captureLogs(() => assert.rejects(
      runBackupCommand(["restore", backupName, sha256, "--confirm-replace-current-database"], test.env,
        operations({ restore: () => { throw new Error("replacement failed"); } })),
    ));
    assert.equal(second[0]?.subject_id, backupName);
    assert.equal(second[0]?.outcome, "FAILURE");
    assert.equal(second[0]?.details.backup_sha256, sha256);
    assert.equal(second[0]?.details.restore_completed, undefined);
  });

  it("logs cleared lock fingerprints while excluding raw tokens and free-form operations", async () => {
    const test = fixture();
    const old = Date.now() - 8 * 3_600_000;
    const publication = acquireDatabaseMaintenanceLock(join(test.backupDirectory, ".perpay-source-publication"), "secret-operation-text", old);
    const backupLock = acquireBackupLock({ dataDirectory: test.dataDirectory, backupDirectory: test.backupDirectory, intervalMilliseconds: 86400000, keepCount: 7 }, "secret-operation-text", old);
    const logs = await captureLogs(async () => {
      await runMaintenanceCommand(["clear-stale-publication-lock", publication.token, "--confirm-no-maintenance-process"], test.env);
      await runBackupCommand(["clear-lock", backupLock.record.token, "--confirm-no-backup-process"], test.env, operations());
    });
    assert.equal(logs.length, 2);
    for (const [action, token, kind] of [["maintenance.publication_lock.clear", publication.token, "publication"], ["backup.lock.clear", backupLock.record.token, "backup"]]) {
      const entry = logs.find(item => item.action === action)!;
      const fingerprint = createHash("sha256").update(token!).digest("hex");
      assert.equal(entry.details.lock_fingerprint, fingerprint);
      assert.equal(entry.subject_id, `${kind}:${fingerprint}`);
      assert.equal(JSON.stringify(entry).includes(token!), false);
      assert.equal(JSON.stringify(entry).includes("secret-operation-text"), false);
    }
  });

  it("logs deleted and pruned quarantines and restored migration backups with verified digests", async () => {
    const test = fixture(), databasePath = join(test.dataDirectory, "perpay.sqlite3");
    const database = await AppDatabase.open(databasePath);
    new RuntimeSettingsStore(database, Buffer.from(masterKey, "hex")).initialize();
    const targetInstance = database.instanceId();
    const name = `perpay.sqlite3.pre-migration-v${DATABASE_COMPATIBILITY.maximum}-to-v${DATABASE_COMPATIBILITY.maximum + 1}.sqlite3`;
    await database.backupDetailed(join(test.dataDirectory, name));
    database.close();
    const hash = createHash("sha256").update(readFileSync(join(test.dataDirectory, name))).digest("hex");
    const damagedName = `perpay.sqlite3.before-restore-2026-08-17T00-00-00.000Z-${randomUUID()}`;
    const bytes = "damaged quarantine with private contents";
    writeFileSync(join(test.dataDirectory, damagedName), bytes);
    const damagedHash = createHash("sha256").update(bytes).digest("hex");
    let beforePrune: ReturnType<typeof listPreRestoreQuarantines> = [];
    const logs = await captureLogs(async () => {
      await runMaintenanceCommand(["delete-pre-restore-quarantine", damagedName, damagedHash, "--confirm-delete-pre-restore-quarantine"], test.env);
      await runMaintenanceCommand(["restore-migration-backup", name, "--confirm-replace-current-database"], test.env);
      for (const day of [15, 16]) copyFileSync(join(test.dataDirectory, name), join(test.dataDirectory,
        `perpay.sqlite3.before-restore-2026-08-${day}T00-00-00.000Z-${randomUUID()}`));
      beforePrune = listPreRestoreQuarantines(test.dataDirectory);
      await runMaintenanceCommand(["prune-pre-restore-quarantines", "1", "--confirm-prune-pre-restore-quarantines"], test.env);
    });
    const deleted = logs.find(entry => entry.action === "maintenance.quarantine.delete")!;
    assert.equal(deleted.subject_id, damagedName);
    assert.equal(deleted.details.quarantine_sha256, damagedHash);
    assert.equal(JSON.stringify(deleted).includes(bytes), false);
    const restored = logs.find(entry => entry.action === "maintenance.restore")!;
    assert.equal(restored.subject_id, name);
    assert.equal(restored.details.backup_sha256, hash);
    assert.equal(restored.details.instance_id, targetInstance);
    const pruned = logs.filter(entry => entry.action === "maintenance.quarantine.prune");
    assert.deepEqual(pruned.map(entry => entry.subject_id).sort(), beforePrune.slice(1).map(item => item.name).sort());
    assert.equal(new Set(pruned.map(entry => entry.details.operation_id)).size, 1);
    assert.ok(pruned.every(entry => entry.details.deleted_count === 2 && entry.details.quarantine_sha256));
  });
});
