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

export interface FileLockIdentity {
  readonly device: bigint;
  readonly inode: bigint;
  readonly modifiedAtMilliseconds: number;
}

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
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (isFileSystemError(error, "ENOENT")) return false;
    throw error;
  }
}

export function inspectOrdinaryLockFile(path: string, message: string): FileLockIdentity {
  const stat = lstatSync(path, { bigint: true });
  if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1n) {
    throw new Error(message);
  }
  return Object.freeze({
    device: stat.dev,
    inode: stat.ino,
    modifiedAtMilliseconds: Number(stat.mtimeMs),
  });
}

function sameInode(left: { readonly dev: bigint; readonly ino: bigint }, right: { readonly device: bigint; readonly inode: bigint }): boolean {
  return left.dev === right.device && left.ino === right.inode;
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

  const token = randomUUID();
  const record: FileLockRecord = Object.freeze({
    formatVersion: LOCK_FORMAT_VERSION,
    token,
    operation,
    createdAt: new Date(now).toISOString(),
  });
  const bytes = Buffer.from(`${JSON.stringify(record)}\n`, "utf8");
  let identity: FileLockIdentity;
  try {
    identity = options.stagedPrefix
      ? publishStagedLock(path, bytes, token, options.stagedPrefix, options.label, options.maxOperationLength)
      : publishExclusiveLock(path, bytes, options.label);
  } catch (error) {
    if (!isFileSystemError(error, "EEXIST")) throw error;
    let existing: FileLockRecord | null = null;
    let readError: unknown;
    try {
      existing = readFileLock(path, options.label, options.maxOperationLength);
    } catch (caught) {
      readError = caught;
    }
    options.onExists(existing, readError);
  }

  let released = false;
  return Object.freeze({
    path,
    token,
    record,
    release(): void {
      if (released) return;
      const before = lstatSync(path, { bigint: true });
      if (before.isSymbolicLink() || !before.isFile() || before.nlink !== 1n || !sameInode(before, identity)) {
        throw new Error(`${options.label} identity changed while it was held`);
      }
      if (parseLockFileContents(path, options.label, options.maxOperationLength).token !== token) {
        throw new Error(`${options.label} token changed while it was held`);
      }
      const after = lstatSync(path, { bigint: true });
      if (after.isSymbolicLink() || !after.isFile() || after.nlink !== 1n || !sameInode(after, identity)) {
        throw new Error(`${options.label} identity changed while it was released`);
      }
      unlinkSync(path);
      syncDirectory(dirname(path));
      released = true;
    },
  });
}

function publishExclusiveLock(path: string, bytes: Buffer, label: string): FileLockIdentity {
  const handle = openSync(path, "wx", 0o600);
  let closed = false;
  try {
    writeAllSync(handle, bytes, label);
    fsyncSync(handle);
    const stat = fstatSync(handle, { bigint: true });
    closeSync(handle);
    closed = true;
    hardenExistingPrivateFile(path);
    syncDirectory(dirname(path));
    return { device: stat.dev, inode: stat.ino, modifiedAtMilliseconds: Number(stat.mtimeMs) };
  } catch (error) {
    if (!closed) {
      try { closeSync(handle); } catch { /* Already closed. */ }
    }
    try {
      unlinkSync(path);
      syncDirectory(dirname(path));
    } catch { /* Preserve original failure. */ }
    throw error;
  }
}

function publishStagedLock(
  path: string,
  bytes: Buffer,
  token: string,
  stagedPrefix: string,
  label: string,
  maxOperationLength: number,
): FileLockIdentity {
  const temporary = join(dirname(path), `${stagedPrefix}${randomUUID()}.tmp`);
  const handle = openSync(temporary, "wx", 0o600);
  let closed = false;
  let staged: FileLockIdentity;
  try {
    writeAllSync(handle, bytes, label);
    fsyncSync(handle);
    closeSync(handle);
    closed = true;
    hardenExistingPrivateFile(temporary);
    staged = inspectOrdinaryLockFile(temporary, `${label} must be an ordinary file`);
    linkSync(temporary, path);
    syncDirectory(dirname(path));
    try {
      unlinkSync(temporary);
    } catch (error) {
      if (!isFileSystemError(error, "ENOENT")) throw error;
      verifyPublishedOwner(path, staged, token, label, maxOperationLength);
    }
    syncDirectory(dirname(path));
  } catch (error) {
    if (!closed) closeSync(handle);
    try {
      unlinkSync(temporary);
      syncDirectory(dirname(path));
    } catch { /* Preserve original failure. */ }
    throw error;
  }
  return verifyPublishedOwner(path, staged, token, label, maxOperationLength);
}

function verifyPublishedOwner(
  path: string,
  expected: FileLockIdentity,
  expectedToken: string,
  label: string,
  maxOperationLength: number,
): FileLockIdentity {
  const before = inspectOrdinaryLockFile(path, `${label} must be an ordinary file`);
  if (before.device !== expected.device || before.inode !== expected.inode) {
    throw new Error(`${label} identity changed while it was being published`);
  }
  if (parseLockFileContents(path, label, maxOperationLength).token !== expectedToken) {
    throw new Error(`${label} token changed while it was being published`);
  }
  const after = inspectOrdinaryLockFile(path, `${label} must be an ordinary file`);
  if (after.device !== expected.device || after.inode !== expected.inode) {
    throw new Error(`${label} identity changed while it was being published`);
  }
  return after;
}

interface LockRemoval {
  readonly label: string;
  readonly maxOperationLength: number;
  readonly reclaimPrefix?: string;
  /** Null permits removal of an unreadable record only. */
  readonly token: string | null;
}

function readLockForRemoval(path: string, size: bigint, options: LockRemoval): FileLockRecord | null {
  if (size > MAX_LOCK_BYTES) return null;
  // An I/O failure does not establish that the record is corrupt.
  const text = readFileSync(path, "utf8");
  try {
    return parseFileLockRecord(JSON.parse(text), options.label, options.maxOperationLength);
  } catch {
    return null;
  }
}

export function unlinkLockWithIdentity(path: string, expected: FileLockIdentity, options: LockRemoval): void {
  const directory = dirname(path);
  const tombstone = options.reclaimPrefix && join(directory, `${options.reclaimPrefix}${randomUUID()}.tmp`);
  const changed = `${options.label} identity changed while it was being cleared`;
  const inspect = (file: string, links: bigint) => {
    const stat = lstatSync(file, { bigint: true });
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== links || !sameInode(stat, expected)) {
      throw new Error(changed);
    }
    return stat;
  };
  const removeTombstone = () => {
    if (!tombstone) return;
    const held = lstatSync(tombstone, { bigint: true });
    if (!sameInode(held, expected)) throw new Error(changed);
    unlinkSync(tombstone);
    syncDirectory(directory);
  };
  const links = tombstone ? 2n : 1n;
  if (tombstone) linkSync(path, tombstone);
  try {
    const before = inspect(path, links);
    if (tombstone) inspect(tombstone, links);
    const record = readLockForRemoval(path, before.size, options);
    if (options.token === null) {
      if (record) throw new Error(`${options.label} is readable; use its exact token to clear it`);
      if (Number(before.mtimeMs) !== expected.modifiedAtMilliseconds) throw new Error(changed);
    } else if (record?.token !== options.token) {
      throw new Error(`${options.label} token changed while reclaiming it`);
    }
    const after = inspect(path, links);
    if (before.mtimeNs !== after.mtimeNs || before.size !== after.size) throw new Error(changed);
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
    const temporaryStat = lstatSync(temporary, { bigint: true });
    if (temporaryStat.isSymbolicLink() || !temporaryStat.isFile() || (temporaryStat.nlink !== 1n && temporaryStat.nlink !== 2n)) {
      throw new Error(`${label} temporary artifact must be an ordinary file`);
    }
    let publicStat: ReturnType<typeof lstatSync> | null = null;
    try {
      publicStat = lstatSync(path, { bigint: true });
    } catch (error) {
      if (!isFileSystemError(error, "ENOENT")) throw error;
    }
    if (publicStat !== null && publicStat.isFile() && !publicStat.isSymbolicLink() &&
        publicStat.dev === temporaryStat.dev && publicStat.ino === temporaryStat.ino) {
      if (publicStat.nlink !== 2n || temporaryStat.nlink !== 2n) {
        throw new Error(`${label} temporary link count is invalid`);
      }
      unlinkSync(temporary);
      changed = true;
      continue;
    }
    if (isCreate) {
      if (temporaryStat.nlink !== 1n) {
        throw new Error(`${label} creation artifact has an unexpected hard link`);
      }
      continue;
    }
    unlinkSync(temporary);
    changed = true;
  }
  if (changed) syncDirectory(directory);
}
