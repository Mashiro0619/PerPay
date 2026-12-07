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
  connection.exec("PRAGMA foreign_keys = OFF;");
  connection.exec(`
    DROP TABLE provider_raw_pages;
    CREATE TABLE provider_raw_pages (
      raw_page_id TEXT PRIMARY KEY CHECK (length(raw_page_id) = 36),
      ingest_run_id TEXT NOT NULL REFERENCES ingest_runs(ingest_run_id),
      provider_account_key TEXT NOT NULL CHECK (length(provider_account_key) BETWEEN 1 AND 128 AND instr(provider_account_key, char(0)) = 0),
      window_start TEXT NOT NULL CHECK (length(window_start) BETWEEN 1 AND 64),
      window_end TEXT NOT NULL CHECK (length(window_end) BETWEEN 1 AND 64),
      page_no INTEGER NOT NULL CHECK (page_no >= 1),
      page_size INTEGER NOT NULL CHECK (page_size BETWEEN 1 AND 2000),
      total_size INTEGER NOT NULL CHECK (total_size >= 0),
      has_more INTEGER NOT NULL CHECK (has_more IN (0, 1)),
      request_fingerprint TEXT NOT NULL CHECK (length(request_fingerprint) = 64 AND request_fingerprint = lower(request_fingerprint) AND request_fingerprint NOT GLOB '*[^0-9a-f]*'),
      response_fingerprint TEXT NOT NULL CHECK (length(response_fingerprint) = 64 AND response_fingerprint = lower(response_fingerprint) AND response_fingerprint NOT GLOB '*[^0-9a-f]*'),
      http_status INTEGER NOT NULL CHECK (http_status BETWEEN 100 AND 599),
      trace_id TEXT CHECK (trace_id IS NULL OR length(trace_id) BETWEEN 1 AND 256),
      signature_verified INTEGER NOT NULL CHECK (signature_verified IN (0, 1)),
      received_at INTEGER NOT NULL CHECK (received_at >= 0),
      UNIQUE (provider_account_key, request_fingerprint, response_fingerprint)
    ) STRICT;
    CREATE INDEX provider_raw_pages_request_idx ON provider_raw_pages(provider_account_key, request_fingerprint, received_at);
    CREATE INDEX provider_raw_pages_run_idx ON provider_raw_pages(ingest_run_id, page_no, received_at);

    DROP TABLE provider_raw_events;
    CREATE TABLE provider_raw_events (
      raw_event_id TEXT PRIMARY KEY CHECK (length(raw_event_id) = 36),
      raw_page_id TEXT NOT NULL REFERENCES provider_raw_pages(raw_page_id),
      provider_account_key TEXT NOT NULL CHECK (length(provider_account_key) BETWEEN 1 AND 128),
      ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
      external_event_id TEXT CHECK (external_event_id IS NULL OR length(external_event_id) BETWEEN 1 AND 256),
      occurred_at_text TEXT CHECK (occurred_at_text IS NULL OR length(occurred_at_text) BETWEEN 1 AND 128),
      amount_text TEXT CHECK (amount_text IS NULL OR length(amount_text) BETWEEN 1 AND 128),
      direction_text TEXT CHECK (direction_text IS NULL OR length(direction_text) BETWEEN 1 AND 64),
      alipay_order_no TEXT CHECK (alipay_order_no IS NULL OR length(alipay_order_no) BETWEEN 1 AND 128),
      merchant_order_no TEXT CHECK (merchant_order_no IS NULL OR length(merchant_order_no) BETWEEN 1 AND 128),
      trans_memo TEXT CHECK (trans_memo IS NULL OR length(trans_memo) <= 1024),
      other_account TEXT CHECK (other_account IS NULL OR length(other_account) <= 256),
      payload_fingerprint TEXT NOT NULL CHECK (length(payload_fingerprint) = 64 AND payload_fingerprint = lower(payload_fingerprint) AND payload_fingerprint NOT GLOB '*[^0-9a-f]*'),
      observed_at INTEGER NOT NULL CHECK (observed_at >= 0),
      UNIQUE (raw_page_id, ordinal)
    ) STRICT;
    CREATE INDEX provider_raw_events_external_idx ON provider_raw_events(provider_account_key, external_event_id, observed_at);

    DROP TABLE ingest_errors;
    CREATE TABLE ingest_errors (
      ingest_error_id TEXT PRIMARY KEY CHECK (length(ingest_error_id) = 36),
      ingest_run_id TEXT NOT NULL REFERENCES ingest_runs(ingest_run_id),
      provider_account_key TEXT NOT NULL CHECK (length(provider_account_key) BETWEEN 1 AND 128),
      page_no INTEGER CHECK (page_no IS NULL OR page_no >= 1),
      error_kind TEXT NOT NULL CHECK (length(error_kind) BETWEEN 1 AND 64),
      error_code TEXT NOT NULL CHECK (length(error_code) BETWEEN 1 AND 128),
      retryable INTEGER NOT NULL CHECK (retryable IN (0, 1)),
      http_status INTEGER CHECK (http_status IS NULL OR http_status BETWEEN 100 AND 599),
      response_fingerprint TEXT CHECK (response_fingerprint IS NULL OR (length(response_fingerprint) = 64 AND response_fingerprint = lower(response_fingerprint) AND response_fingerprint NOT GLOB '*[^0-9a-f]*')),
      trace_id TEXT CHECK (trace_id IS NULL OR length(trace_id) BETWEEN 1 AND 256),
      signature_verified INTEGER CHECK (signature_verified IS NULL OR signature_verified IN (0, 1)),
      details_json TEXT NOT NULL CHECK (json_valid(details_json) AND json_type(details_json) = 'object' AND length(CAST(details_json AS BLOB)) <= 8192),
      occurred_at INTEGER NOT NULL CHECK (occurred_at >= 0),
      CHECK ((http_status IS NULL AND response_fingerprint IS NULL AND trace_id IS NULL AND signature_verified IS NULL) OR (http_status IS NOT NULL AND response_fingerprint IS NOT NULL))
    ) STRICT;
    CREATE INDEX ingest_errors_run_idx ON ingest_errors(ingest_run_id, occurred_at, ingest_error_id);
  `);
  connection.exec("PRAGMA foreign_keys = ON;");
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
