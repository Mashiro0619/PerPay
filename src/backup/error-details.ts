// SPDX-License-Identifier: MIT

export interface BackupErrorDetails {
  readonly message: string;
  readonly error_type: string;
  readonly error_code?: string;
  readonly sqlite_error_code?: number;
}

const UNKNOWN_MESSAGE = "Backup operation failed; inspect the reported stage and local service configuration.";
const ISOLATION_REQUIRED = "application database is unreadable; explicit isolation is required after stopping all writers";

const SAFE_MESSAGE_PATTERNS: readonly RegExp[] = [
  /^(?:expected backup SHA-256 must be 64 lowercase hexadecimal characters|(?:operational )?backup name is invalid)$/,
  /^(?:(?:operational )?backup(?: artifact)? SHA-256 does not match the expected value|published backup SHA-256 differs from the online backup result)$/,
  /^(?:backup belongs to another application instance|application instance identity changed|backup repository verification does not match the new recovery point)$/,
  /^(?:PERPAY_MASTER_KEY does not match this database or its key guard is damaged|deployment master key is required to restore a backup(?:; set PERPAY_MASTER_KEY or PERPAY_SECRETS_DIR\/master-key)?|restore master key must contain exactly 32 bytes)$/,
  /^selected backup has no administrator$/,
  /^selected backup (?:does not contain|is missing) (?:a|its) runtime master key guard$|^selected backup is missing a valid instance identity$/,
  /^(?:backup |backup restore |restore )configuration validation failed: (?:secrets\/master-key (?:is missing|must be a private ordinary file|must contain 64 hexadecimal characters)|PERPAY_MASTER_KEY must contain 64 hexadecimal characters|set PERPAY_MASTER_KEY or PERPAY_SECRETS_DIR\/master-key|data and backup directories must be separate|PERPAY_BACKUP_DIR must not be empty)$/,
  /^(?:application database is still owned; stop the app service before restore|another process already owns the database lease|(?:application database|operational backup) contains a live application lease|backup contains an application lease)$/,
  /^application database (?:WAL could not be checkpointed|could not enter a self-contained journal mode)$/,
  /^backup (?:policy in runtime configuration is invalid|state is (?:unreadable|invalid)|state is (?:damaged|missing); repeat restore with --rebuild-state after checking the selected backup|state permissions are too broad|state must be a small ordinary file|must use self-contained DELETE journal mode|is not a self-contained SQLite database|retention contains files requiring explicit cleanup)$/,
  /^(?:system clock moved backwards (?:relative to persisted backup state|during backup)|the state-referenced backup is missing from the backup directory)$/,
  /^(?:another backup operation is already running|backup lock (?:is unreadable|token does not match|is not older than the seven-hour safety interval)|clearing a backup lock requires explicit process-stop confirmation)$/,
  /^database maintenance lock (?:already exists(?:; another maintenance operation may be running| and is unreadable; stop all maintenance processes and clear it explicitly)|token does not match)$/,
  /^database restore failed (?:during cleanup|while releasing (?:maintenance locks|the publication lock))$/,
  /^(?:unreadable database isolation or publication failed; preserve original files, quarantine directory, and maintenance lock before recovery|application database (?:and sidecars must be ordinary files with one link|or sidecar (?:identity changed|appeared|bytes changed) during restore)|isolated database or sidecar bytes changed during restore|restored database staging bytes differ from the selected backup|operational backup changed after source preflight)$/,
];

const NATIVE_MESSAGES: Readonly<Record<string, string>> = {
  ENOENT: "A required file or directory does not exist.",
  EACCES: "File access was denied; check directory ownership and permissions.",
  EPERM: "File access was denied; check directory ownership and permissions.",
  ENOSPC: "There is not enough disk space for the backup or restore operation.",
  EDQUOT: "The storage quota is exhausted; free space or raise the quota.",
  EROFS: "The target filesystem is read-only.",
  EBUSY: "A required file or device is busy; stop conflicting processes before retrying.",
  EEXIST: "A required destination or lock already exists; inspect it before retrying.",
  EIO: "The storage device reported an input/output failure.",
  EMFILE: "The process has too many open files.",
  ENFILE: "The system has too many open files.",
  ETIMEDOUT: "The storage operation timed out.",
  ABORT_ERR: "The backup operation was cancelled or exceeded its time limit.",
  ERR_SQLITE_ERROR: "SQLite could not complete the operation; inspect database health and maintenance locks.",
};
const CONFIG_FIELDS = ["PERPAY_DATA_DIR", "PERPAY_BACKUP_DIR", "PERPAY_BACKUP_INTERVAL_SECONDS", "PERPAY_BACKUP_KEEP_COUNT", "PERPAY_MASTER_KEY", "PERPAY_SECRETS_DIR"];
const SAFE_ERROR_NAMES = new Set(["BackupCycleError", "StorageCapacityError", "MaintenanceLeaseClaimedError", "DatabaseIntegrityCheckError", "AbortError", "TimeoutError"]);
const INTEGRITY_STAGES = new Set(["quick_check", "foreign_keys", "access_settings", "domain", "cryptographic", "schema"]);

/** Emits only reviewed local messages and fixed diagnostics, never arbitrary error text or paths. */
export function backupErrorDetails(error: unknown): BackupErrorDetails {
  try {
    const queue: unknown[] = [error];
    const visited = new Set<Error>();
    const messages = new Set<string>();
    let errorCode: string | undefined;
    let sqliteErrorCode: number | undefined;
    for (let inspected = 0; queue.length > 0 && inspected < 16; inspected++) {
      const current = queue.shift();
      if (!(current instanceof Error) || visited.has(current)) continue;
      visited.add(current);
      const code = ownData(current, "code");
      if (typeof code === "string" && Object.hasOwn(NATIVE_MESSAGES, code)) errorCode ??= code;
      if (code === "ERR_SQLITE_ERROR") {
        const errcode = ownData(current, "errcode");
        if (typeof errcode === "number" && Number.isSafeInteger(errcode) && errcode > 0 && errcode <= 0x7fffffff) {
          sqliteErrorCode ??= errcode;
        }
      }
      const message = summarize(current);
      if (message && messages.size < 4) messages.add(message);
      const cause = ownData(current, "cause");
      if (cause !== undefined) queue.push(cause);
      const children = ownData(current, "errors");
      if (Array.isArray(children)) {
        const count = ownData(children, "length");
        if (typeof count === "number") {
          for (let index = 0; index < Math.min(count, 8); index++) queue.push(ownData(children, String(index)));
        }
      }
    }
    return {
      message: (messages.size ? [...messages].join("; ") : UNKNOWN_MESSAGE).slice(0, 1024),
      error_type: safeErrorType(error),
      ...(errorCode === undefined ? {} : { error_code: errorCode }),
      ...(sqliteErrorCode === undefined ? {} : { sqlite_error_code: sqliteErrorCode }),
    };
  } catch {
    return { message: UNKNOWN_MESSAGE, error_type: "unknown_error" };
  }
}

function summarize(error: Error): string | undefined {
  const stage = ownData(error, "stage");
  if (ownData(error, "name") === "DatabaseIntegrityCheckError" && typeof stage === "string" && INTEGRITY_STAGES.has(stage)) {
    return `Database integrity inspection could not complete during ${stage}.`;
  }
  const message = ownData(error, "message");
  if (typeof message === "string") {
    if (SAFE_MESSAGE_PATTERNS.some(pattern => pattern.test(message))) return message;
    if (message === ISOLATION_REQUIRED) return `${ISOLATION_REQUIRED}; use --quarantine-unreadable-current only after preserving recovery evidence`;
    if (message.startsWith("usage: backup-runner <")) return "Invalid backup command or arguments; check the maintenance guide for required arguments and confirmation flags.";
    if (/^(?:backup |backup restore |restore )configuration validation failed:/.test(message)) {
      const fields = CONFIG_FIELDS.filter(field => message.includes(field));
      return `Backup configuration is invalid; check ${fields.length ? fields.join(", ") : "the configured directories, backup policy and restore master key"}.`;
    }
    if (message.startsWith("insufficient storage headroom:")) return "Insufficient storage headroom; free space for a complete database copy and its safety reserve.";
    if (/^.+: inspection_stage=(?:quick_check|foreign_keys|access_settings|domain|cryptographic|schema)$/.test(message)) return undefined;
    if (/^(?:backup|operational backup|application database|migration backup|restore quarantine) failed application integrity checks:/.test(message)) {
      return "The database failed application integrity checks; preserve the database and select a verified compatible backup.";
    }
    if (/^backup schema \d+ is outside application compatibility \d+-\d+$/.test(message)) {
      return "The backup schema is incompatible with this application; use a matching application version.";
    }
    if (/^(?:backup|database maintenance) lock (?:already exists and )?is stale;/.test(message)) {
      return "A stale maintenance lock requires inspection; stop all writers and use the documented lock inspection and cleanup commands.";
    }
  }
  const code = ownData(error, "code");
  if (typeof code === "string" && Object.hasOwn(NATIVE_MESSAGES, code)) {
    if (code === "ERR_SQLITE_ERROR") {
      const errcode = ownData(error, "errcode");
      const primary = typeof errcode === "number" && Number.isSafeInteger(errcode) && errcode > 0 ? errcode & 0xff : 0;
      if (primary === 5 || primary === 6) return "SQLite database is busy or locked; stop conflicting writers before retrying.";
      if (primary === 11 || primary === 26) return "SQLite data is corrupt or is not a database; preserve the original files and verify the selected backup.";
      if (primary === 14) return "SQLite could not open the database; check that its files and directories exist with the required permissions.";
      if (primary === 13) return "SQLite exhausted database or temporary storage space; check the database volume and temporary storage capacity.";
    }
    return NATIVE_MESSAGES[code];
  }
  if (error instanceof SyntaxError) return "Backup JSON or structured metadata is invalid; inspect the protected source file locally.";
  return undefined;
}

function safeErrorType(error: unknown): string {
  if (!(error instanceof Error)) return "unknown_error";
  const name = ownData(error, "name");
  if (typeof name === "string" && SAFE_ERROR_NAMES.has(name)) return name;
  if (error instanceof AggregateError) return "AggregateError";
  if (error instanceof SyntaxError) return "SyntaxError";
  if (error instanceof TypeError) return "TypeError";
  if (error instanceof RangeError) return "RangeError";
  return "Error";
}

function ownData(value: object, key: string): unknown {
  const property = Object.getOwnPropertyDescriptor(value, key);
  return property && "value" in property ? property.value : undefined;
}
