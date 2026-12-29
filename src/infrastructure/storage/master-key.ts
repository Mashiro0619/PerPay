// SPDX-License-Identifier: MIT
import { randomBytes, randomUUID } from "node:crypto";
import {
  chmodSync, closeSync, existsSync, fchmodSync, fsyncSync, linkSync, lstatSync,
  mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync,
} from "node:fs";
import { resolve } from "node:path";

import { isFileSystemError, syncDirectory } from "./fs.ts";

export const MASTER_KEY_BYTES = 32;
export const MASTER_KEY_HEX_PATTERN = /^[0-9a-fA-F]{64}$/;

interface ReadOnlyKeySource {
  readonly errorPrefix: string;
  readonly missingMessage: string;
}

// Only server startup may create files or repair permissions.
function readKeyFile(path: string, source: "startup" | ReadOnlyKeySource): Buffer {
  const label = source === "startup"
    ? "configuration validation failed: master-key"
    : `${source.errorPrefix}: secrets/master-key`;
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    if (source !== "startup" && isFileSystemError(error, "ENOENT")) {
      throw new Error(`${label} is missing`, { cause: error });
    }
    throw error;
  }
  if (source === "startup" && stat.isFile() && stat.nlink === 2) {
    // A concurrent startup may still be unlinking its staging name. Wait once
    // before opening the database, and still require a single private file.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    stat = lstatSync(path);
  }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) {
    throw new Error(`${label} must be a private ordinary file`);
  }
  if (source === "startup" && process.platform !== "win32" && (stat.mode & 0o077) !== 0) {
    chmodSync(path, 0o600);
  }
  const value = readFileSync(path, "utf8").trim();
  if (!MASTER_KEY_HEX_PATTERN.test(value)) {
    const file = source === "startup" ? `${label} file` : label;
    throw new Error(`${file} must contain 64 hexadecimal characters`);
  }
  return Buffer.from(value, "hex");
}

export function loadMasterKeyFromEnvOrFile(environment: NodeJS.ProcessEnv, options: ReadOnlyKeySource): Buffer {
  const configured = environment.PERPAY_MASTER_KEY?.trim();
  if (configured) {
    if (!MASTER_KEY_HEX_PATTERN.test(configured)) {
      throw new Error(`${options.errorPrefix}: PERPAY_MASTER_KEY must contain 64 hexadecimal characters`);
    }
    return Buffer.from(configured, "hex");
  }
  const directory = environment.PERPAY_SECRETS_DIR?.trim();
  if (!directory) throw new Error(options.missingMessage);
  return readKeyFile(resolve(directory, "master-key"), options);
}

export function loadOrCreateMasterKey(directory: string, databasePath: string): Buffer {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") chmodSync(directory, 0o700);
  const path = resolve(directory, "master-key");
  const hasData = existsSync(databasePath) && lstatSync(databasePath).size > 0;
  if (existsSync(path)) return readKeyFile(path, "startup");
  if (hasData) {
    throw new Error("configuration validation failed: master-key is missing for an existing database");
  }

  const temporary = `${path}.${randomUUID()}.tmp`;
  const handle = openSync(temporary, "wx", 0o600);
  try {
    try {
      writeFileSync(handle, randomBytes(MASTER_KEY_BYTES).toString("hex") + "\n");
      if (process.platform !== "win32") {
        fchmodSync(handle, 0o600);
        fsyncSync(handle);
      }
    } finally {
      closeSync(handle);
    }
    // Publish without replacing another process's key.
    try {
      linkSync(temporary, path);
    } catch (error) {
      if (!isFileSystemError(error, "EEXIST")) throw error;
    }
  } finally {
    unlinkSync(temporary);
  }
  syncDirectory(directory);
  return readKeyFile(path, "startup");
}
