import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { hasValidPngScanlines } from "../infrastructure/png-scanlines.ts";
import {
  checkoutOptionalTextSchema,
  systemNameSchema,
} from "../settings/model.ts";
import {
  CHECKOUT_ASSET_KINDS,
  CHECKOUT_ASSET_OWNER_TYPES,
  CHECKOUT_ASSET_RULES,
  parseCheckoutAssetBytes,
  type CheckoutAssetKind,
  type CheckoutAssetMimeType,
  type CheckoutAssetOwnerType,
  type CheckoutAssetVersions,
  type ParsedCheckoutAssetImage,
} from "../shared/checkout-asset.ts";
import {
  CHECKOUT_THEME_FIELD_LABELS,
  CHECKOUT_THEME_ID_PATTERN,
  type CheckoutThemeConfig,
} from "../shared/checkout-display.ts";
import { checkoutThemeConfigShape } from "../sites/model.ts";

export const CHECKOUT_THEME_MAX_COUNT = 50;
export const CHECKOUT_THEME_DESCRIPTION_MAX_LENGTH = 120;

export const checkoutThemeIdSchema = z
  .string()
  .regex(
    CHECKOUT_THEME_ID_PATTERN,
    "主题 ID 须为 3–64 位英文字母、数字、点、下划线或连字符，并以字母或数字开头。",
  );

export const checkoutAssetOwnerTypeSchema = z.enum(CHECKOUT_ASSET_OWNER_TYPES);
export const checkoutAssetKindSchema = z.enum(CHECKOUT_ASSET_KINDS);
export const checkoutAssetOwnerIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, "素材归属 ID 格式无效。");

// Older stored themes may contain site content. Strip it on read, including before sync.
export const checkoutThemeConfigSchema = z.object(checkoutThemeConfigShape).pick(
  Object.fromEntries(Object.keys(CHECKOUT_THEME_FIELD_LABELS).map((key) => [key, true])) as
    Record<keyof CheckoutThemeConfig, true>,
);

export const createCheckoutThemeInputSchema = z
  .object({
    name: systemNameSchema,
    description: checkoutOptionalTextSchema(
      CHECKOUT_THEME_DESCRIPTION_MAX_LENGTH,
    ).default(null),
    theme_config: checkoutThemeConfigSchema,
    clone_assets_from: z
      .object({
        owner_type: checkoutAssetOwnerTypeSchema,
        owner_id: checkoutAssetOwnerIdSchema,
        inherit_theme_id: checkoutThemeIdSchema.nullable().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const updateCheckoutThemeInputSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    name: systemNameSchema,
    description: checkoutOptionalTextSchema(
      CHECKOUT_THEME_DESCRIPTION_MAX_LENGTH,
    ).default(null),
    theme_config: checkoutThemeConfigSchema,
  })
  .strict();

export const syncCheckoutThemeInputSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    preview_token: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();

export const deleteCheckoutThemeInputSchema = z
  .object({
    revision: z.number().int().nonnegative(),
  })
  .strict();

export interface CheckoutThemeSnapshot {
  readonly theme_id: string;
  readonly name: string;
  readonly description: string | null;
  readonly revision: number;
  readonly theme_config: CheckoutThemeConfig;
  readonly assets: CheckoutAssetVersions;
  readonly bound_site_count: number;
  readonly created_at: number;
  readonly updated_at: number;
}

export interface CheckoutAssetMetadata {
  readonly asset_id: string;
  readonly owner_type: CheckoutAssetOwnerType;
  readonly owner_id: string;
  readonly asset_kind: CheckoutAssetKind;
  readonly mime_type: CheckoutAssetMimeType;
  readonly width: number;
  readonly height: number;
  readonly byte_size: number;
  readonly version: string;
  readonly updated_at: number;
}

export interface CheckoutAssetRecord extends CheckoutAssetMetadata {
  readonly sha256: string;
  readonly content: Uint8Array;
}

export function generateCheckoutThemeId(): string {
  return "theme_" + randomUUID().replaceAll("-", "").slice(0, 12);
}

export interface VerifiedCheckoutAsset extends ParsedCheckoutAssetImage {
  readonly sha256: string;
  readonly version: string;
}

/**
 * Strict server-side binary validation for checkout assets (PNG + static WebP).
 * For PNG images, additionally inflates IDAT with exact bounded scanline size and
 * validates per-row filter bytes to block zip-bombs and trailing stream corruption.
 */
export function verifyCheckoutAssetBytes(
  bytes: Uint8Array,
  kind: CheckoutAssetKind,
): VerifiedCheckoutAsset | null {
  const parsed = parseCheckoutAssetBytes(bytes, kind);
  if (!parsed) return null;

  if (parsed.mimeType === "image/png") {
    if (!parsed.pngMeta || !hasValidPngScanlines(parsed.width, parsed.height, parsed.pngMeta)) {
      return null;
    }
  }

  const sha256 = createHash("sha256").update(parsed.bytes).digest("hex");
  return {
    ...parsed,
    sha256,
    version: sha256.slice(0, 12),
  };
}

export function formatCheckoutAssetValidationError(kind: CheckoutAssetKind): string {
  const rule = CHECKOUT_ASSET_RULES[kind];
  const maxKb = Math.round(rule.maxBytes / 1024);
  return `${rule.label}须为静态 PNG 或 WebP 图片，尺寸 ${rule.minWidth}–${rule.maxWidth}×${rule.minHeight}–${rule.maxHeight}px，大小不超过 ${maxKb} KB。`;
}
