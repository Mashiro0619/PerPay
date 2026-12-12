import { randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileIdentity } from "./catalog.ts";
import { readDatabaseMetadata, type SourceStatus } from "./metadata.ts";
import { pathToFileURL } from "node:url";
import { z } from "zod";

import {
  loadBackupConfig,
  loadBackupRestoreMasterKey,
  type BackupConfig,
} from "./config.ts";
import { readBackupPolicy } from "./policy.ts";
import { backupErrorDetails } from "./error-details.ts";
import {
  BACKUP_CYCLE_TIMEOUT_MILLISECONDS,
  acquireBackupLock,
  clearStaleBackupLock,
  inspectBackupLock,
} from "./lock.ts";
import {
  createLocalBackup,
  deleteLocalBackupArtifact,
  hasInterruptedBackupFiles,
  hasPublishedBackupFiles,
  inspectLocalBackup,
  listLocalBackupArtifacts,
  LOCAL_BACKUP_NAME_PATTERN,
  listLocalBackups,
  parseBackupFilenameTimestamp,
  pruneLocalBackups,
  preserveRestoreSafetyBackup,
  recoverInterruptedBackupFiles,
  restoreLocalBackup,
  type CreateLocalBackupOptions,
  type LocalBackup,
  type LocalBackupArtifact,
  type LocalBackupRetentionResult,
} from "./repository.ts";
import { isFileSystemError, sha256FileStream, syncDirectory } from "../infrastructure/storage/fs.ts";
import { inspectFileLock } from "../infrastructure/storage/file-lock.ts";
import {
  artifactLogTarget,
  clearStalePublicationLock,
  emitMaintenanceLog,
  inspectPublicationLock,
  lockLogTarget,
  publicationLockPath,
  verifyBackupRestoreReadiness,
  type MaintenanceLogTarget,
} from "../database/maintenance.ts";
import { DATABASE_MAINTENANCE_LOCK_STALE_MILLISECONDS } from "../database/maintenance-lock.ts";
import type { MaintenanceRequest, MaintenanceResult } from "../maintenance/model.ts";
import { DATABASE_COMPATIBILITY } from "../version.ts";
import {
  ensurePrivateDirectory,
  hardenExistingPrivateFile,
  hardenProcessFileCreation,
} from "../infrastructure/storage/permissions.ts";

const BACKUP_STATE_VERSION = 2;
const RETRY_DELAY_MILLISECONDS = 5 * 60 * 1_000;
const POLICY_REFRESH_MILLISECONDS = 30_000;
const RESTORE_CONFIRMATION_ARGUMENT = "--confirm-replace-current-database";
const REBUILD_STATE_ARGUMENT = "--rebuild-state";
const QUARANTINE_UNREADABLE_ARGUMENT = "--quarantine-unreadable-current";
const CLEAR_LOCK_CONFIRMATION_ARGUMENT = "--confirm-no-backup-process";
const CLEAR_PUBLICATION_LOCK_CONFIRMATION_ARGUMENT = "--confirm-no-maintenance-process";
const FORCE_UNREADABLE_LOCK_ARGUMENT = "--force-unreadable-lock";
const INSTANCE_ID_PATTERN = /^[0-9a-f]{32}$/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const nullableNonnegativeInt = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable();
const backupStateSchema = z.object({
  version: z.literal(BACKUP_STATE_VERSION),
  intervalMilliseconds: z.number().int().min(60 * 60 * 1_000).max(7 * 24 * 60 * 60 * 1_000).nullable(),
  keepCount: z.number().int().min(1).max(365).nullable(),
  lastAttemptAt: nullableNonnegativeInt,
  lastSuccessAt: nullableNonnegativeInt,
  lastErrorAt: nullableNonnegativeInt,
  lastErrorStage: z.enum(["state", "database_backup", "verification", "retention", "restore", "unknown"]).nullable(),
  backupName: z.string().max(255).regex(LOCAL_BACKUP_NAME_PATTERN).nullable(),
  backupRequired: z.boolean(),
  backupSha256: z.string().regex(SHA256_PATTERN).nullable(),
  backupSizeBytes: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).nullable(),
  instanceId: z.string().regex(INSTANCE_ID_PATTERN).nullable(),
  schemaVersion: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).nullable(),
  retainedCount: z.number().int().min(1).max(4_096).nullable(),
}).strict().refine(
  (record) => {
    const hasBackup =
      record.backupName !== null &&
      record.backupSha256 !== null &&
      record.backupSizeBytes !== null &&
      record.instanceId !== null &&
      record.schemaVersion !== null &&
      record.retainedCount !== null;
    return (record.lastSuccessAt !== null) === hasBackup &&
      (record.lastErrorAt === null) === (record.lastErrorStage === null);
  },
);

export type BackupFailureStage =
  | "state"
  | "database_backup"
  | "verification"
  | "retention"
  | "restore"
  | "unknown";

export class BackupCycleError extends Error {
  readonly stage: BackupFailureStage;

  constructor(stage: BackupFailureStage, cause: unknown) {
    super(`backup operation failed during ${stage}`, { cause });
    this.name = "BackupCycleError";
    this.stage = stage;
  }
}

interface BackupState {
  readonly version: typeof BACKUP_STATE_VERSION;
  /** Current policy acknowledged by the backup process, independent of backup age. */
  readonly intervalMilliseconds: number | null;
  readonly keepCount: number | null;
  readonly lastAttemptAt: number | null;
  readonly lastSuccessAt: number | null;
  readonly lastErrorAt: number | null;
  readonly lastErrorStage: BackupFailureStage | null;
  readonly backupName: string | null;
  readonly backupRequired: boolean;
  readonly backupSha256: string | null;
  readonly backupSizeBytes: number | null;
  readonly instanceId: string | null;
  readonly schemaVersion: number | null;
  readonly retainedCount: number | null;
}

const emptyBackupState: BackupState = Object.freeze({
  version: BACKUP_STATE_VERSION,
  intervalMilliseconds: null,
  keepCount: null,
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastErrorAt: null,
  lastErrorStage: null,
  backupName: null,
  backupRequired: false,
  backupSha256: null,
  backupSizeBytes: null,
  instanceId: null,
  schemaVersion: null,
  retainedCount: null,
});

export interface BackupOperations {
  create(config: BackupConfig, options: CreateLocalBackupOptions): Promise<LocalBackup>;
  inspect(backupDirectory: string, backupName: string, now: number): LocalBackup;
  list(backupDirectory: string, now: number): readonly LocalBackup[];
  listArtifacts(backupDirectory: string, now: number): readonly LocalBackupArtifact[];
  deleteArtifact(
    backupDirectory: string,
    backupName: string,
    expectedSha256: string,
    protectedBackupName?: string,
  ): LocalBackupArtifact;
  prune(
    backupDirectory: string,
    keepCount: number,
    now: number,
    protectedBackupName?: string,
    expectedInstanceId?: string,
    expectedSha256?: string,
    expectedSizeBytes?: number,
  ): LocalBackupRetentionResult;
  recover(backupDirectory: string): readonly string[];
  restore(
    config: BackupConfig,
    backupName: string,
    expectedSha256: string,
    expectedInstanceId: string | undefined,
    now: number,
    quarantineUnreadableCurrent?: boolean,
    options?: {
      readonly preserveCurrentDatabase?: boolean | undefined;
      readonly onBeforePublish?: (() => void) | undefined;
    },
  ): Readonly<{
    backupName: string;
    restoredSchemaVersion: number;
    sha256: string;
    quarantinedDatabaseName: string | null;
  }>;
}

function createInitializedBackup(config: BackupConfig, options: CreateLocalBackupOptions) {
  const source = readDatabaseMetadata(join(config.dataDirectory, "perpay.sqlite3"));
  if (source.status !== "ready") throw new Error(`backup source is not ready: ${source.status}`);
  return createLocalBackup(config, options);
}

const defaultBackupOperations: BackupOperations = Object.freeze({
  create: createInitializedBackup,
  inspect: inspectLocalBackup,
  list: listLocalBackups,
  listArtifacts: listLocalBackupArtifacts,
  deleteArtifact: deleteLocalBackupArtifact,
  prune: pruneLocalBackups,
  recover: recoverInterruptedBackupFiles,
  restore: restoreLocalBackup,
});

export interface BackupCycleResult {
  readonly backup: LocalBackup;
  readonly deletedBackups: number;
  readonly recoveredTemporaryFiles: number;
  readonly verifiedAt: number;
}

// Symbol keys keep the verified filesystem identity out of JSON responses.
export const verifiedBackupIdentity = Symbol("verifiedBackupIdentity");

export interface BackupHealth {
  readonly [verifiedBackupIdentity]?: string;
  readonly source_status?: SourceStatus | "uninitialized_backup" | "first_backup_overdue";
  readonly ok: boolean;
  readonly status: "healthy" | "unhealthy";
  readonly last_attempt_at: number | null;
  readonly last_success_at: number | null;
  readonly last_error_at: number | null;
  readonly last_error_stage: BackupFailureStage | null;
  readonly backup_name: string | null;
  readonly backup_sha256: string | null;
  readonly backup_size_bytes: number | null;
  readonly content_verified_at: number | null;
  readonly instance_id: string | null;
  readonly schema_version: number | null;
  readonly interval_milliseconds: number | null;
  readonly keep_count: number | null;
  readonly retained_count: number | null;
  readonly maximum_age_milliseconds: number | null;
  readonly backup_required: boolean;
  /** True while a current backup operation owns a fresh cycle lock. */
  readonly backup_in_progress: boolean;
  readonly backup_available: boolean;
  readonly recovery_required: boolean;
  readonly clock_moved_backwards: boolean;
  readonly configuration_mismatch: boolean;
}

export async function runBackupCommand(
  arguments_: readonly string[],
  environment: NodeJS.ProcessEnv = process.env,
  operations: BackupOperations = defaultBackupOperations,
): Promise<number> {
  const command = arguments_[0] ?? "schedule";
  const action = backupCommandAction(command);
  const startedAt = Date.now();
  let target: MaintenanceLogTarget | undefined;
  try {
    const code = await executeBackupCommand(arguments_, environment, operations, value => { target = value; });
    if ((command === "health" || command === "probe") && code === 0) return code;
    emitMaintenanceLog({
      level: code === 0 ? "info" : "error",
      action,
      outcome: code === 0 ? "SUCCESS" : "FAILURE",
      duration_ms: Math.max(0, Date.now() - startedAt),
      subject_type: target?.subjectType ?? null,
      subject_id: target?.subjectId ?? null,
      details: {
        ...target?.details,
        command: action,
        exit_code: code,
        rebuild_state: arguments_.includes(REBUILD_STATE_ARGUMENT),
        quarantine_unreadable: arguments_.includes(QUARANTINE_UNREADABLE_ARGUMENT),
        force_unreadable_lock: arguments_.includes(FORCE_UNREADABLE_LOCK_ARGUMENT),
      },
    });
    return code;
  } catch (error) {
    emitMaintenanceLog({
      level: "error",
      action,
      outcome: "FAILURE",
      duration_ms: Math.max(0, Date.now() - startedAt),
      subject_type: target?.subjectType ?? null,
      subject_id: target?.subjectId ?? null,
      details: {
        ...target?.details,
        command: action,
        stage: error instanceof BackupCycleError ? error.stage : "unknown",
      },
    });
    throw error;
  }
}

async function executeBackupCommand(
  arguments_: readonly string[], environment: NodeJS.ProcessEnv, operations: BackupOperations,
  setTarget: (target: MaintenanceLogTarget) => void,
): Promise<number> {
  hardenProcessFileCreation();
  const command = arguments_[0] ?? "schedule";

  // Publication locks live on the backup volume so they remain recoverable
  // even when the active data volume is missing or damaged.  Keep these
  // operator commands independent from runtime policy and master-key loading.
  if (command === "inspect-publication-lock" && arguments_.length === 1) {
    const backupDirectory = resolveBackupDirectoryForLock(environment);
    const inspection = inspectPublicationLock(backupDirectory, Date.now());
    process.stdout.write(`${JSON.stringify({
      status: inspection.status,
      record: inspection.record,
      age_milliseconds: inspection.ageMilliseconds,
      cleanup_eligible: inspection.cleanupEligible,
    })}\n`);
    return 0;
  }
  if (
    command === "clear-stale-publication-lock" &&
    arguments_.length === 3 &&
    arguments_[1] === FORCE_UNREADABLE_LOCK_ARGUMENT &&
    arguments_[2] === CLEAR_PUBLICATION_LOCK_CONFIRMATION_ARGUMENT
  ) {
    const result = clearStalePublicationLock({
      backupDirectory: resolveBackupDirectoryForLock(environment),
      confirmNoMaintenanceProcess: true,
      forceUnreadableLock: true,
      now: Date.now(),
    });
    setTarget(lockLogTarget("publication", result));
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return 0;
  }
  if (
    command === "clear-stale-publication-lock" &&
    arguments_.length === 3 &&
    arguments_[1] !== undefined &&
    arguments_[2] === CLEAR_PUBLICATION_LOCK_CONFIRMATION_ARGUMENT
  ) {
    const result = clearStalePublicationLock({
      backupDirectory: resolveBackupDirectoryForLock(environment),
      lockToken: arguments_[1],
      confirmNoMaintenanceProcess: true,
      now: Date.now(),
    });
    setTarget(lockLogTarget("publication", result));
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return 0;
  }

  const baseConfig = loadBackupConfig(environment);
  if (command === "check-restore" && (arguments_.length === 3 ||
      (arguments_.length === 4 && arguments_[3] === REBUILD_STATE_ARGUMENT))) {
    const name = arguments_[1]!;
    const digest = arguments_[2]!;
    if (!SHA256_PATTERN.test(digest)) throw new TypeError("expected backup SHA-256 must be 64 lowercase hexadecimal characters");
    const source = readDatabaseMetadata(join(baseConfig.dataDirectory, "perpay.sqlite3"));
    if (source.status !== "ready") throw new Error(`backup source is not ready: ${source.status}`);
    const { preflightRestore } = await import("./health.ts");
    await preflightRestore(baseConfig.backupDirectory, name, digest, source.instanceId,
      loadBackupRestoreMasterKey(environment), { rebuildState: arguments_[3] === REBUILD_STATE_ARGUMENT });
    setTarget({ subjectType: "backup", subjectId: name, details: { backup_sha256: digest } });
    process.stdout.write(`${JSON.stringify({ ok: true, name, sha256: digest, verified_at: Date.now() })}\n`);
    return 0;
  }
  const restoreFlags = arguments_.slice(4);
  const quarantineUnreadableCurrent = restoreFlags.includes(QUARANTINE_UNREADABLE_ARGUMENT);
  const config = command === "restore"
    ? withRestorePolicy(baseConfig)
    : command === "run-once"
      ? withCurrentPolicy(baseConfig)
      : command === "health" || command === "probe"
        ? withCurrentPolicyOrFallback(baseConfig)
        : baseConfig;
  if (arguments_.length === 1 && command === "run-once") {
    const result = await runTrackedCycle(config, operations);
    setTarget({
      subjectType: "backup",
      subjectId: result.backup.name,
      details: {
        backup_name: result.backup.name,
        backup_sha256: result.backup.sha256,
        backup_size_bytes: result.backup.sizeBytes,
        instance_id: result.backup.instanceId,
        schema_version: result.backup.schemaVersion,
        deleted_backups: result.deletedBackups,
        recovered_temporary_files: result.recoveredTemporaryFiles,
      },
    });
    process.stdout.write(`${JSON.stringify(serializeResult(result))}\n`);
    return 0;
  }
  if (arguments_.length === 1 && command === "probe") {
    const health = inspectSchedulerProbe(config, Date.now());
    process.stdout.write(`${JSON.stringify(health)}\n`);
    return health.ok ? 0 : 1;
  }
  if (arguments_.length === 1 && command === "health") {
    const now = Date.now();
    let health = inspectBackupHealth(config, now);
    if (
      health.backup_available &&
      health.backup_name !== null &&
      health.backup_sha256 !== null &&
      health.backup_size_bytes !== null
    ) {
      const verifiedAt = await verifyBackupFileForCliHealth(
        config.backupDirectory,
        health.backup_name,
        health.backup_sha256,
        health.backup_size_bytes,
        health.schema_version,
        health.instance_id,
        now,
      );
      health = verifiedAt !== null
        ? Object.freeze({ ...health, content_verified_at: verifiedAt })
        : Object.freeze({
            ...health,
            ok: false,
            status: "unhealthy",
            backup_available: false,
            content_verified_at: null,
          });
    }
    process.stdout.write(`${JSON.stringify(health)}\n`);
    return health.ok ? 0 : 1;
  }
  if (arguments_.length === 1 && command === "inspect-lock") {
    const inspection = inspectBackupLock(config, Date.now());
    process.stdout.write(`${JSON.stringify({
      status: inspection.status,
      record: inspection.record,
      age_milliseconds: inspection.ageMilliseconds,
      cleanup_eligible: inspection.cleanupEligible,
    })}\n`);
    return 0;
  }
  if (arguments_.length === 1 && command === "list-backups") {
    const artifacts = await withBackupLock(config, "list-backups", undefined, () =>
      operations.listArtifacts(config.backupDirectory, Date.now()));
    const verified = artifacts.filter(
      (artifact): artifact is LocalBackupArtifact & {
        readonly status: "verified";
        readonly sha256: string;
        readonly sizeBytes: number;
        readonly schemaVersion: number;
        readonly instanceId: string;
      } =>
        artifact.status === "verified" &&
        artifact.sha256 !== null &&
        artifact.sizeBytes !== null &&
        artifact.schemaVersion !== null &&
        artifact.instanceId !== null,
    );
    const invalid = artifacts.filter((artifact) => artifact.status !== "verified");
    process.stdout.write(`${JSON.stringify({
      backups: verified.map(serializeBackup),
      ...(invalid.length > 0
        ? {
            invalid_backups: invalid.map((artifact) => ({
              name: artifact.name,
              created_at: artifact.createdAt,
              sha256: artifact.sha256,
              size_bytes: artifact.sizeBytes,
              error: artifact.error,
            })),
          }
        : {}),
    })}\n`);
    return 0;
  }
  if (
    arguments_.length === 3 &&
    command === "clear-lock" &&
    arguments_[1] === FORCE_UNREADABLE_LOCK_ARGUMENT &&
    arguments_[2] === CLEAR_LOCK_CONFIRMATION_ARGUMENT
  ) {
    const result = clearStaleBackupLock(config, {
      confirmNoBackupProcess: true,
      forceUnreadableLock: true,
      now: Date.now(),
    });
    setTarget(lockLogTarget("backup", result));
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return 0;
  }
  if (
    arguments_.length === 3 &&
    command === "clear-lock" &&
    arguments_[1] !== undefined &&
    arguments_[2] === CLEAR_LOCK_CONFIRMATION_ARGUMENT
  ) {
    const result = clearStaleBackupLock(config, {
      expectedToken: arguments_[1],
      confirmNoBackupProcess: true,
      now: Date.now(),
    });
    setTarget(lockLogTarget("backup", result));
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return 0;
  }
  if (
    arguments_.length >= 4 && arguments_.length <= 6 &&
    command === "restore" &&
    arguments_[3] === RESTORE_CONFIRMATION_ARGUMENT &&
    new Set(restoreFlags).size === restoreFlags.length &&
    restoreFlags.every(flag => flag === REBUILD_STATE_ARGUMENT || flag === QUARANTINE_UNREADABLE_ARGUMENT)
  ) {
    const restoreConfig = Object.freeze({
      ...config,
      masterKey: loadBackupRestoreMasterKey(environment),
    });
    const backupName = arguments_[1] ?? "";
    const expectedSha256 = arguments_[2] ?? "";
    const result = await withBackupLock(restoreConfig, "restore", undefined, () => {
      const startedAt = Date.now();
      operations.recover(config.backupDirectory);
      if (!SHA256_PATTERN.test(expectedSha256)) {
        throw new TypeError(
          "expected backup SHA-256 must be 64 lowercase hexadecimal characters",
        );
      }
      const previousState = readBackupStateForRestore(
        config.backupDirectory,
        restoreFlags.includes(REBUILD_STATE_ARGUMENT),
      );
      const selected = operations.inspect(
        config.backupDirectory,
        backupName,
        startedAt,
      );
      if (selected.sha256 !== expectedSha256) {
        throw new Error("backup SHA-256 does not match the expected value");
      }
      if (
        previousState !== null &&
        previousState.instanceId !== null &&
        previousState.instanceId !== selected.instanceId
      ) {
        throw new Error("backup belongs to another application instance");
      }
      const selectedTarget = artifactLogTarget("backup", selected);
      setTarget(selectedTarget);
      let state = restoredBackupState(config, selected, startedAt);
      let statePublished = false;
      try {
        const restored = operations.restore(
          restoreConfig,
          backupName,
          expectedSha256,
          selected.instanceId,
          startedAt,
          quarantineUnreadableCurrent,
          {
            // Protect the selected recovery point only after every source/target
            // preflight check succeeds and immediately before quarantine/publish,
            // so failed preflight attempts never poison persisted backup state.
            onBeforePublish: () => {
              writeBackupState(config.backupDirectory, state);
              statePublished = true;
            },
          },
        );
        setTarget({ ...selectedTarget, details: { ...selectedTarget.details,
          schema_version: restored.restoredSchemaVersion, quarantined_database_name: restored.quarantinedDatabaseName,
          restore_completed: true } });
        const succeededAt = Math.max(Date.now(), startedAt);
        state = Object.freeze({
          ...state,
          lastSuccessAt: succeededAt,
          lastErrorAt: null,
          lastErrorStage: null,
        });
        writeBackupState(config.backupDirectory, state);
        return restored;
      } catch (error) {
        if (statePublished) {
          const failedAt = Math.max(Date.now(), startedAt);
          state = Object.freeze({
            ...state,
            lastErrorAt: failedAt,
            lastErrorStage: "restore",
          });
          writeBackupState(config.backupDirectory, state);
        }
        throw asBackupError("restore", error);
      }
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return 0;
  }
  if (arguments_.length === 1 && command === "schedule") {
    await schedule(baseConfig, operations);
    return 0;
  }
  throw new Error(
    "usage: backup-runner <schedule|run-once|health|probe|inspect-lock|inspect-publication-lock|" +
    "list-backups|" +
    `clear-lock LOCK_TOKEN ${CLEAR_LOCK_CONFIRMATION_ARGUMENT}|` +
    `clear-lock ${FORCE_UNREADABLE_LOCK_ARGUMENT} ${CLEAR_LOCK_CONFIRMATION_ARGUMENT}|` +
    `clear-stale-publication-lock LOCK_TOKEN ${CLEAR_PUBLICATION_LOCK_CONFIRMATION_ARGUMENT}|` +
    `clear-stale-publication-lock ${FORCE_UNREADABLE_LOCK_ARGUMENT} ` +
    `${CLEAR_PUBLICATION_LOCK_CONFIRMATION_ARGUMENT}|` +
    `check-restore BACKUP_NAME SHA256 [${REBUILD_STATE_ARGUMENT}]|restore BACKUP_NAME SHA256 ${RESTORE_CONFIRMATION_ARGUMENT} [${REBUILD_STATE_ARGUMENT}] [${QUARANTINE_UNREADABLE_ARGUMENT}]>`,
  );
}

async function schedule(config: BackupConfig, operations: BackupOperations): Promise<void> {
  const { createAsyncBackupHealthProvider } = await import("./health.ts");
  const health = createAsyncBackupHealthProvider({
    dataDirectory: config.dataDirectory, backupDirectory: config.backupDirectory,
  });
  let probe: Promise<void> | null = null;
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  let reconcileBeforeDelay = true;
  try {
    while (!controller.signal.aborted) {
      let activeConfig = config;
      try {
        const source = readDatabaseMetadata(join(config.dataDirectory, "perpay.sqlite3"));
        if (source.status === "unreadable") throw new Error("backup source cannot be read");
        if (source.status !== "ready") {
          process.stderr.write(`${JSON.stringify({ event: "backup_source_not_ready", status: source.status })}\n`);
          await waitFor(POLICY_REFRESH_MILLISECONDS, controller.signal);
          continue;
        }
        activeConfig = withCurrentPolicy(config);
        const state = readBackupState(activeConfig.backupDirectory);
        if (
          reconcileBeforeDelay ||
          state.intervalMilliseconds !== activeConfig.intervalMilliseconds ||
          state.keepCount !== activeConfig.keepCount
        ) {
          reconcileBeforeDelay = false;
          try {
            await reconcileBackupRetention(activeConfig, operations, controller.signal);
            // Re-read the policy after retention before selecting a deadline.
            continue;
          } catch (error) {
            if (controller.signal.aborted) break;
            process.stderr.write(`${JSON.stringify({
              level: "warn",
              event: "backup_retention_recovery_failed",
              stage: error instanceof BackupCycleError ? error.stage : "unknown",
              ...backupErrorDetails(error),
            })}\n`);
          }
        }
        const delayMilliseconds = nextScheduledDelayMilliseconds(activeConfig, Date.now());
        if (delayMilliseconds > 0) {
          // A slow disk check must not postpone a newly due backup or policy change.
          probe ??= health()
            .then(verified => recordSchedulerProbe(activeConfig, verified, Date.now()))
            .catch(error => {
              process.stderr.write(`${JSON.stringify({ event: "backup_probe_failed", ...backupErrorDetails(error) })}\n`);
            })
            .finally(() => { probe = null; });
          // A policy saved during the wait may move the deadline in either
          // direction. Re-read it before deciding whether to start a cycle.
          await waitFor(Math.min(delayMilliseconds, POLICY_REFRESH_MILLISECONDS), controller.signal);
          continue;
        }
        const result = await runTrackedCycle(activeConfig, operations, controller.signal);
        health.invalidate();
        process.stdout.write(`${JSON.stringify({
          level: "info",
          event: "backup_cycle_succeeded",
          ...serializeResult(result),
        })}\n`);
      } catch (error) {
        if (controller.signal.aborted) break;
        process.stderr.write(`${JSON.stringify({
          level: "error",
          event: "backup_cycle_failed",
          stage: error instanceof BackupCycleError ? error.stage : "unknown",
          ...backupErrorDetails(error),
        })}\n`);
        await waitFor(
          Math.min(activeConfig.intervalMilliseconds, RETRY_DELAY_MILLISECONDS),
          controller.signal,
        );
      }
    }
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    await probe;
  }
}

function withCurrentPolicy(config: BackupConfig): BackupConfig {
  const policy = readBackupPolicy(config.dataDirectory);
  return Object.freeze({
    ...config,
    intervalMilliseconds: policy.intervalMilliseconds,
    keepCount: policy.keepCount,
  });
}

function withCurrentPolicyOrFallback(config: BackupConfig): BackupConfig {
  try {
    return withCurrentPolicy(config);
  } catch {
    return config;
  }
}

function withRestorePolicy(config: BackupConfig): BackupConfig {
  // Even a read-only SQLite connection may change sidecars. No restore command
  // may open the current database before the locked evidence-preserving probe.
  process.stderr.write(`${JSON.stringify({
    level: "warn",
    event: "backup_restore_policy_skipped",
    message: "Restore is using startup backup interval and retention settings without reading the current database policy.",
    interval_milliseconds: config.intervalMilliseconds,
    keep_count: config.keepCount,
  })}\n`);
  return config;
}

function resolveBackupDirectoryForLock(environment: NodeJS.ProcessEnv): string {
  const configured = environment.PERPAY_BACKUP_DIR;
  if (configured === undefined) return resolve("/backups");
  const trimmed = configured.trim();
  if (trimmed.length === 0) {
    throw new Error("backup configuration validation failed: PERPAY_BACKUP_DIR must not be empty");
  }
  return resolve(trimmed);
}

export async function reconcileBackupRetention(
  config: BackupConfig,
  operations: BackupOperations = defaultBackupOperations,
  signal?: AbortSignal,
): Promise<number> {
  return withBackupLock(config, "retention-recovery", signal, (cycleSignal) => {
    cycleSignal.throwIfAborted();
    let state: BackupState;
    try {
      state = readBackupState(config.backupDirectory);
    } catch (error) {
      throw asBackupError("state", error);
    }
    // Policy reconciliation cannot resolve an earlier backup failure or move
    // its retry deadline, even when recovery or retention also fails.
    const pendingFailure =
      state.lastErrorAt !== null &&
      state.lastErrorStage !== "retention" &&
      (state.lastSuccessAt === null || state.lastErrorAt >= state.lastSuccessAt)
        ? { lastErrorAt: state.lastErrorAt, lastErrorStage: state.lastErrorStage }
        : null;
    const startedAt = Date.now();
    const latestRecordedAt = latestStateTimestamp(state);
    if (latestRecordedAt !== null && startedAt < latestRecordedAt) {
      const failedAt = Math.max(Date.now(), startedAt);
      state = Object.freeze({
        ...state,
        intervalMilliseconds: config.intervalMilliseconds,
        keepCount: config.keepCount,
        ...(pendingFailure ?? { lastErrorAt: failedAt, lastErrorStage: "state" as const }),
      });
      writeBackupState(config.backupDirectory, state);
      throw asBackupError(
        "state",
        new Error("system clock moved backwards relative to persisted backup state"),
      );
    }
    try {
      operations.recover(config.backupDirectory);
    } catch (error) {
      state = Object.freeze({
        ...state,
        intervalMilliseconds: config.intervalMilliseconds,
        keepCount: config.keepCount,
        ...(pendingFailure ?? {
          lastErrorAt: Math.max(Date.now(), startedAt),
          lastErrorStage: "state" as const,
        }),
      });
      writeBackupState(config.backupDirectory, state);
      throw asBackupError("state", error);
    }
    if (
      state.backupRequired ||
      state.backupName === null ||
      state.instanceId === null
    ) {
      writeBackupState(config.backupDirectory, Object.freeze({
        ...state,
        intervalMilliseconds: config.intervalMilliseconds,
        keepCount: config.keepCount,
      }));
      return 0;
    }
    const now = Math.max(Date.now(), startedAt);
    try {
      const retention = operations.prune(
        config.backupDirectory,
        config.keepCount,
        now,
        state.backupName,
        state.instanceId,
        state.backupSha256 ?? undefined,
        state.backupSizeBytes ?? undefined,
      );
      state = Object.freeze({
        ...state,
        intervalMilliseconds: config.intervalMilliseconds,
        keepCount: config.keepCount,
        retainedCount: retention.retainedCount,
      });
      if (retention.blocked.length > 0) {
        throw new Error("backup retention contains files requiring explicit cleanup");
      }
      state = Object.freeze({
        ...state,
        // Policy reconciliation only resolves retention failures. A failed
        // backup or verification still needs its scheduled retry to succeed.
        ...(state.lastErrorStage === "retention"
          ? { lastErrorAt: null, lastErrorStage: null }
          : {}),
      });
      writeBackupState(config.backupDirectory, state);
      return retention.deleted.length;
    } catch (error) {
      const failedAt = Math.max(Date.now(), now);
      state = Object.freeze({
        ...state,
        intervalMilliseconds: config.intervalMilliseconds,
        keepCount: config.keepCount,
        ...(pendingFailure ?? { lastErrorAt: failedAt, lastErrorStage: "retention" as const }),
      });
      writeBackupState(config.backupDirectory, state);
      throw asBackupError("retention", error);
    }
  });
}

export function nextScheduledDelayMilliseconds(
  config: Pick<BackupConfig, "backupDirectory" | "intervalMilliseconds">,
  now: number,
): number {
  if (!Number.isSafeInteger(now) || now < 0) {
    throw new RangeError("backup schedule clock is invalid");
  }
  const state = readBackupState(config.backupDirectory);
  const latestRecordedAt = latestStateTimestamp(state);
  if (latestRecordedAt !== null && now < latestRecordedAt) {
    throw new Error("system clock moved backwards relative to persisted backup state");
  }
  if (state.backupRequired) return 0;
  if (state.backupName && inspectLastBackupAvailability(config.backupDirectory, state, now) &&
      readDatabaseMetadata(join(config.backupDirectory, state.backupName)).status === "uninitialized" &&
      state.lastErrorAt === null) return 0;
  const recentFailure =
    state.lastErrorAt !== null &&
    (state.lastSuccessAt === null || state.lastErrorAt >= state.lastSuccessAt);
  const interruptedAttempt =
    state.lastAttemptAt !== null &&
    (state.lastSuccessAt === null || state.lastAttemptAt > state.lastSuccessAt) &&
    (state.lastErrorAt === null || state.lastErrorAt < state.lastAttemptAt ||
      // Older reconciliation could overwrite an unfinished backup's error.
      state.lastErrorStage === "retention");
  if (interruptedAttempt) {
    return Math.max(
      0,
      state.lastAttemptAt! + Math.min(config.intervalMilliseconds, RETRY_DELAY_MILLISECONDS) - now,
    );
  }
  if (recentFailure) {
    // A retention problem must not create a new full backup every five
    // minutes, but it also must not gate the next scheduled recovery point.
    if (state.lastErrorStage === "retention" && state.lastSuccessAt !== null) {
      return Math.max(0, state.lastSuccessAt + config.intervalMilliseconds - now);
    }
    return Math.max(
      0,
      state.lastErrorAt! + Math.min(config.intervalMilliseconds, RETRY_DELAY_MILLISECONDS) - now,
    );
  }
  if (state.lastSuccessAt === null) return 0;
  return Math.max(0, state.lastSuccessAt + config.intervalMilliseconds - now);
}

export async function runTrackedCycle(
  config: BackupConfig,
  operations: BackupOperations = defaultBackupOperations,
  signal?: AbortSignal,
): Promise<BackupCycleResult> {
  return executeTrackedCycle(config, operations, signal);
}

async function executeTrackedCycle(config: BackupConfig, operations: BackupOperations, signal?: AbortSignal): Promise<BackupCycleResult> {
  return withBackupLock(config, "backup-cycle", signal, async (cycleSignal) => {
    cycleSignal.throwIfAborted();
    const startedAt = Date.now();
    let current: BackupState;
    try {
      current = readBackupState(config.backupDirectory);
    } catch (error) {
      throw asBackupError("state", error);
    }
    let recoveredTemporaryFiles: readonly string[] = Object.freeze([]);
    let deletedBackups = 0;
    try {
      const latestRecordedAt = latestStateTimestamp(current);
      if (latestRecordedAt !== null && startedAt < latestRecordedAt) {
        throw new Error("system clock moved backwards relative to persisted backup state");
      }
      current = Object.freeze({
        ...current,
        intervalMilliseconds: config.intervalMilliseconds,
        keepCount: config.keepCount,
        lastAttemptAt: startedAt,
      });
      writeBackupState(config.backupDirectory, current);
      recoveredTemporaryFiles = operations.recover(config.backupDirectory);
    } catch (error) {
      const failedAt = Math.max(Date.now(), startedAt);
      current = Object.freeze({
        ...current,
        intervalMilliseconds: config.intervalMilliseconds,
        keepCount: config.keepCount,
        lastAttemptAt: startedAt,
        lastErrorAt: failedAt,
        lastErrorStage: "state",
      });
      writeBackupState(config.backupDirectory, current);
      throw asBackupError("state", error);
    }

    try {
      cycleSignal.throwIfAborted();
      let backup: LocalBackup;
      try {
        backup = await operations.create(config, {
          now: startedAt,
          signal: cycleSignal,
          ...(current.instanceId === null
            ? {}
            : { expectedInstanceId: current.instanceId }),
        });
      } catch (error) {
        throw asBackupError("database_backup", error);
      }
      cycleSignal.throwIfAborted();
      if (current.instanceId !== null && backup.instanceId !== current.instanceId) {
        throw asBackupError("verification", new Error("application instance identity changed"));
      }
      let verified: LocalBackup;
      try {
        verified = operations.inspect(
          config.backupDirectory,
          backup.name,
          Math.max(Date.now(), startedAt),
        );
      } catch (error) {
        throw asBackupError("verification", error);
      }
      if (
        verified.name !== backup.name ||
        verified.sha256 !== backup.sha256 ||
        verified.sizeBytes !== backup.sizeBytes ||
        verified.schemaVersion !== backup.schemaVersion ||
        verified.instanceId !== backup.instanceId
      ) {
        throw asBackupError(
          "verification",
          new Error("backup repository verification does not match the new recovery point"),
        );
      }
      const succeededAt = Date.now();
      if (succeededAt < startedAt) {
        throw asBackupError("state", new Error("system clock moved backwards during backup"));
      }
      // Persist the new recovery point before retention. A crash or retention
      // failure can leave extra old backups, but can never lose the new one.
      current = Object.freeze({
        version: BACKUP_STATE_VERSION,
        intervalMilliseconds: config.intervalMilliseconds,
        keepCount: config.keepCount,
        lastAttemptAt: startedAt,
        lastSuccessAt: succeededAt,
        lastErrorAt: succeededAt,
        lastErrorStage: "retention",
        backupName: backup.name,
        backupRequired: false,
        backupSha256: backup.sha256,
        backupSizeBytes: backup.sizeBytes,
        instanceId: backup.instanceId,
        schemaVersion: backup.schemaVersion,
        retainedCount: Math.min(4_096, (current.retainedCount ?? 0) + 1),
      });
      writeBackupState(config.backupDirectory, current);
      let retention;
      try {
        retention = operations.prune(
          config.backupDirectory,
          config.keepCount,
          Math.max(Date.now(), startedAt),
          backup.name,
          backup.instanceId,
          backup.sha256,
          backup.sizeBytes,
        );
      } catch (error) {
        throw asBackupError("retention", error);
      }
      deletedBackups += retention.deleted.length;
      if (retention.blocked.length > 0) {
        current = Object.freeze({
          ...current,
          retainedCount: retention.retainedCount,
        });
        writeBackupState(config.backupDirectory, current);
        throw asBackupError(
          "retention",
          new Error("backup retention contains files requiring explicit cleanup"),
        );
      }
      current = Object.freeze({
        ...current,
        backupRequired: false,
        lastErrorAt: null,
        lastErrorStage: null,
        retainedCount: retention.retainedCount,
      });
      writeBackupState(config.backupDirectory, current);
      return Object.freeze({
        backup,
        deletedBackups,
        recoveredTemporaryFiles: recoveredTemporaryFiles.length,
        verifiedAt: succeededAt,
      });
    } catch (error) {
      const failedAt = Math.max(Date.now(), startedAt);
      current = Object.freeze({
        ...current,
        lastAttemptAt: startedAt,
        lastErrorAt: failedAt,
        lastErrorStage: error instanceof BackupCycleError ? error.stage : "unknown",
      });
      writeBackupState(config.backupDirectory, current);
      throw error;
    }
  });
}

export async function runManagedMaintenance(
  request: MaintenanceRequest,
  config: BackupConfig,
  progress: (stage: string, message: string) => void,
): Promise<MaintenanceResult> {
  if (request.kind === "BACKUP") {
    const operations: BackupOperations = {
      ...defaultBackupOperations,
      create: (current, options) => {
        progress("CREATING_BACKUP", "正在备份当前数据");
        return createInitializedBackup(current, options);
      },
      inspect: (directory, name, now) => {
        progress("VERIFYING_BACKUP", "正在校验备份");
        return inspectLocalBackup(directory, name, now);
      },
      prune: (...arguments_) => {
        progress("APPLYING_RETENTION", "正在按保留数量整理旧备份");
        return pruneLocalBackups(...arguments_);
      },
    };
    const result = await executeTrackedCycle(config, operations);
    return { backup_name: result.backup.name };
  }
  if (request.kind === "DELETE_BACKUP") {
    progress("DELETING_BACKUP", "正在校验并删除备份");
    const deleted = await deleteTrackedBackup(config, request.name, request.expected_sha256);
    return { backup_name: deleted.name };
  }

  const result: MaintenanceResult = {};
  try {
    return await withBackupLock(config, "restore", undefined, async signal => {
      progress("VERIFYING_BACKUP", "正在校验要恢复的备份");
      recoverInterruptedBackupFiles(config.backupDirectory);
      const startedAt = Date.now();
      const previousState = readBackupStateForRestore(config.backupDirectory, true);
      const selected = inspectLocalBackup(config.backupDirectory, request.name, startedAt);
      if (selected.sha256 !== request.expected_sha256) throw new Error("备份校验值已变化，请刷新列表后重试。");
      if (previousState?.instanceId && previousState.instanceId !== selected.instanceId) throw new Error("所选备份属于其他 PerPay 实例。");

      progress("SAVING_CURRENT_DATA", "正在保存恢复前的安全备份");
      const safety = await createLocalBackup(config, { expectedInstanceId: selected.instanceId, signal });
      result.safety_backup_name = safety.name;
      preserveRestoreSafetyBackup(config.backupDirectory, safety.name);
      signal.throwIfAborted();
      let state = { ...restoredBackupState(config, selected, startedAt), retainedCount: countBackupFiles(config.backupDirectory) };
      let statePublished = false;
      try {
        progress("RESTORING", "正在恢复所选备份");
        // 已有已验证且保留的安全副本。
        restoreLocalBackup(config, selected.name, selected.sha256, selected.instanceId, Date.now(), false, {
          preserveCurrentDatabase: false,
          onBeforePublish: () => {
            writeBackupState(config.backupDirectory, state);
            statePublished = true;
            // A restore can publish the replacement and then fail while releasing its locks.
            // Require session revocation on reopening once replacement begins.
            result.requires_login = true;
          },
        });
        result.backup_name = selected.name;
        state = { ...state, lastSuccessAt: Date.now(), lastErrorAt: null, lastErrorStage: null };
        writeBackupState(config.backupDirectory, state);
        return result;
      } catch (error) {
        if (statePublished) {
          writeBackupState(config.backupDirectory, { ...state, lastErrorAt: Date.now(), lastErrorStage: "restore" });
        }
        throw error;
      }
    });
  } catch (error) {
    throw Object.assign(new Error("恢复失败", { cause: error }), { result });
  }
}

async function deleteTrackedBackup(
  config: BackupConfig,
  name: string,
  expectedSha256: string,
  operations: BackupOperations = defaultBackupOperations,
): Promise<LocalBackupArtifact> {
  return withBackupLock(config, "delete-backup-file", undefined, () => {
    const state = readBackupState(config.backupDirectory);
    const artifacts = operations.listArtifacts(config.backupDirectory, Date.now());
    const selected = artifacts.find(artifact => artifact.name === name);
    if (!selected) throw new Error("备份文件已不存在，请刷新列表。");
    if (selected.sha256 !== expectedSha256) throw new Error("备份校验值已变化，请刷新列表后重试。");
    const remaining = artifacts.filter(artifact => artifact.name !== name);
    const retentionCleared =
      state.lastErrorStage === "retention" &&
      state.instanceId !== null &&
      remaining.every(artifact => artifact.status === "verified" && artifact.instanceId === state.instanceId);
    const clearedError = retentionCleared
      ? { lastErrorAt: null, lastErrorStage: null as BackupState["lastErrorStage"] }
      : { lastErrorAt: state.lastErrorAt, lastErrorStage: state.lastErrorStage };
    if (state.backupName === name) {
      const replacement = remaining.find(artifact => artifact.status === "verified" && artifact.instanceId === state.instanceId);
      // Change the pointer before unlinking so an interrupted deletion cannot leave it dangling.
      const next: BackupState = replacement ? {
        ...state, ...clearedError, backupName: replacement.name, backupSha256: replacement.sha256, backupSizeBytes: replacement.sizeBytes,
        instanceId: replacement.instanceId, schemaVersion: replacement.schemaVersion,
        lastSuccessAt: Date.parse(replacement.createdAt), retainedCount: remaining.length, backupRequired: true,
      } : {
        ...emptyBackupState, intervalMilliseconds: config.intervalMilliseconds, keepCount: config.keepCount,
        lastAttemptAt: state.lastAttemptAt, ...clearedError, backupRequired: true,
      };
      writeBackupState(config.backupDirectory, next);
    }
    const deleted = operations.deleteArtifact(config.backupDirectory, name, expectedSha256);
    if (state.backupName !== name && state.backupName !== null) {
      const next: BackupState = remaining.length > 0
        ? { ...state, ...clearedError, retainedCount: remaining.length }
        : {
            ...emptyBackupState, intervalMilliseconds: config.intervalMilliseconds, keepCount: config.keepCount,
            lastAttemptAt: state.lastAttemptAt, ...clearedError, backupRequired: true,
          };
      writeBackupState(config.backupDirectory, next);
    }
    return deleted;
  });
}

function countBackupFiles(backupDirectory: string): number {
  return readdirSync(backupDirectory).filter(name => LOCAL_BACKUP_NAME_PATTERN.test(name)).length;
}

function backupCommandAction(command: string): string {
  const actions: Record<string, string> = { schedule: "backup.scheduler", "run-once": "backup.run_once", health: "backup.health",
    probe: "backup.health", "check-restore": "backup.check_restore",
    restore: "backup.restore", "clear-lock": "backup.lock.clear",
    "clear-stale-publication-lock": "maintenance.publication_lock.clear", "list-backups": "backup.list",
    "inspect-lock": "backup.lock.inspect", "inspect-publication-lock": "maintenance.publication_lock.inspect" };
  return actions[command] ?? "backup.command.invalid";
}

export function inspectBackupHealth(
  config: {
    readonly backupDirectory?: string | undefined;
    readonly dataDirectory?: string | undefined;
    readonly intervalMilliseconds: number;
    readonly keepCount?: number | undefined;
  },
  now: number,
): BackupHealth {
  if (!Number.isSafeInteger(now) || now < 0) {
    throw new RangeError("backup health clock is invalid");
  }
  const backupDirectory = config.backupDirectory ?? config.dataDirectory;
  if (backupDirectory === undefined) throw new TypeError("backup directory is required");
  const state = readBackupState(backupDirectory);
  const interval = state.intervalMilliseconds ?? config.intervalMilliseconds;
  const keepCount = state.keepCount ?? config.keepCount ?? null;
  const grace = Math.max(15 * 60 * 1_000, Math.floor(interval / 10));
  const maximumAge = interval + grace;
  const configurationMismatch =
    (state.intervalMilliseconds !== null &&
      state.intervalMilliseconds !== config.intervalMilliseconds) ||
    (config.keepCount !== undefined &&
      state.keepCount !== null &&
      state.keepCount !== config.keepCount);
  const latestRecordedAt = latestStateTimestamp(state);
  const clockMovedBackwards = latestRecordedAt !== null && now < latestRecordedAt;
  const age = state.lastSuccessAt === null ? null : now - state.lastSuccessAt;
  const recentFailure =
    state.lastErrorAt !== null &&
    (state.lastSuccessAt === null || state.lastErrorAt >= state.lastSuccessAt);
  const source = config.dataDirectory === undefined ? null
    : readDatabaseMetadata(join(config.dataDirectory, "perpay.sqlite3"));
  const activeInstanceId = source && "instanceId" in source ? source.instanceId : null;
  const instanceMismatch =
    activeInstanceId !== null &&
    state.instanceId !== null &&
    activeInstanceId !== state.instanceId;
  const available = !instanceMismatch && inspectLastBackupAvailability(backupDirectory, state, now);
  const emptySnapshot = source?.status === "ready" && available && state.backupName !== null &&
    readDatabaseMetadata(join(backupDirectory, state.backupName)).status === "uninitialized";
  const backupAvailable = available && !emptySnapshot;
  // A valid, fresh cycle lock means a .creating-* or state staging file is
  // part of a live operation. Only treat such files as recovery evidence once
  // the owner is gone (or its six-hour execution window has elapsed).
  const lock = inspectBackupLock({ backupDirectory }, now);
  const publicationLock = inspectFileLock(publicationLockPath(backupDirectory), now, {
    label: "database maintenance lock",
    maxOperationLength: 128,
    staleMilliseconds: DATABASE_MAINTENANCE_LOCK_STALE_MILLISECONDS,
    clockErrorLabel: "maintenance clock",
  });
  const backupInProgress = lock.status === "active" || publicationLock.status === "active";
  const lockRequiresRecovery =
    (lock.status !== "missing" && lock.status !== "active") ||
    (publicationLock.status !== "missing" && publicationLock.status !== "active");
  const recoveryRequired = lockRequiresRecovery ||
    (hasInterruptedBackupFiles(backupDirectory) && !backupInProgress);
  const firstOverdue = source?.status === "ready" && source.initializedAt !== null &&
    state.lastSuccessAt === null && state.lastErrorAt === null && !backupInProgress &&
    now - source.initializedAt > 15 * 60_000;
  const ok =
    (!source || (source.status === "ready" && state.instanceId !== null)) &&
    age !== null &&
    age >= 0 &&
    age <= maximumAge &&
    !recentFailure &&
    !clockMovedBackwards &&
    !configurationMismatch &&
    !state.backupRequired &&
    !recoveryRequired &&
    backupAvailable;
  return Object.freeze({
    ok,
    status: ok ? "healthy" : "unhealthy",
    ...(source ? {
      source_status: emptySnapshot ? "uninitialized_backup" as const
        : firstOverdue ? "first_backup_overdue" as const : source.status,
    } : {}),
    last_attempt_at: state.lastAttemptAt,
    last_success_at: state.lastSuccessAt,
    last_error_at: state.lastErrorAt,
    last_error_stage: state.lastErrorStage,
    backup_name: state.backupName,
    backup_sha256: state.backupSha256,
    backup_size_bytes: state.backupSizeBytes,
    content_verified_at: null,
    instance_id: state.instanceId,
    schema_version: state.schemaVersion,
    interval_milliseconds: interval,
    keep_count: keepCount,
    retained_count: state.retainedCount,
    maximum_age_milliseconds: maximumAge,
    backup_required: state.backupRequired,
    backup_in_progress: backupInProgress,
    backup_available: backupAvailable,
    recovery_required: recoveryRequired,
    clock_moved_backwards: clockMovedBackwards,
    configuration_mismatch: configurationMismatch,
  });
}

function readBackupState(backupDirectory: string): BackupState {
  const path = backupStatePath(backupDirectory);
  let raw: string;
  try {
    const stat = lstatSync(path);
    if (
      stat.isSymbolicLink() ||
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.size < 1 ||
      stat.size > 16 * 1024
    ) {
      throw new Error("backup state must be a small ordinary file");
    }
    if (process.platform !== "win32" && (stat.mode & 0o077) !== 0) {
      throw new Error("backup state permissions are too broad");
    }
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if (isFileSystemError(error, "ENOENT")) return emptyBackupState;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error("backup state is unreadable", { cause: error });
  }
  if (!isBackupState(parsed)) throw new Error("backup state is invalid");
  return Object.freeze(parsed);
}

/** A damaged metadata file must not make an explicitly selected SQLite copy unrecoverable. */
export function readBackupStateForRestore(
  backupDirectory: string,
  allowRebuild: boolean,
): BackupState | null {
  let state: BackupState;
  try {
    state = readBackupState(backupDirectory);
  } catch (error) {
    const path = backupStatePath(backupDirectory);
    try {
      const stat = lstatSync(path);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) throw error;
    } catch (statError) {
      if (isFileSystemError(statError, "ENOENT")) return emptyBackupState;
      throw statError;
    }
    if (!allowRebuild) {
      throw new Error(
        "backup state is damaged; repeat restore with --rebuild-state after checking the selected backup",
        { cause: error },
      );
    }
    return null;
  }
  if (state.backupName === null && hasPublishedBackupFiles(backupDirectory)) {
    if (!allowRebuild) {
      throw new Error(
        "backup state is missing; repeat restore with --rebuild-state after checking the selected backup",
      );
    }
    return null;
  }
  return state;
}

function restoredBackupState(
  config: BackupConfig,
  backup: LocalBackup,
  now: number,
): BackupState {
  return Object.freeze({
    version: BACKUP_STATE_VERSION,
    intervalMilliseconds: config.intervalMilliseconds,
    keepCount: config.keepCount,
    lastAttemptAt: now,
    lastSuccessAt: now,
    lastErrorAt: now,
    lastErrorStage: "restore",
    backupName: backup.name,
    backupRequired: true,
    backupSha256: backup.sha256,
    backupSizeBytes: backup.sizeBytes,
    instanceId: backup.instanceId,
    schemaVersion: backup.schemaVersion,
    retainedCount: 1,
  });
}

function writeBackupState(backupDirectory: string, state: BackupState): void {
  if (!isBackupState(state)) throw new TypeError("backup state is invalid");
  const directory = ensurePrivateDirectory(backupDirectory);
  const path = backupStatePath(directory);
  const temporary = join(directory, `.perpay-local-backup-state-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, `${JSON.stringify(state)}\n`, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    const handle = openSync(temporary, "r+");
    try {
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    renameSync(temporary, path);
    hardenExistingPrivateFile(path);
    syncDirectory(directory);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function isBackupState(value: unknown): value is BackupState {
  return backupStateSchema.safeParse(value).success;
}

const SCHEDULER_PROBE_FILE = "perpay-backup-probe.json";
const schedulerProbeSchema = z.object({
  observed: z.number().int().nonnegative(),
  verified: z.number().int().nonnegative(),
  name: z.string(),
  sha256: z.string().regex(SHA256_PATTERN),
  identity: z.string(),
});

function probeIdentity(directory: string, name: string): string {
  return fileIdentity(lstatSync(join(directory, name), { bigint: true }));
}

/** The scheduler publishes only a completed, healthy content check. Never modify backup state here. */
export function recordSchedulerProbe(config: BackupConfig, health: BackupHealth, now: number): void {
  const directory = config.backupDirectory;
  const path = join(directory, SCHEDULER_PROBE_FILE);
  const identity = health[verifiedBackupIdentity];
  if (!health.ok || !health.backup_name || !health.content_verified_at ||
      !identity || identity !== probeIdentity(directory, health.backup_name)) {
    rmSync(path, { force: true });
    return;
  }
  const temporary = join(directory, `.probe-${randomUUID()}.tmp`);
  try {
    const receipt = {
      observed: now, verified: health.content_verified_at,
      name: health.backup_name, sha256: health.backup_sha256,
      identity,
    };
    writeFileSync(temporary, JSON.stringify(receipt), { flag: "wx", mode: 0o600 });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function inspectSchedulerProbe(config: BackupConfig, now: number): BackupHealth {
  const health = inspectBackupHealth(config, now);
  if (!health.ok || !health.backup_name) return health;
  try {
    const path = join(config.backupDirectory, SCHEDULER_PROBE_FILE);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096) throw new Error("invalid probe receipt");
    const receipt = schedulerProbeSchema.parse(JSON.parse(readFileSync(path, "utf8")));
    if (receipt.name === health.backup_name && receipt.sha256 === health.backup_sha256 &&
        receipt.observed <= now && receipt.verified <= receipt.observed &&
        now - receipt.observed <= 5 * 60_000 && now - receipt.verified <= 70 * 60_000 &&
        receipt.identity === probeIdentity(config.backupDirectory, health.backup_name)) {
      return { ...health, content_verified_at: receipt.verified };
    }
  } catch {
    // Missing, truncated or stale receipts must not produce a green container.
  }
  return { ...health, ok: false, status: "unhealthy" };
}

function inspectLastBackupAvailability(
  directoryInput: string,
  state: BackupState,
  now: number,
): boolean {
  if (
    state.backupName === null ||
    state.backupSha256 === null ||
    state.backupSizeBytes === null ||
    state.schemaVersion === null ||
    state.schemaVersion < DATABASE_COMPATIBILITY.minimum ||
    state.schemaVersion > DATABASE_COMPATIBILITY.maximum
  ) return false;
  const parsed = LOCAL_BACKUP_NAME_PATTERN.exec(state.backupName);
  if (parsed === null || parsed[1] === undefined) return false;
  const canonicalTimestamp = parseBackupFilenameTimestamp(parsed[1]);
  if (canonicalTimestamp === null || Date.parse(canonicalTimestamp) > now) return false;
  const directory = resolve(directoryInput);
  const path = resolve(directory, state.backupName);
  if (basename(state.backupName) !== state.backupName || dirname(path) !== directory) return false;
  try {
    const stat = lstatSync(path);
    if (
      stat.isSymbolicLink() ||
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.size !== state.backupSizeBytes ||
      (process.platform !== "win32" && (stat.mode & 0o077) !== 0)
    ) return false;
    // Restore preflight rejects any backup with lingering SQLite sidecars.
    for (const suffix of ["-wal", "-shm", "-journal"] as const) {
      try {
        lstatSync(`${path}${suffix}`);
        return false;
      } catch (sidecarError) {
        if (!isFileSystemError(sidecarError, "ENOENT")) return false;
      }
    }
    // Content verification is performed by the asynchronous health provider
    // (and by CLI health / every backup cycle) rather than on the HTTP request
    // path. A bounded identity check here keeps probes responsive for large
    // SQLite files; the persisted digest remains the evidence compared.
    return true;
  } catch {
    return false;
  }
}

async function verifyBackupFileForCliHealth(
  directoryInput: string,
  backupName: string,
  expectedSha256: string,
  expectedSizeBytes: number,
  expectedSchemaVersion: number | null,
  expectedInstanceId: string | null,
  now: number,
): Promise<number | null> {
  const directory = resolve(directoryInput);
  const path = resolve(directory, backupName);
  if (basename(backupName) !== backupName || dirname(path) !== directory) return null;
  try {
    const before = lstatSync(path, { bigint: true });
    if (
      before.isSymbolicLink() ||
      !before.isFile() ||
      before.nlink !== 1n ||
      before.size !== BigInt(expectedSizeBytes) ||
      (process.platform !== "win32" && (before.mode & 0o077n) !== 0n)
    ) {
      return null;
    }
    const digest = await sha256FileStream(path);
    if (digest !== expectedSha256) return null;
    verifyBackupRestoreReadiness(path, {
      now,
      expectedSchemaVersion,
      expectedInstanceId,
    });
    for (const suffix of ["-wal", "-shm", "-journal"] as const) {
      try {
        lstatSync(`${path}${suffix}`);
        return null;
      } catch (sidecarError) {
        if (!isFileSystemError(sidecarError, "ENOENT")) return null;
      }
    }
    const after = lstatSync(path, { bigint: true });
    if (
      after.dev !== before.dev ||
      after.ino !== before.ino ||
      after.size !== before.size ||
      after.mtimeNs !== before.mtimeNs ||
      after.ctimeNs !== before.ctimeNs
    ) {
      return null;
    }
    return Date.now();
  } catch {
    return null;
  }
}

async function withBackupLock<T>(
  config: BackupConfig,
  operation: string,
  signal: AbortSignal | undefined,
  action: (signal: AbortSignal) => T | Promise<T>,
): Promise<T> {
  ensurePrivateDirectory(config.backupDirectory);
  const lock = acquireBackupLock(config, operation, Date.now());
  const timeout = AbortSignal.timeout(BACKUP_CYCLE_TIMEOUT_MILLISECONDS);
  const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
  let result: T | undefined;
  let primaryError: unknown;
  try {
    result = await action(combined);
  } catch (error) {
    primaryError = error;
  }
  try {
    lock.release();
  } catch (error) {
    primaryError = primaryError === undefined
      ? error
      : new AggregateError([primaryError, error], "backup operation and lock release failed");
  }
  if (primaryError !== undefined) throw primaryError;
  return result as T;
}

function asBackupError(stage: BackupFailureStage, error: unknown): BackupCycleError {
  return error instanceof BackupCycleError ? error : new BackupCycleError(stage, error);
}

function backupStatePath(backupDirectory: string): string {
  return join(resolve(backupDirectory), "perpay-local-backup-state.json");
}

function latestStateTimestamp(state: BackupState): number | null {
  const timestamps = [state.lastAttemptAt, state.lastSuccessAt, state.lastErrorAt]
    .filter((value): value is number => value !== null);
  return timestamps.length === 0 ? null : Math.max(...timestamps);
}

function serializeResult(result: BackupCycleResult): Readonly<Record<string, unknown>> {
  return Object.freeze({
    backup: serializeBackup(result.backup),
    verified_at: result.verifiedAt,
    deleted_backups: result.deletedBackups,
    recovered_temporary_files: result.recoveredTemporaryFiles,
  });
}

function serializeBackup(
  backup: Pick<LocalBackup, "name" | "sha256" | "sizeBytes" | "createdAt" | "schemaVersion" | "instanceId">,
): Readonly<Record<string, unknown>> {
  return Object.freeze({
    name: backup.name,
    sha256: backup.sha256,
    size_bytes: backup.sizeBytes,
    created_at: backup.createdAt,
    schema_version: backup.schemaVersion,
    instance_id: backup.instanceId,
  });
}

function waitFor(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolvePromise) => {
    const timer = setTimeout(done, milliseconds);
    signal.addEventListener("abort", done, { once: true });
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolvePromise();
    }
  });
}

const entryPoint = process.argv[1];
if (entryPoint !== undefined && import.meta.url === pathToFileURL(resolve(entryPoint)).href) {
  runBackupCommand(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(`${JSON.stringify({
        error: "backup_runner_failed",
        stage: error instanceof BackupCycleError ? error.stage : "startup",
        ...backupErrorDetails(error),
      })}\n`);
      process.exitCode = 1;
    },
  );
}
