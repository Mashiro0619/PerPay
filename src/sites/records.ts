// SPDX-License-Identifier: MIT
import type { DatabaseSync } from "node:sqlite";
import { statementFor } from "../database/statement.ts";
import { fingerprintApiSecret } from "../identity/service.ts";
import { fingerprintSecret, isCanonicalSecret } from "../settings/model.ts";
import { apiKeyId } from "../security/api-signature.ts";
import type { SiteSecretPurpose } from "../settings/crypto.ts";
import { merchantSecret, type SiteSecretCipher } from "./crypto.ts";
import { siteClientIdSchema, siteConfigurationSchema, type SiteConfiguration, type SiteSnapshot } from "./model.ts";

// These readers use the caller's transaction. They own no store or connection.
interface SiteRow {
  client_id: string; api_client_id: string; revision: number | bigint; configuration: string;
  has_api_secret: number | bigint; has_webhook_secret: number | bigint;
  webhook_key_id?: string | null;
  api_fingerprint?: string | null;
  api_previous_expiry?: number | bigint | null;
  webhook_previous_expiry?: number | bigint | null;
  created_at: number | bigint; updated_at: number | bigint; deleted_at: number | bigint | null;
}
export interface SecretRow {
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

export function siteInteger(value: number | bigint): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 0) throw new Error("invalid website integer");
  return result;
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

// Validated site configurations are JSON trees. Copy mutable containers, keeping
// primitive values such as embedded logos and custom CSS out of the clone buffer.
function configurationDraft<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(configurationDraft) as T;
  const copy = { ...value };
  for (const key in copy) {
    if (!Object.hasOwn(copy, key)) continue;
    const child = copy[key];
    if (child && typeof child === "object") copy[key] = configurationDraft(child);
  }
  return copy;
}

function mapSite(row: SiteRow, connection: DatabaseSync): SiteSnapshot {
  let cache = parsedSiteConfigurationCache.get(connection);
  if (!cache) {
    cache = new Map();
    parsedSiteConfigurationCache.set(connection, cache);
  }
  const revision = siteInteger(row.revision);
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
    configuration: configurationDraft(entry.configuration),
    secrets: { api_secret: Boolean(row.has_api_secret), webhook_secret: Boolean(row.has_webhook_secret) },
    webhookKeyId: typeof row.webhook_key_id === "string" ? row.webhook_key_id : null,
    apiKeyId: row.api_fingerprint ? apiKeyId(row.api_fingerprint) : null,
    apiPreviousExpiresAt: row.api_previous_expiry == null ? null : siteInteger(row.api_previous_expiry),
    webhookPreviousExpiresAt: row.webhook_previous_expiry == null ? null : siteInteger(row.webhook_previous_expiry),
    createdAt: siteInteger(row.created_at),
    updatedAt: siteInteger(row.updated_at),
    deletedAt: row.deleted_at === null ? null : siteInteger(row.deleted_at),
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

// A rollback can reuse SQLite's schema version for unrelated DDL. Trust the
// v55 table only after observing it outside a transaction.
const committedGrace = new WeakSet<DatabaseSync>();
const graceTable = statementFor("PRAGMA main.table_list(site_secret_grace)");
function siteQuery(filter: string) {
  const current = statementFor(`${siteSelect(true)} ${filter}`);
  const legacy = statementFor(`${siteSelect(false)} ${filter}`);
  return (db: DatabaseSync) => {
    if (!committedGrace.has(db)) {
      if (graceTable(db).get()?.type !== "table") return legacy(db);
      if (!db.isTransaction) committedGrace.add(db);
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
export const siteByPublicId = siteLookup("public.api_client_id = ? AND public.retired_at IS NULL AND site.deleted_at IS NULL");
const sitePage = siteQuery(`
  WHERE site.deleted_at IS NULL AND ($after IS NULL OR site.client_id > $after)
    AND ($search = '' OR instr(lower(site.client_id), lower($search)) > 0
      OR instr(lower(public.api_client_id), lower($search)) > 0
      OR instr(lower(json_extract(site.configuration, '$.name')), lower($search)) > 0)
  ORDER BY site.client_id LIMIT $limit
`);

// Replaying a successful command must also find a site deleted since the command.
export function recordedSite(connection: DatabaseSync, clientId: string, message: string): SiteSnapshot {
  const site = siteIncludingDeleted(connection, clientId);
  if (!site) throw new Error(message);
  return site;
}

export function readSitePage(connection: DatabaseSync, afterClientId: string | null, limit: number, search: string) {
  const rows = sitePage(connection).all({
    $after: afterClientId, $search: search, $limit: limit,
  }) as unknown as SiteRow[];
  return rows.map(row => mapSite(row, connection));
}

const currentSecret = statementFor("SELECT * FROM site_secrets WHERE client_id = ? AND secret_name = ?");
const previousSecret = statementFor(`
  SELECT * FROM site_secret_grace WHERE client_id = ? AND secret_name = ? AND expires_at > ?
`);
export function readSecret(connection: DatabaseSync, clientId: string, purpose: SiteSecretPurpose): SecretRow | undefined {
  return currentSecret(connection).get(clientId, purpose) as unknown as SecretRow | undefined;
}
export function readPrevious(connection: DatabaseSync, clientId: string, purpose: SiteSecretPurpose, now: number) {
  return previousSecret(connection).get(clientId, purpose, now) as unknown as PreviousSecret | undefined;
}

export function secretFingerprint(purpose: SiteSecretPurpose, value: string): string {
  return purpose === "api_secret" ? fingerprintApiSecret(value) : fingerprintSecret(value, "webhook-signing-key");
}

export function decryptSiteSecret(
  cipher: SiteSecretCipher, clientId: string, purpose: SiteSecretPurpose, row: SecretRow,
): string {
  const plaintext = cipher.decrypt(clientId, purpose, siteInteger(row.secret_version), {
    cipherVersion: siteInteger(row.cipher_version) as 1,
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
