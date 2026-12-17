// SPDX-License-Identifier: MIT
import { BASELINE_V54_SQL } from "./baseline-v54.ts";

// The two v54 blocks are frozen published SQL. Never copy triggers from a live database.
function v54Block(start: string, end: string): string {
  const from = BASELINE_V54_SQL.indexOf(start);
  const to = BASELINE_V54_SQL.indexOf(end, from);
  if (from < 0 || to <= from) throw new Error("missing published v54 schema block");
  return BASELINE_V54_SQL.slice(from, to).trimEnd();
}

const orderIndexes = v54Block("CREATE INDEX payment_orders_active_scan_idx", "CREATE UNIQUE INDEX amount_slots_one_active_amount");
const orderTriggers = v54Block("CREATE TRIGGER payment_orders_initial_state", "CREATE TRIGGER amount_slots_valid_insert");
const webhookTargets = v54Block("CREATE TABLE webhook_targets (", "CREATE TABLE webhook_attempts (")
  .replace("CREATE TABLE webhook_targets (", "CREATE TABLE webhook_targets_v55 (")
  .replace("NATIVE_JSON_V1", "NATIVE_JSON_V2");
const webhookGuards = v54Block("CREATE TRIGGER webhook_targets_valid_insert", "CREATE TRIGGER webhook_attempts_valid_update")
  .replace("NATIVE_JSON_V1", "NATIVE_JSON_V2");

// Old orders never recorded whether the merchant allowed the original amount.
// Preserve their actual prices and leave that setting unknown instead of inferring it.
export const V55_SQL = `
CREATE TABLE payment_orders_v55 (
  order_id TEXT PRIMARY KEY CHECK (length(order_id) = 36),
  api_client_id TEXT NOT NULL REFERENCES api_client_config(client_id),
  merchant_order_no TEXT NOT NULL CHECK (
    length(merchant_order_no) BETWEEN 1 AND 64 AND
    merchant_order_no GLOB '[A-Za-z0-9]*' AND
    merchant_order_no NOT GLOB '*[^A-Za-z0-9._-]*'
  ),
  idempotency_key_digest TEXT NOT NULL CHECK (
    length(idempotency_key_digest) = 64 AND
    idempotency_key_digest = lower(idempotency_key_digest) AND
    idempotency_key_digest NOT GLOB '*[^0-9a-f]*'
  ),
  idempotency_key_digest_version INTEGER NOT NULL CHECK (
    idempotency_key_digest_version = 1
  ),
  request_fingerprint TEXT NOT NULL CHECK (
    length(request_fingerprint) = 64 AND
    request_fingerprint = lower(request_fingerprint) AND
    request_fingerprint NOT GLOB '*[^0-9a-f]*'
  ),
  request_fingerprint_version INTEGER NOT NULL CHECK (
    request_fingerprint_version IN (1, 2)
  ),
  requested_amount_cents INTEGER NOT NULL CHECK (
    requested_amount_cents BETWEEN 1 AND 9999999998
  ),
  payable_amount_cents INTEGER NOT NULL CHECK (
    payable_amount_cents BETWEEN 1 AND 9999999999
  ),
  allocation_offset_max_cents INTEGER NOT NULL CHECK (
    allocation_offset_max_cents BETWEEN 0 AND 99
  ),
  received_amount_cents INTEGER CHECK (
    received_amount_cents IS NULL OR
    received_amount_cents BETWEEN 1 AND 9999999999
  ),
  currency TEXT NOT NULL CHECK (currency = 'CNY'),
  product_name TEXT CHECK (product_name IS NULL OR length(product_name) BETWEEN 1 AND 200),
  collection_profile_id TEXT NOT NULL REFERENCES collection_profiles(profile_id),
  checkout_status TEXT NOT NULL CHECK (
    checkout_status IN ('OPEN', 'EXPIRED', 'CLOSED')
  ),
  payment_status TEXT NOT NULL CHECK (
    payment_status IN ('UNPAID', 'CONFIRMED', 'DISPUTED')
  ),
  refund_status TEXT NOT NULL CHECK (
    refund_status IN ('NONE', 'PARTIAL', 'FULL')
  ),
  payment_basis TEXT NOT NULL CHECK (
    payment_basis IN ('NONE', 'INFERRED', 'MANUAL')
  ),
  eligible_from INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  closed_at INTEGER,
  updated_at INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  webhook_target_request_fingerprint TEXT CHECK (
    webhook_target_request_fingerprint IS NULL OR (
      length(webhook_target_request_fingerprint) = 64 AND
      webhook_target_request_fingerprint = lower(webhook_target_request_fingerprint) AND
      webhook_target_request_fingerprint NOT GLOB '*[^0-9a-f]*'
    )
  ),
  note TEXT,
  note_fingerprint TEXT,
  note_fingerprint_version INTEGER,
  return_url TEXT,
  return_url_fingerprint TEXT NOT NULL
    DEFAULT 'e693e547327adfdd93722cbb053560a5df0dbbdb46a55a47d8efd75de4e16320',
  return_url_fingerprint_version INTEGER NOT NULL DEFAULT 1,
  amount_reuse_cooldown_seconds INTEGER NOT NULL DEFAULT 600
    CHECK (amount_reuse_cooldown_seconds BETWEEN 60 AND 3600),
  alipay_account_id TEXT NOT NULL DEFAULT 'default',
  order_origin TEXT NOT NULL CHECK (order_origin IN ('NATIVE', 'EPAY', 'ADMIN_TEST', 'UNATTRIBUTED')),
  allocation_mode TEXT NOT NULL CHECK (allocation_mode IN ('INCREASE', 'DECREASE', 'BIDIRECTIONAL')),
  allocation_prefer_original INTEGER CHECK (allocation_prefer_original IN (0, 1)),
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (
    length(CAST(metadata_json AS BLOB)) <= 4096 AND json_valid(metadata_json) AND json_type(metadata_json) = 'object'
  ),
  UNIQUE (api_client_id, merchant_order_no),
  UNIQUE (api_client_id, idempotency_key_digest),
  CHECK (abs(payable_amount_cents - requested_amount_cents) <= allocation_offset_max_cents),
  CHECK (allocation_mode != 'INCREASE' OR payable_amount_cents >= requested_amount_cents),
  CHECK (allocation_mode != 'DECREASE' OR payable_amount_cents <= requested_amount_cents),
  CHECK (allocation_prefer_original IS NOT 0 OR payable_amount_cents != requested_amount_cents),
  CHECK (eligible_from >= 0 AND eligible_from = created_at),
  CHECK (created_at >= 0 AND created_at < expires_at),
  CHECK (updated_at >= created_at),
  CHECK (
    (checkout_status = 'OPEN' AND closed_at IS NULL) OR
    (
      checkout_status = 'CLOSED' AND
      closed_at >= created_at AND closed_at < expires_at
    ) OR
    (checkout_status = 'EXPIRED' AND closed_at >= expires_at)
  ),
  CHECK (
    (
      payment_status = 'UNPAID' AND
      payment_basis = 'NONE' AND
      received_amount_cents IS NULL
    ) OR
    (
      payment_status = 'CONFIRMED' AND
      payment_basis IN ('INFERRED', 'MANUAL') AND
      received_amount_cents IS NOT NULL
    ) OR
    (
      payment_status = 'DISPUTED' AND
      payment_basis != 'NONE' AND
      received_amount_cents IS NOT NULL
    )
  ),
  CHECK (refund_status = 'NONE' OR payment_status IN ('CONFIRMED', 'DISPUTED'))
) STRICT;

INSERT INTO payment_orders_v55
SELECT original.*,
  CASE
    WHEN epay.order_id IS NOT NULL THEN 'EPAY'
    WHEN target.target_format = 'NATIVE_JSON_V1' OR original.return_url IS NOT NULL THEN 'NATIVE'
    ELSE 'UNATTRIBUTED'
  END,
  'INCREASE', NULL, '{}'
FROM payment_orders AS original
LEFT JOIN epay_orders AS epay ON epay.order_id = original.order_id
LEFT JOIN webhook_targets AS target ON target.order_id = original.order_id;

DROP TABLE payment_orders;
PRAGMA legacy_alter_table = ON;
ALTER TABLE payment_orders_v55 RENAME TO payment_orders;
PRAGMA legacy_alter_table = OFF;

${orderIndexes}
${orderTriggers}

CREATE TRIGGER payment_orders_source_insert
  BEFORE INSERT ON payment_orders
  WHEN NEW.order_origin = 'UNATTRIBUTED' OR NEW.allocation_prefer_original IS NULL
  BEGIN SELECT RAISE(ABORT, 'missing order origin or allocation policy'); END;

CREATE TRIGGER payment_orders_policy_immutable
  BEFORE UPDATE OF order_origin, allocation_mode, allocation_prefer_original, metadata_json ON payment_orders
  BEGIN SELECT RAISE(ABORT, 'order origin, pricing and metadata are immutable'); END;

-- Admin queries cover all sources. The merchant indexes also keep rare native
-- orders directly reachable on sites with extensive EasyPay history.
CREATE INDEX payment_orders_site_created_idx
  ON payment_orders(api_client_id, created_at DESC, order_id DESC);
CREATE INDEX payment_orders_site_status_idx
  ON payment_orders(api_client_id, payment_status, created_at DESC, order_id DESC);
CREATE INDEX payment_orders_native_created_idx
  ON payment_orders(api_client_id, created_at DESC, order_id DESC)
  WHERE order_origin = 'NATIVE';

CREATE INDEX payment_orders_native_status_idx
  ON payment_orders(api_client_id, payment_status, created_at DESC, order_id DESC)
  WHERE order_origin = 'NATIVE';

-- Nonces belong to the retired signing protocol. New nonces span all key versions at the same site.
DROP TABLE api_nonces;
CREATE TABLE api_nonces (
  client_id TEXT NOT NULL,
  key_version INTEGER NOT NULL,
  nonce TEXT NOT NULL CHECK (length(nonce) BETWEEN 16 AND 64 AND nonce NOT GLOB '*[^A-Za-z0-9._-]*'),
  request_timestamp_seconds INTEGER NOT NULL CHECK (request_timestamp_seconds BETWEEN 1 AND 999999999999),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL CHECK (created_at >= 0 AND created_at < expires_at),
  PRIMARY KEY (client_id, nonce),
  FOREIGN KEY (client_id, key_version) REFERENCES api_client_keys(client_id, key_version),
  CHECK (expires_at = (request_timestamp_seconds * 1000) + 301000)
) STRICT;
CREATE INDEX api_nonces_expiry_idx ON api_nonces(expires_at);

CREATE TABLE site_secret_grace (
  client_id TEXT NOT NULL REFERENCES sites(client_id),
  secret_name TEXT NOT NULL CHECK (secret_name IN ('api_secret', 'webhook_secret')),
  secret_version INTEGER NOT NULL CHECK (secret_version > 0),
  key_version INTEGER NOT NULL CHECK (key_version > 0),
  key_id TEXT NOT NULL CHECK (length(key_id) = 36),
  cipher_version INTEGER NOT NULL CHECK (cipher_version = 1),
  nonce BLOB NOT NULL CHECK (length(nonce) = 12),
  ciphertext BLOB NOT NULL,
  authentication_tag BLOB NOT NULL CHECK (length(authentication_tag) = 16),
  secret_fingerprint TEXT NOT NULL CHECK (length(secret_fingerprint) = 64),
  expires_at INTEGER NOT NULL CHECK (expires_at > 0),
  PRIMARY KEY (client_id, secret_name)
) STRICT;

-- Key replacement needs the master key. Complete it once after the key guard succeeds.
INSERT INTO system_metadata(key,value,updated_at)
  SELECT 'native_key_upgrade_pending', '1', strftime('%Y-%m-%dT%H:%M:%fZ','now')
  WHERE EXISTS (SELECT 1 FROM site_secrets);
INSERT INTO system_metadata(key,value,updated_at)
  VALUES ('native_cursor_generation', lower(hex(randomblob(16))), strftime('%Y-%m-%dT%H:%M:%fZ','now'));

-- Snapshot facts stay in the immutable outbox. Persist an independent order for merchant sync.
CREATE TABLE native_event_log (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE REFERENCES outbox_events(outbox_event_id),
  client_id TEXT NOT NULL REFERENCES api_client_config(client_id),
  order_id TEXT NOT NULL REFERENCES payment_orders(order_id)
) STRICT;
INSERT INTO native_event_log(event_id, client_id, order_id)
  SELECT e.outbox_event_id, o.api_client_id, o.order_id
    FROM outbox_events e JOIN payment_orders o ON o.order_id = e.aggregate_id
   WHERE o.order_origin = 'NATIVE' AND e.event_type IN ('PAYMENT_CONFIRMED', 'PAYMENT_DISPUTED')
   ORDER BY e.rowid;
CREATE INDEX native_event_log_site_idx ON native_event_log(client_id,sequence);
CREATE INDEX native_event_log_order_idx ON native_event_log(client_id,order_id,sequence);
CREATE TRIGGER native_event_append AFTER INSERT ON outbox_events
  WHEN NEW.event_type IN ('PAYMENT_CONFIRMED','PAYMENT_DISPUTED')
  BEGIN
    INSERT INTO native_event_log(event_id,client_id,order_id)
      SELECT NEW.outbox_event_id, api_client_id, order_id FROM payment_orders
      WHERE order_id = NEW.aggregate_id AND order_origin = 'NATIVE';
  END;
CREATE TRIGGER native_event_no_update BEFORE UPDATE ON native_event_log
  BEGIN SELECT RAISE(ABORT, 'native event order is immutable'); END;
CREATE TRIGGER native_event_no_delete BEFORE DELETE ON native_event_log
  BEGIN SELECT RAISE(ABORT, 'native events cannot be deleted'); END;

-- Target URL commitments and historical attempts remain intact. Future sends use v2 exclusively.
${webhookTargets}
INSERT INTO webhook_targets_v55
  SELECT target_id,order_id,api_client_id,
    CASE target_format WHEN 'NATIVE_JSON_V1' THEN 'NATIVE_JSON_V2' ELSE target_format END,
    target_url,allowed_origin,url_fingerprint,request_fingerprint,request_fingerprint_version,created_at
  FROM webhook_targets;
DROP TRIGGER webhook_attempts_valid_insert;
DROP TABLE webhook_targets;
PRAGMA legacy_alter_table = ON;
ALTER TABLE webhook_targets_v55 RENAME TO webhook_targets;
PRAGMA legacy_alter_table = OFF;
CREATE INDEX webhook_targets_client_idx ON webhook_targets(api_client_id,created_at,target_id);
${webhookGuards}
DROP TRIGGER webhook_attempts_site_key_guard;
${v54Block("CREATE TRIGGER webhook_attempts_site_key_guard", "CREATE TRIGGER webhook_deliveries_epay_event_guard")}
ALTER TABLE webhook_attempts ADD COLUMN native_version INTEGER CHECK (native_version IS NULL OR native_version = 2);
ALTER TABLE webhook_attempts ADD COLUMN previous_key_id TEXT CHECK (previous_key_id IS NULL OR length(previous_key_id) = 36);
CREATE TRIGGER webhook_attempts_signatures_immutable
  BEFORE UPDATE OF native_version, previous_key_id ON webhook_attempts
  BEGIN SELECT RAISE(ABORT, 'attempt signing evidence is immutable'); END;

CREATE TABLE admin_api_tokens (
  token_id TEXT PRIMARY KEY CHECK (length(token_id) = 36),
  token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64 AND token_hash NOT GLOB '*[^a-f0-9]*'),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
  prefix TEXT NOT NULL CHECK (length(prefix) = 15 AND substr(prefix,1,7) = 'pp_adm_'),
  scopes TEXT NOT NULL CHECK (scopes IN ('["read"]','["operate"]','["secrets"]',
    '["read","operate"]','["read","secrets"]','["operate","secrets"]','["read","operate","secrets"]')),
  created_by TEXT NOT NULL CHECK (length(created_by) BETWEEN 1 AND 128),
  created_at INTEGER NOT NULL CHECK (created_at >= 0),
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
  revoked_at INTEGER CHECK (revoked_at IS NULL OR revoked_at >= created_at),
  last_used_at INTEGER CHECK (last_used_at IS NULL OR last_used_at BETWEEN created_at AND expires_at - 1),
  last_ip_hash TEXT CHECK (last_ip_hash IS NULL OR (length(last_ip_hash) = 64 AND last_ip_hash NOT GLOB '*[^a-f0-9]*')),
  CHECK ((last_used_at IS NULL) = (last_ip_hash IS NULL))
) STRICT;
CREATE TRIGGER admin_api_tokens_identity_immutable
  BEFORE UPDATE OF token_id,token_hash,name,prefix,scopes,created_by,created_at,expires_at ON admin_api_tokens
  BEGIN SELECT RAISE(ABORT, 'admin token identity is immutable'); END;
CREATE TRIGGER admin_api_tokens_revocation_final
  BEFORE UPDATE ON admin_api_tokens WHEN OLD.revoked_at IS NOT NULL
  BEGIN SELECT RAISE(ABORT, 'revoked admin tokens are immutable'); END;
`;

export const BASELINE_V55_SQL = `${BASELINE_V54_SQL}\n\n${V55_SQL}`;
