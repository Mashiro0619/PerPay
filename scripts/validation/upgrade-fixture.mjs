// SPDX-License-Identifier: MIT
/**
 * Run inside isolated v1.2.x/candidate images with --network none and /app/dist.
 * Required: PERPAY_UPGRADE_ISOLATED=1, PERPAY_UPGRADE_RUN_ID, synthetic original
 * PERPAY_MASTER_KEY, and ordinary /data, /backups, /run/perpay-secrets volumes.
 * /validation-state/isolation.json must match kind, run_id, data_dir and backup_dir.
 *
 * seed [--storage-history]              Actual schema 54 services and optional large history.
 * verify --schema=<image maximum> --checkpoint=base|upgraded [--label=lowercase-label]
 * advance                               Candidate services; separate checkpoint.
 * http-verify --checkpoint=base|upgraded  Running main, loopback :6190 only.
 * summary                               Secret-free base snapshot.
 *
 * Run strict verify before starting normal workers: retries and ingest runs may
 * legitimately change their rows afterwards. HTTP checks historical access and fresh v2
 * credentials on a loopback-only deployment. Private fixture files stay
 * on the isolated state volume; stdout and snapshots contain no secret material.
 */
import { createHash, createHmac, generateKeyPairSync, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const KIND = "perpay-linux-upgrade-validation";
const v54Versions = new Set(["1.2.0", "1.2.1"]);
const TABLES = ["admin_identity", "alipay_accounts", "alipay_account_generations", "alipay_account_secrets",
  "sites", "site_secrets", "api_client_config", "api_client_keys", "webhook_signing_keys", "collection_profiles",
  "payment_orders", "checkout_sessions", "checkout_token_keys", "order_events", "provider_account_bindings",
  "ingest_runs", "provider_raw_pages", "provider_raw_events", "ledger_entries", "financial_operations",
  "payment_matches", "match_candidates", "financial_exceptions", "ledger_transactions", "ledger_postings",
  "outbox_events", "webhook_targets", "webhook_deliveries", "webhook_attempts"];
const EPAY_TABLES = ["epay_sites", "epay_credentials", "epay_orders"];

function requireCondition(condition, code) { if (!condition) throw new Error(code); }
function canonical(value) {
  if (typeof value === "bigint") return { integer: value.toString() };
  if (value instanceof Uint8Array) return { bytes: Buffer.from(value).toString("hex") };
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
function digest(value) { return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex"); }
function sameSecret(left, right) {
  return typeof left === "string" && typeof right === "string" && timingSafeEqual(
    createHash("sha256").update(left).digest(), createHash("sha256").update(right).digest());
}
function quote(value) { return '"' + value.replaceAll('"', '""') + '"'; }
function providerTime(value) { return new Date(value + 8 * 3_600_000).toISOString().slice(0, 19).replace("T", " "); }

export function growObservationHistory({ modules: m, database, providerAccountKey, count = 90_000 }) {
  requireCondition(Number.isSafeInteger(count) && count >= 1 && count <= 100_000, "invalid_observation_history_count");
  const ledger = new m.LedgerStore(database), now = Date.now();
  database.write(db => db.exec("CREATE INDEX validation_observation_seed_order ON ingest_run_page_observations(raw_page_id, observation_sequence DESC)"));
  try {
    for (let offset = 0; offset < count; offset += 100) {
      const attempts = Math.min(100, count - offset);
      const end = now;
      const run = ledger.startIngestRun({ providerAccountKey, start: providerTime(end - 60_000), end: providerTime(end), pageSize: 1, now });
      const segment = ledger.getNextPendingSegment(run.ingestRunId);
      ledger.recordSegmentPage({ ingestRunId: run.ingestRunId, ingestSegmentId: segment.ingestSegmentId,
        page: { pageNo: 1, pageSize: 1, totalSize: 2, hasMore: true, details: [{
          raw: { synthetic_probe: true }, accountLogId: "storage-probe", occurredAt: providerTime(end),
          amount: "1.00", direction: "CREDIT", alipayOrderNo: null, merchantOrderNo: null, transMemo: null, otherAccount: null,
        }] },
        evidence: { httpStatus: 200, headers: {}, body: "[]", traceId: "storage-history", signatureVerified: true }, now: now + 1 });
      // Keep every production constraint and trigger active. Short per-run batches
      // share one request history that the complete integrity scan must sort.
      if (attempts > 1) database.write(db => {
        const original = db.prepare("SELECT observation_sequence FROM ingest_run_page_observations WHERE ingest_run_id = ?").get(run.ingestRunId);
        db.prepare(`WITH RECURSIVE attempts(value) AS (
          SELECT 1 UNION ALL SELECT value + 1 FROM attempts WHERE value < ?
        ) INSERT INTO ingest_run_page_observations (
          ingest_run_id, ingest_segment_id, raw_page_id, observation_attempt, observation_kind,
          http_status, headers_json, trace_id, signature_verified, observed_at,
          disposition, observation_sequence, transition_enforced
        ) SELECT original.ingest_run_id, original.ingest_segment_id, original.raw_page_id,
          original.observation_attempt + attempts.value, original.observation_kind,
          original.http_status, original.headers_json, original.trace_id, original.signature_verified,
          original.observed_at, original.disposition, original.observation_sequence + attempts.value, original.transition_enforced
          FROM ingest_run_page_observations original CROSS JOIN attempts
          WHERE original.observation_sequence = ? ORDER BY attempts.value`).run(attempts - 1, original.observation_sequence);
        db.prepare("UPDATE ingest_runs SET pages_received = pages_received + ? WHERE ingest_run_id = ?").run(attempts - 1, run.ingestRunId);
      });
      let pending;
      while ((pending = ledger.getNextPendingSegment(run.ingestRunId))) {
        ledger.recordSegmentPage({ ingestRunId: run.ingestRunId, ingestSegmentId: pending.ingestSegmentId,
          page: { pageNo: 1, pageSize: 1, totalSize: 0, hasMore: false, details: [] },
          evidence: { httpStatus: 200, headers: {}, body: "[]", traceId: "storage-history", signatureVerified: true }, now: now + 2 });
      }
    }
  } finally {
    database.write(db => db.exec("DROP INDEX validation_observation_seed_order"));
  }
  requireCondition(database.read(db => !db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'validation_observation_seed_order'").get()), "seeding_index_retained");
  requireCondition(database.integrityCheck().ok, "historical_observations_integrity_failed");
  return database.read(captureObservationHistory);
}

function captureObservationHistory(db, maximum = Number.MAX_SAFE_INTEGER) {
  const hash = createHash("sha256");
  let count = 0;
  // Each statement returns the same columns. Preserve the old canonical bytes
  // without sorting and allocating a second object for every observation.
  const rows = db.prepare("SELECT * FROM ingest_run_page_observations WHERE observation_sequence <= ? ORDER BY observation_sequence");
  const fields = rows.columns().map(column => column.name).sort();
  const ordered = Object.create(null);
  for (const row of rows.iterate(maximum)) {
    for (const field of fields) ordered[field] = canonical(row[field]);
    hash.update(JSON.stringify(ordered) + "\n");
    count++;
  }
  return { count, sha256: hash.digest("hex") };
}

/** Recovery scenarios may import these helpers; importing this file performs no I/O. */
export async function loadImageModules(distDirectory = "/app/dist", extension = ".js") {
  requireCondition([".js", ".ts"].includes(extension), "invalid_module_extension");
  const names = ["config", "database/database", "audit/context", "identity/service", "identity/crypto",
    "settings/store", "settings/service", "settings/model", "alipay-accounts/service", "orders/service", "orders/model",
    "ledger/store", "reconciliation/store", "notifications/store", "notifications/site-processor", "security/api-signature", "version"];
  return Object.assign({}, ...await Promise.all(names.map(name => import(pathToFileURL(join(distDirectory, name + extension)).href))));
}

/** The only synthetic ledger boundary is the provider page and its verification result. */
export function recordLedgerIncome(ledger, { providerAccountKey, amountCents, occurredAt, observedAt = occurredAt + 1_000,
  externalEventId = "validation-" + randomUUID() }) {
  const amount = (amountCents / 100).toFixed(2), occurred = providerTime(occurredAt);
  const run = ledger.startIngestRun({ providerAccountKey, start: providerTime(occurredAt - 60_000),
    end: providerTime(occurredAt + 60_000), pageSize: 1, now: observedAt });
  const result = ledger.recordPage({ ingestRunId: run.ingestRunId,
    page: { pageNo: 1, pageSize: 1, totalSize: 1, hasMore: false, details: [{
      raw: { account_log_id: externalEventId, amount, direction: "CREDIT", occurred_at: occurred },
      accountLogId: externalEventId, occurredAt: occurred, amount, direction: "CREDIT",
      alipayOrderNo: "platform-" + externalEventId, merchantOrderNo: null, transMemo: null, otherAccount: null,
    }] }, evidence: { httpStatus: 200, headers: { "alipay-request-id": externalEventId },
      body: JSON.stringify({ synthetic_provider_page: true, externalEventId, amount }), traceId: externalEventId, signatureVerified: true }, now: observedAt + 1 });
  const normalized = result.normalized[0];
  requireCondition(normalized?.kind === "created", "synthetic_income_not_ingested");
  ledger.completeIngestRun({ ingestRunId: run.ingestRunId, now: observedAt + 2 });
  return { entry: normalized.entry, ingestRunId: run.ingestRunId };
}

/** All business facts below are written through the running image's own services. */
export async function seedBusinessData({ modules: m, database, config, prefix = "linux-upgrade", clock = Date.now, pendingWebhook = false }) {
  requireCondition(/^[a-z0-9-]{1,32}$/.test(prefix), "invalid_seed_prefix");
  const identity = new m.IdentityService(database, clock);
  await identity.initialize();
  requireCondition(!identity.isInitialized(), "refusing_initialized_database");
  const adminPassword = randomBytes(32).toString("base64url");
  await identity.setupAdmin(adminPassword, { requestId: prefix + "-setup", sourceAddress: "127.0.0.1", userAgent: "isolated-upgrade-validation" });
  const settingsStore = new m.RuntimeSettingsStore(database, config.masterKey);
  const settings = new m.RuntimeSettingsService({ store: settingsStore, verifyProviderApplicationKey: async () => undefined });
  settings.initialize();
  const platformPublicKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ format: "pem", type: "spki" }).toString();
  const platformFingerprint = m.publicKeyFingerprint(m.parsePlatformPublicKey(platformPublicKey).publicKey);
  const accounts = new m.AlipayAccountService({ store: settingsStore.accountStore(), verifyProviderApplicationKey: async provider => {
    requireCondition(provider.appId === "2026110500990100", "unexpected_synthetic_app_id");
    requireCondition(provider.platformKeyFingerprint === platformFingerprint, "unexpected_synthetic_platform_key");
  } });
  const audit = { actorId: "admin", requestId: prefix + "-seed", remoteAddressHash: "0".repeat(64) };
  let account = await accounts.create({ name: "隔离升级收款账号", enabled: true, environment: "PRODUCTION", app_id: null, code_payload: null }, audit);
  account = await accounts.generateApplicationKey(account.id, { revision: account.revision }, audit);
  account = await accounts.update(account.id, { revision: account.revision, name: account.name, enabled: true, environment: "PRODUCTION",
    app_id: "2026110500990100", code_payload: "https://qr.alipay.com/isolated-linux-upgrade", platform_public_key: platformPublicKey }, audit);
  requireCondition((await accounts.check(account.id)).ok, "synthetic_account_check_failed");
  const sites = settingsStore.siteStore();
  requireCondition(sites !== null, "site_schema_unavailable");
  const policy = sites.defaults().policy;
  let site = sites.create({ operation_id: randomUUID(), configuration: { name: "隔离升级业务网站", accepting_orders: true,
    notifications_enabled: false, notification_origin: "https://linux-validation.example.com", return_origin: null,
    collection: { mode: "FIXED", accounts: [{ account_id: account.id, weight: 1 }] },
    policy: { ...policy, orders: { ...policy.orders, order_ttl_seconds: 1800 } } } }, audit);
  const apiRotation = sites.rotateSecret(site.clientId, "api_secret", site.revision, audit); site = apiRotation.site;
  const notificationRotation = sites.rotateSecret(site.clientId, "webhook_secret", site.revision, audit); site = notificationRotation.site;
  site = sites.update(site.clientId, { revision: site.revision, configuration: { ...site.configuration, notifications_enabled: true } }, audit);
  const orders = new m.OrderService(database, () => settings.instanceSnapshot(), clock, sites, site.clientId,
    { accounts: () => accounts.store().snapshots(), available: id => id === account.id && accounts.get(id).configured });
  orders.initialize();
  const requests = {
    paid: m.createOrderRequestSchema.parse({ idempotency_key: prefix + "-paid", merchant_order_no: prefix + "-paid", amount_cents: 1234,
      product_name: "升级前已确认订单", notify_url: "https://linux-validation.example.com/notify" }),
    closed: m.createOrderRequestSchema.parse({ idempotency_key: prefix + "-closed", merchant_order_no: prefix + "-closed", amount_cents: 5678,
      product_name: "升级前已关闭订单" }),
  };
  const legacy = m.DATABASE_COMPATIBILITY.maximum === 54;
  const paid = orders.create(requests.paid).order;
  const closed = legacy ? orders.create(requests.closed).order : orders.create(requests.closed, undefined, "ADMIN_TEST").order;
  requireCondition(orders.close(closed.orderId).checkout.status === "CLOSED", "seed_close_failed");
  const ledger = new m.LedgerStore(database), reconciliation = new m.ReconciliationStore(database), webhooks = new m.WebhookStore(database);
  const occurredAt = Math.ceil(Math.max(clock(), paid.createdAt + 1_000) / 1_000) * 1_000;
  const observedAt = occurredAt + 1_000;
  const { entry, ingestRunId } = recordLedgerIncome(ledger, { providerAccountKey: account.provider_account_key, amountCents: paid.payableAmountCents,
    occurredAt, observedAt, externalEventId: prefix + "-income" });
  const settled = reconciliation.reconcileEntry(entry.ledgerEntryId, observedAt + 3);
  requireCondition(settled.kind === "auto_settled" && settled.orderId === paid.orderId, "seed_real_reconciliation_failed");
  if (legacy) requireCondition(webhooks.materialize(100, observedAt + 4, site.clientId) === 1, "seed_notification_not_materialized");
  const delivery = webhooks.listDeliveriesForOrder({ orderId: paid.orderId, limit: 20 }).deliveries[0];
  requireCondition(delivery?.delivery.status === "PENDING" && delivery.attempts.length === 0, "seed_notification_not_pending");
  if (!pendingWebhook) {
    const claim = webhooks.claimNext({ now: observedAt + 5, clientId: site.clientId, siteRevision: site.revision,
      maximumAttempts: 3, leaseMilliseconds: 30_000 });
    requireCondition(claim?.delivery.deliveryId === delivery.delivery.deliveryId, "seed_delivery_missing");
    const receipt = Buffer.from(JSON.stringify(legacy
      ? { schema: "perpay:webhook-ack:v1", ack: true, event_id: claim.event.eventId, delivery_id: claim.delivery.deliveryId }
      : { ack: true }));
    const complete = webhooks.completeAttempt({
      deliveryId: claim.delivery.deliveryId, attemptId: claim.attempt.attemptId, leaseToken: claim.attempt.leaseToken,
      outcome: "ACKNOWLEDGED", now: observedAt + 6, maximumAttempts: 3, retryBaseMilliseconds: 1000,
      retryMaximumMilliseconds: 60_000, httpStatus: 200, responseBytes: receipt.length,
      responseFingerprint: createHash("sha256").update(receipt).digest("hex"), ackCode: "acknowledged",
      resolvedAddressesFingerprint: "a".repeat(64), connectedAddress: "8.8.8.8", errorCode: null,
    });
    requireCondition(complete.status === "ACKNOWLEDGED", "seed_notification_not_acknowledged");
  }
  const fixture = { format: 1, version: m.APP_VERSION, instanceId: database.instanceId(), accountId: account.id,
    siteId: site.clientId, providerAccountKey: account.provider_account_key, adminPassword,
    apiKeyId: apiRotation.keyId, apiSecret: apiRotation.secret, webhookSecret: notificationRotation.secret,
    applicationKeyFingerprint: account.application_key_fingerprint,
    orders: { paid: { orderId: paid.orderId, checkoutToken: paid.checkoutToken, request: requests.paid },
      closed: { orderId: closed.orderId, checkoutToken: closed.checkoutToken, request: requests.closed } },
    ledgerEntryId: entry.ledgerEntryId, paymentMatchId: settled.paymentMatchId, candidateId: settled.candidateId,
    ingestRunId, deliveryId: delivery.delivery.deliveryId, eventId: delivery.event.eventId,
  };
  return { services: { identity, settingsStore, settings, accounts, sites, orders, ledger, reconciliation, webhooks },
    accountId: account.id, siteId: site.clientId, providerAccountKey: account.provider_account_key, fixture };
}

function snapshotKey(primary, row) {
  return primary.map(name => canonical(row[name]));
}

function auditTrail(db, through = null) {
  const rows = db.prepare(`SELECT sequence, event_id, occurred_at, actor_type, actor_id, action, outcome,
    subject_type, subject_id, request_id, remote_address_hash, details_json
    FROM audit_events WHERE ? IS NULL OR sequence <= ? ORDER BY sequence`);
  return Array.from(rows.iterate(through, through), row => ({
    sequence: Number(row.sequence), eventId: row.event_id, digest: digest(row),
  }));
}

/** Hash complete rows, including ciphertext and original column types, but never export their contents. */
export function captureSnapshot(database, fixture, imageVersion) {
  return database.read(db => {
    const schemaVersion = Number(db.prepare("SELECT MAX(version) AS value FROM schema_migrations").get().value);
    const tables = {};
    for (const table of [...TABLES, ...(schemaVersion >= 41 ? EPAY_TABLES : [])]) {
      const columns = db.prepare(`PRAGMA table_info(${quote(table)})`).all();
      requireCondition(columns.length > 0, "snapshot_table_missing:" + table);
      const primary = columns.filter(column => Number(column.pk) > 0).sort((left, right) => Number(left.pk) - Number(right.pk)).map(column => String(column.name));
      requireCondition(primary.length > 0, "snapshot_primary_key_missing:" + table);
      const names = columns.map(column => String(column.name));
      const rows = Array.from(db.prepare(`SELECT * FROM ${quote(table)}`).iterate(), row => {
        const key = snapshotKey(primary, row);
        const saved = {
          digest: digest(row),
          ...(schemaVersion === 54 && exchangeColumns[table] ? { exchangeDigest: stableExchangeDigest(table, row) } : {}),
          key,
        };
        return [JSON.stringify(key), saved];
      });
      rows.sort(([left], [right]) => left.localeCompare(right));
      tables[table] = { columns: names, primary, rows: rows.map(([, saved]) => saved) };
    }
    const audit = auditTrail(db);
    return { format: 1, imageVersion, schemaVersion,
      instanceId: database.instanceId(), accountId: fixture.accountId, siteId: fixture.siteId,
      orders: Object.fromEntries(Object.entries(fixture.orders).map(([kind, order]) => [kind, { orderId: order.orderId, checkoutTokenFingerprint: digest(order.checkoutToken) }])),
      credentialFingerprints: { api: digest(fixture.apiSecret), notification: digest(fixture.webhookSecret), application: fixture.applicationKeyFingerprint },
      ledgerEntryId: fixture.ledgerEntryId, paymentMatchId: fixture.paymentMatchId, deliveryId: fixture.deliveryId, eventId: fixture.eventId,
      tables, audit, observationHistory: captureObservationHistory(db), externalSimulation: ["Alipay application verification", "Alipay statement page and signature-verification result"],
    };
  });
}

/** Accept only the audited, one-time initialization of a previously empty merchant identity. */
function isInitializedEpayDefault(db, row, baseline, originalDigest) {
  if (!row || Number(row.revision) !== 1 || Number(row.v1_enabled) !== 1 || Number(row.v2_enabled) !== 1) return false;
  if (originalDigest !== undefined) {
    const integer = value => typeof row.revision === "bigint" ? BigInt(value) : value;
    const original = { ...row, revision: integer(0), v1_enabled: integer(0), v2_enabled: integer(0), updated_at: row.created_at };
    if (digest(original) !== originalDigest) return false;
  }
  const credentials = db.prepare("SELECT credential_id, purpose, key_version, retired_at, created_at FROM epay_credentials WHERE site_id = ?").all(row.site_id);
  const purposes = ["v1_key", "v2_merchant", "v2_platform"];
  const existingIds = new Set((baseline.tables.epay_credentials?.rows ?? []).map(saved => saved.key[0]));
  if (credentials.length !== 3 || !purposes.every(purpose => credentials.some(key => key.purpose === purpose &&
    Number(key.key_version) === 1 && key.retired_at === null && Number(key.created_at) === Number(row.updated_at) && !existingIds.has(key.credential_id)))) return false;
  const events = db.prepare(`SELECT action, actor_type, actor_id, outcome, details_json FROM audit_events
    WHERE sequence > ? AND subject_type = 'website' AND subject_id = ? AND occurred_at = ?
      AND action IN ('epay.secret_rotated', 'epay.configuration_updated') ORDER BY sequence`)
    .all(baseline.audit.at(-1)?.sequence ?? 0, row.site_id, row.updated_at);
  if (events.length !== 4 || events.some(event => event.actor_type !== "SYSTEM" || event.actor_id !== null || event.outcome !== "SUCCESS")) return false;
  const rotations = events.filter(event => event.action === "epay.secret_rotated").map(event => JSON.parse(event.details_json));
  const configured = events.find(event => event.action === "epay.configuration_updated");
  const details = configured && JSON.parse(configured.details_json);
  return purposes.every(purpose => rotations.some(event => event.purpose === purpose && event.key_version === 1)) &&
    details?.revision === 1 && details.v1_enabled === true && details.v2_enabled === true && details.defaults_initialized === true;
}

// Only the credential exchange and native target format can change existing columns.
const exchangeColumns = {
  sites: ["revision", "updated_at"],
  api_client_keys: ["retired_at"],
  webhook_signing_keys: ["retired_at"],
  api_client_config: ["secret_fingerprint", "key_version", "updated_at"],
  site_secrets: ["secret_version", "nonce", "authentication_tag", "ciphertext", "secret_fingerprint", "updated_at"],
  webhook_targets: ["target_format"],
};
function stableExchangeDigest(table, row) {
  return digest(Object.fromEntries(Object.entries(row).filter(([key]) => !exchangeColumns[table].includes(key))));
}
function validExchange(table, current, saved) {
  if (!current || !exchangeColumns[table] || saved.exchangeDigest !== stableExchangeDigest(table, current)) return false;
  if (table === "webhook_targets") return current.target_format === "NATIVE_JSON_V2";
  if (table === "api_client_keys" || table === "webhook_signing_keys") {
    return current.retired_at != null && digest({ ...current, retired_at: null }) === saved.digest;
  }
  if (table === "api_client_config") return Number(current.key_version) === 2;
  if (table === "site_secrets") return Number(current.secret_version) === 2;
  return table === "sites" && Number(current.revision) === 5;
}

function currentKeys(sites, siteId) {
  return { apiKeyId: sites.get(siteId).apiKeyId, apiSecret: sites.credential(siteId).secret,
    webhookSecret: sites.notificationSecret(siteId) };
}
export async function verifyBusinessData({ modules: m, database, config, fixture, baseline, expectedSchema }) {
  requireCondition(baseline.audit.length > 0 && baseline.tables.payment_orders.rows.length >= 2 &&
    baseline.tables.ledger_entries.rows.length > 0 && baseline.tables.financial_operations.rows.length > 0 &&
    baseline.tables.outbox_events.rows.length > 0, "baseline_business_evidence_empty");
  requireCondition(database.instanceId() === baseline.instanceId && fixture.instanceId === baseline.instanceId, "instance_identity_changed");
  const settingsStore = new m.RuntimeSettingsStore(database, config.masterKey); settingsStore.initialize();
  requireCondition(database.integrityCheck().ok, "database_integrity_failed");
  let initializedEpaySites = 0;
  requireCondition(baseline.schemaVersion === expectedSchema || (baseline.schemaVersion === 54 && expectedSchema === 55),
    "unsupported_upgrade_path");
  const exchanging = baseline.schemaVersion === 54 && expectedSchema === 55;
  const preservedRows = database.read(db => {
    if (baseline.observationHistory !== undefined) {
      requireCondition(digest(captureObservationHistory(db, baseline.observationHistory.count)) === digest(baseline.observationHistory), "historical_observations_changed");
    }
    requireCondition(Number(db.prepare("SELECT MAX(version) AS value FROM schema_migrations").get().value) === expectedSchema, "unexpected_verified_schema");
    let checked = 0;
    for (const [table, saved] of Object.entries(baseline.tables)) {
      requireCondition(TABLES.includes(table) || EPAY_TABLES.includes(table), "unknown_snapshot_table");
      const currentColumns = new Set(db.prepare(`PRAGMA table_info(${quote(table)})`).all().map(column => String(column.name)));
      requireCondition(saved.columns.every(column => currentColumns.has(column)), "preserved_column_missing:" + table);
      // Keep only the expected evidence in memory, not all rows and secret values from the live database.
      const pending = new Map(saved.rows.map(row => [JSON.stringify(row.key), row]));
      requireCondition(pending.size === saved.rows.length, "duplicate_snapshot_key:" + table);
      const rows = db.prepare(`SELECT ${saved.columns.map(quote).join(",")} FROM ${quote(table)}`);
      for (const current of rows.iterate()) {
        const key = JSON.stringify(snapshotKey(saved.primary, current));
        const row = pending.get(key);
        if (!row) continue;
        pending.delete(key);
        if (digest(current) === row.digest || (exchanging && validExchange(table, current, row))) {
          checked++;
        } else {
          requireCondition(table === "epay_sites" && isInitializedEpayDefault(db, current, baseline, row.digest), "preserved_row_changed:" + table);
          initializedEpaySites++;
        }
      }
      requireCondition(pending.size === 0, "preserved_row_changed:" + table);
    }
    const audit = auditTrail(db, baseline.audit.at(-1)?.sequence ?? 0);
    requireCondition(audit.length === baseline.audit.length, "historical_audit_count_changed");
    requireCondition(audit.every((row, i) => row.eventId === baseline.audit[i].eventId && row.digest === baseline.audit[i].digest),
      "historical_audit_bytes_changed");
    if (typeof m.inspectAuditContexts === "function") {
      requireCondition(m.inspectAuditContexts(db) === 0, "audit_context_integrity_failed");
    }
    requireCondition(!db.prepare("SELECT 1 FROM sites LEFT JOIN epay_sites ON epay_sites.site_id = sites.client_id WHERE epay_sites.pid IS NULL LIMIT 1").get(), "epay_site_identity_missing");
    if (expectedSchema >= 55) {
      const origin = kind => db.prepare("SELECT order_origin FROM payment_orders WHERE order_id=?").get(fixture.orders[kind].orderId)?.order_origin;
      requireCondition(origin("paid") === "NATIVE" && origin("closed") === (v54Versions.has(fixture.version) ? "UNATTRIBUTED" : "ADMIN_TEST"),
        "incorrect_merchant_order_visibility");
      requireCondition(db.prepare("SELECT 1 FROM native_event_log WHERE client_id=? AND event_id=? AND order_id=?")
        .get(fixture.siteId, fixture.eventId, fixture.orders.paid.orderId), "missing_original_event");
      if (exchanging) {
        requireCondition(!db.prepare("SELECT 1 FROM site_secret_grace").get(), "old_credential_not_revoked");
        requireCondition(Number(db.prepare("SELECT count(*) AS n FROM audit_events WHERE action='site.native_key_upgraded' AND subject_id=?")
          .get(fixture.siteId).n) === 2, "unexpected_native_key_exchange_count");
      }
    }
    return checked;
  });
  const settings = new m.RuntimeSettingsService({ store: settingsStore, verifyProviderApplicationKey: async () => { throw new Error("verification_must_not_contact_provider"); } });
  const sites = settingsStore.siteStore(), accounts = settingsStore.accountStore(); accounts.verifySecrets();
  const account = accounts.snapshot(fixture.accountId);
  requireCondition(account.applicationKey?.fingerprint === fixture.applicationKeyFingerprint, "application_key_identity_changed");
  const keys = currentKeys(sites, fixture.siteId);
  if (exchanging) {
    requireCondition(keys.apiSecret.startsWith("pp_api_") && !sameSecret(keys.apiSecret.slice(7), fixture.apiSecret), "api_key_not_replaced");
    requireCondition(keys.webhookSecret.startsWith("pp_wh_") && !sameSecret(keys.webhookSecret.slice(6), fixture.webhookSecret), "notification_key_not_replaced");
    settingsStore.initialize();
    requireCondition(digest(currentKeys(sites, fixture.siteId)) === digest(keys), "credentials_replaced_twice");
  } else {
    requireCondition(sameSecret(keys.apiSecret, fixture.apiSecret), "original_api_credential_unusable");
    requireCondition(sameSecret(keys.webhookSecret, fixture.webhookSecret), "original_notification_credential_unusable");
  }
  const passwordHash = database.read(db => String(db.prepare("SELECT password_hash FROM admin_identity WHERE singleton_key=1").get().password_hash));
  requireCondition(await m.verifyPassword(fixture.adminPassword, passwordHash), "original_admin_password_unusable");
  const orders = new m.OrderService(database, () => settings.instanceSnapshot(), undefined, sites, fixture.siteId, { accounts: () => accounts.snapshots() });
  for (const order of Object.values(fixture.orders)) requireCondition(sameSecret(orders.adminCheckoutToken(order.orderId), order.checkoutToken), "original_checkout_capability_changed");
  const payment = database.read(db => db.prepare("SELECT payment_status,payment_basis FROM payment_orders WHERE order_id=?").get(fixture.orders.paid.orderId));
  requireCondition(payment.payment_status === "CONFIRMED" && payment.payment_basis === "INFERRED", "confirmed_payment_changed");
  const delivery = new m.WebhookStore(database).delivery(fixture.deliveryId);
  requireCondition(delivery?.delivery.status === "ACKNOWLEDGED" && delivery.attempts.length === 1 && delivery.event.eventId === fixture.eventId, "historical_notification_changed");
  return { ok: true, imageVersion: m.APP_VERSION, schemaVersion: expectedSchema, instanceId: baseline.instanceId,
    preservedRows, initializedEpaySites, historicalAuditEvents: baseline.audit.length, historicalAuditHead: baseline.audit.at(-1)?.eventId ?? null,
    originalAdminPasswordVerified: true, originalCredentialsVerified: !exchanging, replacedCredentialsVerified: exchanging, originalCheckoutTokensVerified: true,
    paidOrderId: fixture.orders.paid.orderId, closedOrderId: fixture.orders.closed.orderId, acknowledgedDeliveryId: fixture.deliveryId,
    networkUsed: false, verifiedAt: new Date().toISOString() };
}

// Run only on the isolated upgrade fixture, after checking that migration itself
// did not enqueue a second delivery. No network access or merchant side effect.
async function verifyHistoricalReplay(m, database, sites, fixture) {
  const webhooks = new m.WebhookStore(database);
  const original = webhooks.delivery(fixture.deliveryId);
  requireCondition(original?.attempts[0]?.nativeVersion === 1 && original.isLatest, "original_attempt_not_preserved");
  const now = Math.max(Date.now(), original.delivery.updatedAt);
  const { delivery } = webhooks.replay({
    deliveryId: fixture.deliveryId, redeliveryId: randomUUID(), actorId: "admin",
    expectedClientId: fixture.siteId, activeAllowedOrigin: original.target.allowedOrigin,
    reason: "隔离升级演练", now,
  });
  requireCondition(delivery.deliveryId !== fixture.deliveryId && delivery.generation === 2 &&
    delivery.eventId === fixture.eventId, "replay_identity_changed");
  const processor = new m.SiteWebhookProcessor({ sites, webhooks, clock: () => now,
    transport: () => ({ async post(input) {
      input.beforeSend?.();
      const h = input.headers;
      const event = JSON.parse(input.body.toString("utf8"));
      const material = ["perpay:webhook:v2", fixture.siteId, h["x-perpay-webhook-timestamp"],
        delivery.deliveryId, fixture.eventId, "1", createHash("sha256").update(input.body).digest("hex")].join("\n");
      const expected = "v2=" + createHmac("sha256", sites.notificationSecret(fixture.siteId)).update(material).digest("hex");
      requireCondition(h["x-perpay-webhook-signature"] === expected && h["x-perpay-webhook-site-id"] === fixture.siteId &&
        h["x-perpay-webhook-delivery-id"] === delivery.deliveryId && h["x-perpay-webhook-event-id"] === fixture.eventId &&
        h["x-perpay-webhook-attempt"] === "1" && event.schema === "perpay:event:v2" &&
        event.event_id === fixture.eventId && event.order_id === fixture.orders.paid.orderId &&
        event.payment_status === "CONFIRMED", "invalid_historical_replay");
      const body = Buffer.from('{"ack":true}');
      return { status: 200, contentType: "application/json", contentEncoding: null, body,
        responseFingerprint: createHash("sha256").update(body).digest("hex"),
        resolvedAddressesFingerprint: "a".repeat(64), connectedAddress: "192.0.2.1" };
    } }),
  });
  const result = await processor.processOne();
  const replay = webhooks.delivery(delivery.deliveryId);
  requireCondition(result.outcome === "ACKNOWLEDGED" && replay.attempts[0].nativeVersion === 2 &&
    replay.attempts[0].previousKeyId === null &&
    replay.attempts[0].requestBodyFingerprint !== original.attempts[0].requestBodyFingerprint,
    "historical_replay_not_delivered_v2");
}

export async function advanceBusinessData({ modules: m, database, config, fixture }) {
  requireCondition(m.DATABASE_COMPATIBILITY.maximum === 55, "advance_requires_candidate_schema");
  const settingsStore = new m.RuntimeSettingsStore(database, config.masterKey); settingsStore.initialize();
  const settings = new m.RuntimeSettingsService({ store: settingsStore, verifyProviderApplicationKey: async () => { throw new Error("no_external_verification"); } });
  const sites = settingsStore.siteStore(), accounts = settingsStore.accountStore();
  if (v54Versions.has(fixture.version)) await verifyHistoricalReplay(m, database, sites, fixture);
  const orders = new m.OrderService(database, () => settings.instanceSnapshot(), undefined, sites, fixture.siteId,
    { accounts: () => accounts.snapshots(), available: id => id === fixture.accountId && accounts.view(id).configured });
  const request = m.createOrderRequestSchema.parse({ idempotency_key: "linux-upgrade-after-migration", merchant_order_no: "linux-upgrade-after-migration",
    amount_cents: 9012, product_name: "升级后新增业务事实", notify_url: "https://linux-validation.example.com/notify" });
  const created = orders.create(request);
  requireCondition(created.created, "advance_order_already_exists");
  const occurredAt = Math.ceil(Math.max(Date.now(), created.order.createdAt + 1_000) / 1_000) * 1_000, observedAt = occurredAt + 1_000;
  const { entry } = recordLedgerIncome(new m.LedgerStore(database), { providerAccountKey: fixture.providerAccountKey,
    amountCents: created.order.payableAmountCents, occurredAt, observedAt, externalEventId: "linux-upgrade-new-income" });
  const result = new m.ReconciliationStore(database).reconcileEntry(entry.ledgerEntryId, observedAt + 3);
  requireCondition(result.kind === "auto_settled" && result.orderId === created.order.orderId, "advance_reconciliation_failed");
  requireCondition(new m.WebhookStore(database).listDeliveriesForOrder({ orderId: created.order.orderId, limit: 1 }).deliveries.length === 1, "missing_new_delivery");
  return { ...fixture, ...currentKeys(sites, fixture.siteId), orders: { ...fixture.orders, upgraded: { orderId: created.order.orderId, checkoutToken: created.order.checkoutToken, request } },
    upgradedLedgerEntryId: entry.ledgerEntryId, upgradedPaymentMatchId: result.paymentMatchId };
}

/** The only network permitted by this mode is the running container's loopback HTTP listener. */
export async function verifyHttpIdentity({ modules: m, config, fixture, request = fetch }) {
  const publicUrl = new URL(config.publicOrigin);
  requireCondition(publicUrl.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(publicUrl.hostname) && publicUrl.port === "6190", "http_probe_requires_loopback_origin");
  const base = "http://127.0.0.1:6190";
  const send = (path, options = {}) => request(base + path, { redirect: "error", signal: AbortSignal.timeout(15_000), ...options });
  const login = await send("/api/admin/v1/session/login", { method: "POST", headers: { origin: config.publicOrigin, "content-type": "application/json" }, body: JSON.stringify({ password: fixture.adminPassword }) });
  requireCondition(login.status === 200, "original_admin_http_login_failed");
  const cookie = login.headers.getSetCookie().map(value => value.split(";", 1)[0]).join("; ");
  const account = await send("/api/admin/v1/alipay-accounts/" + fixture.accountId, { headers: { cookie } });
  requireCondition(account.status === 200, "original_account_http_read_failed");
  const accountValue = (await account.json()).data;
  requireCondition(accountValue.id === fixture.accountId && accountValue.application_key_fingerprint === fixture.applicationKeyFingerprint, "http_account_identity_changed");
  const native = m.DATABASE_COMPATIBILITY.maximum >= 55;
  let credentials;
  if (native) {
    const csrf = cookie.split("; ").find(value => value.startsWith("perpay_csrf="))?.slice("perpay_csrf=".length);
    const viewed = await send("/api/admin/v1/sites/" + fixture.siteId + "/secrets/api_secret/actions/view", {
      method: "POST", headers: { cookie, origin: config.publicOrigin, "content-type": "application/json", "x-csrf-token": csrf }, body: "{}",
    });
    requireCondition(viewed.ok, "current_api_exchange_failed");
    const { data } = await viewed.json();
    credentials = { secret: data.secret, keyId: data.key_id, clientId: fixture.siteId };
    if (fixture.apiKeyId) requireCondition(credentials.keyId === fixture.apiKeyId &&
      sameSecret(fixture.apiSecret, credentials.secret), "http_current_credential_mismatch");
  }
  const signedCall = (path, payload) => {
    const body = payload ? Buffer.from(JSON.stringify(payload)) : Buffer.alloc(0);
    const method = payload ? "POST" : "GET";
    const signed = m.signApiRequest({ ...credentials, method, target: path, body,
      timestamp: String(Math.floor(Date.now() / 1000)), nonce: m.createApiRequestNonce() });
    return send(path, { method, headers: {
      ...(payload ? { "content-type": "application/json" } : {}), "x-perpay-client-id": signed.clientId,
      "x-perpay-key-id": signed.keyId, "x-perpay-timestamp": signed.timestamp,
      "x-perpay-nonce": signed.nonce, "x-perpay-signature": signed.signature }, ...(payload ? { body } : {}) });
  };
  const checked = [];
  for (const [kind, order] of Object.entries(fixture.orders)) {
    const redirect = await request(base + "/api/admin/v1/orders/" + order.orderId + "/checkout", { headers: { cookie }, redirect: "manual", signal: AbortSignal.timeout(15_000) });
    requireCondition(redirect.status === 302 && sameSecret(redirect.headers.get("location"), "/checkout/" + encodeURIComponent(order.checkoutToken)), "original_checkout_redirect_changed");
    const checkout = await send("/api/public/v1/checkouts/" + encodeURIComponent(order.checkoutToken));
    const checkoutValue = await checkout.json();
    requireCondition(checkout.status === 200 && checkoutValue.data?.merchant_order_no === order.request.merchant_order_no, "original_checkout_token_not_consumed");
    if (kind !== "closed") requireCondition(checkoutValue.data.payment.status === "CONFIRMED", "http_confirmed_payment_changed");
    else requireCondition(checkoutValue.data.checkout.status === "CLOSED" && !checkoutValue.data.payment_instructions, "closed_checkout_reopened");
    let lookupStatus = null, idempotentReplayStatus = null;
    if (native) {
      const lookup = await signedCall("/api/v2/orders/" + order.orderId);
      lookupStatus = lookup.status;
      if (kind === "closed") {
        requireCondition(lookup.status === 404, "ambiguous_order_visible_to_merchant");
      } else {
        const current = (await lookup.json()).data;
        requireCondition(lookup.status === 200 && current.order_id === order.orderId &&
          current.payment_status === "CONFIRMED" && current.received_amount_cents === current.payable_amount_cents,
          "http_native_payment_not_found");
        if (kind === "upgraded" || !v54Versions.has(fixture.version)) {
          const replay = await signedCall("/api/v2/orders", order.request);
          requireCondition(replay.status === 200 && (await replay.json()).data?.order_id === order.orderId, "v2_request_not_replayed");
          idempotentReplayStatus = replay.status;
        }
      }
    }
    checked.push({ kind, orderId: order.orderId, checkoutHttpStatus: checkout.status, originalCapabilityMatched: true,
      lookupStatus, idempotentReplayStatus });
  }
  if (native) {
    const event = await signedCall("/api/v2/events/" + fixture.eventId);
    const value = (await event.json()).data;
    requireCondition(event.ok && value?.schema === "perpay:event:v2" && value.event_id === fixture.eventId &&
      value.order_id === fixture.orders.paid.orderId, "original_event_not_accessible");
  }
  return { ok: true, mode: "http-verify", imageVersion: m.APP_VERSION, administratorLoginVerified: true, originalAccountIdentityVerified: true,
    orders: checked, networkScope: "container-loopback-only", externalAlipayUnavailableByDesign: true };
}

export function assertIsolation(environment = process.env, platform = process.platform) {
  requireCondition(platform === "linux", "linux_container_required");
  requireCondition(environment.PERPAY_UPGRADE_ISOLATED === "1", "explicit_isolation_required");
  const runId = environment.PERPAY_UPGRADE_RUN_ID;
  requireCondition(typeof runId === "string" && /^[a-z0-9][a-z0-9-]{7,79}$/.test(runId), "unique_run_id_required");
  requireCondition(environment.PERPAY_DATA_DIR === "/data" && environment.PERPAY_BACKUP_DIR === "/backups" &&
    environment.PERPAY_SECRETS_DIR === "/run/perpay-secrets", "isolated_volume_paths_required");
  for (const path of ["/data", "/backups", "/run/perpay-secrets", "/validation-state"]) {
    const stat = lstatSync(path);
    requireCondition(stat.isDirectory() && !stat.isSymbolicLink() && realpathSync(path) === path, "ordinary_isolated_directory_required");
  }
  const markerPath = "/validation-state/isolation.json", stat = lstatSync(markerPath);
  requireCondition(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 4096, "invalid_isolation_marker");
  const marker = JSON.parse(readFileSync(markerPath, "utf8"));
  requireCondition(marker.kind === KIND && marker.run_id === runId && marker.data_dir === "/data" && marker.backup_dir === "/backups", "isolation_marker_mismatch");
  return { runId, stateDirectory: "/validation-state" };
}

function readState(path) {
  const stat = lstatSync(path);
  requireCondition(stat.isFile() && !stat.isSymbolicLink() && (stat.mode & 0o077) === 0 && stat.size < 8 * 1024 * 1024, "private_fixture_state_required");
  return JSON.parse(readFileSync(path, "utf8"));
}

export async function runUpgradeFixture(arguments_ = process.argv.slice(2), environment = process.env) {
  const isolation = assertIsolation(environment); process.umask(0o077);
  const [mode, ...flags] = arguments_;
  requireCondition(["seed", "verify", "advance", "http-verify", "summary"].includes(mode), "invalid_upgrade_mode");
  const checkpointFlag = flags.find(value => /^--checkpoint=(base|upgraded)$/.test(value));
  const checkpoint = checkpointFlag?.slice("--checkpoint=".length) ?? "base";
  const suffix = checkpoint === "base" ? "" : "-upgraded";
  const privatePath = join(isolation.stateDirectory, "private-fixture" + suffix + ".json"), snapshotPath = join(isolation.stateDirectory, "snapshot" + suffix + ".json");
  if (mode === "summary") { requireCondition(flags.length === 0, "unexpected_summary_options"); return readState(snapshotPath); }
  const m = await loadImageModules();
  const schemaFlag = flags.find(value => /^--schema=[1-9][0-9]{0,5}$/.test(value)), labelFlag = flags.find(value => /^--label=[a-z0-9-]{1,40}$/.test(value));
  const expectedSchema = schemaFlag ? Number(schemaFlag.slice("--schema=".length)) : m.DATABASE_COMPATIBILITY.maximum;
  if (mode === "verify") {
    requireCondition((flags.length === 2 || flags.length === 3 && labelFlag) && schemaFlag && checkpointFlag, "verify_requires_schema_and_checkpoint");
    requireCondition(m.DATABASE_COMPATIBILITY.maximum === expectedSchema, "verification_image_schema_mismatch");
  }
  if (mode === "advance") requireCondition(flags.length === 0 && m.DATABASE_COMPATIBILITY.maximum === 55, "advance_requires_candidate_schema");
  if (mode === "http-verify") requireCondition(flags.length === 1 && checkpointFlag, "http_verify_requires_checkpoint");
  const config = m.loadConfig(environment);
  requireCondition(config.databasePath === "/data/perpay.sqlite3", "unexpected_database_path");
  if (mode === "seed") {
    requireCondition((flags.length === 0 || flags.length === 1 && flags[0] === "--storage-history") && v54Versions.has(m.APP_VERSION) && m.DATABASE_COMPATIBILITY.maximum === 54, "seed_requires_actual_v1_2_image");
    requireCondition(!existsSync(config.databasePath) && !existsSync(privatePath) && !existsSync(snapshotPath), "refusing_existing_fixture_data");
  } else {
    requireCondition(existsSync(config.databasePath), "verification_requires_existing_database");
  }
  const fixture = mode === "seed" ? null : readState(privatePath), baseline = mode === "seed" ? null : readState(snapshotPath);
  if (fixture) requireCondition(fixture.runId === isolation.runId && baseline.runId === isolation.runId, "snapshot_run_id_mismatch");
  if (mode === "http-verify") return verifyHttpIdentity({ modules: m, config, fixture });
  const openedAt = performance.now();
  const database = await m.AppDatabase.open(config.databasePath, { masterKey: config.masterKey });
  const openMilliseconds = Math.round(performance.now() - openedAt);
  try {
    if (mode === "seed") {
      const seeded = await seedBusinessData({ modules: m, database, config });
      if (flags.includes("--storage-history")) growObservationHistory({ modules: m, database, providerAccountKey: seeded.providerAccountKey });
      const snapshot = captureSnapshot(database, seeded.fixture, m.APP_VERSION);
      requireCondition(snapshot.schemaVersion === 54, "seed_schema_is_not_54");
      writeFileSync(privatePath, JSON.stringify({ runId: isolation.runId, ...seeded.fixture }) + "\n", { mode: 0o600, flag: "wx" });
      writeFileSync(snapshotPath, JSON.stringify({ runId: isolation.runId, ...snapshot }) + "\n", { mode: 0o600, flag: "wx" });
      return { ok: true, mode, runId: isolation.runId, imageVersion: m.APP_VERSION, schemaVersion: snapshot.schemaVersion,
        instanceId: snapshot.instanceId, accountId: snapshot.accountId, siteId: snapshot.siteId,
        orders: snapshot.orders, historicalAuditEvents: snapshot.audit.length, historicalAuditHead: snapshot.audit.at(-1)?.eventId ?? null,
        notificationStatus: "ACKNOWLEDGED", observationHistory: snapshot.observationHistory,
        databaseBytes: statSync(config.databasePath).size, maxRssKiB: process.resourceUsage().maxRSS, networkUsed: false };
    }
    if (mode === "advance") {
      const upgradedPrivatePath = join(isolation.stateDirectory, "private-fixture-upgraded.json"), upgradedSnapshotPath = join(isolation.stateDirectory, "snapshot-upgraded.json");
      requireCondition(!existsSync(upgradedPrivatePath) && !existsSync(upgradedSnapshotPath), "upgraded_checkpoint_already_exists");
      await verifyBusinessData({ modules: m, database, config, fixture, baseline, expectedSchema: m.DATABASE_COMPATIBILITY.maximum });
      const advanced = await advanceBusinessData({ modules: m, database, config, fixture });
      const snapshot = captureSnapshot(database, advanced, m.APP_VERSION);
      writeFileSync(upgradedPrivatePath, JSON.stringify(advanced) + "\n", { mode: 0o600, flag: "wx" });
      writeFileSync(upgradedSnapshotPath, JSON.stringify({ runId: isolation.runId, ...snapshot }) + "\n", { mode: 0o600, flag: "wx" });
      return { ok: true, mode, runId: isolation.runId, imageVersion: m.APP_VERSION, schemaVersion: snapshot.schemaVersion,
        newOrderId: advanced.orders.upgraded.orderId, newLedgerEntryId: advanced.upgradedLedgerEntryId,
        newPaymentMatchId: advanced.upgradedPaymentMatchId, historicalAuditEvents: snapshot.audit.length, historicalAuditHead: snapshot.audit.at(-1)?.eventId ?? null,
        checkpoint: "upgraded", networkUsed: false };
    }
    const result = await verifyBusinessData({ modules: m, database, config, fixture, baseline, expectedSchema });
    const label = labelFlag?.slice("--label=".length) ?? expectedSchema + "-" + checkpoint;
    writeFileSync(join(isolation.stateDirectory, "verify-" + label + ".json"), JSON.stringify(result) + "\n", { mode: 0o600 });
    return { ...result, openMilliseconds, databaseBytes: statSync(config.databasePath).size,
      observationHistory: baseline.observationHistory, maxRssKiB: process.resourceUsage().maxRSS };
  } finally { database.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { process.stdout.write(JSON.stringify(await runUpgradeFixture()) + "\n"); }
  catch (error) {
    // Never print assertion values, credential-bearing rows, config input, or stack locals.
    const reason = error instanceof Error && /database or disk is full/.test(error.message) ? "sqlite_storage_full"
      : error instanceof Error && /^[a-z0-9_:]+$/.test(error.message) ? error.message : "inspect_isolated_fixture_privately";
    process.stderr.write(JSON.stringify({ ok: false, error: "isolated_upgrade_validation_failed", reason }) + "\n");
    process.exitCode = 1;
  }
}
