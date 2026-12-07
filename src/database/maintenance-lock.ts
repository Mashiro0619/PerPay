import { resolve } from "node:path";

import {
  FILE_LOCK_STALE_MILLISECONDS,
  acquireFileLock,
  hasFileLock,
  inspectOrdinaryLockFile,
  readFileLock,
  unlinkLockWithIdentity,
  type FileLockRecord,
} from "../infrastructure/storage/file-lock.ts";
import { syncDirectory } from "../infrastructure/storage/fs.ts";

export { syncDirectory };

const LOCK_SUFFIX = ".maintenance-lock";
const LABEL = "database maintenance lock";
const MAX_OPERATION_LENGTH = 128;

/** A lock older than one maintenance window is reported as stale. */
export const DATABASE_MAINTENANCE_LOCK_STALE_MILLISECONDS = FILE_LOCK_STALE_MILLISECONDS;

export type DatabaseMaintenanceLockRecord = FileLockRecord;

export interface DatabaseMaintenanceLock {
  readonly path: string;
  readonly token: string;
  release(): void;
}

export function databaseMaintenanceLockPath(databasePath: string): string {
  return `${resolve(databasePath)}${LOCK_SUFFIX}`;
}

/** Returns true for any lock directory entry, including malformed or replaced locks. */
export function hasDatabaseMaintenanceLock(databasePath: string): boolean {
  return hasFileLock(databaseMaintenanceLockPath(databasePath));
}

export function assertDatabaseMaintenanceIdle(databasePath: string): void {
  if (!hasDatabaseMaintenanceLock(databasePath)) return;
  let detail = "database maintenance is in progress";
  try {
    const record = readDatabaseMaintenanceLock(databasePath);
    const age = Date.now() - Date.parse(record.createdAt);
    if (Number.isSafeInteger(age) && age > DATABASE_MAINTENANCE_LOCK_STALE_MILLISECONDS) {
      detail = `database maintenance lock is stale; stop all maintenance processes and clear it explicitly with token ${record.token}`;
    }
  } catch {
    // Preserve the fail-closed startup error for malformed or replaced locks.
  }
  throw new Error(`${detail}; the application will not start until it finishes`);
}

export function acquireDatabaseMaintenanceLock(
  databasePath: string,
  operation: string,
  now: number,
): DatabaseMaintenanceLock {
  const lock = acquireFileLock(databaseMaintenanceLockPath(databasePath), operation, now, {
    label: LABEL,
    maxOperationLength: MAX_OPERATION_LENGTH,
    operationErrorLabel: "database maintenance operation",
    clockErrorLabel: "maintenance clock",
    onExists(record, readError) {
      if (record === null) {
        throw new Error(
          "database maintenance lock already exists and is unreadable; stop all maintenance processes and clear it explicitly",
          { cause: readError },
        );
      }
      const createdAt = Date.parse(record.createdAt);
      if (now < createdAt) {
        throw new Error("database maintenance lock clock is ahead of the current clock");
      }
      if (now - createdAt > DATABASE_MAINTENANCE_LOCK_STALE_MILLISECONDS) {
        throw new Error(
          `database maintenance lock already exists and is stale; stop all maintenance processes and clear it explicitly with token ${record.token}`,
        );
      }
      throw new Error(
        "database maintenance lock already exists; another maintenance operation may be running",
      );
    },
  });
  return Object.freeze({ path: lock.path, token: lock.token, release: lock.release });
}

export function readDatabaseMaintenanceLock(databasePath: string): DatabaseMaintenanceLockRecord {
  return readFileLock(databaseMaintenanceLockPath(databasePath), LABEL, MAX_OPERATION_LENGTH, {
    maxBytes: Number.MAX_SAFE_INTEGER,
  });
}

/** Removes a stale lock only when the caller supplies its exact recorded token. */
export function forceReleaseDatabaseMaintenanceLock(
  databasePath: string,
  expectedToken: string,
): DatabaseMaintenanceLockRecord {
  const path = databaseMaintenanceLockPath(databasePath);
  const before = inspectOrdinaryLockFile(path, `${LABEL} is not an ordinary file`);
  const record = readDatabaseMaintenanceLock(databasePath);
  if (record.token !== expectedToken) {
    throw new Error("database maintenance lock token does not match");
  }
  inspectOrdinaryLockFile(path, `${LABEL} is not an ordinary file`);
  unlinkLockWithIdentity(path, before, "database maintenance lock identity changed while it was being cleared");
  return record;
}

/**
 * Clears a lock whose record could not be completed. The caller must have
 * independently verified that no maintenance process remains.
 */
export function forceClearUnreadableDatabaseMaintenanceLock(databasePath: string): void {
  const path = databaseMaintenanceLockPath(databasePath);
  const before = inspectOrdinaryLockFile(path, `${LABEL} is not an ordinary file`);
  try {
    readDatabaseMaintenanceLock(databasePath);
  } catch {
    unlinkLockWithIdentity(path, before, "database maintenance lock identity changed while it was being cleared");
    return;
  }
  throw new Error("database maintenance lock is readable; use its exact token to clear it");
}
