import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { AppDatabase } from "../database/database.ts";
import { appendAuditEvent } from "../database/identity-store.ts";
import { auditChanges, auditSiteContext } from "../audit/context.ts";
import type { SettingsAuditContext } from "../settings/store.ts";
import {
  CHECKOUT_ASSET_KINDS,
  EMPTY_CHECKOUT_ASSET_VERSIONS,
  type CheckoutAssetKind,
  type CheckoutAssetMimeType,
  type CheckoutAssetOwnerType,
  type CheckoutAssetVersions,
} from "../shared/checkout-asset.ts";
import {
  applyCheckoutThemeConfigToDisplay,
  type CheckoutThemeConfig,
} from "../shared/checkout-display.ts";
import { siteConfigurationSchema } from "../sites/model.ts";
import {
  CHECKOUT_THEME_MAX_COUNT,
  checkoutAssetKindSchema,
  checkoutAssetOwnerIdSchema,
  checkoutAssetOwnerTypeSchema,
  checkoutThemeConfigSchema,
  checkoutThemeIdSchema,
  createCheckoutThemeInputSchema,
  deleteCheckoutThemeInputSchema,
  formatCheckoutAssetValidationError,
  generateCheckoutThemeId,
  syncCheckoutThemeInputSchema,
  updateCheckoutThemeInputSchema,
  verifyCheckoutAssetBytes,
  type CheckoutAssetMetadata,
  type CheckoutAssetRecord,
  type CheckoutThemeSnapshot,
} from "./model.ts";

type DatabaseOwner = Pick<AppDatabase, "read" | "write" | "instanceId">;

export type CheckoutThemeErrorCode =
  | "theme_not_found"
  | "theme_revision_conflict"
  | "theme_limit_exceeded"
  | "asset_owner_not_found"
  | "asset_not_found"
  | "asset_version_conflict"
  | "asset_invalid";

export class CheckoutThemeError extends Error {
  readonly code: CheckoutThemeErrorCode;
  constructor(code: CheckoutThemeErrorCode, message: string) {
    super(message);
    this.name = "CheckoutThemeError";
    this.code = code;
  }
}

interface ThemeRow {
  theme_id: string;
  name: string;
  description: string | null;
  revision: number | bigint;
  theme_config: string;
  created_at: number | bigint;
  updated_at: number | bigint;
  bound_site_count?: number | bigint;
}

interface AssetMetaRow {
  asset_id: string;
  owner_type: CheckoutAssetOwnerType;
  owner_id: string;
  asset_kind: CheckoutAssetKind;
  mime_type: CheckoutAssetMimeType;
  width: number | bigint;
  height: number | bigint;
  byte_size: number | bigint;
  sha256: string;
  updated_at: number | bigint;
}

interface AssetFullRow extends AssetMetaRow {
  content: Uint8Array;
}

function hasThemesTable(connection: DatabaseSync): boolean {
  return Boolean(
    connection
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'checkout_themes'")
      .get(),
  );
}

function hasAssetsTable(connection: DatabaseSync): boolean {
  return Boolean(
    connection
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'checkout_assets'")
      .get(),
  );
}

function readAssetVersionsMap(
  connection: DatabaseSync,
  ownerType: CheckoutAssetOwnerType,
  ownerId: string,
): CheckoutAssetVersions {
  if (!hasAssetsTable(connection)) return EMPTY_CHECKOUT_ASSET_VERSIONS;
  const rows = connection
    .prepare(
      "SELECT asset_kind, sha256 FROM checkout_assets WHERE owner_type = ? AND owner_id = ?",
    )
    .all(ownerType, ownerId) as Array<{ asset_kind: CheckoutAssetKind; sha256: string }>;
  let banner: string | null = null;
  let background: string | null = null;
  let supportQr: string | null = null;
  for (const row of rows) {
    const version = row.sha256.slice(0, 12);
    if (row.asset_kind === "banner") banner = version;
    else if (row.asset_kind === "background") background = version;
    else if (row.asset_kind === "support_qr") supportQr = version;
  }
  return {
    banner_version: banner,
    background_version: background,
    support_qr_version: supportQr,
  };
}

function assertAssetVersion(
  connection: DatabaseSync,
  ownerType: CheckoutAssetOwnerType,
  ownerId: string,
  kind: CheckoutAssetKind,
  expectedVersion: string | null,
): void {
  const current = readAssetVersionsMap(connection, ownerType, ownerId)[`${kind}_version`];
  if (current !== expectedVersion) {
    throw new CheckoutThemeError(
      "asset_version_conflict",
      "素材已在其他页面更改，本次操作未生效。请核对最新图片后再操作。",
    );
  }
}

function mapAssetMeta(row: AssetMetaRow): CheckoutAssetMetadata {
  return {
    asset_id: row.asset_id,
    owner_type: row.owner_type,
    owner_id: row.owner_id,
    asset_kind: row.asset_kind,
    mime_type: row.mime_type,
    width: Number(row.width),
    height: Number(row.height),
    byte_size: Number(row.byte_size),
    version: row.sha256.slice(0, 12),
    updated_at: Number(row.updated_at),
  };
}

function mapTheme(
  connection: DatabaseSync,
  row: ThemeRow,
): CheckoutThemeSnapshot {
  const parsedConfig = checkoutThemeConfigSchema.parse(
    JSON.parse(row.theme_config),
  ) as CheckoutThemeConfig;
  return {
    theme_id: row.theme_id,
    name: row.name,
    description: row.description,
    revision: Number(row.revision),
    theme_config: parsedConfig,
    assets: readAssetVersionsMap(connection, "theme", row.theme_id),
    bound_site_count: Number(row.bound_site_count ?? 0),
    created_at: Number(row.created_at),
    updated_at: Number(row.updated_at),
  };
}

function readThemeRow(connection: DatabaseSync, themeId: string): ThemeRow | undefined {
  return connection
    .prepare(
      `SELECT theme.*,
        (SELECT COUNT(*) FROM sites AS site
          WHERE site.deleted_at IS NULL
            AND json_extract(site.configuration, '$.policy.display.checkout_theme_id') = theme.theme_id) AS bound_site_count
       FROM checkout_themes AS theme
       WHERE theme.theme_id = ?`,
    )
    .get(themeId) as unknown as ThemeRow | undefined;
}

function assertOwnerExists(
  connection: DatabaseSync,
  ownerType: CheckoutAssetOwnerType,
  ownerId: string,
): void {
  if (ownerType === "defaults") {
    if (ownerId !== "defaults") {
      throw new CheckoutThemeError("asset_owner_not_found", "默认模板归属标识必须为 defaults。");
    }
    return;
  }
  if (ownerType === "site") {
    const exists = connection
      .prepare("SELECT 1 FROM sites WHERE client_id = ? AND deleted_at IS NULL")
      .get(ownerId);
    if (!exists) {
      throw new CheckoutThemeError("asset_owner_not_found", "业务网站不存在。");
    }
    return;
  }
  const exists = connection
    .prepare("SELECT 1 FROM checkout_themes WHERE theme_id = ?")
    .get(ownerId);
  if (!exists) {
    throw new CheckoutThemeError("asset_owner_not_found", "收银台主题不存在。");
  }
}

function summarizeThemeConfigDiff(
  previous: Record<string, unknown>,
  next: Record<string, unknown>,
): readonly string[] {
  const keys = new Set([...Object.keys(previous), ...Object.keys(next)]);
  const changed: string[] = [];
  for (const key of keys) {
    if (JSON.stringify(previous[key] ?? null) !== JSON.stringify(next[key] ?? null)) {
      changed.push(key);
    }
  }
  return changed.sort();
}

function planThemeSync(connection: DatabaseSync, theme: ThemeRow) {
  const themeId = theme.theme_id;
  const themeConfig = checkoutThemeConfigSchema.parse(JSON.parse(theme.theme_config));
  const rows = connection
    .prepare(
      `SELECT client_id, revision, configuration, updated_at
         FROM sites
        WHERE deleted_at IS NULL
          AND json_extract(configuration, '$.policy.display.checkout_theme_id') = ?
        ORDER BY client_id`,
    )
    .all(themeId) as Array<{
    client_id: string;
    revision: number | bigint;
    configuration: string;
    updated_at: number | bigint;
  }>;

  const sites = rows.map((row) => {
    const current = siteConfigurationSchema.parse(JSON.parse(row.configuration));
    const display = applyCheckoutThemeConfigToDisplay(current.policy.display, themeConfig, themeId);
    const changedFields = summarizeThemeConfigDiff(current.policy.display, { ...display });
    return {
      preview: {
        client_id: row.client_id,
        name: current.name,
        revision: Number(row.revision),
        changed_fields: changedFields,
      },
      updatedAt: Number(row.updated_at),
      configuration: changedFields.length
        ? { ...current, policy: { ...current.policy, display } }
        : null,
    };
  });
  const revision = Number(theme.revision);
  const previewSites = sites.map((site) => site.preview);
  // Include unchanged sites too. A new binding or edit invalidates the entire confirmation.
  const token = createHash("sha256")
    .update(JSON.stringify([themeId, revision, previewSites]))
    .digest("hex");
  return { sites, preview: { revision, preview_token: token, sites: previewSites } };
}

function syncBoundSitesTx(
  connection: DatabaseSync,
  themeId: string,
  sites: ReturnType<typeof planThemeSync>["sites"],
  audit: SettingsAuditContext,
  now: number,
): number {
  const update = connection.prepare(
    "UPDATE sites SET configuration = ?, revision = revision + 1, updated_at = ? WHERE client_id = ? AND revision = ? AND deleted_at IS NULL",
  );
  let synced = 0;
  for (const { preview, updatedAt, configuration } of sites) {
    if (!configuration) continue;
    const writtenAt = Math.max(now, updatedAt);
    const updated = update.run(
      JSON.stringify(configuration), writtenAt, preview.client_id, preview.revision,
    );
    if (Number(updated.changes) !== 1) {
      throw new CheckoutThemeError("theme_revision_conflict", "网站已更新，请重新核对同步清单。");
    }
    synced += 1;
    appendAuditEvent(connection, {
      occurredAt: writtenAt,
      actorType: "ADMIN",
      actorId: audit.actorId,
      action: "site.checkout_theme_synced",
      outcome: "SUCCESS",
      subjectType: "website",
      subjectId: preview.client_id,
      requestId: audit.requestId,
      remoteAddressHash: audit.remoteAddressHash,
      details: {
        theme_id: themeId,
        revision: preview.revision + 1,
        changed_fields: preview.changed_fields,
      },
      context: auditSiteContext(connection, preview.client_id),
    });
  }
  return synced;
}

export class CheckoutThemeStore {
  readonly #database: DatabaseOwner;

  constructor(database: DatabaseOwner) {
    this.#database = database;
  }

  list(): readonly CheckoutThemeSnapshot[] {
    return this.#database.read((connection) => {
      if (!hasThemesTable(connection)) return [];
      const rows = connection
        .prepare(
          `SELECT theme.*,
            (SELECT COUNT(*) FROM sites AS site
              WHERE site.deleted_at IS NULL
                AND json_extract(site.configuration, '$.policy.display.checkout_theme_id') = theme.theme_id) AS bound_site_count
           FROM checkout_themes AS theme
           ORDER BY theme.updated_at DESC, theme.theme_id ASC`,
        )
        .all() as unknown as ThemeRow[];
      return rows.map((row) => mapTheme(connection, row));
    });
  }

  get(themeId: string): CheckoutThemeSnapshot | null {
    checkoutThemeIdSchema.parse(themeId);
    return this.#database.read((connection) => {
      if (!hasThemesTable(connection)) return null;
      const row = readThemeRow(connection, themeId);
      return row ? mapTheme(connection, row) : null;
    });
  }

  create(
    input: unknown,
    audit: SettingsAuditContext,
    now = Date.now(),
  ): CheckoutThemeSnapshot {
    const parsed = createCheckoutThemeInputSchema.parse(input);
    return this.#database.write((connection) => {
      const countRow = connection
        .prepare("SELECT COUNT(*) AS total FROM checkout_themes")
        .get() as { total: number | bigint };
      if (Number(countRow.total) >= CHECKOUT_THEME_MAX_COUNT) {
        throw new CheckoutThemeError(
          "theme_limit_exceeded",
          `最多只能保存 ${CHECKOUT_THEME_MAX_COUNT} 套收银台主题，请删除闲置主题后再新建。`,
        );
      }

      if (parsed.clone_assets_from) {
        assertOwnerExists(
          connection,
          parsed.clone_assets_from.owner_type,
          parsed.clone_assets_from.owner_id,
        );
      }

      const themeId = generateCheckoutThemeId();
      connection
        .prepare(
          `INSERT INTO checkout_themes(theme_id, name, description, revision, theme_config, created_at, updated_at)
           VALUES (?, ?, ?, 0, ?, ?, ?)`,
        )
        .run(
          themeId,
          parsed.name,
          parsed.description,
          JSON.stringify(parsed.theme_config),
          now,
          now,
        );

      if (parsed.clone_assets_from && hasAssetsTable(connection)) {
        const source = parsed.clone_assets_from;
        let inheritedId = source.inherit_theme_id;
        if (inheritedId === undefined && source.owner_type === "site") {
          const row = connection
            .prepare(
              `SELECT json_extract(configuration, '$.policy.display.checkout_theme_id') AS bound_theme_id
                 FROM sites
                WHERE client_id = ? AND deleted_at IS NULL`,
            )
            .get(source.owner_id) as { bound_theme_id: string | null };
          inheritedId = row.bound_theme_id;
        }
        const copyAsset = connection.prepare(
          `INSERT INTO checkout_assets(asset_id, owner_type, owner_id, asset_kind, mime_type, width, height, byte_size, sha256, content, updated_at)
           SELECT ?, 'theme', ?, asset_kind, mime_type, width, height, byte_size, sha256, content, ?
             FROM checkout_assets
            WHERE owner_type = ? AND owner_id = ? AND asset_kind = ?`,
        );
        for (const kind of ["banner", "background"]) {
          const copied = copyAsset.run(randomUUID(), themeId, now, source.owner_type, source.owner_id, kind);
          if (!copied.changes && inheritedId) {
            copyAsset.run(randomUUID(), themeId, now, "theme", inheritedId, kind);
          }
        }
      }

      appendAuditEvent(connection, {
        occurredAt: now,
        actorType: "ADMIN",
        actorId: audit.actorId,
        action: "checkout_theme.created",
        outcome: "SUCCESS",
        subjectType: "checkout_theme",
        subjectId: themeId,
        requestId: audit.requestId,
        remoteAddressHash: audit.remoteAddressHash,
        details: { theme_id: themeId, name: parsed.name, revision: 0 },
        context: {
          changes: auditChanges(null, { name: parsed.name, description: parsed.description }, ["name", "description"]),
        },
      });

      const created = readThemeRow(connection, themeId);
      if (!created) throw new Error("created checkout theme missing");
      return mapTheme(connection, created);
    });
  }

  update(
    themeId: string,
    input: unknown,
    audit: SettingsAuditContext,
    now = Date.now(),
  ): { readonly theme: CheckoutThemeSnapshot; readonly synced_site_count: number } {
    checkoutThemeIdSchema.parse(themeId);
    const parsed = updateCheckoutThemeInputSchema.parse(input);
    return this.#database.write((connection) => {
      const current = readThemeRow(connection, themeId);
      if (!current) {
        throw new CheckoutThemeError("theme_not_found", "收银台主题不存在。");
      }
      if (Number(current.revision) !== parsed.revision) {
        throw new CheckoutThemeError(
          "theme_revision_conflict",
          "收银台主题已被其他操作修改，请刷新后重试。",
        );
      }
      const writtenAt = Math.max(now, Number(current.updated_at));
      const updated = connection
        .prepare(
          `UPDATE checkout_themes
              SET name = ?, description = ?, theme_config = ?, revision = revision + 1, updated_at = ?
            WHERE theme_id = ? AND revision = ?`,
        )
        .run(
          parsed.name,
          parsed.description,
          JSON.stringify(parsed.theme_config),
          writtenAt,
          themeId,
          parsed.revision,
        );
      if (Number(updated.changes) !== 1) {
        throw new CheckoutThemeError(
          "theme_revision_conflict",
          "收银台主题已被其他操作修改，请刷新后重试。",
        );
      }

      const previousThemeConfig = JSON.parse(current.theme_config) as Record<string, unknown>;
      const changedConfigKeys = summarizeThemeConfigDiff(
        previousThemeConfig,
        parsed.theme_config as unknown as Record<string, unknown>,
      );

      appendAuditEvent(connection, {
        occurredAt: writtenAt,
        actorType: "ADMIN",
        actorId: audit.actorId,
        action: "checkout_theme.updated",
        outcome: "SUCCESS",
        subjectType: "checkout_theme",
        subjectId: themeId,
        requestId: audit.requestId,
        remoteAddressHash: audit.remoteAddressHash,
        details: {
          theme_id: themeId,
          name: parsed.name,
          revision: parsed.revision + 1,
          synced_site_count: 0,
          changed_config_fields: changedConfigKeys,
        },
        context: {
          changes: auditChanges(
            { name: current.name, description: current.description },
            { name: parsed.name, description: parsed.description },
            ["name", "description"],
          ),
        },
      });

      const next = readThemeRow(connection, themeId);
      if (!next) throw new Error("updated checkout theme missing");
      return {
        theme: mapTheme(connection, next),
        synced_site_count: 0,
      };
    });
  }

  previewSync(themeId: string) {
    checkoutThemeIdSchema.parse(themeId);
    return this.#database.read((connection) => {
      const theme = readThemeRow(connection, themeId);
      if (!theme) throw new CheckoutThemeError("theme_not_found", "收银台主题不存在。");
      return planThemeSync(connection, theme).preview;
    });
  }

  syncBoundSites(
    themeId: string,
    input: unknown,
    audit: SettingsAuditContext,
    now = Date.now(),
  ): { readonly theme: CheckoutThemeSnapshot; readonly synced_site_count: number } {
    checkoutThemeIdSchema.parse(themeId);
    const parsed = syncCheckoutThemeInputSchema.parse(input);
    return this.#database.write((connection) => {
      const current = readThemeRow(connection, themeId);
      if (!current) {
        throw new CheckoutThemeError("theme_not_found", "收银台主题不存在。");
      }
      if (Number(current.revision) !== parsed.revision) {
        throw new CheckoutThemeError(
          "theme_revision_conflict",
          "收银台主题已更新，请刷新后再同步。",
        );
      }
      const plan = planThemeSync(connection, current);
      if (parsed.preview_token !== plan.preview.preview_token) {
        throw new CheckoutThemeError(
          "theme_revision_conflict",
          "绑定网站或网站设置已变化，请重新核对同步清单。",
        );
      }
      const syncedSiteCount = syncBoundSitesTx(
        connection,
        themeId,
        plan.sites,
        audit,
        now,
      );
      appendAuditEvent(connection, {
        occurredAt: now,
        actorType: "ADMIN",
        actorId: audit.actorId,
        action: "checkout_theme.synced",
        outcome: "SUCCESS",
        subjectType: "checkout_theme",
        subjectId: themeId,
        requestId: audit.requestId,
        remoteAddressHash: audit.remoteAddressHash,
        details: { theme_id: themeId, revision: parsed.revision, synced_site_count: syncedSiteCount },
      });
      const next = readThemeRow(connection, themeId);
      if (!next) throw new Error("checkout theme missing after sync");
      return {
        theme: mapTheme(connection, next),
        synced_site_count: syncedSiteCount,
      };
    });
  }

  delete(
    themeId: string,
    input: unknown,
    audit: SettingsAuditContext,
    now = Date.now(),
  ): { readonly unbound_site_count: number } {
    checkoutThemeIdSchema.parse(themeId);
    const parsed = deleteCheckoutThemeInputSchema.parse(input);
    return this.#database.write((connection) => {
      const current = readThemeRow(connection, themeId);
      if (!current) {
        throw new CheckoutThemeError("theme_not_found", "收银台主题不存在。");
      }
      if (Number(current.revision) !== parsed.revision) {
        throw new CheckoutThemeError(
          "theme_revision_conflict",
          "收银台主题已更新，请刷新后再删除。",
        );
      }

      const boundRows = connection
        .prepare(
          `SELECT client_id, revision, configuration, updated_at
             FROM sites
            WHERE deleted_at IS NULL
              AND json_extract(configuration, '$.policy.display.checkout_theme_id') = ?`,
        )
        .all(themeId) as Array<{
        client_id: string;
        revision: number | bigint;
        configuration: string;
        updated_at: number | bigint;
      }>;

      let unboundCount = 0;
      for (const row of boundRows) {
        const config = siteConfigurationSchema.parse(JSON.parse(row.configuration));
        const nextConfig = {
          ...config,
          policy: {
            ...config.policy,
            display: {
              ...config.policy.display,
              checkout_theme_id: null,
            },
          },
        };
        const rev = Number(row.revision);
        const writtenAt = Math.max(now, Number(row.updated_at));
        const res = connection
          .prepare(
            "UPDATE sites SET configuration = ?, revision = revision + 1, updated_at = ? WHERE client_id = ? AND revision = ? AND deleted_at IS NULL",
          )
          .run(JSON.stringify(nextConfig), writtenAt, row.client_id, rev);
        if (Number(res.changes) === 1) {
          unboundCount += 1;
          appendAuditEvent(connection, {
            occurredAt: writtenAt,
            actorType: "ADMIN",
            actorId: audit.actorId,
            action: "site.checkout_theme_unbound",
            outcome: "SUCCESS",
            subjectType: "website",
            subjectId: row.client_id,
            requestId: audit.requestId,
            remoteAddressHash: audit.remoteAddressHash,
            details: { theme_id: themeId, revision: rev + 1, reason: "theme_deleted" },
            context: auditSiteContext(connection, row.client_id),
          });
        }
      }

      // Also clear any dangling reference in site_defaults so new sites never inherit a deleted theme_id.
      const defaultsRow = connection
        .prepare(
          `SELECT revision, policy, updated_at
             FROM site_defaults
            WHERE singleton_key = 1
              AND json_extract(policy, '$.display.checkout_theme_id') = ?`,
        )
        .get(themeId) as { revision: number | bigint; policy: string; updated_at: number | bigint } | undefined;
      if (defaultsRow) {
        const parsedPolicy = JSON.parse(defaultsRow.policy) as Record<string, unknown>;
        const currentDisplay =
          parsedPolicy.display && typeof parsedPolicy.display === "object"
            ? (parsedPolicy.display as Record<string, unknown>)
            : null;
        if (currentDisplay && currentDisplay.checkout_theme_id === themeId) {
          const nextPolicy = {
            ...parsedPolicy,
            display: {
              ...currentDisplay,
              checkout_theme_id: null,
            },
          };
          const defWrittenAt = Math.max(now, Number(defaultsRow.updated_at));
          connection
            .prepare(
              "UPDATE site_defaults SET policy = ?, revision = revision + 1, updated_at = ? WHERE singleton_key = 1 AND revision = ?",
            )
            .run(JSON.stringify(nextPolicy), defWrittenAt, Number(defaultsRow.revision));
        }
      }

      if (hasAssetsTable(connection)) {
        connection
          .prepare("DELETE FROM checkout_assets WHERE owner_type = 'theme' AND owner_id = ?")
          .run(themeId);
      }
      connection
        .prepare("DELETE FROM checkout_themes WHERE theme_id = ? AND revision = ?")
        .run(themeId, parsed.revision);

      appendAuditEvent(connection, {
        occurredAt: now,
        actorType: "ADMIN",
        actorId: audit.actorId,
        action: "checkout_theme.deleted",
        outcome: "SUCCESS",
        subjectType: "checkout_theme",
        subjectId: themeId,
        requestId: audit.requestId,
        remoteAddressHash: audit.remoteAddressHash,
        details: {
          theme_id: themeId,
          name: current.name,
          unbound_site_count: unboundCount,
        },
      });
      return { unbound_site_count: unboundCount };
    });
  }

  ownerExists(ownerType: CheckoutAssetOwnerType, ownerId: string): boolean {
    if (!checkoutAssetOwnerTypeSchema.safeParse(ownerType).success) return false;
    if (!checkoutAssetOwnerIdSchema.safeParse(ownerId).success) return false;
    return this.#database.read((connection) => {
      try {
        assertOwnerExists(connection, ownerType, ownerId);
        return true;
      } catch (err) {
        if (err instanceof CheckoutThemeError && err.code === "asset_owner_not_found") {
          return false;
        }
        throw err;
      }
    });
  }

  getAssetVersions(
    ownerType: CheckoutAssetOwnerType,
    ownerId: string,
  ): CheckoutAssetVersions {
    checkoutAssetOwnerTypeSchema.parse(ownerType);
    checkoutAssetOwnerIdSchema.parse(ownerId);
    return this.#database.read((connection) =>
      readAssetVersionsMap(connection, ownerType, ownerId),
    );
  }

  /**
   * Resolves effective asset versions for a website: site-owned assets take precedence
   * over assets attached to the site's bound theme.
   */
  resolveSiteAssetVersions(
    clientId: string,
    themeId: string | null | undefined,
  ): CheckoutAssetVersions {
    return this.#database.read((connection) => {
      if (!hasAssetsTable(connection)) return EMPTY_CHECKOUT_ASSET_VERSIONS;
      const siteVersions = readAssetVersionsMap(connection, "site", clientId);
      if (!themeId) return siteVersions;
      const themeVersions = readAssetVersionsMap(connection, "theme", themeId);
      return {
        banner_version: siteVersions.banner_version ?? themeVersions.banner_version,
        background_version:
          siteVersions.background_version ?? themeVersions.background_version,
        support_qr_version: siteVersions.support_qr_version,
      };
    });
  }

  getAsset(
    ownerType: CheckoutAssetOwnerType,
    ownerId: string,
    kind: CheckoutAssetKind,
  ): CheckoutAssetRecord | null {
    checkoutAssetOwnerTypeSchema.parse(ownerType);
    checkoutAssetOwnerIdSchema.parse(ownerId);
    checkoutAssetKindSchema.parse(kind);
    return this.#database.read((connection) => {
      if (!hasAssetsTable(connection)) return null;
      const row = connection
        .prepare(
          `SELECT asset_id, owner_type, owner_id, asset_kind, mime_type, width, height, byte_size, sha256, content, updated_at
             FROM checkout_assets
            WHERE owner_type = ? AND owner_id = ? AND asset_kind = ?`,
        )
        .get(ownerType, ownerId, kind) as unknown as AssetFullRow | undefined;
      if (!row) return null;
      return {
        ...mapAssetMeta(row),
        sha256: row.sha256,
        content: new Uint8Array(row.content),
      };
    });
  }

  resolveSiteAsset(
    clientId: string,
    themeId: string | null | undefined,
    kind: CheckoutAssetKind,
  ): CheckoutAssetRecord | null {
    checkoutAssetKindSchema.parse(kind);
    const direct = this.getAsset("site", clientId, kind);
    if (direct) return direct;
    if (themeId && kind !== "support_qr") {
      return this.getAsset("theme", themeId, kind);
    }
    return null;
  }

  upsertAsset(
    ownerType: CheckoutAssetOwnerType,
    ownerId: string,
    kind: CheckoutAssetKind,
    bytes: Uint8Array,
    expectedVersion: string | null,
    audit: SettingsAuditContext,
    now = Date.now(),
  ): CheckoutAssetMetadata {
    checkoutAssetOwnerTypeSchema.parse(ownerType);
    checkoutAssetOwnerIdSchema.parse(ownerId);
    checkoutAssetKindSchema.parse(kind);

    const verified = verifyCheckoutAssetBytes(bytes, kind);
    if (!verified) {
      throw new CheckoutThemeError(
        "asset_invalid",
        formatCheckoutAssetValidationError(kind),
      );
    }

    return this.#database.write((connection) => {
      assertOwnerExists(connection, ownerType, ownerId);
      assertAssetVersion(connection, ownerType, ownerId, kind, expectedVersion);
      const assetId = randomUUID();
      connection
        .prepare(
          `INSERT INTO checkout_assets(asset_id, owner_type, owner_id, asset_kind, mime_type, width, height, byte_size, sha256, content, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(owner_type, owner_id, asset_kind) DO UPDATE SET
             asset_id = excluded.asset_id,
             mime_type = excluded.mime_type,
             width = excluded.width,
             height = excluded.height,
             byte_size = excluded.byte_size,
             sha256 = excluded.sha256,
             content = excluded.content,
             updated_at = excluded.updated_at`,
        )
        .run(
          assetId,
          ownerType,
          ownerId,
          kind,
          verified.mimeType,
          verified.width,
          verified.height,
          verified.bytes.byteLength,
          verified.sha256,
          verified.bytes,
          now,
        );

      appendAuditEvent(connection, {
        occurredAt: now,
        actorType: "ADMIN",
        actorId: audit.actorId,
        action: "checkout_asset.updated",
        outcome: "SUCCESS",
        subjectType: ownerType === "site" ? "website" : "checkout_theme",
        subjectId: ownerId,
        requestId: audit.requestId,
        remoteAddressHash: audit.remoteAddressHash,
        details: {
          owner_type: ownerType,
          owner_id: ownerId,
          asset_kind: kind,
          mime_type: verified.mimeType,
          width: verified.width,
          height: verified.height,
          byte_size: verified.bytes.byteLength,
          version: verified.version,
        },
        ...(ownerType === "site" ? { context: auditSiteContext(connection, ownerId) } : {}),
      });

      const saved = connection
        .prepare(
          `SELECT asset_id, owner_type, owner_id, asset_kind, mime_type, width, height, byte_size, sha256, updated_at
             FROM checkout_assets
            WHERE owner_type = ? AND owner_id = ? AND asset_kind = ?`,
        )
        .get(ownerType, ownerId, kind) as unknown as AssetMetaRow;
      return mapAssetMeta(saved);
    });
  }

  deleteAsset(
    ownerType: CheckoutAssetOwnerType,
    ownerId: string,
    kind: CheckoutAssetKind,
    expectedVersion: string | null,
    audit: SettingsAuditContext,
    now = Date.now(),
  ): boolean {
    checkoutAssetOwnerTypeSchema.parse(ownerType);
    checkoutAssetOwnerIdSchema.parse(ownerId);
    checkoutAssetKindSchema.parse(kind);

    return this.#database.write((connection) => {
      assertOwnerExists(connection, ownerType, ownerId);
      assertAssetVersion(connection, ownerType, ownerId, kind, expectedVersion);
      const result = connection
        .prepare(
          "DELETE FROM checkout_assets WHERE owner_type = ? AND owner_id = ? AND asset_kind = ?",
        )
        .run(ownerType, ownerId, kind);
      const deleted = Number(result.changes) > 0;
      if (deleted) {
        appendAuditEvent(connection, {
          occurredAt: now,
          actorType: "ADMIN",
          actorId: audit.actorId,
          action: "checkout_asset.deleted",
          outcome: "SUCCESS",
          subjectType: ownerType === "site" ? "website" : "checkout_theme",
          subjectId: ownerId,
          requestId: audit.requestId,
          remoteAddressHash: audit.remoteAddressHash,
          details: { owner_type: ownerType, owner_id: ownerId, asset_kind: kind },
          ...(ownerType === "site" ? { context: auditSiteContext(connection, ownerId) } : {}),
        });
      }
      return deleted;
    });
  }
}

export { CHECKOUT_ASSET_KINDS };
