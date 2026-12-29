import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { AppDatabase } from "../database/database.ts";
import { appendAuditEvent } from "../database/identity-store.ts";
import { assertChangedOnce, statementFor } from "../database/statement.ts";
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
  extractCheckoutThemeConfig,
  type CheckoutThemeConfig,
} from "../shared/checkout-display.ts";
import { siteConfigurationSchema, type SiteConfiguration } from "../sites/model.ts";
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

interface StoredTheme {
  theme_id: string;
  name: string;
  description: string | null;
  revision: number | bigint;
  theme_config: string;
  created_at: number | bigint;
  updated_at: number | bigint;
}

interface ThemeRow extends StoredTheme, CheckoutAssetVersions {
  bound_site_count: number | bigint;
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

const assetVersions = statementFor(`
  SELECT owner_type, owner_id, asset_kind, substr(sha256, 1, 12) AS version
  FROM checkout_assets
  WHERE (owner_type = ? AND owner_id = ?)
     OR (owner_type = 'theme' AND owner_id = ? AND asset_kind != 'support_qr')
`);
const assetByKind = statementFor(`
  SELECT asset_id, owner_type, owner_id, asset_kind, mime_type, width, height, byte_size, sha256, content, updated_at
  FROM checkout_assets WHERE owner_type = ? AND owner_id = ? AND asset_kind = ?
`);

function readAssetVersions(
  connection: DatabaseSync,
  ownerType: CheckoutAssetOwnerType,
  ownerId: string,
  inheritedTheme?: string | null,
) {
  const rows = assetVersions(connection).all(ownerType, ownerId, inheritedTheme || null) as Array<{
    owner_type: CheckoutAssetOwnerType;
    owner_id: string;
    asset_kind: CheckoutAssetKind;
    version: string;
  }>;
  const own = { ...EMPTY_CHECKOUT_ASSET_VERSIONS };
  const effective = { ...own };
  for (const row of rows) {
    const key = `${row.asset_kind}_version` as const;
    if (row.owner_type === ownerType && row.owner_id === ownerId) own[key] = row.version;
    effective[key] = own[key] ?? row.version;
  }
  return { own, effective };
}

export function deleteOwnerAssets(connection: DatabaseSync, type: "theme" | "site", id: string): void {
  connection.prepare("DELETE FROM checkout_assets WHERE owner_type = ? AND owner_id = ?").run(type, id);
  if (connection.prepare("SELECT 1 FROM checkout_assets WHERE owner_type = ? AND owner_id = ? LIMIT 1").get(type, id)) {
    throw new Error("checkout assets were not removed");
  }
}

function assertAssetVersion(
  connection: DatabaseSync,
  ownerType: CheckoutAssetOwnerType,
  ownerId: string,
  kind: CheckoutAssetKind,
  expectedVersion: string | null,
): void {
  const row = connection.prepare(
    "SELECT sha256 FROM checkout_assets WHERE owner_type = ? AND owner_id = ? AND asset_kind = ?",
  ).get(ownerType, ownerId, kind) as { sha256: string } | undefined;
  const current = row?.sha256.slice(0, 12) ?? null;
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

function mapTheme(row: ThemeRow): CheckoutThemeSnapshot {
  const parsedConfig = checkoutThemeConfigSchema.parse(
    JSON.parse(row.theme_config),
  ) as CheckoutThemeConfig;
  return {
    theme_id: row.theme_id,
    name: row.name,
    description: row.description,
    revision: Number(row.revision),
    theme_config: parsedConfig,
    assets: {
      banner_version: row.banner_version,
      background_version: row.background_version,
      support_qr_version: row.support_qr_version,
    },
    bound_site_count: Number(row.bound_site_count),
    created_at: Number(row.created_at),
    updated_at: Number(row.updated_at),
  };
}

const THEME_COLUMNS = `
  theme.*,
  substr(MAX(asset.sha256) FILTER (WHERE asset.asset_kind = 'banner'), 1, 12) AS banner_version,
  substr(MAX(asset.sha256) FILTER (WHERE asset.asset_kind = 'background'), 1, 12) AS background_version,
  substr(MAX(asset.sha256) FILTER (WHERE asset.asset_kind = 'support_qr'), 1, 12) AS support_qr_version`;
const THEME_FROM = `
  FROM checkout_themes AS theme
  LEFT JOIN checkout_assets AS asset ON asset.owner_type = 'theme' AND asset.owner_id = theme.theme_id`;
const SITE_THEME = "json_extract(configuration, '$.policy.display.checkout_theme_id')";

function readThemeRow(connection: DatabaseSync, themeId: string): ThemeRow | undefined {
  return connection.prepare(
    `SELECT ${THEME_COLUMNS},
            (SELECT COUNT(*) FROM sites
              WHERE deleted_at IS NULL AND ${SITE_THEME} = theme.theme_id) AS bound_site_count
       ${THEME_FROM}
      WHERE theme.theme_id = ?
      GROUP BY theme.theme_id`,
  ).get(themeId) as ThemeRow | undefined;
}

function requireTheme(
  connection: DatabaseSync,
  themeId: string,
  expected?: { revision: number; conflict: string },
): StoredTheme {
  const row = connection.prepare("SELECT * FROM checkout_themes WHERE theme_id = ?")
    .get(themeId) as StoredTheme | undefined;
  if (!row) throw new CheckoutThemeError("theme_not_found", "收银台主题不存在。");
  if (expected && Number(row.revision) !== expected.revision) {
    throw new CheckoutThemeError("theme_revision_conflict", expected.conflict);
  }
  return row;
}

function ownerError(connection: DatabaseSync, type: CheckoutAssetOwnerType, id: string): string | null {
  if (type === "defaults") return id === "defaults" ? null : "默认模板归属标识必须为 defaults。";
  if (type === "site") {
    const site = connection.prepare("SELECT 1 FROM sites WHERE client_id = ? AND deleted_at IS NULL").get(id);
    return site ? null : "业务网站不存在。";
  }
  const theme = connection.prepare("SELECT 1 FROM checkout_themes WHERE theme_id = ?").get(id);
  return theme ? null : "收银台主题不存在。";
}

function assertOwnerExists(connection: DatabaseSync, type: CheckoutAssetOwnerType, id: string): void {
  const error = ownerError(connection, type, id);
  if (error) throw new CheckoutThemeError("asset_owner_not_found", error);
}

function summarizeThemeConfigDiff(
  previous: Record<string, unknown>,
  next: Record<string, unknown>,
  fields: Iterable<string> = new Set([...Object.keys(previous), ...Object.keys(next)]),
): readonly string[] {
  const changed: string[] = [];
  for (const key of fields) {
    const before = previous[key] ?? null;
    const after = next[key] ?? null;
    if (before !== after && JSON.stringify(before) !== JSON.stringify(after)) changed.push(key);
  }
  return changed.sort();
}

function adminAction(audit: SettingsAuditContext, occurredAt: number) {
  return {
    actorType: "ADMIN",
    actorId: audit.actorId,
    requestId: audit.requestId,
    remoteAddressHash: audit.remoteAddressHash,
    occurredAt,
    outcome: "SUCCESS",
  } as const;
}

const updateSite = statementFor(`
  UPDATE sites SET configuration = ?, revision = revision + 1, updated_at = ?
   WHERE client_id = ? AND revision = ? AND deleted_at IS NULL
`);

function boundSites(connection: DatabaseSync, themeId: string, ordered: boolean) {
  return connection.prepare(
    `SELECT client_id, revision, configuration, updated_at FROM sites
      WHERE deleted_at IS NULL AND ${SITE_THEME} = ?
      ${ordered ? "ORDER BY client_id" : ""}`,
  ).all(themeId) as Array<{
    client_id: string;
    revision: number | bigint;
    configuration: string;
    updated_at: number | bigint;
  }>;
}

function planThemeSync(connection: DatabaseSync, theme: StoredTheme, prepareWrites = false) {
  const themeId = theme.theme_id;
  const config = checkoutThemeConfigSchema.parse(JSON.parse(theme.theme_config));
  // A legacy theme can carry private site fields. Apply only the visual whitelist and this binding.
  const patch = { ...extractCheckoutThemeConfig(config), checkout_theme_id: themeId };
  const fields = Object.keys(patch);
  const updates: Array<{
    site: { client_id: string; revision: number; changed_fields: readonly string[] };
    configuration: SiteConfiguration;
    updatedAt: number;
  }> = [];

  const sites = boundSites(connection, themeId, true).map((row) => {
    const configuration = siteConfigurationSchema.parse(JSON.parse(row.configuration));
    const display = configuration.policy.display;
    const changed = summarizeThemeConfigDiff(display, patch, fields);
    const site = { client_id: row.client_id, name: configuration.name, revision: Number(row.revision), changed_fields: changed };
    if (prepareWrites && changed.length) {
      Object.assign(display, patch);
      updates.push({ site, configuration, updatedAt: Number(row.updated_at) });
    }
    return site;
  });
  const revision = Number(theme.revision);
  // Include unchanged sites too. A new binding or edit invalidates the entire confirmation.
  const token = createHash("sha256")
    .update(JSON.stringify([themeId, revision, sites]))
    .digest("hex");
  return { updates, preview: { revision, preview_token: token, sites } };
}

function writeThemeBinding(
  connection: DatabaseSync,
  themeId: string,
  site: { client_id: string; revision: number | bigint },
  configuration: SiteConfiguration,
  audit: SettingsAuditContext,
  writtenAt: number,
  fields?: readonly string[],
) {
  const revision = Number(site.revision);
  const result = updateSite(connection).run(JSON.stringify(configuration), writtenAt, site.client_id, revision);
  if (Number(result.changes) !== 1) {
    throw new CheckoutThemeError("theme_revision_conflict", "网站已更新，请重新核对同步清单。");
  }
  appendAuditEvent(connection, {
    ...adminAction(audit, writtenAt),
    action: fields ? "site.checkout_theme_synced" : "site.checkout_theme_unbound",
    subjectType: "website",
    subjectId: site.client_id,
    details: {
      theme_id: themeId,
      revision: revision + 1,
      ...(fields ? { changed_fields: fields } : { reason: "theme_deleted" }),
    },
    context: auditSiteContext(connection, site.client_id),
  });
}

export class CheckoutThemeStore {
  readonly #database: DatabaseOwner;

  constructor(database: DatabaseOwner) {
    this.#database = database;
  }

  list(): readonly CheckoutThemeSnapshot[] {
    return this.#database.read((connection) => {
      // Group active sites once for the entire library, without loading image content.
      const rows = connection.prepare(
        `WITH bindings AS (
           SELECT ${SITE_THEME} AS theme_id, COUNT(*) AS total
             FROM sites WHERE deleted_at IS NULL GROUP BY theme_id
         )
         SELECT ${THEME_COLUMNS}, COALESCE(bindings.total, 0) AS bound_site_count
           ${THEME_FROM}
           LEFT JOIN bindings ON bindings.theme_id = theme.theme_id
          GROUP BY theme.theme_id
          ORDER BY theme.updated_at DESC, theme.theme_id ASC`,
      ).all() as unknown as ThemeRow[];
      return rows.map(mapTheme);
    });
  }

  get(themeId: string): CheckoutThemeSnapshot | null {
    checkoutThemeIdSchema.parse(themeId);
    return this.#database.read((connection) => {
      const row = readThemeRow(connection, themeId);
      return row ? mapTheme(row) : null;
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
      const source = parsed.clone_assets_from;
      if (source) assertOwnerExists(connection, source.owner_type, source.owner_id);

      const themeId = generateCheckoutThemeId();
      const createdTheme = connection.prepare(`
        INSERT INTO checkout_themes(theme_id, name, description, revision, theme_config, created_at, updated_at)
        VALUES (?, ?, ?, 0, ?, ?, ?)
      `).run(themeId, parsed.name, parsed.description, JSON.stringify(parsed.theme_config), now, now);
      assertChangedOnce(createdTheme.changes, "checkout theme creation");

      if (source) {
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
        // A failed copy must never be mistaken for an absent site override.
        const { own, effective } = readAssetVersions(connection, source.owner_type, source.owner_id, inheritedId);
        for (const kind of ["banner", "background"] as const) {
          const key = `${kind}_version` as const;
          if (!effective[key]) continue;
          const copied = own[key]
            ? copyAsset.run(randomUUID(), themeId, now, source.owner_type, source.owner_id, kind)
            : copyAsset.run(randomUUID(), themeId, now, "theme", inheritedId!, kind);
          assertChangedOnce(copied.changes, "checkout asset copy");
        }
      }

      appendAuditEvent(connection, {
        ...adminAction(audit, now),
        action: "checkout_theme.created",
        subjectType: "checkout_theme",
        subjectId: themeId,
        details: { theme_id: themeId, name: parsed.name, revision: 0 },
        context: {
          changes: auditChanges(null, { name: parsed.name, description: parsed.description }, ["name", "description"]),
        },
      });

      const created = readThemeRow(connection, themeId);
      if (!created) throw new Error("created checkout theme missing");
      return mapTheme(created);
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
      const current = requireTheme(connection, themeId, {
        revision: parsed.revision,
        conflict: "收银台主题已被其他操作修改，请刷新后重试。",
      });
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
        ...adminAction(audit, writtenAt),
        action: "checkout_theme.updated",
        subjectType: "checkout_theme",
        subjectId: themeId,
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
        theme: mapTheme(next),
        synced_site_count: 0,
      };
    });
  }

  previewSync(themeId: string) {
    checkoutThemeIdSchema.parse(themeId);
    return this.#database.read((connection) =>
      planThemeSync(connection, requireTheme(connection, themeId)).preview,
    );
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
      const current = requireTheme(connection, themeId, {
        revision: parsed.revision,
        conflict: "收银台主题已更新，请刷新后再同步。",
      });
      const plan = planThemeSync(connection, current, true);
      if (parsed.preview_token !== plan.preview.preview_token) {
        throw new CheckoutThemeError(
          "theme_revision_conflict",
          "绑定网站或网站设置已变化，请重新核对同步清单。",
        );
      }
      const syncedSiteCount = plan.updates.length;
      for (const { site, configuration, updatedAt } of plan.updates) {
        writeThemeBinding(connection, themeId, site, configuration, audit, Math.max(now, updatedAt), site.changed_fields);
      }
      appendAuditEvent(connection, {
        ...adminAction(audit, now),
        action: "checkout_theme.synced",
        subjectType: "checkout_theme",
        subjectId: themeId,
        details: { theme_id: themeId, revision: parsed.revision, synced_site_count: syncedSiteCount },
      });
      const next = readThemeRow(connection, themeId);
      if (!next) throw new Error("checkout theme missing after sync");
      return {
        theme: mapTheme(next),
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
      const current = requireTheme(connection, themeId, {
        revision: parsed.revision,
        conflict: "收银台主题已更新，请刷新后再删除。",
      });
      const boundRows = boundSites(connection, themeId, false);
      for (const site of boundRows) {
        const config = siteConfigurationSchema.parse(JSON.parse(site.configuration));
        config.policy.display.checkout_theme_id = null;
        writeThemeBinding(connection, themeId, site, config, audit, Math.max(now, Number(site.updated_at)));
      }
      const unboundCount = boundRows.length;

      const boundDefault = "singleton_key = 1 AND json_extract(policy, '$.display.checkout_theme_id') = ?";
      if (connection.prepare(`SELECT 1 FROM site_defaults WHERE ${boundDefault}`).get(themeId)) {
        const reset = connection.prepare(`
          UPDATE site_defaults
             SET policy = json_set(policy, '$.display.checkout_theme_id', NULL),
                 revision = revision + 1, updated_at = MAX(updated_at, ?)
           WHERE ${boundDefault}
        `).run(now, themeId);
        assertChangedOnce(reset.changes, "default theme removal");
      }
      deleteOwnerAssets(connection, "theme", themeId);
      const deleted = connection.prepare("DELETE FROM checkout_themes WHERE theme_id = ? AND revision = ?")
        .run(themeId, parsed.revision);
      assertChangedOnce(deleted.changes, "checkout theme deletion");

      appendAuditEvent(connection, {
        ...adminAction(audit, now),
        action: "checkout_theme.deleted",
        subjectType: "checkout_theme",
        subjectId: themeId,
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
    return this.#database.read((connection) => ownerError(connection, ownerType, ownerId) === null);
  }

  getAssetVersions(
    ownerType: CheckoutAssetOwnerType,
    ownerId: string,
  ): CheckoutAssetVersions {
    checkoutAssetOwnerTypeSchema.parse(ownerType);
    checkoutAssetOwnerIdSchema.parse(ownerId);
    return this.#database.read(db => readAssetVersions(db, ownerType, ownerId).own);
  }

  siteAssetVersions(clientId: string, themeId: string | null | undefined) {
    return this.#database.read(db => readAssetVersions(db, "site", clientId, themeId));
  }

  resolveSiteAssetVersions(clientId: string, themeId: string | null | undefined): CheckoutAssetVersions {
    return this.siteAssetVersions(clientId, themeId).effective;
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
      const row = assetByKind(connection).get(ownerType, ownerId, kind) as AssetFullRow | undefined;
      if (!row) return null;
      return {
        ...mapAssetMeta(row),
        sha256: row.sha256,
        content: row.content,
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
      const saved = connection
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
             updated_at = excluded.updated_at
           RETURNING asset_id, owner_type, owner_id, asset_kind, mime_type, width, height, byte_size, sha256, updated_at`,
        )
        .get(
          randomUUID(),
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
        ) as AssetMetaRow | undefined;
      if (!saved) throw new Error("checkout asset was not saved");

      appendAuditEvent(connection, {
        ...adminAction(audit, now),
        action: "checkout_asset.updated",
        subjectType: ownerType === "site" ? "website" : "checkout_theme",
        subjectId: ownerId,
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
      if (expectedVersion === null) return false;
      const result = connection.prepare(
        "DELETE FROM checkout_assets WHERE owner_type = ? AND owner_id = ? AND asset_kind = ?",
      ).run(ownerType, ownerId, kind);
      assertChangedOnce(result.changes, "checkout asset deletion");
      appendAuditEvent(connection, {
        ...adminAction(audit, now),
        action: "checkout_asset.deleted",
        subjectType: ownerType === "site" ? "website" : "checkout_theme",
        subjectId: ownerId,
        details: { owner_type: ownerType, owner_id: ownerId, asset_kind: kind },
        ...(ownerType === "site" ? { context: auditSiteContext(connection, ownerId) } : {}),
      });
      return true;
    });
  }
}

export { CHECKOUT_ASSET_KINDS };
