import { randomUUID } from "node:crypto";
import {
  closeSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeSync,
  type BigIntStats,
  type Stats,
} from "node:fs";
import { dirname, join } from "node:path";

import { isFileSystemError, syncDirectory } from "./fs.ts";
import { hardenExistingPrivateFile, hardenProcessFileCreation } from "./permissions.ts";

const LOCK_FORMAT_VERSION = 1;
const MAX_LOCK_BYTES = 4 * 1024;
export const LOCK_UUID_PATTERN = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const UUID_V4_RE = new RegExp(`^${LOCK_UUID_PATTERN}$`, "u");
export const FILE_LOCK_STALE_MILLISECONDS = 7 * 60 * 60 * 1_000;

export interface FileLockRecord {
  readonly formatVersion: 1;
  readonly token: string;
  readonly operation: string;
  readonly createdAt: string;
}

export type FileLockStatus = "missing" | "active" | "expired" | "stale" | "future" | "unreadable";

export interface FileLockInspection {
  readonly status: FileLockStatus;
  readonly record: FileLockRecord | null;
  readonly ageMilliseconds: number | null;
  readonly cleanupEligible: boolean;
}

export interface FileLockHandle {
  readonly path: string;
  readonly token: string;
  readonly record: FileLockRecord;
  release(): void;
}

export type FileLockIdentity = Readonly<Pick<BigIntStats, "dev" | "ino" | "mtimeNs" | "mtimeMs">>;

export interface AcquireFileLockOptions {
  readonly label: string;
  readonly maxOperationLength: number;
  readonly operationErrorLabel?: string | undefined;
  readonly clockErrorLabel?: string | undefined;
  readonly stagedPrefix?: string | undefined;
  readonly beforeAcquire?: (() => void) | undefined;
  readonly onExists: (existing: FileLockRecord | null, readError: unknown) => never;
}

export interface InspectFileLockOptions {
  readonly label: string;
  readonly maxOperationLength: number;
  readonly staleMilliseconds?: number | undefined;
  readonly expiredAfterMilliseconds?: number | undefined;
  readonly unreadableCleanupEligible?: boolean | undefined;
  readonly requirePrivateMode?: boolean | undefined;
  readonly clockErrorLabel?: string | undefined;
}

export function validateFileLockOperation(operation: string, label: string, maxLength: number): void {
  if (operation.length < 1 || operation.length > maxLength || /[\u0000-\u001f\u007f]/u.test(operation)) {
    throw new TypeError(`${label} is invalid`);
  }
}

export function validateFileLockClock(now: number, label: string): void {
  if (!Number.isSafeInteger(now) || now < 0 || Number.isNaN(new Date(now).getTime())) {
    throw new RangeError(`${label} is invalid`);
  }
}

export function hasFileLock(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

export function inspectOrdinaryLockFile(path: string, message: string): FileLockIdentity {
  const stat = lstatSync(path, { bigint: true });
  if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1n) {
    throw new Error(message);
  }
  return Object.freeze(stat);
}

function sameInode(left: FileLockIdentity, right: FileLockIdentity): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function writeAllSync(handle: number, bytes: Buffer, label: string): void {
  let offset = 0;
  while (offset < bytes.byteLength) {
    const written = writeSync(handle, bytes, offset, bytes.byteLength - offset);
    if (written < 1) throw new Error(`${label} write made no progress`);
    offset += written;
  }
}

export function parseFileLockRecord(value: unknown, label: string, maxOperationLength: number): FileLockRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} has an invalid shape`);
  }
  const record = value as Record<string, unknown>;
  if (Object.keys(record).sort().join(",") !== "createdAt,formatVersion,operation,token") {
    throw new Error(`${label} has an invalid shape`);
  }
  if (
    record.formatVersion !== LOCK_FORMAT_VERSION ||
    typeof record.token !== "string" ||
    !UUID_V4_RE.test(record.token) ||
    typeof record.operation !== "string" ||
    record.operation.length < 1 ||
    typeof record.createdAt !== "string" ||
    !Number.isFinite(Date.parse(record.createdAt))
  ) {
    throw new Error(`${label} has invalid fields`);
  }
  validateFileLockOperation(record.operation, `${label} operation`, maxOperationLength);
  return Object.freeze({
    formatVersion: 1,
    token: record.token,
    operation: record.operation,
    createdAt: record.createdAt,
  });
}

export function parseLockFileContents(path: string, label: string, maxOperationLength: number): FileLockRecord {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (error) {
    throw new Error(`${label} is unreadable`, { cause: error });
  }
  return parseFileLockRecord(parsed, label, maxOperationLength);
}

function statSettledLockFile(path: string): Stats {
  // Staged lock publication briefly links the temporary file before unlinking it (nlink === 2).
  let stat = lstatSync(path);
  for (let attempt = 0; attempt < 3 && stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 2; attempt++) {
    stat = lstatSync(path);
  }
  return stat;
}

export function readFileLock(
  path: string,
  label: string,
  maxOperationLength: number,
  options: { readonly sizeError?: string | undefined; readonly maxBytes?: number | undefined } = {},
): FileLockRecord {
  const stat = statSettledLockFile(path);
  const maxBytes = options.maxBytes ?? MAX_LOCK_BYTES;
  if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > maxBytes) {
    throw new Error(options.sizeError ?? `${label} is not an ordinary file`);
  }
  hardenExistingPrivateFile(path);
  return parseLockFileContents(path, label, maxOperationLength);
}

/** Pure read-only lock classification: never repairs, chmods, or unlinks files. */
export function inspectFileLock(path: string, now: number, options: InspectFileLockOptions): FileLockInspection {
  validateFileLockClock(now, options.clockErrorLabel ?? `${options.label} clock`);
  const staleMs = options.staleMilliseconds ?? FILE_LOCK_STALE_MILLISECONDS;
  const expiredMs = options.expiredAfterMilliseconds ?? staleMs;
  const unreadable = (modifiedAt: number | null): FileLockInspection => {
    const ageMilliseconds = options.unreadableCleanupEligible && modifiedAt !== null && Number.isFinite(modifiedAt) && modifiedAt >= 0
      ? now - modifiedAt
      : null;
    return Object.freeze({
      status: "unreadable",
      record: null,
      ageMilliseconds,
      cleanupEligible: Boolean(options.unreadableCleanupEligible && ageMilliseconds !== null && ageMilliseconds > staleMs),
    });
  };
  let before: Stats;
  try {
    before = statSettledLockFile(path);
  } catch (error) {
    if (isFileSystemError(error, "ENOENT")) {
      return Object.freeze({ status: "missing", record: null, ageMilliseconds: null, cleanupEligible: false });
    }
    throw error;
  }
  if (
    before.isSymbolicLink() ||
    !before.isFile() ||
    before.nlink !== 1 ||
    before.size < 1 ||
    before.size > MAX_LOCK_BYTES ||
    (options.requirePrivateMode && process.platform !== "win32" && (before.mode & 0o077) !== 0)
  ) {
    return unreadable(Number(before.mtimeMs));
  }
  try {
    const record = parseLockFileContents(path, options.label, options.maxOperationLength);
    const after = lstatSync(path);
    if (
      after.isSymbolicLink() || !after.isFile() || after.nlink !== 1 ||
      after.dev !== before.dev || after.ino !== before.ino ||
      after.size !== before.size || after.mtimeMs !== before.mtimeMs
    ) {
      return unreadable(Number(after.mtimeMs));
    }
    const createdAt = Date.parse(record.createdAt);
    if (!Number.isSafeInteger(createdAt)) return unreadable(Number(after.mtimeMs));
    const ageMilliseconds = now - createdAt;
    const status: FileLockStatus = ageMilliseconds < 0
      ? "future"
      : ageMilliseconds <= expiredMs
        ? "active"
        : ageMilliseconds <= staleMs
          ? "expired"
          : "stale";
    return Object.freeze({ status, record, ageMilliseconds, cleanupEligible: status === "stale" });
  } catch {
    return unreadable(Number(before.mtimeMs));
  }
}

function reportLockConflict(path: string, options: AcquireFileLockOptions): never {
  let existing: FileLockRecord;
  try {
    existing = readFileLock(path, options.label, options.maxOperationLength);
  } catch (error) {
    return options.onExists(null, error);
  }
  return options.onExists(existing, undefined);
}

export function acquireFileLock(
  path: string,
  operation: string,
  now: number,
  options: AcquireFileLockOptions,
): FileLockHandle {
  hardenProcessFileCreation();
  validateFileLockOperation(operation, options.operationErrorLabel ?? `${options.label} operation`, options.maxOperationLength);
  validateFileLockClock(now, options.clockErrorLabel ?? `${options.label} clock`);
  options.beforeAcquire?.();
  // Avoid flushing a staging file for an occupied lock. linkSync still decides ownership.
  if (options.stagedPrefix && hasFileLock(path)) reportLockConflict(path, options);

  const token = randomUUID();
  const record: FileLockRecord = Object.freeze({
    formatVersion: LOCK_FORMAT_VERSION,
    token,
    operation,
    createdAt: new Date(now).toISOString(),
  });
  const bytes = Buffer.from(`${JSON.stringify(record)}\n`, "utf8");
  const owner = { record, label: options.label, maxOperationLength: options.maxOperationLength };
  let identity: FileLockIdentity;
  try {
    identity = publishFileLock(path, bytes, owner, options.stagedPrefix);
  } catch (error) {
    if (!isFileSystemError(error, "EEXIST")) throw error;
    return reportLockConflict(path, options);
  }

  let released = false;
  return Object.freeze({
    path,
    token,
    record,
    release(): void {
      if (released) return;
      verifyLockOwner(path, identity, owner, "held");
      unlinkSync(path);
      syncDirectory(dirname(path));
      released = true;
    },
  });
}

function publishFileLock(
  path: string,
  bytes: Buffer,
  owner: LockOwner,
  stagedPrefix: string | undefined,
): FileLockIdentity {
  const directory = dirname(path);
  const target = stagedPrefix ? join(directory, `${stagedPrefix}${randomUUID()}.tmp`) : path;
  const handle = openSync(target, "wx", 0o600);
  let identity: FileLockIdentity | undefined;
  try {
    try {
      identity = fstatSync(handle, { bigint: true });
      writeAllSync(handle, bytes, owner.label);
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    if (stagedPrefix) verifyLockOwner(target, identity, owner, "being published");
    else if (!sameInode(lstatSync(target, { bigint: true }), identity)) {
      throw new Error(`${owner.label} identity changed while it was being published`);
    }
    hardenExistingPrivateFile(target);
    if (stagedPrefix) {
      linkSync(target, path);
      syncDirectory(directory);
      // Recovery may have removed our private link after publication.
      try {
        if (sameInode(lstatSync(target, { bigint: true }), identity)) unlinkSync(target);
      } catch (error) {
        if (!isFileSystemError(error, "ENOENT")) throw error;
      }
    }
    syncDirectory(directory);
    verifyLockOwner(path, identity, owner, "being published");
    return identity;
  } catch (error) {
    // A failed write can leave a prefix. Never discard a replacement by name.
    try {
      const stat = lstatSync(target, { bigint: true });
      if (identity && sameInode(stat, identity) && stat.size <= bytes.length &&
          readFileSync(target).equals(bytes.subarray(0, Number(stat.size))) &&
          sameInode(lstatSync(target, { bigint: true }), identity)) {
        unlinkSync(target);
        syncDirectory(directory);
      }
    } catch { /* Preserve the publication failure. */ }
    throw error;
  }
}

interface LockOwner {
  readonly label: string;
  readonly maxOperationLength: number;
  readonly reclaimPrefix?: string;
  /** Null permits removal of an unreadable record only. */
  readonly record: FileLockRecord | null;
}

function readOwnedLock(path: string, size: bigint, options: LockOwner): FileLockRecord | null {
  if (size > MAX_LOCK_BYTES) return null;
  if (options.record !== null) return parseLockFileContents(path, options.label, options.maxOperationLength);
  // An I/O failure does not establish that the record is corrupt.
  const text = readFileSync(path, "utf8");
  try {
    return parseFileLockRecord(JSON.parse(text), options.label, options.maxOperationLength);
  } catch {
    return null;
  }
}

function verifyLockOwner(
  path: string,
  expected: FileLockIdentity,
  options: LockOwner,
  phase: "being published" | "held" | "being cleared",
  tombstone?: string,
): void {
  const changed = `${options.label} identity changed while it was ${phase}`;
  const inspect = (file: string) => {
    const stat = lstatSync(file, { bigint: true });
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== (tombstone ? 2n : 1n) || !sameInode(stat, expected)) {
      throw new Error(changed);
    }
    return stat;
  };
  const before = inspect(path);
  if (tombstone) inspect(tombstone);
  const record = readOwnedLock(path, before.size, options);
  if (options.record === null) {
    if (record) throw new Error(`${options.label} is readable; use its exact token to clear it`);
    if (before.mtimeNs !== expected.mtimeNs) throw new Error(changed);
  } else if (record?.token !== options.record.token) {
    throw new Error(`${options.label} token changed while it was ${phase}`);
  } else if (record.operation !== options.record.operation || record.createdAt !== options.record.createdAt) {
    throw new Error(changed);
  }
  const after = inspect(path);
  if (before.mtimeNs !== after.mtimeNs || before.size !== after.size) throw new Error(changed);
}

export function unlinkLockWithIdentity(path: string, expected: FileLockIdentity, options: LockOwner): void {
  const directory = dirname(path);
  const tombstone = options.reclaimPrefix && join(directory, `${options.reclaimPrefix}${randomUUID()}.tmp`);
  const removeTombstone = () => {
    if (!tombstone) return;
    const held = lstatSync(tombstone, { bigint: true });
    if (!sameInode(held, expected)) throw new Error(`${options.label} cleanup link changed`);
    unlinkSync(tombstone);
    syncDirectory(directory);
  };
  if (tombstone) linkSync(path, tombstone);
  try {
    verifyLockOwner(path, expected, options, "being cleared", tombstone);
    unlinkSync(path);
    syncDirectory(directory);
  } catch (error) {
    try { removeTombstone(); } catch { /* Preserve the failure and any replacement. */ }
    throw error;
  }
  removeTombstone();
}

export function recoverInterruptedLockArtifacts(
  path: string,
  createPattern: RegExp,
  reclaimPattern: RegExp,
  label: string,
): void {
  const directory = dirname(path);
  let changed = false;
  for (const name of readdirSync(directory)) {
    const isCreate = createPattern.test(name);
    const isReclaim = reclaimPattern.test(name);
    if (!isCreate && !isReclaim) continue;
    const temporary = join(directory, name);
    const stat = lstatSync(temporary, { bigint: true, throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isSymbolicLink() || !stat.isFile() || (stat.nlink !== 1n && stat.nlink !== 2n)) {
      throw new Error(`${label} temporary artifact must be an ordinary file`);
    }
    // A single creation link belongs to a writer that hasn't published yet.
    if (isCreate && stat.nlink === 1n) continue;
    const published = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    const current = lstatSync(temporary, { bigint: true, throwIfNoEntry: false });
    if (!current || !sameInode(stat, current)) continue;
    if (published && sameInode(published, current)) {
      if (published.nlink !== 2n || current.nlink !== 2n) {
        throw new Error(`${label} temporary link count is invalid`);
      }
    } else if (isCreate) {
      throw new Error(`${label} creation artifact has an unexpected hard link`);
    }
    try {
      unlinkSync(temporary);
      changed = true;
    } catch (error) {
      if (!isFileSystemError(error, "ENOENT")) throw error;
    }
  }
  if (changed) syncDirectory(directory);
}
