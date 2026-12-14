import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  checkoutOptionalTextSchema,
  collectionSettingsInputSchema,
  displaySettingsInputSchema,
  parseWebhookOrigin,
  webhookSettingsInputSchema,
} from "../settings/model.ts";
import {
  CHECKOUT_AUTO_RETURN_MAX_SECONDS,
  CHECKOUT_AUTO_RETURN_MIN_SECONDS,
  CHECKOUT_BRAND_ACCENTS,
  CHECKOUT_DESKTOP_LAYOUTS,
  CHECKOUT_HELP_LABEL_MAX_LENGTH,
  DEFAULT_CHECKOUT_AUTO_RETURN_SECONDS,
  DEFAULT_CHECKOUT_BRAND_ACCENT,
  DEFAULT_CHECKOUT_DESKTOP_LAYOUT,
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
const revisionSchema = z.number().int().nonnegative();
const nameSchema = displaySettingsInputSchema.shape.system_name.unwrap();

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
  order_ttl_seconds: collectionSettingsInputSchema.shape.order_ttl_seconds,
  allow_zero_amount_offset: z.boolean().default(false),
  amount_offset_direction: z.enum(["INCREASE", "DECREASE"]).default("INCREASE"),
  amount_offset_maximum_cents: z.number().int().min(0).max(99),
  amount_reuse_cooldown_seconds: collectionSettingsInputSchema.shape.amount_reuse_cooldown_seconds.unwrap(),
  pending_order_limit: z.number().int().positive().nullable(),
}).strict().superRefine((input, context) => {
  if (!input.allow_zero_amount_offset && input.amount_offset_maximum_cents < 1) {
    context.addIssue({
      code: "custom",
      path: ["amount_offset_maximum_cents"],
      message: "未开启允许原价起时，最大微调金额至少为 1 分。",
    });
  }
});

const siteDisplayObjectSchema = z.object({
  checkout_desktop_layout: z
    .enum(CHECKOUT_DESKTOP_LAYOUTS)
    .default(DEFAULT_CHECKOUT_DESKTOP_LAYOUT),
  checkout_brand_accent: z
    .enum(CHECKOUT_BRAND_ACCENTS)
    .default(DEFAULT_CHECKOUT_BRAND_ACCENT),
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
  checkout_name: nameSchema,
  checkout_help_url: displaySettingsInputSchema.shape.checkout_help_url.unwrap(),
  checkout_help_label: checkoutOptionalTextSchema(CHECKOUT_HELP_LABEL_MAX_LENGTH).default(null),
  checkout_show_brand: z.boolean().default(true),
  checkout_show_product_name: z.boolean(),
  checkout_show_merchant_order_no: z.boolean().default(true),
  checkout_show_countdown: z.boolean().default(true),
  checkout_show_amount_adjustment: z.boolean().default(true),
  checkout_show_alipay_launch: z.boolean().default(true),
  checkout_show_theme_toggle: z.boolean().default(true),
  checkout_show_payment_instructions: z.boolean().default(true),
  checkout_show_expired_detail: z.boolean().default(true),
  checkout_show_disputed_detail: z.boolean().default(true),
  checkout_show_closed_detail: z.boolean().default(true),
  checkout_payment_instructions: checkoutOptionalTextSchema().default(null),
  checkout_adjustment_hint: checkoutOptionalTextSchema().default(null),
  checkout_notice: checkoutOptionalTextSchema().default(null),
  checkout_confirmed_detail: checkoutOptionalTextSchema().default(null),
  checkout_expired_detail: checkoutOptionalTextSchema().default(null),
  checkout_disputed_detail: checkoutOptionalTextSchema().default(null),
  checkout_closed_detail: checkoutOptionalTextSchema().default(null),
}).strict();

export const siteDisplaySchema = z.preprocess((raw) => {
  if (raw && typeof raw === "object" && !Array.isArray(raw) && "checkout_show_qr_tools" in raw) {
    const record = raw as Record<string, unknown>;
    if (typeof record.checkout_show_qr_tools === "boolean") {
      const { checkout_show_qr_tools: _legacy, ...rest } = record;
      return rest;
    }
  }
  return raw;
}, siteDisplayObjectSchema);

export const siteNotificationPolicySchema = z.object({
  timeout_milliseconds: webhookSettingsInputSchema.shape.timeout_milliseconds,
  maximum_attempts: webhookSettingsInputSchema.shape.maximum_attempts,
  retry_base_seconds: webhookSettingsInputSchema.shape.retry_base_seconds,
  retry_maximum_seconds: webhookSettingsInputSchema.shape.retry_maximum_seconds,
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

const legacyV1SiteDisplaySchema = z.object({
  checkout_name: nameSchema,
  checkout_help_url: displaySettingsInputSchema.shape.checkout_help_url.unwrap(),
  checkout_help_label: checkoutOptionalTextSchema(CHECKOUT_HELP_LABEL_MAX_LENGTH).default(null),
  checkout_show_product_name: z.boolean(),
  checkout_show_merchant_order_no: z.boolean().default(true),
  checkout_show_countdown: z.boolean().default(true),
  checkout_show_amount_adjustment: z.boolean().default(true),
  checkout_show_qr_tools: z.boolean().default(true),
  checkout_show_alipay_launch: z.boolean().default(true),
  checkout_show_theme_toggle: z.boolean().default(true),
  checkout_payment_instructions: checkoutOptionalTextSchema().default(null),
  checkout_adjustment_hint: checkoutOptionalTextSchema().default(null),
  checkout_notice: checkoutOptionalTextSchema().default(null),
  checkout_confirmed_detail: checkoutOptionalTextSchema().default(null),
  checkout_expired_detail: checkoutOptionalTextSchema().default(null),
  checkout_disputed_detail: checkoutOptionalTextSchema().default(null),
  checkout_closed_detail: checkoutOptionalTextSchema().default(null),
}).strict();

const legacyV1SitePolicySchema = z.object({
  orders: siteOrderPolicySchema,
  display: legacyV1SiteDisplaySchema,
  notification_delivery: siteNotificationPolicySchema,
}).strict();

const legacyV1SiteConfigurationSchema = z.object({
  name: nameSchema,
  accepting_orders: z.boolean(),
  notifications_enabled: z.boolean(),
  notification_origin: originSchema,
  return_origin: originSchema,
  collection: siteCollectionSchema.optional(),
  policy: legacyV1SitePolicySchema,
}).strict().superRefine((input, context) => {
  if (input.notifications_enabled && input.notification_origin === null) {
    context.addIssue({ code: "custom", path: ["notification_origin"], message: "开启通知前必须配置通知域名。" });
  }
});

const legacyV1CreateSiteInputSchema = z.object({
  operation_id: z.uuid(),
  client_id: creationClientIdSchema.optional(),
  configuration: legacyV1SiteConfigurationSchema,
}).strict();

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

export function legacySiteCreationFingerprints(
  raw: unknown,
  current: z.output<typeof createSiteInputSchema>,
): readonly string[] {
  const { configuration } = current;
  const { amount_offset_direction: direction, ...orders } = configuration.policy.orders;
  // Pre-v53 requests always adjusted upward. Never discard a requested decrease.
  if (direction !== "INCREASE") return [];

  const fingerprint = (display: unknown) => fingerprintSiteCreationPayload(current.client_id, {
    ...configuration,
    policy: { ...configuration.policy, orders, display },
  });
  // v52 included the language switch, even when it was explicitly enabled.
  const fingerprints = [fingerprint(configuration.policy.display)];
  const { checkout_show_locale_toggle: localeToggle, ...display } = configuration.policy.display;
  if (localeToggle) return fingerprints;

  // Before the language switch, v1.1 omitted it and v1.0 still bound the QR tools flag.
  fingerprints.push(fingerprint(display));
  const legacyV1 = legacyV1CreateSiteInputSchema.safeParse(raw);
  if (legacyV1.success) {
    fingerprints.push(fingerprint(legacyV1.data.configuration.policy.display));
  }
  return fingerprints;
}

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
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly deletedAt: number | null;
}

export function generateSiteClientId(): string {
  return "site_" + randomUUID();
}

/** Parse returns a detached copy, so form edits cannot mutate the template. */
export function copySiteDefaults(policy: SitePolicy): SitePolicy {
  return sitePolicySchema.parse(policy);
}
