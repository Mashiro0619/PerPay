import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  createReadStream,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

import { hardenExistingPrivateFile, PRIVATE_FILE_MODE } from "./permissions.ts";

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

export function atomicWriteFileSync(
  targetPath: string,
  content: string | Uint8Array,
  prefix = ".tmp",
): void {
  const directory = dirname(targetPath);
  const temporaryPath = join(directory, `${prefix}-${randomUUID()}.tmp`);
  const payload = typeof content === "string" ? Buffer.from(content, "utf8") : content;
  const fd = openSync(temporaryPath, "wx", PRIVATE_FILE_MODE);
  try {
    let written = 0;
    while (written < payload.length) {
      written += writeSync(fd, payload, written, payload.length - written);
    }
    fsyncSync(fd);
  } catch (error) {
    rmSync(temporaryPath, { force: true });
    throw error;
  } finally {
    closeSync(fd);
  }
  try {
    hardenExistingPrivateFile(temporaryPath);
    renameSync(temporaryPath, targetPath);
    syncDirectory(directory);
  } catch (error) {
    rmSync(temporaryPath, { force: true });
    throw error;
  }
}

const MASTER_KEY_HEX_PATTERN = /^[0-9a-fA-F]{64}$/u;

export function loadMasterKeyFromEnvOrFile(
  environment: NodeJS.ProcessEnv,
  options: {
    readonly errorPrefix: string;
    readonly missingMessage: string;
  },
): Buffer {
  const configured = environment.PERPAY_MASTER_KEY?.trim();
  if (configured !== undefined && configured.length > 0) {
    if (!MASTER_KEY_HEX_PATTERN.test(configured)) {
      throw new Error(
        `${options.errorPrefix}: PERPAY_MASTER_KEY must contain 64 hexadecimal characters`,
      );
    }
    return Buffer.from(configured, "hex");
  }
  const secretsDirectory = environment.PERPAY_SECRETS_DIR?.trim();
  if (secretsDirectory === undefined || secretsDirectory.length === 0) {
    throw new Error(options.missingMessage);
  }
  const path = resolve(secretsDirectory, "master-key");
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    if (isFileSystemError(error, "ENOENT")) {
      throw new Error(`${options.errorPrefix}: secrets/master-key is missing`, { cause: error });
    }
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) {
    throw new Error(`${options.errorPrefix}: secrets/master-key must be a private ordinary file`);
  }
  const value = readFileSync(path, "utf8").trim();
  if (!MASTER_KEY_HEX_PATTERN.test(value)) {
    throw new Error(
      `${options.errorPrefix}: secrets/master-key must contain 64 hexadecimal characters`,
    );
  }
  return Buffer.from(value, "hex");
}
