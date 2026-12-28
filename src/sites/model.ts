import { createHash, randomUUID } from "node:crypto";
import { AMOUNT_OFFSET_MODES, MAX_OFFSET_CENTS } from "../shared/amount-allocation.ts";
import { withinCodePointLimit } from "../shared/text.ts";
import { z } from "zod";
import {
  amountReuseCooldownSecondsSchema,
  checkoutHelpUrlSchema,
  checkoutOptionalTextSchema,
  orderTtlSecondsSchema,
  parseWebhookOrigin,
  systemNameSchema,
  webhookMaximumAttemptsSchema,
  webhookRetryBaseSecondsSchema,
  webhookRetryMaximumSecondsSchema,
  webhookTimeoutMillisecondsSchema,
} from "../settings/model.ts";
import {
  CHECKOUT_AMOUNT_EMPHASES,
  CHECKOUT_AUTO_RETURN_MAX_SECONDS,
  CHECKOUT_AUTO_RETURN_MIN_SECONDS,
  CHECKOUT_BANNER_ALIGNS,
  CHECKOUT_BANNER_HEIGHTS,
  CHECKOUT_BG_BLUR_MAX,
  CHECKOUT_BG_BLUR_MIN,
  CHECKOUT_BG_OVERLAY_MAX,
  CHECKOUT_BG_OVERLAY_MIN,
  CHECKOUT_BRAND_ACCENTS,
  CHECKOUT_BUTTON_STYLES,
  CHECKOUT_CARD_STYLES,
  CHECKOUT_CARD_WIDTHS,
  CHECKOUT_CONFIRMED_GUIDE_BODY_MAX_LENGTH,
  CHECKOUT_CONFIRMED_GUIDE_CTA_MAX_LENGTH,
  CHECKOUT_CONFIRMED_GUIDE_TITLE_MAX_LENGTH,
  CHECKOUT_CORNER_STYLES,
  CHECKOUT_CUSTOM_CSS_MAX_LENGTH,
  CHECKOUT_DENSITIES,
  CHECKOUT_DESKTOP_LAYOUTS,
  CHECKOUT_FAQ_ANSWER_MAX_LENGTH,
  CHECKOUT_FAQ_MAX_COUNT,
  CHECKOUT_FAQ_QUESTION_MAX_LENGTH,
  CHECKOUT_FONT_STYLES,
  CHECKOUT_FOOTER_TEXT_MAX_LENGTH,
  CHECKOUT_HELP_LABEL_MAX_LENGTH,
  CHECKOUT_HIGHLIGHT_MAX_LENGTH,
  CHECKOUT_HIGHLIGHTS_MAX_COUNT,
  CHECKOUT_LOGO_SHAPES,
  CHECKOUT_NOTICE_TONES,
  CHECKOUT_PAY_HEADING_MAX_LENGTH,
  CHECKOUT_PAYMENT_BLOCKS,
  CHECKOUT_QR_CENTER_BADGES,
  CHECKOUT_QR_DOT_STYLES,
  CHECKOUT_QR_FRAME_STYLES,
  CHECKOUT_QR_SIZES,
  CHECKOUT_QUERY_BUTTON_LABEL_MAX_LENGTH,
  CHECKOUT_SUBTITLE_MAX_LENGTH,
  CHECKOUT_SUMMARY_BLOCKS,
  CHECKOUT_SUPPORT_QR_LABEL_MAX_LENGTH,
  CHECKOUT_SURFACE_STYLES,
  CHECKOUT_TEXT_PATTERN,
  CHECKOUT_THEME_ID_PATTERN,
  CHECKOUT_THEME_MODES,
  CHECKOUT_TRUST_BADGE_MAX_LENGTH,
  CHECKOUT_TRUST_BADGES_MAX_COUNT,
  DEFAULT_CHECKOUT_AMOUNT_EMPHASIS,
  DEFAULT_CHECKOUT_AUTO_RETURN_SECONDS,
  DEFAULT_CHECKOUT_BANNER_ALIGN,
  DEFAULT_CHECKOUT_BANNER_HEIGHT,
  DEFAULT_CHECKOUT_BG_BLUR,
  DEFAULT_CHECKOUT_BG_OVERLAY,
  DEFAULT_CHECKOUT_BRAND_ACCENT,
  DEFAULT_CHECKOUT_BUTTON_STYLE,
  DEFAULT_CHECKOUT_CARD_STYLE,
  DEFAULT_CHECKOUT_CARD_WIDTH,
  DEFAULT_CHECKOUT_CORNER_STYLE,
  DEFAULT_CHECKOUT_DENSITY,
  DEFAULT_CHECKOUT_DESKTOP_LAYOUT,
  DEFAULT_CHECKOUT_FONT_STYLE,
  DEFAULT_CHECKOUT_LOGO_SHAPE,
  DEFAULT_CHECKOUT_NOTICE_TONE,
  DEFAULT_CHECKOUT_PAYMENT_BLOCKS,
  DEFAULT_CHECKOUT_QR_CENTER_BADGE,
  DEFAULT_CHECKOUT_QR_DOT_STYLE,
  DEFAULT_CHECKOUT_QR_FRAME_STYLE,
  DEFAULT_CHECKOUT_QR_SIZE,
  DEFAULT_CHECKOUT_SUMMARY_BLOCKS,
  DEFAULT_CHECKOUT_SURFACE_STYLE,
  DEFAULT_CHECKOUT_THEME_MODE,
  normalizeCheckoutBlockOrder,
  normalizeCheckoutHexColor,
  sanitizeCheckoutCustomCss,
} from "../shared/checkout-display.ts";
import {
  CHECKOUT_LOGO_MAX_BASE64_LENGTH,
} from "../shared/checkout-logo.ts";
import { isVerifiedCheckoutLogoPngBase64 } from "./checkout-logo.ts";
import {
  CHECKOUT_LOCALES,
  DEFAULT_CHECKOUT_LOCALE,
} from "../shared/checkout-i18n.ts";

/** A website identity is independent of its credentials and collection source. */
export const siteClientIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/);
export const MAX_SITE_FILTER_IDS = 100;
export const siteClientIdListSchema = z.array(siteClientIdSchema).min(1).max(MAX_SITE_FILTER_IDS);

/**
 * Parse a single or comma-separated `api_client_id` query parameter into a canonical,
 * deduplicated, lexicographically sorted list of site client IDs.
 * Returns `null` when empty, containing empty segments, exceeding the limit, or containing invalid IDs.
 */
export function parseSiteClientIdFilter(raw: string): readonly string[] | null {
  if (!raw) return null;
  const parts = raw.split(",");
  if (parts.length === 0 || parts.length > MAX_SITE_FILTER_IDS) return null;
  for (const part of parts) {
    if (!siteClientIdSchema.safeParse(part).success) return null;
  }
  return [...new Set(parts)].sort();
}

/** Combine optional single `apiClientId` and array `apiClientIds` into a validated canonical list. */
export function normalizeSiteClientIds(
  single?: string,
  list?: readonly string[],
): readonly string[] {
  const combined: string[] = [];
  if (single !== undefined) {
    siteClientIdSchema.parse(single);
    combined.push(single);
  }
  if (list !== undefined) {
    siteClientIdListSchema.parse(list);
    combined.push(...list);
  }
  if (combined.length === 0) return [];
  const unique = [...new Set(combined)].sort();
  if (unique.length > MAX_SITE_FILTER_IDS) {
    throw new RangeError("Too many website filters");
  }
  return unique;
}

/** Preserve exact legacy cursor/fingerprint shape for 0 or 1 site, canonical array for 2+ sites. */
export function canonicalSiteFilterScope(
  ids?: readonly string[],
): string | readonly string[] | null {
  if (!ids || ids.length === 0) return null;
  return ids.length === 1 ? ids[0]! : ids;
}

/** Build a parameterized SQL predicate for single or multi-site ownership filtering. */
export function buildSiteInClause(
  column: string,
  ids: readonly string[],
): { readonly where: string; readonly parameters: readonly string[] } | null {
  if (ids.length === 0) return null;
  if (ids.length === 1) return { where: `${column} = ?`, parameters: [ids[0]!] };
  return {
    where: `${column} IN (${ids.map(() => "?").join(", ")})`,
    parameters: ids,
  };
}
const revisionSchema = z.number().int().nonnegative();
const nameSchema = systemNameSchema;

export const siteCollectionSchema = z.object({
  mode: z.enum(["FIXED", "RANDOM", "WEIGHTED"]),
  accounts: z.array(z.object({
    account_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/),
    weight: z.number().int().min(1).max(1_000_000).default(1),
  }).strict()).min(1, "请选择至少一个已配置并启用的收款账号。").max(100, "每个网站最多选择 100 个收款账号。"),
}).strict().superRefine((input, context) => {
  if (input.mode === "FIXED" && input.accounts.length !== 1) {
    context.addIssue({ code: "custom", path: ["accounts"], message: "指定收款账号时请选择一个账号。" });
  }
  if (new Set(input.accounts.map(account => account.account_id)).size !== input.accounts.length) {
    context.addIssue({ code: "custom", path: ["accounts"], message: "收款账号不能重复选择。" });
  }
});
export type SiteCollection = z.infer<typeof siteCollectionSchema>;

export const siteOrderPolicySchema = z.object({
  order_ttl_seconds: orderTtlSecondsSchema,
  amount_offset_mode: z.enum(AMOUNT_OFFSET_MODES).default("INCREASE"),
  allow_zero_amount_offset: z.boolean().default(false),
  amount_offset_maximum_cents: z.number().int().min(0).max(MAX_OFFSET_CENTS),
  amount_reuse_cooldown_seconds: amountReuseCooldownSecondsSchema,
  pending_order_limit: z.number().int().positive().nullable(),
}).strict().superRefine((input, context) => {
  if (!input.allow_zero_amount_offset && input.amount_offset_maximum_cents < 1) {
    context.addIssue({
      code: "custom",
      path: ["amount_offset_maximum_cents"],
      message: "未开启原价优先时，调价上限至少为 1 分。",
    });
  }
});

export const checkoutHexColorSchema = z
  .string()
  .transform((value, context) => {
    const normalized = normalizeCheckoutHexColor(value);
    if (normalized === undefined) {
      context.addIssue({
        code: "custom",
        message: "颜色须为有效的 #RRGGBB 十六进制色值。",
      });
      return z.NEVER;
    }
    return normalized;
  })
  .nullable();

const checkoutListTextItemSchema = (maxLength: number, label: string) =>
  z
    .string()
    .transform((value) => value.trim())
    .refine((value) => value.length > 0, `${label}内容不能为空。`)
    .refine(
      (value) => withinCodePointLimit(value, maxLength),
      `${label}单条最多 ${maxLength} 个字符。`,
    )
    .refine((value) => CHECKOUT_TEXT_PATTERN.test(value), `${label}不能包含控制字符。`);

export const checkoutFaqItemSchema = z
  .object({
    q: checkoutListTextItemSchema(CHECKOUT_FAQ_QUESTION_MAX_LENGTH, "问题"),
    a: checkoutListTextItemSchema(CHECKOUT_FAQ_ANSWER_MAX_LENGTH, "回答"),
  })
  .strict();

export const checkoutConfirmedGuideSchema = z
  .object({
    title: checkoutListTextItemSchema(CHECKOUT_CONFIRMED_GUIDE_TITLE_MAX_LENGTH, "引导标题"),
    body: checkoutOptionalTextSchema(CHECKOUT_CONFIRMED_GUIDE_BODY_MAX_LENGTH).default(null),
    cta_label: checkoutOptionalTextSchema(CHECKOUT_CONFIRMED_GUIDE_CTA_MAX_LENGTH).default(null),
    cta_url: checkoutHelpUrlSchema.default(null),
  })
  .strict()
  .nullable();

function checkoutBlockOrderSchema<T extends string>(
  allowed: readonly T[],
  fallback: readonly T[],
  label: string,
) {
  return z
    .array(z.string())
    .transform((items, context) => {
      const normalized = normalizeCheckoutBlockOrder(items, allowed);
      if (!normalized) {
        context.addIssue({
          code: "custom",
          message: `${label}包含无效或重复的区块名称。`,
        });
        return z.NEVER;
      }
      return [...normalized];
    })
    .default([...fallback]);
}

const checkoutCustomCssSchema = z
  .string()
  .max(CHECKOUT_CUSTOM_CSS_MAX_LENGTH, `自定义 CSS 不能超过 ${CHECKOUT_CUSTOM_CSS_MAX_LENGTH} 字符。`)
  .nullable()
  .transform((value, context) => {
    if (value === null) return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    const check = sanitizeCheckoutCustomCss(trimmed);
    if (!check.ok) {
      context.addIssue({
        code: "custom",
        message: check.error,
      });
      return z.NEVER;
    }
    return trimmed;
  });

export const checkoutThemeConfigShape = {
  checkout_theme_mode: z
    .enum(CHECKOUT_THEME_MODES)
    .default(DEFAULT_CHECKOUT_THEME_MODE),
  checkout_desktop_layout: z
    .enum(CHECKOUT_DESKTOP_LAYOUTS)
    .default(DEFAULT_CHECKOUT_DESKTOP_LAYOUT),
  checkout_split_reverse: z.boolean().default(false),
  checkout_brand_accent: z
    .enum(CHECKOUT_BRAND_ACCENTS)
    .default(DEFAULT_CHECKOUT_BRAND_ACCENT),
  checkout_brand_color: checkoutHexColorSchema.default(null),
  checkout_brand_secondary_color: checkoutHexColorSchema.default(null),
  checkout_bg_color_light: checkoutHexColorSchema.default(null),
  checkout_bg_color_dark: checkoutHexColorSchema.default(null),
  checkout_surface_style: z
    .enum(CHECKOUT_SURFACE_STYLES)
    .default(DEFAULT_CHECKOUT_SURFACE_STYLE),
  checkout_card_style: z
    .enum(CHECKOUT_CARD_STYLES)
    .default(DEFAULT_CHECKOUT_CARD_STYLE),
  checkout_card_width: z
    .enum(CHECKOUT_CARD_WIDTHS)
    .default(DEFAULT_CHECKOUT_CARD_WIDTH),
  checkout_density: z
    .enum(CHECKOUT_DENSITIES)
    .default(DEFAULT_CHECKOUT_DENSITY),
  checkout_corner_style: z
    .enum(CHECKOUT_CORNER_STYLES)
    .default(DEFAULT_CHECKOUT_CORNER_STYLE),
  checkout_font_style: z
    .enum(CHECKOUT_FONT_STYLES)
    .default(DEFAULT_CHECKOUT_FONT_STYLE),
  checkout_amount_emphasis: z
    .enum(CHECKOUT_AMOUNT_EMPHASES)
    .default(DEFAULT_CHECKOUT_AMOUNT_EMPHASIS),
  checkout_button_style: z
    .enum(CHECKOUT_BUTTON_STYLES)
    .default(DEFAULT_CHECKOUT_BUTTON_STYLE),
  checkout_button_pill: z.boolean().default(false),
  checkout_logo_shape: z
    .enum(CHECKOUT_LOGO_SHAPES)
    .default(DEFAULT_CHECKOUT_LOGO_SHAPE),
  checkout_qr_dot_style: z
    .enum(CHECKOUT_QR_DOT_STYLES)
    .default(DEFAULT_CHECKOUT_QR_DOT_STYLE),
  checkout_qr_center_badge: z
    .enum(CHECKOUT_QR_CENTER_BADGES)
    .default(DEFAULT_CHECKOUT_QR_CENTER_BADGE),
  checkout_qr_frame_style: z
    .enum(CHECKOUT_QR_FRAME_STYLES)
    .default(DEFAULT_CHECKOUT_QR_FRAME_STYLE),
  checkout_qr_fg_color: checkoutHexColorSchema.default(null),
  checkout_qr_size: z
    .enum(CHECKOUT_QR_SIZES)
    .default(DEFAULT_CHECKOUT_QR_SIZE),
  checkout_bg_blur: z
    .number()
    .int()
    .min(CHECKOUT_BG_BLUR_MIN)
    .max(CHECKOUT_BG_BLUR_MAX)
    .default(DEFAULT_CHECKOUT_BG_BLUR),
  checkout_bg_overlay: z
    .number()
    .int()
    .min(CHECKOUT_BG_OVERLAY_MIN)
    .max(CHECKOUT_BG_OVERLAY_MAX)
    .default(DEFAULT_CHECKOUT_BG_OVERLAY),
  checkout_banner_height: z
    .enum(CHECKOUT_BANNER_HEIGHTS)
    .default(DEFAULT_CHECKOUT_BANNER_HEIGHT),
  checkout_banner_align: z
    .enum(CHECKOUT_BANNER_ALIGNS)
    .default(DEFAULT_CHECKOUT_BANNER_ALIGN),
  checkout_custom_css: checkoutCustomCssSchema.default(null),
  checkout_support_qr_label: checkoutOptionalTextSchema(
    CHECKOUT_SUPPORT_QR_LABEL_MAX_LENGTH,
  ).default(null),
  checkout_locale: z.enum(CHECKOUT_LOCALES).default(DEFAULT_CHECKOUT_LOCALE),
  checkout_show_locale_toggle: z.boolean().default(false),
  checkout_auto_return_seconds: z
    .number()
    .int("自动返回秒数须为整数。")
    .min(
      CHECKOUT_AUTO_RETURN_MIN_SECONDS,
      `自动返回时间不能少于 ${CHECKOUT_AUTO_RETURN_MIN_SECONDS} 秒。`,
    )
    .max(
      CHECKOUT_AUTO_RETURN_MAX_SECONDS,
      `自动返回时间不能超过 ${CHECKOUT_AUTO_RETURN_MAX_SECONDS} 秒。`,
    )
    .nullable()
    .default(DEFAULT_CHECKOUT_AUTO_RETURN_SECONDS),
  checkout_subtitle: checkoutOptionalTextSchema(
    CHECKOUT_SUBTITLE_MAX_LENGTH,
  ).default(null),
  checkout_help_label: checkoutOptionalTextSchema(
    CHECKOUT_HELP_LABEL_MAX_LENGTH,
  ).default(null),
  checkout_show_brand: z.boolean().default(true),
  checkout_show_merchant_order_no: z.boolean().default(true),
  checkout_show_countdown: z.boolean().default(true),
  checkout_show_amount_adjustment: z.boolean().default(true),
  checkout_show_alipay_launch: z.boolean().default(true),
  checkout_show_theme_toggle: z.boolean().default(false),
  checkout_show_payment_instructions: z.boolean().default(true),
  checkout_show_expired_detail: z.boolean().default(true),
  checkout_show_disputed_detail: z.boolean().default(true),
  checkout_show_closed_detail: z.boolean().default(true),
  checkout_payment_instructions: checkoutOptionalTextSchema().default(null),
  checkout_adjustment_hint: checkoutOptionalTextSchema().default(null),
  checkout_notice: checkoutOptionalTextSchema().default(null),
  checkout_notice_tone: z
    .enum(CHECKOUT_NOTICE_TONES)
    .default(DEFAULT_CHECKOUT_NOTICE_TONE),
  checkout_trust_badges: z
    .array(checkoutListTextItemSchema(CHECKOUT_TRUST_BADGE_MAX_LENGTH, "信任标签"))
    .max(CHECKOUT_TRUST_BADGES_MAX_COUNT, `信任标签最多 ${CHECKOUT_TRUST_BADGES_MAX_COUNT} 条。`)
    .default([]),
  checkout_pay_heading: checkoutOptionalTextSchema(
    CHECKOUT_PAY_HEADING_MAX_LENGTH,
  ).default(null),
  checkout_query_button_label: checkoutOptionalTextSchema(
    CHECKOUT_QUERY_BUTTON_LABEL_MAX_LENGTH,
  ).default(null),
  checkout_footer_text: checkoutOptionalTextSchema(
    CHECKOUT_FOOTER_TEXT_MAX_LENGTH,
  ).default(null),
  checkout_highlights: z
    .array(checkoutListTextItemSchema(CHECKOUT_HIGHLIGHT_MAX_LENGTH, "权益说明"))
    .max(CHECKOUT_HIGHLIGHTS_MAX_COUNT, `权益与须知最多 ${CHECKOUT_HIGHLIGHTS_MAX_COUNT} 条。`)
    .default([]),
  checkout_faq: z
    .array(checkoutFaqItemSchema)
    .max(CHECKOUT_FAQ_MAX_COUNT, `常见问题最多 ${CHECKOUT_FAQ_MAX_COUNT} 条。`)
    .default([]),
  checkout_confirmed_guide: checkoutConfirmedGuideSchema.default(null),
  checkout_summary_blocks: checkoutBlockOrderSchema(
    CHECKOUT_SUMMARY_BLOCKS,
    DEFAULT_CHECKOUT_SUMMARY_BLOCKS,
    "左侧信息区块排序",
  ),
  checkout_payment_blocks: checkoutBlockOrderSchema(
    CHECKOUT_PAYMENT_BLOCKS,
    DEFAULT_CHECKOUT_PAYMENT_BLOCKS,
    "付款区块排序",
  ),
  checkout_confirmed_detail: checkoutOptionalTextSchema().default(null),
  checkout_expired_detail: checkoutOptionalTextSchema().default(null),
  checkout_disputed_detail: checkoutOptionalTextSchema().default(null),
  checkout_closed_detail: checkoutOptionalTextSchema().default(null),
};

export const siteDisplaySchema = z.object({
  checkout_theme_id: z
    .string()
    .regex(CHECKOUT_THEME_ID_PATTERN, "收银台主题编号格式无效。")
    .nullable()
    .default(null),
  checkout_logo_png_base64: z
    .string()
    .max(
      CHECKOUT_LOGO_MAX_BASE64_LENGTH,
      "商户 Logo 体积过大，请压缩后重新上传。",
    )
    .refine(isVerifiedCheckoutLogoPngBase64, {
      message: "商户 Logo 须为 16×16 至 256×256 的有效 PNG 图片（不超过 24 KB）。",
    })
    .nullable()
    .default(null),
  checkout_name: nameSchema,
  checkout_help_url: checkoutHelpUrlSchema,
  checkout_show_product_name: z.boolean(),
  ...checkoutThemeConfigShape,
}).strict();

export const siteNotificationPolicySchema = z.object({
  timeout_milliseconds: webhookTimeoutMillisecondsSchema,
  maximum_attempts: webhookMaximumAttemptsSchema,
  retry_base_seconds: webhookRetryBaseSecondsSchema,
  retry_maximum_seconds: webhookRetryMaximumSecondsSchema,
}).strict().superRefine((input, context) => {
  if (input.retry_maximum_seconds < input.retry_base_seconds) {
    context.addIssue({ code: "custom", path: ["retry_maximum_seconds"], message: "最大重试间隔不能小于首次重试间隔。" });
  }
});

/** Complete creation defaults; never a runtime fallback for an existing site. */
export const sitePolicySchema = z.object({
  orders: siteOrderPolicySchema,
  display: siteDisplaySchema,
  notification_delivery: siteNotificationPolicySchema,
}).strict();

const originSchema = z.string().transform((value, context) => {
  try {
    return parseWebhookOrigin(value);
  } catch {
    context.addIssue({ code: "custom", message: "请填写有效的公网 HTTPS 域名，不包含路径、端口或通配符。" });
    return z.NEVER;
  }
}).nullable();

export const siteConfigurationSchema = z.object({
  name: nameSchema,
  accepting_orders: z.boolean(),
  notifications_enabled: z.boolean(),
  notification_origin: originSchema,
  return_origin: originSchema,
  // Older administrator clients may omit this; the store resolves a sole account.
  collection: siteCollectionSchema.optional(),
  policy: sitePolicySchema,
}).strict().superRefine((input, context) => {
  if (input.notifications_enabled && input.notification_origin === null) {
    context.addIssue({ code: "custom", path: ["notification_origin"], message: "开启通知前必须配置通知域名。" });
  }
});

const creationClientIdSchema = z.string()
  .refine(value => siteClientIdSchema.safeParse(value).success, {
    message: "网站 ID 须为 3–64 位英文字母、数字、点、下划线或连字符，并以字母或数字开头。",
  })
  .refine(value => !["default", "new", "defaults", "overview"].includes(value.toLowerCase()), {
    message: "该网站 ID 为系统保留名称，请使用其他名称。",
  });

export function fingerprintSiteCreationPayload(clientId: string | undefined, configuration: unknown): string {
  // Omitted IDs retain the exact fingerprint used by existing creation records.
  const serialized = JSON.stringify(clientId === undefined
    ? configuration
    : { client_id: clientId, configuration });
  return createHash("sha256").update(serialized).digest("hex");
}

export const createSiteInputSchema = z.object({
  operation_id: z.uuid(),
  client_id: creationClientIdSchema.optional(),
  configuration: siteConfigurationSchema,
}).strict();

export const updateSiteInputSchema = z.object({
  revision: revisionSchema,
  configuration: siteConfigurationSchema,
}).strict();
export const changeSiteClientIdInputSchema = z.object({
  operation_id: z.uuid(),
  revision: revisionSchema,
  client_id: creationClientIdSchema,
}).strict();
export function fingerprintSiteClientIdChange(clientId: string, revision: number, apiClientId: string): string {
  return createHash("sha256").update(JSON.stringify(["perpay:site-client-id-change:v1", clientId, revision, apiClientId])).digest("hex");
}
export const updateSiteDefaultsInputSchema = z.object({
  revision: revisionSchema,
  policy: sitePolicySchema,
}).strict();

export type SitePolicy = z.infer<typeof sitePolicySchema>;
export type SiteConfiguration = z.infer<typeof siteConfigurationSchema>;
export interface SiteSnapshot {
  readonly clientId: string;
  readonly apiClientId: string;
  readonly revision: number;
  readonly configuration: SiteConfiguration;
  readonly secrets: { readonly api_secret: boolean; readonly webhook_secret: boolean };
  readonly webhookKeyId: string | null;
  readonly apiKeyId: string | null;
  readonly apiPreviousExpiresAt: number | null;
  readonly webhookPreviousExpiresAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly deletedAt: number | null;
}

export function generateSiteClientId(): string {
  return "site_" + randomUUID();
}
