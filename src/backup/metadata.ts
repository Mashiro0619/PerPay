import { lstatSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { isFileSystemError } from "../infrastructure/storage/fs.ts";
import { DATABASE_COMPATIBILITY } from "../version.ts";

export type SourceStatus = "ready" | "missing" | "empty" | "uninitialized" | "unreadable";

/** A bounded metadata read only. Restore still verifies the full file and deployment key. */
export function readDatabaseMetadata(path: string) {
  let connection: DatabaseSync | undefined;
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink()) return { status: "unreadable" } as const;
    if (stat.size === 0) return { status: "empty" } as const;
    connection = new DatabaseSync(path, { readOnly: true, timeout: 0, defensive: true });
    const row = connection.prepare(
      `SELECT value AS instance_id,
              (SELECT MAX(version) FROM schema_migrations) AS version,
              (SELECT created_at FROM admin_identity WHERE singleton_key = 1) AS initialized_at
         FROM system_metadata WHERE key = 'instance_id'`,
    ).get();
    if (typeof row?.instance_id !== "string" || !/^[0-9a-f]{32}$/u.test(row.instance_id) ||
        !Number.isSafeInteger(row.version) || Number(row.version) < 1) return { status: "unreadable" } as const;
    return {
      status: row.initialized_at === null ? "uninitialized" : "ready",
      initializedAt: row.initialized_at === null ? null : Number(row.initialized_at),
      instanceId: row.instance_id,
      schemaVersion: Number(row.version),
    } as const;
  } catch (error) {
    return { status: isFileSystemError(error, "ENOENT") ? "missing" : "unreadable" } as const;
  } finally {
    connection?.close();
  }
}

export function describeSnapshot(path: string, instanceId?: string) {
  const metadata = readDatabaseMetadata(path);
  if (!("schemaVersion" in metadata)) {
    return { schema_version: null, restore_status: "unreadable" } as const;
  }
  const version = metadata.schemaVersion;
  return {
    schema_version: version,
    restore_status:
      version < DATABASE_COMPATIBILITY.minimum || version > DATABASE_COMPATIBILITY.maximum
        ? "incompatible"
        : instanceId && metadata.instanceId !== instanceId ? "foreign_instance"
        : metadata.status === "uninitialized" ? "uninitialized"
        : "candidate",
  } as const;
}
