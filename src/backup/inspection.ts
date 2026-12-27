// SPDX-License-Identifier: MIT
import type { DatabaseSync } from "node:sqlite";

import { verifyAlipayAccountSecrets } from "../alipay-accounts/integrity.ts";
import { openIntegrityDatabase, tableExists } from "../database/connection.ts";
import { hasLiveLease } from "../database/lease.ts";
import { assertDatabaseIntegrity, DatabaseIntegrityCheckError } from "../database/database.ts";
import { RuntimeSecretCipher, type EncryptedSecret } from "../settings/crypto.ts";
import { DATABASE_COMPATIBILITY } from "../version.ts";
import { inspectBackupFile, INSTANCE_ID_PATTERN } from "./files.ts";

export class LegacyBackupError extends Error {}

/** Verify the deployment key before any restore operation claims the live database. */
export function assertBackupMasterKey(
  database: DatabaseSync,
  masterKey: Uint8Array,
  required: boolean,
): string | null {
  if (masterKey === undefined) {
    throw new Error("deployment master key is required to restore a backup");
  }
  if (masterKey.byteLength !== 32) {
    throw new RangeError("restore master key must contain exactly 32 bytes");
  }
  if (!tableExists(database, "runtime_master_key_guard")) {
    if (!required) return null;
    throw new Error("selected backup does not contain a runtime master key guard");
  }
  const instance = database.prepare(
    "SELECT value FROM system_metadata WHERE key = 'instance_id'",
  ).get() as { readonly value: string } | undefined;
  if (instance === undefined || !INSTANCE_ID_PATTERN.test(instance.value)) {
    throw new Error("selected backup is missing a valid instance identity");
  }
  const guard = database.prepare(
    `SELECT cipher_version, nonce, ciphertext, authentication_tag
       FROM runtime_master_key_guard WHERE singleton_key = 1`,
  ).get() as {
    readonly cipher_version: bigint | number;
    readonly nonce: Uint8Array;
    readonly ciphertext: Uint8Array;
    readonly authentication_tag: Uint8Array;
  } | undefined;
  if (guard === undefined) {
    if (!required) {
      const encryptedSecret = tableExists(database, "runtime_secrets")
        ? database.prepare("SELECT 1 AS present FROM runtime_secrets LIMIT 1").get()
        : undefined;
      if (encryptedSecret === undefined) return null;
    }
    throw new Error("selected backup is missing its runtime master key guard");
  }
  const encrypted: EncryptedSecret = {
    cipherVersion: Number(guard.cipher_version) as 1,
    nonce: Buffer.from(guard.nonce),
    ciphertext: Buffer.from(guard.ciphertext),
    authenticationTag: Buffer.from(guard.authentication_tag),
  };
  const cipher = new RuntimeSecretCipher(masterKey, instance.value);
  cipher.verifyGuard(encrypted);
  verifyAlipayAccountSecrets(database, cipher);
  return instance.value;
}

function versionOf(database: DatabaseSync): number {
  return Number(database.prepare("SELECT max(version) AS version FROM schema_migrations").get()?.version ?? NaN);
}

function incompatibleVersion(version: number): string {
  return `backup schema ${version} is outside application compatibility ` +
    `${DATABASE_COMPATIBILITY.minimum}-${DATABASE_COMPATIBILITY.maximum}`;
}

type Inspection = { kind: "repository" | "quarantine" } | { kind: "restore"; now: number };

/** Keep one read snapshot per inspection. Staging, publication and recovery
 * still open and verify their own files independently. */
function readVerifiedBackup<T>(
  path: string,
  label: string,
  check: Inspection,
  read: (database: DatabaseSync, version: number) => T,
): T {
  const database = openIntegrityDatabase(path, {
    readOnly: true,
    enableForeignKeyConstraints: true,
    timeout: 5_000,
    readBigInts: true,
    defensive: true,
  });
  try {
    database.exec("BEGIN");
    const journal = database.prepare("PRAGMA journal_mode").get()?.journal_mode;
    if (typeof journal !== "string" || journal.toLowerCase() !== "delete") {
      throw new Error(`${label} must use self-contained DELETE journal mode`);
    }
    // Only intact legacy archives are exempt from retention. Supported
    // databases already run quick_check as part of the full inspection.
    let version: number | undefined;
    if (check.kind === "repository" && tableExists(database, "schema_migrations")) {
      version = versionOf(database);
      if (Number.isSafeInteger(version) && version >= 1 && version < DATABASE_COMPATIBILITY.minimum &&
          database.prepare("PRAGMA quick_check").get()?.quick_check === "ok") {
        throw new LegacyBackupError(incompatibleVersion(version));
      }
    }
    assertDatabaseIntegrity(database, `${label} failed application integrity checks`, {
      allowRecoverableAdminAccess: check.kind !== "quarantine",
    });
    version ??= versionOf(database);
    if (!Number.isSafeInteger(version) || version < 1) throw new Error(`${label} schema version is invalid`);
    if (check.kind === "restore" && hasLiveLease(database, check.now)) {
      throw new Error(`${label} contains a live application lease`);
    }
    return read(database, version);
  } finally {
    database.close();
  }
}

export function inspectQuarantine(path: string): number {
  return readVerifiedBackup(path, "restore quarantine", { kind: "quarantine" }, (_, version) => version);
}

export function inspectRestoreImage(path: string, now: number, label: string): number {
  return readVerifiedBackup(path, label, { kind: "restore", now }, (_, version) => version);
}

/** Pre-migration copies may predate the deployment-key guard. */
export function inspectRestoreSource(
  path: string,
  now: number,
  masterKey: Uint8Array,
  migration?: { version: number; mismatch: string },
) {
  const label = migration ? "migration backup" : "operational backup";
  return readVerifiedBackup(path, label, { kind: "restore", now }, (database, schemaVersion) => {
    if (migration && schemaVersion !== migration.version) throw new Error(migration.mismatch);
    const instanceId = assertBackupMasterKey(database, masterKey, !migration);
    return { schemaVersion, instanceId };
  });
}

export interface RestoreRequirements {
  readonly identity?: string | undefined;
  readonly requireInitialized?: boolean | undefined;
  readonly now: number;
  readonly expectedSchemaVersion?: number | null | undefined;
  readonly expectedInstanceId?: string | null | undefined;
  readonly masterKey?: Uint8Array | undefined;
}

function checkStoredBackup(database: DatabaseSync, version: number, options?: RestoreRequirements): string {
  if (version < DATABASE_COMPATIBILITY.minimum || version > DATABASE_COMPATIBILITY.maximum) {
    throw new Error(incompatibleVersion(version));
  }
  if (options?.expectedSchemaVersion != null && version !== options.expectedSchemaVersion) {
    throw new Error("backup schema version does not match recorded backup state");
  }
  const instanceId = database.prepare("SELECT value FROM system_metadata WHERE key = 'instance_id'").get()?.value;
  if (typeof instanceId !== "string" || !INSTANCE_ID_PATTERN.test(instanceId)) {
    throw new Error("backup application instance ID is invalid");
  }
  const lease = database.prepare("SELECT COUNT(*) AS count FROM app_lease").get();
  if (Number(lease?.count ?? -1) !== 0) throw new Error("backup contains an application lease");
  if (options?.expectedInstanceId != null && instanceId !== options.expectedInstanceId) {
    throw new Error("backup application instance ID does not match recorded backup state");
  }
  if (options?.masterKey !== undefined) assertBackupMasterKey(database, options.masterKey, true);
  return instanceId;
}

export function inspectStoredBackup(path: string) {
  try {
    return readVerifiedBackup(path, "backup", { kind: "repository" }, (database, schemaVersion) => {
      const instanceId = checkStoredBackup(database, schemaVersion);
      const initialized = database.prepare("SELECT 1 FROM admin_identity WHERE singleton_key = 1").get() !== undefined;
      return { schemaVersion, instanceId, initialized };
    });
  } catch (error) {
    // Repository listings report SQLite's own quick_check execution error.
    if (error instanceof Error && error.cause instanceof DatabaseIntegrityCheckError && error.cause.stage === "quick_check") {
      throw error.cause.cause;
    }
    throw error;
  }
}

export function verifyBackupRestoreReadiness(path: string, options: RestoreRequirements): void {
  // A WAL or replacement can arrive during the hash or worker startup.
  if (options.identity !== undefined && inspectBackupFile(path) !== options.identity) {
    throw new Error("backup changed during verification");
  }
  readVerifiedBackup(path, "backup", { kind: "restore", now: options.now }, (database, version) => {
    checkStoredBackup(database, version, options);
    if (options.requireInitialized &&
        database.prepare("SELECT created_at FROM admin_identity WHERE singleton_key = 1").get()?.created_at == null) {
      throw new Error("备份缺少管理员或无法读取。");
    }
  });
}
