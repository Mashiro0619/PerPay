import { randomBytes, randomUUID } from "node:crypto";
import { EpayStore } from "../epay/store.ts";
import { deleteOwnerAssets } from "../checkout-themes/store.ts";
import { LIVE_NOTIFICATION_TARGET } from "../notifications/live-target.ts";
import { prepareDispatchIndex } from "../notifications/dispatch-index.ts";
import type { DatabaseSync } from "node:sqlite";
import type { AppDatabase } from "../database/database.ts";
import { appendAuditEvent, IdentityTransaction } from "../database/identity-store.ts";
import { assertChangedOnce, statementFor } from "../database/statement.ts";
import { auditChanges, auditSiteContext, redactedAuditChange, type AuditChange } from "../audit/context.ts";
import { fingerprintApiSecret } from "../identity/service.ts";
import { fingerprintSecret, isCanonicalSecret } from "../settings/model.ts";
import type { SiteSecretPurpose } from "../settings/crypto.ts";
import type { SettingsAuditContext } from "../settings/store.ts";
import { SiteSecretCipher, merchantSecret } from "./crypto.ts";
import { apiKeyId } from "../security/api-signature.ts";
import { checkoutLogoVersion } from "../shared/checkout-logo.ts";
import {
  changeSiteClientIdInputSchema, fingerprintSiteClientIdChange,
  fingerprintSiteCreationPayload,
  createSiteInputSchema, generateSiteClientId, siteClientIdSchema, siteConfigurationSchema,
  sitePolicySchema, updateSiteDefaultsInputSchema, updateSiteInputSchema,
  type SiteConfiguration, type SitePolicy, type SiteSnapshot,
} from "./model.ts";

type DatabaseOwner = Pick<AppDatabase, "read" | "write" | "instanceId">;
const SITE_POLICY_AUDIT_FIELDS = ["orders.order_ttl_seconds", "orders.amount_offset_mode", "orders.allow_zero_amount_offset", "orders.amount_offset_maximum_cents", "orders.amount_reuse_cooldown_seconds", "orders.pending_order_limit",
  "display.checkout_theme_id", "display.checkout_theme_mode", "display.checkout_desktop_layout", "display.checkout_split_reverse",
  "display.checkout_brand_accent", "display.checkout_brand_color", "display.checkout_brand_secondary_color", "display.checkout_bg_color_light", "display.checkout_bg_color_dark",
  "display.checkout_surface_style", "display.checkout_card_style", "display.checkout_card_width", "display.checkout_density", "display.checkout_corner_style", "display.checkout_font_style", "display.checkout_amount_emphasis",
  "display.checkout_button_style", "display.checkout_button_pill", "display.checkout_logo_png_base64", "display.checkout_logo_shape",
  "display.checkout_qr_dot_style", "display.checkout_qr_center_badge", "display.checkout_qr_frame_style", "display.checkout_qr_fg_color", "display.checkout_qr_size",
  "display.checkout_bg_blur", "display.checkout_bg_overlay", "display.checkout_banner_height", "display.checkout_banner_align", "display.checkout_custom_css", "display.checkout_support_qr_label",
  "display.checkout_locale", "display.checkout_show_locale_toggle", "display.checkout_auto_return_seconds",
  "display.checkout_name", "display.checkout_subtitle", "display.checkout_help_url", "display.checkout_help_label",
  "display.checkout_show_brand", "display.checkout_show_product_name",
  "display.checkout_show_merchant_order_no", "display.checkout_show_countdown", "display.checkout_show_amount_adjustment",
  "display.checkout_show_alipay_launch", "display.checkout_show_theme_toggle",
  "display.checkout_show_payment_instructions", "display.checkout_show_expired_detail", "display.checkout_show_disputed_detail", "display.checkout_show_closed_detail",
  "display.checkout_payment_instructions", "display.checkout_adjustment_hint", "display.checkout_notice", "display.checkout_notice_tone",
  "display.checkout_trust_badges", "display.checkout_pay_heading", "display.checkout_query_button_label", "display.checkout_footer_text",
  "display.checkout_highlights", "display.checkout_faq", "display.checkout_confirmed_guide",
  "display.checkout_summary_blocks", "display.checkout_payment_blocks",
  "display.checkout_confirmed_detail", "display.checkout_expired_detail", "display.checkout_disputed_detail", "display.checkout_closed_detail",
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
interface SiteRow {
  client_id: string; api_client_id: string; revision: number | bigint; configuration: string;
  has_api_secret: number | bigint; has_webhook_secret: number | bigint;
  webhook_key_id?: string | null;
  api_fingerprint?: string | null;
  api_previous_expiry?: number | bigint | null;
  webhook_previous_expiry?: number | bigint | null;
  created_at: number | bigint; updated_at: number | bigint; deleted_at: number | bigint | null;
}
interface SecretRow {
  secret_version: number | bigint; cipher_version: number | bigint; nonce: Uint8Array;
  ciphertext: Uint8Array; authentication_tag: Uint8Array; secret_fingerprint: string;
}
interface PreviousSecret extends SecretRow {
  key_id: string;
  key_version: number | bigint;
  expires_at: number | bigint;
}
export type SiteErrorCode = "site_not_found" | "site_revision_conflict" | "site_operation_conflict" | "site_client_id_conflict" | "site_has_history" | "site_paused" | "site_order_limit_exceeded" | "site_secret_missing" | "site_collection_required" | "site_collection_invalid";
export class SiteError extends Error {
  readonly code: SiteErrorCode;
  readonly retryAfterSeconds: number | undefined;
  constructor(code: SiteErrorCode, message: string, retryAfterSeconds?: number) {
    super(message); this.name = "SiteError"; this.code = code; this.retryAfterSeconds = retryAfterSeconds;
  }
}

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
    return this.#database.read(connection => {
      const rows = sitePage(connection).all({
        $after: afterClientId, $search: search, $limit: limit,
      }) as unknown as SiteRow[];
      return rows.map(row => mapSite(row, connection));
    });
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
      const writtenAt = integer(Math.max(now, current.updatedAt + 1, latest == null ? 0 : Number(latest) + 1));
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
      now = integer(Math.max(now, current.updatedAt, latest == null ? 0 : Number(latest)));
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
        details: { purpose: row.secret_name, version: integer(row.secret_version) + 1 } });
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
    const version = previous ? integer(previous.secret_version) + 1 : 1;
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
        return { clientId, apiClientId, keyVersion: integer(previous.key_version), secretFingerprint: previous.secret_fingerprint,
          secret: decryptSiteSecret(this.#cipher, clientId, "api_secret", previous) };
      }
      const row = readSecret(connection, clientId, "api_secret");
      if (!row || row.secret_fingerprint !== active.secretFingerprint) throw new Error("website API credential is inconsistent");
      return { clientId, apiClientId, keyVersion: active.keyVersion, secretFingerprint: active.secretFingerprint, secret: decryptSiteSecret(this.#cipher, clientId, "api_secret", row) };
    });
  }

  nextNotificationSite(afterClientId: string | null, now: number, busy: ReadonlySet<string> = new Set()): string | null {
    if (afterClientId !== null) siteClientIdSchema.parse(afterClientId);
    return this.#database.read(connection => {
      prepareDispatchIndex(connection);
      const row = connection.prepare(
        `SELECT site.client_id FROM sites AS site WHERE site.deleted_at IS NULL
          AND site.client_id NOT IN (SELECT value FROM json_each(?))
          AND json_extract(site.configuration, '$.notifications_enabled') = 1
          AND EXISTS (
            SELECT 1 FROM temp.pending_dispatch AS queue
            CROSS JOIN webhook_targets AS target ON target.target_id = queue.target_id
            WHERE queue.client_id = site.client_id
              AND queue.allowed_origin = json_extract(site.configuration, '$.notification_origin')
              AND queue.due_at <= ? AND ${LIVE_NOTIFICATION_TARGET})
          ORDER BY CASE WHEN ? IS NULL OR site.client_id > ? THEN 0 ELSE 1 END, site.client_id LIMIT 1`,
      ).get(JSON.stringify([...busy]), now, afterClientId, afterClientId) as { client_id: string } | undefined;
      return row?.client_id ?? null;
    });
  }

  isCurrentRevision(clientId: string, revision: number): boolean {
    return this.#database.read(db => Boolean(db.prepare(
      "SELECT 1 FROM sites WHERE client_id=? AND revision=? AND deleted_at IS NULL",
    ).get(clientId, revision)));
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
    return this.#database.read(connection => {
      if (!readSite(connection, clientId)) return null;
      const row = readSecret(connection, clientId, "webhook_secret");
      return row ? decryptSiteSecret(this.#cipher, clientId, "webhook_secret", row) : null;
    });
  }

  previousNotificationSecret(clientId: string, now: number) {
    return this.#database.read(connection => {
      const row = readPrevious(connection, clientId, "webhook_secret", now);
      return row ? { keyId: row.key_id, secret: decryptSiteSecret(this.#cipher, clientId, "webhook_secret", row), expiresAt: integer(row.expires_at) } : null;
    });
  }
}

function decryptSiteSecret(
  cipher: SiteSecretCipher, clientId: string, purpose: SiteSecretPurpose, row: SecretRow,
): string {
  const plaintext = cipher.decrypt(clientId, purpose, integer(row.secret_version), {
    cipherVersion: integer(row.cipher_version) as 1,
    nonce: Buffer.from(row.nonce),
    ciphertext: Buffer.from(row.ciphertext),
    authenticationTag: Buffer.from(row.authentication_tag),
  });
  try {
    const value = plaintext.toString("utf8");
    if (!isCanonicalSecret(value) || secretFingerprint(purpose, value) !== row.secret_fingerprint) {
      throw new Error("website secret fingerprint is invalid");
    }
    return merchantSecret(purpose, value);
  } finally {
    plaintext.fill(0);
  }
}

/** Export only a current key, in the transaction that checks site revision and audits the download. */
export function exportSiteSecret(
  connection: DatabaseSync, cipher: SiteSecretCipher, clientId: string, purpose: SiteSecretPurpose,
): string {
  const row = readSecret(connection, clientId, purpose);
  if (!row) throw new SiteError("site_secret_missing", "请先生成网站 API 和通知密钥。");
  const active = purpose === "api_secret"
    ? connection.prepare(`
        SELECT 1 FROM api_client_keys AS key JOIN api_client_config AS config
          ON config.client_id = key.client_id AND config.key_version = key.key_version
          AND config.secret_fingerprint = key.secret_fingerprint
        WHERE key.client_id = ? AND key.secret_fingerprint = ? AND key.retired_at IS NULL AND config.enabled = 1
      `)
    : connection.prepare(`
        SELECT 1 FROM webhook_signing_keys WHERE client_id = ? AND secret_fingerprint = ? AND retired_at IS NULL
      `);
  if (!active.get(clientId, row.secret_fingerprint)) throw new Error("website export secret does not match the active signing key");
  return decryptSiteSecret(cipher, clientId, purpose, row);
}

// Replaying a successful command must also find a site deleted since the command.
function recordedSite(connection: DatabaseSync, clientId: string, message: string): SiteSnapshot {
  const site = siteIncludingDeleted(connection, clientId);
  if (!site) throw new Error(message);
  return site;
}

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
    const row = connection.prepare("SELECT count(*) AS total, min(expires_at) AS earliest_expiry FROM payment_orders WHERE api_client_id = ? AND checkout_status = 'OPEN' AND payment_status = 'UNPAID' AND expires_at > ?").get(clientId, now) as { total: number | bigint; earliest_expiry: number | bigint | null };
    if (Number(row.total) >= limit) throw new SiteError("site_order_limit_exceeded", "该网站待付款订单已达到上限。", row.earliest_expiry === null ? undefined : Math.max(1, Math.ceil((Number(row.earliest_expiry) - now) / 1000)));
  }
  return site.configuration;
}
export function requiredSite(connection: DatabaseSync, clientId: string): SiteSnapshot {
  const site = readSite(connection, clientId);
  if (!site) throw new SiteError("site_not_found", "业务网站不存在。");
  return site;
}
const parsedSiteConfigurationCache = new WeakMap<
  DatabaseSync,
  Map<string, { readonly revision: number; readonly raw: string; readonly configuration: SiteConfiguration }>
>();

function mapSite(row: SiteRow, connection: DatabaseSync): SiteSnapshot {
  let cache = parsedSiteConfigurationCache.get(connection);
  if (!cache) {
    cache = new Map();
    parsedSiteConfigurationCache.set(connection, cache);
  }
  const revision = integer(row.revision);
  const apiClientId = siteClientIdSchema.parse(row.api_client_id);
  const raw = row.configuration;
  let entry = cache.get(row.client_id);
  if (!entry || entry.revision !== revision || entry.raw !== raw) {
    const configuration = siteConfigurationSchema.parse(JSON.parse(raw));
    if (!entry && cache.size >= 512) cache.delete(cache.keys().next().value!);
    entry = { revision, raw, configuration };
    cache.set(row.client_id, entry);
  }
  return {
    clientId: row.client_id,
    apiClientId,
    revision,
    // Callers can edit returned drafts. Only this private cache owns the parsed value.
    configuration: structuredClone(entry.configuration),
    secrets: { api_secret: Boolean(row.has_api_secret), webhook_secret: Boolean(row.has_webhook_secret) },
    webhookKeyId: typeof row.webhook_key_id === "string" ? row.webhook_key_id : null,
    apiKeyId: row.api_fingerprint ? apiKeyId(row.api_fingerprint) : null,
    apiPreviousExpiresAt: row.api_previous_expiry == null ? null : integer(row.api_previous_expiry),
    webhookPreviousExpiresAt: row.webhook_previous_expiry == null ? null : integer(row.webhook_previous_expiry),
    createdAt: integer(row.created_at),
    updatedAt: integer(row.updated_at),
    deletedAt: row.deleted_at === null ? null : integer(row.deleted_at),
  };
}

function siteSelect(withGrace: boolean) {
  const grace = withGrace
    ? `(SELECT expires_at FROM site_secret_grace WHERE client_id=site.client_id AND secret_name='api_secret') AS api_previous_expiry,
       (SELECT expires_at FROM site_secret_grace WHERE client_id=site.client_id AND secret_name='webhook_secret') AS webhook_previous_expiry,`
    : "";
  return `SELECT site.*, public.api_client_id,
    api.secret_fingerprint AS api_fingerprint,
    api.client_id IS NOT NULL AS has_api_secret,
    EXISTS(SELECT 1 FROM site_secrets WHERE client_id = site.client_id AND secret_name = 'webhook_secret') AS has_webhook_secret,
    ${grace}
    (SELECT key_id FROM webhook_signing_keys WHERE client_id = site.client_id AND retired_at IS NULL LIMIT 1) AS webhook_key_id
    FROM sites AS site
    LEFT JOIN site_api_client_ids AS public ON public.client_id = site.client_id AND public.is_current = 1
    LEFT JOIN site_secrets AS api ON api.client_id = site.client_id AND api.secret_name = 'api_secret'`;
}

// Grace periods first appeared in v55. A legacy connection can still be upgraded.
const graceSchema = new WeakMap<DatabaseSync, number | "committed">();
const schemaVersion = statementFor("PRAGMA main.schema_version");
const hasGrace = statementFor("SELECT 1 FROM sqlite_schema WHERE name='site_secret_grace' AND type='table'");
function siteQuery(filter: string) {
  const current = statementFor(`${siteSelect(true)} ${filter}`);
  const legacy = statementFor(`${siteSelect(false)} ${filter}`);
  return (db: DatabaseSync) => {
    const known = graceSchema.get(db);
    if (known !== "committed") {
      // A v54 upgrade can still roll back while the new table is visible.
      const version = Number(schemaVersion(db).get()!.schema_version);
      if (known !== version && !hasGrace(db).get()) return legacy(db);
      graceSchema.set(db, db.isTransaction ? version : "committed");
    }
    return current(db);
  };
}

function siteLookup(condition: string) {
  const query = siteQuery(`WHERE ${condition}`);
  return (db: DatabaseSync, id: string): SiteSnapshot | null => {
    const row = query(db).get(id) as unknown as SiteRow | undefined;
    return row ? mapSite(row, db) : null;
  };
}

export const readSite = siteLookup("site.client_id = ? AND site.deleted_at IS NULL");
const siteIncludingDeleted = siteLookup("site.client_id = ?");
const siteByPublicId = siteLookup("public.api_client_id = ? AND public.retired_at IS NULL AND site.deleted_at IS NULL");
const sitePage = siteQuery(`
  WHERE site.deleted_at IS NULL AND ($after IS NULL OR site.client_id > $after)
    AND ($search = '' OR instr(lower(site.client_id), lower($search)) > 0
      OR instr(lower(public.api_client_id), lower($search)) > 0
      OR instr(lower(json_extract(site.configuration, '$.name')), lower($search)) > 0)
  ORDER BY site.client_id LIMIT $limit
`);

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
  return { revision: integer(row.revision), policy: sitePolicySchema.parse(JSON.parse(row.policy)) };
}
const currentSecret = statementFor("SELECT * FROM site_secrets WHERE client_id = ? AND secret_name = ?");
const previousSecret = statementFor(`
  SELECT * FROM site_secret_grace WHERE client_id = ? AND secret_name = ? AND expires_at > ?
`);
function readSecret(connection: DatabaseSync, clientId: string, purpose: SiteSecretPurpose): SecretRow | undefined {
  return currentSecret(connection).get(clientId, purpose) as unknown as SecretRow | undefined;
}
function readPrevious(connection: DatabaseSync, clientId: string, purpose: SiteSecretPurpose, now: number) {
  return previousSecret(connection).get(clientId, purpose, now) as unknown as PreviousSecret | undefined;
}
function integer(value: number | bigint): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 0) throw new Error("invalid website integer");
  return result;
}
function checkRevision(actual: number, expected: number): void {
  if (!Number.isSafeInteger(expected) || expected < 0 || actual !== expected) throw new SiteError("site_revision_conflict", "网站配置已变更，请刷新后重试。");
}
function changed(changes: number | bigint): void {
  if (Number(changes) !== 1) throw new SiteError("site_revision_conflict", "网站配置已变更，请刷新后重试。");
}
function secretFingerprint(purpose: SiteSecretPurpose, value: string): string {
  return purpose === "api_secret" ? fingerprintApiSecret(value) : fingerprintSecret(value, "webhook-signing-key");
}
function auditSite(connection: DatabaseSync, audit: SettingsAuditContext, action: string, clientId: string, now: number, details: Record<string, unknown>, changes: readonly AuditChange[] = []): void {
  appendAuditEvent(connection, { occurredAt: now, actorType: "ADMIN", actorId: audit.actorId, action, outcome: "SUCCESS", subjectType: "website", subjectId: clientId, requestId: audit.requestId, remoteAddressHash: audit.remoteAddressHash, details,
    context: { ...auditSiteContext(connection, clientId === "defaults" ? null : clientId), changes: action === "site.secret_rotated"
      ? [redactedAuditChange(String(details.purpose), Number(details.version) > 1, true)] : changes } });
}
export function syncSiteSigningKey(connection: DatabaseSync, clientId: string, fingerprint: string, now: number): string {
  const active = connection.prepare("SELECT key_version, site_key_version, key_id, secret_fingerprint, activated_at FROM webhook_signing_keys WHERE client_id = ? AND retired_at IS NULL").get(clientId) as { key_version: number | bigint; site_key_version: number | bigint; key_id: string; secret_fingerprint: string; activated_at: number | bigint } | undefined;
  if (active?.secret_fingerprint === fingerprint) return active.key_id;
  const timestamp = Math.max(now, active ? integer(active.activated_at) : now);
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
  `).run(clientId, active ? integer(active.site_key_version) + 1 : 1, next.version, keyId, fingerprint, timestamp);
  assertChangedOnce(inserted.changes, "site signing key activation");
  return keyId;
}
