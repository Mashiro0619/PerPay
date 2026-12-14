import { collectionPolicyFields, validateCollectionPolicy } from "./collection-policy.ts";
import type { AdminAccess } from "./admin-access.ts";
import { checkoutHelpUrl } from "../shared/checkout-help.ts";
import {
  CHECKOUT_TEXT_MAX_LENGTH,
  CHECKOUT_TEXT_PATTERN,
} from "../shared/checkout-display.ts";
import {
  DASHBOARD_WORK_ITEMS_LAYOUTS,
  DEFAULT_DASHBOARD_SECTIONS,
  DEFAULT_DASHBOARD_WORK_ITEMS_LAYOUT,
  hasVisibleDashboardSection,
  type DashboardSections,
  type DashboardWorkItemsLayout,
} from "../shared/dashboard-sections.ts";
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPair,
  type KeyObject,
} from "node:crypto";

import { z } from "zod";

import { isValidWebhookDnsHostname } from "../infrastructure/network/public-address.ts";
import { collectionCodeError } from "../shared/collection-code.ts";
import { MIN_AMOUNT_REUSE_COOLDOWN_SECONDS, MAX_AMOUNT_REUSE_COOLDOWN_SECONDS } from "../orders/model.ts";
import { SettingsFieldError } from "./validation.ts";

export const API_CLIENT_ID = "default" as const;
export const PRODUCTION_PROVIDER_ENDPOINT = "https://openapi.alipay.com" as const;
export const SANDBOX_PROVIDER_ENDPOINT =
  "https://openapi-sandbox.dl.alipaydev.com" as const;
export const RUNTIME_SECRET_NAMES = [
  "api_secret",
  "provider_private_key",
  "provider_public_key",
  "webhook_secret",
] as const;

export type RuntimeSecretName = (typeof RUNTIME_SECRET_NAMES)[number];
export type ProviderEnvironment = "PRODUCTION" | "SANDBOX";
export const PRODUCTION_PROVIDER_REQUIRED_MESSAGE =
  "PerPay 仅支持已上线的支付宝应用，请添加正式账号。历史沙箱记录仅供查看。";
export const productionProviderEnvironmentSchema = z.literal("PRODUCTION", {
  error: "PerPay 仅支持已上线支付宝应用的正式环境，不支持沙箱接入。",
});

export const DEFAULT_CHECKOUT_KEY_ROTATION_DAYS = 90;
export const DEFAULT_CHECKOUT_TERMINAL_OBSERVATION_SECONDS = 86_400;
export const DEFAULT_BACKUP_INTERVAL_SECONDS = 86_400;
export const DEFAULT_BACKUP_KEEP_COUNT = 7;

export interface CollectionSettings {
  readonly amountOffsetDirection?: "INCREASE" | "DECREASE" | undefined;
  readonly codePayload: string;
  readonly orderTtlSeconds: number;
  readonly allowZeroAmountOffset?: boolean;
  readonly amountOffsetMaximumCents: number;
  readonly amountReuseCooldownSeconds: number;
}

export interface ProviderSettings {
  readonly environment: ProviderEnvironment;
  readonly endpoint: typeof PRODUCTION_PROVIDER_ENDPOINT | typeof SANDBOX_PROVIDER_ENDPOINT;
  readonly appId: string;
  readonly privateKey: KeyObject;
  readonly publicKey: KeyObject;
  readonly privateKeyPem: string;
  readonly publicKeyPem: string;
  readonly applicationKeyFingerprint: string;
  readonly platformKeyFingerprint: string;
  readonly timeoutMilliseconds: number;
  readonly scanIntervalMilliseconds: number;
  readonly activeScanIntervalMilliseconds: number;
  readonly minimumScanIntervalMilliseconds?: number;
  readonly safetyLagMilliseconds: number;
  readonly maximumSuccessAgeMilliseconds: number;
}

/** Historical settings remain readable; only production credentials may be used live. */
export function isProductionProvider(provider: ProviderSettings | null | undefined): provider is ProviderSettings {
  return provider?.environment === "PRODUCTION" && provider.endpoint === PRODUCTION_PROVIDER_ENDPOINT;
}

export interface ProviderApplicationKeyMaterial {
  readonly privateKey: KeyObject;
  readonly privateKeyPem: string;
  readonly publicKeyPem: string;
  /** Single-line SPKI Base64 accepted by the Alipay application-key form. */
  readonly uploadPublicKey: string;
  readonly fingerprint: string;
}

export interface ProviderApplicationKeyChange {
  readonly changeId: string;
  readonly requestedRevision: number;
  readonly baseFingerprint: string;
  readonly newFingerprint: string;
  readonly providerAccountKey: string | null;
  readonly appId: string | null;
  readonly environment: ProviderEnvironment | null;
  readonly state: "PENDING" | "ACTIVATED" | "DISCARDED";
  readonly key: ProviderApplicationKeyMaterial | null;
  readonly createdAt: number;
  readonly finishedRevision: number | null;
}

export const regenerateProviderApplicationKeySchema = z.object({
  revision: z.number().int().nonnegative(),
  change_id: z.uuid(),
  base_fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();
export const applicationKeyChangeActionSchema = z.object({
  revision: z.number().int().nonnegative(),
  change_id: z.uuid(),
}).strict();
export const activateProviderApplicationKeySchema = applicationKeyChangeActionSchema.extend({
  platform_public_key: z.string({ error: "请填写上传新应用公钥后获取的支付宝公钥。" })
    .trim().min(1, "请填写上传新应用公钥后获取的支付宝公钥。").max(16 * 1024),
});
export type RegenerateProviderApplicationKeyInput = z.infer<typeof regenerateProviderApplicationKeySchema>;
export type ApplicationKeyChangeActionInput = z.infer<typeof applicationKeyChangeActionSchema>;
export type ActivateProviderApplicationKeyInput = z.infer<typeof activateProviderApplicationKeySchema>;

export interface WebhookSettings {
  readonly enabled: boolean;
  readonly allowedOrigin: string | null;
  readonly secret: string | null;
  readonly signingKeyFingerprint: string | null;
  readonly timeoutMilliseconds: number;
  readonly maximumAttempts: number;
  readonly retryBaseMilliseconds: number;
  readonly retryMaximumMilliseconds: number;
}

export interface AdvancedSettings {
  readonly checkoutKeyRotationDays: number;
  readonly checkoutTerminalObservationSeconds: number;
}

export type DashboardChartType = "AREA" | "BAR" | "LINE";
export {
  DEFAULT_DASHBOARD_SECTIONS,
  DEFAULT_DASHBOARD_WORK_ITEMS_LAYOUT,
  type DashboardSections,
  type DashboardWorkItemsLayout,
};

export interface DisplaySettings {
  readonly systemName?: string;
  readonly checkoutHelpUrl?: string | null;
  readonly checkoutShowProductName: boolean;
  readonly checkoutNotFoundDetail?: string | null;
  readonly dashboardChartType: DashboardChartType;
  readonly dashboardSections?: DashboardSections;
  readonly dashboardWorkItemsLayout?: DashboardWorkItemsLayout;
}

export interface BackupSettings {
  readonly intervalSeconds: number;
  readonly keepCount: number;
}

/** Shared payment-engine settings, without any website policy or business credential. */
export interface InstanceRuntimeSettingsSnapshot {
  readonly adminAccess: AdminAccess;
  readonly revision: number;
  readonly paymentRevision: number;
  readonly updatedAt: number;
  readonly collection: Pick<CollectionSettings, "codePayload"> | null;
  readonly provider: ProviderSettings | null;
  readonly advanced: AdvancedSettings;
  readonly backup: BackupSettings;
  readonly display: Pick<
    DisplaySettings,
    | "systemName"
    | "checkoutNotFoundDetail"
    | "dashboardChartType"
    | "dashboardSections"
    | "dashboardWorkItemsLayout"
  >;
  readonly activeProviderAccountKey: string | null;
}

export interface RuntimeSettingsSnapshot {
  readonly adminAccess: AdminAccess;
  readonly revision: number;
  readonly paymentRevision: number;
  readonly updatedAt: number;
  readonly collection: CollectionSettings | null;
  readonly provider: ProviderSettings | null;
  readonly apiSecret: string | null;
  readonly apiSecretFingerprint: string | null;
  readonly webhook: WebhookSettings;
  readonly advanced: AdvancedSettings;
  readonly backup?: BackupSettings;
  readonly display?: DisplaySettings;
  readonly activeProviderAccountKey: string | null;
}

/**
 * API authentication material captured from the same SQLite snapshot.
 *
 * The active secret and its identity key generation must be consumed together:
 * rotating the API secret updates both records in one transaction, and callers
 * use the returned key version/fingerprint when claiming a nonce.
 */
export interface ApiCredentialSnapshot {
  readonly clientId: typeof API_CLIENT_ID;
  readonly keyVersion: number;
  readonly secretFingerprint: string;
  readonly secret: string;
}

export interface RuntimeSettingsStatus {
  readonly revision: number;
  readonly paymentRevision: number;
  readonly updatedAt: number;
  readonly complete: boolean;
  readonly collectionConfigured: boolean;
  readonly providerConfigured: boolean;
  readonly apiConfigured: boolean;
  readonly notificationConfigured: boolean;
  readonly activeProviderAccountKey: string | null;
}

export const collectionSettingsInputSchema = z.object({
  revision: z.number().int().nonnegative(),
  code_payload: z.string().superRefine((value, context) => {
    const message = collectionCodeError(value);
    if (message) context.addIssue({ code: "custom", message });
  }),
  order_ttl_seconds: z.number().int().min(60).max(1_800),
  amount_offset_maximum_cents: z.number().int().min(1).max(99),
  amount_reuse_cooldown_seconds: z.number().int()
    .min(MIN_AMOUNT_REUSE_COOLDOWN_SECONDS).max(MAX_AMOUNT_REUSE_COOLDOWN_SECONDS).optional(),
}).strict();

export const providerApplicationInputSchema = z.object({
  revision: z.number().int().nonnegative(),
  environment: productionProviderEnvironmentSchema.default("PRODUCTION"),
  app_id: z.string().trim().regex(/^[A-Za-z0-9._-]{1,64}$/),
  private_key: z.string().min(1).max(16 * 1024).optional(),
  platform_public_key: z.string().min(1).max(16 * 1024).optional(),
}).strict();
export type ProviderApplicationInput = z.input<typeof providerApplicationInputSchema>;
export const collectionCodeInputSchema = z.object({
  revision: z.number().int().nonnegative(),
  code_payload: collectionSettingsInputSchema.shape.code_payload,
}).strict();
export type CollectionCodeInput = z.infer<typeof collectionCodeInputSchema>;

export const providerSettingsInputSchema = providerApplicationInputSchema.extend({
  ...collectionPolicyFields,
  active_scan_interval_seconds: collectionPolicyFields.active_scan_interval_seconds.optional(),
  minimum_scan_interval_seconds: collectionPolicyFields.minimum_scan_interval_seconds.optional(),
}).strict().superRefine(validateCollectionPolicy);

export const webhookSettingsInputSchema = z.object({
  revision: z.number().int().nonnegative(),
  enabled: z.boolean(),
  allowed_origin: z.string().optional(),
  timeout_milliseconds: z.number().int().min(1_000).max(30_000),
  maximum_attempts: z.number().int().min(1).max(100),
  retry_base_seconds: z.number().int().min(1).max(3_600),
  retry_maximum_seconds: z.number().int().min(1).max(86_400),
}).strict().superRefine((input, context) => {
  if (input.retry_maximum_seconds < input.retry_base_seconds) {
    context.addIssue({
      code: "custom",
      path: ["retry_maximum_seconds"],
      message: "must not be less than the base retry delay",
    });
  }
  if (input.enabled && input.allowed_origin === undefined) {
    context.addIssue({
      code: "custom",
      path: ["allowed_origin"],
      message: "is required when notifications are enabled",
    });
  }
});

export const advancedSettingsInputSchema = z.object({
  revision: z.number().int().nonnegative(),
  checkout_key_rotation_days: z.number().int().min(1).max(3_650),
  checkout_terminal_observation_seconds: z.number().int().min(60).max(604_800),
}).strict();

export const dashboardSectionsSchema = z.object({
  summary_cards: z.boolean(),
  trend: z.boolean(),
  site_overview: z.boolean(),
  work_items: z.boolean(),
  recent_orders: z.boolean(),
}).strict().refine(
  (sections) => hasVisibleDashboardSection(sections),
  "请至少保留一项总览显示模块。",
);

export function checkoutOptionalTextSchema(maxLength = CHECKOUT_TEXT_MAX_LENGTH) {
  return z
    .string()
    .transform((value) => {
      const trimmed = value.trim();
      return trimmed === "" ? null : trimmed;
    })
    .refine(
      (value) => value === null || Array.from(value).length <= maxLength,
      `最多可填写 ${maxLength} 个字符`,
    )
    .refine(
      (value) => value === null || CHECKOUT_TEXT_PATTERN.test(value),
      "内容不能包含控制字符",
    )
    .nullable();
}

export const displaySettingsInputSchema = z.object({
  checkout_help_url: z.string().refine(value => checkoutHelpUrl(value) !== null, "请填写有效的 HTTPS 公网帮助链接（最多 2048 字节）").nullable().optional(),
  system_name: z.string().trim().min(1).max(40).regex(/^[^\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+$/u, "名称不能包含控制字符").optional(),
  revision: z.number().int().nonnegative(),
  checkout_show_product_name: z.boolean(),
  checkout_not_found_detail: checkoutOptionalTextSchema().optional(),
  dashboard_chart_type: z.enum(["AREA", "BAR", "LINE"]),
  dashboard_sections: dashboardSectionsSchema.optional(),
  dashboard_work_items_layout: z.enum(DASHBOARD_WORK_ITEMS_LAYOUTS).optional(),
}).strict();

export const backupSettingsInputSchema = z.object({
  revision: z.number().int().nonnegative(),
  interval_seconds: z.number().int().min(3_600).max(7 * 24 * 60 * 60),
  keep_count: z.number().int().min(1).max(365),
}).strict();

export type CollectionSettingsInput = z.infer<typeof collectionSettingsInputSchema>;
export type ProviderSettingsInput = z.input<typeof providerSettingsInputSchema>;
export type WebhookSettingsInput = z.infer<typeof webhookSettingsInputSchema>;
export type AdvancedSettingsInput = z.infer<typeof advancedSettingsInputSchema>;
export type BackupSettingsInput = z.infer<typeof backupSettingsInputSchema>;
export type DisplaySettingsInput = z.infer<typeof displaySettingsInputSchema>;
export const instanceDisplayInputSchema = displaySettingsInputSchema.pick({
  revision: true,
  system_name: true,
  checkout_not_found_detail: true,
  dashboard_chart_type: true,
  dashboard_sections: true,
  dashboard_work_items_layout: true,
}).strict();
export type InstanceDisplayInput = z.infer<typeof instanceDisplayInputSchema>;

export function providerEndpoint(environment: ProviderEnvironment): ProviderSettings["endpoint"] {
  return environment === "PRODUCTION"
    ? PRODUCTION_PROVIDER_ENDPOINT
    : SANDBOX_PROVIDER_ENDPOINT;
}

export function parseProviderKeys(input: {
  readonly environment: ProviderEnvironment;
  readonly appId: string;
  readonly privateKey: string;
  readonly publicKey: string;
  readonly timeoutMilliseconds: number;
  readonly scanIntervalMilliseconds: number;
  readonly activeScanIntervalMilliseconds: number;
  readonly minimumScanIntervalMilliseconds?: number;
  readonly safetyLagMilliseconds: number;
  readonly maximumSuccessAgeMilliseconds: number;
}): ProviderSettings {
  const applicationKey = parseProviderApplicationPrivateKey(input.privateKey);
  const privateKeyPem = applicationKey.privateKeyPem;
  const { publicKeyPem, publicKey } = parsePlatformPublicKey(input.publicKey);
  const privateKey = applicationKey.privateKey;
  const applicationKeyFingerprint = applicationKey.fingerprint;
  const platformKeyFingerprint = publicKeyFingerprint(publicKey);
  if (applicationKeyFingerprint === platformKeyFingerprint) {
    throw new SettingsFieldError("platform_public_key", "这是应用公钥，请改填支付宝平台提供的支付宝公钥。", "platform public key cannot be the application's public key");
  }
  return Object.freeze({
    environment: input.environment,
    endpoint: providerEndpoint(input.environment),
    appId: input.appId,
    privateKey,
    publicKey,
    privateKeyPem,
    publicKeyPem,
    applicationKeyFingerprint,
    platformKeyFingerprint,
    timeoutMilliseconds: input.timeoutMilliseconds,
    scanIntervalMilliseconds: input.scanIntervalMilliseconds,
    activeScanIntervalMilliseconds: input.activeScanIntervalMilliseconds,
    minimumScanIntervalMilliseconds: input.minimumScanIntervalMilliseconds ?? input.activeScanIntervalMilliseconds,
    safetyLagMilliseconds: input.safetyLagMilliseconds,
    maximumSuccessAgeMilliseconds: input.maximumSuccessAgeMilliseconds,
  });
}

export function generateProviderApplicationKey(): Promise<ProviderApplicationKeyMaterial> {
  return new Promise((resolve, reject) => {
    generateKeyPair(
      "rsa",
      { modulusLength: 2_048, publicExponent: 0x1_0001 },
      (error, publicKey, privateKey) => {
        if (error) {
          reject(error);
          return;
        }
        try {
          const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
          const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
          resolve(providerApplicationKeyMaterial(privateKeyPem, publicKeyPem, privateKey));
        } catch (conversionError) {
          reject(conversionError);
        }
      },
    );
  });
}

export function parseProviderApplicationPrivateKey(value: string): ProviderApplicationKeyMaterial {
  let privateKeyPem: string;
  let privateKey: KeyObject;
  try {
    privateKeyPem = normalizeProviderKey(value, "private");
    privateKey = parseRsaKey(privateKeyPem, "private");
  } catch (error) {
    throw new SettingsFieldError("private_key", "应用私钥格式不正确，请粘贴完整的 RSA 私钥（至少 2048 位）。", error instanceof Error ? error.message : undefined, { cause: error });
  }
  const publicKey = createPublicKey(privateKey);
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  return providerApplicationKeyMaterial(privateKeyPem, publicKeyPem, privateKey);
}

export function parsePlatformPublicKey(value: string): { publicKeyPem: string; publicKey: KeyObject } {
  try {
    const publicKeyPem = normalizeProviderKey(value, "public");
    return { publicKeyPem, publicKey: parseRsaKey(publicKeyPem, "public") };
  } catch (error) {
    throw new SettingsFieldError("platform_public_key", "支付宝公钥格式不正确，请粘贴支付宝平台提供的完整 RSA 公钥（至少 2048 位），不要填写应用公钥或私钥。", error instanceof Error ? error.message : undefined, { cause: error });
  }
}

export function parseWebhookOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new RangeError("notification origin must be an absolute URL");
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== "" ||
    !isValidWebhookDnsHostname(url.hostname) ||
    url.port !== ""
  ) {
    throw new RangeError("notification origin must be a public HTTPS origin without a port");
  }
  return url.origin;
}

export function isCanonicalSecret(value: string): boolean {
  if (!/^[A-Za-z0-9_-]{43}$/.test(value)) return false;
  const decoded = Buffer.from(value, "base64url");
  return decoded.byteLength === 32 && decoded.toString("base64url") === value;
}

export function fingerprintSecret(secret: string, purpose: string): string {
  return createHash("sha256")
    .update(`perpay:${purpose}:v1\0`, "utf8")
    .update(Buffer.from(secret, "base64url"))
    .digest("hex");
}

function parseRsaKey(value: string, kind: "private" | "public"): KeyObject {
  let key: KeyObject;
  try {
    key = kind === "private" ? createPrivateKey(value) : createPublicKey(value);
  } catch (error) {
    throw new RangeError(`provider ${kind} key is not a valid RSA key`, { cause: error });
  }
  if (key.type !== kind || key.asymmetricKeyType !== "rsa") {
    throw new RangeError(`provider ${kind} key must be an RSA ${kind} key`);
  }
  const modulusLength = key.asymmetricKeyDetails?.modulusLength;
  if (modulusLength === undefined || modulusLength < 2_048) {
    throw new RangeError(`provider ${kind} key must use at least 2048-bit RSA`);
  }
  return key;
}

function normalizeProviderKey(value: string, kind: "private" | "public"): string {
  const trimmed = value.trim();
  if (kind === "public" && /-----BEGIN (?:RSA )?PRIVATE KEY-----/.test(trimmed)) {
    throw new RangeError("platform public key cannot contain a private key");
  }
  if (trimmed.includes("-----BEGIN")) return trimmed;
  if (!/^[A-Za-z0-9+/=\r\n]+$/.test(trimmed)) {
    throw new RangeError(`provider ${kind} key format is invalid`);
  }
  const body = trimmed.replace(/\s+/g, "");
  const lines = body.match(/.{1,64}/g)?.join("\n") ?? "";
  const label = kind === "private" ? "PRIVATE KEY" : "PUBLIC KEY";
  return `-----BEGIN ${label}-----\n${lines}\n-----END ${label}-----`;
}

export function publicKeyFingerprint(key: KeyObject): string {
  return createHash("sha256")
    .update(key.export({ type: "spki", format: "der" }))
    .digest("hex");
}

function providerApplicationKeyMaterial(
  privateKeyPem: string,
  publicKeyPem: string,
  parsedPrivateKey?: KeyObject,
): ProviderApplicationKeyMaterial {
  const privateKey = parsedPrivateKey ?? parseRsaKey(privateKeyPem, "private");
  const publicKey = createPublicKey(publicKeyPem);
  if (publicKey.asymmetricKeyType !== "rsa") {
    throw new RangeError("provider application public key must be an RSA public key");
  }
  return Object.freeze({
    privateKey,
    privateKeyPem,
    publicKeyPem,
    uploadPublicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    fingerprint: publicKeyFingerprint(publicKey),
  });
}
