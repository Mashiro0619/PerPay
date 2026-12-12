import { SANDBOX_PROVIDER_ENDPOINT } from "../settings/model.ts";
import { queueIndex } from "../database/queue-index.ts";

// Callers alias webhook_targets as target. Follow the original order's
// immutable source; an account's current environment must not relabel history.
export const LIVE_NOTIFICATION_TARGET = `NOT EXISTS (
  SELECT 1 FROM payment_orders AS source_order
    JOIN collection_profile_provider_accounts AS profile_source
      ON profile_source.profile_id = source_order.collection_profile_id
    JOIN provider_account_bindings AS source
      ON source.provider_account_key = profile_source.provider_account_key
   WHERE source_order.order_id = target.order_id
     AND source.provider_endpoint = '${SANDBOX_PROVIDER_ENDPOINT}'
)`;

// Keep paused sites and previous origins in the index. They may resume, but
// the current site settings must still allow the target before it is sent.
export const indexPendingWebhooks = queueIndex("outbox_events", `
  CREATE TEMP TABLE pending_webhooks (
    outbox_event_id TEXT PRIMARY KEY, target_id TEXT NOT NULL,
    client_id TEXT NOT NULL, allowed_origin TEXT NOT NULL, created_at INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE INDEX temp.pending_webhooks_site
    ON pending_webhooks(client_id, allowed_origin, created_at, outbox_event_id);
  CREATE INDEX temp.pending_webhooks_time
    ON pending_webhooks(created_at, outbox_event_id);
  CREATE TEMP TRIGGER retire_pending_webhook AFTER INSERT ON main.webhook_deliveries
    WHEN NEW.generation = 1 BEGIN
      DELETE FROM pending_webhooks WHERE outbox_event_id = NEW.outbox_event_id;
    END;
`, `
  INSERT INTO pending_webhooks
    SELECT event.outbox_event_id, target.target_id, target.api_client_id, target.allowed_origin, event.created_at
      FROM outbox_events AS event CROSS JOIN webhook_targets AS target
     WHERE event.rowid > ? AND event.rowid <= ? AND target.order_id = event.aggregate_id
       AND NOT EXISTS (SELECT 1 FROM webhook_deliveries WHERE request_key = event.outbox_event_id AND generation = 1)
       AND (target.target_format = 'NATIVE_JSON_V1' OR event.event_type = 'PAYMENT_CONFIRMED')
       AND ${LIVE_NOTIFICATION_TARGET}
`);
