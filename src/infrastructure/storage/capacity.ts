import { lstatSync, statfsSync } from "node:fs";
import { dirname, resolve } from "node:path";

export const MINIMUM_RUNTIME_FREE_BYTES = 64n * 1024n * 1024n;
export const BACKUP_WRITE_RESERVE_BYTES = 16n * 1024n * 1024n;

export interface StorageHeadroom {
  readonly availableBytes: bigint;
  readonly requiredBytes: bigint;
  readonly sufficient: boolean;
}

export class StorageCapacityError extends Error {
  readonly availableBytes: bigint;
  readonly requiredBytes: bigint;

  constructor(availableBytes: bigint, requiredBytes: bigint) {
    super(
      `insufficient storage headroom: ${availableBytes} bytes available, ` +
      `${requiredBytes} bytes required`,
    );
    this.name = "StorageCapacityError";
    this.availableBytes = availableBytes;
    this.requiredBytes = requiredBytes;
  }
}
const fileLabels = {
  "": "database",
  "-wal": "database WAL",
  "-journal": "database rollback journal",
};

/** The main file must exist. Only absent SQLite sidecars count as zero bytes. */
export function sqliteFileSize(path: string, suffix: keyof typeof fileLabels, invalidFile?: string): bigint {
  const stats = lstatSync(path + suffix, { bigint: true, throwIfNoEntry: suffix === "" });
  if (!stats) return 0n;
  if (!stats.isFile() || stats.isSymbolicLink() || stats.nlink !== 1n || stats.size < 0n) {
    throw new Error(invalidFile ?? `${fileLabels[suffix]} must be an ordinary file with one link`);
  }
  return stats.size;
}

export function databaseStorageFootprintBytes(databasePath: string): bigint {
  const path = resolve(databasePath);
  return sqliteFileSize(path, "") + sqliteFileSize(path, "-wal") + sqliteFileSize(path, "-journal");
}

export function inspectDatabaseStorageHeadroom(databasePath: string): StorageHeadroom {
  const path = resolve(databasePath);
  // Keep file and sidecar validation separate from the space needed for ongoing writes.
  databaseStorageFootprintBytes(path);
  return inspectStorageHeadroom(dirname(path), MINIMUM_RUNTIME_FREE_BYTES);
}

export function assertBackupStorageHeadroom(sourcePath: string, targetDirectory: string): void {
  const sourceBytes = databaseStorageFootprintBytes(sourcePath);
  const headroom = inspectStorageHeadroom(
    targetDirectory,
    sourceBytes + BACKUP_WRITE_RESERVE_BYTES,
  );
  if (!headroom.sufficient) {
    throw new StorageCapacityError(headroom.availableBytes, headroom.requiredBytes);
  }
}

export function inspectStorageHeadroom(path: string, requiredBytes: bigint): StorageHeadroom {
  if (requiredBytes < 0n) throw new RangeError("required storage must not be negative");
  const stats = statfsSync(resolve(path), { bigint: true });
  if (stats.bsize <= 0n || stats.bavail < 0n) {
    throw new Error("filesystem capacity information is invalid");
  }
  const availableBytes = stats.bsize * stats.bavail;
  return Object.freeze({
    availableBytes,
    requiredBytes,
    sufficient: availableBytes >= requiredBytes,
  });
}
