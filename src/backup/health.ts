import { DEFAULT_BACKUP_INTERVAL_SECONDS } from "../settings/model.ts";
import { fileIdentity } from "./catalog.ts";
import { Worker } from "node:worker_threads";
import type { verifyBackupRestoreReadiness } from "../database/maintenance.ts";
import { LOCAL_BACKUP_NAME_PATTERN, parseBackupFilenameTimestamp } from "./repository.ts";
import { isFileSystemError, sha256FileStream } from "../infrastructure/storage/fs.ts";
import { lstat } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import {
  inspectBackupHealth,
  verifiedBackupIdentity,
  readBackupStateForRestore,
  type BackupHealth,
} from "./runner.ts";
import { readBackupPolicy } from "./policy.ts";

/** Status metadata is refreshed independently of the full content check. */
export const DEFAULT_BACKUP_HEALTH_CACHE_TTL_MILLISECONDS = 5_000;
export const BACKUP_CONTENT_VERIFICATION_INTERVAL_MILLISECONDS = 60 * 60 * 1_000;

const MAX_CACHE_TTL_MILLISECONDS = 60_000;
const STREAM_HIGH_WATER_MARK_BYTES = 256 * 1_024;

export interface AsyncBackupHealthConfig {
  readonly backupDirectory: string;
  readonly dataDirectory?: string | undefined;
  readonly masterKey?: Uint8Array | undefined;
  readonly intervalMilliseconds?: number | undefined;
  readonly keepCount?: number | undefined;
}

export interface AsyncBackupHealthProviderOptions {
  /** Cache duration. The production default is five seconds. */
  readonly cacheTtlMilliseconds?: number | undefined;
  /** Injectable clock for deterministic tests and callers with a shared clock. */
  readonly clock?: (() => number) | undefined;
}

export type AsyncBackupHealthProvider = (() => Promise<BackupHealth>) & {
  /** Discard a cached snapshot and force the next call to inspect immediately. */
  readonly invalidate: () => void;
  /** Check content on startup and then hourly, independently of HTTP requests. */
  readonly start: (onError: (error: unknown) => void) => void;
  readonly stop: () => Promise<void>;
};

type FileIdentity = string;

interface CachedHealth {
  readonly value: BackupHealth;
  readonly observedAt: number;
  readonly expiresAt: number;
}

interface ContentVerification {
  readonly path: string;
  readonly expectedSha256: string;
  readonly expectedSchemaVersion: number | null;
  readonly expectedInstanceId: string | null;
  readonly identity: FileIdentity;
  readonly checkedAt: number;
  readonly valid: boolean;
}

interface InspectedHealth {
  readonly health: BackupHealth;
  readonly verification: ContentVerification | null;
}

interface ContentCheck {
  readonly path: string;
  readonly expectedSha256: string;
  readonly expectedSchemaVersion: number | null;
  readonly expectedInstanceId: string | null;
  readonly identity: FileIdentity;
  readonly promise: Promise<ContentVerification | null>;
}

type VerifyContent = (
  path: string,
  expectedSha256: string,
  expectedSchemaVersion: number | null,
  expectedInstanceId: string | null,
  before: FileIdentity,
) => Promise<ContentVerification | null>;

/**
 * Creates the provider used by the HTTP status endpoint.
 *
 * Unchanged files reuse their content check for one hour. New files and
 * changed file identities are checked on the next metadata refresh.
 * Concurrent callers share one probe.
 */
export function createAsyncBackupHealthProvider(
  config: AsyncBackupHealthConfig,
  options: AsyncBackupHealthProviderOptions = {},
): AsyncBackupHealthProvider {
  const cacheTtlMilliseconds = validateCacheTtl(
    options.cacheTtlMilliseconds ?? DEFAULT_BACKUP_HEALTH_CACHE_TTL_MILLISECONDS,
  );
  const clock = options.clock ?? Date.now;
  let cached: CachedHealth | null = null;
  let verification: ContentVerification | null = null;
  let inFlight: Promise<BackupHealth> | null = null;
  let contentCheck: ContentCheck | null = null;
  let periodicCheck: Promise<void> | null = null;
  let timer: NodeJS.Timeout | null = null;
  let running = false;
  let generation = 0;

  const verifyRestoreReadiness =
    config.masterKey !== undefined || config.dataDirectory !== undefined;

  const verifyContent: VerifyContent = (
    path,
    expectedSha256,
    expectedSchemaVersion,
    expectedInstanceId,
    before,
  ) => {
    if (
      contentCheck !== null &&
      contentCheck.path === path &&
      contentCheck.expectedSha256 === expectedSha256 &&
      contentCheck.expectedSchemaVersion === expectedSchemaVersion &&
      contentCheck.expectedInstanceId === expectedInstanceId &&
      contentCheck.identity === before
    ) {
      return contentCheck.promise;
    }
    const promise = hashBackupContent(
      path,
      expectedSha256,
      expectedSchemaVersion,
      expectedInstanceId,
      before,
      clock,
      verifyRestoreReadiness,
      config.masterKey,
    ).finally(() => {
      if (contentCheck?.promise === promise) contentCheck = null;
    });
    contentCheck = {
      path,
      expectedSha256,
      expectedSchemaVersion,
      expectedInstanceId,
      identity: before,
      promise,
    };
    return promise;
  };

  const provider = (() => {
    if (inFlight !== null) return inFlight;
    let now: number;
    try {
      now = clock();
    } catch (error) {
      return Promise.reject(error);
    }
    if (!Number.isSafeInteger(now) || now < 0) {
      return Promise.reject(new RangeError("backup health clock is invalid"));
    }
    if (cached !== null && now >= cached.observedAt && now < cached.expiresAt) {
      return Promise.resolve(cached.value);
    }
    const probeGeneration = generation;
    const fallback = cached;

    // Starting from a microtask means a caller never performs even the small
    // metadata read while constructing the HTTP response synchronously.
    const pending = Promise.resolve()
      .then(async () => {
        const inspected = await inspectAndVerify(config, now, verification, verifyContent, running);
        if (generation === probeGeneration) verification = inspected.verification;
        return inspected.health;
      })
      .catch((error: unknown) => {
        if (fallback === null) throw error;
        return degradedSnapshot(fallback.value, now);
      })
      .then((value) => {
        if (generation === probeGeneration) {
          cached = {
            value,
            observedAt: now,
            expiresAt: cacheExpiry(value, now, cacheTtlMilliseconds),
          };
        }
        return value;
      })
      .finally(() => {
        if (inFlight === pending) inFlight = null;
      });
    inFlight = pending;
    return pending;
  }) as AsyncBackupHealthProvider;

  Object.defineProperty(provider, "invalidate", {
    configurable: false,
    enumerable: false,
    value: () => {
      generation += 1;
      cached = null;
      verification = null;
      inFlight = null;
    },
    writable: false,
  });
  Object.defineProperty(provider, "start", {
    value: (onError: (error: unknown) => void) => {
      if (running) return;
      running = true;
      const check = () => {
        timer = null;
        const probeGeneration = generation;
        periodicCheck = Promise.resolve()
          .then(() => inspectAndVerify(config, clock(), null, verifyContent, false))
          .then((inspected) => {
            if (generation !== probeGeneration) return;
            generation += 1;
            verification = inspected.verification;
            cached = null;
            inFlight = null;
          })
          .catch((error: unknown) => {
            if (generation === probeGeneration) {
              generation += 1;
              verification = null;
              cached = null;
              inFlight = null;
            }
            onError(error);
          })
          .finally(() => {
            periodicCheck = null;
            if (running) {
              timer = setTimeout(check, BACKUP_CONTENT_VERIFICATION_INTERVAL_MILLISECONDS);
              timer.unref();
            }
          });
      };
      check();
    },
  });
  Object.defineProperty(provider, "stop", {
    value: async () => {
      running = false;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      await periodicCheck;
    },
  });
  return provider;
}

async function inspectAndVerify(
  config: AsyncBackupHealthConfig,
  now: number,
  previousVerification: ContentVerification | null,
  verifyContent: VerifyContent,
  reuseUntilScheduledCheck: boolean,
): Promise<InspectedHealth> {
  let policy: ReturnType<typeof readBackupPolicy> | null = null;
  if (config.dataDirectory !== undefined) {
    try {
      policy = readBackupPolicy(config.dataDirectory);
    } catch {
      policy = null;
    }
  }
  const metadata = inspectBackupHealth({
    ...config,
    intervalMilliseconds: config.intervalMilliseconds ?? DEFAULT_BACKUP_INTERVAL_SECONDS * 1_000,
    ...(policy ?? {}),
  }, now);
  if (
    !metadata.backup_available ||
    metadata.backup_name === null ||
    metadata.backup_sha256 === null ||
    metadata.backup_size_bytes === null
  ) {
    return { health: metadata, verification: null };
  }

  const path = safeBackupPath(config.backupDirectory, metadata.backup_name);
  if (path === null) return { health: markUnavailable(metadata), verification: null };
  const verification = await verifyBackupDigest(
    path,
    metadata.backup_size_bytes,
    metadata.backup_sha256,
    metadata.schema_version,
    metadata.instance_id,
    previousVerification,
    now,
    verifyContent,
    reuseUntilScheduledCheck,
  );
  return {
    health: verification?.valid
      ? { ...metadata, content_verified_at: verification.checkedAt, [verifiedBackupIdentity]: verification.identity }
      : markUnavailable(metadata),
    verification,
  };
}

function safeBackupPath(directoryInput: string, name: string): string | null {
  const directory = resolve(directoryInput);
  const path = resolve(directory, name);
  return basename(name) === name && dirname(path) === directory ? path : null;
}

async function verifyBackupDigest(
  path: string,
  expectedSize: number,
  expectedSha256: string,
  expectedSchemaVersion: number | null,
  expectedInstanceId: string | null,
  previous: ContentVerification | null,
  now: number,
  verifyContent: VerifyContent,
  reuseUntilScheduledCheck: boolean,
): Promise<ContentVerification | null> {
  try {
    const before = await inspectFile(path, expectedSize);
    if (
      previous !== null &&
      previous.path === path &&
      previous.expectedSha256 === expectedSha256 &&
      previous.expectedSchemaVersion === expectedSchemaVersion &&
      previous.expectedInstanceId === expectedInstanceId &&
      previous.identity === before &&
      now >= previous.checkedAt &&
      (reuseUntilScheduledCheck ||
        now - previous.checkedAt < BACKUP_CONTENT_VERIFICATION_INTERVAL_MILLISECONDS)
    ) {
      return previous;
    }
    return await verifyContent(path, expectedSha256, expectedSchemaVersion, expectedInstanceId, before);
  } catch {
    return null;
  }
}

async function hashBackupContent(
  path: string,
  expectedSha256: string,
  expectedSchemaVersion: number | null,
  expectedInstanceId: string | null,
  before: FileIdentity,
  clock: () => number,
  verifyRestoreReadiness: boolean,
  masterKey: Uint8Array | undefined,
): Promise<ContentVerification | null> {
  try {
    const digest = await sha256FileStream(path, { highWaterMark: STREAM_HIGH_WATER_MARK_BYTES });
    let valid = digest === expectedSha256;
    if (valid && verifyRestoreReadiness) {
      try {
        await verifyInWorker(path, {
          now: clock(),
          expectedSchemaVersion,
          expectedInstanceId,
          masterKey,
        });
      } catch {
        valid = false;
      }
    }
    const after = await inspectFile(path);
    if (before !== after) return null;
    return {
      path,
      expectedSha256,
      expectedSchemaVersion,
      expectedInstanceId,
      identity: after,
      checkedAt: clock(),
      valid,
    };
  } catch {
    return null;
  }
}

function verifyInWorker(path: string, options: Parameters<typeof verifyBackupRestoreReadiness>[1]) {
  return new Promise<void>((resolve, reject) => {
    const source = import.meta.url.endsWith(".ts");
    const worker = new Worker(new URL(source ? "./verification-worker.ts" : "./verification-worker.js", import.meta.url), {
      workerData: { path, options },
      execArgv: source ? ["--experimental-strip-types"] : [],
    });
    let verified = false;
    worker.once("message", (result) => { verified = result === true; });
    worker.once("error", reject);
    worker.once("exit", (code) => {
      if (code === 0 && verified) resolve();
      else reject(new Error("备份内容核验未完成。"));
    });
  });
}

/** Online preflight. The exclusive restore checks the selected name and digest again. */
export async function preflightRestore(
  directory: string, name: string, digest: string, instanceId: string, masterKey: Uint8Array,
  options: { rebuildState: boolean } = { rebuildState: false },
): Promise<void> {
  const path = safeBackupPath(directory, name);
  const stamp = LOCAL_BACKUP_NAME_PATTERN.exec(name)?.[1];
  const created = stamp && parseBackupFilenameTimestamp(stamp);
  if (!path || !created || Date.parse(created) > Date.now()) throw new Error("备份文件名或时间无效。");
  const state = readBackupStateForRestore(directory, options.rebuildState);
  if (state?.instanceId && state.instanceId !== instanceId) {
    throw new Error("备份目录与当前实例不匹配，已取消恢复。");
  }
  const before = await inspectFile(path);
  const check = await hashBackupContent(path, digest, null, instanceId, before, Date.now, true, masterKey);
  if (!check?.valid) throw new Error("恢复预检未通过，未暂停服务。请核对备份内容、版本、实例和部署主密钥。");
}

async function inspectFile(path: string, expectedSize?: number): Promise<FileIdentity> {
  const stat = await lstat(path, { bigint: true });
  if (
    stat.isSymbolicLink() ||
    !stat.isFile() ||
    stat.nlink !== 1n ||
    stat.size < 1n ||
    (expectedSize !== undefined && stat.size !== BigInt(expectedSize)) ||
    (process.platform !== "win32" && (stat.mode & 0o077n) !== 0n)
  ) {
    throw new Error("backup must be a private ordinary file with one link");
  }
  for (const suffix of ["-wal", "-shm", "-journal"] as const) {
    try {
      await lstat(`${path}${suffix}`, { bigint: true });
      throw new Error(`backup is not self-contained because ${suffix} exists`);
    } catch (error) {
      if (!isFileSystemError(error, "ENOENT")) throw error;
    }
  }
  return fileIdentity(stat);
}

function markUnavailable(health: BackupHealth): BackupHealth {
  return Object.freeze({
    ...health,
    ok: false,
    status: "unhealthy" as const,
    backup_available: false,
    content_verified_at: null,
  });
}

function degradedSnapshot(health: BackupHealth, now: number): BackupHealth {
  return Object.freeze({
    ...health,
    ok: false,
    status: "unhealthy" as const,
    last_error_at: now,
    last_error_stage: "state" as const,
    backup_available: false,
    content_verified_at: null,
  });
}

function cacheExpiry(health: BackupHealth, observedAt: number, ttl: number): number {
  let expiresAt = observedAt + ttl;
  if (!Number.isSafeInteger(expiresAt)) expiresAt = Number.MAX_SAFE_INTEGER;
  if (
    health.ok &&
    health.last_success_at !== null &&
    health.maximum_age_milliseconds !== null
  ) {
    const freshnessExpiry = health.last_success_at + health.maximum_age_milliseconds + 1;
    if (Number.isSafeInteger(freshnessExpiry)) expiresAt = Math.min(expiresAt, freshnessExpiry);
  }
  return Math.max(observedAt, expiresAt);
}

function validateCacheTtl(value: number): number {
  if (
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > MAX_CACHE_TTL_MILLISECONDS
  ) {
    throw new RangeError(
      `backup health cache TTL must be an integer from 0 to ${MAX_CACHE_TTL_MILLISECONDS} milliseconds`,
    );
  }
  return value;
}
