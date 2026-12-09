import { lstatSync, type BigIntStats } from "node:fs";
import { join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { openIntegrityDatabase } from "../database/connection.ts";
import { inspectDatabaseIntegrity } from "../database/database.ts";
import { ADMIN_USERNAME, IdentityReadTransaction } from "../database/identity-store.ts";
import { acquireDatabaseMaintenanceLock } from "../database/maintenance-lock.ts";
import { DATABASE_COMPATIBILITY } from "../version.ts";
import {
  hardenExistingPrivateDirectory,
  hardenProcessFileCreation,
  hardenSqliteArtifacts,
} from "../infrastructure/storage/permissions.ts";

export class AdminRecoveryError extends Error {}

export async function withOfflineRecoveryDatabase<T>(options: {
  readonly dataDirectory: string;
  readonly lockOperation: string;
  readonly integrityFailureMessage: string;
  readonly validate?: (database: DatabaseSync) => void;
  readonly prepare?: () => Promise<void>;
  readonly apply: (database: DatabaseSync, now: number) => T;
}): Promise<T> {
  const directory = resolve(options.dataDirectory);
  const databasePath = join(directory, "perpay.sqlite3");
  let identity: BigIntStats;
  try {
    const parent = lstatSync(directory);
    if (!parent.isDirectory() || parent.isSymbolicLink()) {
      throw new Error("not an ordinary directory");
    }
    identity = inspectFile(databasePath);
  } catch {
    throw new AdminRecoveryError(
      "找不到已有数据库，或数据路径不是普通文件。请核对 PERPAY_DATA_DIR；不会创建新实例。",
    );
  }
  const validate = options.validate ?? assertRecoverable;
  // Refuse a live instance before any expensive prep or maintenance lock is held.
  const probe = openIntegrityDatabase(databasePath, {
    readOnly: true,
    readBigInts: true,
    defensive: true,
    timeout: 5_000,
  });
  try {
    validate(probe);
  } finally {
    probe.close();
  }
  if (options.prepare) await options.prepare();
  hardenProcessFileCreation();
  hardenExistingPrivateDirectory(directory);
  const lock = acquireDatabaseMaintenanceLock(databasePath, options.lockOperation, Date.now());
  let database: DatabaseSync | undefined;
  try {
    assertSameFile(databasePath, identity);
    hardenSqliteArtifacts(databasePath);
    database = openIntegrityDatabase(databasePath, {
      enableForeignKeyConstraints: true,
      readBigInts: true,
      defensive: true,
      timeout: 5_000,
    });
    database.exec("PRAGMA synchronous = FULL; BEGIN IMMEDIATE");
    assertSameFile(databasePath, identity);
    validate(database);
    const result = options.apply(database, Date.now());
    const integrity = inspectDatabaseIntegrity(database);
    if (!integrity.ok) {
      throw new AdminRecoveryError(options.integrityFailureMessage, { cause: integrity.failure });
    }
    assertSameFile(databasePath, identity);
    database.exec("COMMIT");
    return result;
  } finally {
    try {
      if (database?.isTransaction) database.exec("ROLLBACK");
      database?.close();
    } finally {
      lock.release();
    }
  }
}

export function assertRecoverable(
  database: DatabaseSync,
  options: { readonly allowRecoverableAdminAccess?: boolean | undefined } = {},
): void {
  const hasLease = database
    .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'app_lease'")
    .get();
  if (!hasLease) throw new AdminRecoveryError("数据库不是可恢复的 PerPay 实例，未作修改。");
  const lease = database
    .prepare("SELECT owner_token, expires_at FROM app_lease WHERE lease_key = 1")
    .get() as { owner_token: string; expires_at: bigint } | undefined;
  if (lease && Number(lease.expires_at) > Date.now()) {
    if (lease.owner_token.startsWith("maintenance:")) {
      throw new AdminRecoveryError(
        "数据库仍有未到期的维护租约，可能长达 24 小时。请确认 app、backup 及所有维护进程已停止，再按维护文档使用 inspect-maintenance-lock 检查数据库维护锁。",
      );
    }
    throw new AdminRecoveryError(
      "应用仍占用数据库。请先执行 docker compose stop app backup，并确认相关进程已停止。普通应用停止续期后，租约通常在 30 秒内到期；持续被占用时请检查其他进程和维护锁。",
    );
  }
  const integrity = inspectDatabaseIntegrity(database, options);
  if (!integrity.ok) {
    throw new AdminRecoveryError(
      "数据库版本不匹配或完整性检查失败。请使用与实例一致的镜像版本，未作修改。",
      { cause: integrity.failure },
    );
  }
  const schemaRow = database
    .prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations")
    .get() as { version: bigint | number } | undefined;
  const schemaVersion = Number(schemaRow?.version ?? 0);
  if (schemaVersion < DATABASE_COMPATIBILITY.maximum) {
    throw new AdminRecoveryError(
      `数据库架构版本为 v${schemaVersion}，离线恢复工具要求先启动当前版本（架构 v${DATABASE_COMPATIBILITY.maximum}）完成迁移后再执行，未作修改。`,
    );
  }
  const admin = new IdentityReadTransaction(database).adminIdentity();
  if (!admin || admin.username !== ADMIN_USERNAME) {
    throw new AdminRecoveryError("管理员尚未初始化，请从首次初始化页面设置密码。");
  }
}

export function inspectFile(file: string): BigIntStats {
  const stat = lstatSync(file, { bigint: true });
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n || stat.size === 0n) {
    throw new Error("not an ordinary database file");
  }
  return stat;
}

export function assertSameFile(file: string, expected: BigIntStats): void {
  const current = inspectFile(file);
  if (current.dev !== expected.dev || current.ino !== expected.ino) {
    throw new AdminRecoveryError("数据库文件在恢复期间发生变化，已停止操作。");
  }
}
