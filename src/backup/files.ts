// SPDX-License-Identifier: MIT
import { lstatSync, type BigIntStats } from "node:fs";
import { lstat } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { isFileSystemError } from "../infrastructure/storage/fs.ts";
import { hardenExistingPrivateFile } from "../infrastructure/storage/permissions.ts";

export const MAXIMUM_ARTIFACT_ERROR_LENGTH = 256;
export const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
export const INSTANCE_ID_PATTERN = /^[0-9a-f]{32}$/u;
export const BACKUP_UUID_PATTERN = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
export const LOCAL_BACKUP_NAME_PATTERN = new RegExp(
  `^perpay\\.sqlite3\\.backup-((?:\\d{4}|[+-]\\d{6})-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}\\.\\d{3}Z)-${BACKUP_UUID_PATTERN}\\.sqlite3$`,
  "u",
);
export const RESTORE_SAFETY_BACKUP_SUFFIX = ".restore-safety";

export function safeBackupPath(directoryInput: string, name: string): string | null {
  const directory = resolve(directoryInput);
  const path = resolve(directory, name);
  return basename(name) === name && dirname(path) === directory ? path : null;
}

export function assertExpectedSha256(value: string): void {
  if (!SHA256_PATTERN.test(value)) {
    throw new TypeError("expected backup SHA-256 must be 64 lowercase hexadecimal characters");
  }
}

export function backupClock(now: number, label = "backup"): number {
  if (!Number.isSafeInteger(now) || now < 0 || Number.isNaN(new Date(now).getTime())) {
    throw new RangeError(`${label} clock is invalid`);
  }
  return now;
}

export function formatArtifactTimestamp(now: number): string {
  return new Date(now).toISOString().replaceAll(":", "-");
}

export function artifactTimestamp(value: string): number {
  const iso = value.replace(/T(\d{2})-(\d{2})-(\d{2})\.(\d{3})Z$/u, "T$1:$2:$3.$4Z");
  return Date.parse(iso);
}

export function parseBackupFilenameTimestamp(value: string): string | null {
  const timestamp = artifactTimestamp(value);
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) return null;
  const canonical = new Date(timestamp).toISOString();
  return canonical.replaceAll(":", "-") === value ? canonical : null;
}

export function formatArtifactError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\s+/gu, " ").slice(0, MAXIMUM_ARTIFACT_ERROR_LENGTH);
}

export function compareCodeUnits(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export interface FileIdentity {
  readonly device: bigint;
  readonly inode: bigint;
  readonly size: bigint;
  readonly modifiedAtNanoseconds: bigint;
}

export function snapshotFile(stat: BigIntStats): FileIdentity {
  return Object.freeze({
    device: stat.dev,
    inode: stat.ino,
    size: stat.size,
    modifiedAtNanoseconds: stat.mtimeNs,
  });
}

export function sameFile(actual: FileIdentity, expected: FileIdentity): boolean {
  return actual.device === expected.device && actual.inode === expected.inode &&
    actual.size === expected.size && actual.modifiedAtNanoseconds === expected.modifiedAtNanoseconds;
}

export function inspectOrdinaryFile(path: string, label: string, harden = true): FileIdentity {
  const stat = lstatSync(path, { bigint: true });
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size < 1n || stat.nlink !== 1n) {
    throw new Error(`${label} must be a non-empty ordinary file with one link`);
  }
  if (harden) hardenExistingPrivateFile(path);
  return snapshotFile(stat);
}

export function pathEntryExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (isFileSystemError(error, "ENOENT")) return false;
    throw error;
  }
}

const SQLITE_SIDECARS = ["-wal", "-shm", "-journal"];

export function sqliteSidecar(path: string): string | undefined {
  return SQLITE_SIDECARS.find(suffix => pathEntryExists(path + suffix));
}

export async function findSqliteSidecar(path: string): Promise<string | undefined> {
  for (const suffix of SQLITE_SIDECARS) {
    try {
      await lstat(path + suffix);
      return suffix;
    } catch (error) {
      if (!isFileSystemError(error, "ENOENT")) throw error;
    }
  }
  return undefined;
}

/** Cache keys and completed probes must also notice metadata changes. */
export function fileIdentity(stat: BigIntStats): string {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

export function privateBackupIdentity(stat: BigIntStats, expectedSize?: number): string {
  if (
    stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1n || stat.size < 1n ||
    (expectedSize !== undefined && stat.size !== BigInt(expectedSize)) ||
    (process.platform !== "win32" && (stat.mode & 0o077n) !== 0n)
  ) {
    throw new Error("backup must be a private ordinary file with one link");
  }
  return fileIdentity(stat);
}

export function inspectBackupFile(path: string, expectedSize?: number): string {
  const identity = privateBackupIdentity(lstatSync(path, { bigint: true }), expectedSize);
  const sidecar = sqliteSidecar(path);
  if (sidecar) throw new Error(`backup is not self-contained because ${sidecar} exists`);
  return identity;
}
