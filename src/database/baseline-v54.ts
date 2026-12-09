import { BASELINE_V53_SQL } from "./baseline-v53.ts";

/**
 * Schema v54 DDL: reusable checkout theme library and binary visual asset store.
 * Shared verbatim by both the v53 -> v54 incremental migration and the fresh v54 baseline
 * so sqlite_schema catalogs stay 100% byte-identical across fresh and upgraded databases.
 */
export const V54_CHECKOUT_THEMES_AND_ASSETS_SQL = `CREATE TABLE checkout_themes (
  theme_id TEXT PRIMARY KEY CHECK (
    length(theme_id) BETWEEN 3 AND 64 AND
    theme_id GLOB '[A-Za-z0-9]*' AND
    theme_id NOT GLOB '*[^A-Za-z0-9._-]*'
  ),
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 40),
  description TEXT CHECK (description IS NULL OR length(trim(description)) BETWEEN 1 AND 120),
  revision INTEGER NOT NULL CHECK (revision >= 0),
  theme_config TEXT NOT NULL CHECK (
    json_valid(theme_config) AND
    json_type(theme_config) = 'object' AND
    length(CAST(theme_config AS BLOB)) <= 32768
  ),
  created_at INTEGER NOT NULL CHECK (created_at >= 0),
  updated_at INTEGER NOT NULL CHECK (updated_at >= created_at)
) STRICT;

CREATE INDEX checkout_themes_updated_idx ON checkout_themes(updated_at DESC, theme_id);

CREATE TRIGGER checkout_themes_revision_guard
BEFORE UPDATE ON checkout_themes
WHEN NEW.theme_id != OLD.theme_id OR NEW.created_at != OLD.created_at OR
  NEW.revision != OLD.revision + 1 OR NEW.updated_at < OLD.updated_at
BEGIN
  SELECT RAISE(ABORT, 'checkout theme revision is invalid');
END;

CREATE TABLE checkout_assets (
  asset_id TEXT PRIMARY KEY CHECK (length(asset_id) = 36),
  owner_type TEXT NOT NULL CHECK (owner_type IN ('site', 'theme', 'defaults')),
  owner_id TEXT NOT NULL CHECK (
    length(owner_id) BETWEEN 1 AND 64 AND
    owner_id GLOB '[A-Za-z0-9]*' AND
    owner_id NOT GLOB '*[^A-Za-z0-9._-]*'
  ),
  asset_kind TEXT NOT NULL CHECK (asset_kind IN ('banner', 'background', 'support_qr')),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/png', 'image/webp')),
  width INTEGER NOT NULL CHECK (width BETWEEN 64 AND 1600),
  height INTEGER NOT NULL CHECK (height BETWEEN 64 AND 1200),
  byte_size INTEGER NOT NULL CHECK (
    byte_size BETWEEN 20 AND 262144 AND
    byte_size = length(content)
  ),
  sha256 TEXT NOT NULL CHECK (
    length(sha256) = 64 AND
    sha256 = lower(sha256) AND
    sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  content BLOB NOT NULL,
  updated_at INTEGER NOT NULL CHECK (updated_at >= 0),
  UNIQUE (owner_type, owner_id, asset_kind)
) STRICT;

CREATE INDEX checkout_assets_owner_idx ON checkout_assets(owner_type, owner_id);`;

/**
 * Consolidated SQLite baseline for fresh PerPay v1.2.0 (schema v54) databases.
 * Preserves byte-identical sqlite_schema catalog vs v1..v54 upgrades.
 */
export const BASELINE_V54_SQL = `${BASELINE_V53_SQL}\n\n${V54_CHECKOUT_THEMES_AND_ASSETS_SQL}`;
