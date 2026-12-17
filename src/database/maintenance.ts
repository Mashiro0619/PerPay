import { createHash, randomUUID } from "node:crypto";
import { safeErrorCode } from "../audit/activity.ts";
import { verifyAlipayAccountSecrets } from "../alipay-accounts/integrity.ts";
import {
  constants as fsConstants,
  copyFileSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

import { DATABASE_COMPATIBILITY } from "../version.ts";

import { inspectFileLock } from "../infrastructure/storage/file-lock.ts";
import {
  isFileSystemError,
  loadMasterKeyFromEnvOrFile,
  removeSqliteArtifacts,
  sha256FileSync as sha256File,
  syncFile,
} from "../infrastructure/storage/fs.ts";

import { RuntimeSecretCipher, type EncryptedSecret } from "../settings/crypto.ts";

import {
  createVerifiedDatabaseBackup,
  assertDatabaseIntegrity,
} from "./database.ts";
import { openIntegrityDatabase } from "./connection.ts";
import { inspectDatabaseStorage, readDatabaseStoragePages, type DatabaseStoragePages } from "./storage.ts";
import { BACKUP_WRITE_RESERVE_BYTES, inspectStorageHeadroom, StorageCapacityError } from "../infrastructure/storage/capacity.ts";
import {
  acquireDatabaseMaintenanceLock,
  assertDatabaseMaintenanceIdle,
  databaseMaintenanceLockPath,
  DATABASE_MAINTENANCE_LOCK_STALE_MILLISECONDS,
  forceClearUnreadableDatabaseMaintenanceLock,
  forceReleaseDatabaseMaintenanceLock,
  readDatabaseMaintenanceLock,
  syncDirectory,
  type DatabaseMaintenanceLockRecord,
} from "./maintenance-lock.ts";
import {
  hardenExistingPrivateDirectory,
  hardenExistingPrivateFile,
  hardenProcessFileCreation,
  hardenSqliteArtifacts,
} from "../infrastructure/storage/permissions.ts";

const DATABASE_NAME = "perpay.sqlite3";
const BACKUP_NAME_PATTERN =
  /^perpay\.sqlite3\.pre-migration-v(0|[1-9]\d*)-to-v([1-9]\d*)\.sqlite3$/;
const OPERATIONAL_BACKUP_NAME_PATTERN =
  /^perpay\.sqlite3\.backup-((?:\d{4}|[+-]\d{6})-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z)-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.sqlite3$/u;
const PRE_RESTORE_QUARANTINE_NAME_PATTERN =
  /^perpay\.sqlite3\.before-restore-((?:\d{4}|[+-]\d{6})-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z)-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const RESTORE_STAGING_NAME_PATTERN =
  /^\.perpay\.sqlite3\.restore-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/u;
const UNREADABLE_QUARANTINE_NAME_PATTERN = /^perpay-unreadable-before-restore-/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const SQLITE_TIMEOUT_MILLISECONDS = 5_000;
const BACKUP_PUBLICATION_LOCK_ANCHOR = ".perpay-source-publication";
const RESTORE_CONFIRMATION_ARGUMENT = "--confirm-replace-current-database";
const MAX_PRE_RESTORE_QUARANTINES = 4_096;
const MAX_QUARANTINE_ERROR_LENGTH = 256;
const CURRENT_SQLITE_SUFFIXES = ["", "-wal", "-shm", "-journal"] as const;

class MaintenanceLeaseClaimedError extends Error {
  readonly leaseClaimed = true;

  constructor(cause: unknown) {
    super("database maintenance lease was claimed but quiescing did not finish", { cause });
  }
}

export interface MigrationBackup {
  readonly name: string;
  readonly fromVersion: number;
  readonly toVersion: number;
}

export interface RestoreMigrationBackupOptions {
  readonly dataDirectory: string;
  readonly backupName: string;
  readonly confirmReplaceCurrentDatabase: boolean;
  /** Deployment key used to verify the selected backup before swap. */
  readonly masterKey: Uint8Array;
  readonly now?: number | undefined;
}

export interface RestoreMigrationBackupResult {
  readonly backupName: string;
  readonly restoredSchemaVersion: number;
  readonly quarantinedDatabaseName: string;
  readonly sha256: string;
  readonly instanceId: string | null;
}

export interface RestoreOperationalBackupOptions {
  readonly dataDirectory: string;
  readonly backupDirectory?: string | undefined;
  readonly backupName: string;
  readonly expectedSha256: string;
  readonly confirmReplaceCurrentDatabase: boolean;
  /** Explicit operator confirmation to preserve an unreadable current database after stopping all writers. */
  readonly quarantineUnreadableCurrent?: boolean | undefined;
  /** 已有已验证且保留的安全副本时，可省略第二份当前数据库副本。 */
  readonly preserveCurrentDatabase?: boolean | undefined;
  /** Invoked after every source/target preflight check passes and immediately before quarantine or publication. */
  readonly onBeforePublish?: (() => void) | undefined;
  /** Deployment key used to verify the selected backup before swap. */
  readonly masterKey: Uint8Array;
  readonly now?: number | undefined;
}

export interface RestoreOperationalBackupResult {
  readonly backupName: string;
  readonly restoredSchemaVersion: number;
  readonly sha256: string;
  readonly quarantinedDatabaseName: string | null;
}

export interface CreateOperationalBackupOptions {
  readonly dataDirectory: string;
  readonly backupDirectory?: string | undefined;
  readonly now?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface OperationalBackupResult {
  readonly name: string;
  readonly schemaVersion: number;
  readonly instanceId: string | null;
  readonly pages: number;
  readonly sizeBytes: number;
  readonly sha256: string;
}

export interface CompactDatabaseOptions {
  readonly dataDirectory: string;
  readonly masterKey: Uint8Array;
  readonly confirmStoppedServices: boolean;
  readonly now?: number | undefined;
}

export interface CompactDatabaseResult {
  readonly instanceId: string;
  readonly before: DatabaseStoragePages;
  readonly after: DatabaseStoragePages;
  readonly reclaimedBytes: number;
}

/**
 * Metadata for a database displaced by a restore.  Quarantine files are
 * intentionally inspectable even when their SQLite contents are damaged: the
 * name, ordinary-file identity, and digest are enough to make an explicit
 * operator deletion safe.
 */
export interface PreRestoreQuarantine {
  readonly name: string;
  readonly status: "verified" | "invalid";
  readonly schemaVersion: number | null;
  readonly sizeBytes: number | null;
  readonly modifiedAt: string | null;
  readonly sha256: string | null;
  readonly error: string | null;
}

export interface DeletePreRestoreQuarantineOptions {
  readonly dataDirectory: string;
  readonly quarantineName: string;
  readonly expectedSha256: string;
  readonly confirmDeletePreRestoreQuarantine: boolean;
  readonly now?: number | undefined;
}

export interface DeletePreRestoreQuarantineResult {
  readonly deleted: PreRestoreQuarantine;
}

export interface PrunePreRestoreQuarantinesOptions {
  readonly dataDirectory: string;
  readonly keepCount: number;
  readonly confirmPrunePreRestoreQuarantines: boolean;
  readonly now?: number | undefined;
}

export interface PrunePreRestoreQuarantinesResult {
  readonly kept: readonly PreRestoreQuarantine[];
  readonly deleted: readonly PreRestoreQuarantine[];
}

export interface ClearStaleMaintenanceLockOptions {
  readonly dataDirectory: string;
  readonly backupDirectory?: string | undefined;
  readonly lockToken?: string | undefined;
  readonly confirmNoMaintenanceProcess: boolean;
  readonly forceAbandonMaintenanceLease?: boolean | undefined;
  readonly finalizeInterruptedFreshRestore?: boolean | undefined;
  readonly forceUnreadableLock?: boolean | undefined;
  /** Explicit operator acknowledgement when clearing a lock beside quarantined/staging restore evidence with no active DB. */
  readonly allowMissingDatabase?: boolean | undefined;
  readonly now?: number | undefined;
}

interface FileIdentity {
  readonly device: bigint;
  readonly inode: bigint;
  readonly size: bigint;
  readonly modifiedAtNanoseconds: bigint;
}

interface CurrentSqliteArtifact {
  readonly suffix: typeof CURRENT_SQLITE_SUFFIXES[number];
  readonly identity: FileIdentity;
  readonly sha256: string;
}

interface RestoreDirectory {
  readonly path: string;
  readonly device: bigint;
  readonly inode: bigint;
}

export function listMigrationBackups(dataDirectory: string): readonly MigrationBackup[] {
  const directory = inspectDataDirectory(dataDirectory);
  const backups: MigrationBackup[] = [];
  for (const name of readdirSync(directory)) {
    const parsed = parseMigrationBackupName(name);
    if (parsed === null) continue;
    const path = join(directory, name);
    inspectOrdinaryFile(path, "migration backup");
    assertSelfContainedSqlite(path, "migration backup");
    backups.push(parsed);
  }
  return Object.freeze(backups.sort((left, right) =>
    left.toVersion - right.toVersion || left.fromVersion - right.fromVersion ||
    compareCodeUnits(left.name, right.name)
  ));
}

/** Reclaims unused pages in place after the application has stopped. */
export function compactDatabase(options: CompactDatabaseOptions): CompactDatabaseResult {
  return runStoppedDatabaseMaintenance(options, "compact-database");
}

function runStoppedDatabaseMaintenance(
  options: CompactDatabaseOptions,
  command: "compact-database",
  operation?: (connection: DatabaseSync, dataDirectory: string, now: number, instanceId: string) => void,
): CompactDatabaseResult {
  if (!options.confirmStoppedServices) throw new Error("database compaction requires confirmation that app and backup services are stopped");
  const now = inspectMaintenanceNow(options.now);
  const directory = inspectDataDirectory(options.dataDirectory, true);
  const target = join(directory, DATABASE_NAME);
  const identity = inspectOrdinaryFile(target, "application database", false);
  const probe = new DatabaseSync(target, { readOnly: true, defensive: true, readBigInts: true, timeout: SQLITE_TIMEOUT_MILLISECONDS });
  let before: DatabaseStoragePages;
  try {
    if (hasLiveLease(probe, now)) throw new Error("application database is still owned; stop app and backup before compaction");
    before = readDatabaseStoragePages(probe, target);
  } finally { probe.close(); }
  const instanceId = assertBackupMasterKey(target, options.masterKey, true)!;
  const headroom = inspectStorageHeadroom(directory, BigInt(before.totalBytes) * 2n + BACKUP_WRITE_RESERVE_BYTES);
  if (!headroom.sufficient) throw new StorageCapacityError(headroom.availableBytes, headroom.requiredBytes);
  const lock = acquireDatabaseMaintenanceLock(target, command, now);
  let claimed = false, retainLock = false;
  try {
    assertFilePathIdentity(target, identity, "application database", false, "compaction was being prepared");
    claimed = claimAndQuiesceApplicationDatabase(target, now, lock.token, "compaction");
    const database = new DatabaseSync(target, { enableForeignKeyConstraints: true, defensive: true, readBigInts: true, timeout: SQLITE_TIMEOUT_MILLISECONDS });
    let previousTemporaryDirectory: unknown;
    let temporaryDirectoryChanged = false;
    try {
      previousTemporaryDirectory = database.prepare("PRAGMA temp_store_directory").get()?.temp_store_directory;
      // VACUUM needs a temporary database; the maintenance container's /tmp is only 64 MiB.
      database.exec("PRAGMA synchronous = FULL; PRAGMA temp_store = FILE");
      database.exec(`PRAGMA temp_store_directory = '${directory.replaceAll("'", "''")}'`);
      temporaryDirectoryChanged = true;
      if (database.prepare("PRAGMA temp_store_directory").get()?.temp_store_directory !== directory) {
        throw new Error("SQLite cannot place compaction temporary files in the data directory");
      }
      assertDatabaseIntegrity(database, "database failed integrity checks before compaction");
      operation?.(database, directory, now, instanceId);
      database.exec("VACUUM");
      assertDatabaseIntegrity(database, "database failed integrity checks after compaction");
      deleteMaintenanceLease(database, lock.token);
      claimed = false;
      const after = readDatabaseStoragePages(database, target);
      syncFile(target);
      syncDirectory(directory);
      return { instanceId, before, after, reclaimedBytes: Math.max(0, before.totalBytes - after.totalBytes) };
    } finally {
      try {
        if (temporaryDirectoryChanged) database.exec(`PRAGMA temp_store_directory = '${String(previousTemporaryDirectory ?? "").replaceAll("'", "''")}'`);
      } finally { database.close(); }
    }
  } catch (error) {
    if (error instanceof MaintenanceLeaseClaimedError) claimed = true;
    if (claimed) {
      try {
        const database = openIntegrityDatabase(target, { readOnly: true, defensive: true, readBigInts: true, timeout: SQLITE_TIMEOUT_MILLISECONDS });
        try { assertDatabaseIntegrity(database, "database failed integrity checks after interrupted compaction"); }
        finally { database.close(); }
        releaseMaintenanceLease(target, lock.token);
      } catch (releaseError) {
        retainLock = true;
        throw new AggregateError([error, releaseError], "database compaction failed; the maintenance lock was retained for recovery");
      }
    }
    throw error;
  } finally {
    if (!retainLock) lock.release();
  }
}

/** Lists restore quarantines without allowing one corrupt file to hide the rest. */
export function listPreRestoreQuarantines(
  dataDirectory: string,
  now: number = Date.now(),
): readonly PreRestoreQuarantine[] {
  const clock = inspectMaintenanceNow(now);
  const directory = inspectDataDirectory(dataDirectory);
  const names = readdirSync(directory).filter((name) =>
    PRE_RESTORE_QUARANTINE_NAME_PATTERN.test(name),
  );
  if (names.length > MAX_PRE_RESTORE_QUARANTINES) {
    throw new Error(
      `data directory contains more than ${MAX_PRE_RESTORE_QUARANTINES} restore quarantines`,
    );
  }
  return Object.freeze(
    names
      .map((name) => inspectPreRestoreQuarantine(directory, name, clock))
      .sort(comparePreRestoreQuarantinesNewestFirst),
  );
}

/** Deletes one exact quarantine after an operator supplies its observed digest. */
export function deletePreRestoreQuarantine(
  options: DeletePreRestoreQuarantineOptions,
): DeletePreRestoreQuarantineResult {
  if (!options.confirmDeletePreRestoreQuarantine) {
    throw new Error("deleting a restore quarantine requires explicit confirmation");
  }
  assertExpectedSha256(options.expectedSha256);
  if (
    basename(options.quarantineName) !== options.quarantineName ||
    !PRE_RESTORE_QUARANTINE_NAME_PATTERN.test(options.quarantineName)
  ) {
    throw new TypeError("restore quarantine name is invalid");
  }
  const now = inspectMaintenanceNow(options.now);
  const directory = inspectDataDirectory(options.dataDirectory);
  const target = resolve(directory, DATABASE_NAME);
  const quarantinePath = resolve(directory, options.quarantineName);
  if (dirname(quarantinePath) !== directory || quarantinePath === target) {
    throw new Error("restore quarantine escaped the data directory");
  }

  const lock = acquireDatabaseMaintenanceLock(
    target,
    `delete-pre-restore-quarantine:${options.quarantineName}`,
    now,
  );
  try {
    const inspected = inspectDeletablePreRestoreQuarantine(
      directory,
      options.quarantineName,
      now,
    );
    if (inspected.sha256 !== options.expectedSha256) {
      throw new Error("restore quarantine SHA-256 does not match the expected value");
    }
    unlinkPreRestoreQuarantine(directory, inspected, options.expectedSha256);
    return Object.freeze({ deleted: inspected });
  } finally {
    lock.release();
  }
}

/** Keeps the newest N restore quarantines and removes older verified files. */
export function prunePreRestoreQuarantines(
  options: PrunePreRestoreQuarantinesOptions,
): PrunePreRestoreQuarantinesResult {
  if (!options.confirmPrunePreRestoreQuarantines) {
    throw new Error("pruning restore quarantines requires explicit confirmation");
  }
  if (
    !Number.isSafeInteger(options.keepCount) ||
    options.keepCount < 1 ||
    options.keepCount > MAX_PRE_RESTORE_QUARANTINES
  ) {
    throw new RangeError(
      `restore quarantine keep count must be an integer from 1 to ${MAX_PRE_RESTORE_QUARANTINES}`,
    );
  }
  const now = inspectMaintenanceNow(options.now);
  const directory = inspectDataDirectory(options.dataDirectory);
  const target = resolve(directory, DATABASE_NAME);
  const lock = acquireDatabaseMaintenanceLock(
    target,
    `prune-pre-restore-quarantines:${options.keepCount}`,
    now,
  );
  try {
    const quarantines = listPreRestoreQuarantines(directory, now);
    // Invalid quarantines are never part of count-based deletion.  Preserve
    // them for the exact name/digest cleanup path, and keep N independently
    // verified recovery points even when a newer invalid file exists.
    const invalid = quarantines.filter((candidate) => candidate.status === "invalid");
    const verified = quarantines.filter((candidate) => candidate.status === "verified");
    const candidates = verified.slice(options.keepCount);
    const kept = [...invalid, ...verified.slice(0, options.keepCount)]
      .sort(comparePreRestoreQuarantinesNewestFirst);
    // Preflight every deletion before unlinking the first file.  This keeps a
    // race or unsafe artifact from producing a partially applied retention set.
    const deletable = candidates.map((candidate) => {
      const expectedSha256 = candidate.sha256;
      if (expectedSha256 === null) {
        throw new Error(`restore quarantine ${candidate.name} cannot be verified for deletion`);
      }
      const inspected = inspectDeletablePreRestoreQuarantine(directory, candidate.name, now);
      if (inspected.status !== "verified" || inspected.sha256 !== expectedSha256) {
        throw new Error("restore quarantine SHA-256 changed before retention deletion");
      }
      return inspected;
    });
    for (const candidate of deletable) {
      if (candidate.sha256 === null) {
        throw new Error(`restore quarantine ${candidate.name} cannot be verified for deletion`);
      }
      unlinkPreRestoreQuarantine(directory, candidate, candidate.sha256);
    }
    return Object.freeze({
      kept: Object.freeze(kept),
      deleted: Object.freeze(deletable),
    });
  } finally {
    lock.release();
  }
}

/** Creates and verifies a current-state online backup while the application may be running. */
export async function createOperationalBackup(
  options: CreateOperationalBackupOptions,
): Promise<OperationalBackupResult> {
  const now = options.now ?? Date.now();
  const timestamp = new Date(now);
  if (!Number.isSafeInteger(now) || now < 0 || Number.isNaN(timestamp.getTime())) {
    throw new RangeError("maintenance clock is invalid");
  }
  const sourceReadOnly = options.backupDirectory !== undefined;
  const directory = inspectDataDirectory(options.dataDirectory, sourceReadOnly);
  const backupDirectory = options.backupDirectory === undefined
    ? directory
    : inspectBackupDirectory(options.backupDirectory);
  const source = resolve(directory, DATABASE_NAME);
  // A backup service receives the live-data volume read-only, so it cannot
  // create the database-side lock.  This shared publication lock closes the
  // coordination gap with restore operations using a separate backup volume.
  const publicationLock = options.backupDirectory === undefined
    ? null
    : acquireDatabaseMaintenanceLock(
      join(backupDirectory, BACKUP_PUBLICATION_LOCK_ANCHOR),
      "publish-operational-backup",
      now,
    );
  try {
    const sourceIdentity = inspectOrdinaryFile(source, "application database", !sourceReadOnly);
    assertDatabaseMaintenanceIdle(source);

    const name = `${DATABASE_NAME}.backup-${timestamp.toISOString().replaceAll(":", "-")}-${randomUUID()}.sqlite3`;
    const target = resolve(backupDirectory, name);
    const staging = resolve(backupDirectory, `.creating-${randomUUID()}.tmp`);
    const database = new DatabaseSync(source, {
      readOnly: true,
      enableForeignKeyConstraints: true,
      timeout: SQLITE_TIMEOUT_MILLISECONDS,
      readBigInts: true,
      defensive: true,
    });
    let databaseClosed = false;
    let snapshotActive = false;
    let targetPublished = false;
    try {
    // A pinned WAL read snapshot prevents other connections' writes from
    // restarting the online backup at each copy step.
    database.exec("BEGIN");
    snapshotActive = true;
    database.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get();
    const backup = await createVerifiedDatabaseBackup(
      database,
      source,
      staging,
      options.signal,
    );
    options.signal?.throwIfAborted();
    database.exec("COMMIT");
    snapshotActive = false;
    database.close();
    databaseClosed = true;
    const stagingIdentity = inspectOrdinaryFile(staging, "operational backup staging file");
    assertSelfContainedSqlite(staging, "operational backup staging file");
    const schemaVersion = backup.schemaVersion;
    if (!Number.isSafeInteger(schemaVersion) || schemaVersion < 1) {
      throw new Error("operational backup staging file has no verified schema version");
    }
    const sizeBytes = Number(stagingIdentity.size);
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) {
      throw new Error("operational backup staging file size is invalid");
    }

    // Publish only while destructive maintenance is excluded. The hard link is
    // a same-filesystem, no-replace operation; unlinking staging leaves exactly
    // one durable name for the verified bytes.
    const lock = options.backupDirectory === undefined
      ? acquireDatabaseMaintenanceLock(source, "publish-operational-backup", now)
      : null;
    try {
      // A backup service receives the live-data volume read-only. The initial
      // idle check plus source identity check provide a read-only publication
      // barrier; same-volume maintenance keeps its stronger writable lease.
      if (lock === null) assertDatabaseMaintenanceIdle(source);
      assertFilePathIdentity(source, sourceIdentity, "application database", !sourceReadOnly);
      assertFileIdentity(staging, stagingIdentity, "operational backup staging file");
      assertSelfContainedSqlite(staging, "operational backup staging file");
      options.signal?.throwIfAborted();
      linkSync(staging, target);
      targetPublished = true;
      unlinkSync(staging);
      inspectOrdinaryFile(target, "operational backup");
      syncDirectory(backupDirectory);
      return Object.freeze({
        name,
        schemaVersion,
        instanceId: backup.instanceId,
        pages: backup.pages,
        sizeBytes,
        sha256: backup.sha256,
      });
    } finally {
      lock?.release();
    }
    } catch (error) {
      try {
        if (snapshotActive) database.exec("ROLLBACK");
      } finally {
        removeSqliteArtifacts(staging);
        if (targetPublished) {
          removeSqliteArtifacts(target);
          syncDirectory(backupDirectory);
        }
      }
      throw error;
    } finally {
      if (!databaseClosed) database.close();
    }
  } finally {
    publicationLock?.release();
  }
}

export function inspectMaintenanceLock(
  dataDirectory: string,
): DatabaseMaintenanceLockRecord {
  const directory = inspectDataDirectory(dataDirectory);
  return readDatabaseMaintenanceLock(resolve(directory, DATABASE_NAME));
}

export interface PublicationLockInspection {
  readonly status: "missing" | "active" | "stale" | "future" | "unreadable";
  readonly record: DatabaseMaintenanceLockRecord | null;
  readonly ageMilliseconds: number | null;
  readonly cleanupEligible: boolean;
}

export function publicationLockPath(backupDirectory: string): string {
  return databaseMaintenanceLockPath(publicationLockAnchor(backupDirectory));
}

function publicationLockAnchor(backupDirectory: string): string {
  return resolve(backupDirectory, BACKUP_PUBLICATION_LOCK_ANCHOR);
}

export function inspectPublicationLock(
  backupDirectory: string,
  now = Date.now(),
): PublicationLockInspection {
  if (!Number.isSafeInteger(now) || now < 0) throw new RangeError("maintenance clock is invalid");
  const directory = inspectBackupDirectory(backupDirectory, false);
  const inspected = inspectFileLock(databaseMaintenanceLockPath(publicationLockAnchor(directory)), now, {
    label: "database maintenance lock",
    maxOperationLength: 128,
    staleMilliseconds: DATABASE_MAINTENANCE_LOCK_STALE_MILLISECONDS,
    clockErrorLabel: "maintenance clock",
  });
  return inspected as PublicationLockInspection;
}

export interface ClearStalePublicationLockOptions {
  readonly backupDirectory: string;
  readonly lockToken?: string | undefined;
  readonly confirmNoMaintenanceProcess: boolean;
  readonly forceUnreadableLock?: boolean | undefined;
  readonly now?: number | undefined;
}

export function clearStalePublicationLock(
  options: ClearStalePublicationLockOptions,
): DatabaseMaintenanceLockRecord {
  if (!options.confirmNoMaintenanceProcess) {
    throw new Error("clearing a publication lock requires explicit process-stop confirmation");
  }
  if (options.forceUnreadableLock && options.lockToken !== undefined) {
    throw new Error("an unreadable publication lock cannot be cleared with a token");
  }
  const now = options.now ?? Date.now();
  if (!Number.isSafeInteger(now) || now < 0) throw new RangeError("maintenance clock is invalid");
  const directory = inspectBackupDirectory(options.backupDirectory);
  const anchor = publicationLockAnchor(directory);
  const path = databaseMaintenanceLockPath(anchor);
  let record: DatabaseMaintenanceLockRecord;
  try {
    record = readDatabaseMaintenanceLock(anchor);
  } catch (error) {
    if (!options.forceUnreadableLock) throw error;
    const stat = lstatSync(path);
    if (stat.isFile() === false || stat.isSymbolicLink() || stat.nlink !== 1) throw error;
    const age = now - stat.mtimeMs;
    if (!Number.isFinite(age) || age <= DATABASE_MAINTENANCE_LOCK_STALE_MILLISECONDS) {
      throw new Error("unreadable publication lock is not older than the seven-hour safety interval", { cause: error });
    }
    forceClearUnreadableDatabaseMaintenanceLock(anchor);
    return Object.freeze({ formatVersion: 1, token: "unreadable-lock-cleared", operation: "unreadable-lock-cleared", createdAt: new Date(now).toISOString() });
  }
  if (options.lockToken === undefined || record.token !== options.lockToken) {
    throw new Error("publication lock token does not match");
  }
  const age = now - Date.parse(record.createdAt);
  if (age < 0) throw new Error("publication lock clock is ahead of the current clock");
  if (age <= DATABASE_MAINTENANCE_LOCK_STALE_MILLISECONDS) {
    throw new Error("publication lock is not older than the seven-hour safety interval");
  }
  return forceReleaseDatabaseMaintenanceLock(anchor, options.lockToken);
}

export function clearStaleMaintenanceLock(
  options: ClearStaleMaintenanceLockOptions,
): DatabaseMaintenanceLockRecord {
  if (!options.confirmNoMaintenanceProcess) {
    throw new Error("clearing a maintenance lock requires explicit process-stop confirmation");
  }
  const now = options.now ?? Date.now();
  if (!Number.isSafeInteger(now) || now < 0) {
    throw new RangeError("maintenance clock is invalid");
  }
  const directory = inspectDataDirectory(options.dataDirectory);
  const target = resolve(directory, DATABASE_NAME);
  if (
    options.finalizeInterruptedFreshRestore &&
    (options.forceAbandonMaintenanceLease || options.forceUnreadableLock)
  ) {
    throw new Error(
      "interrupted fresh restore finalization cannot be combined with another force option",
    );
  }
  let record: DatabaseMaintenanceLockRecord;
  try {
    record = readDatabaseMaintenanceLock(target);
  } catch (error) {
    if (!options.forceUnreadableLock || options.lockToken !== undefined) throw error;
    assertNoLiveApplicationLease(target, now);
    if (!pathEntryExists(target)) {
      assertSelfContainedSqlite(target, "missing application database");
      if (!options.allowMissingDatabase) {
        assertNoUnpublishedRestoreEvidence(directory);
      }
    }
    forceClearUnreadableDatabaseMaintenanceLock(target);
    return Object.freeze({
      formatVersion: 1,
      token: "unreadable-lock-cleared",
      operation: "unreadable-lock-cleared",
      createdAt: new Date(now).toISOString(),
    });
  }
  if (options.lockToken === undefined || record.token !== options.lockToken) {
    throw new Error("database maintenance lock token does not match");
  }

  if (options.finalizeInterruptedFreshRestore) {
    const backupDirectory = options.backupDirectory === undefined
      ? directory
      : inspectBackupDirectory(options.backupDirectory);
    finalizeInterruptedFreshRestorePublication(
      directory,
      backupDirectory,
      target,
      record,
      now,
    );
  }

  if (!pathEntryExists(target)) {
    assertSelfContainedSqlite(target, "missing application database");
    if (!options.allowMissingDatabase) {
      assertNoUnpublishedRestoreEvidence(directory);
    }
  } else {
    inspectOrdinaryFile(target, "application database");
    const database = new DatabaseSync(target, {
      enableForeignKeyConstraints: true,
      timeout: SQLITE_TIMEOUT_MILLISECONDS,
      readBigInts: true,
      defensive: true,
    });
    try {
      if (tableExists(database, "app_lease")) {
        const lease = database
          .prepare("SELECT owner_token, expires_at FROM app_lease WHERE lease_key = 1")
          .get() as { owner_token: string; expires_at: bigint | number } | undefined;
        if (lease !== undefined) {
          const expectedMaintenanceToken = maintenanceLeaseToken(record.token);
          if (lease.owner_token === expectedMaintenanceToken) {
            if (
              Number(lease.expires_at) > now &&
              !options.forceAbandonMaintenanceLease
            ) {
              throw new Error(
                "maintenance lease is still live; verify the process is stopped and use the explicit abandon flag",
              );
            }
            deleteMaintenanceLease(database, record.token);
          } else if (Number(lease.expires_at) > now) {
            throw new Error("a live application lease prevents clearing the maintenance lock");
          } else if (lease.owner_token.startsWith("maintenance:")) {
            throw new Error("database maintenance lease token does not match the lock file");
          }
        }
      }
    } finally {
      database.close();
    }
  }
  return forceReleaseDatabaseMaintenanceLock(target, options.lockToken);
}

/** Restores a verified migration backup. The application service must be stopped first. */
export function restoreMigrationBackup(
  options: RestoreMigrationBackupOptions,
): RestoreMigrationBackupResult {
  if (!options.confirmReplaceCurrentDatabase) {
    throw new Error(
      "restoring replaces the active database; explicit replacement confirmation is required",
    );
  }
  const now = options.now ?? Date.now();
  const timestamp = new Date(now);
  if (!Number.isSafeInteger(now) || now < 0 || Number.isNaN(timestamp.getTime())) {
    throw new RangeError("maintenance clock is invalid");
  }

  const directory = inspectDataDirectory(options.dataDirectory);
  const parsedName = parseMigrationBackupName(options.backupName);
  if (parsedName === null || basename(options.backupName) !== options.backupName) {
    throw new TypeError("migration backup name is invalid");
  }
  const source = resolve(directory, options.backupName);
  const target = resolve(directory, DATABASE_NAME);
  if (dirname(source) !== directory || source === target) {
    throw new Error("migration backup escaped the data directory");
  }
  // Complete source preflight before claiming the live database. Historical
  // migration backups may predate runtime_master_key_guard, so verify it only
  // when present; current-state backups below require it unconditionally.
  const preflightSourceIdentity = inspectOrdinaryFile(source, "migration backup");
  assertSelfContainedSqlite(source, "migration backup");
  const preflightSourceHash = sha256File(source);
  const preflightSchemaVersion = inspectDatabase(source, now, true, "migration backup", {
    allowRecoverableAdminAccess: true,
  });
  if (preflightSchemaVersion !== parsedName.fromVersion) {
    throw new Error("migration backup schema does not match its filename");
  }
  const sourceInstanceId = assertBackupMasterKey(source, options.masterKey, false);

  const lock = acquireDatabaseMaintenanceLock(
    target,
    `restore-migration-backup:${parsedName.name}`,
    now,
  );
  let maintenanceLeaseClaimed = false;
  let targetReplaced = false;
  let replacementDurable = false;
  let retainMaintenanceLock = false;
  const transactionId = randomUUID();
  const staging = join(directory, `.${DATABASE_NAME}.restore-${transactionId}.tmp`);
  const quarantine = join(
    directory,
    `${DATABASE_NAME}.before-restore-${timestamp.toISOString().replaceAll(":", "-")}-${transactionId}`,
  );
  const quarantineStaging = `${quarantine}.staging`;

  try {
    const preQuiesceTargetIdentity = inspectOrdinaryFile(target, "application database");
    maintenanceLeaseClaimed = claimAndQuiesceApplicationDatabase(target, now, lock.token);
    const targetIdentity = assertFilePathIdentity(
      target,
      preQuiesceTargetIdentity,
      "application database",
      true,
      "the database restore was being prepared",
    );
    assertSelfContainedSqlite(target, "application database");

    const sourceIdentity = inspectOrdinaryFile(source, "migration backup");
    if (
      sourceIdentity.device !== preflightSourceIdentity.device ||
      sourceIdentity.inode !== preflightSourceIdentity.inode ||
      sourceIdentity.size !== preflightSourceIdentity.size ||
      sourceIdentity.modifiedAtNanoseconds !== preflightSourceIdentity.modifiedAtNanoseconds
    ) {
      throw new Error("migration backup changed after source preflight");
    }
    assertSelfContainedSqlite(source, "migration backup");
    const sourceHash = sha256File(source);
    if (sourceHash !== preflightSourceHash) {
      throw new Error("migration backup changed after source preflight");
    }
    const backupSchemaVersion = inspectDatabase(source, now, true, "migration backup", {
      allowRecoverableAdminAccess: true,
    });
    if (backupSchemaVersion !== preflightSchemaVersion) {
      throw new Error("migration backup changed after source preflight");
    }
    assertBackupMasterKey(source, options.masterKey, false);

    assertFileIdentity(target, targetIdentity, "application database");
    assertSelfContainedSqlite(target, "application database");
    const targetHash = sha256File(target);

    copyFileSync(source, staging, fsConstants.COPYFILE_EXCL);
    hardenExistingPrivateFile(staging);
    assertFileIdentity(source, sourceIdentity, "migration backup");
    assertSelfContainedSqlite(source, "migration backup");
    assertSelfContainedSqlite(staging, "restored database staging file");
    if (sha256File(staging) !== sourceHash) {
      throw new Error("restored database staging bytes differ from the selected backup");
    }
    const stagedSchemaVersion = inspectDatabase(staging, now, true, "migration backup", {
      allowRecoverableAdminAccess: true,
    });
    if (stagedSchemaVersion !== backupSchemaVersion) {
      throw new Error("restored database staging schema changed while copying");
    }
    assertBackupMasterKey(staging, options.masterKey, false);
    resetRestoredAccess(staging, now, { allowRecoverableAdminAccess: true });
    assertSelfContainedSqlite(staging, "restored database staging file");
    syncFile(staging);

    copyFileSync(target, quarantineStaging, fsConstants.COPYFILE_EXCL);
    hardenExistingPrivateFile(quarantineStaging);
    assertFileIdentity(target, targetIdentity, "application database");
    inspectOrdinaryFile(quarantineStaging, "quarantined application database staging file");
    if (sha256File(quarantineStaging) !== targetHash) {
      throw new Error("quarantined application database bytes differ from the active database");
    }
    syncFile(quarantineStaging);
    renameSync(quarantineStaging, quarantine);
    inspectOrdinaryFile(quarantine, "quarantined application database");
    syncDirectory(directory);

    // The atomic rename replaces the active path after preserving a verified quarantine copy.
    assertFileIdentity(target, targetIdentity, "application database");
    assertSelfContainedSqlite(target, "application database");
    renameSync(staging, target);
    targetReplaced = true;
    syncDirectory(directory);
    replacementDurable = true;

    return Object.freeze({
      backupName: parsedName.name,
      restoredSchemaVersion: backupSchemaVersion,
      quarantinedDatabaseName: basename(quarantine),
      sha256: preflightSourceHash,
      instanceId: sourceInstanceId,
    });
  } catch (error) {
    if (error instanceof MaintenanceLeaseClaimedError) {
      maintenanceLeaseClaimed = true;
    }
    const cleanupErrors: unknown[] = [];
    try {
      removeSqliteArtifacts(staging);
    } catch (cleanupError) {
      cleanupErrors.push(cleanupError);
    }
    try {
      removeSqliteArtifacts(quarantineStaging);
    } catch (cleanupError) {
      cleanupErrors.push(cleanupError);
    }
    if (!targetReplaced && maintenanceLeaseClaimed) {
      try {
        releaseMaintenanceLease(target, lock.token);
      } catch (releaseError) {
        retainMaintenanceLock = true;
        cleanupErrors.push(releaseError);
      }
    }
    if (targetReplaced && !replacementDurable) {
      retainMaintenanceLock = true;
    }
    if (cleanupErrors.length > 0) {
      throw new AggregateError([error, ...cleanupErrors], "database restore failed during cleanup");
    }
    throw error;
  } finally {
    if (!retainMaintenanceLock && (!targetReplaced || replacementDurable)) {
      lock.release();
    }
  }
}

/** Restores a current-state online backup. The application service must be stopped first. */
export function restoreOperationalBackup(
  options: RestoreOperationalBackupOptions,
): RestoreOperationalBackupResult {
  if (!options.confirmReplaceCurrentDatabase) {
    throw new Error(
      "restoring replaces the active database; explicit replacement confirmation is required",
    );
  }
  if (!SHA256_PATTERN.test(options.expectedSha256)) {
    throw new TypeError("expected backup SHA-256 must be 64 lowercase hexadecimal characters");
  }
  const now = options.now ?? Date.now();
  const timestamp = new Date(now);
  if (!Number.isSafeInteger(now) || now < 0 || Number.isNaN(timestamp.getTime())) {
    throw new RangeError("maintenance clock is invalid");
  }

  // Do not chmod any current SQLite artifacts before probing and preserving
  // them. The restore-specific checks below validate files without mutation.
  const directory = inspectDataDirectory(options.dataDirectory, false, true);
  const backupDirectory = options.backupDirectory === undefined
    ? directory
    : inspectBackupDirectory(options.backupDirectory);
  if (
    basename(options.backupName) !== options.backupName ||
    !OPERATIONAL_BACKUP_NAME_PATTERN.test(options.backupName)
  ) {
    throw new TypeError("operational backup name is invalid");
  }
  const source = resolve(backupDirectory, options.backupName);
  const target = resolve(directory, DATABASE_NAME);
  if (dirname(source) !== backupDirectory || source === target) {
    throw new Error("operational backup escaped the backup directory");
  }
  // Complete source preflight before claiming either maintenance lock.  This
  // keeps malformed/forged files from being reported as key failures and
  // ensures digest, schema, and key checks all precede any replacement.
  const preflightSourceIdentity = inspectOrdinaryFile(source, "operational backup");
  assertSelfContainedSqlite(source, "operational backup");
  const preflightSourceHash = sha256File(source);
  if (preflightSourceHash !== options.expectedSha256) {
    throw new Error("operational backup SHA-256 does not match the expected value");
  }
  const preflightSchemaVersion = inspectDatabase(source, now, true, "operational backup", {
    allowRecoverableAdminAccess: true,
  });
  assertBackupMasterKey(source, options.masterKey, true);

  const publicationLock = options.backupDirectory === undefined
    ? null
    : acquireDatabaseMaintenanceLock(
      join(backupDirectory, BACKUP_PUBLICATION_LOCK_ANCHOR),
      `restore-backup:${options.backupName}`,
      now,
    );

  let lock: ReturnType<typeof acquireDatabaseMaintenanceLock>;
  try {
    lock = acquireDatabaseMaintenanceLock(
      target,
      `restore-backup:${options.backupName}`,
      now,
    );
  } catch (error) {
    try {
      publicationLock?.release();
    } catch (releaseError) {
      throw new AggregateError(
        [error, releaseError],
        "database restore failed while releasing the publication lock",
      );
    }
    throw error;
  }
  let maintenanceLeaseClaimed = false;
  let targetPublished = false;
  let replacementDurable = false;
  let retainMaintenanceLock = false;
  let restoreFailure: unknown;
  const transactionId = randomUUID();
  const staging = join(directory, `.${DATABASE_NAME}.restore-${transactionId}.tmp`);
  const quarantine = join(
    directory,
    `${DATABASE_NAME}.before-restore-${timestamp.toISOString().replaceAll(":", "-")}-${transactionId}`,
  );
  const quarantineStaging = `${quarantine}.staging`;
  let quarantinedDatabaseName: string | null = null;
  let targetIdentity: FileIdentity | null = null;
  let unreadableArtifacts: readonly CurrentSqliteArtifact[] | null = null;

  try {
    if (pathEntryExists(target)) {
      const inspected = inspectCurrentSqliteForRestore(target, now);
      if (inspected.unreadable) {
        if (!options.quarantineUnreadableCurrent) {
          throw new Error("application database is unreadable; explicit isolation is required after stopping all writers");
        }
        unreadableArtifacts = inspected.artifacts;
      } else {
        const preQuiesceTargetIdentity = inspected.artifacts[0]!.identity;
        maintenanceLeaseClaimed = claimAndQuiesceApplicationDatabase(target, now, lock.token);
        targetIdentity = assertFilePathIdentity(
          target,
          preQuiesceTargetIdentity,
          "application database",
          true,
          "the database restore was being prepared",
        );
        assertSelfContainedSqlite(target, "application database");
      }
    } else {
      try {
        assertSelfContainedSqlite(target, "fresh restore target");
      } catch (error) {
        // Do not release the lock while orphaned SQLite state remains beside a
        // missing main file: a subsequent application start could pair the new
        // database with that unrelated WAL/SHM/journal.  Leave the exact lock
        // and sidecars for an operator to inspect and clear explicitly.
        retainMaintenanceLock = true;
        throw error;
      }
    }

    const sourceIdentity = inspectOrdinaryFile(source, "operational backup");
    if (
      sourceIdentity.device !== preflightSourceIdentity.device ||
      sourceIdentity.inode !== preflightSourceIdentity.inode ||
      sourceIdentity.size !== preflightSourceIdentity.size ||
      sourceIdentity.modifiedAtNanoseconds !== preflightSourceIdentity.modifiedAtNanoseconds
    ) {
      throw new Error("operational backup changed after source preflight");
    }
    assertSelfContainedSqlite(source, "operational backup");
    const sourceHash = sha256File(source);
    if (sourceHash !== options.expectedSha256) {
      throw new Error("operational backup SHA-256 does not match the expected value");
    }
    const backupSchemaVersion = inspectDatabase(source, now, true, "operational backup", {
      allowRecoverableAdminAccess: true,
    });
    if (backupSchemaVersion !== preflightSchemaVersion || sourceHash !== preflightSourceHash) {
      throw new Error("operational backup changed after source preflight");
    }

    copyFileSync(source, staging, fsConstants.COPYFILE_EXCL);
    hardenExistingPrivateFile(staging);
    assertFileIdentity(source, sourceIdentity, "operational backup");
    assertSelfContainedSqlite(source, "operational backup");
    assertSelfContainedSqlite(staging, "restored database staging file");
    if (sha256File(staging) !== options.expectedSha256) {
      throw new Error("restored database staging bytes differ from the selected backup");
    }
    const stagedSchemaVersion = inspectDatabase(
      staging,
      now,
      true,
      "restored database staging file",
      { allowRecoverableAdminAccess: true },
    );
    if (stagedSchemaVersion !== backupSchemaVersion) {
      throw new Error("restored database staging schema changed while copying");
    }
    resetRestoredAccess(staging, now, { allowRecoverableAdminAccess: true });
    assertSelfContainedSqlite(staging, "restored database staging file");
    syncFile(staging);

    if (targetIdentity !== null && options.preserveCurrentDatabase !== false) {
      assertFileIdentity(target, targetIdentity, "application database");
      const targetHash = sha256File(target);

      copyFileSync(target, quarantineStaging, fsConstants.COPYFILE_EXCL);
      hardenExistingPrivateFile(quarantineStaging);
      assertFileIdentity(target, targetIdentity, "application database");
      inspectOrdinaryFile(quarantineStaging, "quarantined application database staging file");
      if (sha256File(quarantineStaging) !== targetHash) {
        throw new Error("quarantined application database bytes differ from the active database");
      }
      syncFile(quarantineStaging);
      renameSync(quarantineStaging, quarantine);
      inspectOrdinaryFile(quarantine, "quarantined application database");
      syncDirectory(directory);
      quarantinedDatabaseName = basename(quarantine);
    }

    // Notify state writers once, immediately before the first destructive
    // target syscall (unreadable move, atomic rename, or fresh hard-link), so
    // non-destructive preflight/directory checks never pollute backup state.
    let notifiedBeforePublish = false;
    const notifyBeforePublish = () => {
      if (notifiedBeforePublish) return;
      notifiedBeforePublish = true;
      options.onBeforePublish?.();
    };

    if (unreadableArtifacts !== null) {
      assertCurrentSqliteArtifacts(target, unreadableArtifacts);
      const unreadableDirectory = createRestoreDirectory(
        directory,
        `perpay-unreadable-before-restore-${timestamp.toISOString().replaceAll(":", "-")}-${transactionId}`,
      );
      try {
        assertCurrentSqliteArtifacts(target, unreadableArtifacts);
        notifyBeforePublish();
      } catch (error) {
        rmSync(unreadableDirectory.path, { recursive: true, force: true });
        throw error;
      }
      // A multi-file move cannot be atomic. Persist the existing maintenance
      // barrier throughout every partial state; never undo a completed move.
      retainMaintenanceLock = true;
      moveUnreadableSqliteArtifacts(target, unreadableArtifacts, unreadableDirectory);
      quarantinedDatabaseName = basename(unreadableDirectory.path);
    }

    if (targetIdentity !== null) {
      assertFileIdentity(target, targetIdentity, "application database");
      assertSelfContainedSqlite(target, "application database");
      notifyBeforePublish();
      // Replacing an existing path is atomic; its verified safety copy is durable first.
      renameSync(staging, target);
      targetPublished = true;
      syncDirectory(directory);
    } else {
      // link() provides atomic no-replace publication on the data volume. It
      // cannot silently overwrite a database created after the initial check.
      try {
        assertSelfContainedSqlite(target, "fresh restore target");
      } catch (error) {
        retainMaintenanceLock = true;
        throw error;
      }
      notifyBeforePublish();
      linkSync(staging, target);
      targetPublished = true;
      syncDirectory(directory);
      rmSync(staging);
      syncDirectory(directory);
    }
    replacementDurable = true;
    if (unreadableArtifacts !== null) {
      assertSelfContainedSqlite(target, "restored application database");
      retainMaintenanceLock = false;
    }

    return Object.freeze({
      backupName: options.backupName,
      restoredSchemaVersion: backupSchemaVersion,
      sha256: options.expectedSha256,
      quarantinedDatabaseName,
    });
  } catch (error) {
    if (error instanceof MaintenanceLeaseClaimedError) {
      maintenanceLeaseClaimed = true;
    }
    const cleanupErrors: unknown[] = [];
    try {
      removeSqliteArtifacts(staging);
    } catch (cleanupError) {
      cleanupErrors.push(cleanupError);
    }
    try {
      removeSqliteArtifacts(quarantineStaging);
    } catch (cleanupError) {
      cleanupErrors.push(cleanupError);
    }
    if (!targetPublished && maintenanceLeaseClaimed) {
      try {
        releaseMaintenanceLease(target, lock.token);
      } catch (releaseError) {
        retainMaintenanceLock = true;
        cleanupErrors.push(releaseError);
      }
    }
    if (targetPublished && !replacementDurable) {
      retainMaintenanceLock = true;
    }
    restoreFailure = cleanupErrors.length > 0
      ? new AggregateError([error, ...cleanupErrors], "database restore failed during cleanup")
      : error;
    if (unreadableArtifacts !== null && retainMaintenanceLock) {
      restoreFailure = new Error(
        "unreadable database isolation or publication failed; preserve original files, quarantine directory, and maintenance lock before recovery",
        { cause: restoreFailure },
      );
    }
    throw restoreFailure;
  } finally {
    const releaseErrors: unknown[] = [];
    if (!retainMaintenanceLock && (!targetPublished || replacementDurable)) {
      try {
        lock.release();
      } catch (error) {
        releaseErrors.push(error);
      }
    }
    // The database lock remains as the recovery barrier when publication was
    // interrupted; backups also check it before opening the live database.
    // Always attempt the cross-volume release even when the database lock
    // release itself fails, so one cleanup error cannot strand both locks.
    try {
      publicationLock?.release();
    } catch (error) {
      releaseErrors.push(error);
    }
    if (releaseErrors.length > 0) {
      const failures = restoreFailure === undefined
        ? releaseErrors
        : [restoreFailure, ...releaseErrors];
      if (failures.length === 1) throw failures[0];
      throw new AggregateError(failures, "database restore failed while releasing maintenance locks");
    }
  }
}

function inspectCurrentSqliteForRestore(
  target: string,
  now: number,
): { readonly artifacts: readonly CurrentSqliteArtifact[]; readonly unreadable: boolean } {
  const artifacts: CurrentSqliteArtifact[] = [];
  for (const suffix of CURRENT_SQLITE_SUFFIXES) {
    const path = target + suffix;
    if (!pathEntryExists(path)) {
      if (suffix === "") throw new Error("application database disappeared before its restore probe");
      continue;
    }
    const identity = inspectCurrentSqliteArtifact(path);
    const sha256 = sha256File(path);
    assertCurrentSqliteIdentity(path, identity);
    artifacts.push({ suffix, identity, sha256 });
  }
  assertCurrentSqliteArtifacts(target, artifacts);
  const probe = createRestoreDirectory(dirname(target), `.perpay-unreadable-probe-${randomUUID()}`);
  try {
    for (const artifact of artifacts) {
      assertRestoreDirectory(probe, dirname(target));
      const source = target + artifact.suffix;
      const copy = join(probe.path, basename(source));
      assertCurrentSqliteIdentity(source, artifact.identity);
      copyFileSync(source, copy, fsConstants.COPYFILE_EXCL);
      hardenExistingPrivateFile(copy);
      inspectCurrentSqliteArtifact(copy);
      if (sha256File(copy) !== artifact.sha256) {
        throw new Error("application database restore probe bytes changed while copying");
      }
      assertCurrentSqliteIdentity(source, artifact.identity);
    }
    assertCurrentSqliteArtifacts(target, artifacts);
    // Even a read-only SQLite connection can update WAL/SHM files. Only open
    // the disposable copy so diagnosis never changes the preserved evidence.
    const unreadable = probeSqliteDamage(join(probe.path, DATABASE_NAME), now, artifacts[0]!.identity.size === 0n);
    assertCurrentSqliteArtifacts(target, artifacts);
    return { artifacts, unreadable };
  } finally {
    assertRestoreDirectory(probe, dirname(target));
    rmSync(probe.path, { recursive: true });
    syncDirectory(dirname(target));
  }
}

function probeSqliteDamage(path: string, now: number, emptyMain: boolean): boolean {
  let database: DatabaseSync | undefined;
  try {
    database = openIntegrityDatabase(path, {
      // Recovery may need to update a hot journal before the copy can be
      // diagnosed. The original database is never opened by this probe.
      readOnly: false,
      enableForeignKeyConstraints: true,
      timeout: SQLITE_TIMEOUT_MILLISECONDS,
      readBigInts: true,
      defensive: true,
    });
    if (hasLiveLease(database, now)) {
      throw new Error("application database is still owned; stop the app service before restore");
    }
    const rows = database.prepare("PRAGMA quick_check").all();
    if (rows.length === 0 || rows.some(row => typeof row.quick_check !== "string")) {
      throw new Error("application database restore probe returned an unknown integrity result");
    }
    return emptyMain || rows.some(row => row.quick_check !== "ok");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ERR_SQLITE_ERROR" &&
      "errcode" in error && typeof error.errcode === "number" && Number.isInteger(error.errcode) && error.errcode >= 0 &&
      [11, 26].includes(error.errcode & 0xff)) {
      return true;
    }
    throw error;
  } finally {
    database?.close();
  }
}

function inspectCurrentSqliteArtifact(path: string): FileIdentity {
  const stat = lstatSync(path, { bigint: true });
  if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1n) {
    throw new Error("application database and sidecars must be ordinary files with one link");
  }
  return { device: stat.dev, inode: stat.ino, size: stat.size, modifiedAtNanoseconds: stat.mtimeNs };
}

function assertCurrentSqliteIdentity(path: string, expected: FileIdentity): void {
  const actual = inspectCurrentSqliteArtifact(path);
  if (actual.device !== expected.device || actual.inode !== expected.inode ||
    actual.size !== expected.size || actual.modifiedAtNanoseconds !== expected.modifiedAtNanoseconds) {
    throw new Error("application database or sidecar identity changed during restore");
  }
}

function assertCurrentSqliteArtifacts(
  target: string,
  artifacts: readonly CurrentSqliteArtifact[],
  moved: ReadonlySet<string> = new Set(),
): void {
  for (const suffix of CURRENT_SQLITE_SUFFIXES) {
    const path = target + suffix;
    const expected = artifacts.find(artifact => artifact.suffix === suffix);
    if (!expected || moved.has(suffix)) {
      if (pathEntryExists(path)) throw new Error("application database or sidecar appeared during restore");
      continue;
    }
    assertCurrentSqliteIdentity(path, expected.identity);
    if (sha256File(path) !== expected.sha256) throw new Error("application database or sidecar bytes changed during restore");
    assertCurrentSqliteIdentity(path, expected.identity);
  }
}

function createRestoreDirectory(parent: string, name: string): RestoreDirectory {
  const path = resolve(parent, name);
  if (basename(name) !== name || dirname(path) !== parent) {
    throw new Error("restore evidence directory escaped the data directory");
  }
  mkdirSync(path, { mode: 0o700 });
  hardenExistingPrivateDirectory(path);
  const stat = lstatSync(path, { bigint: true });
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error("restore evidence directory must be an ordinary directory");
  }
  const directory = { path, device: stat.dev, inode: stat.ino };
  assertRestoreDirectory(directory, parent);
  syncDirectory(parent);
  return directory;
}

function assertRestoreDirectory(directory: RestoreDirectory, parent: string): void {
  if (dirname(resolve(directory.path)) !== parent) throw new Error("restore evidence directory escaped the data directory");
  const stat = lstatSync(directory.path, { bigint: true });
  if (stat.isSymbolicLink() || !stat.isDirectory() || stat.dev !== directory.device || stat.ino !== directory.inode) {
    throw new Error("restore evidence directory identity changed during restore");
  }
  assertPrivateMode(Number(stat.mode), "restore evidence directory");
}

function moveUnreadableSqliteArtifacts(
  target: string,
  artifacts: readonly CurrentSqliteArtifact[],
  directory: RestoreDirectory,
): void {
  const parent = dirname(target);
  const moved = new Set<string>();
  for (const artifact of artifacts) {
    assertRestoreDirectory(directory, parent);
    assertCurrentSqliteArtifacts(target, artifacts, moved);
    const source = target + artifact.suffix;
    const destination = join(directory.path, basename(source));
    if (pathEntryExists(destination)) throw new Error("restore evidence destination already exists");
    renameSync(source, destination);
    moved.add(artifact.suffix);
    assertCurrentSqliteIdentity(destination, artifact.identity);
    if (sha256File(destination) !== artifact.sha256) throw new Error("isolated database or sidecar bytes changed during restore");
    assertCurrentSqliteIdentity(destination, artifact.identity);
    syncFile(destination);
    syncDirectory(directory.path);
    syncDirectory(parent);
  }
  assertRestoreDirectory(directory, parent);
  assertCurrentSqliteArtifacts(target, artifacts, moved);
  const expectedNames = artifacts.map(artifact => DATABASE_NAME + artifact.suffix).sort();
  const actualNames = readdirSync(directory.path).sort();
  if (actualNames.length !== expectedNames.length || actualNames.some((name, index) => name !== expectedNames[index])) {
    throw new Error("isolated SQLite artifact set changed during restore");
  }
  for (const artifact of artifacts) {
    const destination = join(directory.path, DATABASE_NAME + artifact.suffix);
    assertCurrentSqliteIdentity(destination, artifact.identity);
    if (sha256File(destination) !== artifact.sha256) throw new Error("isolated database or sidecar bytes changed during restore");
    assertCurrentSqliteIdentity(destination, artifact.identity);
  }
}

function inspectPreRestoreQuarantine(
  directory: string,
  name: string,
  now: number,
): PreRestoreQuarantine {
  const parsed = PRE_RESTORE_QUARANTINE_NAME_PATTERN.exec(name);
  if (parsed === null || parsed[1] === undefined || basename(name) !== name) {
    throw new TypeError("restore quarantine name is invalid");
  }
  parseFilenameTimestamp(parsed[1]);
  const path = resolve(directory, name);
  if (dirname(path) !== directory) {
    throw new Error("restore quarantine escaped the data directory");
  }

  let identity: FileIdentity | null = null;
  let sizeBytes: number | null = null;
  let modifiedAt: string | null = null;
  let sha256: string | null = null;
  let schemaVersion: number | null = null;
  const errors: string[] = [];
  try {
    identity = inspectOrdinaryFile(path, "restore quarantine");
    sizeBytes = Number(identity.size);
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1) {
      throw new Error("restore quarantine size is outside the safe integer range");
    }
    const modifiedAtMilliseconds = Number(identity.modifiedAtNanoseconds / 1_000_000n);
    const modifiedDate = new Date(modifiedAtMilliseconds);
    if (!Number.isSafeInteger(modifiedAtMilliseconds) || Number.isNaN(modifiedDate.getTime())) {
      throw new Error("restore quarantine modification time is invalid");
    }
    modifiedAt = modifiedDate.toISOString();
    assertSelfContainedSqlite(path, "restore quarantine");
    sha256 = sha256File(path);
    assertFileIdentity(path, identity, "restore quarantine");
    schemaVersion = inspectDatabase(path, now, false, "restore quarantine");
    return Object.freeze({
      name,
      status: "verified",
      schemaVersion,
      sizeBytes,
      modifiedAt,
      sha256,
      error: null,
    });
  } catch (error) {
    errors.push(formatQuarantineError(error));
  }

  // A corrupt SQLite payload is still safely removable when it is an ordinary
  // one-link file and its digest can be recorded.  Best-effort metadata keeps
  // the cleanup command usable without weakening its deletion preflight.
  if (identity !== null) {
    try {
      sha256 = sha256File(path);
      assertFileIdentity(path, identity, "restore quarantine");
    } catch (error) {
      errors.push(formatQuarantineError(error));
      sha256 = null;
    }
  }
  return Object.freeze({
    name,
    status: "invalid",
    schemaVersion,
    sizeBytes,
    modifiedAt,
    sha256,
    error: errors.join("; ").slice(0, MAX_QUARANTINE_ERROR_LENGTH),
  });
}

function inspectDeletablePreRestoreQuarantine(
  directory: string,
  name: string,
  now: number,
): PreRestoreQuarantine {
  const parsed = PRE_RESTORE_QUARANTINE_NAME_PATTERN.exec(name);
  if (parsed === null || parsed[1] === undefined || basename(name) !== name) {
    throw new TypeError("restore quarantine name is invalid");
  }
  const path = resolve(directory, name);
  if (dirname(path) !== directory) {
    throw new Error("restore quarantine escaped the data directory");
  }
  const identity = inspectOrdinaryFile(path, "restore quarantine");
  const sizeBytes = Number(identity.size);
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1) {
    throw new Error("restore quarantine size is outside the safe integer range");
  }
  const modifiedAtMilliseconds = Number(identity.modifiedAtNanoseconds / 1_000_000n);
  const modifiedDate = new Date(modifiedAtMilliseconds);
  if (!Number.isSafeInteger(modifiedAtMilliseconds) || Number.isNaN(modifiedDate.getTime())) {
    throw new Error("restore quarantine modification time is invalid");
  }
  assertSelfContainedSqlite(path, "restore quarantine");
  const sha256 = sha256File(path);
  assertFileIdentity(path, identity, "restore quarantine");
  let schemaVersion: number | null = null;
  let status: "verified" | "invalid" = "verified";
  let error: string | null = null;
  try {
    schemaVersion = inspectDatabase(path, now, false, "restore quarantine");
  } catch (inspectionError) {
    status = "invalid";
    error = formatQuarantineError(inspectionError);
  }
  return Object.freeze({
    name,
    status,
    schemaVersion,
    sizeBytes,
    modifiedAt: modifiedDate.toISOString(),
    sha256,
    error,
  });
}

function unlinkPreRestoreQuarantine(
  directory: string,
  quarantine: PreRestoreQuarantine,
  expectedSha256: string,
): void {
  const path = resolve(directory, quarantine.name);
  if (dirname(path) !== directory) {
    throw new Error("restore quarantine escaped the data directory");
  }
  const identity = inspectOrdinaryFile(path, "restore quarantine");
  assertSelfContainedSqlite(path, "restore quarantine");
  if (sha256File(path) !== expectedSha256) {
    throw new Error("restore quarantine SHA-256 changed before deletion");
  }
  assertFileIdentity(path, identity, "restore quarantine");
  unlinkSync(path);
  syncDirectory(directory);
}

function comparePreRestoreQuarantinesNewestFirst(
  left: PreRestoreQuarantine,
  right: PreRestoreQuarantine,
): number {
  const leftMatch = PRE_RESTORE_QUARANTINE_NAME_PATTERN.exec(left.name);
  const rightMatch = PRE_RESTORE_QUARANTINE_NAME_PATTERN.exec(right.name);
  if (leftMatch === null || rightMatch === null ||
      leftMatch[1] === undefined || rightMatch[1] === undefined) {
    throw new Error("restore quarantine name is invalid");
  }
  return parseFilenameTimestamp(rightMatch[1]) - parseFilenameTimestamp(leftMatch[1]) ||
    compareCodeUnits(right.name, left.name);
}

function formatQuarantineError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\s+/gu, " ").slice(0, MAX_QUARANTINE_ERROR_LENGTH);
}

function parseFilenameTimestamp(value: string): number {
  const iso = value.replace(
    /T(\d{2})-(\d{2})-(\d{2})\.(\d{3})Z$/u,
    "T$1:$2:$3.$4Z",
  );
  const timestamp = Date.parse(iso);
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
    throw new Error("backup artifact timestamp is invalid");
  }
  if (new Date(timestamp).toISOString().replaceAll(":", "-") !== value) {
    throw new Error("backup artifact timestamp is not canonical");
  }
  return timestamp;
}

function compareCodeUnits(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function inspectMaintenanceNow(input: number | undefined): number {
  const now = input ?? Date.now();
  const timestamp = new Date(now);
  if (!Number.isSafeInteger(now) || now < 0 || Number.isNaN(timestamp.getTime())) {
    throw new RangeError("maintenance clock is invalid");
  }
  return now;
}

function assertExpectedSha256(value: string): void {
  if (!SHA256_PATTERN.test(value)) {
    throw new TypeError("expected backup SHA-256 must be 64 lowercase hexadecimal characters");
  }
}

function inspectDataDirectory(input: string, readOnly = false, preserveCurrentEvidence = false): string {
  hardenProcessFileCreation();
  const directory = resolve(input);
  const stat = lstatSync(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error("data directory must be an ordinary directory");
  }
  if (readOnly) {
    assertPrivateMode(stat.mode, "data directory");
    validateReadOnlySqliteArtifacts(join(directory, DATABASE_NAME));
  } else {
    hardenExistingPrivateDirectory(directory);
    if (!preserveCurrentEvidence) hardenSqliteArtifacts(join(directory, DATABASE_NAME));
  }
  return directory;
}

function validateReadOnlySqliteArtifacts(databasePath: string): void {
  const directory = dirname(databasePath);
  const databaseName = basename(databasePath);
  for (const entry of readdirSync(directory)) {
    if (
      entry !== databaseName &&
      !entry.startsWith(`${databaseName}.`) &&
      !entry.startsWith(`${databaseName}-`) &&
      !entry.startsWith(`.${databaseName}.`)
    ) {
      continue;
    }
    const path = join(directory, entry);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) {
      throw new Error("SQLite artifacts must be ordinary files with one link");
    }
    assertPrivateMode(stat.mode, "SQLite artifact");
  }
}

function assertPrivateMode(mode: number, label: string): void {
  if (process.platform !== "win32" && (mode & 0o077) !== 0) {
    throw new Error(`${label} permissions are too broad`);
  }
}

function inspectBackupDirectory(input: string, harden = true): string {
  hardenProcessFileCreation();
  const directory = resolve(input);
  const stat = lstatSync(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error("backup directory must be an ordinary directory");
  }
  if (harden) hardenExistingPrivateDirectory(directory);
  return directory;
}

function inspectOrdinaryFile(path: string, label: string, harden = true): FileIdentity {
  const stat = lstatSync(path, { bigint: true });
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size < 1n || stat.nlink !== 1n) {
    throw new Error(`${label} must be a non-empty ordinary file with one link`);
  }
  if (harden) hardenExistingPrivateFile(path);
  return Object.freeze({
    device: stat.dev,
    inode: stat.ino,
    size: stat.size,
    modifiedAtNanoseconds: stat.mtimeNs,
  });
}

function assertFileIdentity(path: string, expected: FileIdentity, label: string): void {
  const actual = inspectOrdinaryFile(path, label);
  if (
    actual.device !== expected.device ||
    actual.inode !== expected.inode ||
    actual.size !== expected.size ||
    actual.modifiedAtNanoseconds !== expected.modifiedAtNanoseconds
  ) {
    throw new Error(`${label} changed while it was being copied`);
  }
}

function assertFilePathIdentity(
  path: string,
  expected: FileIdentity,
  label: string,
  harden = true,
  operation = "the online backup was being created",
): FileIdentity {
  const actual = inspectOrdinaryFile(path, label, harden);
  if (actual.device !== expected.device || actual.inode !== expected.inode) {
    throw new Error(`${label} path identity changed while ${operation}`);
  }
  return actual;
}

function assertNoUnpublishedRestoreEvidence(directory: string): void {
  for (const entry of readdirSync(directory)) {
    if (
      UNREADABLE_QUARANTINE_NAME_PATTERN.test(entry) ||
      RESTORE_STAGING_NAME_PATTERN.test(entry)
    ) {
      throw new Error(
        `cannot clear maintenance lock while application database is missing beside interrupted restore evidence (${entry}); ` +
        `restore a verified backup first or pass --allow-missing-database only to re-run restore`,
      );
    }
  }
}

// A restored backup can reuse sequence numbers for different payments. Rebuild
// the sync generation when a site has issued credentials, including an empty feed.
// Keep the transformation deterministic for interrupted publication verification.
function hasNativeCursorScope(db: DatabaseSync): boolean {
  return tableExists(db, "native_event_log") && Boolean(db.prepare("SELECT 1 FROM api_client_keys LIMIT 1").get());
}
function needsRestoreReset(path: string, sessionsOnly = false): boolean {
  const probe = new DatabaseSync(path, {
    readOnly: true,
    timeout: SQLITE_TIMEOUT_MILLISECONDS,
    readBigInts: true,
    defensive: true,
  });
  try {
    if (!sessionsOnly && hasNativeCursorScope(probe)) return true;
    if (tableExists(probe, "admin_api_tokens") &&
        probe.prepare("SELECT 1 FROM admin_api_tokens WHERE revoked_at IS NULL LIMIT 1").get()) return true;
    if (!tableExists(probe, "admin_sessions")) return false;
    const row = probe
      .prepare("SELECT 1 AS present FROM admin_sessions WHERE revoked_at IS NULL LIMIT 1")
      .get() as { present: number | bigint } | undefined;
    return row !== undefined && Number(row.present) === 1;
  } finally {
    probe.close();
  }
}

function resetRestoredAccess(
  stagingPath: string,
  now: number,
  options: { readonly allowRecoverableAdminAccess?: boolean | undefined } = {},
): boolean {
  if (!needsRestoreReset(stagingPath)) return false;

  const writable = new DatabaseSync(stagingPath, {
    enableForeignKeyConstraints: true,
    timeout: SQLITE_TIMEOUT_MILLISECONDS,
    readBigInts: true,
    defensive: true,
  });
  try {
    writable.exec("PRAGMA synchronous = FULL;");
    writable.exec("PRAGMA trusted_schema = OFF;");
    const journal = writable.prepare("PRAGMA journal_mode = DELETE").get() as
      | { journal_mode: string }
      | undefined;
    if (journal?.journal_mode.toLowerCase() !== "delete") {
      throw new Error("restored database staging could not maintain self-contained journal mode");
    }
    writable.exec("BEGIN IMMEDIATE");
    try {
      if (hasNativeCursorScope(writable)) {
        const previous = writable.prepare("SELECT value FROM system_metadata WHERE key='native_cursor_generation'").get();
        if (typeof previous?.value !== "string") throw new Error("invalid native cursor generation");
        const generation = createHash("sha256").update(`restore\n${previous.value}\n${now}`).digest("hex").slice(0, 32);
        writable.prepare("UPDATE system_metadata SET value=?,updated_at=? WHERE key='native_cursor_generation'")
          .run(generation, new Date(now).toISOString());
      }
      if (tableExists(writable, "admin_api_tokens")) {
        writable.prepare("UPDATE admin_api_tokens SET revoked_at=max(created_at,?) WHERE revoked_at IS NULL").run(now);
      }
      const revoked = writable
        .prepare(
          `UPDATE admin_sessions
              SET revoked_at = CASE WHEN created_at > ? THEN created_at ELSE ? END,
                  revoke_reason = 'backup_restore'
            WHERE revoked_at IS NULL`,
        )
        .run(now, now);
      if (Number(revoked.changes) > 0 && tableExists(writable, "admin_identity")) {
        writable
          .prepare(
            `UPDATE admin_identity
                SET session_generation = session_generation + 1,
                    updated_at = CASE WHEN updated_at > ? THEN updated_at ELSE ? END
              WHERE singleton_key = 1`,
          )
          .run(now, now);
      }
      writable.exec("COMMIT");
    } catch (error) {
      if (writable.isTransaction) writable.exec("ROLLBACK");
      throw error;
    }
  } finally {
    writable.close();
  }
  inspectDatabase(stagingPath, now, true, "restored database staging file", options);
  return true;
}

function expectedPublishedRestoreHash(
  directory: string,
  source: string,
  sourceHash: string,
  restoreTimestamp: number,
): string {
  if (!needsRestoreReset(source)) return sourceHash;
  if (!Number.isSafeInteger(restoreTimestamp) || restoreTimestamp < 0) {
    throw new Error("maintenance lock timestamp is invalid for interrupted restore verification");
  }
  // Stage the verification copy on the writable data volume rather than /tmp,
  // because Compose mounts /tmp as a 64 MiB tmpfs that overflows on larger DBs.
  const verificationDirectory = mkdtempSync(join(directory, ".perpay-finalize-verify-"));
  const expectedCopy = join(verificationDirectory, DATABASE_NAME);
  try {
    hardenExistingPrivateDirectory(verificationDirectory);
    copyFileSync(source, expectedCopy, fsConstants.COPYFILE_EXCL);
    hardenExistingPrivateFile(expectedCopy);
    resetRestoredAccess(expectedCopy, restoreTimestamp, {
      allowRecoverableAdminAccess: true,
    });
    assertSelfContainedSqlite(expectedCopy, "interrupted restore verification copy");
    return sha256File(expectedCopy);
  } finally {
    rmSync(verificationDirectory, { recursive: true, force: true });
  }
}

function finalizeInterruptedFreshRestorePublication(
  directory: string,
  backupDirectory: string,
  target: string,
  record: DatabaseMaintenanceLockRecord,
  now: number,
): void {
  const operationPrefix = "restore-backup:";
  if (!record.operation.startsWith(operationPrefix)) {
    throw new Error("maintenance lock does not describe a fresh operational backup restore");
  }
  const backupName = record.operation.slice(operationPrefix.length);
  if (!OPERATIONAL_BACKUP_NAME_PATTERN.test(backupName)) {
    throw new Error("maintenance lock contains an invalid operational backup name");
  }

  const targetIdentity = inspectLinkedRestoreFile(target, "interrupted restored database");
  const stagingNames = readdirSync(directory).filter((name) =>
    RESTORE_STAGING_NAME_PATTERN.test(name)
  );
  if (stagingNames.length !== 1 || stagingNames[0] === undefined) {
    throw new Error("interrupted fresh restore staging file is missing or ambiguous");
  }
  const staging = join(directory, stagingNames[0]);
  const stagingIdentity = inspectLinkedRestoreFile(
    staging,
    "interrupted fresh restore staging file",
  );
  if (
    stagingIdentity.device !== targetIdentity.device ||
    stagingIdentity.inode !== targetIdentity.inode
  ) {
    throw new Error("interrupted fresh restore staging file is not linked to the active database");
  }

  const source = join(backupDirectory, backupName);
  const sourceIdentity = inspectOrdinaryFile(source, "operational backup");
  assertSelfContainedSqlite(source, "operational backup");
  assertSelfContainedSqlite(target, "interrupted restored database");
  assertSelfContainedSqlite(staging, "interrupted fresh restore staging file");
  const sourceHash = sha256File(source);
  const expectedTargetHash = expectedPublishedRestoreHash(
    directory,
    source,
    sourceHash,
    Date.parse(record.createdAt),
  );
  if (sha256File(target) !== expectedTargetHash) {
    throw new Error("interrupted restored database bytes differ from the selected backup");
  }
  if (needsRestoreReset(target, true)) {
    throw new Error("interrupted restored database still contains unrevoked administrator sessions");
  }
  const sourceSchemaVersion = inspectDatabase(source, now, true, "operational backup", {
    allowRecoverableAdminAccess: true,
  });
  const targetSchemaVersion = inspectDatabase(
    target,
    now,
    true,
    "interrupted restored database",
    { allowRecoverableAdminAccess: true },
  );
  if (targetSchemaVersion !== sourceSchemaVersion) {
    throw new Error("interrupted restored database schema differs from the selected backup");
  }

  assertFileIdentity(source, sourceIdentity, "operational backup");
  assertLinkedRestoreIdentity(target, targetIdentity, "interrupted restored database");
  assertLinkedRestoreIdentity(
    staging,
    stagingIdentity,
    "interrupted fresh restore staging file",
  );
  unlinkSync(staging);
  syncDirectory(directory);

  inspectOrdinaryFile(target, "application database");
  assertSelfContainedSqlite(target, "application database");
  if (sha256File(target) !== expectedTargetHash) {
    throw new Error("finalized application database bytes differ from the selected backup");
  }
  if (
    inspectDatabase(target, now, true, "application database", {
      allowRecoverableAdminAccess: true,
    }) !== sourceSchemaVersion
  ) {
    throw new Error("finalized application database schema differs from the selected backup");
  }
}

function inspectLinkedRestoreFile(path: string, label: string): FileIdentity {
  const stat = lstatSync(path, { bigint: true });
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size < 1n || stat.nlink !== 2n) {
    throw new Error(`${label} must be a non-empty ordinary file with exactly two links`);
  }
  return Object.freeze({
    device: stat.dev,
    inode: stat.ino,
    size: stat.size,
    modifiedAtNanoseconds: stat.mtimeNs,
  });
}

function assertLinkedRestoreIdentity(
  path: string,
  expected: FileIdentity,
  label: string,
): void {
  const actual = inspectLinkedRestoreFile(path, label);
  if (
    actual.device !== expected.device ||
    actual.inode !== expected.inode ||
    actual.size !== expected.size ||
    actual.modifiedAtNanoseconds !== expected.modifiedAtNanoseconds
  ) {
    throw new Error(`${label} changed while the interrupted restore was being finalized`);
  }
}

function assertSelfContainedSqlite(path: string, label: string): void {
  for (const suffix of ["-wal", "-shm", "-journal"] as const) {
    if (pathEntryExists(`${path}${suffix}`)) {
      throw new Error(`${label} is not self-contained because ${suffix} exists`);
    }
  }
}

function pathEntryExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (isFileSystemError(error, "ENOENT")) return false;
    throw error;
  }
}

function parseMigrationBackupName(name: string): MigrationBackup | null {
  const match = BACKUP_NAME_PATTERN.exec(name);
  if (match === null || match[1] === undefined || match[2] === undefined) return null;
  const fromVersion = Number(match[1]);
  const toVersion = Number(match[2]);
  if (
    !Number.isSafeInteger(fromVersion) ||
    !Number.isSafeInteger(toVersion) ||
    fromVersion >= toVersion
  ) {
    return null;
  }
  return Object.freeze({ name, fromVersion, toVersion });
}

/** Verifies that a backup payload satisfies restore-preflight SQLite and key checks. */
export function verifyBackupRestoreReadiness(
  path: string,
  options: {
    readonly now: number;
    readonly expectedSchemaVersion?: number | null | undefined;
    readonly expectedInstanceId?: string | null | undefined;
    readonly masterKey?: Uint8Array | undefined;
  },
): void {
  const schemaVersion = inspectDatabase(path, options.now, true, "backup", {
    allowRecoverableAdminAccess: true,
  });
  if (
    schemaVersion < DATABASE_COMPATIBILITY.minimum ||
    schemaVersion > DATABASE_COMPATIBILITY.maximum
  ) {
    throw new Error(
      `backup schema ${schemaVersion} is outside application compatibility ` +
      `${DATABASE_COMPATIBILITY.minimum}-${DATABASE_COMPATIBILITY.maximum}`,
    );
  }
  if (
    options.expectedSchemaVersion !== undefined &&
    options.expectedSchemaVersion !== null &&
    schemaVersion !== options.expectedSchemaVersion
  ) {
    throw new Error("backup schema version does not match recorded backup state");
  }
  const database = new DatabaseSync(path, {
    readOnly: true,
    timeout: SQLITE_TIMEOUT_MILLISECONDS,
    readBigInts: true,
    defensive: true,
  });
  let instanceId: string;
  try {
    const instance = database
      .prepare("SELECT value FROM system_metadata WHERE key = 'instance_id'")
      .get() as { value: unknown } | undefined;
    instanceId = typeof instance?.value === "string" ? instance.value : "";
    if (!/^[0-9a-f]{32}$/u.test(instanceId)) {
      throw new Error("backup application instance ID is invalid");
    }
    const lease = database.prepare("SELECT COUNT(*) AS count FROM app_lease").get() as
      | { count: bigint | number }
      | undefined;
    if (Number(lease?.count ?? -1) !== 0) {
      throw new Error("backup contains an application lease");
    }
  } finally {
    database.close();
  }
  if (
    options.expectedInstanceId !== undefined &&
    options.expectedInstanceId !== null &&
    instanceId !== options.expectedInstanceId
  ) {
    throw new Error("backup application instance ID does not match recorded backup state");
  }
  if (options.masterKey !== undefined) {
    assertBackupMasterKey(path, options.masterKey, true);
  }
}

/** Verify the deployment key before any restore operation claims the live database. */
function assertBackupMasterKey(
  path: string,
  masterKey: Uint8Array,
  required: boolean,
): string | null {
  if (masterKey === undefined) {
    throw new Error("deployment master key is required to restore a backup");
  }
  if (masterKey.byteLength !== 32) {
    throw new RangeError("restore master key must contain exactly 32 bytes");
  }
  const database = new DatabaseSync(path, {
    readOnly: true,
    enableForeignKeyConstraints: true,
    timeout: SQLITE_TIMEOUT_MILLISECONDS,
    readBigInts: true,
    defensive: true,
  });
  try {
    if (!tableExists(database, "runtime_master_key_guard")) {
      if (!required) return null;
      throw new Error("selected backup does not contain a runtime master key guard");
    }
    const instance = database.prepare(
      "SELECT value FROM system_metadata WHERE key = 'instance_id'",
    ).get() as { readonly value: string } | undefined;
    if (instance === undefined || !/^[0-9a-f]{32}$/u.test(instance.value)) {
      throw new Error("selected backup is missing a valid instance identity");
    }
    const guard = database.prepare(
      `SELECT cipher_version, nonce, ciphertext, authentication_tag
         FROM runtime_master_key_guard WHERE singleton_key = 1`,
    ).get() as {
      readonly cipher_version: bigint | number;
      readonly nonce: Uint8Array;
      readonly ciphertext: Uint8Array;
      readonly authentication_tag: Uint8Array;
    } | undefined;
    if (guard === undefined) {
      if (!required) {
        const encryptedSecret = tableExists(database, "runtime_secrets")
          ? database.prepare("SELECT 1 AS present FROM runtime_secrets LIMIT 1").get()
          : undefined;
        if (encryptedSecret === undefined) return null;
      }
      throw new Error("selected backup is missing its runtime master key guard");
    }
    const encrypted: EncryptedSecret = {
      cipherVersion: Number(guard.cipher_version) as 1,
      nonce: Buffer.from(guard.nonce),
      ciphertext: Buffer.from(guard.ciphertext),
      authenticationTag: Buffer.from(guard.authentication_tag),
    };
    const cipher = new RuntimeSecretCipher(masterKey, instance.value);
    cipher.verifyGuard(encrypted);
    verifyAlipayAccountSecrets(database, cipher);
    return instance.value;
  } finally {
    database.close();
  }
}

function inspectDatabase(
  path: string,
  now: number,
  requireReleasedLease: boolean,
  label = "migration backup",
  integrityOptions: { readonly allowRecoverableAdminAccess?: boolean | undefined } = {},
): number {
  const database = openIntegrityDatabase(path, {
    readOnly: true,
    enableForeignKeyConstraints: true,
    timeout: SQLITE_TIMEOUT_MILLISECONDS,
    readBigInts: true,
    defensive: true,
  });
  try {
    const journal = database.prepare("PRAGMA journal_mode").get() as
      | { journal_mode: string }
      | undefined;
    if (journal?.journal_mode.toLowerCase() !== "delete") {
      throw new Error(`${label} must use self-contained DELETE journal mode`);
    }
    assertDatabaseIntegrity(database, `${label} failed application integrity checks`, integrityOptions);
    const row = database.prepare("SELECT max(version) AS version FROM schema_migrations").get() as
      | { version: bigint | number | null }
      | undefined;
    const version = Number(row?.version ?? Number.NaN);
    if (!Number.isSafeInteger(version) || version < 1) {
      throw new Error(`${label} schema version is invalid`);
    }
    if (requireReleasedLease && hasLiveLease(database, now)) {
      throw new Error(`${label} contains a live application lease`);
    }
    return version;
  } finally {
    database.close();
  }
}

function claimAndQuiesceApplicationDatabase(path: string, now: number, token: string, operation = "restore"): boolean {
  const database = new DatabaseSync(path, {
    enableForeignKeyConstraints: true,
    timeout: SQLITE_TIMEOUT_MILLISECONDS,
    readBigInts: true,
    defensive: true,
  });
  let claimed = false;
  try {
    if (tableExists(database, "app_lease")) {
      database.exec("BEGIN IMMEDIATE");
      try {
        if (hasLiveLease(database, now)) {
          throw new Error(`application database is still owned; stop the app service before ${operation}`);
        }
        const maintenanceToken = maintenanceLeaseToken(token);
        const expiresAt = now + 24 * 60 * 60 * 1_000;
        if (!Number.isSafeInteger(expiresAt)) {
          throw new RangeError("maintenance lease expiration is outside the safe integer range");
        }
        const existing = database
          .prepare("SELECT 1 AS present FROM app_lease WHERE lease_key = 1")
          .get();
        if (existing === undefined) {
          database.prepare(
            `INSERT INTO app_lease(
               lease_key, owner_token, owner_pid, owner_host, acquired_at, expires_at
             ) VALUES (1, ?, ?, 'maintenance', ?, ?)`,
          ).run(maintenanceToken, process.pid, now, expiresAt);
        } else {
          database.prepare(
            `UPDATE app_lease
                SET owner_token = ?, owner_pid = ?, owner_host = 'maintenance',
                    acquired_at = ?, expires_at = ?
              WHERE lease_key = 1`,
          ).run(maintenanceToken, process.pid, now, expiresAt);
        }
        database.exec("COMMIT");
        claimed = true;
      } catch (error) {
        if (database.isTransaction) database.exec("ROLLBACK");
        throw error;
      }
    }

    const checkpoint = database.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get() as
      | { busy: bigint | number }
      | undefined;
    if (checkpoint === undefined || Number(checkpoint.busy) !== 0) {
      throw new Error("application database WAL could not be checkpointed");
    }
    const journal = database.prepare("PRAGMA journal_mode = DELETE").get() as
      | { journal_mode: string }
      | undefined;
    if (journal?.journal_mode.toLowerCase() !== "delete") {
      throw new Error("application database could not enter a self-contained journal mode");
    }
    database.exec("BEGIN EXCLUSIVE");
    database.exec("COMMIT");
    return claimed;
  } catch (error) {
    if (claimed) {
      throw new MaintenanceLeaseClaimedError(error);
    }
    throw error;
  } finally {
    database.close();
  }
}

function releaseMaintenanceLease(path: string, token: string): void {
  const database = new DatabaseSync(path, {
    enableForeignKeyConstraints: true,
    timeout: SQLITE_TIMEOUT_MILLISECONDS,
    readBigInts: true,
    defensive: true,
  });
  try {
    deleteMaintenanceLease(database, token);
  } finally {
    database.close();
  }
}

function deleteMaintenanceLease(database: DatabaseSync, token: string): void {
  if (!tableExists(database, "app_lease")) return;
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = database.prepare(
      "DELETE FROM app_lease WHERE lease_key = 1 AND owner_token = ?",
    ).run(maintenanceLeaseToken(token));
    if (Number(result.changes) !== 1) {
      throw new Error("database maintenance lease ownership changed before it was released");
    }
    database.exec("COMMIT");
  } catch (error) {
    if (database.isTransaction) database.exec("ROLLBACK");
    throw error;
  }
}

function maintenanceLeaseToken(lockToken: string): string {
  return `maintenance:${lockToken}`;
}

function tableExists(database: DatabaseSync, name: string): boolean {
  return database
    .prepare("SELECT 1 AS present FROM sqlite_schema WHERE type = 'table' AND name = ?")
    .get(name) !== undefined;
}

function hasLiveLease(database: DatabaseSync, now: number): boolean {
  if (!tableExists(database, "app_lease")) return false;
  const row = database
    .prepare("SELECT expires_at FROM app_lease WHERE lease_key = 1")
    .get() as { expires_at: bigint | number } | undefined;
  return row !== undefined && Number(row.expires_at) > now;
}

function assertNoLiveApplicationLease(path: string, now: number): void {
  if (!pathEntryExists(path)) return;
  const database = new DatabaseSync(path, {
    readOnly: true,
    enableForeignKeyConstraints: true,
    timeout: SQLITE_TIMEOUT_MILLISECONDS,
    readBigInts: true,
    defensive: true,
  });
  try {
    if (hasLiveLease(database, now)) {
      throw new Error("a live application lease prevents clearing the maintenance lock");
    }
  } finally {
    database.close();
  }
}

export interface MaintenanceLogTarget {
  readonly subjectType: string;
  readonly subjectId: string;
  readonly details: Readonly<Record<string, unknown>>;
}

export function lockLogTarget(kind: "backup" | "database" | "publication", record: { readonly token: string; readonly createdAt: string }): MaintenanceLogTarget {
  const unreadable = record.token === "unreadable-lock-cleared";
  const fingerprint = unreadable ? null : createHash("sha256").update(record.token).digest("hex");
  return {
    subjectType: "maintenance_lock",
    subjectId: `${kind}:${fingerprint ?? "unreadable"}`,
    details: { lock_kind: kind, lock_fingerprint: fingerprint, lock_created_at: record.createdAt, lock_readable: !unreadable },
  };
}

export function artifactLogTarget(kind: "backup" | "restore_quarantine", artifact: {
  readonly name: string;
  readonly sha256: string | null;
  readonly sizeBytes?: number | null;
  readonly schemaVersion?: number | null;
  readonly instanceId?: string | null;
}): MaintenanceLogTarget {
  const prefix = kind === "backup" ? "backup" : "quarantine";
  return {
    subjectType: kind,
    subjectId: artifact.name,
    details: {
      [`${prefix}_name`]: artifact.name,
      [`${prefix}_sha256`]: artifact.sha256,
      ...(artifact.sizeBytes !== undefined ? { [`${prefix}_size_bytes`]: artifact.sizeBytes } : {}),
      ...(artifact.schemaVersion !== undefined ? { schema_version: artifact.schemaVersion } : {}),
      ...(artifact.instanceId !== undefined ? { instance_id: artifact.instanceId } : {}),
    },
  };
}

export function emitMaintenanceLog(entry: Record<string, unknown>): void {
  try { process.stderr.write(`${JSON.stringify({ event: "maintenance_audit", ...entry })}\n`); } catch { /* Best-effort CLI audit log. */ }
}

export async function runMaintenanceCommand(arguments_: readonly string[], environment: NodeJS.ProcessEnv = process.env): Promise<void> {
  const command = arguments_[0] ?? "unknown";
  const actions: Record<string, string> = {
    "clear-stale-maintenance-lock": "maintenance.lock.clear", "delete-pre-restore-quarantine": "maintenance.quarantine.delete",
    "prune-pre-restore-quarantines": "maintenance.quarantine.prune", "restore-migration-backup": "maintenance.restore",
    "list-migration-backups": "maintenance.backups.list", "list-pre-restore-quarantines": "maintenance.quarantine.list",
    "inspect-maintenance-lock": "maintenance.lock.inspect",
    "inspect-storage": "maintenance.storage.inspect", "compact-database": "maintenance.database.compact" };
  const action = actions[command] ?? "maintenance.command.invalid";
  const startedAt = Date.now(), operationId = randomUUID();
  let targets: readonly MaintenanceLogTarget[] = [];
  const details = { command: action, operation_id: operationId,
    force_unreadable_lock: arguments_.includes("--force-unreadable-lock"), force_abandon_lease: arguments_.includes("--force-abandon-maintenance-lease"),
    finalize_interrupted_restore: arguments_.includes("--finalize-interrupted-fresh-restore"),
    allow_missing_database: arguments_.includes("--allow-missing-database") };
  try {
    await executeCommand(arguments_, environment, value => { targets = value; });
    for (const target of targets.length ? targets : [undefined]) {
      emitMaintenanceLog({
        level: "info", action, outcome: "SUCCESS", duration_ms: Math.max(0, Date.now() - startedAt),
        subject_type: target?.subjectType ?? null, subject_id: target?.subjectId ?? null,
        details: { ...details, ...target?.details },
      });
    }
  } catch (error) {
    emitMaintenanceLog({
      level: "error", action, outcome: "FAILURE", duration_ms: Math.max(0, Date.now() - startedAt),
      subject_type: null, subject_id: null,
      details: { ...details, error_code: safeErrorCode(error) },
    });
    throw error;
  }
}

async function executeCommand(arguments_: readonly string[], environment: NodeJS.ProcessEnv, setTargets: (targets: readonly MaintenanceLogTarget[]) => void): Promise<void> {
  hardenProcessFileCreation();
  const dataDirectory = environment.PERPAY_DATA_DIR ?? "/data";
  const backupDirectory = environment.PERPAY_BACKUP_DIR ?? "/backups";
  const output = <T>(result: T, project: (value: T) => readonly MaintenanceLogTarget[]) => {
    setTargets(project(result));
    process.stdout.write(`${JSON.stringify(result)}\n`);
  };
  if (arguments_.length === 1 && arguments_[0] === "inspect-storage") {
    const directory = inspectDataDirectory(dataDirectory, true);
    process.stdout.write(`${JSON.stringify(inspectDatabaseStorage(join(directory, DATABASE_NAME)))}\n`);
    return;
  }
  if (arguments_.length === 2 && arguments_[0] === "compact-database" && arguments_[1] === "--confirm-stopped-services") {
    output(compactDatabase({ dataDirectory, masterKey: resolveMaintenanceMasterKey(environment, "compaction"), confirmStoppedServices: true }), result => [{
      subjectType: "instance", subjectId: result.instanceId,
      details: { database_bytes_before: result.before.totalBytes, database_bytes_after: result.after.totalBytes, reclaimed_bytes: result.reclaimedBytes },
    }]);
    return;
  }
  if (arguments_.length === 1 && arguments_[0] === "inspect-maintenance-lock") {
    process.stdout.write(`${JSON.stringify(inspectMaintenanceLock(dataDirectory))}\n`);
    return;
  }
  if (
    arguments_.length === 3 &&
    arguments_[0] === "clear-stale-maintenance-lock" &&
    arguments_[1] === "--force-unreadable-lock" &&
    arguments_[2] === "--confirm-no-maintenance-process"
  ) {
    output(clearStaleMaintenanceLock({
      dataDirectory,
      backupDirectory,
      confirmNoMaintenanceProcess: true,
      forceUnreadableLock: true,
    }), result => [lockLogTarget("database", result)]);
    return;
  }
  if (
    arguments_.length === 4 &&
    arguments_[0] === "clear-stale-maintenance-lock" &&
    arguments_[1] === "--force-unreadable-lock" &&
    arguments_[2] === "--confirm-no-maintenance-process" &&
    arguments_[3] === "--allow-missing-database"
  ) {
    output(clearStaleMaintenanceLock({
      dataDirectory,
      backupDirectory,
      confirmNoMaintenanceProcess: true,
      forceUnreadableLock: true,
      allowMissingDatabase: true,
    }), result => [lockLogTarget("database", result)]);
    return;
  }
  if (
    arguments_.length === 4 &&
    arguments_[0] === "clear-stale-maintenance-lock" &&
    arguments_[1] !== undefined &&
    !arguments_[1].startsWith("--") &&
    arguments_[2] === "--confirm-no-maintenance-process" &&
    arguments_[3] === "--force-abandon-maintenance-lease"
  ) {
    output(clearStaleMaintenanceLock({
      dataDirectory,
      backupDirectory,
      lockToken: arguments_[1],
      confirmNoMaintenanceProcess: true,
      forceAbandonMaintenanceLease: true,
    }), result => [lockLogTarget("database", result)]);
    return;
  }
  if (
    arguments_.length === 4 &&
    arguments_[0] === "clear-stale-maintenance-lock" &&
    arguments_[1] !== undefined &&
    !arguments_[1].startsWith("--") &&
    arguments_[2] === "--confirm-no-maintenance-process" &&
    arguments_[3] === "--finalize-interrupted-fresh-restore"
  ) {
    output(clearStaleMaintenanceLock({
      dataDirectory,
      backupDirectory,
      lockToken: arguments_[1],
      confirmNoMaintenanceProcess: true,
      finalizeInterruptedFreshRestore: true,
    }), result => [lockLogTarget("database", result)]);
    return;
  }
  if (
    arguments_.length === 4 &&
    arguments_[0] === "clear-stale-maintenance-lock" &&
    arguments_[1] !== undefined &&
    !arguments_[1].startsWith("--") &&
    arguments_[2] === "--confirm-no-maintenance-process" &&
    arguments_[3] === "--allow-missing-database"
  ) {
    output(clearStaleMaintenanceLock({
      dataDirectory,
      backupDirectory,
      lockToken: arguments_[1],
      confirmNoMaintenanceProcess: true,
      allowMissingDatabase: true,
    }), result => [lockLogTarget("database", result)]);
    return;
  }
  if (
    arguments_.length === 3 &&
    arguments_[0] === "clear-stale-maintenance-lock" &&
    arguments_[1] !== undefined &&
    !arguments_[1].startsWith("--") &&
    arguments_[2] === "--confirm-no-maintenance-process"
  ) {
    output(clearStaleMaintenanceLock({
      dataDirectory,
      backupDirectory,
      lockToken: arguments_[1],
      confirmNoMaintenanceProcess: true,
      forceAbandonMaintenanceLease: false,
    }), result => [lockLogTarget("database", result)]);
    return;
  }
  if (arguments_.length === 1 && arguments_[0] === "list-migration-backups") {
    process.stdout.write(`${JSON.stringify({ backups: listMigrationBackups(dataDirectory) })}\n`);
    return;
  }
  if (arguments_.length === 1 && arguments_[0] === "list-pre-restore-quarantines") {
    process.stdout.write(`${JSON.stringify({
      quarantines: listPreRestoreQuarantines(dataDirectory),
    })}\n`);
    return;
  }
  if (
    arguments_.length === 4 &&
    arguments_[0] === "delete-pre-restore-quarantine" &&
    arguments_[1] !== undefined &&
    arguments_[2] !== undefined &&
    arguments_[3] === "--confirm-delete-pre-restore-quarantine"
  ) {
    output(deletePreRestoreQuarantine({
      dataDirectory,
      quarantineName: arguments_[1],
      expectedSha256: arguments_[2],
      confirmDeletePreRestoreQuarantine: true,
    }), result => [artifactLogTarget("restore_quarantine", result.deleted)]);
    return;
  }
  if (
    arguments_.length === 3 &&
    arguments_[0] === "prune-pre-restore-quarantines" &&
    arguments_[1] !== undefined &&
    /^(?:[1-9]\d*)$/u.test(arguments_[1]) &&
    arguments_[2] === "--confirm-prune-pre-restore-quarantines"
  ) {
    const keepCount = Number(arguments_[1]);
    output(prunePreRestoreQuarantines({
      dataDirectory,
      keepCount,
      confirmPrunePreRestoreQuarantines: true,
    }), result => {
      const details = { deleted_count: result.deleted.length, retained_count: result.kept.length };
      return result.deleted.length ? result.deleted.map(artifact => {
        const target = artifactLogTarget("restore_quarantine", artifact);
        return { ...target, details: { ...target.details, ...details } };
      }) : [{ subjectType: "restore_quarantine_collection", subjectId: "pre-restore-quarantines", details }];
    });
    return;
  }
  if (
    arguments_.length === 3 &&
    arguments_[0] === "restore-migration-backup" &&
    arguments_[1] !== undefined &&
    arguments_[2] === RESTORE_CONFIRMATION_ARGUMENT
  ) {
    output(restoreMigrationBackup({
      dataDirectory,
      backupName: arguments_[1],
      confirmReplaceCurrentDatabase: true,
      masterKey: resolveMaintenanceMasterKey(environment),
    }), result => {
      const target = artifactLogTarget("backup", { name: result.backupName, sha256: result.sha256,
        schemaVersion: result.restoredSchemaVersion, instanceId: result.instanceId });
      return [{ ...target, details: { ...target.details,
        quarantined_database_name: result.quarantinedDatabaseName, restore_completed: true } }];
    });
    return;
  }
  throw new Error(
    `usage: maintenance <inspect-storage|compact-database --confirm-stopped-services|list-migration-backups|inspect-maintenance-lock|` +
    `list-pre-restore-quarantines|delete-pre-restore-quarantine NAME SHA256 ` +
    `--confirm-delete-pre-restore-quarantine|prune-pre-restore-quarantines KEEP_COUNT ` +
    `--confirm-prune-pre-restore-quarantines|` +
    `clear-stale-maintenance-lock LOCK_TOKEN --confirm-no-maintenance-process ` +
    `[--force-abandon-maintenance-lease|--finalize-interrupted-fresh-restore|--allow-missing-database]|` +
    `clear-stale-maintenance-lock --force-unreadable-lock --confirm-no-maintenance-process [--allow-missing-database]|` +
    `restore-migration-backup BACKUP_NAME ${RESTORE_CONFIRMATION_ARGUMENT}>`,
  );
}

function resolveMaintenanceMasterKey(environment: NodeJS.ProcessEnv, operation = "restore"): Buffer {
  return loadMasterKeyFromEnvOrFile(environment, {
    errorPrefix: `${operation} configuration validation failed`,
    missingMessage: `${operation} configuration validation failed: set PERPAY_MASTER_KEY or PERPAY_SECRETS_DIR/master-key`,
  });
}

const entryPoint = process.argv[1];
if (entryPoint !== undefined && import.meta.url === pathToFileURL(resolve(entryPoint)).href) {
  runMaintenanceCommand(process.argv.slice(2)).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "maintenance command failed";
    process.stderr.write(`${JSON.stringify({ error: "maintenance_failed", message })}\n`);
    process.exitCode = 1;
  });
}
