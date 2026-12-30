import {
  existsSync,
  lstatSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, resolve } from "node:path";

import {
  isFileSystemError,
  removeSqliteArtifacts,
  sha256FileSync as sha256File,
  syncDirectory,
  syncFile,
} from "../infrastructure/storage/fs.ts";

import type { BackupConfig } from "./config.ts";
import {
  createOperationalBackup,
  restoreOperationalBackup,
  type RestoreOperationalBackupResult,
} from "../database/maintenance.ts";
import { inspectStoredBackup, LegacyBackupError } from "./inspection.ts";
import {
  ensurePrivateDirectory,
  hardenExistingPrivateDirectory,
} from "../infrastructure/storage/permissions.ts";
import { DATABASE_COMPATIBILITY } from "../version.ts";
import {
  assertExpectedSha256, backupClock, compareCodeUnits, formatArtifactError, inspectOrdinaryFile,
  parseBackupFilenameTimestamp, safeBackupPath, sameFile, sqliteSidecar, type FileIdentity,
  BACKUP_UUID_PATTERN, INSTANCE_ID_PATTERN, LOCAL_BACKUP_NAME_PATTERN, MAXIMUM_ARTIFACT_ERROR_LENGTH,
  RESTORE_SAFETY_BACKUP_SUFFIX, SHA256_PATTERN,
} from "./files.ts";

export { LOCAL_BACKUP_NAME_PATTERN, parseBackupFilenameTimestamp, RESTORE_SAFETY_BACKUP_SUFFIX };

const UNINITIALIZED_BACKUP = "selected backup has no administrator";
const MAXIMUM_BACKUPS = 4_096;
const TEMPORARY_BACKUP_PATTERN = new RegExp(
  `^\\.(?:backup|creating)-${BACKUP_UUID_PATTERN}\\.tmp(?:-(?:wal|shm)|-journal)?$`,
  "u",
);
const TEMPORARY_STATE_PATTERN = new RegExp(
  `^\\.perpay-local-backup-state-${BACKUP_UUID_PATTERN}\\.tmp$`,
  "u",
);

export interface LocalBackup extends LocalBackupReference {
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly schemaVersion: number;
  readonly instanceId: string;
}

export interface LocalBackupReference {
  readonly name: string;
  readonly createdAt: string;
}

export interface LocalBackupRetentionResult {
  readonly kept: readonly LocalBackupReference[];
  readonly deleted: readonly LocalBackup[];
  /** Recognized old files retained because they could not be safely verified. */
  readonly blocked: readonly LocalBackupReference[];
  readonly retainedCount: number;
}

export interface LocalBackupArtifact extends LocalBackupReference {
  readonly status: "verified" | "invalid";
  readonly sha256: string | null;
  readonly sizeBytes: number | null;
  readonly schemaVersion: number | null;
  readonly instanceId: string | null;
  readonly error: string | null;
}

export interface CreateLocalBackupOptions {
  readonly now?: number | undefined;
  readonly expectedInstanceId?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** A restore safety copy remains available until the administrator deletes it. */
export function preserveRestoreSafetyBackup(backupDirectory: string, backupName: string): void {
  const path = `${resolveBackupPath(backupDirectory, backupName)}${RESTORE_SAFETY_BACKUP_SUFFIX}`;
  writeFileSync(path, "Restore safety backup\n", { flag: "wx", mode: 0o600 });
  syncFile(path);
  syncDirectory(resolve(backupDirectory));
}

function assertExpectedInstance(id?: string): void {
  if (id !== undefined && !INSTANCE_ID_PATTERN.test(id)) {
    throw new TypeError("expected application instance ID is invalid");
  }
}

export async function createLocalBackup(
  config: BackupConfig,
  options: CreateLocalBackupOptions = {},
): Promise<LocalBackup> {
  const now = backupClock(options.now ?? Date.now());
  options.signal?.throwIfAborted();
  assertExpectedInstance(options.expectedInstanceId);
  ensureBackupDirectory(config.backupDirectory);
  const created = await createOperationalBackup({
    dataDirectory: config.dataDirectory,
    backupDirectory: config.backupDirectory,
    now,
    signal: options.signal,
  });
  const path = resolveBackupPath(config.backupDirectory, created.name);
  try {
    options.signal?.throwIfAborted();
    if (
      created.schemaVersion < DATABASE_COMPATIBILITY.minimum ||
      created.schemaVersion > DATABASE_COMPATIBILITY.maximum
    ) {
      throw new Error("backup schema version is not supported by this application release");
    }
    if (created.instanceId === null || !INSTANCE_ID_PATTERN.test(created.instanceId)) {
      throw new Error("backup application instance identity is missing or invalid");
    }
    if (
      options.expectedInstanceId !== undefined &&
      created.instanceId !== options.expectedInstanceId
    ) {
      throw new Error("application instance identity changed");
    }
    const timestamp = LOCAL_BACKUP_NAME_PATTERN.exec(created.name)?.[1];
    if (!timestamp) throw new Error("published backup name is invalid");
    const inspected: LocalBackup = Object.freeze({
      name: created.name,
      path,
      createdAt: canonicalTimestamp(timestamp),
      schemaVersion: created.schemaVersion,
      instanceId: created.instanceId,
      sizeBytes: created.sizeBytes,
      sha256: created.sha256,
    });
    options.signal?.throwIfAborted();
    return inspected;
  } catch (error) {
    removeSqliteArtifacts(path);
    syncDirectory(resolve(config.backupDirectory));
    throw error;
  }
}

function backupNames(directory: string): string[] {
  const names = readdirSync(directory)
    .filter((name) => LOCAL_BACKUP_NAME_PATTERN.test(name));
  if (names.length > MAXIMUM_BACKUPS) {
    throw new Error(`backup directory contains more than ${MAXIMUM_BACKUPS} backups`);
  }
  return names;
}

export function listLocalBackups(
  backupDirectory: string,
  now: number = Date.now(),
): readonly LocalBackup[] {
  const clock = backupClock(now);
  const directory = ensureBackupDirectory(backupDirectory);
  return Object.freeze(
    backupNames(directory)
      .map((name) => inspectLocalBackup(directory, name, clock))
      .sort(compareBackupsNewestFirst),
  );
}

/** Lists recognized files even when one damaged SQLite payload cannot be opened. */
export function listLocalBackupArtifacts(
  backupDirectory: string,
  now: number = Date.now(),
): readonly LocalBackupArtifact[] {
  const clock = backupClock(now);
  const directory = ensureBackupDirectory(backupDirectory);
  const references = listLocalBackupReferences(directory);
  return Object.freeze(references.map((reference) => {
    try {
      const { backup, initialized } = inspectLocalBackupWithIdentity(directory, reference.name, clock);
      return Object.freeze({
        ...reference,
        status: initialized ? "verified" as const : "invalid" as const,
        sha256: backup.sha256,
        sizeBytes: backup.sizeBytes,
        schemaVersion: backup.schemaVersion,
        instanceId: backup.instanceId,
        error: initialized ? null : UNINITIALIZED_BACKUP,
      });
    } catch (error) {
      let sha256: string | null = null;
      let sizeBytes: number | null = null;
      const errors = [formatArtifactError(error)];
      try {
        const { path, identity } = artifactFile(directory, reference.name);
        sizeBytes = Number(identity.size);
        sha256 = artifactDigest(path, sizeBytes);
        assertFileIdentity(path, identity, "backup artifact");
      } catch (inspectionError) {
        errors.push(formatArtifactError(inspectionError));
        sha256 = null;
      }
      return Object.freeze({
        ...reference,
        status: "invalid" as const,
        sha256,
        sizeBytes,
        schemaVersion: null,
        instanceId: null,
        error: errors.join("; ").slice(0, MAXIMUM_ARTIFACT_ERROR_LENGTH),
      });
    }
  }));
}

function artifactFile(directory: string, name: string) {
  const path = resolveBackupPath(directory, name);
  assertNoSqliteSidecars(path);
  return { path, identity: inspectOrdinaryFile(path, "backup artifact") };
}

function artifactDigest(path: string, sizeBytes: number): string {
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1) {
    throw new Error("backup artifact size is outside the safe integer range");
  }
  return sha256File(path);
}

/** Deletes one exact recognized file after an operator supplies its digest. */
export function deleteLocalBackupArtifact(
  backupDirectory: string,
  backupName: string,
  expectedSha256: string,
  protectedBackupName?: string,
): LocalBackupArtifact {
  assertExpectedSha256(expectedSha256);
  if (basename(backupName) !== backupName) throw new TypeError("backup name is invalid");
  const timestamp = backupTimestamp(backupName);
  if (backupName === protectedBackupName) {
    throw new Error("the state-referenced backup cannot be deleted");
  }
  const directory = ensureBackupDirectory(backupDirectory);
  const { path, identity } = artifactFile(directory, backupName);
  const sizeBytes = Number(identity.size);
  const sha256 = artifactDigest(path, sizeBytes);
  if (sha256 !== expectedSha256) {
    throw new Error("backup artifact SHA-256 does not match the expected value");
  }
  // A damaged payload can still be removed by its exact name and digest.
  let inspected: ReturnType<typeof inspectStoredBackup> | null = null;
  let inspectionError: string | null = null;
  try {
    const clock = backupClock(Date.now());
    ensureBackupDirectory(directory);
    canonicalTimestamp(timestamp, clock);
    assertNoSqliteSidecars(path);
    assertFileIdentity(path, identity, "backup");
    inspected = inspectStoredBackup(path);
  } catch (error) {
    inspectionError = formatArtifactError(error);
  }
  assertNoSqliteSidecars(path);
  assertFileIdentity(path, identity, "backup artifact");
  const createdAt = parseBackupFilenameTimestamp(timestamp) ?? timestamp;
  unlinkSync(path);
  rmSync(`${path}${RESTORE_SAFETY_BACKUP_SUFFIX}`, { force: true });
  syncDirectory(directory);
  return Object.freeze({
    name: backupName,
    createdAt,
    status: inspected === null ? "invalid" : "verified",
    sha256,
    sizeBytes,
    schemaVersion: inspected?.schemaVersion ?? null,
    instanceId: inspected?.instanceId ?? null,
    error: inspectionError,
  });
}

// Invalid timestamps are still listed so operators can identify and remove damaged artifacts.
function listLocalBackupReferences(directory: string): LocalBackupReference[] {
  return backupNames(directory).map(name => {
    const timestamp = backupTimestamp(name);
    return Object.freeze({ name, createdAt: parseBackupFilenameTimestamp(timestamp) ?? timestamp });
  }).sort(compareBackupsNewestFirst);
}

export function pruneLocalBackups(
  backupDirectory: string,
  keepCount: number,
  now: number = Date.now(),
  protectedBackupName?: string,
  expectedInstanceId?: string,
  expectedSha256?: string,
  expectedSizeBytes?: number,
): LocalBackupRetentionResult {
  if (!Number.isSafeInteger(keepCount) || keepCount < 1 || keepCount > 365) {
    throw new RangeError("backup keep count must be an integer from 1 to 365");
  }
  assertExpectedInstance(expectedInstanceId);
  if (expectedSha256 !== undefined && !SHA256_PATTERN.test(expectedSha256)) {
    throw new TypeError("expected protected backup SHA-256 is invalid");
  }
  if (
    expectedSizeBytes !== undefined &&
    (!Number.isSafeInteger(expectedSizeBytes) || expectedSizeBytes < 1)
  ) {
    throw new TypeError("expected protected backup size is invalid");
  }
  const clock = backupClock(now);
  const directory = ensureBackupDirectory(backupDirectory);
  // Classify every recognized file before choosing the retention set. Invalid,
  // future-dated, changing, or foreign-instance files are preserved for exact
  // operator cleanup, but must never consume a slot that protects a verified
  // recovery point.
  const backups = listLocalBackupReferences(directory);
  if (protectedBackupName !== undefined && !backups.some(backup => backup.name === protectedBackupName)) {
    throw new Error("the state-referenced backup is missing from the backup directory");
  }
  const verified: ReturnType<typeof inspectLocalBackupWithIdentity>[] = [];
  const blocked: LocalBackupReference[] = [];
  let legacyCount = 0;
  for (const reference of backups) {
    try {
      const inspected = inspectLocalBackupWithIdentity(directory, reference.name, clock);
      const { backup } = inspected;
      const foreign = expectedInstanceId !== undefined && backup.instanceId !== expectedInstanceId;
      const replaced = reference.name === protectedBackupName && (
        (expectedSha256 !== undefined && backup.sha256 !== expectedSha256) ||
        (expectedSizeBytes !== undefined && backup.sizeBytes !== expectedSizeBytes)
      );
      if (foreign || replaced) blocked.push(reference);
      else verified.push(inspected);
    } catch (error) {
      if (error instanceof LegacyBackupError && reference.name !== protectedBackupName) {
        // Keep old archives outside the current retention quota.
        legacyCount++;
        continue;
      }
      // Unknown, damaged, or concurrently changing files are preserved for an
      // explicit name-and-digest cleanup operation. They must not prevent a
      // newly verified recovery point from being published.
      blocked.push(reference);
    }
  }

  // Safety copies do not consume a slot. Reserve one for a verified recovery
  // point before taking the newest ordinary backups.
  let slots = keepCount;
  const ordinary: typeof verified = [];
  for (const entry of verified) {
    const { name } = entry.backup;
    if (existsSync(resolveBackupPath(directory, name) + RESTORE_SAFETY_BACKUP_SUFFIX)) continue;
    if (name === protectedBackupName) slots--;
    else ordinary.push(entry);
  }

  const excess = new Set(ordinary.slice(slots));
  const kept: LocalBackupReference[] = [];
  const deleted: LocalBackup[] = [];
  try {
    for (const entry of verified) {
      const { name, createdAt } = entry.backup;
      if (!excess.has(entry)) {
        kept.push(Object.freeze({ name, createdAt }));
        continue;
      }
      const path = resolveBackupPath(directory, name);
      assertNoSqliteSidecars(path);
      assertFileIdentity(path, entry.identity, "backup");
      unlinkSync(path);
      deleted.push(entry.backup);
    }
  } catch (error) {
    if (deleted.length) {
      try {
        syncDirectory(directory);
      } catch (syncError) {
        throw new AggregateError([error, syncError], "backup pruning and directory sync failed");
      }
    }
    throw error;
  }
  if (deleted.length) syncDirectory(directory);
  return Object.freeze({
    kept: Object.freeze(kept),
    deleted: Object.freeze(deleted),
    blocked: Object.freeze(blocked),
    retainedCount: kept.length + blocked.length + legacyCount,
  });
}

export function restoreLocalBackup(
  config: BackupConfig,
  backupName: string,
  expectedSha256: string,
  expectedInstanceId?: string,
  now: number = Date.now(),
  quarantineUnreadableCurrent: boolean = false,
  options: {
    readonly preserveCurrentDatabase?: boolean | undefined;
    readonly onBeforePublish?: (() => void) | undefined;
  } = {},
): RestoreOperationalBackupResult {
  assertExpectedSha256(expectedSha256);
  assertExpectedInstance(expectedInstanceId);
  const clock = backupClock(now);
  const { backup, initialized } = inspectLocalBackupWithIdentity(config.backupDirectory, backupName, clock);
  if (backup.sha256 !== expectedSha256) {
    throw new Error("backup SHA-256 does not match the expected value");
  }
  if (expectedInstanceId !== undefined && backup.instanceId !== expectedInstanceId) {
    throw new Error("backup belongs to another application instance");
  }
  if (config.masterKey === undefined) {
    throw new Error("deployment master key is required to restore a backup");
  }
  // Recheck the actual file even for a direct CLI restore with no prior preflight.
  if (!initialized) throw new Error(UNINITIALIZED_BACKUP);
  // Compatibility is checked before replacement; application startup owns any
  // migration of a compatible older backup.
  return restoreOperationalBackup({
    dataDirectory: config.dataDirectory,
    backupDirectory: config.backupDirectory,
    backupName,
    expectedSha256,
    confirmReplaceCurrentDatabase: true,
    quarantineUnreadableCurrent,
    preserveCurrentDatabase: options.preserveCurrentDatabase,
    onBeforePublish: options.onBeforePublish,
    masterKey: config.masterKey,
    now: clock,
  });
}

function isTemporaryBackup(name: string): boolean {
  return TEMPORARY_BACKUP_PATTERN.test(name) || TEMPORARY_STATE_PATTERN.test(name);
}

export function recoverInterruptedBackupFiles(backupDirectory: string): readonly string[] {
  const directory = ensureBackupDirectory(backupDirectory);
  const removed: string[] = [];
  const names = readdirSync(directory);
  const finalNames = names.filter((name) => LOCAL_BACKUP_NAME_PATTERN.test(name));
  for (const name of names) {
    if (!isTemporaryBackup(name)) continue;
    const path = safeBackupPath(directory, name);
    if (!path) throw new Error("temporary backup path escaped the backup directory");
    const stat = lstatSync(path, { bigint: true });
    if (stat.isSymbolicLink() || !stat.isFile() || (stat.nlink !== 1n && stat.nlink !== 2n)) {
      throw new Error("temporary backup artifact must be an ordinary file with one or two links");
    }
    if (stat.nlink === 2n) {
      const linkedFinals = finalNames.filter((finalName) => {
        try {
          const finalStat = lstatSync(resolve(directory, finalName), { bigint: true });
          return !finalStat.isSymbolicLink() &&
            finalStat.isFile() &&
            finalStat.nlink === 2n &&
            finalStat.dev === stat.dev &&
            finalStat.ino === stat.ino;
        } catch {
          return false;
        }
      });
      if (linkedFinals.length !== 1) {
        throw new Error("temporary backup has two links but no unique published backup");
      }
    }
    rmSync(path);
    removed.push(name);
  }
  if (removed.length > 0) syncDirectory(directory);
  return Object.freeze(removed.sort(compareCodeUnits));
}

export function hasInterruptedBackupFiles(backupDirectory: string): boolean {
  try {
    return readdirSync(resolve(backupDirectory)).some(isTemporaryBackup);
  } catch (error) {
    if (isFileSystemError(error, "ENOENT")) return false;
    throw error;
  }
}

export function hasPublishedBackupFiles(backupDirectory: string): boolean {
  return readdirSync(resolve(backupDirectory)).some((name) => LOCAL_BACKUP_NAME_PATTERN.test(name));
}

export function inspectLocalBackup(
  backupDirectory: string,
  backupName: string,
  now: number = Date.now(),
): LocalBackup {
  return inspectLocalBackupWithIdentity(backupDirectory, backupName, now).backup;
}

function inspectLocalBackupWithIdentity(
  backupDirectory: string,
  backupName: string,
  now: number = Date.now(),
): Readonly<{ backup: LocalBackup; identity: FileIdentity; initialized: boolean }> {
  const clock = backupClock(now);
  const directory = ensureBackupDirectory(backupDirectory);
  const createdAt = canonicalTimestamp(backupTimestamp(backupName), clock);
  const path = resolveBackupPath(directory, backupName);
  assertNoSqliteSidecars(path);
  const identity = inspectOrdinaryFile(path, "backup");
  const sha256 = sha256File(path);
  const { schemaVersion, instanceId, initialized } = inspectStoredBackup(path);
  assertNoSqliteSidecars(path);
  assertFileIdentity(path, identity, "backup");
  const sizeBytes = Number(identity.size);
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1) {
    throw new Error("backup size is outside the safe integer range");
  }
  return Object.freeze({
    identity,
    initialized,
    backup: Object.freeze({
      name: backupName,
      sha256,
      sizeBytes,
      createdAt,
      schemaVersion,
      instanceId,
    }),
  });
}

function ensureBackupDirectory(path: string): string {
  const directory = ensurePrivateDirectory(path);
  return hardenExistingPrivateDirectory(directory);
}

function resolveBackupPath(directoryInput: string, name: string): string {
  const path = safeBackupPath(directoryInput, name);
  if (!path) throw new Error("backup path escaped the backup directory");
  return path;
}

function assertFileIdentity(path: string, expected: FileIdentity, label: string): void {
  if (!sameFile(inspectOrdinaryFile(path, label), expected)) {
    throw new Error(`${label} identity changed while it was being inspected`);
  }
}

function assertNoSqliteSidecars(path: string): void {
  if (sqliteSidecar(path)) throw new Error("backup is not a self-contained SQLite database");
}

function backupTimestamp(name: string): string {
  const timestamp = LOCAL_BACKUP_NAME_PATTERN.exec(name)?.[1];
  if (!timestamp || basename(name) !== name) throw new TypeError("backup name is invalid");
  return timestamp;
}

function canonicalTimestamp(timestamp: string, clock?: number): string {
  const canonical = parseBackupFilenameTimestamp(timestamp);
  if (canonical === null) throw new Error("backup timestamp is invalid");
  if (clock !== undefined && Date.parse(canonical) > clock) {
    throw new Error("backup timestamp is ahead of the current clock");
  }
  return canonical;
}


function compareBackupsNewestFirst(
  left: LocalBackupReference,
  right: LocalBackupReference,
): number {
  const leftMs = Date.parse(left.createdAt);
  const rightMs = Date.parse(right.createdAt);
  const leftValid = Number.isFinite(leftMs);
  const rightValid = Number.isFinite(rightMs);
  if (leftValid && rightValid && rightMs !== leftMs) return rightMs - leftMs;
  if (leftValid !== rightValid) return leftValid ? -1 : 1;
  return compareCodeUnits(right.name, left.name);
}
