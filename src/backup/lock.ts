import { join, resolve } from "node:path";

import type { BackupConfig } from "./config.ts";
import {
  FILE_LOCK_STALE_MILLISECONDS,
  LOCK_UUID_PATTERN,
  acquireFileLock,
  inspectFileLock,
  inspectOrdinaryLockFile,
  parseLockFileContents,
  readFileLock,
  recoverInterruptedLockArtifacts,
  unlinkLockWithIdentity,
  validateFileLockClock,
  type FileLockInspection,
  type FileLockRecord,
  type FileLockStatus,
} from "../infrastructure/storage/file-lock.ts";

const LABEL = "backup lock";
const MAX_OPERATION_LENGTH = 64;
const STAGED_PREFIX = ".perpay-local-backup-lock-";
const RECLAIM_PREFIX = "perpay-local-backup-lock-reclaim-";
const CREATE_TEMP_PATTERN = new RegExp(`^\\.perpay-local-backup-lock-${LOCK_UUID_PATTERN}\\.tmp$`, "u");
const RECLAIM_TEMP_PATTERN = new RegExp(`^perpay-local-backup-lock-reclaim-${LOCK_UUID_PATTERN}\\.tmp$`, "u");

export const BACKUP_CYCLE_TIMEOUT_MILLISECONDS = 6 * 60 * 60 * 1_000;
/** A lock is only eligible for explicit operator cleanup after this interval. */
export const BACKUP_LOCK_STALE_MILLISECONDS = FILE_LOCK_STALE_MILLISECONDS;

export type BackupLockRecord = FileLockRecord;
export type BackupLockStatus = FileLockStatus;
export type BackupLockInspection = FileLockInspection;

export interface BackupLock {
  readonly path: string;
  readonly record: BackupLockRecord;
  release(): void;
}

export interface ClearBackupLockOptions {
  readonly expectedToken?: string | undefined;
  readonly confirmNoBackupProcess: boolean;
  readonly forceUnreadableLock?: boolean | undefined;
  readonly now: number;
}

export function backupLockPath(config: Pick<BackupConfig, "backupDirectory">): string {
  return join(resolve(config.backupDirectory), "perpay-local-backup.lock");
}

function recover(path: string): void {
  recoverInterruptedLockArtifacts(path, CREATE_TEMP_PATTERN, RECLAIM_TEMP_PATTERN, LABEL);
}

export function acquireBackupLock(config: BackupConfig, operation: string, now: number): BackupLock {
  const path = backupLockPath(config);
  const lock = acquireFileLock(path, operation, now, {
    label: LABEL,
    maxOperationLength: MAX_OPERATION_LENGTH,
    stagedPrefix: STAGED_PREFIX,
    beforeAcquire: () => recover(path),
    onExists(existing, readError) {
      if (existing === null) {
        throw new Error(
          "backup lock is unreadable; stop all backup processes and use clear-lock " +
          "with --force-unreadable-lock after the seven-hour safety interval",
          { cause: readError },
        );
      }
      const createdAt = Date.parse(existing.createdAt);
      if (now < createdAt) {
        throw new Error("backup lock clock is ahead of the current clock");
      }
      if (now - createdAt <= BACKUP_LOCK_STALE_MILLISECONDS) {
        throw new Error("another backup operation is already running");
      }
      throw new Error(
        `backup lock is stale; stop all backup processes and clear it explicitly with token ${existing.token}`,
      );
    },
  });
  return Object.freeze({ path: lock.path, record: lock.record, release: lock.release });
}

/**
 * Clears a lock only after an operator has stopped every backup process and
 * supplied the exact token. No process ever deletes a lock solely because it is old.
 */
export function clearStaleBackupLock(config: BackupConfig, options: ClearBackupLockOptions): BackupLockRecord {
  if (!options.confirmNoBackupProcess) {
    throw new Error("clearing a backup lock requires explicit process-stop confirmation");
  }
  validateFileLockClock(options.now, "backup lock clock");
  const path = backupLockPath(config);
  recover(path);

  if (options.forceUnreadableLock) {
    if (options.expectedToken !== undefined) {
      throw new Error("an unreadable backup lock cannot be cleared with a token");
    }
    const identity = inspectOrdinaryLockFile(path, "backup lock must be an ordinary file");
    const age = options.now - identity.modifiedAtMilliseconds;
    if (age < 0) throw new Error("backup lock clock is ahead of the file clock");
    if (age <= BACKUP_LOCK_STALE_MILLISECONDS) {
      throw new Error("an unreadable backup lock must be older than seven hours before clearing");
    }
    unlinkLockWithIdentity(path, identity, "backup lock identity changed while clearing an unreadable lock", {
      reclaimPrefix: RECLAIM_PREFIX,
    });
    return Object.freeze({
      formatVersion: 1,
      token: "unreadable-lock-cleared",
      operation: "unreadable-lock-cleared",
      createdAt: new Date(identity.modifiedAtMilliseconds).toISOString(),
    });
  }

  if (options.expectedToken === undefined) {
    throw new Error("clearing a readable backup lock requires its exact token");
  }
  const before = inspectOrdinaryLockFile(path, "backup lock must be an ordinary file");
  const record = readBackupLock(config);
  if (record.token !== options.expectedToken) {
    throw new Error("backup lock token does not match");
  }
  const createdAt = Date.parse(record.createdAt);
  if (options.now < createdAt) {
    throw new Error("backup lock clock is ahead of the current clock");
  }
  if (options.now - createdAt <= BACKUP_LOCK_STALE_MILLISECONDS) {
    throw new Error("backup lock is not older than the seven-hour safety interval");
  }
  unlinkLockWithIdentity(path, before, "backup lock identity changed while reclaiming it", {
    reclaimPrefix: RECLAIM_PREFIX,
    verifyToken() {
      if (parseLockFileContents(path, LABEL, MAX_OPERATION_LENGTH).token !== record.token) {
        throw new Error("backup lock token changed while reclaiming it");
      }
    },
  });
  return record;
}

export function readBackupLock(config: BackupConfig): BackupLockRecord {
  const path = backupLockPath(config);
  recover(path);
  return readFileLock(path, LABEL, MAX_OPERATION_LENGTH, {
    sizeError: "backup lock must be a small ordinary file",
  });
}

/** Pure read-only lock classification used by health probes and `inspect-lock`. */
export function inspectBackupLock(
  config: Pick<BackupConfig, "backupDirectory">,
  now: number,
): BackupLockInspection {
  return inspectFileLock(backupLockPath(config), now, {
    label: LABEL,
    maxOperationLength: MAX_OPERATION_LENGTH,
    expiredAfterMilliseconds: BACKUP_CYCLE_TIMEOUT_MILLISECONDS,
    staleMilliseconds: BACKUP_LOCK_STALE_MILLISECONDS,
    unreadableCleanupEligible: true,
    requirePrivateMode: true,
  });
}
