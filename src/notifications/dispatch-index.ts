// SPDX-License-Identifier: MIT
import type { DatabaseSync } from "node:sqlite";
import { statementFor } from "../database/statement.ts";
import { LIVE_NOTIFICATION_TARGET } from "./live-target.ts";

// Only the single writer schedules deliveries. Index active work on its connection,
// without copying a site's URL into every historical delivery. Settings and account
// bindings can change, so callers still validate those when selecting/claiming.
const ready = new WeakSet<DatabaseSync>();
const active = `SELECT d.delivery_id, t.api_client_id, t.allowed_origin, d.target_id,
    CASE WHEN d.status = 'LEASED' THEN d.lease_expires_at ELSE d.next_attempt_at END,
    d.created_at, d.attempt_count, e.aggregate_version
  FROM main.webhook_deliveries AS d
  CROSS JOIN main.webhook_targets AS t ON t.target_id = d.target_id
  CROSS JOIN main.outbox_events AS e ON e.outbox_event_id = d.outbox_event_id
  WHERE d.status IN ('PENDING', 'RETRY_WAIT', 'LEASED')
    AND e.event_type IN ('PAYMENT_CONFIRMED', 'PAYMENT_DISPUTED')`;

export function prepareDispatchIndex(db: DatabaseSync) {
  if (ready.has(db)) return;
  // A rollback of an outer transaction must never invalidate the ready flag.
  if (db.isTransaction) throw new Error("prepare the notification queue outside a transaction");
  db.exec("SAVEPOINT prepare_dispatch");
  try {
    db.exec(`
      CREATE TEMP TABLE pending_dispatch (
        delivery_id TEXT PRIMARY KEY, client_id TEXT NOT NULL, allowed_origin TEXT NOT NULL,
        target_id TEXT NOT NULL, due_at INTEGER NOT NULL, created_at INTEGER NOT NULL,
        attempt_count INTEGER NOT NULL, order_version INTEGER NOT NULL
      ) WITHOUT ROWID;
      INSERT INTO pending_dispatch ${active};
      CREATE INDEX temp.pending_dispatch_due ON pending_dispatch
        (client_id, allowed_origin, due_at, created_at, delivery_id);
      CREATE INDEX temp.pending_dispatch_attempts ON pending_dispatch
        (client_id, allowed_origin, attempt_count);
      CREATE INDEX temp.pending_dispatch_order ON pending_dispatch
        (target_id, order_version, due_at);
      CREATE TEMP TRIGGER pending_dispatch_insert AFTER INSERT ON main.webhook_deliveries BEGIN
        INSERT INTO pending_dispatch ${active} AND d.delivery_id = NEW.delivery_id;
      END;
      CREATE TEMP TRIGGER pending_dispatch_transition AFTER UPDATE OF status ON main.webhook_deliveries BEGIN
        DELETE FROM pending_dispatch WHERE delivery_id = OLD.delivery_id;
        INSERT INTO pending_dispatch ${active} AND d.delivery_id = NEW.delivery_id;
      END;
      RELEASE prepare_dispatch;
    `);
    ready.add(db);
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK TO prepare_dispatch; RELEASE prepare_dispatch");
    throw error;
  }
}

// Seek into the ordered site keys at the next queued client. An empty range
// visits no sites; a site with a large backlog needs only one eligible target.
const nextSite = statementFor(`
  SELECT site.client_id FROM sites AS site
   WHERE site.client_id BETWEEN
         (SELECT MIN(client_id) FROM temp.pending_dispatch WHERE client_id > $after)
         AND COALESCE($through, (SELECT MAX(client_id) FROM temp.pending_dispatch))
     AND site.deleted_at IS NULL
     AND site.client_id NOT IN (SELECT value FROM json_each($busy))
     AND json_extract(site.configuration, '$.notifications_enabled') = 1
     AND EXISTS (
       SELECT 1 FROM temp.pending_dispatch AS queue
       CROSS JOIN webhook_targets AS target ON target.target_id = queue.target_id
        WHERE queue.client_id = site.client_id
          AND queue.allowed_origin = json_extract(site.configuration, '$.notification_origin')
          AND queue.due_at <= $now AND ${LIVE_NOTIFICATION_TARGET}
     )
   ORDER BY site.client_id LIMIT 1
`);

export function nextDispatchSite(db: DatabaseSync, after: string | null, now: number, busy: ReadonlySet<string>) {
  prepareDispatchIndex(db);
  const query = nextSite(db);
  const excluded = JSON.stringify([...busy]);
  const find = (after: string, through: string | null) => {
    const row = query.get({ after, through, busy: excluded, now }) as { client_id: string } | undefined;
    return row?.client_id ?? null;
  };
  return find(after ?? "", null) ?? (after === null ? null : find("", after));
}
