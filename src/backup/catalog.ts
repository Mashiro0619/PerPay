import { createHash } from "node:crypto";
import { constants as fsConstants, createReadStream } from "node:fs";
import { lstat, open, opendir, type FileHandle } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { isFileSystemError } from "../infrastructure/storage/fs.ts";
import { describeSnapshot } from "./metadata.ts";
import {
  LOCAL_BACKUP_NAME_PATTERN,
  RESTORE_SAFETY_BACKUP_SUFFIX,
  parseBackupFilenameTimestamp,
} from "./repository.ts";

const MAXIMUM_BACKUP_FILES = 4_096;
const MAXIMUM_DIRECTORY_ENTRIES = 16_384;
const DOWNLOAD_HASH_CHUNK_BYTES = 64 * 1024;

export type BackupDownloadErrorCode =
  | "backup_not_found"
  | "backup_changed"
  | "backup_unavailable";

export class BackupDownloadError extends Error {
  readonly status: 404 | 409 | 503;
  readonly code: BackupDownloadErrorCode;

  constructor(status: 404 | 409 | 503, code: BackupDownloadErrorCode, message: string) {
    super(message);
    this.name = "BackupDownloadError";
    this.status = status;
    this.code = code;
  }
}

export interface OpenedBackupDownload {
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly safetyBackup: boolean;
  readonly handle: FileHandle;
}

export interface BackupCatalogItem {
  readonly schema_version: number | null;
  readonly restore_status: ReturnType<typeof describeSnapshot>["restore_status"];
  readonly name: string;
  readonly created_at: string;
  readonly size_bytes: number | null;
  readonly sha256: string | null;
  readonly safety_backup: boolean;
}

export interface BackupCatalog {
  readonly items: readonly BackupCatalogItem[];
}

interface DirectoryIdentity {
  readonly device: bigint;
  readonly inode: bigint;
}

interface FileFingerprint {
  readonly identity: string;
  readonly sha256: string;
  readonly metadata: ReturnType<typeof describeSnapshot>;
}

/** Hash each published file once; changed files are checked again on the next read. */
export function createBackupCatalogProvider(backupDirectory: string, instanceId?: string): () => Promise<BackupCatalog> {
  const directory = resolve(backupDirectory);
  const fingerprints = new Map<string, FileFingerprint>();
  let inFlight: Promise<BackupCatalog> | null = null;
  return () => {
    if (inFlight !== null) return inFlight;
    const pending: Promise<BackupCatalog> = readCatalog(directory, fingerprints, instanceId).finally(() => {
      if (inFlight === pending) inFlight = null;
    });
    inFlight = pending;
    return pending;
  };
}

async function readCatalog(directory: string, fingerprints: Map<string, FileFingerprint>, instanceId?: string): Promise<BackupCatalog> {
  let identity: DirectoryIdentity;
  try {
    identity = await inspectDirectory(directory);
  } catch (error) {
    if (isFileSystemError(error, "ENOENT")) return Object.freeze({ items: Object.freeze([]) });
    throw error;
  }

  const entries = await opendir(directory);
  const items: BackupCatalogItem[] = [];
  const names = new Set<string>();
  let inspectedEntries = 0;
  try {
    await assertDirectoryIdentity(directory, identity);
    for await (const entry of entries) {
      if (++inspectedEntries > MAXIMUM_DIRECTORY_ENTRIES) throw new Error("too many backup directory entries");
      const match = LOCAL_BACKUP_NAME_PATTERN.exec(entry.name);
      if (match?.[1] === undefined || names.has(entry.name)) continue;
      names.add(entry.name);
      if (names.size > MAXIMUM_BACKUP_FILES) throw new Error("too many backup files");
      const createdAt = parseBackupFilenameTimestamp(match[1]);
      if (createdAt === null) continue;
      const path = resolve(directory, entry.name);
      if (basename(entry.name) !== entry.name || dirname(path) !== directory) {
        throw new Error("backup path is outside the catalog directory");
      }
      let size: number | null = null;
      let sha256: string | null = null;
      let safetyBackup = false;
      try {
        const stat = await lstat(path, { bigint: true });
        if (stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1n &&
          stat.size > 0n && stat.size <= BigInt(Number.MAX_SAFE_INTEGER)) {
          size = Number(stat.size);
          const identity = fileIdentity(stat);
          const cached = fingerprints.get(entry.name);
          sha256 = await hasSqliteSidecars(path) ? null : cached?.identity === identity ? cached.sha256 : await hashBackup(path, identity);
          if (sha256 !== null) fingerprints.set(entry.name, {
            identity, sha256,
            metadata: cached?.identity === identity ? cached.metadata : describeSnapshot(path, instanceId),
          });
          else fingerprints.delete(entry.name);
          try {
            const marker = await lstat(`${path}${RESTORE_SAFETY_BACKUP_SUFFIX}`);
            safetyBackup = marker.isFile() && !marker.isSymbolicLink();
          } catch (error) { if (!isFileSystemError(error, "ENOENT")) throw error; }
        } else {
          fingerprints.delete(entry.name);
        }
      } catch (error) {
        fingerprints.delete(entry.name);
        sha256 = null;
        // Retention can remove a published file between enumeration and lstat.
        if (isFileSystemError(error, "ENOENT")) continue;
      }
      const metadata = fingerprints.get(entry.name)?.metadata ?? { schema_version: null, restore_status: "unreadable" as const };
      items.push(Object.freeze({ name: entry.name, created_at: createdAt, size_bytes: size, sha256, safety_backup: safetyBackup, ...metadata }));
    }
  } finally {
    // Iteration closes the handle; an error before iteration must also close it.
    await entries.close().catch((error: unknown) => {
      if (!isFileSystemError(error, "ERR_DIR_CLOSED")) throw error;
    });
  }
  await assertDirectoryIdentity(directory, identity);
  for (const name of fingerprints.keys()) if (!names.has(name)) fingerprints.delete(name);
  items.sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at) ||
    (left.name < right.name ? 1 : left.name > right.name ? -1 : 0));
  return Object.freeze({ items: Object.freeze(items) });
}

export function fileIdentity(stat: { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint }): string {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

async function hashBackup(path: string, identity: string): Promise<string | null> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  const after = await lstat(path, { bigint: true });
  return after.isFile() && !after.isSymbolicLink() && after.nlink === 1n && fileIdentity(after) === identity && !await hasSqliteSidecars(path)
    ? hash.digest("hex") : null;
}

async function hasSqliteSidecars(path: string): Promise<boolean> {
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    try { await lstat(`${path}${suffix}`); return true; }
    catch (error) { if (!isFileSystemError(error, "ENOENT")) throw error; }
  }
  return false;
}

async function inspectDirectory(directory: string): Promise<DirectoryIdentity> {
  const stat = await lstat(directory, { bigint: true });
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("backup directory must be an ordinary directory");
  return { device: stat.dev, inode: stat.ino };
}

async function assertDirectoryIdentity(directory: string, expected: DirectoryIdentity): Promise<void> {
  const current = await inspectDirectory(directory);
  if (current.device !== expected.device || current.inode !== expected.inode) {
    throw new Error("backup directory changed while reading the catalog");
  }
}

export async function openBackupDownload(
  backupDirectory: string,
  name: string,
  expectedSha256?: string,
): Promise<OpenedBackupDownload> {
  const match = LOCAL_BACKUP_NAME_PATTERN.exec(name);
  if (match?.[1] === undefined || parseBackupFilenameTimestamp(match[1]) === null || basename(name) !== name) {
    throw new BackupDownloadError(404, "backup_not_found", "备份文件不存在。");
  }
  const directory = resolve(backupDirectory);
  const path = resolve(directory, name);
  if (dirname(path) !== directory) {
    throw new BackupDownloadError(404, "backup_not_found", "备份文件不存在。");
  }
  let dirIdentity: DirectoryIdentity;
  try {
    dirIdentity = await inspectDirectory(directory);
  } catch (error) {
    if (isFileSystemError(error, "ENOENT")) {
      throw new BackupDownloadError(404, "backup_not_found", "备份文件不存在。");
    }
    throw new BackupDownloadError(503, "backup_unavailable", "备份目录暂时无法读取，请检查目录及权限后重试。");
  }
  let preStat;
  try {
    preStat = await lstat(path, { bigint: true });
  } catch (error) {
    if (isFileSystemError(error, "ENOENT")) {
      throw new BackupDownloadError(404, "backup_not_found", "备份文件不存在。");
    }
    throw new BackupDownloadError(503, "backup_unavailable", "备份文件暂时无法读取，请检查权限后重试。");
  }
  if (
    !preStat.isFile() ||
    preStat.isSymbolicLink() ||
    preStat.nlink !== 1n ||
    preStat.size <= 0n ||
    preStat.size > BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    throw new BackupDownloadError(409, "backup_changed", "该备份文件当前不可稳定下载，请刷新后重试。");
  }
  if (await hasSqliteSidecars(path)) {
    throw new BackupDownloadError(409, "backup_changed", "备份文件正在写入或存在未合并临时文件，请稍后重试。");
  }
  const openFlags =
    fsConstants.O_RDONLY |
    (process.platform !== "win32" && typeof fsConstants.O_NOFOLLOW === "number"
      ? fsConstants.O_NOFOLLOW
      : 0);
  let handle: FileHandle;
  try {
    handle = await open(path, openFlags);
  } catch (error) {
    if (isFileSystemError(error, "ENOENT")) {
      throw new BackupDownloadError(404, "backup_not_found", "备份文件不存在。");
    }
    if (isFileSystemError(error, "ELOOP")) {
      throw new BackupDownloadError(409, "backup_changed", "该备份文件当前不可稳定下载，请刷新后重试。");
    }
    throw new BackupDownloadError(503, "backup_unavailable", "备份文件暂时无法读取，请检查权限后重试。");
  }
  try {
    const openedStat = await handle.stat({ bigint: true });
    const expectedIdentity = fileIdentity(preStat);
    if (
      !openedStat.isFile() ||
      openedStat.nlink !== 1n ||
      openedStat.size <= 0n ||
      openedStat.size > BigInt(Number.MAX_SAFE_INTEGER) ||
      fileIdentity(openedStat) !== expectedIdentity
    ) {
      throw new BackupDownloadError(409, "backup_changed", "备份文件已变化，请刷新备份列表后重试。");
    }
    const sha256 = await hashFileHandle(handle);
    const afterStat = await handle.stat({ bigint: true });
    if (
      !afterStat.isFile() ||
      afterStat.nlink !== 1n ||
      fileIdentity(afterStat) !== expectedIdentity ||
      (await hasSqliteSidecars(path))
    ) {
      throw new BackupDownloadError(409, "backup_changed", "备份文件在校验期间发生变化，请刷新后重试。");
    }
    try {
      await assertDirectoryIdentity(directory, dirIdentity);
    } catch {
      throw new BackupDownloadError(409, "backup_changed", "备份目录在读取期间发生变化，请刷新后重试。");
    }
    if (expectedSha256 !== undefined && sha256 !== expectedSha256) {
      throw new BackupDownloadError(409, "backup_changed", "备份文件已变化，请刷新备份列表后重试。");
    }
    let safetyBackup = false;
    try {
      const marker = await lstat(`${path}${RESTORE_SAFETY_BACKUP_SUFFIX}`);
      safetyBackup = marker.isFile() && !marker.isSymbolicLink();
    } catch (error) {
      if (!isFileSystemError(error, "ENOENT")) {
        throw new BackupDownloadError(503, "backup_unavailable", "备份文件状态暂时无法读取，请稍后重试。");
      }
    }
    return Object.freeze({
      fileName: name,
      sizeBytes: Number(afterStat.size),
      sha256,
      safetyBackup,
      handle,
    });
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
}

async function hashFileHandle(handle: FileHandle): Promise<string> {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(DOWNLOAD_HASH_CHUNK_BYTES);
  let position = 0;
  for (;;) {
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
    if (bytesRead === 0) break;
    hash.update(buffer.subarray(0, bytesRead));
    position += bytesRead;
  }
  return hash.digest("hex");
}
