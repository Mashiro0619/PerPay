import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { migrations } from "../src/database/migrations.ts";
import { MULTI_SITE_SCHEMA_SQL } from "../src/sites/migrations/schema.ts";
import { migrateSiteData } from "../src/sites/migrations/data.ts";
import { SiteStore } from "../src/sites/store.ts";

export function createSiteFixture() {
  const connection = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true, readBigInts: true });
  for (const migration of migrations.filter(migration => migration.version <= 33)) connection.exec(migration.sql);
  connection.exec(`
    DROP TRIGGER IF EXISTS audit_events_linear_chain;
    DROP TRIGGER IF EXISTS audit_events_update_chain_state;
    DROP INDEX IF EXISTS audit_events_previous_hash_unique;
    DROP TABLE IF EXISTS audit_chain_state;
    DROP TABLE audit_events;
    CREATE TABLE audit_events (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE CHECK (length(event_id) = 36),
      occurred_at INTEGER NOT NULL CHECK (occurred_at >= 0),
      actor_type TEXT NOT NULL CHECK (actor_type IN ('SYSTEM', 'ANONYMOUS', 'ADMIN', 'API_CLIENT')),
      actor_id TEXT CHECK (actor_id IS NULL OR length(actor_id) BETWEEN 1 AND 128),
      action TEXT NOT NULL CHECK (length(action) BETWEEN 1 AND 100),
      outcome TEXT NOT NULL CHECK (outcome IN ('SUCCESS', 'FAILURE')),
      subject_type TEXT CHECK (subject_type IS NULL OR length(subject_type) BETWEEN 1 AND 128),
      subject_id TEXT CHECK (subject_id IS NULL OR length(subject_id) BETWEEN 1 AND 128),
      request_id TEXT CHECK (request_id IS NULL OR length(request_id) BETWEEN 1 AND 128),
      remote_address_hash TEXT CHECK (
        remote_address_hash IS NULL OR (
          length(remote_address_hash) = 64 AND
          remote_address_hash = lower(remote_address_hash) AND
          remote_address_hash NOT GLOB '*[^0-9a-f]*'
        )
      ),
      details_json TEXT NOT NULL CHECK (json_valid(details_json) AND length(details_json) <= 8192)
    ) STRICT;
    CREATE TRIGGER audit_events_no_update BEFORE UPDATE ON audit_events
      BEGIN SELECT RAISE(ABORT, 'audit events are append-only'); END;
    CREATE TRIGGER audit_events_no_delete BEFORE DELETE ON audit_events
      BEGIN SELECT RAISE(ABORT, 'audit events are append-only'); END;
  `);
  const instanceId = (connection.prepare("SELECT value FROM system_metadata WHERE key = 'instance_id'").get() as { value: string }).value;
  const masterKey = randomBytes(32);
  const owner = {
    instanceId: () => instanceId,
    read<T>(callback: (database: DatabaseSync) => T): T { return callback(connection); },
    write<T>(callback: (database: DatabaseSync) => T): T {
      connection.exec("BEGIN IMMEDIATE");
      try { const result = callback(connection); connection.exec("COMMIT"); return result; }
      catch (error) { if (connection.isTransaction) connection.exec("ROLLBACK"); throw error; }
    },
  };
  function migrate(key: Uint8Array | undefined = masterKey) {
    return owner.write(database => { database.exec(MULTI_SITE_SCHEMA_SQL); migrateSiteData(database, key); });
  }
  return { connection, masterKey, instanceId, owner, migrate, store: () => new SiteStore(owner, masterKey), close: () => connection.close() };
}
