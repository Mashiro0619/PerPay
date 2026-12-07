import { DatabaseSync } from "node:sqlite";
import { migrations } from "../src/database/migrations.ts";
import { appendAuditEvent, type AuditInput } from "../src/database/identity-store.ts";
import { CORE_AUDIT_SCHEMA_SQL } from "../src/audit/core-schema.ts";
import { ACTIVITY_SCHEMA_SQL } from "../src/audit/activity-schema.ts";
import { createActivityEvent, persistActivityEvent, type ActivityEventInput } from "../src/audit/activity.ts";

export const AUDIT_TEST_NOW = Date.UTC(2026, 10, 1, 12);
export function auditQueryFixture(legacy?: AuditInput, path = ":memory:") {
  const connection = new DatabaseSync(path, { readBigInts: true });
  connection.exec(migrations[0]!.sql);
  connection.exec(migrations[1]!.sql);
  connection.exec(`
    DROP TRIGGER IF EXISTS audit_events_linear_chain;
    DROP INDEX IF EXISTS audit_events_previous_hash_unique;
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
  const legacyEvent = legacy ? appendAuditEvent(connection, legacy) : null;
  connection.exec(CORE_AUDIT_SCHEMA_SQL + ACTIVITY_SCHEMA_SQL);
  connection.exec(`
    DROP INDEX IF EXISTS activity_external_receipts_retention_idx;
    DROP TABLE IF EXISTS activity_external_receipts;
    DROP TABLE IF EXISTS activity_import_sources;
  `);
  const database = {
    read<T>(operation: (db: DatabaseSync) => T): T { return operation(connection); },
    write<T>(operation: (db: DatabaseSync) => T): T {
      connection.exec("BEGIN IMMEDIATE");
      try { const result = operation(connection); connection.exec("COMMIT"); return result; }
      catch (error) { connection.exec("ROLLBACK"); throw error; }
    },
  };
  return {
    connection, database, legacyEvent,
    core(input: Partial<AuditInput> = {}) {
      return database.write(db => appendAuditEvent(db, { occurredAt: AUDIT_TEST_NOW, actorType: "ADMIN", actorId: "admin", action: "settings.display_updated", outcome: "SUCCESS", ...input }));
    },
    activity(input: Partial<ActivityEventInput> = {}) {
      const event = createActivityEvent({ action: "http.request", sourceType: "HTTP", occurredAt: AUDIT_TEST_NOW, ...input }, AUDIT_TEST_NOW);
      database.write(db => persistActivityEvent(db, event));
      return event;
    },
    close() { connection.close(); },
  };
}
