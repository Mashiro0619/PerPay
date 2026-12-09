import type { DatabaseSync } from "node:sqlite";
import { siteClientIdSchema, siteConfigurationSchema, sitePolicySchema } from "./model.ts";
import { countSiteClientIdViolations } from "./client-id-integrity.ts";

function stripLegacyQrTools(display: unknown): void {
  if (!display || typeof display !== "object" || Array.isArray(display)) return;
  const record = display as Record<string, unknown>;
  if (typeof record.checkout_show_qr_tools === "boolean") {
    delete record.checkout_show_qr_tools;
  }
}

function isPreV53Schema(connection: DatabaseSync): boolean {
  if (!connection.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'schema_migrations'").get()) {
    return false;
  }
  const row = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number | bigint };
  const version = Number(row.version);
  return version >= 51 && version < 53;
}

/** Domain validation for sites; accepts legacy checkout_show_qr_tools only on v51/v52 pre-upgrade backups. */
export function countSiteDomainViolations(connection: DatabaseSync): number {
  if (!connection.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'sites'").get()) return 0;
  const allowLegacyQrTools = isPreV53Schema(connection);
  let violations = 0;
  const templates = connection.prepare("SELECT policy FROM site_defaults").all() as Array<{ policy: string }>;
  if (templates.length !== 1) violations++;
  for (const row of templates) {
    try {
      const raw = JSON.parse(row.policy) as Record<string, unknown>;
      if (allowLegacyQrTools && raw && typeof raw === "object") stripLegacyQrTools(raw.display);
      if (!sitePolicySchema.safeParse(raw).success) violations++;
    }
    catch { violations++; }
  }
  const sites = connection.prepare("SELECT client_id, configuration, deleted_at FROM sites").all() as Array<{ client_id: string; configuration: string; deleted_at: number | bigint | null }>;
  const accountsAvailable = !!connection.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'alipay_accounts'").get();
  const epayAvailable = !!connection.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'epay_credentials'").get();
  const accountDeletionAvailable = accountsAvailable && connection.prepare("PRAGMA table_info(alipay_accounts)").all().some(column => column.name === "deleted_at");
  for (const row of sites) {
    if (!siteClientIdSchema.safeParse(row.client_id).success) violations++;
    try {
      const raw = JSON.parse(row.configuration) as Record<string, unknown>;
      if (allowLegacyQrTools && raw && typeof raw === "object" && raw.policy && typeof raw.policy === "object") {
        stripLegacyQrTools((raw.policy as Record<string, unknown>).display);
      }
      const parsed = siteConfigurationSchema.safeParse(raw);
      if (!parsed.success) violations++;
      else if (accountsAvailable) {
        if (!parsed.data.collection) violations++;
        else for (const account of parsed.data.collection.accounts) {
          // Deleted sites retain historical assignments, but active sites must
          // never point to an account that has been removed from configuration.
          const activeAccount = accountDeletionAvailable && row.deleted_at === null ? " AND deleted_at IS NULL" : "";
          if (!connection.prepare(`SELECT 1 FROM alipay_accounts WHERE account_id = ?${activeAccount}`).get(account.account_id)) violations++;
        }
      }
    }
    catch { violations++; }
  }
  const count = (sql: string): number => Number((connection.prepare(sql).get() as { total: number | bigint }).total);
  violations += count(
    "SELECT count(*) AS total FROM api_client_config AS identity LEFT JOIN sites AS site ON site.client_id = identity.client_id WHERE site.client_id IS NULL OR (site.deleted_at IS NOT NULL AND identity.enabled != 0)",
  );
  const hasArchivedOrders = connection
    .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'archived_order_keys'")
    .get() !== undefined;
  violations += count(
    `SELECT count(*) AS total FROM sites AS site WHERE site.deleted_at IS NOT NULL AND (
      EXISTS (SELECT 1 FROM payment_orders WHERE api_client_id = site.client_id)
      ${hasArchivedOrders ? "OR EXISTS (SELECT 1 FROM archived_order_keys WHERE api_client_id = site.client_id)" : ""}
    )`,
  );
  violations += count(
    "SELECT count(*) AS total FROM api_client_config AS identity LEFT JOIN site_secrets AS secret ON secret.client_id = identity.client_id AND secret.secret_name = 'api_secret' WHERE identity.enabled = 1 AND (secret.secret_fingerprint IS NULL OR secret.secret_fingerprint != identity.secret_fingerprint)",
  );
  violations += count(
    `SELECT count(*) AS total FROM sites AS site LEFT JOIN site_secrets AS secret
      ON secret.client_id = site.client_id AND secret.secret_name = 'webhook_secret'
      WHERE json_extract(site.configuration, '$.notifications_enabled') = 1 AND secret.client_id IS NULL
      ${epayAvailable ? "AND NOT EXISTS (SELECT 1 FROM epay_credentials WHERE site_id = site.client_id AND purpose IN ('v1_key', 'v2_platform') AND retired_at IS NULL)" : ""}`,
  );
  violations += count(
    "SELECT count(*) AS total FROM site_secrets AS secret LEFT JOIN webhook_signing_keys AS key ON key.client_id = secret.client_id AND key.retired_at IS NULL WHERE secret.secret_name = 'webhook_secret' AND (key.key_version IS NULL OR key.secret_fingerprint != secret.secret_fingerprint)",
  );
  violations += count(
    "SELECT count(*) AS total FROM (SELECT key_version, row_number() OVER (ORDER BY key_version) AS expected FROM webhook_signing_keys) WHERE key_version != expected",
  );
  violations += count(
    "SELECT count(*) AS total FROM (SELECT site_key_version, row_number() OVER (PARTITION BY client_id ORDER BY site_key_version) AS expected FROM webhook_signing_keys) WHERE site_key_version != expected",
  );
  violations += count(
    "SELECT count(*) AS total FROM (SELECT client_id FROM webhook_signing_keys WHERE retired_at IS NULL GROUP BY client_id HAVING count(*) > 1)",
  );
  violations += count(
    "SELECT count(*) AS total FROM webhook_signing_keys AS active WHERE active.retired_at IS NULL AND active.site_key_version != (SELECT max(site_key_version) FROM webhook_signing_keys WHERE client_id = active.client_id)",
  );
  violations += count(
    "SELECT count(*) AS total FROM webhook_signing_keys AS prior JOIN webhook_signing_keys AS next ON next.client_id = prior.client_id AND next.site_key_version = prior.site_key_version + 1 WHERE prior.retired_at IS NULL OR prior.retired_at > next.activated_at",
  );
  violations += count(
    "SELECT count(*) AS total FROM webhook_attempts AS attempt JOIN webhook_signing_keys AS key ON key.key_version = attempt.key_version JOIN webhook_deliveries AS delivery ON delivery.delivery_id = attempt.delivery_id JOIN webhook_targets AS target ON target.target_id = delivery.target_id WHERE key.client_id != target.api_client_id",
  );
  return violations + countSiteClientIdViolations(connection);
}
