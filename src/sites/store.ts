import { randomBytes, randomUUID } from "node:crypto";
import { EpayStore } from "../epay/store.ts";
import { deleteOwnerAssets } from "../checkout-themes/store.ts";
import { nextDispatchSite } from "../notifications/dispatch-index.ts";
import type { DatabaseSync } from "node:sqlite";
import type { AppDatabase } from "../database/database.ts";
import { appendAuditEvent, IdentityTransaction } from "../database/identity-store.ts";
import { assertChangedOnce, statementFor } from "../database/statement.ts";
import { auditChanges, auditSiteContext, redactedAuditChange, type AuditChange } from "../audit/context.ts";
import type { SiteSecretPurpose } from "../settings/crypto.ts";
import type { SettingsAuditContext } from "../settings/store.ts";
import { SiteSecretCipher, merchantSecret } from "./crypto.ts";
import { apiKeyId } from "../security/api-signature.ts";
import { CHECKOUT_FIELDS } from "../shared/checkout-display.ts";
import { checkoutLogoVersion } from "../shared/checkout-logo.ts";
import {
  changeSiteClientIdInputSchema, fingerprintSiteClientIdChange,
  fingerprintSiteCreationPayload,
  createSiteInputSchema, generateSiteClientId, siteClientIdSchema,
  sitePolicySchema, updateSiteDefaultsInputSchema, updateSiteInputSchema,
  type SiteConfiguration, type SitePolicy, type SiteSnapshot,
} from "./model.ts";
import {
  decryptSiteSecret, readPrevious, readSecret, readSite, readSitePage, recordedSite,
  requiredSite, secretFingerprint, siteByPublicId, SiteError, siteInteger, type SecretRow,
} from "./records.ts";

export { exportSiteSecret, readSite, requiredSite, SiteError, type SiteErrorCode } from "./records.ts";

type DatabaseOwner = Pick<AppDatabase, "read" | "write" | "instanceId">;
const SITE_POLICY_AUDIT_FIELDS = ["orders.order_ttl_seconds", "orders.amount_offset_mode", "orders.allow_zero_amount_offset", "orders.amount_offset_maximum_cents", "orders.amount_reuse_cooldown_seconds", "orders.pending_order_limit",
  ...Object.keys(CHECKOUT_FIELDS).map((key) => `display.${key}`),
  "notification_delivery.timeout_milliseconds",
  "notification_delivery.maximum_attempts", "notification_delivery.retry_base_seconds", "notification_delivery.retry_maximum_seconds"];
const SITE_AUDIT_FIELDS = ["name", "accepting_orders", "notifications_enabled", "notification_origin", "return_origin", "collection.mode", "collection.accounts",
  ...SITE_POLICY_AUDIT_FIELDS.map(field => "policy." + field)];
function summarizeLogoDigest(logo: string | null | undefined): string | null {
  return logo ? `png:${checkoutLogoVersion(logo)}` : null;
}
function summarizePolicyForAudit(policy: SitePolicy): SitePolicy {
  return {
    ...policy,
    display: {
      ...policy.display,
      checkout_logo_png_base64: summarizeLogoDigest(policy.display.checkout_logo_png_base64),
    },
  };
}
function summarizeConfigurationForAudit(configuration: SiteConfiguration): SiteConfiguration {
  return {
    ...configuration,
    policy: summarizePolicyForAudit(configuration.policy),
  };
}
const currentRevision = statementFor("SELECT 1 FROM sites WHERE client_id=? AND revision=? AND deleted_at IS NULL");
const advanceRevision = statementFor(`
  UPDATE sites SET revision = revision + 1, updated_at = ?
   WHERE client_id = ? AND revision = ? AND deleted_at IS NULL
`);
const clearGrace = statementFor("DELETE FROM site_secret_grace WHERE client_id = ? AND secret_name = ?");
const keepGrace = statementFor(`
  INSERT INTO site_secret_grace(
    client_id, secret_name, secret_version, key_version, key_id, cipher_version,
    nonce, ciphertext, authentication_tag, secret_fingerprint, expires_at
  )
  SELECT client_id, secret_name, secret_version, ?, ?, cipher_version,
         nonce, ciphertext, authentication_tag, secret_fingerprint, ?
    FROM site_secrets WHERE client_id = ? AND secret_name = ?
`);
const storeSecret = statementFor(`
  INSERT INTO site_secrets(
    client_id, secret_name, secret_version, cipher_version, nonce, ciphertext,
    authentication_tag, secret_fingerprint, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(client_id, secret_name) DO UPDATE SET
    secret_version = excluded.secret_version, cipher_version = excluded.cipher_version,
    nonce = excluded.nonce, ciphertext = excluded.ciphertext,
    authentication_tag = excluded.authentication_tag,
    secret_fingerprint = excluded.secret_fingerprint, updated_at = excluded.updated_at
`);

function clearPrevious(connection: DatabaseSync, site: SiteSnapshot, purpose: SiteSecretPurpose): boolean {
  const expires = purpose === "api_secret" ? site.apiPreviousExpiresAt : site.webhookPreviousExpiresAt;
  const { changes } = clearGrace(connection).run(site.clientId, purpose);
  if (expires === null && !changes) return false;
  assertChangedOnce(changes, "site secret grace removal");
  return true;
}

export class SiteStore {
  readonly #database: DatabaseOwner;
  readonly #cipher: SiteSecretCipher;
  readonly epay: EpayStore;
  constructor(database: DatabaseOwner, masterKey: Uint8Array) {
    this.#database = database;
    this.#cipher = new SiteSecretCipher(masterKey, database.instanceId());
    this.epay = new EpayStore(database, masterKey);
  }

  get(clientId: string): SiteSnapshot | null {
    siteClientIdSchema.parse(clientId);
    return this.#database.read(connection => readSite(connection, clientId));
  }

  list(afterClientId: string | null = null, limit = 100, search = ""): readonly SiteSnapshot[] {
    if (typeof search !== "string" || search.length > 128) throw new RangeError("website search is invalid");
    if (afterClientId !== null) siteClientIdSchema.parse(afterClientId);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new RangeError("website page limit is invalid");
    return this.#database.read(connection => readSitePage(connection, afterClientId, limit, search));
  }

  checkOrderAdmission(clientId: string, now = Date.now()): void {
    siteClientIdSchema.parse(clientId);
    this.#database.read(connection => { assertSiteCanCreate(connection, clientId, now); });
  }

  defaults(): { revision: number; policy: SitePolicy } {
    return this.#database.read(readDefaults);
  }

  saveDefaults(input: unknown, audit: SettingsAuditContext, now = Date.now()): { revision: number; policy: SitePolicy } {
    const parsed = updateSiteDefaultsInputSchema.parse(input);
    return this.#database.write(connection => {
      const current = readDefaults(connection);
      checkRevision(current.revision, parsed.revision);
      const updated = connection.prepare(
        "UPDATE site_defaults SET revision = revision + 1, policy = ?, updated_at = max(updated_at, ?) WHERE singleton_key = 1 AND revision = ?",
      ).run(JSON.stringify(parsed.policy), now, parsed.revision);
      changed(updated.changes);
      auditSite(connection, audit, "site_defaults.updated", "defaults", now, { revision: parsed.revision + 1 }, auditChanges(summarizePolicyForAudit(current.policy), summarizePolicyForAudit(readDefaults(connection).policy), SITE_POLICY_AUDIT_FIELDS));
      return readDefaults(connection);
    });
  }

  create(
    input: unknown,
    audit: SettingsAuditContext,
    now = Date.now(),
  ): SiteSnapshot {
    const parsed = createSiteInputSchema.parse(input);
    if (parsed.configuration.notifications_enabled) throw new SiteError("site_secret_missing", "请先创建网站并生成通知签名密钥，再开启通知。");
    const fingerprint = fingerprintSiteCreationPayload(parsed.client_id, parsed.configuration);
    return this.#database.write(connection => {
      const previous = connection.prepare("SELECT client_id, request_fingerprint FROM site_creation_requests WHERE operation_id = ?").get(parsed.operation_id) as { client_id: string; request_fingerprint: string } | undefined;
      if (previous) {
        if (previous.request_fingerprint !== fingerprint) {
          throw new SiteError("site_operation_conflict", "创建请求已用于其他网站配置。");
        }
        return recordedSite(connection, previous.client_id, "website creation record has no website");
      }
      const clientId = parsed.client_id ?? generateSiteClientId();
      requireUnusedClientId(connection, clientId);
      const configuration = resolveSiteCollection(connection, parsed.configuration);
      new IdentityTransaction(connection).ensureApiClientIdentity(clientId, now);
      connection.prepare("INSERT INTO sites(client_id, revision, configuration, created_at, updated_at, deleted_at) VALUES (?, 0, ?, ?, ?, NULL)").run(clientId, JSON.stringify(configuration), now, now);
      connection.prepare(
        "INSERT INTO site_api_client_ids(api_client_id, client_id, is_current, created_at) VALUES (?, ?, 1, ?)",
      ).run(clientId, clientId, now);
      this.epay.initializeSite(connection, clientId, audit, now);
      const recorded = connection.prepare(`
        INSERT INTO site_creation_requests(operation_id, request_fingerprint, client_id, created_at)
        VALUES (?, ?, ?, ?)
      `).run(parsed.operation_id, fingerprint, clientId, now);
      assertChangedOnce(recorded.changes, "site creation request");
      const created = requiredSite(connection, clientId);
      auditSite(connection, audit, "site.created", clientId, now, { revision: 0 },
        auditChanges(null, summarizeConfigurationForAudit(created.configuration), SITE_AUDIT_FIELDS));
      return created;
    });
  }

  changeClientId(clientId: string, input: unknown, audit: SettingsAuditContext, now = Date.now()): SiteSnapshot {
    siteClientIdSchema.parse(clientId);
    const parsed = changeSiteClientIdInputSchema.parse(input);
    const fingerprint = fingerprintSiteClientIdChange(clientId, parsed.revision, parsed.client_id);
    return this.#database.write(connection => {
      const previous = connection.prepare("SELECT client_id, request_fingerprint FROM site_client_id_changes WHERE operation_id = ?")
        .get(parsed.operation_id) as { client_id: string; request_fingerprint: string } | undefined;
      if (previous) {
        if (previous.client_id !== clientId || previous.request_fingerprint !== fingerprint) {
          throw new SiteError("site_operation_conflict", "操作编号已用于其他客户端 ID 修改请求。");
        }
        return recordedSite(connection, clientId, "client ID change record has no website");
      }
      const current = requiredSite(connection, clientId);
      checkRevision(current.revision, parsed.revision);
      const didChange = current.apiClientId !== parsed.client_id;
      const latest = connection.prepare("SELECT max(created_at) AS at FROM site_client_id_changes WHERE client_id=?").get(clientId)?.at;
      const writtenAt = siteInteger(Math.max(now, current.updatedAt + 1, latest == null ? 0 : Number(latest) + 1));
      if (didChange) {
        requireUnusedClientId(connection, parsed.client_id);
        changed(connection.prepare("UPDATE site_api_client_ids SET is_current = 0, retired_at = ? WHERE client_id = ? AND is_current = 1 AND retired_at IS NULL")
          .run(writtenAt, clientId).changes);
        connection.prepare("INSERT INTO site_api_client_ids(api_client_id, client_id, is_current, created_at) VALUES (?, ?, 1, ?)")
          .run(parsed.client_id, clientId, writtenAt);
        changed(advanceRevision(connection).run(writtenAt, clientId, parsed.revision).changes);
      }
      const recorded = connection.prepare(`INSERT INTO site_client_id_changes(operation_id, client_id, request_fingerprint,
        previous_api_client_id, next_api_client_id, revision, changed, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(parsed.operation_id, clientId, fingerprint, current.apiClientId, parsed.client_id, parsed.revision, Number(didChange), writtenAt);
      assertChangedOnce(recorded.changes, "site client ID change");
      auditSite(connection, audit, "site.client_id_changed", clientId, writtenAt, {
        operation_id: parsed.operation_id, request_fingerprint: fingerprint,
        previous_api_client_id: current.apiClientId, next_api_client_id: parsed.client_id,
        revision: current.revision + Number(didChange), changed: didChange,
      }, auditChanges({ api_client_id: current.apiClientId }, { api_client_id: parsed.client_id }, ["api_client_id"]));
      return requiredSite(connection, clientId);
    });
  }

  update(clientId: string, input: unknown, audit: SettingsAuditContext, now = Date.now()): SiteSnapshot {
    siteClientIdSchema.parse(clientId);
    const parsed = updateSiteInputSchema.parse(input);
    return this.#database.write(connection => {
      const current = requiredSite(connection, clientId);
      checkRevision(current.revision, parsed.revision);
      const configuration = resolveSiteCollection(connection, { ...parsed.configuration, collection: parsed.configuration.collection ?? current.configuration.collection });
      if (parsed.configuration.notifications_enabled && !readSecret(connection, clientId, "webhook_secret")) {
        const epayKey = connection.prepare(`SELECT 1 FROM epay_credentials
          WHERE site_id = ? AND purpose IN ('v1_key', 'v2_platform') AND retired_at IS NULL LIMIT 1`).get(clientId);
        if (!epayKey) throw new SiteError("site_secret_missing", "开启通知前请先生成通知签名密钥或易支付通知密钥。");
      }
      changed(connection.prepare("UPDATE sites SET configuration = ?, revision = revision + 1, updated_at = max(updated_at, ?) WHERE client_id = ? AND revision = ? AND deleted_at IS NULL")
        .run(JSON.stringify(configuration), now, clientId, parsed.revision).changes);
      const updated = requiredSite(connection, clientId);
      auditSite(connection, audit, "site.updated", clientId, now, { revision: parsed.revision + 1 },
        auditChanges(summarizeConfigurationForAudit(current.configuration),
          summarizeConfigurationForAudit(updated.configuration), SITE_AUDIT_FIELDS));
      return updated;
    });
  }

  delete(clientId: string, revision: number, audit: SettingsAuditContext, now = Date.now()): void {
    siteClientIdSchema.parse(clientId);
    return this.#database.write(connection => {
      const current = requiredSite(connection, clientId);
      checkRevision(current.revision, revision);
      const latest = connection.prepare("SELECT max(created_at) AS at FROM site_client_id_changes WHERE client_id=?").get(clientId)?.at;
      now = siteInteger(Math.max(now, current.updatedAt, latest == null ? 0 : Number(latest)));
      const history = connection.prepare(
        `SELECT 1 FROM payment_orders WHERE api_client_id = ?
         UNION ALL SELECT 1 FROM archived_order_keys WHERE api_client_id = ? LIMIT 1`,
      ).get(clientId, clientId);
      if (history) throw new SiteError("site_has_history", "有历史订单的网站不能删除，请使用暂停接单。");
      const disabled = connection.prepare("UPDATE api_client_config SET enabled = 0, updated_at = max(updated_at, ?) WHERE client_id = ?")
        .run(now, clientId);
      assertChangedOnce(disabled.changes, "site credential deactivation");
      changed(connection.prepare("UPDATE site_api_client_ids SET retired_at = max(created_at, ?) WHERE client_id = ? AND is_current = 1 AND retired_at IS NULL")
        .run(now, clientId).changes);
      if (connection.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'checkout_assets'").get()) {
        deleteOwnerAssets(connection, "site", clientId);
      }
      changed(connection.prepare("UPDATE sites SET deleted_at = max(updated_at, ?), updated_at = max(updated_at, ?), revision = revision + 1 WHERE client_id = ? AND revision = ? AND deleted_at IS NULL")
        .run(now, now, clientId, revision).changes);
      auditSite(connection, audit, "site.deleted", clientId, now, { revision: revision + 1 }, auditChanges({ deleted: false }, { deleted: true }, ["deleted"]));
    });
  }

  /** Run only after validating the master key. A failed exchange leaves every old seed and the marker intact. */
  finishNativeUpgrade(connection: DatabaseSync, now = Date.now()): void {
    if (!connection.prepare("SELECT 1 FROM system_metadata WHERE key='native_key_upgrade_pending'").get()) return;
    const rows = connection.prepare(`SELECT s.* FROM site_secrets s JOIN sites site ON site.client_id = s.client_id
      WHERE site.deleted_at IS NULL ORDER BY s.client_id, s.secret_name`).all() as unknown as
      Array<SecretRow & {client_id: string; secret_name: SiteSecretPurpose}>;
    for (const row of rows) {
      decryptSiteSecret(this.#cipher, row.client_id, row.secret_name, row);
      const current = requiredSite(connection, row.client_id);
      this.#replaceSecret(connection, current, row.secret_name, now, 0);
      appendAuditEvent(connection, { actorType: "SYSTEM", action: "site.native_key_upgraded", outcome: "SUCCESS",
        subjectType: "website", subjectId: row.client_id, occurredAt: Math.max(current.updatedAt, now),
        details: { purpose: row.secret_name, version: siteInteger(row.secret_version) + 1 } });
    }
    const cleared = connection.prepare("DELETE FROM system_metadata WHERE key='native_key_upgrade_pending'").run();
    assertChangedOnce(cleared.changes, "native key upgrade completion");
  }

  rotateSecret(clientId: string, purpose: SiteSecretPurpose, revision: number, audit: SettingsAuditContext, now = Date.now(), graceSeconds = 86_400) {
    siteClientIdSchema.parse(clientId);
    if (!Number.isInteger(graceSeconds) || graceSeconds < 0 || graceSeconds > 2_592_000) throw new RangeError("invalid grace period");
    if (purpose !== "api_secret" && purpose !== "webhook_secret") throw new RangeError("invalid website secret purpose");
    return this.#database.write(connection => {
      const current = requiredSite(connection, clientId);
      checkRevision(current.revision, revision);
      const result = this.#replaceSecret(connection, current, purpose, now, graceSeconds);
      auditSite(connection, audit, "site.secret_rotated", clientId, result.site.updatedAt,
        { purpose, revision: revision + 1, version: result.version, grace_seconds: graceSeconds });
      return { site: result.site, secret: result.secret, keyId: result.keyId };
    });
  }

  #replaceSecret(connection: DatabaseSync, current: SiteSnapshot, purpose: SiteSecretPurpose, now: number, graceSeconds: number) {
    const { clientId, revision } = current;
    const previous = readSecret(connection, clientId, purpose);
    const version = previous ? siteInteger(previous.secret_version) + 1 : 1;
    const secret = randomBytes(32).toString("base64url");
    const fingerprint = secretFingerprint(purpose, secret);
    const encrypted = this.#cipher.encrypt(clientId, purpose, version, secret);
    const writtenAt = Math.max(now, current.updatedAt);
    clearPrevious(connection, current, purpose);
    if (previous && graceSeconds > 0) {
      const prior = purpose === "api_secret"
        ? new IdentityTransaction(connection).activeApiClient(clientId)
        : connection.prepare("SELECT key_version AS keyVersion FROM webhook_signing_keys WHERE client_id=? AND retired_at IS NULL")
          .get(clientId) as { keyVersion: number | bigint } | undefined;
      const priorId = purpose === "api_secret" ? current.apiKeyId : current.webhookKeyId;
      if (!prior || !priorId) throw new Error("missing active site key");
      const retained = keepGrace(connection).run(prior.keyVersion, priorId, writtenAt + graceSeconds * 1000, clientId, purpose);
      assertChangedOnce(retained.changes, "site secret grace insertion");
    }
    const saved = storeSecret(connection).run(
      clientId, purpose, version, encrypted.cipherVersion, encrypted.nonce,
      encrypted.ciphertext, encrypted.authenticationTag, fingerprint, writtenAt,
    );
    assertChangedOnce(saved.changes, "site secret replacement");
    if (purpose === "api_secret") new IdentityTransaction(connection).syncApiClient(clientId, fingerprint, writtenAt);
    else syncSiteSigningKey(connection, clientId, fingerprint, writtenAt);
    changed(advanceRevision(connection).run(writtenAt, clientId, revision).changes);
    const updated = requiredSite(connection, clientId);
    return { site: updated, secret: merchantSecret(purpose, secret), version,
      keyId: purpose === "webhook_secret" ? updated.webhookKeyId : updated.apiKeyId };
  }

  revokePrevious(clientId: string, purpose: SiteSecretPurpose, revision: number, audit: SettingsAuditContext, now = Date.now()) {
    return this.#database.write(connection => {
      const current = requiredSite(connection, clientId);
      checkRevision(current.revision, revision);
      if (!clearPrevious(connection, current, purpose)) return current;
      const at = Math.max(now, current.updatedAt);
      changed(advanceRevision(connection).run(at, clientId, revision).changes);
      auditSite(connection, audit, "site.secret_previous_revoked", clientId, at, { purpose, revision: revision + 1 });
      return requiredSite(connection, clientId);
    });
  }

  revealSecret(clientId: string, purpose: SiteSecretPurpose, audit: SettingsAuditContext, now = Date.now()): string {
    siteClientIdSchema.parse(clientId);
    return this.#database.write(connection => {
      requiredSite(connection, clientId);
      const row = readSecret(connection, clientId, purpose);
      if (!row) throw new SiteError("site_secret_missing", "尚未生成该网站的密钥。");
      const secret = decryptSiteSecret(this.#cipher, clientId, purpose, row);
      auditSite(connection, audit, "site.secret_viewed", clientId, now, { purpose });
      return secret;
    });
  }

  credential(apiClientId: string, keyId?: string, now = Date.now()) {
    if (!siteClientIdSchema.safeParse(apiClientId).success) return null;
    return this.#database.read(connection => {
      const site = siteByPublicId(connection, apiClientId);
      if (!site) return null;
      const { clientId } = site;
      const active = new IdentityTransaction(connection).activeApiClient(clientId);
      if (!active?.enabled) return null;
      if (keyId && apiKeyId(active.secretFingerprint) !== keyId) {
        const previous = readPrevious(connection, clientId, "api_secret", now);
        if (!previous || previous.key_id !== keyId || apiKeyId(previous.secret_fingerprint) !== keyId) return null;
        return { clientId, apiClientId, keyVersion: siteInteger(previous.key_version), secretFingerprint: previous.secret_fingerprint,
          secret: decryptSiteSecret(this.#cipher, clientId, "api_secret", previous) };
      }
      const row = readSecret(connection, clientId, "api_secret");
      if (!row || row.secret_fingerprint !== active.secretFingerprint) throw new Error("website API credential is inconsistent");
      return { clientId, apiClientId, keyVersion: active.keyVersion, secretFingerprint: active.secretFingerprint, secret: decryptSiteSecret(this.#cipher, clientId, "api_secret", row) };
    });
  }

  nextNotificationSite(afterClientId: string | null, now: number, busy: ReadonlySet<string> = new Set()): string | null {
    if (afterClientId !== null) siteClientIdSchema.parse(afterClientId);
    return this.#database.read(connection => nextDispatchSite(connection, afterClientId, now, busy));
  }

  isCurrentRevision(clientId: string, revision: number): boolean {
    return this.#database.read(db => currentRevision(db).get(clientId, revision) !== undefined);
  }

  recordWebhookTest(clientId: string, result: { event_id: string; acknowledged: boolean; http_status: number | null;
    error_code: string | null; elapsed_ms: number }, audit: SettingsAuditContext, now: number) {
    this.#database.write(db => appendAuditEvent(db, {
      actorType: "ADMIN", actorId: audit.actorId, action: "site.webhook_tested", occurredAt: now,
      subjectType: "website", subjectId: clientId, outcome: result.acknowledged ? "SUCCESS" : "FAILURE",
      requestId: audit.requestId, remoteAddressHash: audit.remoteAddressHash, context: auditSiteContext(db, clientId),
      details: { event_id: result.event_id, acknowledged: result.acknowledged, http_status: result.http_status,
        error_code: result.error_code, elapsed_ms: result.elapsed_ms },
    }));
  }

  notificationSecret(clientId: string): string | null {
    return this.#readNotificationSite(clientId)?.secret ?? null;
  }

  notificationSite(clientId: string, requireEnabled: boolean) {
    siteClientIdSchema.parse(clientId);
    return this.#readNotificationSite(clientId, requireEnabled);
  }

  #readNotificationSite(clientId: string, requireEnabled = false) {
    return this.#database.read(connection => {
      const site = readSite(connection, clientId);
      if (!site || (requireEnabled && !site.configuration.notifications_enabled)) return null;
      const row = readSecret(connection, clientId, "webhook_secret");
      const secret = row ? decryptSiteSecret(this.#cipher, clientId, "webhook_secret", row) : null;
      return { site, secret };
    });
  }

  previousNotificationSecret(clientId: string, now: number) {
    return this.#database.read(connection => {
      const row = readPrevious(connection, clientId, "webhook_secret", now);
      return row ? { keyId: row.key_id, secret: decryptSiteSecret(this.#cipher, clientId, "webhook_secret", row), expiresAt: siteInteger(row.expires_at) } : null;
    });
  }
}

// Stop at the limit. Only a full site needs the first expiry for Retry-After.
const fullSite = statementFor(`
  WITH pending AS NOT MATERIALIZED (
    SELECT expires_at FROM payment_orders
     WHERE api_client_id = ? AND checkout_status = 'OPEN' AND payment_status = 'UNPAID'
       AND expires_at > ?
  )
  SELECT (SELECT MIN(expires_at) FROM pending) AS earliest_expiry
    FROM pending LIMIT 1 OFFSET ?
`);

export function assertSiteCanCreate(
  connection: DatabaseSync,
  clientId: string,
  now: number,
  expectedRevision?: number,
): SiteConfiguration {
  const site = readSite(connection, clientId);
  if (expectedRevision !== undefined && site?.revision !== expectedRevision) {
    throw new SiteError("site_revision_conflict", "网站配置已变更，请重试下单。");
  }
  if (!site) throw new SiteError("site_not_found", "业务网站不存在。");
  if (!site.configuration.accepting_orders) throw new SiteError("site_paused", "该网站已暂停接收新订单。");
  const limit = site.configuration.policy.orders.pending_order_limit;
  if (limit !== null) {
    const full = fullSite(connection).get(clientId, now, limit - 1);
    if (full) {
      const seconds = Math.ceil((Number(full.earliest_expiry) - now) / 1000);
      throw new SiteError("site_order_limit_exceeded", "该网站待付款订单已达到上限。", Math.max(1, seconds));
    }
  }
  return site.configuration;
}
function requireUnusedClientId(connection: DatabaseSync, clientId: string): void {
  const occupied = connection.prepare(`SELECT 1 FROM sites WHERE client_id = ?
    UNION ALL SELECT 1 FROM api_client_config WHERE client_id = ?
    UNION ALL SELECT 1 FROM api_client_idempotency_namespaces WHERE namespace_id = ?
    UNION ALL SELECT 1 FROM site_api_client_ids WHERE api_client_id = ? LIMIT 1`)
    .get(clientId, clientId, clientId, clientId);
  if (occupied) throw new SiteError("site_client_id_conflict", "该网站 ID 已被使用，请换一个。");
}
function resolveSiteCollection(connection: DatabaseSync, configuration: SiteConfiguration): SiteConfiguration {
  const collection = configuration.collection;
  if (!collection) {
    const rows = connection.prepare("SELECT account_id FROM alipay_accounts WHERE enabled = 1 AND deleted_at IS NULL ORDER BY account_id LIMIT 2").all() as Array<{ account_id: string }>;
    if (rows.length !== 1) throw new SiteError("site_collection_required", "请为网站选择收款账号。");
    return { ...configuration, collection: { mode: "FIXED", accounts: [{ account_id: rows[0]!.account_id, weight: 1 }] } };
  }
  const lookup = connection.prepare("SELECT 1 FROM alipay_accounts WHERE account_id = ? AND deleted_at IS NULL");
  for (const account of collection.accounts) {
    if (!lookup.get(account.account_id)) {
      throw new SiteError("site_collection_invalid", "所选收款账号不存在，请重新选择。");
    }
  }
  return configuration;
}
function readDefaults(connection: DatabaseSync): { revision: number; policy: SitePolicy } {
  const row = connection.prepare("SELECT revision, policy FROM site_defaults WHERE singleton_key = 1").get() as { revision: number | bigint; policy: string } | undefined;
  if (!row) throw new Error("website defaults are missing");
  return { revision: siteInteger(row.revision), policy: sitePolicySchema.parse(JSON.parse(row.policy)) };
}
function checkRevision(actual: number, expected: number): void {
  if (!Number.isSafeInteger(expected) || expected < 0 || actual !== expected) throw new SiteError("site_revision_conflict", "网站配置已变更，请刷新后重试。");
}
function changed(changes: number | bigint): void {
  if (Number(changes) !== 1) throw new SiteError("site_revision_conflict", "网站配置已变更，请刷新后重试。");
}
function auditSite(connection: DatabaseSync, audit: SettingsAuditContext, action: string, clientId: string, now: number, details: Record<string, unknown>, changes: readonly AuditChange[] = []): void {
  appendAuditEvent(connection, { occurredAt: now, actorType: "ADMIN", actorId: audit.actorId, action, outcome: "SUCCESS", subjectType: "website", subjectId: clientId, requestId: audit.requestId, remoteAddressHash: audit.remoteAddressHash, details,
    context: { ...auditSiteContext(connection, clientId === "defaults" ? null : clientId), changes: action === "site.secret_rotated"
      ? [redactedAuditChange(String(details.purpose), Number(details.version) > 1, true)] : changes } });
}
export function syncSiteSigningKey(connection: DatabaseSync, clientId: string, fingerprint: string, now: number): string {
  const active = connection.prepare("SELECT key_version, site_key_version, key_id, secret_fingerprint, activated_at FROM webhook_signing_keys WHERE client_id = ? AND retired_at IS NULL").get(clientId) as { key_version: number | bigint; site_key_version: number | bigint; key_id: string; secret_fingerprint: string; activated_at: number | bigint } | undefined;
  if (active?.secret_fingerprint === fingerprint) return active.key_id;
  const timestamp = Math.max(now, active ? siteInteger(active.activated_at) : now);
  if (active) {
    const retired = connection.prepare(`
      UPDATE webhook_signing_keys SET retired_at = ?
       WHERE key_version = ? AND client_id = ? AND retired_at IS NULL
    `).run(timestamp, active.key_version, clientId);
    assertChangedOnce(retired.changes, "site signing key retirement");
  }
  const next = connection.prepare("SELECT coalesce(max(key_version), 0) + 1 AS version FROM webhook_signing_keys").get() as { version: number | bigint };
  const keyId = randomUUID();
  const inserted = connection.prepare(`
    INSERT INTO webhook_signing_keys(
      client_id, site_key_version, key_version, key_id, secret_fingerprint, activated_at, retired_at
    ) VALUES (?, ?, ?, ?, ?, ?, NULL)
  `).run(clientId, active ? siteInteger(active.site_key_version) + 1 : 1, next.version, keyId, fingerprint, timestamp);
  assertChangedOnce(inserted.changes, "site signing key activation");
  return keyId;
}
