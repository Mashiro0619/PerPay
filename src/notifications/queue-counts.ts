import type { DatabaseSync } from "node:sqlite";
import { SANDBOX_PROVIDER_ENDPOINT } from "../settings/model.ts";

// Targets and order profiles are immutable. Keep mutable site settings and
// account bindings out of the counters so a change takes effect on the next read.
const initialized = new WeakSet<DatabaseSync>();
const scope = `
  SELECT target.target_id, target.api_client_id, target.allowed_origin, orders.collection_profile_id
    FROM main.webhook_targets AS target
    JOIN main.payment_orders AS orders ON orders.order_id = target.order_id`;
const groups = `
  SELECT api_client_id, allowed_origin, collection_profile_id, delivery.status, COUNT(*) AS n
    FROM main.webhook_deliveries AS delivery
    CROSS JOIN (${scope}) AS target ON target.target_id = delivery.target_id
   WHERE delivery.status IN ('PENDING', 'LEASED', 'RETRY_WAIT', 'DEAD_LETTER')
     AND (delivery.status != 'DEAD_LETTER' OR NOT EXISTS (
       SELECT 1 FROM main.webhook_deliveries AS next
        WHERE next.predecessor_delivery_id = delivery.delivery_id
     ))
   GROUP BY api_client_id, allowed_origin, collection_profile_id, delivery.status`;

const addCurrent = `
  INSERT INTO delivery_counts
    SELECT api_client_id, allowed_origin, collection_profile_id, NEW.status, 1
      FROM (${scope}) WHERE target_id = NEW.target_id AND NEW.status != 'ACKNOWLEDGED'
    ON CONFLICT DO UPDATE SET n = n + 1;`;

function removePrevious(status: string) {
  return `
    UPDATE delivery_counts SET n = n - 1
     WHERE (api_client_id, allowed_origin, collection_profile_id, status) = (
       SELECT api_client_id, allowed_origin, collection_profile_id, ${status}
         FROM (${scope}) WHERE target_id = NEW.target_id
     );`;
}

function initialize(db: DatabaseSync): void {
  db.exec("SAVEPOINT prepare_delivery_counts");
  try {
    // Deliveries cannot be deleted. A new generation retires its predecessor
    // only if that predecessor was dead, never an acknowledged delivery.
    db.exec(`
      CREATE TEMP TABLE delivery_counts (
        api_client_id TEXT NOT NULL, allowed_origin TEXT NOT NULL,
        collection_profile_id TEXT NOT NULL, status TEXT NOT NULL,
        n INTEGER NOT NULL CHECK (n >= 0),
        PRIMARY KEY (api_client_id, allowed_origin, collection_profile_id, status)
      ) WITHOUT ROWID;
      INSERT INTO delivery_counts ${groups};
      CREATE TEMP TRIGGER delivery_counts_insert AFTER INSERT ON main.webhook_deliveries BEGIN
        ${addCurrent}
      END;
      CREATE TEMP TRIGGER delivery_counts_retire AFTER INSERT ON main.webhook_deliveries
        WHEN NEW.predecessor_delivery_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM main.webhook_deliveries
           WHERE delivery_id = NEW.predecessor_delivery_id AND status = 'DEAD_LETTER'
        ) BEGIN
        ${removePrevious("'DEAD_LETTER'")}
      END;
      CREATE TEMP TRIGGER delivery_counts_transition AFTER UPDATE OF status ON main.webhook_deliveries
        WHEN OLD.status != NEW.status BEGIN
        ${removePrevious("OLD.status")}
        ${addCurrent}
      END;
      RELEASE prepare_delivery_counts;
    `);
    initialized.add(db);
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK TO prepare_delivery_counts; RELEASE prepare_delivery_counts");
    throw error;
  }
}

export function activeDeliveryCounts(db: DatabaseSync) {
  // A caller's rollback must not leave a JS flag pointing at a rolled-back table.
  if (!initialized.has(db) && !db.isTransaction) initialize(db);
  return db.prepare(`
    SELECT COALESCE(SUM(n) FILTER (WHERE status = 'PENDING'), 0) AS queued,
           COALESCE(SUM(n) FILTER (WHERE status = 'LEASED'), 0) AS leased,
           COALESCE(SUM(n) FILTER (WHERE status = 'RETRY_WAIT'), 0) AS retry_wait,
           COALESCE(SUM(n) FILTER (WHERE status = 'DEAD_LETTER'), 0) AS dead
      FROM ${initialized.has(db) ? "temp.delivery_counts" : `(${groups})`} AS counts
     WHERE n > 0 AND (status = 'DEAD_LETTER' OR (
       EXISTS (
         SELECT 1 FROM main.sites AS site WHERE site.client_id = counts.api_client_id
           AND site.deleted_at IS NULL AND json_extract(site.configuration, '$.notifications_enabled') = 1
           AND json_extract(site.configuration, '$.notification_origin') = counts.allowed_origin
       ) AND NOT EXISTS (
         SELECT 1 FROM main.collection_profile_provider_accounts AS profile
           JOIN main.provider_account_bindings AS source USING (provider_account_key)
          WHERE profile.profile_id = counts.collection_profile_id
            AND source.provider_endpoint = ?
       )
     ))
  `).get(SANDBOX_PROVIDER_ENDPOINT);
}
