import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gunzipSync } from "node:zlib";
import { IdentityTransaction } from "../src/database/identity-store.ts";
import { hashPassword } from "../src/identity/crypto.ts";

import {
  createVerifiedDatabaseBackup,
  inspectDatabaseIntegrity,
  type AppDatabase,
} from "../src/database/database.ts";
import { LEGACY_MIGRATIONS_V1_TO_V52 } from "../src/database/legacy-manifest.ts";
import { BASELINE_V54_MIGRATION, UPGRADE_MIGRATIONS, migrationChecksum } from "../src/database/migrations.ts";

// Newer audit inserts cannot populate the legacy event hash. Seed only the
// administrator identity needed by snapshots made before the v53 upgrade.
export async function seedV1Admin(connection: DatabaseSync): Promise<void> {
  const hash = await hashPassword("a-test-only-backup-password");
  new IdentityTransaction(connection).initializeAdmin(hash, Date.now());
}

let cachedV51Ddl: { readonly tablesAndIndexes: string; readonly triggers: string } | undefined;

function loadV51Ddl() {
  if (cachedV51Ddl !== undefined) return cachedV51Ddl;
  const gz = readFileSync(new URL("./fixtures/v51-schema.sql.gz", import.meta.url));
  const full = gunzipSync(gz).toString("utf8");
  const triggerStart = full.indexOf("\nCREATE TRIGGER ");
  if (triggerStart === -1) throw new Error("v51 schema fixture missing trigger section");
  cachedV51Ddl = {
    tablesAndIndexes: full.slice(0, triggerStart),
    triggers: full.slice(triggerStart + 1),
  };
  return cachedV51Ddl;
}

export const APP_LEASE_DDL = `
    CREATE TABLE IF NOT EXISTS app_lease (
      lease_key INTEGER PRIMARY KEY CHECK (lease_key = 1),
      owner_token TEXT NOT NULL,
      owner_pid INTEGER NOT NULL,
      owner_host TEXT NOT NULL,
      acquired_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    ) STRICT;
  `;

const SCHEMA_MIGRATIONS_DDL = `
  CREATE TABLE schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    checksum TEXT,
    applied_at TEXT NOT NULL
  ) STRICT;
`;

const V51_SEED_SQL = `
  INSERT INTO system_metadata (key, value, updated_at)
  VALUES ('instance_id', lower(hex(randomblob(16))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

  INSERT INTO anonymous_password_budget (singleton_key, theoretical_arrival_at, updated_at)
  VALUES (1, 0, 0);

  INSERT INTO audit_chain_state (singleton_key, event_count, last_sequence, last_event_hash)
  VALUES (1, 0, NULL, NULL);

  INSERT INTO ledger_evidence_cleanup_state (singleton_key, scan_after_fingerprint)
  VALUES (1, NULL);

  INSERT INTO ledger_retention_state (
    singleton_key, deleted_observations, pruning, last_completed_at, scan_after_started_at, scan_after_run_id
  ) VALUES (1, 0, 0, NULL, NULL, NULL);

  INSERT INTO order_clock (singleton_key, last_now_ms)
  VALUES (1, CAST(unixepoch('subsec') * 1000 AS INTEGER));

  INSERT INTO runtime_configuration (
    singleton_key, revision, payment_revision, collection_code_payload,
    provider_environment, provider_app_id, provider_account_key,
    provider_timeout_milliseconds, provider_scan_interval_milliseconds,
    provider_maximum_success_age_milliseconds, checkout_key_rotation_days,
    checkout_terminal_observation_seconds, created_at, updated_at,
    provider_safety_lag_milliseconds, backup_interval_seconds, backup_keep_count,
    provider_active_scan_interval_milliseconds, dashboard_chart_type, system_name,
    admin_access, provider_minimum_scan_interval_milliseconds, dashboard_sections,
    checkout_not_found_detail, dashboard_work_items_layout
  ) VALUES (
    1, 0, 0, NULL,
    NULL, NULL, NULL,
    8000, 10000,
    60000, 90,
    86400, CAST(unixepoch('subsec') * 1000 AS INTEGER), CAST(unixepoch('subsec') * 1000 AS INTEGER),
    10000, 86400, 7,
    10000, 'AREA', 'PerPay',
    '{"enabled":false,"cidrs":[]}', 10000,
    '{"summary_cards":true,"trend":true,"site_overview":true,"work_items":true,"recent_orders":true}',
    NULL, 'STACKED'
  );

  INSERT INTO site_defaults (singleton_key, revision, policy, updated_at)
  VALUES (
    1,
    0,
    '{"orders":{"order_ttl_seconds":300,"amount_offset_maximum_cents":99,"amount_reuse_cooldown_seconds":600,"pending_order_limit":null},"display":{"checkout_name":"PerPay","checkout_help_url":null,"checkout_show_product_name":true},"notification_delivery":{"timeout_milliseconds":5000,"maximum_attempts":12,"retry_base_seconds":5,"retry_maximum_seconds":3600}}',
    CAST(unixepoch('subsec') * 1000 AS INTEGER)
  );
`;

export interface CreateV1DatabaseOptions {
  readonly schemaVersion?: 51 | 52 | 53 | 54;
  readonly journalMode?: "WAL" | "DELETE";
  readonly lastStartedVersion?: string | null;
  readonly withCheckoutKey?: boolean;
}

/** Reproduce the released 1.2.0 upgrades before handing the database to 2.0. */
export function advanceV1Fixture(connection: DatabaseSync, target: 52 | 53 | 54 = 54): void {
  const version = Number(connection.prepare("SELECT max(version) AS version FROM schema_migrations").get()!.version);
  connection.exec("PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE");
  try {
    for (const step of UPGRADE_MIGRATIONS.filter((m) => m.version > version && m.version <= target)) {
      connection.exec(step.sql);
      connection.prepare("INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)").run(
        step.version, step.name, migrationChecksum(step), new Date().toISOString(),
      );
    }
    if (connection.prepare("PRAGMA foreign_key_check").get()) throw new Error("legacy fixture has broken references");
    connection.exec("COMMIT");
  } finally {
    if (connection.isTransaction) connection.exec("ROLLBACK");
    connection.exec("PRAGMA foreign_keys = ON");
  }
}

/** Use the exact published schema. v54 fixtures start from the single-row 1.2.0 baseline. */
export function createV1Database(path: string, options: CreateV1DatabaseOptions = {}) {
  const schemaVersion = options.schemaVersion ?? 52;
  const journalMode = options.journalMode ?? "WAL";
  const lastStartedVersion = options.lastStartedVersion === undefined
    ? (schemaVersion === 51 ? "1.0.0" : schemaVersion === 52 ? "1.1.0" : "1.2.0")
    : options.lastStartedVersion;
  const withCheckoutKey = options.withCheckoutKey ?? true;

  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const connection = new DatabaseSync(path, { enableForeignKeyConstraints: true, readBigInts: true });
  connection.exec(`PRAGMA journal_mode = ${journalMode};`);
  connection.exec(APP_LEASE_DDL);
  connection.exec(SCHEMA_MIGRATIONS_DDL);
  const nowIso = new Date().toISOString();
  const insertMigration = connection.prepare(
    "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
  );
  if (schemaVersion === 54) {
    connection.exec(BASELINE_V54_MIGRATION.sql);
    insertMigration.run(54, BASELINE_V54_MIGRATION.name, migrationChecksum(BASELINE_V54_MIGRATION), nowIso);
  } else {
    const ddl = loadV51Ddl();
    connection.exec(ddl.tablesAndIndexes);
    connection.exec(V51_SEED_SQL);
    connection.exec(ddl.triggers);
    for (const entry of LEGACY_MIGRATIONS_V1_TO_V52) {
      if (entry.version > 51) break;
      insertMigration.run(entry.version, entry.name, entry.checksum, nowIso);
    }
    if (schemaVersion !== 51) advanceV1Fixture(connection, schemaVersion);
  }
  if (lastStartedVersion !== null) {
    connection
      .prepare("INSERT INTO system_metadata (key, value, updated_at) VALUES ('last_started_version', ?, ?)")
      .run(lastStartedVersion, nowIso);
  }
  if (withCheckoutKey) {
    connection
      .prepare(
        "INSERT INTO checkout_token_keys (key_version, key_material, activated_at, retired_at) VALUES (1, ?, ?, NULL)",
      )
      .run(randomBytes(32), Date.now());
  }

  const owner = {
    close() { if (connection.isOpen) connection.close(); },
    integrityCheck() { return inspectDatabaseIntegrity(connection); },
    backupDetailed(targetPath: string) { return createVerifiedDatabaseBackup(connection, path, targetPath); },
    read<T>(operation: (db: DatabaseSync) => T): T { return operation(connection); },
    write<T>(operation: (db: DatabaseSync) => T): T {
      connection.exec("BEGIN IMMEDIATE");
      try {
        const result = operation(connection);
        connection.exec("COMMIT");
        return result;
      } catch (error) {
        if (connection.isTransaction) connection.exec("ROLLBACK");
        throw error;
      }
    },
    instanceId: () => String(
      (connection.prepare("SELECT value FROM system_metadata WHERE key = 'instance_id'").get() as { value: string }).value,
    ),
  } as AppDatabase;

  return { connection, owner };
}

/**
 * Creates a minimal pre-v1.0.0 SQLite database (v1..version) for testing that
 * direct startup upgrades and backup restores below v51 are rejected cleanly.
 */
export function createUnsupportedPreV1Database(
  path: string,
  version: number,
  journalMode: "WAL" | "DELETE" = "DELETE",
): void {
  if (version < 1 || version >= 51) {
    throw new Error(`expected pre-v1.0.0 schema version (1..50), got ${version}`);
  }
  mkdirSync(dirname(path), { recursive: true });
  const connection = new DatabaseSync(path, { enableForeignKeyConstraints: true, readBigInts: true });
  try {
    connection.exec(`PRAGMA journal_mode = ${journalMode};`);
    connection.exec(APP_LEASE_DDL);
    connection.exec(SCHEMA_MIGRATIONS_DDL);
    connection.exec(`
      CREATE TABLE system_metadata (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
      INSERT INTO system_metadata (key, value, updated_at)
      VALUES ('instance_id', lower(hex(randomblob(16))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
    `);
    const nowIso = new Date().toISOString();
    const insertMigration = connection.prepare(
      "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
    );
    for (const entry of LEGACY_MIGRATIONS_V1_TO_V52) {
      if (entry.version > version) break;
      insertMigration.run(entry.version, entry.name, entry.checksum, nowIso);
    }
  } finally {
    connection.close();
  }
}
