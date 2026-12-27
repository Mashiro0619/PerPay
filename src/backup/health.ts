import { DEFAULT_BACKUP_INTERVAL_SECONDS } from "../settings/model.ts";
import type { BackupConfig } from "./config.ts";
import { Worker } from "node:worker_threads";
import { verifyBackupRestoreReadiness, type RestoreRequirements } from "./inspection.ts";
import {
  findSqliteSidecar,
  LOCAL_BACKUP_NAME_PATTERN,
  parseBackupFilenameTimestamp,
  privateBackupIdentity,
  safeBackupPath,
} from "./files.ts";
import { sha256FileStream } from "../infrastructure/storage/fs.ts";
import { lstat } from "node:fs/promises";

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

interface CachedHealth {
  readonly value: BackupHealth;
  readonly observedAt: number;
  readonly expiresAt: number;
}

interface VerificationTarget {
  readonly path: string;
  readonly expectedSha256: string;
  readonly expectedSchemaVersion: number | null;
  readonly expectedInstanceId: string | null;
  readonly identity: string;
}

interface ContentVerification extends VerificationTarget {
  readonly checkedAt: number;
  readonly valid: boolean;
}

interface InspectedHealth {
  readonly health: BackupHealth;
  readonly verification: ContentVerification | null;
}

type VerifyContent = (target: VerificationTarget) => Promise<ContentVerification | null>;

function sameTarget(left: VerificationTarget, right: VerificationTarget): boolean {
  return left.path === right.path && left.identity === right.identity &&
    left.expectedSha256 === right.expectedSha256 &&
    left.expectedSchemaVersion === right.expectedSchemaVersion &&
    left.expectedInstanceId === right.expectedInstanceId;
}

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
  let contentCheck: { target: VerificationTarget; promise: ReturnType<VerifyContent> } | null = null;
  let periodicCheck: Promise<void> | null = null;
  let timer: NodeJS.Timeout | null = null;
  let running = false;
  let generation = 0;

  const verify = config.masterKey !== undefined || config.dataDirectory !== undefined ? verifyInWorker : undefined;
  const verifyContent: VerifyContent = target => {
    if (contentCheck && sameTarget(contentCheck.target, target)) return contentCheck.promise;
    const promise = hashBackupContent(target, clock, verify, config.masterKey).finally(() => {
      if (contentCheck?.promise === promise) contentCheck = null;
    });
    contentCheck = { target, promise };
    return promise;
  };

  function reset(next: ContentVerification | null) {
    generation++;
    cached = null;
    verification = next;
    inFlight = null;
  }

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

  Object.defineProperty(provider, "invalidate", { value: () => reset(null) });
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
            if (generation === probeGeneration) reset(inspected.verification);
          })
          .catch((error: unknown) => {
            if (generation === probeGeneration) reset(null);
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
  return verifyHealth(config.backupDirectory, metadata, now, verifyContent, previousVerification, reuseUntilScheduledCheck);
}

/** CLI health performs a fresh check in this process, without an HTTP cache or worker. */
export async function checkCliHealth(config: BackupConfig, now: number): Promise<BackupHealth> {
  const metadata = inspectBackupHealth(config, now);
  const checked = await verifyHealth(config.backupDirectory, metadata, now, target =>
    hashBackupContent(target, Date.now, (path, options) => verifyBackupRestoreReadiness(path, { ...options, now })),
  );
  return checked.health;
}

async function verifyHealth(
  directory: string,
  metadata: BackupHealth,
  now: number,
  verifyContent: VerifyContent,
  previous: ContentVerification | null = null,
  reuseUntilScheduledCheck = false,
): Promise<InspectedHealth> {
  const { backup_name, backup_size_bytes, backup_sha256 } = metadata;
  if (!metadata.backup_available || backup_name === null || backup_sha256 === null || backup_size_bytes === null) {
    return { health: metadata, verification: null };
  }
  let verification: ContentVerification | null = null;
  const path = safeBackupPath(directory, backup_name);
  if (path) {
    try {
      const target = {
        path,
        identity: await inspectFile(path, backup_size_bytes),
        expectedSha256: backup_sha256,
        expectedSchemaVersion: metadata.schema_version,
        expectedInstanceId: metadata.instance_id,
      };
      const reusable = previous && sameTarget(previous, target) && now >= previous.checkedAt &&
        (reuseUntilScheduledCheck || now - previous.checkedAt < BACKUP_CONTENT_VERIFICATION_INTERVAL_MILLISECONDS);
      verification = reusable ? previous : await verifyContent(target);
    } catch {
      // Missing or unsafe files cannot inherit a previous verification.
    }
  }
  return {
    health: verification?.valid
      ? { ...metadata, content_verified_at: verification.checkedAt, [verifiedBackupIdentity]: verification.identity }
      : markUnavailable(metadata),
    verification,
  };
}

async function hashBackupContent(
  target: VerificationTarget,
  clock: () => number,
  verify?: (path: string, options: RestoreRequirements) => Promise<void> | void,
  masterKey?: Uint8Array,
): Promise<ContentVerification | null> {
  const { path, expectedSha256, expectedSchemaVersion, expectedInstanceId, identity } = target;
  try {
    const digest = await sha256FileStream(path, { highWaterMark: STREAM_HIGH_WATER_MARK_BYTES });
    let valid = digest === expectedSha256;
    if (valid && verify) {
      try {
        await verify(path, { now: clock(), expectedSchemaVersion, expectedInstanceId, identity, masterKey });
      } catch {
        valid = false;
      }
    }
    if (await inspectFile(path) !== identity) return null;
    return { ...target, checkedAt: clock(), valid };
  } catch {
    return null;
  }
}

function verifyInWorker(path: string, options: RestoreRequirements) {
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
  const check = await hashBackupContent({
    path,
    identity: await inspectFile(path),
    expectedSha256: digest,
    expectedSchemaVersion: null,
    expectedInstanceId: instanceId,
  }, Date.now, verifyInWorker, masterKey);
  if (!check?.valid) throw new Error("恢复预检未通过，未暂停服务。请核对备份内容、版本、实例和部署主密钥。");
}

async function inspectFile(path: string, expectedSize?: number): Promise<string> {
  const identity = privateBackupIdentity(await lstat(path, { bigint: true }), expectedSize);
  const sidecar = await findSqliteSidecar(path);
  if (sidecar) throw new Error(`backup is not self-contained because ${sidecar} exists`);
  return identity;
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
