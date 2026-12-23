import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

import { AlipayAccountStore } from "../src/alipay-accounts/store.ts";
import { serializeAuditContext } from "../src/audit/context.ts";
import { AppDatabase, inspectDatabaseIntegrity } from "../src/database/database.ts";
import {
  LEGACY_MIGRATIONS_V1_TO_V52,
  V51_SCHEMA_CATALOG_SHA256,
  V52_SCHEMA_CATALOG_SHA256,
} from "../src/database/legacy-manifest.ts";
import { BASELINE_V56_MIGRATION } from "../src/database/migrations.ts";
import {
  conflictFingerprint,
  normalizeProviderIdentity,
  parseOccurredAtWithPrecision,
  payloadFingerprint,
  requestFingerprint,
  responseFingerprint,
  semanticFingerprint,
} from "../src/ledger/model.ts";
import { OrderStore } from "../src/database/order-store.ts";
import { fingerprintCollectionCodeProfile } from "../src/orders/collection-profile.ts";
import { deriveCheckoutToken, digestCheckoutToken } from "../src/orders/checkout-token.ts";
import {
  createOrderRequestSchema,
  digestIdempotencyKey,
  fingerprintCreateOrderRequest,
  fingerprintOrderNote,
  orderEventDetailsFingerprint,
} from "../src/orders/model.ts";
import { ReconciliationStore } from "../src/reconciliation/store.ts";
import { RuntimeSettingsStore } from "../src/settings/store.ts";
import { SiteStore } from "../src/sites/store.ts";
import { DATABASE_COMPATIBILITY } from "../src/version.ts";
import {
  APP_LEASE_DDL,
  advanceV1Fixture,
  createUnsupportedPreV1Database,
  createV1Database,
} from "./v1-schema-fixture.ts";

const MASTER_KEY = Buffer.alloc(32, 0x53);
const APP_KEYS = generateKeyPairSync("rsa", { modulusLength: 2_048 });
const PLATFORM_KEYS = generateKeyPairSync("rsa", { modulusLength: 2_048 });
const COLLECTION_CODE = "https://qr.alipay.com/v1-upgrade-parity";
const ADMIN_HASH = `$perpay$scrypt$16384$8$1$${"a".repeat(32)}$${"b".repeat(64)}`;

function schemaCatalog(connection: DatabaseSync): string {
  return JSON.stringify(
    connection
      .prepare(
        `SELECT type, name, tbl_name AS table_name, sql
           FROM sqlite_schema
          WHERE sql IS NOT NULL
            AND name NOT GLOB 'sqlite_*'
            AND name != 'schema_migrations'
          ORDER BY type, name`,
      )
      .all(),
  );
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function withTriggerDisabled(connection: DatabaseSync, name: string, action: () => void): void {
  const row = connection
    .prepare("SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND name = ?")
    .get(name) as { sql: string } | undefined;
  assert.ok(row?.sql, `missing trigger ${name}`);
  connection.exec(`DROP TRIGGER ${name}`);
  try {
    action();
  } finally {
    connection.exec(row.sql);
  }
}

function hasGitTag(tag: string): boolean {
  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", `refs/tags/${tag}`], {
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

function extractGitModuleTree(tag: string, entry: string, dir: string, seen = new Set<string>()): void {
  if (seen.has(entry)) return;
  seen.add(entry);
  const content = execFileSync("git", ["show", `${tag}:${entry}`], {
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
  });
  const target = join(dir, entry);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, "utf8");
  for (const match of content.matchAll(/from\s+["'](\.[^"']+\.ts)["']/g)) {
    const dependency = posix.normalize(posix.join(posix.dirname(entry), match[1]!));
    extractGitModuleTree(tag, dependency, dir, seen);
  }
}

function wrapV1AuditOwner(connection: DatabaseSync, owner: AppDatabase): AppDatabase {
  const shim = new Proxy(connection, {
    get(target, prop) {
      if (prop === "prepare") {
        return (sql: string) => {
          if (/INSERT\s+INTO\s+audit_events\s*\(/i.test(sql) && !sql.includes("event_hash")) {
            const patched = sql
              .replace(/\)\s*VALUES\s*\(/i, ", previous_hash, event_hash) VALUES (")
              .replace(/\)\s*$/u, ", ?, ?)");
            const stmt = target.prepare(patched);
            return new Proxy(stmt, {
              get(sTarget, sProp) {
                if (sProp === "run") {
                  return (...args: unknown[]) => {
                    const tail = target
                      .prepare("SELECT last_event_hash FROM audit_chain_state WHERE singleton_key = 1")
                      .get() as { last_event_hash: string | null };
                    const eventHash = sha256(`v1-seed-chain:${String(tail.last_event_hash)}:${String(args[0])}`);
                    return sTarget.run(...(args as never[]), tail.last_event_hash, eventHash);
                  };
                }
                const value = Reflect.get(sTarget, sProp, sTarget);
                return typeof value === "function" ? value.bind(sTarget) : value;
              },
            });
          }
          return target.prepare(sql);
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return {
    ...owner,
    read: <T>(op: (db: DatabaseSync) => T) => owner.read(() => op(shim)),
    write: <T>(op: (db: DatabaseSync) => T) => owner.write(() => op(shim)),
  } as AppDatabase;
}

function seedPopulatedV1Database(databasePath: string, schemaVersion: 51 | 52) {
  const { connection, owner } = createV1Database(databasePath, {
    schemaVersion,
    journalMode: "DELETE",
  });
  const compatOwner = wrapV1AuditOwner(connection, owner);
  const now = Date.now() + 1_000;
  try {
    // 1. Admin identity
    connection.prepare(
      `INSERT INTO admin_identity (
         singleton_key, username, password_hash, session_generation,
         password_changed_at, created_at, updated_at
       ) VALUES (1, 'admin', ?, 1, ?, ?, ?)`,
    ).run(ADMIN_HASH, now, now, now);

    // 2. Legacy dashboard_chart_type = 'LINE' + legacy dashboard_sections
    connection.prepare(
      `UPDATE runtime_configuration
          SET revision = revision + 1,
              dashboard_chart_type = 'LINE',
              dashboard_sections = '{"summary_cards":true,"trend":true}',
              updated_at = ?
        WHERE singleton_key = 1`,
    ).run(now);

    // 3. Site defaults & site containing retired checkout_show_qr_tools key
    const settingsStore = new RuntimeSettingsStore(compatOwner, MASTER_KEY);
    settingsStore.initialize();
    const accounts = new AlipayAccountStore(compatOwner, MASTER_KEY);
    const audit = { actorId: "admin", requestId: `seed-v${schemaVersion}` };
    const account = accounts.create({
      name: `v${schemaVersion} 主账号`,
      enabled: true,
      code_payload: COLLECTION_CODE,
      environment: "PRODUCTION",
      app_id: "2026000000001234",
      private_key: APP_KEYS.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
      platform_public_key: PLATFORM_KEYS.publicKey.export({ format: "pem", type: "spki" }).toString(),
    }, audit);
    const providerAccountKey = account.provider_account_key;
    assert.ok(providerAccountKey, "expected created alipay account provider_account_key");

    const sites = new SiteStore(compatOwner, MASTER_KEY);
    const site = sites.create({
      operation_id: randomUUID(),
      client_id: "shop_v1",
      configuration: {
        name: "旧版商城",
        accepting_orders: true,
        notifications_enabled: false,
        notification_origin: null,
        return_origin: null,
        collection: { mode: "FIXED", accounts: [{ account_id: account.id, weight: 1 }] },
        policy: sites.defaults().policy,
      },
    }, audit, now + 2);

    // Inject retired checkout_show_qr_tools into both site_defaults and sites JSON
    withTriggerDisabled(connection, "site_defaults_revision_guard", () => {
      connection.exec(
        "UPDATE site_defaults SET policy = json_set(policy, '$.display.checkout_show_qr_tools', json('true'))",
      );
    });
    withTriggerDisabled(connection, "sites_revision_guard", () => {
      connection.prepare(
        "UPDATE sites SET configuration = json_set(configuration, '$.policy.display.checkout_show_qr_tools', json('false')) WHERE client_id = ?",
      ).run(site.clientId);
    });

    // 4. Create a real payment order on the v1 account/site
    const orders = new OrderStore(compatOwner, () => now + 10);
    const profileFp = fingerprintCollectionCodeProfile(COLLECTION_CODE, providerAccountKey);
    const synced = orders.syncCollectionProfile({
      alipayAccountId: account.id,
      providerAccountKey,
      codePayload: COLLECTION_CODE,
      payloadFingerprint: profileFp.payloadFingerprint,
      profileFingerprint: profileFp.profileFingerprint,
    });
    const orderReq = createOrderRequestSchema.parse({
      idempotency_key: `idem-v${schemaVersion}`,
      merchant_order_no: `M-${schemaVersion}-001`,
      amount_cents: 1_000,
      product_name: "升级校验商品",
    });
    // Seed the released order shape without asking the current store to write into a retired schema.
    const order = { orderId: randomUUID(), payableAmountCents: orderReq.amount_cents + 1 };
    const checkoutId = randomUUID(), createdAt = now + 10;
    const checkoutKey = connection.prepare("SELECT key_material FROM checkout_token_keys WHERE key_version=1").get()!;
    connection.prepare(`INSERT INTO payment_orders (
      order_id, api_client_id, alipay_account_id, merchant_order_no, idempotency_key_digest,
      idempotency_key_digest_version, request_fingerprint, request_fingerprint_version,
      requested_amount_cents, payable_amount_cents, allocation_offset_max_cents, currency,
      product_name, note_fingerprint, note_fingerprint_version, collection_profile_id,
      checkout_status, payment_status, refund_status, payment_basis, eligible_from, created_at, expires_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 1, ?, 1, ?, ?, 99, 'CNY', ?, ?, 1, ?, 'OPEN', 'UNPAID', 'NONE', 'NONE', ?, ?, ?, ?)`)
      .run(order.orderId, site.clientId, account.id, orderReq.merchant_order_no,
        digestIdempotencyKey(site.clientId, orderReq.idempotency_key), fingerprintCreateOrderRequest(orderReq, 1),
        orderReq.amount_cents, order.payableAmountCents, orderReq.product_name, fingerprintOrderNote(null),
        synced.profile.profileId, createdAt, createdAt, createdAt + 300_000, createdAt);
    connection.prepare(`INSERT INTO checkout_sessions
      (checkout_id,order_id,token_digest,token_key_version,terminal_observation_milliseconds)
      VALUES (?, ?, ?, 1, 86400000)`)
      .run(checkoutId, order.orderId, digestCheckoutToken(deriveCheckoutToken(checkoutKey.key_material as Uint8Array, checkoutId)));
    connection.prepare(`INSERT INTO amount_slots
      (slot_id,order_id,alipay_account_id,collection_profile_id,payable_amount_cents,generation,occupied_from)
      VALUES (?, ?, ?, ?, ?, 1, ?)`).run(randomUUID(), order.orderId, account.id, synced.profile.profileId,
      order.payableAmountCents, createdAt);
    const details = JSON.stringify({ amount_offset_cents: 1, slot_generation: 1 });
    connection.prepare(`INSERT INTO order_events
      (event_id,order_id,sequence,event_type,occurred_at,details_json,details_fingerprint)
      VALUES (?, ?, 1, 'CREATED', ?, ?, ?)`)
      .run(randomUUID(), order.orderId, createdAt, details, orderEventDetailsFingerprint(details));

    // 5. Populate v1 ledger rows WITH raw HTTP bodies, compressed ledger_evidence_payloads,
    //    AND pruned observation_sequence gap (seq = 5, deleted_observations = 4)
    const runId = randomUUID();
    const segmentId = randomUUID();
    const rawPageId = randomUUID();
    const rawEventId = randomUUID();
    const invalidRawEventId = randomUUID();
    const ledgerEntryId = randomUUID();
    const conflictId = randomUUID();
    const ingestErrorId = randomUUID();
    const windowStart = "2026-09-20 00:00:00";
    const windowEnd = "2026-09-20 01:00:00";
    const occurredAtText = "2026-09-20 00:15:30.250";
    const parsedOccurred = parseOccurredAtWithPrecision(occurredAtText);
    const pageBody = Buffer.from(JSON.stringify({ detail_list: [{ id: "ext-1" }, { id: "ext-bad" }] }), "utf8");
    const eventPayload = Buffer.from(JSON.stringify({ account_log_id: "ext-1", trans_amount: "10.01" }), "utf8");
    const badPayload = Buffer.from(JSON.stringify({ account_log_id: "ext-bad", trans_amount: "1.001" }), "utf8");
    const pageRespFp = responseFingerprint(pageBody);
    const pageReqFp = requestFingerprint(providerAccountKey, windowStart, windowEnd, 1, 20);
    const eventPayloadFp = payloadFingerprint(eventPayload);
    const badPayloadFp = payloadFingerprint(badPayload);
    const entrySemanticFp = semanticFingerprint({
      externalEventId: "ext-1",
      occurredAt: parsedOccurred.milliseconds,
      occurredAtPrecisionMilliseconds: parsedOccurred.precisionMilliseconds,
      amountCents: order.payableAmountCents,
      direction: "CREDIT",
      currency: "CNY",
      alipayOrderNo: "202609200001",
      merchantOrderNo: null,
      transMemo: "upgrade test",
      otherAccount: "buyer***@example.com",
    });

    normalizeProviderIdentity({
      providerAccountKey,
      providerKind: "alipay",
      endpoint: "https://openapi.alipay.com",
      externalAccountId: "2026000000001234",
    });

    connection.prepare(
      `INSERT INTO ledger_evidence_payloads (fingerprint, encoding, raw_bytes, body)
       VALUES (?, 'gzip', ?, ?)`,
    ).run(pageRespFp, pageBody.byteLength, gzipSync(pageBody));
    connection.prepare(
      `INSERT INTO ledger_evidence_payloads (fingerprint, encoding, raw_bytes, body)
       VALUES (?, 'identity', ?, ?)`,
    ).run(eventPayloadFp, eventPayload.byteLength, eventPayload);

    connection.prepare(
      `INSERT INTO ingest_runs (
         ingest_run_id, provider_account_key, scan_kind, window_start, window_end,
         page_size, status, pages_received, details_received,
         started_at, completed_at, failure_code
       ) VALUES (?, ?, 'NORMAL', ?, ?, 20, 'RUNNING', 0, 0, ?, NULL, NULL)`,
    ).run(runId, providerAccountKey, windowStart, windowEnd, now + 20);

    connection.prepare(
      `INSERT INTO ledger_cursors (
         provider_account_key, scan_lane, scan_kind, window_start, window_end,
         next_page_no, page_size, expected_total_size, overlap_milliseconds,
         complete, last_event_occurred_at, last_completed_at, updated_at, version
       ) VALUES (?, 'NORMAL', 'NORMAL', ?, ?, 1, 20, NULL, 60000, 0, NULL, NULL, ?, 1)`,
    ).run(providerAccountKey, windowStart, windowEnd, now + 20);

    connection.prepare(
      `INSERT INTO ingest_segments (
         ingest_segment_id, ingest_run_id, parent_segment_id, depth,
         window_start, window_end, split_at, state, accepted_raw_page_id,
         created_at, completed_at
       ) VALUES (?, ?, NULL, 0, ?, ?, NULL, 'PENDING', NULL, ?, NULL)`,
    ).run(segmentId, runId, windowStart, windowEnd, now + 20);

    connection.prepare(
      `INSERT INTO provider_raw_pages (
         raw_page_id, ingest_run_id, provider_account_key, window_start, window_end,
         page_no, page_size, total_size, has_more, request_fingerprint, response_fingerprint,
         http_status, headers_json, raw_body, trace_id, signature_verified, received_at,
         raw_body_reference
       ) VALUES (?, ?, ?, ?, ?, 1, 20, 2, 0, ?, ?, 200, '{}', ?, 'trace-v1', 1, ?, ?)`,
    ).run(
      rawPageId, runId, providerAccountKey, windowStart, windowEnd,
      pageReqFp, pageRespFp, Buffer.alloc(0), now + 21, pageRespFp,
    );

    // Insert with observation_sequence = 5 to simulate 4 previously pruned observations
    withTriggerDisabled(connection, "ledger_retention_state_monotonic", () => {
      connection.prepare(
        "UPDATE ledger_retention_state SET deleted_observations = 4, last_completed_at = ? WHERE singleton_key = 1",
      ).run(now + 20);
    });
    withTriggerDisabled(connection, "ingest_run_page_observations_sequence_valid_insert", () => {
      connection.prepare(
        `INSERT INTO ingest_run_page_observations (
           ingest_run_id, ingest_segment_id, raw_page_id, observation_attempt,
           observation_kind, http_status, headers_json, trace_id, signature_verified,
           observed_at, disposition, observation_sequence, transition_enforced
         ) VALUES (?, ?, ?, 1, 'ACCEPTED_LEAF', 200, '{}', 'trace-v1', 1, ?, 'PROCESSED', 5, 1)`,
      ).run(runId, segmentId, rawPageId, now + 21);
    });

    connection.prepare(
      `INSERT INTO provider_raw_events (
         raw_event_id, raw_page_id, provider_account_key, ordinal,
         external_event_id, occurred_at_text, amount_text, direction_text,
         alipay_order_no, merchant_order_no, trans_memo, other_account,
         payload_fingerprint, raw_payload, observed_at, raw_payload_reference
       ) VALUES (?, ?, ?, 0, 'ext-1', ?, ?, 'CREDIT', '202609200001', NULL, 'upgrade test', 'buyer***@example.com', ?, ?, ?, ?)`,
    ).run(
      rawEventId, rawPageId, providerAccountKey, occurredAtText,
      (order.payableAmountCents / 100).toFixed(2),
      eventPayloadFp, Buffer.alloc(0), now + 22, eventPayloadFp,
    );

    connection.prepare(
      `INSERT INTO provider_raw_events (
         raw_event_id, raw_page_id, provider_account_key, ordinal,
         external_event_id, occurred_at_text, amount_text, direction_text,
         alipay_order_no, merchant_order_no, trans_memo, other_account,
         payload_fingerprint, raw_payload, observed_at, raw_payload_reference
       ) VALUES (?, ?, ?, 1, 'ext-bad', ?, '1.001', 'CREDIT', NULL, NULL, NULL, NULL, ?, ?, ?, NULL)`,
    ).run(
      invalidRawEventId, rawPageId, providerAccountKey, occurredAtText,
      badPayloadFp, badPayload, now + 22,
    );

    connection.prepare(
      `INSERT INTO ledger_entries (
         ledger_entry_id, provider_account_key, external_event_id, raw_event_id,
         semantic_fingerprint, occurred_at, occurred_at_precision_ms, amount_cents,
         direction, currency, alipay_order_no, merchant_order_no, trans_memo,
         other_account, state, created_at, updated_at
       ) VALUES (?, ?, 'ext-1', ?, ?, ?, ?, ?, 'CREDIT', 'CNY', '202609200001', NULL, 'upgrade test', 'buyer***@example.com', 'UNALLOCATED', ?, ?)`,
    ).run(
      ledgerEntryId, providerAccountKey, rawEventId, entrySemanticFp,
      parsedOccurred.milliseconds, parsedOccurred.precisionMilliseconds,
      order.payableAmountCents, now + 22, now + 22,
    );

    connection.prepare(
      `INSERT INTO ledger_conflicts (
         conflict_id, conflict_type, provider_account_key, raw_page_id, raw_event_id,
         external_event_id, existing_ledger_entry_id, existing_semantic_fingerprint,
         incoming_semantic_fingerprint, conflict_fingerprint, details_json, status,
         resolution_json, created_at, resolved_at, resolution_operation_id, resolution_fingerprint
       ) VALUES (?, 'INVALID_AMOUNT', ?, ?, ?, 'ext-bad', NULL, NULL, NULL, ?, '{}', 'OPEN', NULL, ?, NULL, NULL, NULL)`,
    ).run(
      conflictId, providerAccountKey, rawPageId, invalidRawEventId,
      conflictFingerprint(["INVALID_AMOUNT", badPayloadFp, rawPageId, 1]),
      now + 22,
    );

    const errBody = Buffer.from('{"error":"temporary"}', "utf8");
    connection.prepare(
      `INSERT INTO ingest_errors (
         ingest_error_id, ingest_run_id, provider_account_key, page_no,
         error_kind, error_code, retryable, http_status, headers_json, raw_body,
         response_fingerprint, trace_id, signature_verified, details_json, occurred_at,
         raw_body_reference
       ) VALUES (?, ?, ?, 1, 'HTTP', 'upstream_502', 1, 502, '{}', ?, ?, 'trace-err', 0, '{}', ?, NULL)`,
    ).run(ingestErrorId, runId, providerAccountKey, errBody, responseFingerprint(errBody), now + 23);

    connection.prepare(
      `UPDATE ingest_segments
          SET state = 'COMPLETE', accepted_raw_page_id = ?, completed_at = ?
        WHERE ingest_segment_id = ?`,
    ).run(rawPageId, now + 24, segmentId);
    connection.prepare(
      `UPDATE ingest_runs
          SET status = 'COMPLETED', pages_received = 1, details_received = 2, completed_at = ?
        WHERE ingest_run_id = ?`,
    ).run(now + 24, runId);
    connection.prepare(
      `UPDATE ledger_cursors
          SET complete = 1, next_page_no = NULL, last_completed_at = ?, updated_at = ?, version = version + 1
        WHERE provider_account_key = ? AND scan_lane = 'NORMAL'`,
    ).run(now + 24, now + 24, providerAccountKey);

    // 6. Settle order manually to create payment_matches + payment_match_events + outbox_events
    const reconciliation = new ReconciliationStore(compatOwner);
    reconciliation.settleManually({
      financialOperationId: randomUUID(),
      orderId: order.orderId,
      ledgerEntryId,
      actorId: "admin",
      reason: "v1 manual settlement before upgrade",
      now: now + 30,
    });

    // 7. Insert legacy history_archives row (should produce legacy_history_archived = '1')
    connection.prepare(
      `INSERT INTO history_archives (
         archive_id, created_at, before_timestamp, schema_version, size_bytes, sha256,
         order_count, ledger_count, record_count, payment_match_event_count, status, deleted_at
       ) VALUES (?, ?, ?, ?, 4096, ?, 1, 1, 2, 1, 'AVAILABLE', NULL)`,
    ).run(randomUUID(), now + 35, now - 86_400_000, schemaVersion, "c".repeat(64));

    // 8. Append legacy chained audit_events + verified audit_event_context
    const chainTail = connection
      .prepare("SELECT last_event_hash FROM audit_chain_state WHERE singleton_key = 1")
      .get() as { last_event_hash: string | null };
    const auditEventId = randomUUID();
    const serializedContext = serializeAuditContext({
      requestId: "req-parity",
      sourceAddress: "203.0.113.10",
      userAgent: "PerPayTest/1.0",
      siteId: site.clientId,
      siteName: "旧版商城",
    });
    const auditHash = sha256(`legacy-chain-${auditEventId}`);
    connection.prepare(
      `INSERT INTO audit_events (
         event_id, occurred_at, actor_type, actor_id, action, outcome,
         subject_type, subject_id, request_id, remote_address_hash, details_json,
         previous_hash, event_hash
       ) VALUES (?, ?, 'ADMIN', 'admin', 'v1.parity.event', 'SUCCESS', 'SITE', ?, 'req-parity', ?, ?, ?, ?)`,
    ).run(
      auditEventId,
      now + 40,
      site.clientId,
      sha256("203.0.113.10"),
      JSON.stringify({ context_fingerprint: serializedContext.fingerprint, note: "preserved" }),
      chainTail.last_event_hash,
      auditHash,
    );
    connection.prepare(
      `INSERT INTO audit_event_context (
         event_id, activity_id, source_address, user_agent, site_id, site_name,
         context_json, context_fingerprint
       ) VALUES (?, NULL, '203.0.113.10', 'PerPayTest/1.0', ?, '旧版商城', ?, ?)`,
    ).run(auditEventId, site.clientId, serializedContext.json, serializedContext.fingerprint);

    // 9. Insert activity_events (with legacy external_event_id) + recorder & spool-retired capture states
    const activityEventId = randomUUID();
    connection.prepare(
      `INSERT INTO activity_events (
         event_id, activity_id, request_id, occurred_at, first_occurred_at, last_occurred_at,
         source_type, actor_type, actor_id, action, outcome, subject_type, subject_id,
         site_id, site_name, source_address, user_agent, http_method, route, http_status,
         duration_ms, event_count, is_aggregate, details_json, core_event_ids_json,
         external_event_id, aggregation_key
       ) VALUES (?, ?, 'req-act', ?, ?, ?, 'HTTP', 'ADMIN', 'admin', 'http.request', 'SUCCESS',
         NULL, NULL, ?, '旧版商城', '203.0.113.10', 'PerPayTest/1.0', 'GET', '/api/admin/v1/orders',
         200, 15, 1, 0, '{}', '[]', 'legacy-ext-spool-1', NULL)`,
    ).run(activityEventId, activityEventId, now + 41, now + 41, now + 41, site.clientId);
    connection.prepare(
      `INSERT INTO activity_capture_state (key, value_json, updated_at) VALUES ('recorder', '{"dropped":0}', ?)`,
    ).run(now + 42);
    connection.prepare(
      `INSERT INTO activity_capture_state (key, value_json, updated_at) VALUES ('spool-retired', '{"retired":true}', ?)`,
    ).run(now + 42);

    return {
      accountId: account.id,
      siteId: site.clientId,
      orderId: order.orderId,
      ledgerEntryId,
      conflictId,
      rawPageId,
      auditEventId,
      activityEventId,
      auditCount: Number((connection.prepare("SELECT COUNT(*) AS c FROM audit_events").get() as { c: bigint }).c),
    };
  } finally {
    owner.close();
  }
}

describe("PerPay v1.0.0 / v1.1.0 upgrade parity and pre-v1.0.0 rejection", () => {
  for (const startVersion of [51, 52] as const) {
    const releaseLabel = startVersion === 51 ? "v1.0.0" : "v1.1.0";

    it(`verifies read-only ${releaseLabel} (v${startVersion}) backup through v54 and upgrades to byte-identical v56 baseline`, async () => {
      const directory = mkdtempSync(join(tmpdir(), `perpay-upgrade-v${startVersion}-`));
      const databasePath = join(directory, "perpay.sqlite3");
      try {
        const seeded = seedPopulatedV1Database(databasePath, startVersion);
        const bridge = new DatabaseSync(databasePath);
        try { advanceV1Fixture(bridge); } finally { bridge.close(); }
        const rawBeforeBytes = readFileSync(databasePath);

        // 1. Read-only backup inspection must pass without touching a single byte.
        const readOnly = new DatabaseSync(databasePath, {
          readOnly: true,
          enableForeignKeyConstraints: true,
          readBigInts: true,
          defensive: true,
        });
        try {
          const integrity = inspectDatabaseIntegrity(readOnly);
          assert.equal(integrity.ok, true, JSON.stringify(integrity));
        } finally {
          readOnly.close();
        }
        assert.deepEqual(readFileSync(databasePath), rawBeforeBytes);

        // 2. In-place upgrade via AppDatabase.open()
        const upgraded = await AppDatabase.open(databasePath, { masterKey: MASTER_KEY });
        try {
          const backupPath = `${databasePath}.pre-migration-v54-to-v${DATABASE_COMPATIBILITY.maximum}.sqlite3`;
          assert.equal(existsSync(backupPath), true);
          assert.equal(upgraded.integrityCheck().ok, true);

          // 3. Verify 100% byte-identical sqlite_schema catalog vs fresh BASELINE_V56_SQL
          const fresh = new DatabaseSync(":memory:", {
            enableForeignKeyConstraints: true,
            readBigInts: true,
          });
          try {
            fresh.exec(APP_LEASE_DDL);
            fresh.exec(BASELINE_V56_MIGRATION.sql);
            assert.equal(upgraded.read(schemaCatalog), schemaCatalog(fresh));
          } finally {
            fresh.close();
          }

          // 4. Verify all business data, audit records, context, and v53/v54 transforms
          upgraded.read((db) => {
            assert.equal(
              Number((db.prepare("SELECT COUNT(*) AS c FROM schema_migrations").get() as { c: bigint }).c),
              56,
            );
            assert.equal(
              (db.prepare("SELECT value FROM system_metadata WHERE key = 'legacy_history_archived'").get() as { value: string } | undefined)?.value,
              "1",
            );
            assert.equal(
              (db.prepare("SELECT value FROM system_metadata WHERE key = 'site_display_schema_version'").get() as { value: string } | undefined)?.value,
              "2",
            );
            assert.equal(
              (db.prepare("SELECT dashboard_chart_type FROM runtime_configuration WHERE singleton_key = 1").get() as { dashboard_chart_type: string }).dashboard_chart_type,
              "AREA",
            );
            assert.equal(
              db.prepare("SELECT json_type(policy, '$.display.checkout_show_qr_tools') AS t FROM site_defaults").get()!.t,
              null,
            );
            assert.equal(
              db.prepare("SELECT json_type(configuration, '$.policy.display.checkout_show_qr_tools') AS t FROM sites WHERE client_id = ?").get(seeded.siteId)!.t,
              null,
            );
            assert.equal(
              (db.prepare("SELECT payment_status FROM payment_orders WHERE order_id = ?").get(seeded.orderId) as { payment_status: string }).payment_status,
              "CONFIRMED",
            );
            assert.equal(
              (db.prepare("SELECT state FROM ledger_entries WHERE ledger_entry_id = ?").get(seeded.ledgerEntryId) as { state: string }).state,
              "ALLOCATED",
            );
            assert.equal(
              (db.prepare("SELECT status FROM ledger_conflicts WHERE conflict_id = ?").get(seeded.conflictId) as { status: string }).status,
              "OPEN",
            );
            assert.equal(
              Number((db.prepare("SELECT COUNT(*) AS c FROM payment_matches WHERE order_id = ?").get(seeded.orderId) as { c: bigint }).c),
              1,
            );
            assert.ok(
              Number((db.prepare("SELECT COUNT(*) AS c FROM outbox_events WHERE aggregate_id = ?").get(seeded.orderId) as { c: bigint }).c) >= 1,
            );
            assert.equal(
              Number((db.prepare("SELECT COUNT(*) AS c FROM audit_events").get() as { c: bigint }).c),
              seeded.auditCount,
            );
            assert.ok(
              db.prepare("SELECT event_id FROM audit_event_context WHERE event_id = ?").get(seeded.auditEventId),
            );
            assert.ok(
              db.prepare("SELECT event_id FROM activity_events WHERE event_id = ?").get(seeded.activityEventId),
            );
            const captureKeys = (db.prepare("SELECT key FROM activity_capture_state ORDER BY key").all() as Array<{ key: string }>).map((row) => row.key);
            assert.deepEqual(captureKeys, ["recorder"]);
          });
        } finally {
          upgraded.close();
        }
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });
  }

  for (const legacyVersion of [38, 50, 51, 52, 53] as const) {
    it(`rejects direct upgrade from schema v${legacyVersion} without modifying the database`, async () => {
      const directory = mkdtempSync(join(tmpdir(), `perpay-reject-v${legacyVersion}-`));
      const databasePath = join(directory, "perpay.sqlite3");
      try {
        if (legacyVersion === 38 || legacyVersion === 50) {
          createUnsupportedPreV1Database(databasePath, legacyVersion, "DELETE");
        } else {
          createV1Database(databasePath, { schemaVersion: legacyVersion, journalMode: "DELETE" }).owner.close();
        }
        const beforeIntegrity = new DatabaseSync(databasePath, { readOnly: true, readBigInts: true });
        try {
          assert.equal(inspectDatabaseIntegrity(beforeIntegrity).ok, false);
        } finally {
          beforeIntegrity.close();
        }
        await assert.rejects(
          () => AppDatabase.open(databasePath, { masterKey: MASTER_KEY }),
          new RegExp(`不支持从早期版本数据库 \\(v${legacyVersion}\\) 直接升级，请先升级至 PerPay v1\\.2\\.0 后再升级当前版本。`, "u"),
        );
        const after = new DatabaseSync(databasePath, { readOnly: true, readBigInts: true });
        try {
          assert.equal(
            Number((after.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: bigint }).v),
            legacyVersion,
          );
          assert.equal(
            Number((after.prepare("SELECT COUNT(*) AS c FROM app_lease").get() as { c: bigint }).c),
            0,
          );
        } finally {
          after.close();
        }
        assert.equal(
          existsSync(`${databasePath}.pre-migration-v${legacyVersion}-to-v${DATABASE_COMPATIBILITY.maximum}.sqlite3`),
          false,
        );
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });
  }

  it("matches immutable git tags v1.0.0 and v1.1.0 when full git history is present", async (context) => {
    if (!hasGitTag("v1.0.0") || !hasGitTag("v1.1.0")) {
      context.skip("shallow checkout without v1.0.0 / v1.1.0 tags");
      return;
    }
    for (const [tag, expectedHash] of [
      ["v1.0.0", V51_SCHEMA_CATALOG_SHA256],
      ["v1.1.0", V52_SCHEMA_CATALOG_SHA256],
    ] as const) {
      const dir = mkdtempSync(join(tmpdir(), `perpay-git-tag-${tag}-`));
      try {
        writeFileSync(join(dir, "package.json"), '{"type":"module"}\n', "utf8");
        extractGitModuleTree(tag, "src/database/migrations.ts", dir);
        const mod = await import(pathToFileURL(join(dir, "src/database/migrations.ts")).href) as {
          migrations: ReadonlyArray<{ version: number; name: string; sql: string; postApply?: string }>;
          migrationChecksum: (migration: { version: number; name: string; sql: string; postApply?: string }) => string;
        };
        const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true, readBigInts: true });
        try {
          db.exec(APP_LEASE_DDL);
          for (const migration of mod.migrations) {
            db.exec(migration.sql);
            const manifestEntry = LEGACY_MIGRATIONS_V1_TO_V52[migration.version - 1];
            assert.ok(manifestEntry);
            assert.equal(manifestEntry.name, migration.name);
            assert.equal(manifestEntry.checksum, mod.migrationChecksum(migration));
          }
          assert.equal(sha256(schemaCatalog(db)), expectedHash);
        } finally {
          db.close();
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });
});
