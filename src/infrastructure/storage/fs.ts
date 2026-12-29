import { createHash } from "node:crypto";
import {
  closeSync,
  createReadStream,
  fsyncSync,
  openSync,
  readSync,
  rmSync,
} from "node:fs";

export function isFileSystemError(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

export function syncDirectory(directory: string): void {
  try {
    const handle = openSync(directory, "r");
    try {
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
  } catch (error) {
    if (
      process.platform === "win32" &&
      (isFileSystemError(error, "EACCES") ||
        isFileSystemError(error, "EBADF") ||
        isFileSystemError(error, "EINVAL") ||
        isFileSystemError(error, "EPERM"))
    ) {
      return;
    }
    throw error;
  }
}

export function syncFile(path: string): void {
  const fd = openSync(path, "r+");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function sha256FileSync(path: string, chunkSize = 1_048_576): string {
  const fd = openSync(path, "r");
  const buffer = Buffer.allocUnsafe(chunkSize);
  const hash = createHash("sha256");
  try {
    let bytesRead: number;
    while ((bytesRead = readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytesRead));
    }
    return hash.digest("hex");
  } finally {
    closeSync(fd);
  }
}

export async function sha256FileStream(
  path: string,
  options: { readonly signal?: AbortSignal | undefined; readonly highWaterMark?: number | undefined } = {},
): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, {
    signal: options.signal,
    ...(options.highWaterMark !== undefined ? { highWaterMark: options.highWaterMark } : {}),
  })) {
    options.signal?.throwIfAborted();
    hash.update(chunk);
  }
  return hash.digest("hex");
}

export function removeSqliteSidecars(path: string): void {
  rmSync(`${path}-wal`, { force: true });
  rmSync(`${path}-shm`, { force: true });
  rmSync(`${path}-journal`, { force: true });
}

export function removeSqliteArtifacts(path: string): void {
  rmSync(path, { force: true });
  removeSqliteSidecars(path);
}
