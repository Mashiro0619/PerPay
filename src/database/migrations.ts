import { createHash } from "node:crypto";
import { BASELINE_V53_SQL } from "./baseline-v53.ts";
import { BASELINE_V55_SQL, V55_SQL } from "./baseline-v55.ts";
import { BASELINE_V56_SQL, V56_SQL } from "./baseline-v56.ts";
import {
  BASELINE_V54_SQL,
  V54_CHECKOUT_THEMES_AND_ASSETS_SQL,
} from "./baseline-v54.ts";

export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

/** Stable catalog checksum used to detect edited migration definitions at startup. */
export function migrationChecksum(migration: Migration): string {
  return createHash("sha256")
    .update(`${migration.version}\0${migration.name}\0${migration.sql}`, "utf8")
    .digest("hex");
}

/** Historical v53 baseline retained for verifying v53 pre-migration backups and upgrades. */
export const BASELINE_V53_MIGRATION: Migration = Object.freeze({
  version: 53,
  name: "v53_baseline",
  sql: BASELINE_V53_SQL,
});

/** Historical single-step v54 databases have a different first row from upgraded ones. */
export const BASELINE_V54_MIGRATION: Migration = Object.freeze({
  version: 54,
  name: "v54_baseline",
  sql: BASELINE_V54_SQL,
});

export const BASELINE_V55_MIGRATION: Migration = Object.freeze({
  version: 55,
  name: "v55_baseline",
  sql: BASELINE_V55_SQL,
});

export const BASELINE_V56_MIGRATION: Migration = Object.freeze({
  version: 56,
  name: "v56_baseline",
  sql: BASELINE_V56_SQL,
});

/** The older steps remain immutable for checksum verification of previously upgraded databases. */
export const UPGRADE_MIGRATIONS: readonly Migration[] = Object.freeze([
  {
    version: 52,
    name: "checkout_display_v2_contract",
    sql: `
      INSERT INTO system_metadata (key, value, updated_at)
      VALUES ('site_display_schema_version', '2', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;
    `,
  },
  {
    version: 53,
    name: "v1_2_schema_cleanup",
    sql: `
      INSERT INTO system_metadata (key, value, updated_at)
      SELECT 'legacy_history_archived', '1', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE EXISTS (SELECT 1 FROM history_archives)
      ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = excluded.updated_at;

      DROP TRIGGER IF EXISTS alipay_accounts_archived_history_guard;
      DROP TRIGGER IF EXISTS sites_archived_history_guard;
      DROP TRIGGER IF EXISTS admin_operation_log_archived_identity_guard;
      DROP TRIGGER IF EXISTS financial_operations_archived_identity_guard;
      DROP TRIGGER IF EXISTS ledger_conflict_operations_archived_identity_guard;
      DROP TRIGGER IF EXISTS amount_slots_archived_cooldown_guard;

      DROP TRIGGER IF EXISTS amount_slots_generation_step;
      CREATE TRIGGER amount_slots_generation_step
        BEFORE INSERT ON amount_slots
        WHEN NEW.generation != COALESCE((
          SELECT MAX(generation) FROM amount_slots
           WHERE alipay_account_id = NEW.alipay_account_id
             AND payable_amount_cents = NEW.payable_amount_cents
        ), 0) + 1
        BEGIN SELECT RAISE(ABORT, 'amount slot generation must advance exactly once'); END;

      CREATE TABLE archived_order_keys_v53 (
        order_id TEXT PRIMARY KEY,
        archive_id TEXT NOT NULL,
        api_client_id TEXT NOT NULL,
        merchant_order_digest BLOB NOT NULL CHECK(length(merchant_order_digest) = 32),
        idempotency_key_digest TEXT NOT NULL,
        UNIQUE(api_client_id, merchant_order_digest),
        UNIQUE(api_client_id, idempotency_key_digest)
      ) STRICT;
      INSERT INTO archived_order_keys_v53 (
        order_id, archive_id, api_client_id, merchant_order_digest, idempotency_key_digest
      )
      SELECT order_id, archive_id, api_client_id, merchant_order_digest, idempotency_key_digest
        FROM archived_order_keys;
      DROP TABLE archived_order_keys;
      ALTER TABLE archived_order_keys_v53 RENAME TO archived_order_keys;
      CREATE TRIGGER archived_order_keys_no_delete
      BEFORE DELETE ON archived_order_keys
      BEGIN
        SELECT RAISE(ABORT, 'archived order identities cannot be reused');
      END;
      CREATE TRIGGER archived_order_keys_no_update
      BEFORE UPDATE ON archived_order_keys
      BEGIN
        SELECT RAISE(ABORT, 'archived order identities are immutable');
      END;

      CREATE TABLE archived_ledger_keys_v53 (
        ledger_entry_id TEXT PRIMARY KEY,
        archive_id TEXT NOT NULL,
        provider_account_key TEXT NOT NULL,
        external_event_digest BLOB NOT NULL CHECK(length(external_event_digest) = 32),
        semantic_fingerprint TEXT NOT NULL,
        payment_settled INTEGER NOT NULL CHECK(payment_settled IN (0, 1)),
        UNIQUE(provider_account_key, external_event_digest)
      ) STRICT;
      INSERT INTO archived_ledger_keys_v53 (
        ledger_entry_id, archive_id, provider_account_key, external_event_digest,
        semantic_fingerprint, payment_settled
      )
      SELECT ledger_entry_id, archive_id, provider_account_key, external_event_digest,
             semantic_fingerprint, payment_settled
        FROM archived_ledger_keys;
      DROP TABLE archived_ledger_keys;
      ALTER TABLE archived_ledger_keys_v53 RENAME TO archived_ledger_keys;
      CREATE TRIGGER archived_ledger_keys_no_delete
      BEFORE DELETE ON archived_ledger_keys
      BEGIN
        SELECT RAISE(ABORT, 'archived ledger identities cannot be reused');
      END;
      CREATE TRIGGER archived_ledger_keys_no_update
      BEFORE UPDATE ON archived_ledger_keys
      BEGIN
        SELECT RAISE(ABORT, 'archived ledger identities are immutable');
      END;
      CREATE TRIGGER alipay_accounts_archived_history_guard
      BEFORE UPDATE OF deleted_at ON alipay_accounts
      WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
        AND EXISTS (
          SELECT 1
            FROM archived_ledger_keys AS archived
            JOIN alipay_account_generations AS generation USING(provider_account_key)
           WHERE generation.account_id = OLD.account_id
        )
      BEGIN
        SELECT RAISE(ABORT, 'Alipay accounts with archived history cannot be deleted');
      END;
      CREATE TRIGGER sites_archived_history_guard
      BEFORE UPDATE OF deleted_at ON sites
      WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
        AND EXISTS (
          SELECT 1
            FROM archived_order_keys
           WHERE api_client_id = OLD.client_id
        )
      BEGIN
        SELECT RAISE(ABORT, 'sites with archived history cannot be deleted');
      END;

      DROP INDEX IF EXISTS ledger_request_checkpoints_archive_idx;
      DROP TABLE IF EXISTS ledger_request_checkpoints;
      DROP TABLE IF EXISTS ledger_request_archive_watermarks;
      DROP TABLE IF EXISTS archived_operation_keys;
      DROP TABLE IF EXISTS archived_admin_operation_keys;
      DROP TABLE IF EXISTS archived_amount_slot_anchors;
      DROP TABLE IF EXISTS history_archives;

      CREATE TABLE runtime_configuration_v53 (
        singleton_key INTEGER PRIMARY KEY CHECK (singleton_key = 1),
        revision INTEGER NOT NULL CHECK (revision >= 0),
        payment_revision INTEGER NOT NULL CHECK (
          payment_revision >= 0 AND payment_revision <= revision
        ),
        collection_code_payload TEXT CHECK (
          collection_code_payload IS NULL OR (
            length(collection_code_payload) >= 8 AND
            length(CAST(collection_code_payload AS BLOB)) <= 2331
          )
        ),
        provider_environment TEXT CHECK (
          provider_environment IS NULL OR
          provider_environment IN ('PRODUCTION', 'SANDBOX')
        ),
        provider_app_id TEXT CHECK (
          provider_app_id IS NULL OR (
            length(provider_app_id) BETWEEN 1 AND 64 AND
            provider_app_id GLOB '[A-Za-z0-9]*' AND
            provider_app_id NOT GLOB '*[^A-Za-z0-9._-]*'
          )
        ),
        provider_account_key TEXT REFERENCES provider_account_bindings(provider_account_key),
        provider_timeout_milliseconds INTEGER NOT NULL CHECK (
          provider_timeout_milliseconds BETWEEN 1000 AND 120000
        ),
        provider_scan_interval_milliseconds INTEGER NOT NULL CHECK (
          provider_scan_interval_milliseconds BETWEEN 5000 AND 3600000
        ),
        provider_maximum_success_age_milliseconds INTEGER NOT NULL CHECK (
          provider_maximum_success_age_milliseconds BETWEEN 10000 AND 86400000 AND
          provider_maximum_success_age_milliseconds >= provider_scan_interval_milliseconds * 2
        ),
        checkout_key_rotation_days INTEGER NOT NULL CHECK (
          checkout_key_rotation_days BETWEEN 1 AND 3650
        ),
        checkout_terminal_observation_seconds INTEGER NOT NULL CHECK (
          checkout_terminal_observation_seconds BETWEEN 60 AND 604800
        ),
        created_at INTEGER NOT NULL CHECK (created_at >= 0),
        updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
        provider_safety_lag_milliseconds INTEGER NOT NULL
          DEFAULT 10000
          CHECK (provider_safety_lag_milliseconds BETWEEN 5000 AND 300000),
        backup_interval_seconds INTEGER NOT NULL
          DEFAULT 86400
          CHECK (backup_interval_seconds BETWEEN 3600 AND 604800),
        backup_keep_count INTEGER NOT NULL
          DEFAULT 7
          CHECK (backup_keep_count BETWEEN 1 AND 365),
        provider_active_scan_interval_milliseconds INTEGER NOT NULL
          DEFAULT 5000
          CHECK (
            provider_active_scan_interval_milliseconds BETWEEN 5000 AND 3600000 AND
            provider_active_scan_interval_milliseconds <= provider_scan_interval_milliseconds
          ),
        dashboard_chart_type TEXT NOT NULL DEFAULT 'AREA'
          CHECK (dashboard_chart_type IN ('AREA', 'BAR', 'CUMULATIVE')),
        system_name TEXT NOT NULL DEFAULT 'PerPay'
          CHECK (length(trim(system_name)) BETWEEN 1 AND 40),
        admin_access TEXT NOT NULL DEFAULT '{"enabled":false,"cidrs":[]}'
          CHECK (json_valid(admin_access)),
        provider_minimum_scan_interval_milliseconds INTEGER NOT NULL DEFAULT 5000
          CHECK (
            provider_minimum_scan_interval_milliseconds BETWEEN 5000 AND 3600000 AND
            provider_minimum_scan_interval_milliseconds <= provider_active_scan_interval_milliseconds
          ),
        checkout_not_found_detail TEXT
          CHECK (checkout_not_found_detail IS NULL OR length(trim(checkout_not_found_detail)) BETWEEN 1 AND 200),
        CHECK ((provider_environment IS NULL) = (provider_app_id IS NULL)),
        CHECK ((provider_environment IS NULL) = (provider_account_key IS NULL))
      ) STRICT;

      INSERT INTO runtime_configuration_v53 (
        singleton_key, revision, payment_revision, collection_code_payload,
        provider_environment, provider_app_id, provider_account_key,
        provider_timeout_milliseconds, provider_scan_interval_milliseconds,
        provider_maximum_success_age_milliseconds, checkout_key_rotation_days,
        checkout_terminal_observation_seconds, created_at, updated_at,
        provider_safety_lag_milliseconds, backup_interval_seconds, backup_keep_count,
        provider_active_scan_interval_milliseconds, dashboard_chart_type, system_name,
        admin_access, provider_minimum_scan_interval_milliseconds, checkout_not_found_detail
      )
      SELECT
        singleton_key, revision, payment_revision, collection_code_payload,
        provider_environment, provider_app_id, provider_account_key,
        provider_timeout_milliseconds, provider_scan_interval_milliseconds,
        provider_maximum_success_age_milliseconds, checkout_key_rotation_days,
        checkout_terminal_observation_seconds, created_at, updated_at,
        provider_safety_lag_milliseconds, backup_interval_seconds, backup_keep_count,
        provider_active_scan_interval_milliseconds,
        CASE WHEN dashboard_chart_type = 'LINE' THEN 'AREA' ELSE dashboard_chart_type END,
        system_name,
        admin_access, provider_minimum_scan_interval_milliseconds, checkout_not_found_detail
      FROM runtime_configuration;

      DROP TABLE runtime_configuration;
      ALTER TABLE runtime_configuration_v53 RENAME TO runtime_configuration;

      CREATE TRIGGER runtime_configuration_no_delete
      BEFORE DELETE ON runtime_configuration
      BEGIN
        SELECT RAISE(ABORT, 'runtime configuration cannot be deleted');
      END;

      CREATE TRIGGER runtime_configuration_provider_timing_guard
      BEFORE UPDATE ON runtime_configuration
      WHEN NEW.provider_safety_lag_milliseconds > NEW.provider_maximum_success_age_milliseconds
      BEGIN
        SELECT RAISE(ABORT, 'provider safety lag exceeds maximum success age');
      END;

      CREATE TRIGGER runtime_configuration_revision_guard
      BEFORE UPDATE ON runtime_configuration
      WHEN
        NEW.singleton_key != OLD.singleton_key OR
        NEW.revision != OLD.revision + 1 OR
        NEW.payment_revision NOT IN (OLD.payment_revision, OLD.payment_revision + 1) OR
        NEW.updated_at < OLD.updated_at
      BEGIN
        SELECT RAISE(ABORT, 'runtime configuration revision is invalid');
      END;

      DROP TRIGGER sites_revision_guard;
      UPDATE sites
         SET configuration = json_remove(configuration, '$.policy.display.checkout_show_qr_tools')
       WHERE json_type(configuration, '$.policy.display.checkout_show_qr_tools') IS NOT NULL;
      CREATE TRIGGER sites_revision_guard BEFORE UPDATE ON sites
      WHEN NEW.client_id != OLD.client_id OR NEW.created_at != OLD.created_at OR
       NEW.revision != OLD.revision + 1 OR NEW.updated_at < OLD.updated_at OR OLD.deleted_at IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'site revision or lifecycle is invalid'); END;

      DROP TRIGGER site_defaults_revision_guard;
      UPDATE site_defaults
         SET policy = json_remove(policy, '$.display.checkout_show_qr_tools')
       WHERE json_type(policy, '$.display.checkout_show_qr_tools') IS NOT NULL;
      CREATE TRIGGER site_defaults_revision_guard BEFORE UPDATE ON site_defaults
      WHEN NEW.singleton_key != OLD.singleton_key OR NEW.revision != OLD.revision + 1 OR NEW.updated_at < OLD.updated_at
      BEGIN SELECT RAISE(ABORT, 'site defaults revision is invalid'); END;

      DROP TRIGGER IF EXISTS audit_events_linear_chain;
      DROP TRIGGER IF EXISTS audit_events_update_chain_state;
      DROP INDEX IF EXISTS audit_events_previous_hash_unique;
      DROP TABLE IF EXISTS audit_chain_state;

      CREATE TABLE audit_event_context_v53_stage (
        event_id TEXT PRIMARY KEY,
        activity_id TEXT,
        source_address TEXT,
        user_agent TEXT,
        site_id TEXT,
        site_name TEXT,
        context_json TEXT NOT NULL,
        context_fingerprint TEXT NOT NULL
      ) STRICT;
      INSERT INTO audit_event_context_v53_stage
        SELECT event_id, activity_id, source_address, user_agent, site_id, site_name, context_json, context_fingerprint
          FROM audit_event_context;
      DROP TABLE audit_event_context;

      CREATE TABLE audit_events_v53 (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL UNIQUE CHECK (length(event_id) = 36),
        occurred_at INTEGER NOT NULL CHECK (occurred_at >= 0),
        actor_type TEXT NOT NULL CHECK (
          actor_type IN ('SYSTEM', 'ANONYMOUS', 'ADMIN', 'API_CLIENT')
        ),
        actor_id TEXT CHECK (actor_id IS NULL OR length(actor_id) BETWEEN 1 AND 128),
        action TEXT NOT NULL CHECK (length(action) BETWEEN 1 AND 100),
        outcome TEXT NOT NULL CHECK (outcome IN ('SUCCESS', 'FAILURE')),
        subject_type TEXT CHECK (subject_type IS NULL OR length(subject_type) BETWEEN 1 AND 128),
        subject_id TEXT CHECK (subject_id IS NULL OR length(subject_id) BETWEEN 1 AND 128),
        request_id TEXT CHECK (request_id IS NULL OR length(request_id) BETWEEN 1 AND 128),
        remote_address_hash TEXT CHECK (
          remote_address_hash IS NULL OR
          (
            length(remote_address_hash) = 64 AND
            remote_address_hash = lower(remote_address_hash) AND
            remote_address_hash NOT GLOB '*[^0-9a-f]*'
          )
        ),
        details_json TEXT NOT NULL CHECK (
          json_valid(details_json) AND length(details_json) <= 8192
        )
      ) STRICT;

      INSERT INTO audit_events_v53 (
        sequence, event_id, occurred_at, actor_type, actor_id, action, outcome,
        subject_type, subject_id, request_id, remote_address_hash, details_json
      )
      SELECT
        sequence, event_id, occurred_at, actor_type, actor_id, action, outcome,
        subject_type, subject_id, request_id, remote_address_hash, details_json
      FROM audit_events;

      DROP TABLE audit_events;
      ALTER TABLE audit_events_v53 RENAME TO audit_events;

      CREATE TRIGGER audit_events_no_update
      BEFORE UPDATE ON audit_events
      BEGIN
        SELECT RAISE(ABORT, 'audit events are append-only');
      END;

      CREATE TRIGGER audit_events_no_delete
      BEFORE DELETE ON audit_events
      BEGIN
        SELECT RAISE(ABORT, 'audit events are append-only');
      END;

      CREATE TABLE audit_event_context (
        event_id TEXT PRIMARY KEY REFERENCES audit_events(event_id),
        activity_id TEXT,
        source_address TEXT CHECK (source_address IS NULL OR length(source_address) BETWEEN 1 AND 45),
        user_agent TEXT CHECK (user_agent IS NULL OR length(CAST(user_agent AS BLOB)) BETWEEN 1 AND 1024),
        site_id TEXT,
        site_name TEXT,
        context_json TEXT NOT NULL CHECK (json_valid(context_json) AND length(CAST(context_json AS BLOB)) <= 65536),
        context_fingerprint TEXT NOT NULL CHECK (length(context_fingerprint) = 64),
        CHECK (activity_id IS json_extract(context_json, '$.activity_id')),
        CHECK (source_address IS json_extract(context_json, '$.source_address')),
        CHECK (user_agent IS json_extract(context_json, '$.user_agent')),
        CHECK (site_id IS json_extract(context_json, '$.site_id')),
        CHECK (site_name IS json_extract(context_json, '$.site_name'))
      ) STRICT;
      INSERT INTO audit_event_context
        SELECT event_id, activity_id, source_address, user_agent, site_id, site_name, context_json, context_fingerprint
          FROM audit_event_context_v53_stage;
      DROP TABLE audit_event_context_v53_stage;

      CREATE TRIGGER audit_event_context_no_update BEFORE UPDATE ON audit_event_context
        BEGIN SELECT RAISE(ABORT, 'audit context is append-only'); END;
      CREATE TRIGGER audit_event_context_no_delete BEFORE DELETE ON audit_event_context
        BEGIN SELECT RAISE(ABORT, 'audit context is append-only'); END;
      CREATE INDEX audit_event_context_activity_idx ON audit_event_context(activity_id);
      CREATE INDEX audit_event_context_source_idx ON audit_event_context(source_address, event_id);
      CREATE INDEX audit_event_context_site_idx ON audit_event_context(site_id, event_id);
      CREATE INDEX audit_events_time_idx ON audit_events(occurred_at, sequence);
      CREATE INDEX audit_events_action_time_idx ON audit_events(action, occurred_at, sequence);
      CREATE INDEX audit_events_outcome_time_idx ON audit_events(outcome, occurred_at, sequence);
      CREATE INDEX audit_events_actor_time_idx ON audit_events(actor_type, actor_id, occurred_at, sequence);
      CREATE INDEX audit_events_request_idx ON audit_events(request_id, sequence);

      DROP INDEX IF EXISTS activity_external_receipts_retention_idx;
      DROP TABLE IF EXISTS activity_external_receipts;
      DROP TABLE IF EXISTS activity_import_sources;
      DELETE FROM activity_capture_state WHERE key = 'spool-retired';

      CREATE TABLE activity_events_v53 (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL UNIQUE,
        activity_id TEXT NOT NULL,
        request_id TEXT,
        occurred_at INTEGER NOT NULL CHECK (occurred_at >= 0),
        first_occurred_at INTEGER CHECK (first_occurred_at IS NULL OR (first_occurred_at >= 0 AND first_occurred_at <= occurred_at)),
        last_occurred_at INTEGER NOT NULL CHECK (last_occurred_at >= occurred_at),
        source_type TEXT NOT NULL CHECK (source_type IN ('HTTP', 'BACKGROUND', 'MAINTENANCE', 'INTERNAL')),
        actor_type TEXT NOT NULL CHECK (actor_type IN ('SYSTEM', 'ANONYMOUS', 'ADMIN', 'API_CLIENT')),
        actor_id TEXT,
        action TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK (outcome IN ('SUCCESS', 'FAILURE')),
        subject_type TEXT,
        subject_id TEXT,
        site_id TEXT,
        site_name TEXT,
        source_address TEXT,
        user_agent TEXT,
        http_method TEXT,
        route TEXT,
        http_status INTEGER CHECK (http_status IS NULL OR http_status BETWEEN 100 AND 599),
        duration_ms INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
        event_count INTEGER NOT NULL DEFAULT 1 CHECK (event_count >= 1),
        is_aggregate INTEGER NOT NULL DEFAULT 0 CHECK (is_aggregate IN (0, 1)),
        details_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(details_json)),
        core_event_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(core_event_ids_json)),
        aggregation_key TEXT UNIQUE
      );
      INSERT INTO activity_events_v53 (
        sequence, event_id, activity_id, request_id, occurred_at, first_occurred_at, last_occurred_at,
        source_type, actor_type, actor_id, action, outcome, subject_type, subject_id, site_id, site_name,
        source_address, user_agent, http_method, route, http_status, duration_ms, event_count, is_aggregate,
        details_json, core_event_ids_json, aggregation_key
      )
      SELECT
        sequence, event_id, activity_id, request_id, occurred_at, first_occurred_at, last_occurred_at,
        source_type, actor_type, actor_id, action, outcome, subject_type, subject_id, site_id, site_name,
        source_address, user_agent, http_method, route, http_status, duration_ms, event_count, is_aggregate,
        details_json, core_event_ids_json, aggregation_key
      FROM activity_events;
      DROP TABLE activity_events;
      ALTER TABLE activity_events_v53 RENAME TO activity_events;
      CREATE INDEX activity_events_time_idx ON activity_events(occurred_at DESC, sequence DESC);
      CREATE INDEX activity_events_action_time_idx ON activity_events(action, occurred_at DESC, sequence DESC);
      CREATE INDEX activity_events_site_time_idx ON activity_events(site_id, occurred_at DESC, sequence DESC);
      CREATE INDEX activity_events_activity_idx ON activity_events(activity_id, sequence);
      CREATE INDEX activity_events_source_time_idx ON activity_events(source_address, occurred_at DESC, sequence DESC);

      DROP TRIGGER IF EXISTS ingest_run_page_observations_retired;
      DROP TRIGGER IF EXISTS ingest_runs_no_delete;
      DROP TRIGGER IF EXISTS ingest_segments_no_delete;
      DROP TRIGGER IF EXISTS ingest_run_page_observations_no_delete;
      DROP TRIGGER IF EXISTS ingest_run_page_observations_rejected_variant_valid_insert;
      DROP TRIGGER IF EXISTS ingest_run_page_observations_transition_valid_insert;
      DROP TRIGGER IF EXISTS ingest_run_page_observations_valid_insert;
      DROP TRIGGER IF EXISTS ledger_conflicts_valid_insert;
      DROP TRIGGER IF EXISTS ledger_entries_valid_insert;
      DROP TRIGGER IF EXISTS provider_raw_events_valid_insert;
      DROP TRIGGER IF EXISTS provider_raw_events_no_delete;
      DROP TRIGGER IF EXISTS provider_raw_pages_no_delete;
      DROP INDEX IF EXISTS ingest_runs_retention_idx;
      DROP TABLE IF EXISTS ledger_retention_state;

      CREATE TABLE provider_raw_pages_v53 (
        raw_page_id TEXT PRIMARY KEY CHECK (length(raw_page_id) = 36),
        ingest_run_id TEXT NOT NULL REFERENCES ingest_runs(ingest_run_id),
        provider_account_key TEXT NOT NULL CHECK (
          length(provider_account_key) BETWEEN 1 AND 128 AND
          instr(provider_account_key, char(0)) = 0
        ),
        window_start TEXT NOT NULL CHECK (length(window_start) BETWEEN 1 AND 64),
        window_end TEXT NOT NULL CHECK (length(window_end) BETWEEN 1 AND 64),
        page_no INTEGER NOT NULL CHECK (page_no >= 1),
        page_size INTEGER NOT NULL CHECK (page_size BETWEEN 1 AND 2000),
        total_size INTEGER NOT NULL CHECK (total_size >= 0),
        has_more INTEGER NOT NULL CHECK (has_more IN (0, 1)),
        request_fingerprint TEXT NOT NULL CHECK (
          length(request_fingerprint) = 64 AND
          request_fingerprint = lower(request_fingerprint) AND
          request_fingerprint NOT GLOB '*[^0-9a-f]*'
        ),
        response_fingerprint TEXT NOT NULL CHECK (
          length(response_fingerprint) = 64 AND
          response_fingerprint = lower(response_fingerprint) AND
          response_fingerprint NOT GLOB '*[^0-9a-f]*'
        ),
        http_status INTEGER NOT NULL CHECK (http_status BETWEEN 100 AND 599),
        trace_id TEXT CHECK (trace_id IS NULL OR length(trace_id) BETWEEN 1 AND 256),
        signature_verified INTEGER NOT NULL CHECK (signature_verified IN (0, 1)),
        received_at INTEGER NOT NULL CHECK (received_at >= 0),
        UNIQUE (provider_account_key, request_fingerprint, response_fingerprint),
        CHECK (provider_account_key IS NOT NULL)
      ) STRICT;

      INSERT INTO provider_raw_pages_v53 (
        raw_page_id, ingest_run_id, provider_account_key, window_start, window_end,
        page_no, page_size, total_size, has_more, request_fingerprint, response_fingerprint,
        http_status, trace_id, signature_verified, received_at
      )
      SELECT
        raw_page_id, ingest_run_id, provider_account_key, window_start, window_end,
        page_no, page_size, total_size, has_more, request_fingerprint, response_fingerprint,
        http_status, trace_id, signature_verified, received_at
      FROM provider_raw_pages;

      DROP TABLE provider_raw_pages;
      ALTER TABLE provider_raw_pages_v53 RENAME TO provider_raw_pages;

      CREATE INDEX provider_raw_pages_request_idx
      ON provider_raw_pages(provider_account_key, request_fingerprint, received_at);

      CREATE INDEX provider_raw_pages_run_idx
      ON provider_raw_pages(ingest_run_id, page_no, received_at);

      CREATE TRIGGER provider_raw_pages_valid_insert
      BEFORE INSERT ON provider_raw_pages
      WHEN NOT EXISTS (
        SELECT 1
          FROM ingest_runs AS run
         WHERE run.ingest_run_id = NEW.ingest_run_id
           AND run.provider_account_key = NEW.provider_account_key
           AND run.page_size = NEW.page_size
      )
      BEGIN
        SELECT RAISE(ABORT, 'provider raw page must match its originating run');
      END;

      CREATE TRIGGER provider_raw_pages_no_update
      BEFORE UPDATE ON provider_raw_pages
      BEGIN
        SELECT RAISE(ABORT, 'provider raw pages are immutable');
      END;

      CREATE TRIGGER provider_raw_pages_no_delete
      BEFORE DELETE ON provider_raw_pages
      BEGIN
        SELECT RAISE(ABORT, 'provider raw pages cannot be deleted');
      END;

      CREATE TABLE provider_raw_events_v53 (
        raw_event_id TEXT PRIMARY KEY CHECK (length(raw_event_id) = 36),
        raw_page_id TEXT NOT NULL REFERENCES provider_raw_pages(raw_page_id),
        provider_account_key TEXT NOT NULL CHECK (length(provider_account_key) BETWEEN 1 AND 128),
        ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
        external_event_id TEXT CHECK (
          external_event_id IS NULL OR length(external_event_id) BETWEEN 1 AND 256
        ),
        occurred_at_text TEXT CHECK (
          occurred_at_text IS NULL OR length(occurred_at_text) BETWEEN 1 AND 128
        ),
        amount_text TEXT CHECK (amount_text IS NULL OR length(amount_text) BETWEEN 1 AND 128),
        direction_text TEXT CHECK (direction_text IS NULL OR length(direction_text) BETWEEN 1 AND 64),
        alipay_order_no TEXT CHECK (alipay_order_no IS NULL OR length(alipay_order_no) BETWEEN 1 AND 128),
        merchant_order_no TEXT CHECK (merchant_order_no IS NULL OR length(merchant_order_no) BETWEEN 1 AND 128),
        trans_memo TEXT CHECK (trans_memo IS NULL OR length(trans_memo) <= 1024),
        other_account TEXT CHECK (other_account IS NULL OR length(other_account) <= 256),
        payload_fingerprint TEXT NOT NULL CHECK (
          length(payload_fingerprint) = 64 AND
          payload_fingerprint = lower(payload_fingerprint) AND
          payload_fingerprint NOT GLOB '*[^0-9a-f]*'
        ),
        observed_at INTEGER NOT NULL CHECK (observed_at >= 0),
        UNIQUE (raw_page_id, ordinal)
      ) STRICT;

      INSERT INTO provider_raw_events_v53 (
        raw_event_id, raw_page_id, provider_account_key, ordinal,
        external_event_id, occurred_at_text, amount_text, direction_text,
        alipay_order_no, merchant_order_no, trans_memo, other_account,
        payload_fingerprint, observed_at
      )
      SELECT
        raw_event_id, raw_page_id, provider_account_key, ordinal,
        external_event_id, occurred_at_text, amount_text, direction_text,
        alipay_order_no, merchant_order_no, trans_memo, other_account,
        payload_fingerprint, observed_at
      FROM provider_raw_events;

      DROP TABLE provider_raw_events;
      ALTER TABLE provider_raw_events_v53 RENAME TO provider_raw_events;

      CREATE INDEX provider_raw_events_external_idx
      ON provider_raw_events(provider_account_key, external_event_id, observed_at);

      CREATE TRIGGER provider_raw_events_valid_insert
      BEFORE INSERT ON provider_raw_events
      WHEN NOT EXISTS (
        SELECT 1
          FROM provider_raw_pages AS page
         WHERE page.raw_page_id = NEW.raw_page_id
           AND page.provider_account_key = NEW.provider_account_key
      )
      BEGIN
        SELECT RAISE(ABORT, 'provider raw event must share its page account');
      END;

      CREATE TRIGGER provider_raw_events_require_processed_leaf_insert
      BEFORE INSERT ON provider_raw_events
      WHEN NOT EXISTS (
        SELECT 1 FROM ingest_run_page_observations AS observation
         WHERE observation.raw_page_id = NEW.raw_page_id
           AND observation.observation_kind = 'ACCEPTED_LEAF'
           AND observation.disposition = 'PROCESSED'
      )
      BEGIN
        SELECT RAISE(ABORT, 'provider raw events require a processed accepted leaf');
      END;

      CREATE TRIGGER provider_raw_events_no_update
      BEFORE UPDATE ON provider_raw_events
      BEGIN
        SELECT RAISE(ABORT, 'provider raw events are immutable');
      END;

      CREATE TRIGGER provider_raw_events_no_delete
      BEFORE DELETE ON provider_raw_events
      BEGIN
        SELECT RAISE(ABORT, 'provider raw events cannot be deleted');
      END;

      CREATE TABLE ingest_errors_v53 (
        ingest_error_id TEXT PRIMARY KEY CHECK (length(ingest_error_id) = 36),
        ingest_run_id TEXT NOT NULL REFERENCES ingest_runs(ingest_run_id),
        provider_account_key TEXT NOT NULL CHECK (length(provider_account_key) BETWEEN 1 AND 128),
        page_no INTEGER CHECK (page_no IS NULL OR page_no >= 1),
        error_kind TEXT NOT NULL CHECK (length(error_kind) BETWEEN 1 AND 64),
        error_code TEXT NOT NULL CHECK (length(error_code) BETWEEN 1 AND 128),
        retryable INTEGER NOT NULL CHECK (retryable IN (0, 1)),
        http_status INTEGER CHECK (http_status IS NULL OR http_status BETWEEN 100 AND 599),
        response_fingerprint TEXT CHECK (
          response_fingerprint IS NULL OR
          (length(response_fingerprint) = 64 AND response_fingerprint = lower(response_fingerprint) AND response_fingerprint NOT GLOB '*[^0-9a-f]*')
        ),
        trace_id TEXT CHECK (trace_id IS NULL OR length(trace_id) BETWEEN 1 AND 256),
        signature_verified INTEGER CHECK (signature_verified IS NULL OR signature_verified IN (0, 1)),
        details_json TEXT NOT NULL CHECK (
          json_valid(details_json) AND json_type(details_json) = 'object' AND length(CAST(details_json AS BLOB)) <= 8192
        ),
        occurred_at INTEGER NOT NULL CHECK (occurred_at >= 0),
        CHECK (
          (http_status IS NULL AND response_fingerprint IS NULL AND trace_id IS NULL AND signature_verified IS NULL) OR
          (http_status IS NOT NULL AND response_fingerprint IS NOT NULL)
        )
      ) STRICT;

      INSERT INTO ingest_errors_v53 (
        ingest_error_id, ingest_run_id, provider_account_key, page_no,
        error_kind, error_code, retryable, http_status, response_fingerprint,
        trace_id, signature_verified, details_json, occurred_at
      )
      SELECT
        ingest_error_id, ingest_run_id, provider_account_key, page_no,
        error_kind, error_code, retryable, http_status, response_fingerprint,
        trace_id, signature_verified, details_json, occurred_at
      FROM ingest_errors;

      DROP TABLE ingest_errors;
      ALTER TABLE ingest_errors_v53 RENAME TO ingest_errors;

      CREATE INDEX ingest_errors_run_idx
      ON ingest_errors(ingest_run_id, occurred_at, ingest_error_id);

      CREATE TRIGGER ingest_errors_valid_insert
      BEFORE INSERT ON ingest_errors
      WHEN NOT EXISTS (
        SELECT 1 FROM ingest_runs AS run
         WHERE run.ingest_run_id = NEW.ingest_run_id
           AND run.provider_account_key = NEW.provider_account_key
      )
      BEGIN
        SELECT RAISE(ABORT, 'ingest error must share its run account');
      END;

      CREATE TRIGGER ingest_errors_no_update
      BEFORE UPDATE ON ingest_errors
      BEGIN
        SELECT RAISE(ABORT, 'ingest errors are append-only');
      END;

      CREATE TRIGGER ingest_errors_no_delete
      BEFORE DELETE ON ingest_errors
      BEGIN
        SELECT RAISE(ABORT, 'ingest errors cannot be deleted');
      END;

      DROP TABLE IF EXISTS ledger_evidence_cleanup_state;
      DROP TABLE IF EXISTS ledger_evidence_payloads;

      DROP TRIGGER IF EXISTS ingest_runs_no_delete;
      CREATE TRIGGER ingest_runs_no_delete
      BEFORE DELETE ON ingest_runs
      BEGIN
        SELECT RAISE(ABORT, 'ingest runs cannot be deleted');
      END;

      DROP TRIGGER IF EXISTS ingest_segments_no_delete;
      CREATE TRIGGER ingest_segments_no_delete
      BEFORE DELETE ON ingest_segments
      BEGIN
        SELECT RAISE(ABORT, 'ingest segments cannot be deleted');
      END;

      DROP TRIGGER IF EXISTS ingest_run_page_observations_no_delete;
      CREATE TRIGGER ingest_run_page_observations_no_delete
      BEFORE DELETE ON ingest_run_page_observations
      BEGIN
        SELECT RAISE(ABORT, 'ingest page observations cannot be deleted');
      END;

      CREATE TRIGGER ingest_run_page_observations_rejected_variant_valid_insert
      BEFORE INSERT ON ingest_run_page_observations
      WHEN NEW.disposition = 'REJECTED_VARIANT' AND NOT EXISTS (
        SELECT 1
          FROM ingest_runs AS run
          JOIN ingest_segments AS segment
            ON segment.ingest_segment_id = NEW.ingest_segment_id
          JOIN provider_raw_pages AS page ON page.raw_page_id = NEW.raw_page_id
          JOIN ledger_conflicts AS conflict ON conflict.raw_page_id = page.raw_page_id
         WHERE run.ingest_run_id = NEW.ingest_run_id
           AND segment.ingest_run_id = run.ingest_run_id
           AND run.status = 'RUNNING'
           AND segment.state = 'PENDING'
           AND conflict.provider_account_key = run.provider_account_key
           AND conflict.conflict_type = 'RAW_PAGE_VARIANT'
           AND conflict.incoming_semantic_fingerprint = page.response_fingerprint
           AND conflict.existing_semantic_fingerprint IS NOT page.response_fingerprint
      )
      BEGIN
        SELECT RAISE(ABORT, 'rejected provider variant lacks matching conflict evidence');
      END;

      CREATE TRIGGER ingest_run_page_observations_transition_valid_insert
      BEFORE INSERT ON ingest_run_page_observations
      WHEN EXISTS (
        SELECT 1
          FROM provider_raw_pages AS incoming
         WHERE incoming.raw_page_id = NEW.raw_page_id
           AND NEW.disposition != CASE
             WHEN (
               SELECT previous_page.response_fingerprint
                 FROM ingest_run_page_observations AS previous_observation
                 JOIN provider_raw_pages AS previous_page
                   ON previous_page.raw_page_id = previous_observation.raw_page_id
                WHERE previous_page.provider_account_key = incoming.provider_account_key
                  AND previous_page.request_fingerprint = incoming.request_fingerprint
                ORDER BY previous_observation.observation_sequence DESC
                LIMIT 1
             ) IS NULL THEN 'PROCESSED'
             WHEN (
               SELECT previous_page.response_fingerprint
                 FROM ingest_run_page_observations AS previous_observation
                 JOIN provider_raw_pages AS previous_page
                   ON previous_page.raw_page_id = previous_observation.raw_page_id
                WHERE previous_page.provider_account_key = incoming.provider_account_key
                  AND previous_page.request_fingerprint = incoming.request_fingerprint
                ORDER BY previous_observation.observation_sequence DESC
                LIMIT 1
             ) = incoming.response_fingerprint THEN 'PROCESSED'
             ELSE 'REJECTED_VARIANT'
           END
      )
      BEGIN
        SELECT RAISE(ABORT, 'ingest page observation transition is invalid');
      END;

      CREATE TRIGGER ingest_run_page_observations_valid_insert
      BEFORE INSERT ON ingest_run_page_observations
      WHEN NOT EXISTS (
        SELECT 1
          FROM ingest_runs AS run
          JOIN ingest_segments AS segment ON segment.ingest_segment_id = NEW.ingest_segment_id
          JOIN provider_raw_pages AS page ON page.raw_page_id = NEW.raw_page_id
         WHERE run.ingest_run_id = NEW.ingest_run_id
           AND segment.ingest_run_id = run.ingest_run_id
           AND run.provider_account_key = page.provider_account_key
           AND segment.window_start = page.window_start
           AND segment.window_end = page.window_end
           AND run.page_size = page.page_size
           AND page.page_no = 1
           AND NEW.http_status = page.http_status
           AND NEW.signature_verified = 1
           AND page.signature_verified = 1
           AND (
             (NEW.observation_kind = 'OVERSIZED_PROBE' AND page.has_more = 1) OR
             (NEW.observation_kind = 'ACCEPTED_LEAF' AND page.has_more = 0)
           )
      )
      BEGIN
        SELECT RAISE(ABORT, 'ingest page observation must match its run and page');
      END;

      CREATE TRIGGER ledger_conflicts_valid_insert
      BEFORE INSERT ON ledger_conflicts
      WHEN
        (NEW.raw_page_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM provider_raw_pages AS page
           WHERE page.raw_page_id = NEW.raw_page_id
             AND page.provider_account_key = NEW.provider_account_key
        )) OR
        (NEW.raw_event_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM provider_raw_events AS raw
           WHERE raw.raw_event_id = NEW.raw_event_id
             AND raw.provider_account_key = NEW.provider_account_key
        )) OR
        (NEW.existing_ledger_entry_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM ledger_entries AS entry
           WHERE entry.ledger_entry_id = NEW.existing_ledger_entry_id
             AND entry.provider_account_key = NEW.provider_account_key
        ))
      BEGIN
        SELECT RAISE(ABORT, 'ledger conflict references a different provider account');
      END;

      CREATE TRIGGER ledger_entries_valid_insert
      BEFORE INSERT ON ledger_entries
      WHEN NOT EXISTS (
        SELECT 1
          FROM provider_raw_events AS raw
         WHERE raw.raw_event_id = NEW.raw_event_id
           AND raw.provider_account_key = NEW.provider_account_key
           AND raw.external_event_id = NEW.external_event_id
           AND NEW.occurred_at_precision_ms = CASE
                 WHEN instr(trim(raw.occurred_at_text), '.') = 0 THEN 1000
                 WHEN substr(
                        trim(raw.occurred_at_text),
                        instr(trim(raw.occurred_at_text), '.') + 1,
                        3
                      ) GLOB '[0-9][0-9][0-9]' THEN 1
                 WHEN substr(
                        trim(raw.occurred_at_text),
                        instr(trim(raw.occurred_at_text), '.') + 1,
                        2
                      ) GLOB '[0-9][0-9]' THEN 10
                 WHEN substr(
                        trim(raw.occurred_at_text),
                        instr(trim(raw.occurred_at_text), '.') + 1,
                        1
                      ) GLOB '[0-9]' THEN 100
                 ELSE 1000
               END
      )
      BEGIN
        SELECT RAISE(ABORT, 'normalized ledger entry must match its raw event identity');
      END;

      DROP TRIGGER IF EXISTS match_candidates_valid_insert;
      CREATE TRIGGER match_candidates_valid_insert
      BEFORE INSERT ON match_candidates
      WHEN NOT EXISTS (
        SELECT 1
          FROM ledger_entries AS entry
          JOIN payment_orders AS orders
            ON orders.order_id = NEW.order_id
          JOIN collection_profile_provider_accounts AS profile_provider
            ON profile_provider.profile_id = orders.collection_profile_id
          JOIN amount_slots AS slot
            ON slot.slot_id = NEW.slot_id
         WHERE entry.ledger_entry_id = NEW.ledger_entry_id
           AND entry.provider_account_key = profile_provider.provider_account_key
           AND entry.direction = 'CREDIT'
           AND entry.currency = orders.currency
           AND entry.amount_cents = orders.payable_amount_cents
           AND orders.eligible_from < orders.expires_at
           AND slot.occupied_from < orders.expires_at
           AND (
             slot.released_at IS NULL OR
             (orders.eligible_from < slot.released_at AND slot.occupied_from < slot.released_at)
           )
           AND entry.occurred_at + entry.occurred_at_precision_ms > orders.eligible_from
           AND entry.occurred_at + entry.occurred_at_precision_ms > slot.occupied_from
           AND entry.occurred_at < orders.expires_at
           AND (slot.released_at IS NULL OR entry.occurred_at < slot.released_at)
           AND entry.state IN ('UNALLOCATED', 'CANDIDATE')
           AND orders.payment_status = 'UNPAID'
           AND slot.order_id = orders.order_id
           AND slot.collection_profile_id = orders.collection_profile_id
           AND slot.payable_amount_cents = orders.payable_amount_cents
      )
      BEGIN
        SELECT RAISE(ABORT, 'match candidate is not supported by current facts');
      END;

      DROP TRIGGER IF EXISTS payment_matches_valid_insert;
      CREATE TRIGGER payment_matches_valid_insert
      BEFORE INSERT ON payment_matches
      WHEN NOT EXISTS (
        SELECT 1
          FROM financial_operations AS operation
          JOIN ledger_entries AS entry
            ON entry.ledger_entry_id = NEW.ledger_entry_id
          JOIN payment_orders AS orders
            ON orders.order_id = NEW.order_id
         WHERE operation.financial_operation_id = NEW.created_by_operation_id
           AND NEW.resolved_by_operation_id = NEW.created_by_operation_id
           AND NEW.resolved_at = NEW.created_at
           AND operation.order_id = NEW.order_id
           AND operation.ledger_entry_id = NEW.ledger_entry_id
           AND entry.currency = orders.currency
           AND (
             (
               NEW.status = 'SETTLED' AND
               entry.state IN ('UNALLOCATED', 'CANDIDATE') AND
               entry.direction = 'CREDIT' AND
               orders.payment_status = 'UNPAID' AND
               orders.payment_basis = 'NONE' AND
               orders.received_amount_cents IS NULL AND
               NOT EXISTS (
                 SELECT 1
                   FROM ledger_entries AS conflict_entry
                   JOIN ledger_conflicts AS conflict
                     ON conflict.existing_ledger_entry_id = conflict_entry.ledger_entry_id
                  WHERE conflict_entry.external_event_id = entry.external_event_id
                    AND conflict.status = 'OPEN'
                    AND conflict_entry.provider_account_key IN (
                      SELECT entry.provider_account_key
                      UNION
                      SELECT sibling.provider_account_key
                        FROM alipay_account_generations AS original
                        JOIN alipay_account_generations AS sibling
                          ON sibling.account_id = original.account_id
                        JOIN provider_account_bindings AS original_binding
                          ON original_binding.provider_account_key = original.provider_account_key
                        JOIN provider_account_bindings AS sibling_binding
                          ON sibling_binding.provider_account_key = sibling.provider_account_key
                       WHERE original.provider_account_key = entry.provider_account_key
                         AND sibling_binding.provider_endpoint = original_binding.provider_endpoint
                    )
               ) AND
               NOT EXISTS (
                 SELECT 1
                   FROM ledger_conflicts AS keyed_conflict
                  WHERE keyed_conflict.external_event_id = entry.external_event_id
                    AND keyed_conflict.status = 'OPEN'
                    AND keyed_conflict.provider_account_key IN (
                      SELECT entry.provider_account_key
                      UNION
                      SELECT sibling.provider_account_key
                        FROM alipay_account_generations AS original
                        JOIN alipay_account_generations AS sibling
                          ON sibling.account_id = original.account_id
                        JOIN provider_account_bindings AS original_binding
                          ON original_binding.provider_account_key = original.provider_account_key
                        JOIN provider_account_bindings AS sibling_binding
                          ON sibling_binding.provider_account_key = sibling.provider_account_key
                       WHERE original.provider_account_key = entry.provider_account_key
                         AND sibling_binding.provider_endpoint = original_binding.provider_endpoint
                    )
               ) AND
               NOT EXISTS (
                 SELECT 1
                   FROM ledger_entries AS sibling_entry
                  WHERE sibling_entry.external_event_id = entry.external_event_id
                    AND sibling_entry.ledger_entry_id != entry.ledger_entry_id
                    AND sibling_entry.provider_account_key IN (
                      SELECT entry.provider_account_key
                      UNION
                      SELECT sibling.provider_account_key
                        FROM alipay_account_generations AS original
                        JOIN alipay_account_generations AS sibling
                          ON sibling.account_id = original.account_id
                        JOIN provider_account_bindings AS original_binding
                          ON original_binding.provider_account_key = original.provider_account_key
                        JOIN provider_account_bindings AS sibling_binding
                          ON sibling_binding.provider_account_key = sibling.provider_account_key
                       WHERE original.provider_account_key = entry.provider_account_key
                         AND sibling_binding.provider_endpoint = original_binding.provider_endpoint
                    )
                    AND (
                      sibling_entry.semantic_fingerprint != entry.semantic_fingerprint OR
                      sibling_entry.amount_cents != entry.amount_cents OR
                      sibling_entry.direction != entry.direction OR
                      sibling_entry.currency != entry.currency
                    )
               ) AND
               (
                 SELECT COUNT(*)
                   FROM match_candidates AS active_candidate
                  WHERE active_candidate.ledger_entry_id = NEW.ledger_entry_id
                    AND active_candidate.status IN ('ELIGIBLE', 'SELECTED')
               ) = 1 AND
               entry.amount_cents = orders.payable_amount_cents AND
               NOT EXISTS (
                 SELECT 1
                   FROM amount_slots AS settled_slot
                   JOIN payment_orders AS settled_orders
                     ON settled_orders.order_id = settled_slot.order_id
                    AND settled_orders.collection_profile_id = settled_slot.collection_profile_id
                    AND settled_orders.payable_amount_cents = settled_slot.payable_amount_cents
                  WHERE settled_orders.order_id != orders.order_id
                    AND settled_slot.collection_profile_id IN (
                      SELECT profile_id
                        FROM collection_profile_provider_accounts
                       WHERE provider_account_key = entry.provider_account_key
                    )
                    AND settled_slot.payable_amount_cents = entry.amount_cents
                    AND settled_orders.currency = entry.currency
                    AND settled_orders.eligible_from < settled_orders.expires_at
                    AND settled_slot.occupied_from < settled_orders.expires_at
                    AND (
                      settled_slot.released_at IS NULL OR
                      (settled_orders.eligible_from < settled_slot.released_at AND settled_slot.occupied_from < settled_slot.released_at)
                    )
                    AND entry.occurred_at + entry.occurred_at_precision_ms > settled_orders.eligible_from
                    AND entry.occurred_at + entry.occurred_at_precision_ms > settled_slot.occupied_from
                    AND entry.occurred_at < settled_orders.expires_at
                    AND (
                      settled_slot.released_at IS NULL OR
                      entry.occurred_at < settled_slot.released_at
                    )
                    AND settled_orders.payment_status IN ('CONFIRMED', 'DISPUTED')
               ) AND
               operation.operation_type = 'AUTO_SETTLEMENT' AND
               NEW.evidence_type = 'AMOUNT_INFERRED' AND
               NEW.candidate_id IS NOT NULL AND
               EXISTS (
                 SELECT 1
                   FROM match_candidates AS candidate
                  WHERE candidate.candidate_id = NEW.candidate_id
                    AND candidate.ledger_entry_id = NEW.ledger_entry_id
                    AND candidate.order_id = NEW.order_id
                    AND candidate.status = 'SELECTED'
                    AND candidate.decided_by_operation_id = NEW.created_by_operation_id
                    AND candidate.evidence_type = NEW.evidence_type
                    AND candidate.evidence_json = NEW.evidence_json
                )
              ) OR
              (
                NEW.status = 'SETTLED' AND
                entry.state IN ('UNALLOCATED', 'CANDIDATE', 'CONFLICT') AND
                NOT EXISTS (
                  SELECT 1
                    FROM ledger_entries AS conflict_entry
                    JOIN ledger_conflicts AS conflict
                      ON conflict.existing_ledger_entry_id = conflict_entry.ledger_entry_id
                   WHERE conflict_entry.external_event_id = entry.external_event_id
                     AND conflict.status = 'OPEN'
                     AND conflict_entry.provider_account_key IN (
                       SELECT entry.provider_account_key
                       UNION
                       SELECT sibling.provider_account_key
                         FROM alipay_account_generations AS original
                         JOIN alipay_account_generations AS sibling
                           ON sibling.account_id = original.account_id
                         JOIN provider_account_bindings AS original_binding
                           ON original_binding.provider_account_key = original.provider_account_key
                         JOIN provider_account_bindings AS sibling_binding
                           ON sibling_binding.provider_account_key = sibling.provider_account_key
                        WHERE original.provider_account_key = entry.provider_account_key
                          AND sibling_binding.provider_endpoint = original_binding.provider_endpoint
                     )
                ) AND
                NOT EXISTS (
                  SELECT 1
                    FROM ledger_conflicts AS keyed_conflict
                   WHERE keyed_conflict.external_event_id = entry.external_event_id
                     AND keyed_conflict.status = 'OPEN'
                     AND keyed_conflict.provider_account_key IN (
                       SELECT entry.provider_account_key
                       UNION
                       SELECT sibling.provider_account_key
                         FROM alipay_account_generations AS original
                         JOIN alipay_account_generations AS sibling
                           ON sibling.account_id = original.account_id
                         JOIN provider_account_bindings AS original_binding
                           ON original_binding.provider_account_key = original.provider_account_key
                         JOIN provider_account_bindings AS sibling_binding
                           ON sibling_binding.provider_account_key = sibling.provider_account_key
                        WHERE original.provider_account_key = entry.provider_account_key
                          AND sibling_binding.provider_endpoint = original_binding.provider_endpoint
                     )
                ) AND
                NOT EXISTS (
                  SELECT 1
                    FROM ledger_entries AS sibling_entry
                   WHERE sibling_entry.external_event_id = entry.external_event_id
                     AND sibling_entry.ledger_entry_id != entry.ledger_entry_id
                     AND sibling_entry.provider_account_key IN (
                       SELECT entry.provider_account_key
                       UNION
                       SELECT sibling.provider_account_key
                         FROM alipay_account_generations AS original
                         JOIN alipay_account_generations AS sibling
                           ON sibling.account_id = original.account_id
                         JOIN provider_account_bindings AS original_binding
                           ON original_binding.provider_account_key = original.provider_account_key
                         JOIN provider_account_bindings AS sibling_binding
                           ON sibling_binding.provider_account_key = sibling.provider_account_key
                        WHERE original.provider_account_key = entry.provider_account_key
                          AND sibling_binding.provider_endpoint = original_binding.provider_endpoint
                     )
                     AND (
                       sibling_entry.semantic_fingerprint != entry.semantic_fingerprint OR
                       sibling_entry.amount_cents != entry.amount_cents OR
                       sibling_entry.direction != entry.direction OR
                       sibling_entry.currency != entry.currency
                     )
                ) AND
                operation.operation_type = 'MANUAL_SETTLEMENT' AND
                NEW.evidence_type = 'MANUAL' AND
                NEW.candidate_id IS NULL
              )
           )
      )
      BEGIN
        SELECT RAISE(ABORT, 'payment match is not supported by its operation and facts');
      END;
    `,
  },
  {
    version: 54,
    name: "checkout_themes_and_assets",
    sql: V54_CHECKOUT_THEMES_AND_ASSETS_SQL,
  },
  {
    version: 55,
    name: "native_v2_and_amount_allocation",
    sql: V55_SQL,
  },
  {
    version: 56,
    name: "alipay_fixed_amount_codes",
    sql: V56_SQL,
  },
]);

export const migrations = UPGRADE_MIGRATIONS;
