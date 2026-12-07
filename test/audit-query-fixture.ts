import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { BASELINE_V53_SQL } from "../src/database/baseline-v53.ts";
import { appendAuditEvent, type AuditInput } from "../src/database/identity-store.ts";
import { createActivityEvent, persistActivityEvent, type ActivityEventInput } from "../src/audit/activity.ts";

export const AUDIT_TEST_NOW = Date.UTC(2026, 10, 1, 12);
export function auditQueryFixture(legacy?: AuditInput, path = ":memory:") {
  const connection = new DatabaseSync(path, { readBigInts: true });
  connection.exec(BASELINE_V53_SQL);
  const legacyEvent = legacy
    ? (() => {
        const eventId = randomUUID();
        const result = connection.prepare(`
          INSERT INTO audit_events (
            event_id, occurred_at, actor_type, actor_id, action, outcome,
            subject_type, subject_id, request_id, remote_address_hash, details_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          eventId,
          legacy.occurredAt,
          legacy.actorType,
          legacy.actorId ?? null,
          legacy.action,
          legacy.outcome,
          legacy.subjectType ?? null,
          legacy.subjectId ?? null,
          legacy.requestId ?? null,
          legacy.remoteAddressHash ?? null,
          JSON.stringify(legacy.details ?? {}),
        );
        return { sequence: Number(result.lastInsertRowid), eventId };
      })()
    : null;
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
