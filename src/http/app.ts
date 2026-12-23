import { assertSiteOrder, assertSiteResource, assertSiteLedger, SITE_ADMIN_ROUTES } from "../sites/admin-scope.ts";
import { AlipayAccountError, alipayAccountIdSchema, createAlipayAccountInputSchema, updateAlipayAccountInputSchema, type AlipayAccountView } from "../alipay-accounts/model.ts";
import type { AlipayAccountService } from "../alipay-accounts/service.ts";
import { siteOverview, warmSiteOverviewIndexes } from "./site-overview.ts";
import { instanceDisplayInputSchema, isProductionProvider } from "../settings/model.ts";
import { SiteError, type SiteStore } from "../sites/store.ts";
import { registerEpayRoutes } from "../epay/http.ts";
import { EpayProtocolError } from "../epay/protocol.ts";
import { Readable } from "node:stream";
import type { MaintenanceController } from "../maintenance/controller.ts";
import { MaintenanceError, maintenanceRequestSchema } from "../maintenance/model.ts";
import { EpayError, hasEpaySchema, readEpayOrder } from "../epay/store.ts";
import {
  canonicalSiteFilterScope,
  changeSiteClientIdInputSchema,
  createSiteInputSchema,
  normalizeSiteClientIds,
  parseSiteClientIdFilter,
  siteClientIdSchema,
  updateSiteDefaultsInputSchema,
  updateSiteInputSchema,
  type SiteSnapshot,
} from "../sites/model.ts";
import { collectionPolicyInputSchema } from "../settings/collection-policy.ts";
import { readLedgerFailureDiagnostic, type LedgerDiagnostics } from "../ledger/diagnostics.ts";
import { HealthProbeCache } from "../infrastructure/health-probe-cache.ts";
import type { CheckoutVerification } from "../shared/checkout-verification.ts";
import type { LedgerManualScanRequest, LedgerManualScanStatus } from "../runtime/ledger-manual-scan.ts";
import { adminAccessInputSchema, readAdminAccess, createAdminAccessPolicy } from "../settings/admin-access.ts";
import { exportOrders, orderExportSchema } from "./order-export.ts";
import { adminOrderIdentities, type OrderIdentitySummary } from "./admin-order-summary.ts";
import { loadReconciliationIssueContexts, reconciliationIssueContext, type ReconciliationIssueContext } from "./reconciliation-issue-context.ts";
import { adminOrderNotificationSummaries, latestOrderNotification } from "./admin-order-notification-summary.ts";
import { readManualCandidateQuery } from "./manual-candidates.ts";
import { manualLedgerBlocked } from "../reconciliation/manual-eligibility.ts";
import type { ManualRecommendation } from "../reconciliation/manual-candidates.ts";
import { MATCH_SORT_FIELDS, CONFLICT_SORT_FIELDS, EXCEPTION_SORT_FIELDS, WORK_ITEM_SORT_FIELDS, type MatchSort, type ConflictSort, type ExceptionSort, type WorkItemSort } from "../shared/list-query.ts";
import { SearchBusyError } from "../database/search.ts";
import { ListQueryError, readListQuery, ORDER_SORT_FIELDS, DELIVERY_SORT_FIELDS, type ListQuery, type OrderSort, type DeliverySort } from "../shared/list-query.ts";
import { encodeListCursor, decodeListCursor } from "./list-cursor.ts";
import { readAdminLedgerPage, readAdminLedgerDetail } from "../ledger/admin-query.ts";
import { adminLedgerEntryAccount, adminLedgerEntryEnvironment, readAdminLedgerPageQuery, encodeAdminLedgerCursor } from "./admin-ledger-query.ts";
import { randomBytes, randomUUID } from "node:crypto";

import type { HttpBindings } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";

import type { BackupHealth } from "../backup/runner.ts";
import { BackupDownloadError, createBackupCatalogProvider, openBackupDownload } from "../backup/catalog.ts";
import type { AppConfig } from "../config.ts";
import { DatabaseLeaseUnavailable, type AppDatabase } from "../database/database.ts";
import { IdentityError, IdentityService, MIN_ADMIN_PASSWORD_CHARACTERS, type AuthenticatedSession } from "../identity/service.ts";
import { SetupToken } from "../identity/setup-token.ts";
import {
  LedgerConflictError,
  type LedgerConflict,
  type LedgerConflictCursor,
  type LedgerConflictDetail,
  type LedgerConflictOperation,
  type LedgerConflictStatus,
  type LedgerConflictSummary,
  type LedgerEntry,
  type LedgerSchedulerHealth,
  type LedgerStore,
} from "../ledger/index.ts";
import {
  ForwardedAddressError,
  resolveForwardedClientAddress,
  type TrustedProxyPolicy,
} from "../infrastructure/network/trusted-proxy.ts";
import {
  ALIPAY_CHANNEL,
  checkoutStatusSchema,
  createOrderRequestSchema,
  merchantOrderNumberSchema,
  paymentStatusSchema,
  type AdminOrderCursor,
  type AdminOrderDetailProjection,
  type AdminOrderFilters,
  type AdminOrderSummaryProjection,
  type OrderProjection,
  type PublicCheckoutProjection,
} from "../orders/model.ts";
import { digestCheckoutToken, isCanonicalCheckoutToken } from "../orders/checkout-token.ts";
import { OrderError, type OrderErrorCode, type OrderService } from "../orders/service.ts";
import {
  financialDecisionRequestSchema,
  manualSettlementRequestSchema,
  ReconciliationError,
  type FinancialDecisionResult,
  type FinancialException,
  type FinancialExceptionCursor,
  type FinancialExceptionSummary,
  type MatchCandidate,
  type PaymentMatch,
  type PaymentMatchDetail,
  type PaymentMatchHistoryCursor,
  type PaymentMatchStatus,
  type ReconciliationLedgerProjection,
  type ReconciliationOrderProjection,
  type ReconciliationErrorCode,
  type ReconciliationSchedulerHealth,
  type ReconciliationStore,
} from "../reconciliation/index.ts";
import {
  webhookBatchRedeliverRequestSchema,
  webhookBatchRetryRequestSchema,
  webhookReplayRequestSchema,
  webhookRetryRequestSchema,
  WebhookStoreError,
  type WebhookAttempt,
  type WebhookBatchRedeliverResult,
  type WebhookBatchRetryResult,
  type WebhookDelivery,
  type WebhookDeliveryCursor,
  type WebhookDeliveryDetail,
  type WebhookDeliveryStatus,
  type WebhookDeliverySummary,
  type WebhookEvent,
  type WebhookSchedulerHealth,
  type WebhookStore,
} from "../notifications/index.ts";
import type { SiteRetryWebhookInput, WebhookDiagnosticInput, WebhookDiagnostic } from "../notifications/site-processor.ts";
import { WebhookTargetError } from "../notifications/model.ts";
import type { SiteBatchRetryWebhookInput } from "../runtime/controller.ts";
import { eventListQuery, NativeCursorError, nativeEvent, nativeEvents, nativeOrder, nativeOrderId, nativeOrders, orderListQuery } from "../orders/native.ts";
import {
  ApiSignatureError,
  validateApiHeaderFormat,
  validateApiRequestTarget,
  verifyApiRequestSignature,
  type ApiRequestAuthentication,
} from "../security/api-signature.ts";
import type {
  PaymentRuntimeStatus,
  RevisionedLedgerHealth,
  RevisionedReconciliationHealth,
} from "../runtime/index.ts";
import {
  advancedSettingsInputSchema,
  backupSettingsInputSchema,
  regenerateProviderApplicationKeySchema,
  activateProviderApplicationKeySchema,
  applicationKeyChangeActionSchema,
  RuntimeSettingsService,
  SettingsError,
} from "../settings/index.ts";
import { SettingsFieldError } from "../settings/validation.ts";
import { APP_VERSION } from "../version.ts";
import {
  OfficialUpdateChecker,
  UpdateCheckUnavailable,
  type OfficialUpdateChannel,
  type OfficialUpdateResult,
} from "../update/checker.ts";
import { PublicCheckoutRateLimiter } from "./public-checkout-rate-limit.ts";
import { parseStrictJson, StrictJsonError } from "./strict-json.ts";
import {
  type CheckoutPageInitialError,
  isCheckoutFrontendReady,
  renderCheckoutPage,
  renderCheckoutPreviewShell,
  renderCheckoutRejection,
} from "./web/checkout.ts";
import {
  CheckoutThemeError,
  CheckoutThemeStore,
  checkoutAssetKindSchema,
  checkoutAssetOwnerIdSchema,
  checkoutAssetOwnerTypeSchema,
  checkoutThemeIdSchema,
  createCheckoutThemeInputSchema,
  deleteCheckoutThemeInputSchema,
  syncCheckoutThemeInputSchema,
  updateCheckoutThemeInputSchema,
} from "../checkout-themes/index.ts";
import { CHECKOUT_ASSET_RULES, isCheckoutAssetKind, isCheckoutAssetVersion } from "../shared/checkout-asset.ts";
import { CollectionCodeRenderError, CollectionCodeSvgCache } from "./web/collection-code.ts";
import { WEB_ASSET_PATHS, WEB_ASSET_URLS, webAsset } from "./web/assets.ts";
import { webAssetResponse } from "./web/asset-response.ts";
import { loadAdminFrontend } from "./web/admin.ts";
import { type HttpErrorCode } from "./error-codes.ts";
import { systemAnalytics, warmSystemAnalyticsIndexes } from "./system-analytics.ts";
import { AdminOperationError } from "../database/admin-operation-store.ts";
import { adminCloseOrderRequestSchema } from "../database/order-store.ts";
import { adminRefundMarks, adminRefundMarkHistory, reviewedRefundMarkRequestSchema, setAdminRefundMark } from "../database/admin-refund-mark-store.ts";
import type { ActivityRecorder } from "../audit/activity.ts";
import { auditSiteContext, currentAuditContext } from "../audit/context.ts";
import { appendAuditEvent } from "../database/identity-store.ts";
import { AdminTokens, adminScopeFor, createAdminTokenSchema, type AdminPrincipal } from "../identity/admin-tokens.ts";
import { adminTools } from "../mcp/admin.ts";
import { decodeRpc, dispatchRpc, MAX_RPC_BYTES, parseFailure } from "../mcp/protocol.ts";
import { integrationGuide, integrationIndex } from "../mcp/integration-guide.ts";
import { auditExportSchema } from "../audit/query.ts";
import { mountAuditRoutes } from "./audit-routes.ts";
import { httpActivityMiddleware } from "./activity-middleware.ts";
import {
  ADMIN_WORK_ITEM_TYPES,
  ADMIN_WORK_ITEM_VISIBILITIES,
  adminWorkItemPage, adminWorkItemSummary, adminActiveIgnoredWorkItemIds, adminIgnoredWorkItemIds,
  warmWorkItemsIndex,
  searchAdminWorkItems,
  ignoreAllAdminWorkItems, ignoreAllWorkItemsSchema,
  ignoreSelectedAdminWorkItems, ignoreSelectedWorkItemsSchema,
  restoreAdminWorkItem, restoreWorkItemSchema,
  type AdminWorkItemVisibility, type AdminWorkItemKind, type AdminWorkItemSummary,
  type AdminWorkItem,
  type AdminWorkItemCursor,
  type AdminWorkItemType,
} from "./admin-work-items.ts";

const SESSION_COOKIE = "perpay_session";
const SECURE_SESSION_COOKIE = "__Host-perpay_session";
const CSRF_COOKIE = "perpay_csrf";
const SECURE_CSRF_COOKIE = "__Host-perpay_csrf";
const SESSION_COOKIE_MAX_AGE_SECONDS = 12 * 60 * 60;
const MAX_JSON_BODY_BYTES = 16 * 1024;
const MAX_SITE_JSON_BODY_BYTES = 64 * 1024;
const MAX_ALIPAY_ACCOUNT_JSON_BODY_BYTES = 320 * 1024;
const MAX_PASSWORD_BYTES = 1024;
const ORDER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TEST_PAYMENT_MAX_AMOUNT_CENTS = 10_000;
const WEBHOOK_DELIVERY_STATUSES = new Set<WebhookDeliveryStatus>([
  "PENDING",
  "LEASED",
  "RETRY_WAIT",
  "ACKNOWLEDGED",
  "DEAD_LETTER",
]);
const PAYMENT_MATCH_STATUSES = new Set<PaymentMatchStatus>([
  "SETTLED",
  "REVERSED",
]);
const LEDGER_CONFLICT_STATUSES = new Set<LedgerConflictStatus>([
  "OPEN",
  "RESOLVED",
  "IGNORED",
]);

export type AppEnvironment = {
  Bindings: Partial<HttpBindings>;
  Variables: {
    adminSiteId: string | undefined;
    requestId: string;
    adminSession: AuthenticatedSession;
    adminToken: (AdminPrincipal & { active: () => boolean }) | undefined;
    apiRawBody: Buffer;
    apiClientId: string;
    cspNonce: string;
  };
};

const passwordValueSchema = z.string().min(1).refine(
  (value) => Buffer.byteLength(value, "utf8") <= MAX_PASSWORD_BYTES,
  { message: `must contain at most ${MAX_PASSWORD_BYTES} UTF-8 bytes` },
);
const newPasswordValueSchema = z.string().refine(
  (value) => value.isWellFormed(),
  { message: "must contain only Unicode scalar values" },
).refine(
  (value) => Array.from(value).length >= MIN_ADMIN_PASSWORD_CHARACTERS,
  { message: `must contain at least ${MIN_ADMIN_PASSWORD_CHARACTERS} Unicode characters` },
).refine(
  (value) => Buffer.byteLength(value, "utf8") <= MAX_PASSWORD_BYTES,
  { message: `must contain at most ${MAX_PASSWORD_BYTES} UTF-8 bytes` },
);

const loginSchema = z.object({ password: passwordValueSchema, remember_me: z.boolean().optional() }).strict();
const setupSchema = z.object({
  password: newPasswordValueSchema,
  setup_token: z.string().min(1).max(256).optional(),
}).strict();
const tokenProtectedSetupSchema = setupSchema.required({ setup_token: true });
const settingsRevisionSchema = z.object({ revision: z.number().int().nonnegative() }).strict();
const emptyObjectSchema = z.object({}).strict();
const sessionIdSchema = z.uuid();

const testPaymentRequestSchema = z.object({
  api_client_id: siteClientIdSchema.optional(),
  test_payment_id: z.string().regex(ORDER_ID_PATTERN),
  amount_cents: z.number().int().min(1).max(TEST_PAYMENT_MAX_AMOUNT_CENTS),
}).strict();
const changePasswordSchema = z.object({
  current_password: passwordValueSchema,
  new_password: newPasswordValueSchema,
}).strict();
const ledgerConflictResolutionSchema = z.object({
  conflict_operation_id: z.string().regex(ORDER_ID_PATTERN),
  action: z.enum(["KEEP_EXISTING", "ACKNOWLEDGE_ISOLATED"]),
  reason: z.string().min(1).max(512).refine(
    (value) => value === value.trim() && !/\p{Cc}/u.test(value),
    { message: "must not contain surrounding whitespace or control characters" },
  ).refine(
    (value) => Buffer.byteLength(value, "utf8") <= 2_048,
    { message: "must contain at most 2048 UTF-8 bytes" },
  ),
}).strict();

export interface AppDependencies {
  readonly maintenance?: MaintenanceController | undefined;
  readonly activity?: ActivityRecorder | undefined;
  readonly alipayAccounts?: AlipayAccountService | undefined;
  readonly accountHealth?: ((accountId: string) => { state: string; lastSuccessAt: number | null; lastErrorCode: string | null; collectionReady: boolean }) | undefined;
  readonly accountHealthMap?: (() => ReadonlyMap<string, { state: string; lastSuccessAt: number | null; lastErrorCode: string | null; collectionReady: boolean }>) | undefined;
  readonly sites?: SiteStore | undefined;
  readonly checkoutThemes?: CheckoutThemeStore | undefined;
  readonly config: AppConfig;
  readonly database: AppDatabase;
  readonly identity: IdentityService;
  /** Delivers the first-run capability to the startup log, never to an HTTP response. */
  readonly onSetupToken?: ((token: string) => void) | undefined;
  readonly settings?: RuntimeSettingsService | undefined;
  readonly runtimeStatus?: (() => PaymentRuntimeStatus) | undefined;
  readonly orders: OrderService;
  readonly startedAt: Date;
  readonly clock?: (() => number) | undefined;
  readonly apiClock?: (() => number) | undefined;
  readonly demoMode?: boolean;
  readonly updateChecker?: {
    check(channel?: OfficialUpdateChannel, options?: { refresh?: boolean }): Promise<OfficialUpdateResult>;
  } | undefined;
  readonly backupHealth?:
    | ((() => BackupHealth | PromiseLike<BackupHealth>) & { readonly invalidate?: () => void })
    | undefined;
  readonly ledger?: LedgerStore | undefined;
  readonly ledgerNextRunAt?: (() => number | null) | undefined;
  readonly ledgerManualScan?: ((accountId?: string) => LedgerManualScanStatus) | undefined;
  readonly requestLedgerScan?: ((accountId?: string) => LedgerManualScanRequest) | undefined;
  readonly ledgerHealth?: (() => LedgerSchedulerHealth & {
    readonly enabled: boolean;
    readonly paymentRevision?: number | null;
  }) | undefined;
  readonly reconciliation?: ReconciliationStore | undefined;
  readonly reconciliationHealth?: (
    () => ReconciliationSchedulerHealth & {
      readonly enabled: boolean;
      readonly paymentRevision?: number | null;
    }
  ) | undefined;
  readonly webhookStore?: WebhookStore | undefined;
  readonly webhookHealth?: (() => WebhookSchedulerHealth) | undefined;
  readonly onWebhookAvailable?: (() => void | Promise<void>) | undefined;
  readonly testSiteWebhook?: ((input: WebhookDiagnosticInput) => Promise<WebhookDiagnostic>) | undefined;
  readonly retryWebhookDelivery?: ((input: SiteRetryWebhookInput) => WebhookDelivery) | undefined;
  readonly retryWebhookDeliveriesBatch?: ((input: SiteBatchRetryWebhookInput) => WebhookBatchRetryResult) | undefined;
  readonly checkoutVerification?: ((orderId: string) => CheckoutVerification | undefined) | undefined;
  readonly requestCheckoutVerification?: ((orderId: string) => CheckoutVerification | undefined) | undefined;
  readonly onOrderAvailable?: ((orderId: string) => void) | undefined;
}

const disabledLedgerHealth = Object.freeze({
  enabled: false,
  paymentRevision: null,
  state: "idle" as const,
  inFlight: false,
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastErrorCode: null,
  consecutiveFailures: 0,
});

// Static build assets are shared across app instances and in-process restores.
const adminFrontend = loadAdminFrontend();

const disabledReconciliationHealth = Object.freeze({
  enabled: false,
  paymentRevision: null,
  state: "idle" as const,
  inFlight: false,
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastErrorCode: null,
  consecutiveFailures: 0,
  pendingOrders: 0,
  continuationPending: false,
});

const disabledWebhookHealth: WebhookSchedulerHealth = Object.freeze({
  enabled: false,
  state: "idle" as const,
  inFlight: false,
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastErrorCode: null,
  consecutiveFailures: 0,
  pendingDeliveries: 0,
  deadLetters: 0,
});

const disabledBackupHealth = Object.freeze({
  enabled: false,
  ok: true,
  status: "disabled" as const,
  last_attempt_at: null,
  last_success_at: null,
  last_error_at: null,
  last_error_stage: null,
  backup_name: null,
  backup_sha256: null,
  backup_size_bytes: null,
  content_verified_at: null,
  instance_id: null,
  schema_version: null,
  interval_milliseconds: null,
  keep_count: null,
  retained_count: null,
  maximum_age_milliseconds: null,
  backup_required: false,
  backup_in_progress: false,
  backup_available: false,
  recovery_required: false,
  clock_moved_backwards: false,
  configuration_mismatch: false,
  instance_matches: null,
});

export function createApp(dependencies: AppDependencies): Hono<AppEnvironment> {
  const sites = dependencies.sites ?? dependencies.settings?.siteStore();
  if (sites && !dependencies.sites) dependencies = { ...dependencies, sites };
  const alipayAccounts = dependencies.alipayAccounts ?? dependencies.settings?.accountService();
  if (alipayAccounts && !dependencies.alipayAccounts) dependencies = { ...dependencies, alipayAccounts };
  const app = new Hono<AppEnvironment>();
  const setupToken = dependencies.config.setupTokenEnabled && !dependencies.identity.isInitialized()
    ? new SetupToken(dependencies.onSetupToken)
    : null;
  const publicCheckoutBudget = new PublicCheckoutRateLimiter();
  const admitCheckout = publicCheckoutBudget.createAdmissionQueue();
  const admitEpay = publicCheckoutBudget.createAdmissionQueue();
  const admitManualCheck = new PublicCheckoutRateLimiter({
    sourceBurst: 5, sourceRequestsPerSecond: 1, globalBurst: 30, globalRequestsPerSecond: 10,
  }).createAdmissionQueue();
  const cspReportBudget = new PublicCheckoutRateLimiter({sourceBurst:10,sourceRequestsPerSecond:2,globalBurst:60,globalRequestsPerSecond:20});
  const apiPreAuthBudget = new PublicCheckoutRateLimiter({
    sourceBurst: 120,
    sourceRequestsPerSecond: 30,
    disableGlobalLimit: true,
  });
  const admitApiClient = new PublicCheckoutRateLimiter({
    sourceBurst: 120,
    sourceRequestsPerSecond: 30,
    globalBurst: 600,
    globalRequestsPerSecond: 150,
  }).createAdmissionQueue();
  const collectionCodeCache = new CollectionCodeSvgCache();
  const checkoutThemes = dependencies.checkoutThemes ?? new CheckoutThemeStore(dependencies.database);
  const adminSession = requireAdminSession(dependencies.identity, dependencies.config.secureCookies);
  const adminTokens = new AdminTokens(dependencies.database, dependencies.clock);
  const tokenBudget = new PublicCheckoutRateLimiter({
    sourceBurst: 60, sourceRequestsPerSecond: 10, globalBurst: 300, globalRequestsPerSecond: 80,
  });
  const probeOperations = new HealthProbeCache<OperationalSummaries>();
  const updateChecker = dependencies.updateChecker ?? new OfficialUpdateChecker();
  const backupCatalog = createBackupCatalogProvider(dependencies.config.backupDir, dependencies.database.instanceId());

  app.use("*", async (context, next) => {
    const supplied = context.req.header("x-request-id");
    const requestId = supplied && /^[A-Za-z0-9._-]{1,128}$/.test(supplied) ? supplied : randomUUID();
    context.set("requestId", requestId);
    context.header("x-request-id", requestId);
    context.header("x-content-type-options", "nosniff");
    context.header("x-frame-options", "DENY");
    context.header("referrer-policy", "no-referrer");
    context.header("cache-control", "no-store");
    const isMachineApi = context.req.path.startsWith("/api/v2/");
    if (!isMachineApi) {
      const cspNonce = randomBytes(18).toString("base64");
      context.set("cspNonce", cspNonce);
      context.header("permissions-policy", "camera=(), microphone=(), geolocation=(), payment=()");
      context.header("cross-origin-resource-policy", "same-origin");
      context.header("cross-origin-opener-policy", "same-origin");
      context.header("reporting-endpoints", 'csp-endpoint="/api/public/v1/csp-report"');
      context.header(
        "content-security-policy",
        `default-src 'none'; script-src 'nonce-${cspNonce}' 'strict-dynamic' 'report-sample'; style-src-elem 'self' 'nonce-${cspNonce}'; ` +
          "style-src-attr 'none'; connect-src 'self'; " +
          "img-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'; " +
          "base-uri 'none'; form-action 'self'; worker-src 'none'; report-to csp-endpoint",
      );
      context.header(
        "content-security-policy-report-only",
        "require-trusted-types-for 'script'; report-to csp-endpoint",
      );
    }
    if (dependencies.config.secureCookies) {
      context.header("strict-transport-security", "max-age=31536000; includeSubDomains");
    }
    await next();
  });

  app.post("/api/public/v1/csp-report", async (context) => {
    const sourceAddress = remoteAddress(context, dependencies.config.trustedProxy);
    if (!cspReportBudget.take(sourceAddress)) {
      return context.body(null, 429);
    }
    await readBodyLimited(context, 16 * 1024).catch(() => undefined);
    return context.body(null, 204);
  });

  app.use("*", async (context, next) => {
    const maintenance = dependencies.maintenance;
    if (maintenance?.paused) {
      const response = maintenance.pausedResponse(
        context.req.raw,
        () => remoteAddress(context, dependencies.config.trustedProxy),
        dependencies.config.secureCookies,
        adminFrontend,
        context.get("cspNonce"),
      );
      if (response) return context.newResponse(response.body, response);
    }
    await next();
  });

  app.use("*", httpActivityMiddleware<AppEnvironment>({
    database: dependencies.database, recorder: dependencies.activity, clock: dependencies.clock,
    requestId: context => context.get("requestId"), sourceAddress: context => remoteAddress(context, dependencies.config.trustedProxy),
    isStaticAsset: path => path === "/favicon.ico" || path.startsWith("/admin/assets/") || path.startsWith("/assets/") ||
      adminFrontend?.assets.has(path) === true || WEB_ASSET_PATHS.some(asset => asset === path),
  }));

  app.use("*", async (context, next) => {
    const path = context.req.path;
    const isAdmin = path === "/mcp" || path === "/admin" || path.startsWith("/admin/") ||
      path === "/api/admin" || path.startsWith("/api/admin/");
    if (isAdmin) {
      const access = dependencies.settings
        ? dependencies.settings.adminAccess()
        : dependencies.database.read(readAdminAccess);
      if (access.enabled && !createAdminAccessPolicy(access.cidrs).isTrusted(
        remoteAddress(context, dependencies.config.trustedProxy),
      )) {
        if (path.startsWith("/api/") || path === "/mcp") {
          throw new HttpApiError(403, "admin_ip_not_allowed", "当前 IP 不允许访问管理员面板");
        }
        const auditScope = currentAuditContext();
        if (auditScope) auditScope.errorCode = "admin_ip_not_allowed";
        return context.text("403 — 当前 IP 不允许访问管理员面板。请联系管理员或使用服务器离线恢复命令。", 403);
      }
    }
    const receipt = dependencies.maintenance?.receiptResponse(
      context.req.raw,
      () => remoteAddress(context, dependencies.config.trustedProxy),
      dependencies.config.secureCookies,
    );
    if (receipt) return context.newResponse(receipt.body, receipt);
    await next();
  });

  // Pre-auth Fetch Metadata resource isolation for browser-targeted admin & public checkout APIs.
  // Cross-site merchant/Epay endpoints (/submit.php, /mapi.php, /api.php, /api/pay/*, /api/v2/*)
  // are intentionally excluded. Placed after httpActivityMiddleware and admin IP allowlist so
  // rejections are audited and blocked IPs still receive admin_ip_not_allowed first.
  const enforceFetchMetadata: MiddlewareHandler<AppEnvironment> = async (context, next) => {
    context.header("vary", "Sec-Fetch-Dest, Sec-Fetch-Mode, Sec-Fetch-Site");
    const fetchSite = context.req.header("sec-fetch-site");
    if (fetchSite !== undefined && fetchSite !== "same-origin" && fetchSite !== "none") {
      const mode = context.req.header("sec-fetch-mode");
      const dest = context.req.header("sec-fetch-dest");
      const isCheckoutReturnNav =
        context.req.method === "GET" &&
        mode === "navigate" &&
        dest === "document" &&
        /^\/api\/public\/v1\/checkouts\/[^/]+\/return$/.test(context.req.path);
      if (!isCheckoutReturnNav) {
        throw new HttpApiError(403, "origin_not_allowed", "请求来源不受信任");
      }
    }
    await next();
  };
  app.use("/api/admin/v1/*", enforceFetchMetadata);
  app.use("/mcp", enforceFetchMetadata);
  const bearerAuth: MiddlewareHandler<AppEnvironment> = async (context, next) => {
    const mcp = context.req.path === "/mcp";
    const authorization = context.req.header("authorization");
    if (!mcp && authorization === undefined) return next();
    if (dependencies.demoMode) throw new HttpApiError(403, "demo_read_only", "演示环境不支持管理令牌。");
    if (context.req.header("origin") !== undefined) requireSameOrigin(context, dependencies.config.publicOrigin);
    const ip = remoteAddress(context, dependencies.config.trustedProxy);
    if (!tokenBudget.take(ip)) throw new HttpApiError(429, "api_rate_limited", "管理请求过于频繁，请稍后重试。", 1);
    const principal = adminTokens.authenticate(authorization ?? "", dependencies.identity.sourceHash(ip));
    if (!principal) {
      context.header("www-authenticate", 'Bearer realm="PerPay"');
      throw new HttpApiError(401, "admin_token_invalid", "管理令牌无效或已过期。");
    }
    const auditScope = currentAuditContext();
    if (auditScope) { auditScope.actorType = "ADMIN"; auditScope.actorId = principal.actorId; }
    if (!mcp) {
      const required = adminScopeFor(context.req.method, context.req.path);
      if (!required || !principal.scopes.includes(required)) {
        throw new HttpApiError(403, "admin_token_forbidden", "管理令牌无权执行此操作。");
      }
    }
    context.set("adminToken", { ...principal, active: () => adminTokens.active(principal.tokenId) });
    return next();
  };
  app.use("/api/admin/v1/*", bearerAuth);
  app.use("/mcp", bearerAuth);
  app.use("/api/public/v1/checkouts/*", enforceFetchMetadata);
  if (dependencies.demoMode) {
    const enforceDemoReadOnly: MiddlewareHandler<AppEnvironment> = async (context, next) => {
      if (!["GET", "HEAD", "OPTIONS"].includes(context.req.method)) {
        const path = context.req.path;
        const allowedDemoPost =
          context.req.method === "POST" &&
          (path === "/api/admin/v1/session/login" ||
            path === "/api/admin/v1/session/logout" ||
            path === "/api/admin/v1/audit-events/export" ||
            path === "/api/admin/v1/orders/export" ||
            /^\/api\/admin\/v1\/sites\/[^/]+\/orders\/export$/.test(path));
        if (!allowedDemoPost) {
          throw new HttpApiError(403, "demo_read_only", "当前操作不可用。");
        }
      }
      await next();
    };
    for (const pattern of ["/api/admin/v1/*", "/api/v2/*", "/api/pay/*", "/api/merchant/*", "/submit.php", "/mapi.php", "/api.php"]) {
      app.use(pattern, enforceDemoReadOnly);
    }
  }

  app.get("/llms.txt", context => context.text(integrationIndex));
  app.get("/llms-full.txt", context => context.text(integrationGuide));
  app.get("/mcp", context => {
    context.header("allow", "POST");
    return context.body(null, 405);
  });
  app.post("/mcp", async context => {
    requireJsonContentType(context);
    const bytes = await readBodyLimited(context, MAX_RPC_BYTES);
    const actor = context.get("adminToken");
    if (!actor?.active()) throw new HttpApiError(401, "admin_token_invalid", "管理令牌无效或已过期。");
    const message = decodeRpc(bytes);
    const tools = adminTools(actor.scopes, (path, init) => {
      const headers = new Headers({
        authorization: context.req.header("authorization")!,
        "content-type": "application/json",
        "x-request-id": context.get("requestId"),
      });
      const forwarded = context.req.header("x-forwarded-for");
      if (forwarded) headers.set("x-forwarded-for", forwarded);
      return Promise.resolve(app.fetch(new Request(dependencies.config.publicOrigin + path, {
        ...init, headers, redirect: "error",
      }), context.env));
    });
    const rpc = message
      ? await dispatchRpc(message, tools, context.req.raw.signal, context.req.raw.headers)
      : parseFailure(message === undefined);
    if (!rpc.message) return context.body(null, 202);
    return context.json(rpc.message, rpc.status as 200 | 400 | 404);
  });

  app.get("/healthz", (context) => {
    const database = dependencies.database.probeHealth();
    return context.json({
      status: database.ok ? "healthy" : "unhealthy",
      version: APP_VERSION,
      uptime_seconds: Math.floor(((dependencies.clock?.() ?? Date.now()) - dependencies.startedAt.getTime()) / 1000),
      database,
    }, database.ok ? 200 : 503);
  });

  app.get("/readyz", (context) => {
    const database = dependencies.database.probeHealth();
    if (!database.ok) {
      probeOperations.clear();
      return context.json({ status: "not_ready", code: "system_not_ready" }, 503);
    }
    const runtime = currentRuntimeStatus(dependencies);
    const ledger = currentLedgerHealth(dependencies, runtime);
    const reconciliation = currentReconciliationHealth(dependencies, runtime);
    const webhook = dependencies.webhookHealth?.() ?? disabledWebhookHealth;
    const collection = collectionFreshness(dependencies, runtime, ledger);
    const confirmation = confirmationFreshness(dependencies, runtime, reconciliation);
    const operations = probeOperations.read(JSON.stringify([
      runtime.activeProviderAccountKey, runtime.paymentRevision, runtime.transitioning,
      dependencies.settings?.status().revision ?? null,
    ]), () => operationalSummaries(dependencies, true, false));
    const configured = dependencies.identity.isInitialized() && runtime.configured;
    const ready = configured && !runtime.transitioning &&
      collection.ready && confirmation.ready;
    const degraded = ready && (
      isBackgroundHealthDegraded(ledger, collection.ready) ||
      isBackgroundHealthDegraded(reconciliation) ||
      (webhook.lastErrorCode !== "webhook_delivery_failed" && isBackgroundHealthDegraded(webhook)) ||
      operations.unavailable ||
      (operations.conflicts?.open ?? 0) > 0 ||
      (operations.exceptions?.open ?? 0) > 0
    );
    return context.json(
      {
        status: ready ? (degraded ? "degraded" : "ready") : "not_ready",
        code: ready ? null : !configured ? "system_not_configured" : "reconciliation_not_ready",
      },
      ready ? 200 : 503,
    );
  });

  for (const path of WEB_ASSET_PATHS) {
    app.get(path, (context) => {
      const asset = webAsset(path);
      if (!asset) throw new HttpApiError(404, "asset_not_found", "静态资源不存在");
      const response = webAssetResponse(context.req.raw, asset, "public, max-age=31536000, immutable");
      return context.newResponse(response.body, response);
    });
  }

  app.get("/favicon.ico", (context) => {
    context.header("cache-control", "public, max-age=86400");
    return context.redirect(WEB_ASSET_URLS.defaultFavicon, 302);
  });

  app.get("/", (context) => context.redirect("/admin/", 302));
  const serveAdmin: MiddlewareHandler<AppEnvironment> = async (context) => {
    if (!adminFrontend) {
      return context.text("管理前端尚未构建。请运行 npm run build，或使用 npm run dev:admin 开发入口。", 503);
    }
    const path = context.req.path;
    const asset = adminFrontend.assets.get(path);
    if (asset) {
      const response = webAssetResponse(context.req.raw, asset, path.startsWith("/admin/assets/")
        ? "public, max-age=31536000, immutable"
        : "public, max-age=0, must-revalidate");
      return context.newResponse(response.body, response);
    }
    if (path.startsWith("/admin/assets/") || /\.[^/]+$/.test(path)) {
      throw new HttpApiError(404, "asset_not_found", "静态资源不存在");
    }
    context.header("cache-control", "no-store");
    const cspNonce = context.get("cspNonce");
    context.header(
      "content-security-policy",
      `default-src 'none'; script-src 'nonce-${cspNonce}' 'strict-dynamic' 'report-sample'; style-src-elem 'self' 'nonce-${cspNonce}'; ` +
        "style-src-attr 'none'; connect-src 'self'; " +
        "img-src 'self' blob:; font-src 'self'; frame-src 'self'; object-src 'none'; frame-ancestors 'none'; " +
        "base-uri 'none'; form-action 'self'; worker-src 'none'; report-to csp-endpoint",
    );
    return context.html(adminFrontend.render(dependencies.identity.isInitialized(), publicSystemName(dependencies), dependencies.config.setupTokenEnabled, cspNonce).replace("<html", dependencies.demoMode ? '<html data-perpay-demo="readonly"' : "<html"));
  };
  app.get("/admin", (context) => context.redirect("/admin/" + new URL(context.req.url).search, 308));
  app.get("/admin/checkout-preview", adminSession, (context) => {
    if (!isCheckoutFrontendReady()) {
      return context.text("公开收银台尚未构建，请运行 npm run build:checkout", 503);
    }
    const cspNonce = context.get("cspNonce");
    context.header("cache-control", "no-store");
    context.header("x-frame-options", "SAMEORIGIN");
    context.header(
      "content-security-policy",
      `default-src 'none'; script-src 'nonce-${cspNonce}' 'strict-dynamic' 'report-sample'; style-src-elem 'self' 'nonce-${cspNonce}'; ` +
        "style-src-attr 'none'; connect-src 'self'; " +
        "img-src 'self' blob:; font-src 'self'; object-src 'none'; frame-ancestors 'self'; " +
        "base-uri 'none'; form-action 'self'; worker-src 'none'; report-to csp-endpoint",
    );
    return context.html(renderCheckoutPreviewShell(cspNonce));
  });
  app.get("/admin/*", serveAdmin);

  app.get("/checkout/:token", async (context) => {
    const acceptLanguage = context.req.header("accept-language") ?? null;
    context.header("vary", "Accept-Language");
    const sourceAddress = remoteAddress(context, dependencies.config.trustedProxy);
    if (!await admitCheckout(sourceAddress)) {
      context.header("retry-after", "1");
      const auditScope = currentAuditContext();
      if (auditScope) auditScope.errorCode = "public_checkout_rate_limited";
      return context.html(renderCheckoutRejection(429, context.get("cspNonce"), acceptLanguage), 429);
    }
    const token = context.req.param("token");
    if (!isCheckoutFrontendReady()) {
      return context.text("公开收银台尚未构建，请运行 npm run build:checkout", 503);
    }
    if (!isCanonicalCheckoutToken(token)) {
      const auditScope = currentAuditContext();
      if (auditScope) auditScope.errorCode = "checkout_not_found";
      return context.html(renderCheckoutRejection(404, context.get("cspNonce"), acceptLanguage), 404);
    }

    let checkout: PublicCheckoutProjection | null = null;
    let initialError: CheckoutPageInitialError | null = null;
    let status: 200 | 404 | 503 = 200;
    try {
      const snapshot = publicCheckout(dependencies, token);
      checkout = snapshot.checkout;
      if (checkout.paymentInstructions !== null) requirePaymentEntryReady(dependencies, snapshot.alipayAccountId);
    } catch (error) {
      if (error instanceof OrderError) {
        if (error.code === "checkout_not_found") {
          initialError = {
            status: 404,
            code: error.code,
            message: error.message,
            retryAfterSeconds: null,
          };
          status = 404;
        } else if (error.code === "order_clock_unavailable") {
          initialError = {
            status: 503,
            code: error.code,
            message: error.message,
            retryAfterSeconds: error.retryAfterSeconds ?? null,
          };
          status = 503;
        } else {
          throw error;
        }
      } else if (error instanceof HttpApiError && error.status === 503) {
        initialError = {
          status: 503,
          code: error.code,
          message: error.message,
          retryAfterSeconds: error.retryAfterSeconds ?? null,
        };
        status = 503;
      } else {
        throw error;
      }
    }
    if (initialError) { const auditScope = currentAuditContext(); if (auditScope) auditScope.errorCode = initialError.code; }
    if (status === 200) context.header("cache-control", "private, no-cache");
    if (status === 503 && initialError?.retryAfterSeconds != null) {
      context.header("retry-after", String(initialError.retryAfterSeconds));
    }
    return context.html(renderCheckoutPage({
        serverTime: dependencies.clock?.() ?? Date.now(),
        demoMode: dependencies.demoMode ?? false,
        acceptLanguage,
        systemName: checkout?.display?.name ?? publicSystemName(dependencies),
        helpUrl: checkout?.display ? checkout.display.help_url : publicCheckoutHelp(),
        notFoundDetail: publicCheckoutNotFoundDetail(dependencies),
      checkoutToken: token,
      internalReturnUrl: new URL(
        `/api/public/v1/checkouts/${encodeURIComponent(token)}/return`,
        dependencies.config.publicOrigin,
      ).href,
      checkout,
      showProductName: checkout?.display?.show_product_name ?? checkoutProductNameVisible(),
      qrImageUrl: status === 503 || checkout?.paymentInstructions === null || checkout === null
        ? null
        : `/api/public/v1/checkouts/${encodeURIComponent(token)}/qr.svg`,
      initialError,
      cspNonce: context.get("cspNonce"),
    }), status);
  });

  app.get("/api/public/v1/checkouts/:token/qr.svg", async (context) => {
    const sourceAddress = remoteAddress(context, dependencies.config.trustedProxy);
    if (!await admitCheckout(sourceAddress)) {
      throw new HttpApiError(
        429,
        "public_checkout_rate_limited",
        "公开收银台请求过于频繁",
        1,
      );
    }
    const { checkout, alipayAccountId } = publicCheckout(dependencies, context.req.param("token"));
    if (checkout.paymentInstructions === null) {
      throw new HttpApiError(404, "checkout_code_not_found", "收款码不可用");
    }
    requirePaymentEntryReady(dependencies, alipayAccountId);
    let svg: string;
    try {
      svg = collectionCodeCache.render(checkout.paymentInstructions.collectionCodePayload, {
        ...(checkout.display?.qr_dot_style ? { dotStyle: checkout.display.qr_dot_style } : {}),
        ...(checkout.display?.qr_center_badge
          ? { centerBadge: checkout.display.qr_center_badge }
          : {}),
        ...(checkout.display?.qr_fg_color ? { fgColor: checkout.display.qr_fg_color } : {}),
      });
    } catch (error) {
      if (!(error instanceof CollectionCodeRenderError)) throw error;
      throw new HttpApiError(
        503,
        "checkout_code_generation_failed",
        "收款码暂时无法生成",
        5,
      );
    }
    context.header("content-type", "image/svg+xml; charset=utf-8");
    context.header("content-disposition", "inline; filename=perpay-collection-code.svg");
    return context.body(svg);
  });

  app.get("/api/public/v1/checkouts/:token/logo.png", async (context) => {
    const sourceAddress = remoteAddress(context, dependencies.config.trustedProxy);
    if (!await admitCheckout(sourceAddress)) {
      throw new HttpApiError(
        429,
        "public_checkout_rate_limited",
        "公开收银台请求过于频繁",
        1,
      );
    }
    const token = context.req.param("token");
    const logo = dependencies.orders.publicCheckoutLogo(token);
    captureCheckoutAuditContext(dependencies, token);
    if (!logo) {
      throw new HttpApiError(404, "checkout_logo_not_found", "商户 Logo 不存在");
    }
    const requestedVersion = context.req.query("v");
    context.header("content-type", "image/png");
    context.header("x-content-type-options", "nosniff");
    context.header("cross-origin-resource-policy", "same-origin");
    context.header("content-disposition", "inline; filename=checkout-logo.png");
    context.header(
      "cache-control",
      requestedVersion === logo.version
        ? "private, max-age=300"
        : "no-store",
    );
    return context.body(Buffer.from(logo.bytes));
  });

  app.get("/api/public/v1/checkouts/:token/assets/:kind", async (context) => {
    const sourceAddress = remoteAddress(context, dependencies.config.trustedProxy);
    if (!await admitCheckout(sourceAddress)) {
      throw new HttpApiError(
        429,
        "public_checkout_rate_limited",
        "公开收银台请求过于频繁",
        1,
      );
    }
    const rawKind = context.req.param("kind");
    if (!isCheckoutAssetKind(rawKind)) {
      throw new HttpApiError(404, "checkout_asset_not_found", "收银台素材不存在");
    }
    const token = context.req.param("token");
    const asset = dependencies.orders.publicCheckoutAsset(token, rawKind);
    captureCheckoutAuditContext(dependencies, token);
    if (!asset) {
      throw new HttpApiError(404, "checkout_asset_not_found", "收银台素材不存在");
    }
    const requestedVersion = context.req.query("v");
    const ext = asset.mime_type === "image/webp" ? "webp" : "png";
    context.header("content-type", asset.mime_type);
    context.header("x-content-type-options", "nosniff");
    context.header("cross-origin-resource-policy", "same-origin");
    context.header("content-disposition", `inline; filename=checkout-${rawKind}.${ext}`);
    context.header(
      "cache-control",
      requestedVersion === asset.version
        ? "private, max-age=300"
        : "no-store",
    );
    return context.body(Buffer.from(asset.content));
  });

  app.post("/api/admin/v1/setup", async (context) => {
    requireJsonContentType(context);
    requireSameOrigin(context, dependencies.config.publicOrigin);
    if (dependencies.identity.isInitialized()) {
      setupToken?.consume();
      throw new HttpApiError(409, "identity_already_initialized", "管理员身份已经初始化");
    }
    const body = await readJson(context, dependencies.config.setupTokenEnabled ? tokenProtectedSetupSchema : setupSchema, MAX_JSON_BODY_BYTES);
    if (dependencies.config.setupTokenEnabled && !setupToken?.matches(body.setup_token ?? "")) {
      throw new HttpApiError(403, "setup_token_invalid", "初始化口令无效或已失效，请从服务器最新启动日志重新获取。");
    }
    await dependencies.identity.setupAdmin(
      body.password,
      identityContext(context, dependencies.config.trustedProxy),
    );
    setupToken?.consume();
    return context.body(null, 204);
  });

  app.post("/api/admin/v1/session/login", async (context) => {
    requireJsonContentType(context);
    requireSameOrigin(context, dependencies.config.publicOrigin);
    const body = await readJson(context, loginSchema, MAX_JSON_BODY_BYTES);
    const result = await dependencies.identity.login(
      body.password,
      identityContext(context, dependencies.config.trustedProxy),
      { remember: body.remember_me === true },
    );
    const auditScope = currentAuditContext();
    if (auditScope) { auditScope.actorType = "ADMIN"; auditScope.actorId = result.username; }
    setAuthenticationCookies(
      context,
      result.sessionToken,
      result.csrfToken,
      dependencies.config.secureCookies,
      Math.max(1, Math.ceil((result.absoluteExpiresAt - result.createdAt) / 1_000)),
    );
    return context.json({
      data: {
        username: result.username,
        csrf_token: result.csrfToken,
        idle_expires_at: new Date(result.idleExpiresAt).toISOString(),
        absolute_expires_at: new Date(result.absoluteExpiresAt).toISOString(),
      },
    });
  });

  app.get("/api/admin/v1/maintenance/jobs", adminSession, context => {
    if (!dependencies.maintenance) throw new MaintenanceError(503, "maintenance_unavailable", "维护服务尚未启动");
    const state = dependencies.maintenance.state();
    return context.json({ data: { active: state.active, latest: authenticatedJob(state.latest) } });
  });
  app.get("/api/admin/v1/maintenance/jobs/:id", adminSession, context => {
    if (!dependencies.maintenance) throw new MaintenanceError(503, "maintenance_unavailable", "维护服务尚未启动");
    return context.json({ data: authenticatedJob(dependencies.maintenance.get(context.req.param("id"))) });
  });
  app.post("/api/admin/v1/maintenance/jobs", adminSession, async context => {
    requireSameOrigin(context, dependencies.config.publicOrigin);
    requireCsrf(context, dependencies.identity, dependencies.config.secureCookies);
    requireJsonContentType(context);
    const request = await readJson(context, maintenanceRequestSchema, MAX_JSON_BODY_BYTES);
    const session = requireCurrentSession(context, dependencies.identity);
    if (!dependencies.maintenance) throw new MaintenanceError(503, "maintenance_unavailable", "维护服务尚未启动");
    const job = dependencies.maintenance.start(request, { session, address: remoteAddress(context, dependencies.config.trustedProxy) });
    const details = { kind: job.kind };
    recordDeduplicatedAdminAudit(dependencies, context, {
      actorId: session.session.username,
      action: "maintenance.requested",
      subjectType: "maintenance",
      subjectId: job.id,
      dedupeSql: "SELECT 1 FROM (SELECT subject_id FROM audit_events WHERE action = 'maintenance.requested' ORDER BY occurred_at DESC, sequence DESC LIMIT 50) WHERE subject_id = ? LIMIT 1",
      dedupeKey: job.id,
      failureEvent: "maintenance_request_audit_failed",
      details,
    });
    return context.json({ data: job }, 202);
  });

  mountAuditRoutes(app, {
    database: dependencies.database, adminSession, clock: dependencies.clock,
    captureState: () => dependencies.activity?.status(),
    beforeRead: () => {
      dependencies.activity?.flushPending();
    },
    exportGuard: async (context, next) => {
      requireJsonContentType(context);
      requireSameOrigin(context, dependencies.config.publicOrigin);
      requireCsrf(context, dependencies.identity, dependencies.config.secureCookies);
      requireCurrentSession(context, dependencies.identity);
      await next();
    },
    readExportBody: context => readJson(context, auditExportSchema, MAX_JSON_BODY_BYTES),
    onExportGenerated: (context, summary) => {
      const session = requireCurrentSession(context, dependencies.identity);
      dependencies.database.write(connection => appendAuditEvent(connection, {
        occurredAt: dependencies.clock?.() ?? Date.now(), actorType: "ADMIN", actorId: session.session.username,
        action: "audit.export_generated", outcome: "SUCCESS", subjectType: "audit_export",
        requestId: context.get("requestId"), details: { ...summary }, context: { siteId: null, siteName: null },
      }));
    },
  });

  app.get("/api/admin/v1/session", adminSession, (context) => {
    const session = context.get("adminSession");
    return context.json({
      data: {
        username: session.session.username,
        csrf_token_required: true,
        idle_expires_at: new Date(session.session.idleExpiresAt).toISOString(),
        absolute_expires_at: new Date(session.session.absoluteExpiresAt).toISOString(),
      },
    });
  });

  app.get("/api/admin/v1/sessions", adminSession, (context) => {
    const sessions = dependencies.identity.listSessions(context.get("adminSession"));
    return context.json({
      data: sessions.map((session) => ({
        session_id: session.sessionId,
        is_current: session.isCurrent,
        user_agent: session.userAgent,
        ip_address: session.ipAddress,
        auth_method: session.authMethod,
        last_seen_at: new Date(session.lastSeenAt).toISOString(),
        expires_at: new Date(session.expiresAt).toISOString(),
      })),
    });
  });

  app.get("/api/admin/v1/system/status", adminSession, async (context) =>
    context.json({ data: await systemStatus(dependencies, true) }),
  );

  app.get("/api/admin/v1/system/backups", adminSession, async (context) => {
    try {
      return context.json({ data: await backupCatalog() });
    } catch {
      throw new HttpApiError(503, "backup_list_unavailable", "备份文件列表暂时无法读取，请检查备份目录及读取权限后重试。");
    }
  });

  app.get("/api/admin/v1/system/backups/:name/download", adminSession, async (context) => {
    // Hono routes HEAD through GET and discards the response body.
    if (context.req.method === "HEAD") {
      return context.body(null, 405, { allow: "GET" });
    }
    if (dependencies.demoMode) {
      throw new HttpApiError(403, "demo_read_only", "演示模式不支持下载备份文件。");
    }
    const parsedQuery = z
      .object({
        expected_sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
      })
      .strict()
      .safeParse(context.req.query());
    if (!parsedQuery.success) {
      throw new HttpApiError(422, "validation_failed", "备份下载校验参数无效。");
    }
    const session = requireCurrentSession(context, dependencies.identity);
    const file = await openBackupDownload(
      dependencies.config.backupDir,
      context.req.param("name"),
      parsedQuery.data.expected_sha256,
    );
    try {
      dependencies.database.write((connection) =>
        appendAuditEvent(connection, {
          occurredAt: dependencies.clock?.() ?? Date.now(),
          actorType: "ADMIN",
          actorId: session.session.username,
          action: "backup.download_requested",
          outcome: "SUCCESS",
          subjectType: "backup",
          subjectId: file.fileName,
          requestId: context.get("requestId"),
          context: { siteId: null, siteName: null },
          details: {
            backup_name: file.fileName,
            backup_sha256: file.sha256,
            backup_size_bytes: file.sizeBytes,
          },
        }),
      );
      const stream = file.handle.createReadStream({ start: 0, autoClose: true });
      return context.body(Readable.toWeb(stream) as ReadableStream, 200, {
        "content-type": "application/vnd.sqlite3",
        "content-length": String(file.sizeBytes),
        "content-disposition": `attachment; filename="${file.fileName}"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
    } catch (error) {
      await file.handle.close().catch(() => undefined);
      throw error;
    }
  });

  app.post("/api/admin/v1/system/ledger/scan", adminSession, async (context) => {
    requireJsonContentType(context);
    requireSameOrigin(context, dependencies.config.publicOrigin);
    requireCsrf(context, dependencies.identity, dependencies.config.secureCookies);
    const body = await readJson(context, z.object({ alipay_account_id: alipayAccountIdSchema.optional() }).strict(), MAX_JSON_BODY_BYTES);
    if (new URL(context.req.url).searchParams.size !== 0) {
      throw new HttpApiError(422, "validation_failed", "手动查账不接受查询参数");
    }
    if (dependencies.demoMode) throw new HttpApiError(403, "demo_read_only", "当前操作不可用。");
    const scan = body.alipay_account_id ? dependencies.ledgerManualScan?.(body.alipay_account_id) : currentLedgerManualScan(dependencies, dependencies.database.health().ok);
    if (!dependencies.database.health().ok || !scan?.available || !dependencies.requestLedgerScan) {
      throw new HttpApiError(503, "ledger_scan_unavailable", "当前无法发起手动查账，请稍后重试");
    }
    const session = requireCurrentSession(context, dependencies.identity);
    let request: LedgerManualScanRequest;
    try { request = dependencies.requestLedgerScan(body.alipay_account_id); }
    catch { throw new HttpApiError(503, "ledger_scan_unavailable", "当前无法发起手动查账，请稍后重试"); }
    const scanDetails = {
      scan_request_id: request.id,
      status: request.state,
      ...(body.alipay_account_id ? { alipay_account_id: body.alipay_account_id } : {}),
    };
    const scanSubjectType = body.alipay_account_id ? "alipay_account" : "ledger";
    const scanSubjectId = body.alipay_account_id ?? request.id;
    recordDeduplicatedAdminAudit(dependencies, context, {
      actorId: session.session.username,
      action: "ledger.manual_scan_requested",
      subjectType: scanSubjectType,
      subjectId: scanSubjectId,
      dedupeSql: "SELECT 1 FROM (SELECT details_json FROM audit_events WHERE action = 'ledger.manual_scan_requested' ORDER BY occurred_at DESC, sequence DESC LIMIT 50) WHERE json_extract(details_json, '$.scan_request_id') = ? LIMIT 1",
      dedupeKey: request.id,
      failureEvent: "ledger_manual_scan_audit_failed",
      details: scanDetails,
    });
    return context.json({ data: request }, 202);
  });

  app.get("/api/admin/v1/system/update", adminSession, async (context) => {
    const values = new URL(context.req.url).searchParams;
    const channels = values.getAll("channel");
    const refreshes = values.getAll("refresh");
    const channel = channels[0] ?? "prerelease";
    const refresh = refreshes[0] ?? "false";
    if ([...values.keys()].some(key => key !== "channel" && key !== "refresh") || channels.length > 1 || refreshes.length > 1 ||
      (channel !== "stable" && channel !== "prerelease") || (refresh !== "true" && refresh !== "false")) {
      throw new HttpApiError(422, "validation_failed", "更新检查只接受单个有效的 channel 和 refresh 参数");
    }
    try {
      const data = await updateChecker.check(channel, { refresh: refresh === "true" });
      return context.json({ data });
    } catch (error) {
      if (!(error instanceof UpdateCheckUnavailable)) throw error;
      throw new HttpApiError(503, "update_check_unavailable", error.message, error.retryAfterSeconds);
    }
  });

  app.get("/api/admin/v1/system/analytics", adminSession, async (context) => {
    const values = adminQuery(context);
    const rawRange = values.get("range");
    const clientId = values.get("api_client_id");
    if (values.size > (rawRange === null ? 0 : 1) + (clientId === null ? 0 : 1) || [...values.keys()].some(key => key !== "range" && key !== "api_client_id") || (clientId !== null && !siteClientIdSchema.safeParse(clientId).success) || (rawRange !== null && !/^(?:7|30|90)$/.test(rawRange))) {
      throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
    }
    await warmSystemAnalyticsIndexes(dependencies.database);
    return context.json({ data: systemAnalytics(dependencies.database, rawRange === null ? 30 : Number(rawRange), dependencies.clock?.() ?? Date.now(), clientId) });
  });

  app.get("/api/admin/v1/work-items/summary", adminSession, async (context) => {
    const values = adminQuery(context);
    const rawClientId = values.get("api_client_id");
    const clientIds = rawClientId === null ? null : parseSiteClientIdFilter(rawClientId);
    if (
      [...values.keys()].some(key => key !== "api_client_id") ||
      values.getAll("api_client_id").length > 1 ||
      (rawClientId !== null && clientIds === null)
    ) {
      throw new HttpApiError(422, "validation_failed", "网站筛选无效");
    }
    await warmWorkItemsIndex(dependencies.database);
    // Return only the visible total, not a misleading per-site zero for unallocated conflicts.
    return context.json({ data: { total: adminWorkItemSummary(dependencies.database, clientIds).total } });
  });

  app.get("/api/admin/v1/work-items", adminSession, async (context) => {
    const query = readAdminWorkItemPageQuery(context);
    if (!query.query.q && query.visibility === "ACTIVE") await warmWorkItemsIndex(dependencies.database);
    const page = query.query.q
      ? await searchAdminWorkItems(dependencies.database, query, context.req.raw.signal)
      : adminWorkItemPage(dependencies.database, query);
    const identities = adminOrderIdentities(
      dependencies.database,
      page.items.flatMap(item => item.orderId ? [item.orderId] : []),
    );
    return context.json({
      data: page.items.map(item => ({
        ...serializeAdminWorkItem(item),
        order_summary: item.orderId ? identities.get(item.orderId) ?? null : null,
      })),
      page: {
        next_cursor: encodeAdminWorkItemCursor(page.nextCursor, query.type, query.visibility, query.query, query.apiClientIds),
      },
    });
  });

  app.post("/api/admin/v1/session/logout", adminSession, async (context) => {
    requireJsonContentType(context);
    requireSameOrigin(context, dependencies.config.publicOrigin);
    requireCsrf(context, dependencies.identity, dependencies.config.secureCookies);
    await readJson(context, emptyObjectSchema, MAX_JSON_BODY_BYTES);
    dependencies.identity.logout(
      context.get("adminSession"),
      identityContext(context, dependencies.config.trustedProxy),
    );
    clearAuthenticationCookies(context, dependencies.config.secureCookies);
    return context.body(null, 204);
  });

  app.post("/api/admin/v1/sessions/revoke-all", adminSession, async (context) => {
    requireJsonContentType(context);
    requireSameOrigin(context, dependencies.config.publicOrigin);
    requireCsrf(context, dependencies.identity, dependencies.config.secureCookies);
    await readJson(context, emptyObjectSchema, MAX_JSON_BODY_BYTES);
    const revoked = dependencies.identity.revokeAllSessions(
      context.get("adminSession"),
      identityContext(context, dependencies.config.trustedProxy),
    );
    clearAuthenticationCookies(context, dependencies.config.secureCookies);
    return context.json({ data: { revoked_sessions: revoked } });
  });

  app.post("/api/admin/v1/sessions/revoke-others", adminSession, async (context) => {
    requireJsonContentType(context);
    requireSameOrigin(context, dependencies.config.publicOrigin);
    requireCsrf(context, dependencies.identity, dependencies.config.secureCookies);
    await readJson(context, emptyObjectSchema, MAX_JSON_BODY_BYTES);
    if (dependencies.demoMode) throw new HttpApiError(403, "demo_read_only", "当前操作不可用。");
    const revoked = dependencies.identity.revokeOtherSessions(
      context.get("adminSession"),
      identityContext(context, dependencies.config.trustedProxy),
    );
    return context.json({ data: { revoked_sessions: revoked } });
  });

  app.post("/api/admin/v1/sessions/:session_id/revoke", adminSession, async (context) => {
    requireJsonContentType(context);
    requireSameOrigin(context, dependencies.config.publicOrigin);
    requireCsrf(context, dependencies.identity, dependencies.config.secureCookies);
    const target = sessionIdSchema.safeParse(context.req.param("session_id"));
    if (!target.success) throw new HttpApiError(422, "validation_failed", "会话标识必须是有效的 UUID");
    await readJson(context, emptyObjectSchema, MAX_JSON_BODY_BYTES);
    if (dependencies.demoMode) throw new HttpApiError(403, "demo_read_only", "当前操作不可用。");
    const session = context.get("adminSession");
    const targetSessionId = target.data.toLowerCase();
    dependencies.identity.revokeSession(
      session,
      targetSessionId,
      identityContext(context, dependencies.config.trustedProxy),
    );
    if (targetSessionId === session.session.sessionId) {
      clearAuthenticationCookies(context, dependencies.config.secureCookies);
    }
    return context.body(null, 204);
  });

  app.post("/api/admin/v1/password", adminSession, async (context) => {
    requireJsonContentType(context);
    requireSameOrigin(context, dependencies.config.publicOrigin);
    requireCsrf(context, dependencies.identity, dependencies.config.secureCookies);
    const body = await readJson(context, changePasswordSchema, MAX_JSON_BODY_BYTES);
    await dependencies.identity.changePassword(
      context.get("adminSession"),
      body.current_password,
      body.new_password,
      identityContext(context, dependencies.config.trustedProxy),
    );
    clearAuthenticationCookies(context, dependencies.config.secureCookies);
    return context.body(null, 204);
  });

  app.post("/api/admin/v1/orders/export", adminSession, async (context) => {
    requireJsonContentType(context);
    requireSameOrigin(context, dependencies.config.publicOrigin);
    requireCsrf(context, dependencies.identity, dependencies.config.secureCookies);
    const input = await readJson(context, orderExportSchema, MAX_JSON_BODY_BYTES);
    requireCurrentSession(context, dependencies.identity);
    const csv = await exportOrders(dependencies.database, input, dependencies.clock?.() ?? Date.now(), context.req.raw.signal);
    requireCurrentSession(context, dependencies.identity);
    const exportSiteIds = normalizeSiteClientIds(input.api_client_id, input.api_client_ids);
    dependencies.database.write(connection => appendAuditEvent(connection, {
      occurredAt: dependencies.clock?.() ?? Date.now(), actorType: "ADMIN", actorId: context.get("adminSession").session.username,
      action: "orders.export_generated", outcome: "SUCCESS", subjectType: "order_export", requestId: context.get("requestId"),
      context: auditSiteContext(connection, context.get("adminSiteId") ?? (exportSiteIds.length === 1 ? exportSiteIds[0]! : null)),
      details: {
        created_from: input.created_from,
        created_to: input.created_to,
        output_bytes: Buffer.byteLength(csv, "utf8"),
        ...(input.alipay_account_id ? { alipay_account_id: input.alipay_account_id } : {}),
        ...(exportSiteIds.length > 1 ? { api_client_ids: exportSiteIds } : {}),
      },
    }));
    return context.body(csv, 200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="perpay-orders.csv"', "Cache-Control": "no-store" });
  });

  app.get("/api/admin/v1/orders", adminSession, (context) => {
    const query = readAdminOrderPageQuery(context);
    const page = dependencies.orders.adminPage(query.filters, query.cursor, query.limit, query.query);
    const orderIds = page.orders.map(order => order.orderId);
    const marks = adminRefundMarks(dependencies.database, orderIds);
    const identities = adminOrderIdentities(dependencies.database, orderIds);
    const notifications = adminOrderNotificationSummaries(dependencies.database, orderIds);
    return context.json({
      data: page.orders.map(order => ({
        ...serializeAdminOrderSummary(order),
        site_name: identities.get(order.orderId)?.site_name ?? null,
        payment_confirmed_at: identities.get(order.orderId)?.payment_confirmed_at ?? null,
        refund_mark: marks.get(order.orderId)!,
        notification_summary: notifications.get(order.orderId)!,
      })),
      page: {
        next_cursor: encodeAdminOrderCursor(page.nextCursor, query.filters, query.query),
      },
    });
  });

  app.get(
    "/api/admin/v1/orders/:orderId/notifications/deliveries",
    adminSession,
    (context) => {
      const orderId = requireOrderId(context.req.param("orderId"));
      dependencies.orders.adminGet(orderId);
      const query = readOrderWebhookDeliveryPageQuery(context, orderId);
      const page = requireWebhookStore(dependencies).listDeliveriesForOrder({
        orderId,
        cursor: query.cursor,
        limit: query.limit,
      });
      const siteName = adminOrderIdentities(dependencies.database, [orderId]).get(orderId)?.site_name ?? null;
      const ignored = adminActiveIgnoredWorkItemIds(
        dependencies.database,
        "NOTIFICATION_FAILURE",
        page.deliveries.map(detail => detail.delivery.deliveryId),
      );
      return context.json({
        data: page.deliveries.map(detail =>
          serializeWebhookDeliveryDetailWithAttempts(detail, siteName, ignored.has(detail.delivery.deliveryId))),
        page: {
          next_cursor: encodeOrderWebhookDeliveryCursor(page.nextCursor, orderId),
        },
      });
    },
  );

  // Resolve the existing capability only on explicit admin navigation, never in list/detail JSON.
  app.get("/api/admin/v1/orders/:orderId/checkout", adminSession, (context) => {
    const orderId = requireOrderId(context.req.param("orderId"));
    const token = dependencies.orders.adminCheckoutToken(orderId);
    if (token === null) {
      const site = context.get("adminSiteId");
      return context.redirect(`/admin${site ? `/sites/${encodeURIComponent(site)}` : ""}/orders/${orderId}`, 302);
    }
    return context.redirect(`/checkout/${encodeURIComponent(token)}`, 302);
  });

  app.get("/api/admin/v1/orders/:orderId", adminSession, (context) => {
    const order = dependencies.orders.adminGet(requireOrderId(context.req.param("orderId")));
    return context.json({ data: {
      ...serializeAdminOrderDetail(order, dependencies.database, dependencies.reconciliation, Boolean(context.get("adminToken"))),
      refund_mark: adminRefundMarks(dependencies.database, [order.orderId]).get(order.orderId)!,
      refund_mark_history: adminRefundMarkHistory(dependencies.database, order.orderId),
    } });
  });

  const financialWrite = requireFinancialWrite(
    dependencies.identity,
    dependencies.config.publicOrigin,
    dependencies.config.secureCookies,
  );

  app.get("/api/admin/v1/tokens", adminSession, context => {
    if (dependencies.demoMode) throw new HttpApiError(403, "demo_read_only", "演示环境不支持管理令牌。");
    return context.json({ data: adminTokens.list() });
  });
  app.post("/api/admin/v1/tokens", adminSession, financialWrite, async context => {
    const body = await readJson(context, createAdminTokenSchema, 2048);
    const issued = adminTokens.create(body, settingsAuditContext(context, dependencies));
    if (!issued) throw new HttpApiError(422, "validation_failed", "过期时间必须晚于当前时间。");
    return context.json({ data: issued }, 201);
  });
  app.post("/api/admin/v1/tokens/:tokenId/actions/revoke", adminSession, financialWrite, async context => {
    const id = requireResourceId(context.req.param("tokenId"), "admin_token_not_found", "管理令牌不存在。");
    await readJson(context, z.object({}).strict(), 1024);
    if (!adminTokens.revoke(id, settingsAuditContext(context, dependencies))) {
      throw new HttpApiError(404, "admin_token_not_found", "管理令牌不存在。");
    }
    return context.body(null, 204);
  });

  registerEpayRoutes(app, dependencies, {
    adminSession, financialWrite, readJson,
    async readBody(context, maximumBytes) {
      try {
        return await readBodyLimited(context, maximumBytes);
      } catch (error) {
        if (error instanceof HttpApiError && error.code === "request_body_too_large") {
          throw new EpayProtocolError("invalid_parameter", `表单编码后不能超过 ${maximumBytes / 1024} KiB，请缩短地址或透传参数。`);
        }
        throw error;
      }
    },
    audit: context => {
      if (dependencies.demoMode) throw new HttpApiError(403, "demo_read_only", "当前操作不可用。");
      return settingsAuditContext(context, dependencies);
    },
    requireReady: () => requirePaymentDatabaseReady(dependencies),
    requireBackground: () => requirePaymentBackgroundReady(dependencies),
    rateLimit: async context => {
      const admit = context.req.path.startsWith("/api/public/") ? admitCheckout : admitEpay;
      if (!await admit(remoteAddress(context, dependencies.config.trustedProxy))) {
        throw new HttpApiError(429, "public_checkout_rate_limited", "请求过于频繁，请稍后重试。", 1);
      }
    },
  });

  if (dependencies.sites) {
    app.get("/api/admin/v1/sites/overview", adminSession, async context => {
      await warmSiteOverviewIndexes(dependencies.database);
      return context.json(siteOverview(dependencies.database, new URL(context.req.url).searchParams, dependencies.clock?.() ?? Date.now()));
    });
    const sites = dependencies.sites;
    const siteId = (context: Context<AppEnvironment>) => {
      const parsed = siteClientIdSchema.safeParse(context.req.param("clientId"));
      if (!parsed.success) throw new HttpApiError(404, "site_not_found", "业务网站不存在。");
      return parsed.data;
    };
    const siteWrite = (context: Context<AppEnvironment>) => {
      if (dependencies.demoMode) throw new HttpApiError(403, "demo_read_only", "当前操作不可用。");
      return settingsAuditContext(context, dependencies);
    };
    app.get("/api/admin/v1/sites", adminSession, context => {
      const after = context.req.query("after") ?? null;
      const rawLimit = context.req.query("limit") ?? "100";
      if (!/^[1-9][0-9]{0,2}$/.test(rawLimit) || Number(rawLimit) > 100 || (after !== null && !siteClientIdSchema.safeParse(after).success)) throw new HttpApiError(422, "validation_failed", "网站分页参数无效。");
      const search = context.req.query("q") ?? "";
      if (search.length > 128) throw new HttpApiError(422, "validation_failed", "网站搜索条件过长。");
      const rows = sites.list(after, Number(rawLimit), search);
      return context.json({ data: rows.map(serializeSite), page: { next_cursor: rows.length === Number(rawLimit) ? rows.at(-1)!.clientId : null } });
    });
    app.post("/api/admin/v1/sites", adminSession, financialWrite, async context => {
      const body = await readJson(context, createSiteInputSchema, MAX_SITE_JSON_BODY_BYTES);
      const result = sites.create(body, siteWrite(context), Date.now());
      context.header("location", "/api/admin/v1/sites/" + encodeURIComponent(result.clientId));
      return context.json({ data: serializeSite(result) }, 201);
    });
    app.get("/api/admin/v1/sites/:clientId", adminSession, context => {
      const site = sites.get(siteId(context));
      if (!site) throw new HttpApiError(404, "site_not_found", "业务网站不存在。");
      return context.json({ data: serializeSite(site) });
    });
    app.put("/api/admin/v1/sites/:clientId", adminSession, financialWrite, async context => {
      const clientId = siteId(context);
      const body = await readJson(context, updateSiteInputSchema, MAX_SITE_JSON_BODY_BYTES);
      return context.json({ data: serializeSite(sites.update(clientId, body, siteWrite(context))) });
    });
    app.post("/api/admin/v1/sites/:clientId/actions/change-client-id", adminSession, financialWrite, async context => {
      const clientId = siteId(context);
      const body = await readJson(context, changeSiteClientIdInputSchema, MAX_JSON_BODY_BYTES);
      return context.json({ data: serializeSite(sites.changeClientId(clientId, body, siteWrite(context))) });
    });
    app.delete("/api/admin/v1/sites/:clientId", adminSession, financialWrite, async context => {
      const clientId = siteId(context);
      const body = await readJson(context, z.object({ revision: z.number().int().nonnegative() }).strict(), 1024);
      sites.delete(clientId, body.revision, siteWrite(context));
      return context.body(null, 204);
    });
    app.get("/api/admin/v1/settings/site-defaults", adminSession, context => context.json({ data: sites.defaults() }));
    app.put("/api/admin/v1/settings/site-defaults", adminSession, financialWrite, async context => {
      const body = await readJson(context, updateSiteDefaultsInputSchema, MAX_SITE_JSON_BODY_BYTES);
      return context.json({ data: sites.saveDefaults(body, siteWrite(context)) });
    });
    app.post("/api/admin/v1/sites/:clientId/webhooks/actions/test", adminSession, financialWrite, async context => {
      const clientId = siteId(context);
      const body = await readJson(context, z.object({
        revision: z.number().int().nonnegative(), notify_url: z.string().min(1).max(4096),
      }).strict(), MAX_JSON_BODY_BYTES);
      const audit = siteWrite(context);
      if (!dependencies.testSiteWebhook) throw new WebhookStoreError("webhook_unavailable", "通知测试服务未运行");
      const result = await dependencies.testSiteWebhook({
        siteId: clientId, revision: body.revision, notifyUrl: body.notify_url, signal: context.req.raw.signal,
      });
      sites.recordWebhookTest(clientId, result, audit, dependencies.clock?.() ?? Date.now());
      return context.json({ data: result });
    });
    for (const purpose of ["api_secret", "webhook_secret"] as const) {
      app.post(`/api/admin/v1/sites/:clientId/secrets/${purpose}/actions/rotate`, adminSession, financialWrite, async context => {
        const clientId = siteId(context);
        const body = await readJson(context, z.object({
          revision: z.int().nonnegative(), grace_seconds: z.int().min(0).max(2_592_000).default(86_400),
        }).strict(), 1024);
        const result = sites.rotateSecret(clientId, purpose, body.revision, siteWrite(context), dependencies.clock?.() ?? Date.now(), body.grace_seconds);
        return context.json({
          data: {
            site: serializeSite(result.site),
            secret: result.secret,
            key_id: result.keyId,
          },
        });
      });
      app.post(`/api/admin/v1/sites/:clientId/secrets/${purpose}/actions/revoke-previous`, adminSession, financialWrite, async context => {
        const clientId = siteId(context);
        const body = await readJson(context, z.object({ revision: z.int().nonnegative() }).strict(), 1024);
        const site = sites.revokePrevious(clientId, purpose, body.revision, siteWrite(context), dependencies.clock?.() ?? Date.now());
        return context.json({ data: serializeSite(site) });
      });
      app.post(`/api/admin/v1/sites/:clientId/secrets/${purpose}/actions/view`, adminSession, financialWrite, async context => {
        const clientId = siteId(context);
        await readJson(context, z.object({}).strict(), 1024);
        const secret = sites.revealSecret(clientId, purpose, siteWrite(context));
        return context.json({
          data: {
            secret,
            key_id: purpose === "webhook_secret" ? sites.get(clientId)?.webhookKeyId : sites.get(clientId)?.apiKeyId,
          },
        });
      });
    }
  }
  app.get("/api/admin/v1/checkout-themes", adminSession, (context) => {
    return context.json({ data: checkoutThemes.list() });
  });
  app.post("/api/admin/v1/checkout-themes", adminSession, financialWrite, async (context) => {
    if (dependencies.demoMode) throw new HttpApiError(403, "demo_read_only", "当前操作不可用。");
    const body = await readJson(context, createCheckoutThemeInputSchema, MAX_SITE_JSON_BODY_BYTES);
    const created = checkoutThemes.create(body, settingsAuditContext(context, dependencies), dependencies.clock?.() ?? Date.now());
    return context.json({ data: created }, 201);
  });
  app.get("/api/admin/v1/checkout-themes/:themeId", adminSession, (context) => {
    const themeId = context.req.param("themeId");
    if (!checkoutThemeIdSchema.safeParse(themeId).success) {
      throw new HttpApiError(404, "checkout_theme_not_found", "收银台主题不存在。");
    }
    const theme = checkoutThemes.get(themeId);
    if (!theme) throw new HttpApiError(404, "checkout_theme_not_found", "收银台主题不存在。");
    return context.json({ data: theme });
  });
  app.put("/api/admin/v1/checkout-themes/:themeId", adminSession, financialWrite, async (context) => {
    if (dependencies.demoMode) throw new HttpApiError(403, "demo_read_only", "当前操作不可用。");
    const themeId = context.req.param("themeId");
    if (!checkoutThemeIdSchema.safeParse(themeId).success) {
      throw new HttpApiError(404, "checkout_theme_not_found", "收银台主题不存在。");
    }
    const body = await readJson(context, updateCheckoutThemeInputSchema, MAX_SITE_JSON_BODY_BYTES);
    const result = checkoutThemes.update(themeId, body, settingsAuditContext(context, dependencies), dependencies.clock?.() ?? Date.now());
    return context.json({ data: result });
  });
  app.get("/api/admin/v1/checkout-themes/:themeId/sync-preview", adminSession, (context) => {
    const themeId = context.req.param("themeId");
    if (!checkoutThemeIdSchema.safeParse(themeId).success) {
      throw new HttpApiError(404, "checkout_theme_not_found", "收银台主题不存在。");
    }
    return context.json({ data: checkoutThemes.previewSync(themeId) });
  });
  app.post("/api/admin/v1/checkout-themes/:themeId/sync", adminSession, financialWrite, async (context) => {
    if (dependencies.demoMode) throw new HttpApiError(403, "demo_read_only", "当前操作不可用。");
    const themeId = context.req.param("themeId");
    if (!checkoutThemeIdSchema.safeParse(themeId).success) {
      throw new HttpApiError(404, "checkout_theme_not_found", "收银台主题不存在。");
    }
    const body = await readJson(context, syncCheckoutThemeInputSchema, 1024);
    const result = checkoutThemes.syncBoundSites(themeId, body, settingsAuditContext(context, dependencies), dependencies.clock?.() ?? Date.now());
    return context.json({ data: result });
  });
  app.delete("/api/admin/v1/checkout-themes/:themeId", adminSession, financialWrite, async (context) => {
    if (dependencies.demoMode) throw new HttpApiError(403, "demo_read_only", "当前操作不可用。");
    const themeId = context.req.param("themeId");
    if (!checkoutThemeIdSchema.safeParse(themeId).success) {
      throw new HttpApiError(404, "checkout_theme_not_found", "收银台主题不存在。");
    }
    const body = await readJson(context, deleteCheckoutThemeInputSchema, 1024);
    const result = checkoutThemes.delete(themeId, body, settingsAuditContext(context, dependencies), dependencies.clock?.() ?? Date.now());
    return context.json({ data: result });
  });

  const isValidCheckoutAssetOwnerId = (ownerType: "site" | "theme" | "defaults", ownerId: string): boolean => {
    if (ownerType === "defaults") return ownerId === "defaults";
    if (ownerType === "site") return siteClientIdSchema.safeParse(ownerId).success;
    return checkoutThemeIdSchema.safeParse(ownerId).success;
  };

  app.get("/api/admin/v1/checkout-assets/:ownerType/:ownerId", adminSession, (context) => {
    const ownerTypeParsed = checkoutAssetOwnerTypeSchema.safeParse(context.req.param("ownerType"));
    const ownerIdParsed = checkoutAssetOwnerIdSchema.safeParse(context.req.param("ownerId"));
    if (
      !ownerTypeParsed.success ||
      !ownerIdParsed.success ||
      !isValidCheckoutAssetOwnerId(ownerTypeParsed.data, ownerIdParsed.data)
    ) {
      throw new HttpApiError(404, "checkout_asset_owner_not_found", "素材归属不存在。");
    }
    const ownerType = ownerTypeParsed.data;
    const ownerId = ownerIdParsed.data;
    if (!checkoutThemes.ownerExists(ownerType, ownerId)) {
      throw new HttpApiError(
        404,
        ownerType === "site" ? "site_not_found" : "checkout_asset_owner_not_found",
        ownerType === "site" ? "业务网站不存在。" : "素材归属不存在。",
      );
    }
    const own = checkoutThemes.getAssetVersions(ownerType, ownerId);
    let effective = own;
    if (ownerType === "site" && dependencies.sites) {
      const site = dependencies.sites.get(ownerId);
      if (!site) throw new HttpApiError(404, "site_not_found", "业务网站不存在。");
      effective = checkoutThemes.resolveSiteAssetVersions(
        ownerId,
        site.configuration.policy.display.checkout_theme_id,
      );
    }
    return context.json({ data: { own, effective } });
  });

  app.get("/api/admin/v1/checkout-assets/:ownerType/:ownerId/:kind", adminSession, (context) => {
    const ownerTypeParsed = checkoutAssetOwnerTypeSchema.safeParse(context.req.param("ownerType"));
    const ownerIdParsed = checkoutAssetOwnerIdSchema.safeParse(context.req.param("ownerId"));
    const kindParsed = checkoutAssetKindSchema.safeParse(context.req.param("kind"));
    if (
      !ownerTypeParsed.success ||
      !ownerIdParsed.success ||
      !kindParsed.success ||
      !isValidCheckoutAssetOwnerId(ownerTypeParsed.data, ownerIdParsed.data)
    ) {
      throw new HttpApiError(404, "checkout_asset_not_found", "收银台素材不存在。");
    }
    const ownerType = ownerTypeParsed.data;
    const ownerId = ownerIdParsed.data;
    const kind = kindParsed.data;
    let asset = checkoutThemes.getAsset(ownerType, ownerId, kind);
    if (!asset && kind !== "support_qr" && ownerType === "site" && dependencies.sites) {
      const site = dependencies.sites.get(ownerId);
      if (site?.configuration.policy.display.checkout_theme_id) {
        asset = checkoutThemes.getAsset("theme", site.configuration.policy.display.checkout_theme_id, kind);
      }
    }
    if (!asset) throw new HttpApiError(404, "checkout_asset_not_found", "收银台素材不存在。");
    const requestedVersion = context.req.query("v");
    const ext = asset.mime_type === "image/webp" ? "webp" : "png";
    context.header("content-type", asset.mime_type);
    context.header("x-content-type-options", "nosniff");
    context.header("cross-origin-resource-policy", "same-origin");
    context.header("content-disposition", `inline; filename=checkout-${kind}.${ext}`);
    context.header(
      "cache-control",
      requestedVersion === asset.version ? "private, max-age=300" : "no-store",
    );
    return context.body(Buffer.from(asset.content));
  });

  app.put("/api/admin/v1/checkout-assets/:ownerType/:ownerId/:kind", adminSession, async (context) => {
    requireSameOrigin(context, dependencies.config.publicOrigin);
    requireCsrf(context, dependencies.identity, dependencies.config.secureCookies);
    if (dependencies.demoMode) throw new HttpApiError(403, "demo_read_only", "当前操作不可用。");
    const ownerTypeParsed = checkoutAssetOwnerTypeSchema.safeParse(context.req.param("ownerType"));
    const ownerIdParsed = checkoutAssetOwnerIdSchema.safeParse(context.req.param("ownerId"));
    const kindParsed = checkoutAssetKindSchema.safeParse(context.req.param("kind"));
    if (
      !ownerTypeParsed.success ||
      !ownerIdParsed.success ||
      !kindParsed.success ||
      !isValidCheckoutAssetOwnerId(ownerTypeParsed.data, ownerIdParsed.data)
    ) {
      throw new HttpApiError(404, "checkout_asset_owner_not_found", "素材归属或类型无效。");
    }
    const mediaType = (context.req.header("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
    if (mediaType !== "image/png" && mediaType !== "image/webp") {
      throw new HttpApiError(415, "unsupported_media_type", "仅支持上传静态 PNG 或 WebP 图片。");
    }
    const rule = CHECKOUT_ASSET_RULES[kindParsed.data];
    const expectedVersion = expectedAssetVersion(context);
    const body = await readBodyLimited(context, rule.maxBytes);
    const saved = checkoutThemes.upsertAsset(
      ownerTypeParsed.data,
      ownerIdParsed.data,
      kindParsed.data,
      new Uint8Array(body),
      expectedVersion,
      settingsAuditContext(context, dependencies),
      dependencies.clock?.() ?? Date.now(),
    );
    return context.json({ data: saved });
  });

  app.delete("/api/admin/v1/checkout-assets/:ownerType/:ownerId/:kind", adminSession, async (context) => {
    requireSameOrigin(context, dependencies.config.publicOrigin);
    requireCsrf(context, dependencies.identity, dependencies.config.secureCookies);
    if (dependencies.demoMode) throw new HttpApiError(403, "demo_read_only", "当前操作不可用。");
    const ownerTypeParsed = checkoutAssetOwnerTypeSchema.safeParse(context.req.param("ownerType"));
    const ownerIdParsed = checkoutAssetOwnerIdSchema.safeParse(context.req.param("ownerId"));
    const kindParsed = checkoutAssetKindSchema.safeParse(context.req.param("kind"));
    if (
      !ownerTypeParsed.success ||
      !ownerIdParsed.success ||
      !kindParsed.success ||
      !isValidCheckoutAssetOwnerId(ownerTypeParsed.data, ownerIdParsed.data)
    ) {
      throw new HttpApiError(404, "checkout_asset_owner_not_found", "素材归属或类型无效。");
    }
    checkoutThemes.deleteAsset(
      ownerTypeParsed.data,
      ownerIdParsed.data,
      kindParsed.data,
      expectedAssetVersion(context),
      settingsAuditContext(context, dependencies),
      dependencies.clock?.() ?? Date.now(),
    );
    return context.body(null, 204);
  });

  app.get("/api/admin/v1/settings/collection-policy", adminSession, context => context.json({ data: requireSettingsService(dependencies).collectionPolicy() }));
  app.put("/api/admin/v1/settings/collection-policy", adminSession, financialWrite, async context => {
    const body = await readJson(context, collectionPolicyInputSchema, MAX_JSON_BODY_BYTES);
    if (dependencies.demoMode) throw new HttpApiError(403, "demo_read_only", "当前操作不可用。");
    requireCurrentSession(context, dependencies.identity);
    const data = await settingsOperation(() => requireSettingsService(dependencies).saveCollectionPolicy(body, settingsAuditContext(context, dependencies)));
    return context.json({ data: data });
  });

  app.post("/api/admin/v1/work-items/actions/ignore-all", adminSession, financialWrite, async (context) => {
    const body = await readJson(context, ignoreAllWorkItemsSchema, MAX_JSON_BODY_BYTES);
    return context.json({ data: ignoreAllAdminWorkItems(dependencies.database, body, settingsAuditContext(context, dependencies)) });
  });

  app.post("/api/admin/v1/work-items/actions/ignore-selected", adminSession, financialWrite, async (context) => {
    const body = await readJson(context, ignoreSelectedWorkItemsSchema, MAX_JSON_BODY_BYTES);
    return context.json({ data: ignoreSelectedAdminWorkItems(dependencies.database, body, settingsAuditContext(context, dependencies)) });
  });

  app.post("/api/admin/v1/work-items/:type/:resourceId/actions/restore", adminSession, financialWrite, async (context) => {
    const type = context.req.param("type");
    if (type === "ALL" || !ADMIN_WORK_ITEM_TYPES.includes(type as AdminWorkItemType)) throw new HttpApiError(422, "validation_failed", "提醒类型无效");
    const resourceId = requireResourceId(context.req.param("resourceId"), "work_item_not_found", "提醒记录不存在");
    const body = await readJson(context, restoreWorkItemSchema, MAX_JSON_BODY_BYTES);
    return context.json({ data: restoreAdminWorkItem(dependencies.database, { ...body, type: type as AdminWorkItemKind, resource_id: resourceId }, settingsAuditContext(context, dependencies)) });
  });

  app.put("/api/admin/v1/orders/:orderId/refund-mark", adminSession, financialWrite, async (context) => {
    const orderId = requireOrderId(context.req.param("orderId"));
    const { order_version, payment_match_id, ...body } = await readJson(context, reviewedRefundMarkRequestSchema, MAX_JSON_BODY_BYTES);
    return context.json({ data: setAdminRefundMark(dependencies.database, orderId, body, settingsAuditContext(context, dependencies), {
      orderVersion: order_version, paymentMatchId: payment_match_id,
    }) });
  });

  app.post("/api/admin/v1/orders/:orderId/actions/close", adminSession, financialWrite, async (context) => {
    const orderId = requireOrderId(context.req.param("orderId"));
    const body = await readJson(context, adminCloseOrderRequestSchema, MAX_JSON_BODY_BYTES);
    const session = requireCurrentSession(context, dependencies.identity);
    const closed = dependencies.orders.adminClose({
      orderId,
      expectedClientId: context.get("adminSiteId"),
      operationId: body.operation_id,
      reason: body.reason,
      actorId: session.session.username,
      requestId: context.get("requestId"),
      remoteAddressHash: dependencies.identity.sourceHash(
        remoteAddress(context, dependencies.config.trustedProxy),
      ),
    });
    return context.json({
      data: {
        order: {
          ...serializeAdminOrderDetail(closed.order, dependencies.database, dependencies.reconciliation),
          refund_mark: adminRefundMarks(dependencies.database, [closed.order.orderId]).get(closed.order.orderId)!,
          refund_mark_history: adminRefundMarkHistory(dependencies.database, closed.order.orderId),
        },
        replayed: closed.replayed,
      },
    });
  });

  app.get("/api/admin/v1/settings/admin-access", adminSession, context => {
    const settings = requireSettingsService(dependencies).publicView();
    const source = remoteAddress(context, dependencies.config.trustedProxy);
    return context.json({ data: {
      revision: settings.revision,
      ...settings.admin_access,
      current_ip: source === "unknown" ? null : source,
    } });
  });
  app.put("/api/admin/v1/settings/admin-access", adminSession, financialWrite, async context => {
    const body = await readJson(context, adminAccessInputSchema, MAX_JSON_BODY_BYTES);
    const data = await settingsOperation(() =>
      requireSettingsService(dependencies).saveAdminAccess(
        body,
        remoteAddress(context, dependencies.config.trustedProxy),
        settingsAuditContext(context, dependencies),
      )
    );
    return context.json({ data: data });
  });

  app.get("/api/admin/v1/settings", adminSession, (context) => {
    return context.json({ data: requireSettingsService(dependencies).publicView() });
  });

  if (alipayAccounts) {
    const accountId = (context: Context<AppEnvironment>) => {
      const parsed = alipayAccountIdSchema.safeParse(context.req.param("accountId"));
      if (!parsed.success) throw new HttpApiError(404, "alipay_account_not_found", "支付宝账号不存在。");
      return parsed.data;
    };
    const accountView = (
      account: AlipayAccountView,
      healthById?: ReadonlyMap<string, { state: string; lastSuccessAt: number | null; lastErrorCode: string | null; collectionReady: boolean }>,
    ) => serializeAlipayAccount(account, dependencies, healthById);
    app.get("/api/admin/v1/alipay-accounts", adminSession, context => {
      const healthById = dependencies.accountHealthMap?.();
      return context.json({ data: alipayAccounts.list().map(account => accountView(account, healthById)) });
    });
    app.get("/api/admin/v1/alipay-accounts/:accountId", adminSession, context => context.json({ data: accountView(alipayAccounts.get(accountId(context))) }));
    app.post("/api/admin/v1/alipay-accounts", adminSession, financialWrite, async context => {
      const body = await readJson(context, createAlipayAccountInputSchema, MAX_ALIPAY_ACCOUNT_JSON_BODY_BYTES);
      const data = await alipayAccounts.create(body, settingsAuditContext(context, dependencies));
      context.header("location", `/api/admin/v1/alipay-accounts/${encodeURIComponent(data.id)}`);
      return context.json({ data: accountView(data) }, 201);
    });
    app.put("/api/admin/v1/alipay-accounts/:accountId", adminSession, financialWrite, async context => {
      const body = await readJson(context, updateAlipayAccountInputSchema, MAX_ALIPAY_ACCOUNT_JSON_BODY_BYTES);
      return context.json({ data: accountView(await alipayAccounts.update(accountId(context), body, settingsAuditContext(context, dependencies))) });
    });
    app.delete("/api/admin/v1/alipay-accounts/:accountId", adminSession, financialWrite, async context => {
      const body = await readJson(context, settingsRevisionSchema, MAX_JSON_BODY_BYTES);
      await alipayAccounts.remove(accountId(context), body, settingsAuditContext(context, dependencies));
      return context.body(null, 204);
    });
    app.post("/api/admin/v1/alipay-accounts/:accountId/check", adminSession, financialWrite, async context => {
      await readJson(context, emptyObjectSchema, MAX_JSON_BODY_BYTES);
      return context.json({ data: await alipayAccounts.check(accountId(context), { signal: context.req.raw.signal }) });
    });
    app.post("/api/admin/v1/alipay-accounts/:accountId/application-key", adminSession, financialWrite, async context => {
      const body = await readJson(context, settingsRevisionSchema, MAX_JSON_BODY_BYTES);
      return context.json({ data: accountView(await alipayAccounts.generateApplicationKey(accountId(context), body, settingsAuditContext(context, dependencies))) });
    });
    app.post("/api/admin/v1/alipay-accounts/:accountId/application-key/regenerate", adminSession, financialWrite, async context => {
      const body = await readJson(context, regenerateProviderApplicationKeySchema, MAX_JSON_BODY_BYTES);
      return context.json({ data: accountView(await alipayAccounts.regenerateApplicationKey(accountId(context), body, settingsAuditContext(context, dependencies))) });
    });
    app.post("/api/admin/v1/alipay-accounts/:accountId/application-key/activate", adminSession, financialWrite, async context => {
      const body = await readJson(context, activateProviderApplicationKeySchema, MAX_JSON_BODY_BYTES);
      return context.json({ data: accountView(await alipayAccounts.activateApplicationKey(accountId(context), body, settingsAuditContext(context, dependencies), { signal: context.req.raw.signal })) });
    });
    app.post("/api/admin/v1/alipay-accounts/:accountId/application-key/discard", adminSession, financialWrite, async context => {
      const body = await readJson(context, applicationKeyChangeActionSchema, MAX_JSON_BODY_BYTES);
      return context.json({ data: accountView(await alipayAccounts.discardApplicationKey(accountId(context), body, settingsAuditContext(context, dependencies))) });
    });
  }

  app.post(
    "/api/admin/v1/test-payments",
    adminSession,
    financialWrite,
    async (context) => {
      requirePaymentDatabaseReady(dependencies);
      const body = await readJson(context, testPaymentRequestSchema, MAX_JSON_BODY_BYTES);
      requireCurrentSession(context, dependencies.identity);
      if (dependencies.sites && !body.api_client_id) throw new HttpApiError(422, "validation_failed", "请选择测试收款所属的业务网站");
      const testOrders = dependencies.sites ? dependencies.orders.forSite(body.api_client_id!) : dependencies.orders;
      const result = testOrders.create({
        idempotency_key: `admin-test-payment:${body.test_payment_id}`,
        merchant_order_no: `test-${body.test_payment_id}`,
        amount_cents: body.amount_cents,
        product_name: "测试订单",
        note: null,
      }, () => requirePaymentBackgroundReady(dependencies), "ADMIN_TEST");
      try {
        dependencies.onOrderAvailable?.(result.order.orderId);
      } catch (error) {
        console.error(JSON.stringify({
          level: "error",
          event: "order_reconciliation_trigger_failed",
          request_id: context.get("requestId"),
          error_type: error instanceof Error ? error.name : "unknown_error",
        }));
      }
      const identity = adminOrderIdentities(dependencies.database, [result.order.orderId]).get(result.order.orderId);
      const data = { ...serializeOrder(result.order, dependencies.config.publicOrigin), alipay_account_id: identity?.alipay_account_id ?? null, alipay_account_name: identity?.alipay_account_name ?? null };
      context.header("location", administratorEndpoint(context, `/orders/${encodeURIComponent(result.order.orderId)}`));
      return context.json({ data }, result.created ? 201 : 200);
    },
  );

  app.put(
    "/api/admin/v1/settings/advanced",
    adminSession,
    financialWrite,
    async (context) => {
      const body = await readJson(context, advancedSettingsInputSchema, MAX_JSON_BODY_BYTES);
      const data = await settingsOperation(() =>
        requireSettingsService(dependencies).saveAdvanced(
          body,
          settingsAuditContext(context, dependencies),
        )
      );
      return context.json({ data: data });
    },
  );

  app.put(
    "/api/admin/v1/settings/display",
    adminSession,
    financialWrite,
    async (context) => {
      const body = await readJson(context, instanceDisplayInputSchema, MAX_JSON_BODY_BYTES);
      requireCurrentSession(context, dependencies.identity);
      const data = await settingsOperation(() =>
        requireSettingsService(dependencies).saveInstanceDisplay(
          body,
          settingsAuditContext(context, dependencies),
        )
      );
      return context.json({ data });
    },
  );

  app.put(
    "/api/admin/v1/settings/backup",
    adminSession,
    financialWrite,
    async (context) => {
      const body = await readJson(context, backupSettingsInputSchema, MAX_JSON_BODY_BYTES);
      const data = await settingsOperation(() =>
        requireSettingsService(dependencies).saveBackup(
          body,
          settingsAuditContext(context, dependencies),
        )
      );
      dependencies.backupHealth?.invalidate?.();
      return context.json({ data: data });
    },
  );

  app.get("/api/admin/v1/ledger/entries", adminSession, (context) => {
    const environment = null;
    const query = readAdminLedgerPageQuery(new URL(context.req.url).searchParams, environment);
    const page = readAdminLedgerPage(dependencies.database, { ...query, environment });
    return context.json({ data: page.items, page: { next_cursor: encodeAdminLedgerCursor(page.next_cursor, query) }, environment });
  });

  app.get("/api/admin/v1/ledger/entries/:ledgerEntryId", adminSession, (context) => {
    if (new URL(context.req.url).searchParams.size !== 0) throw new ListQueryError("流水详情不接受查询参数");
    const id = requireResourceId(context.req.param("ledgerEntryId"), "ledger_entry_not_found", "支付宝流水不存在");
    const environment = adminLedgerEntryEnvironment(dependencies.database, id);
    const detail = environment === null ? null : readAdminLedgerDetail(dependencies.database, environment, id, Boolean(alipayAccounts));
    if (!detail) throw new HttpApiError(404, "ledger_entry_not_found", "支付宝流水不存在");
    // The group is shared by all copies. The review action belongs to the
    // particular source ID in the request, not necessarily the group's anchor.
    const allowed = dependencies.database.read(db => !manualLedgerBlocked(db, id));
    return context.json({ data: { ...detail, manual_settlement_allowed: allowed } });
  });

  app.get("/api/admin/v1/ledger/conflicts", adminSession, (context) => {
    const query = readLedgerConflictPageQuery(
      context,
      alipayAccounts ? null : currentRuntimeStatus(dependencies).activeProviderAccountKey,
    );
    if (query.providerAccountKey === null && !alipayAccounts) {
      return context.json({ data: [], page: { next_cursor: null } });
    }
    const page = requireLedgerStore(dependencies)
      .conflictPage(query.providerAccountKey, query.status, query.cursor, query.limit, {
        excludeIgnoredReminders: query.status === "OPEN", query: query.query,
      });
    return context.json({
      data: serializeLedgerConflicts(page.conflicts, dependencies.database),
      page: {
        next_cursor: encodeLedgerConflictCursor(
          page.nextCursor,
          query.status,
          query.providerAccountKey, query.query,
        ),
      },
    });
  });

  app.get("/api/admin/v1/ledger/conflicts/:conflictId", adminSession, (context) => {
    const conflictId = requireResourceId(
      context.req.param("conflictId"),
      "ledger_conflict_not_found",
      "账本冲突不存在",
    );
    const detail = requireLedgerStore(dependencies).conflict(conflictId);
    if (!detail) {
      throw new HttpApiError(404, "ledger_conflict_not_found", "账本冲突不存在");
    }
    return context.json({ data: serializeLedgerConflictDetail(detail, dependencies.database) });
  });

  app.post(
    "/api/admin/v1/ledger/conflicts/:conflictId/actions/resolve",
    adminSession,
    financialWrite,
    async (context) => {
      const conflictId = requireResourceId(
        context.req.param("conflictId"),
        "ledger_conflict_not_found",
        "账本冲突不存在",
      );
      const body = await readJson(context, ledgerConflictResolutionSchema, MAX_JSON_BODY_BYTES);
      const session = requireCurrentSession(context, dependencies.identity);
      const result = requireLedgerStore(dependencies).resolveConflict({
        conflictOperationId: body.conflict_operation_id,
        conflictId,
        action: body.action,
        actorId: session.session.username,
        reason: body.reason,
        requestId: context.get("requestId"),
        remoteAddressHash: dependencies.identity.sourceHash(
          remoteAddress(context, dependencies.config.trustedProxy),
        ),
      });
      context.header(
        "location",
        `/api/admin/v1/ledger/conflicts/${encodeURIComponent(result.conflict.conflictId)}`,
      );
      return context.json(
        {
          data: {
            conflict: serializeLedgerConflicts([result.conflict], dependencies.database)[0]!,
            operation: serializeLedgerConflictOperation(result.operation),
            replayed: result.replayed,
          },
        },
        result.replayed ? 200 : 201,
      );
    },
  );

  app.get("/api/admin/v1/reconciliation/candidates/:candidateId", adminSession, (context) => {
    const candidateId = requireResourceId(
      context.req.param("candidateId"),
      "candidate_not_found",
      "可能匹配的记录不存在",
    );
    const candidate = requireReconciliationStore(dependencies).candidate(candidateId);
    if (!candidate) throw new HttpApiError(404, "candidate_not_found", "可能匹配的记录不存在");
    return context.json({ data: serializeCandidate(candidate) });
  });

  app.get(
    "/api/admin/v1/reconciliation/ledger-entries/:ledgerEntryId",
    adminSession,
    (context) => {
      const ledgerEntryId = requireResourceId(
        context.req.param("ledgerEntryId"),
        "ledger_entry_not_found",
        "流水不存在",
      );
      const ledgerEntry = requireReconciliationStore(dependencies).ledgerEntry(ledgerEntryId);
      if (!ledgerEntry) {
        throw new HttpApiError(404, "ledger_entry_not_found", "流水不存在");
      }
      return context.json({ data: {
        ...serializeReconciliationLedger(ledgerEntry),
        ...adminLedgerEntryAccount(dependencies.database, ledgerEntry.ledgerEntryId),
      } });
    },
  );

  app.get(
    "/api/admin/v1/reconciliation/ledger-entries/:ledgerEntryId/candidates",
    adminSession,
    (context) => {
      const ledgerEntryId = requireResourceId(
        context.req.param("ledgerEntryId"),
        "ledger_entry_not_found",
        "流水不存在",
      );
      const reconciliation = requireReconciliationStore(dependencies);
      if (!reconciliation.ledgerEntry(ledgerEntryId)) {
        throw new HttpApiError(404, "ledger_entry_not_found", "流水不存在");
      }
      const candidates = reconciliation
        .listCandidates(ledgerEntryId)
        .map(serializeCandidate);
      return context.json({ data: candidates });
    },
  );


  app.get("/api/admin/v1/reconciliation/settlements/manual/orders", adminSession, context => {
    const {query, encode} = readManualCandidateQuery(new URL(context.req.url).searchParams, "orders");
    const page = requireReconciliationStore(dependencies).manualOrderPage(query, dependencies.clock?.() ?? Date.now());
    if (!page) throw new HttpApiError(404, "ledger_entry_not_found", "流水不存在");
    const identities = adminOrderIdentities(dependencies.database, page.items.map(item => item.record.orderId));
    return context.json({data: page.items.map(item => ({order: serializeReconciliationOrder(item.record, identities.get(item.record.orderId)!), recommendation: serializeManualRecommendation(item.recommendation)})), page: {next_cursor: encode(page.nextPosition)}});
  });
  app.get("/api/admin/v1/reconciliation/settlements/manual/ledger-entries", adminSession, context => {
    const {query, encode} = readManualCandidateQuery(new URL(context.req.url).searchParams, "ledger-entries", context.get("adminSiteId"));
    const page = requireReconciliationStore(dependencies).manualLedgerPage(query);
    if (!page) throw new HttpApiError(404, "order_not_found", "订单不存在");
    return context.json({data: page.items.map(item => ({ledger_entry: serializeReconciliationLedger(item.record), recommendation: serializeManualRecommendation(item.recommendation)})), page: {next_cursor: encode(page.nextPosition)}});
  });

  app.get("/api/admin/v1/reconciliation/matches", adminSession, (context) => {
    const query = readPaymentMatchHistoryPageQuery(context);
    const page = requireReconciliationStore(dependencies)
      .paymentMatchHistoryPage(query.status, query.cursor, query.limit, query.query);
    const identities = adminOrderIdentities(dependencies.database, page.matches.map(match => match.order.orderId));
    return context.json({
      data: page.matches.map(match => serializePaymentMatchDetail(match, identities.get(match.order.orderId)!)),
      page: {
        next_cursor: encodePaymentMatchHistoryCursor(page.nextCursor, query.status, query.query),
      },
    });
  });

  app.get("/api/admin/v1/reconciliation/matches/:paymentMatchId", adminSession, (context) => {
    const paymentMatchId = requireResourceId(
      context.req.param("paymentMatchId"),
      "match_not_found",
      "收款关联不存在",
    );
    const match = requireReconciliationStore(dependencies).paymentMatchDetail(paymentMatchId);
    if (!match) throw new HttpApiError(404, "match_not_found", "收款关联不存在");
    const identity = adminOrderIdentities(dependencies.database, [match.order.orderId]).get(match.order.orderId)!;
    return context.json({ data: serializePaymentMatchDetail(match, identity) });
  });

  app.get("/api/admin/v1/reconciliation/exceptions", adminSession, (context) => {
    const query = readExceptionPageQuery(
      context,
      alipayAccounts ? null : currentRuntimeStatus(dependencies).activeProviderAccountKey,
    );
    if (query.providerAccountKey === null && !alipayAccounts) {
      return context.json({ data: [], page: { next_cursor: null } });
    }
    const page = requireReconciliationStore(dependencies)
      .openExceptionPage(query.providerAccountKey, query.cursor, query.limit, { excludeIgnoredReminders: true, query: query.query });
    return context.json({
      data: serializeFinancialExceptions(page.exceptions, dependencies.database),
      page: {
        next_cursor: encodeExceptionCursor(page.nextCursor, query.providerAccountKey, query.query),
      },
    });
  });

  app.get("/api/admin/v1/reconciliation/exceptions/:exceptionId", adminSession, (context) => {
    const exceptionId = requireResourceId(
      context.req.param("exceptionId"),
      "financial_exception_not_found",
      "账务异常不存在",
    );
    const exception = requireReconciliationStore(dependencies).exception(exceptionId);
    if (!exception) {
      throw new HttpApiError(404, "financial_exception_not_found", "账务异常不存在");
    }
    return context.json({ data: serializeFinancialExceptions([exception], dependencies.database)[0]! });
  });

  app.post(
    "/api/admin/v1/reconciliation/matches/:paymentMatchId/actions/reverse",
    adminSession,
    financialWrite,
    async (context) => {
      const paymentMatchId = requireResourceId(
        context.req.param("paymentMatchId"),
        "match_not_found",
        "收款关联不存在",
      );
      const body = await readJson(context, financialDecisionRequestSchema, MAX_JSON_BODY_BYTES);
      const session = requireCurrentSession(context, dependencies.identity);
      const result = requireReconciliationStore(dependencies).reverseSettlement({
        expectedClientId: context.get("adminSiteId"),
        financialOperationId: body.financial_operation_id,
        paymentMatchId,
        actorId: session.session.username,
        reason: body.reason,
      });
      notifyWebhookAvailable(dependencies, context);
      return context.json({ data: serializeFinancialDecision(result) });
    },
  );

  app.post(
    "/api/admin/v1/reconciliation/settlements/manual",
    adminSession,
    financialWrite,
    async (context) => {
      const body = await readJson(
        context,
        manualSettlementRequestSchema,
        MAX_JSON_BODY_BYTES,
      );
      const session = requireCurrentSession(context, dependencies.identity);
      const result = requireReconciliationStore(dependencies).settleManually({
        expectedClientId: context.get("adminSiteId"),
        financialOperationId: body.financial_operation_id,
        orderId: body.order_id,
        ledgerEntryId: body.ledger_entry_id,
        reviewed: {
          orderVersion: body.order_version,
          ledgerMatchCount: body.ledger_match_count,
          previousRefundOrderIds: body.previous_refund_order_ids,
        },
        actorId: session.session.username,
        reason: body.reason,
      });
      notifyWebhookAvailable(dependencies, context);
      return context.json({ data: serializeFinancialDecision(result) });
    },
  );

  app.get("/api/admin/v1/webhooks/deliveries", adminSession, async (context) => {
    const query = readWebhookDeliveryPageQuery(context);
    const store = requireWebhookStore(dependencies);
    const input = {
      ...(query.clientIds.length === 1
        ? { apiClientId: query.clientIds[0]! }
        : query.clientIds.length > 1
          ? { apiClientIds: query.clientIds }
          : {}),
      status: query.status ?? undefined,
      latestOnly: query.latestOnly,
      query: query.query,
      cursor: query.cursor,
      limit: query.limit,
    };
    const page = query.query.q
      ? await store.searchDeliveries(input, context.req.raw.signal)
      : store.listDeliveries(input);
    const identities = adminOrderIdentities(dependencies.database, page.deliveries.map(item => item.orderId));
    const ignored = adminActiveIgnoredWorkItemIds(
      dependencies.database,
      "NOTIFICATION_FAILURE",
      page.deliveries.map(item => item.delivery.deliveryId),
    );
    return context.json({
      data: page.deliveries.map(item => ({
        ...serializeWebhookDeliverySummary(item, ignored.has(item.delivery.deliveryId), Boolean(context.get("adminToken"))),
        order_summary: identities.get(item.orderId) ?? null,
      })),
      page: {
        next_cursor: encodeWebhookDeliveryCursor(page.nextCursor, query.status, query.query, query.clientIds, query.latestOnly),
      },
    });
  });

  app.get(
    "/api/admin/v1/webhooks/deliveries/:deliveryId/attempts",
    adminSession,
    (context) => {
      const deliveryId = requireResourceId(
        context.req.param("deliveryId"),
        "webhook_delivery_not_found",
        "通知投递不存在",
      );
      const detail = requireWebhookStore(dependencies).delivery(deliveryId);
      if (!detail) {
        throw new HttpApiError(404, "webhook_delivery_not_found", "通知投递不存在");
      }
      return context.json({ data: detail.attempts.map(attempt =>
        serializeWebhookAttempt(attempt, Boolean(context.get("adminToken")))) });
    },
  );

  app.get(
    "/api/admin/v1/webhooks/deliveries/:deliveryId",
    adminSession,
    (context) => {
      const deliveryId = requireResourceId(
        context.req.param("deliveryId"),
        "webhook_delivery_not_found",
        "通知投递不存在",
      );
      const detail = requireWebhookStore(dependencies).delivery(deliveryId);
      if (!detail) {
        throw new HttpApiError(404, "webhook_delivery_not_found", "通知投递不存在");
      }
      const siteName = adminOrderIdentities(dependencies.database, [detail.event.orderId]).get(detail.event.orderId)?.site_name ?? null;
      const ignored = adminActiveIgnoredWorkItemIds(dependencies.database, "NOTIFICATION_FAILURE", [detail.delivery.deliveryId]);
      return context.json({ data: serializeWebhookDeliveryDetail(detail, siteName,
        ignored.has(detail.delivery.deliveryId), Boolean(context.get("adminToken"))) });
    },
  );

  app.post(
    "/api/admin/v1/webhooks/deliveries/:deliveryId/actions/redeliver",
    adminSession,
    financialWrite,
    async (context) => {
      const deliveryId = requireResourceId(
        context.req.param("deliveryId"),
        "webhook_delivery_not_found",
        "通知投递不存在",
      );
      const body = await readJson(context, webhookReplayRequestSchema, MAX_JSON_BODY_BYTES);
      const session = requireCurrentSession(context, dependencies.identity);
      const store = requireWebhookStore(dependencies);
      const result = store.replay({
        expectedClientId: context.get("adminSiteId"),
        redeliveryId: body.redelivery_id,
        deliveryId,
        actorId: session.session.username,
        reason: body.reason,
        activeAllowedOrigin: null,
        now: dependencies.clock?.() ?? Date.now(),
        requestId: context.get("requestId"),
        remoteAddressHash: dependencies.identity.sourceHash(
          remoteAddress(context, dependencies.config.trustedProxy),
        ),
      });
      notifyWebhookAvailable(dependencies, context);
      context.header(
        "location",
        administratorEndpoint(context, `/webhooks/deliveries/${encodeURIComponent(result.delivery.deliveryId)}`),
      );
      return context.json(
        {
          data: {
            delivery: serializeWebhookDelivery(result.delivery),
            replayed: result.replayed,
          },
        },
        result.replayed ? 200 : 201,
      );
    },
  );

  app.post(
    "/api/admin/v1/webhooks/deliveries/:deliveryId/actions/retry",
    adminSession,
    financialWrite,
    async (context) => {
      const deliveryId = requireResourceId(
        context.req.param("deliveryId"),
        "webhook_delivery_not_found",
        "通知投递不存在",
      );
      await readJson(context, webhookRetryRequestSchema, MAX_JSON_BODY_BYTES);
      const retryInput: SiteRetryWebhookInput = {
        ...settingsAuditContext(context, dependencies),
        deliveryId,
      };
      if (!dependencies.retryWebhookDelivery) {
        throw new HttpApiError(503, "webhook_unavailable", "通知投递服务未运行");
      }
      const delivery = dependencies.retryWebhookDelivery(retryInput);
      return context.json(
        {
          data: {
            delivery: serializeWebhookDelivery(delivery),
          },
        },
        202,
      );
    },
  );

  app.post(
    "/api/admin/v1/webhooks/deliveries/actions/batch-retry",
    adminSession,
    financialWrite,
    async (context) => {
      const body = await readJson(context, webhookBatchRetryRequestSchema, MAX_JSON_BODY_BYTES);
      const session = requireCurrentSession(context, dependencies.identity);
      if (!dependencies.retryWebhookDeliveriesBatch) {
        throw new HttpApiError(503, "webhook_unavailable", "通知投递服务未运行");
      }
      const result = dependencies.retryWebhookDeliveriesBatch({
        expectedClientId: context.get("adminSiteId"),
        deliveryIds: body.delivery_ids,
        actorId: session.session.username,
        requestId: context.get("requestId"),
        remoteAddressHash: dependencies.identity.sourceHash(
          remoteAddress(context, dependencies.config.trustedProxy),
        ),
      });
      return context.json(
        {
          data: serializeWebhookBatchRetryResult(result),
        },
        202,
      );
    },
  );

  app.post(
    "/api/admin/v1/webhooks/deliveries/actions/batch-redeliver",
    adminSession,
    financialWrite,
    async (context) => {
      const body = await readJson(context, webhookBatchRedeliverRequestSchema, MAX_JSON_BODY_BYTES);
      const session = requireCurrentSession(context, dependencies.identity);
      const store = requireWebhookStore(dependencies);
      const result = store.replayBatch({
        expectedClientId: context.get("adminSiteId"),
        operationId: body.operation_id,
        deliveryIds: body.delivery_ids,
        actorId: session.session.username,
        reason: body.reason,
        activeAllowedOrigin: null,
        now: dependencies.clock?.() ?? Date.now(),
        requestId: context.get("requestId"),
        remoteAddressHash: dependencies.identity.sourceHash(
          remoteAddress(context, dependencies.config.trustedProxy),
        ),
      });
      if (result.createdCount > 0) {
        notifyWebhookAvailable(dependencies, context);
      }
      return context.json(
        {
          data: serializeWebhookBatchRedeliverResult(result),
        },
        result.createdCount > 0 ? 201 : 200,
      );
    },
  );

  const apiFailureAuditLimiter = new ApiFailureAuditLimiter();
  const signedApi = (
    maximumBodyBytes: number,
    options?: { readonly requireDatabaseReady?: boolean },
  ) =>
    requireApiClient(
      dependencies,
      maximumBodyBytes,
      apiFailureAuditLimiter,
      apiPreAuthBudget,
      admitApiClient,
      options,
    );

  const nativeResult = (siteId: string, order: OrderProjection) =>
    dependencies.database.read(db => nativeOrder(db, siteId, order, dependencies.config.publicOrigin));

  app.post("/api/v2/orders", signedApi(64 * 1024, { requireDatabaseReady: true }), (context) => {
    requireJsonContentType(context);
    const request = parseJsonBytes(context.get("apiRawBody"), createOrderRequestSchema);
    const result = scopedOrders(dependencies, context).create(request, () => requirePaymentBackgroundReady(dependencies));
    if (result.created) {
      try {
        dependencies.onOrderAvailable?.(result.order.orderId);
      } catch (error) {
        console.error(JSON.stringify({ level: "error", event: "order_reconciliation_trigger_failed",
          request_id: context.get("requestId"), error_type: error instanceof Error ? error.name : "unknown_error" }));
      }
      context.header("location", `/api/v2/orders/${encodeURIComponent(result.order.orderId)}`);
    }
    const data = nativeResult(context.get("apiClientId"), result.order);
    return context.json({ data }, result.created ? 201 : 200);
  });

  app.get("/api/v2/orders", signedApi(0), (context) => {
    const query = orderListQuery.safeParse(Object.fromEntries(new URL(context.req.url).searchParams));
    if (!query.success) throw new HttpApiError(422, "validation_failed", "请检查订单筛选条件");
    return context.json(dependencies.database.read(db => nativeOrders(
      db, context.get("apiClientId"), dependencies.config.masterKey, query.data,
    )));
  });

  for (const byNumber of [true, false]) {
    const path = byNumber ? "/api/v2/orders/by-merchant-no/:merchantOrderNo" : "/api/v2/orders/:orderId";
    const identify = (context: Context<AppEnvironment>) => {
      if (!byNumber) return requireOrderId(context.req.param("orderId")!);
      const parsed = merchantOrderNumberSchema.safeParse(context.req.param("merchantOrderNo"));
      if (!parsed.success) throw orderNotFoundHttpError();
      return parsed.data;
    };
    app.get(path, signedApi(0), (context) => {
      const siteId = context.get("apiClientId");
      const identifier = identify(context);
      const orderId = dependencies.database.read(db => nativeOrderId(db, siteId, identifier, byNumber));
      if (!orderId) throw orderNotFoundHttpError();
      return context.json({ data: nativeResult(siteId, scopedOrders(dependencies, context).get(orderId)) });
    });
    app.post(path + "/actions/close", signedApi(0), (context) => {
      const order = scopedOrders(dependencies, context).closeNative(identify(context), byNumber);
      return context.json({ data: nativeResult(context.get("apiClientId"), order) });
    });
  }

  app.get("/api/v2/events", signedApi(0), (context) => {
    const query = eventListQuery.safeParse(Object.fromEntries(new URL(context.req.url).searchParams));
    if (!query.success) throw new HttpApiError(422, "validation_failed", "请检查事件筛选条件和游标");
    return context.json(dependencies.database.read(db => nativeEvents(
      db, context.get("apiClientId"), dependencies.config.masterKey, query.data,
    )));
  });

  app.get("/api/v2/events/:eventId", signedApi(0), (context) => {
    const id = requireResourceId(context.req.param("eventId"), "event_not_found", "通知事件不存在");
    const data = dependencies.database.read(db => nativeEvent(db, context.get("apiClientId"), id));
    if (!data) throw new HttpApiError(404, "event_not_found", "通知事件不存在");
    return context.json({ data });
  });

  app.post("/api/public/v1/checkouts/:token/check", async (context) => {
    requireSameOrigin(context, dependencies.config.publicOrigin);
    if (dependencies.demoMode) throw new HttpApiError(403, "origin_not_allowed", "当前操作不可用。");
    if (!await admitManualCheck(remoteAddress(context, dependencies.config.trustedProxy))) {
      throw new HttpApiError(429, "public_checkout_rate_limited", "手动核实过于频繁，请稍后重试", 5);
    }
    await readJson(context, emptyObjectSchema, 1024);
    const token = context.req.param("token");
    const { orderId, alipayAccountId, checkout: beforeCheck } = publicCheckout(dependencies, token);
    let checkout = beforeCheck;
    let verification = dependencies.checkoutVerification?.(orderId);
    if (checkout.checkout.status === "OPEN" && checkout.payment.status === "UNPAID") {
      requirePaymentEntryReady(dependencies, alipayAccountId);
      if (!dependencies.requestCheckoutVerification) throw new HttpApiError(503, "system_not_ready", "暂时无法发起付款核实");
      try { verification = dependencies.requestCheckoutVerification(orderId); }
      catch { throw new HttpApiError(503, "system_not_ready", "付款核实暂时不可用，请稍后重试"); }
      checkout = publicCheckout(dependencies, token).checkout;
    }
    const pending = checkout.checkout.status === "OPEN" && checkout.payment.status === "UNPAID" && verification && !["COMPLETED", "FAILED"].includes(verification.state);
    if (pending && verification) context.header("retry-after", String(Math.max(1, verification.retry_after_seconds)));
    return context.json({data:{...serializePublicCheckout(checkout),...(verification ? {verification} : {})}},pending ? 202 : 200);
  });

  app.get("/api/public/v1/checkouts/:token", async (context) => {
    const sourceAddress = remoteAddress(context, dependencies.config.trustedProxy);
    if (!await admitCheckout(sourceAddress)) {
      throw new HttpApiError(
        429,
        "public_checkout_rate_limited",
        "公开收银台请求过于频繁",
        1,
      );
    }
    const { checkout, orderId, alipayAccountId } = publicCheckout(dependencies, context.req.param("token"));
    if (checkout.paymentInstructions !== null) requirePaymentEntryReady(dependencies, alipayAccountId);
    const verification = dependencies.checkoutVerification?.(orderId);
    return context.json({ data: { ...serializePublicCheckout(checkout), ...(verification ? {verification} : {}) } });
  });

  app.get("/api/v2/system/status", signedApi(0), (context) => {
    if (dependencies.sites) {
      const clientId = context.get("apiClientId");
      const site = dependencies.sites.get(clientId);
      if (!site) throw new HttpApiError(401, "api_authentication_failed", "API 认证失败");
      let code: string | null = null;
      try {
        dependencies.sites.checkOrderAdmission(clientId, dependencies.clock?.() ?? Date.now());
        requirePaymentEntryReady(dependencies);
        if (dependencies.accountHealth) {
          const healthById = dependencies.accountHealthMap?.();
          const anyAccountReady = site.configuration.collection?.accounts.some((account) =>
            healthById
              ? Boolean(healthById.get(account.account_id)?.collectionReady)
              : dependencies.accountHealth!(account.account_id).collectionReady,
          );
          if (!anyAccountReady) {
            throw new HttpApiError(503, "alipay_accounts_unavailable", "这个网站的收款账号当前都不可用。");
          }
        }
      } catch (error) {
        if (error instanceof SiteError || error instanceof HttpApiError) code = error.code;
        else throw error;
      }
      return context.json({
        data: {
          channels: [ALIPAY_CHANNEL],
          order_ttl_seconds: site.configuration.policy.orders.order_ttl_seconds,
          status: code === null ? "ready" : "not_ready",
          code,
          client_id: site.apiClientId,
          site_id: site.clientId,
          accepting_orders: site.configuration.accepting_orders,
          notifications_enabled: Boolean(
            site.configuration.notifications_enabled &&
              site.configuration.notification_origin &&
              site.secrets.webhook_secret,
          ),
        },
      });
    }
    throw new HttpApiError(503, "system_not_configured", "收款系统尚未完成配置");
  });

  if (dependencies.sites) {
    const registered = [...app.routes];
    const scope: MiddlewareHandler<AppEnvironment> = async (context, next) => {
      const clientId = context.req.param("clientId")!;
      if (!siteClientIdSchema.safeParse(clientId).success || !dependencies.sites!.get(clientId)) throw new HttpApiError(404, "site_not_found", "业务网站不存在");
      const values = new URL(context.req.url).searchParams;
      if (values.has("api_client_id")) throw new HttpApiError(422, "validation_failed", "网站身份只能由路径指定");
      if (dependencies.demoMode && !["GET", "HEAD"].includes(context.req.method) && !context.req.path.endsWith("/orders/export")) throw new HttpApiError(403, "demo_read_only", "当前操作不可用。");
      context.set("adminSiteId", clientId);
      const auditScope = currentAuditContext();
      if (auditScope) {
        const site = dependencies.sites!.get(clientId);
        auditScope.siteId = clientId; auditScope.siteName = site?.configuration.name ?? null;
      }
      dependencies.database.read(db => {
        for (const [param, kind] of [["orderId", "order"], ["deliveryId", "delivery"], ["paymentMatchId", "match"], ["candidateId", "candidate"], ["exceptionId", "exception"]] as const) {
          const id = context.req.param(param); if (id) assertSiteResource(db, clientId, kind, id);
        }
        const order = values.get("order_id"); if (order) assertSiteOrder(db, clientId, order);
        const ledger = context.req.param("ledgerEntryId");
        if (ledger) {
          assertSiteLedger(db, clientId, ledger);
          if (!order && !db.prepare("SELECT 1 FROM (SELECT order_id FROM payment_matches WHERE ledger_entry_id = ? UNION SELECT order_id FROM match_candidates WHERE ledger_entry_id = ? UNION SELECT order_id FROM financial_exceptions WHERE ledger_entry_id = ?) e JOIN payment_orders o ON o.order_id = e.order_id WHERE o.api_client_id = ? LIMIT 1").get(ledger, ledger, ledger, clientId)) throw new HttpApiError(404, "ledger_entry_not_found", "请从本站订单选择共享流水");
        }
      });
      await next();
    };
    for (const [method, suffix] of SITE_ADMIN_ROUTES) {
      const controllers = registered.filter(route => route.method === method && route.path === "/api/admin/v1" + suffix).map(route => route.handler).filter(handler => handler !== adminSession);
      if (!controllers.length) throw new Error("missing website controller: " + suffix);
      app.on(method, "/api/admin/v1/sites/:clientId" + suffix, adminSession, scope, ...controllers);
    }
  }

  app.notFound((context) =>
    errorResponse(context, 404, "route_not_found", "请求的资源不存在"),
  );

  app.onError((error, context) => {
    if (error instanceof NativeCursorError) return errorResponse(context, error.expired ? 410 : 400,
      error.expired ? "cursor_expired" : "cursor_invalid", error.message);
    if (error instanceof DatabaseLeaseUnavailable) {
      context.header("retry-after", "5");
      return errorResponse(context, 503, "system_not_ready", "收款系统暂未就绪，请稍后重试");
    }
    if (error instanceof BackupDownloadError) return errorResponse(context, error.status, error.code, error.message);
    if (error instanceof MaintenanceError) return errorResponse(context, error.status, error.code, error.message);
    if (error instanceof EpayError) {
      return errorResponse(context, error.code === "epay_revision_conflict" ? 409 : 422, error.code, error.message);
    }
    if (error instanceof AlipayAccountError) {
      return errorResponse(context, error.code === "alipay_account_not_found" ? 404 : 409, error.code, error.message);
    }
    if (error instanceof CheckoutThemeError) {
      const codeMap = {
        theme_not_found: [404, "checkout_theme_not_found"],
        theme_revision_conflict: [409, "checkout_theme_revision_conflict"],
        theme_limit_exceeded: [409, "checkout_theme_limit_exceeded"],
        asset_owner_not_found: [404, "checkout_asset_owner_not_found"],
        asset_not_found: [404, "checkout_asset_not_found"],
        asset_invalid: [422, "checkout_asset_invalid"],
        asset_version_conflict: [409, "checkout_asset_version_conflict"],
      } as const;
      const [status, code] = codeMap[error.code];
      return errorResponse(context, status, code, error.message);
    }
    if (error instanceof WebhookTargetError) {
      return errorResponse(context, 422, error.code, "请填写本站允许的 HTTPS 通知地址。");
    }
    if (error instanceof SiteError) {
      if (error.retryAfterSeconds !== undefined) context.header("retry-after", String(error.retryAfterSeconds));
      const status = error.code === "site_not_found" ? 404 : error.code === "site_paused" || error.code === "site_order_limit_exceeded" ? 503 : error.code === "site_collection_required" || error.code === "site_collection_invalid" ? 422 : 409;
      return errorResponse(context, status, error.code, error.message,
        error.code === "site_client_id_conflict" ? { client_id: error.message } : undefined);
    }
    if (error instanceof AdminOperationError) return errorResponse(context, error.status, error.code, error.message);
    if (error instanceof ForwardedAddressError) {
      return errorResponse(
        context,
        400,
        "forwarded_header_invalid",
        "受信代理提供的 X-Forwarded-For 无效",
      );
    }
    if (error instanceof SettingsFieldError) {
      return errorResponse(context, 422, "settings_validation_failed", error.hint, { [error.field]: error.hint });
    }
    if (error instanceof SearchBusyError) {
      context.header("retry-after", "1");
      return errorResponse(context, 429, "api_rate_limited",
        context.req.path.endsWith("/orders/export") ? "导出繁忙，请稍后重试" : "搜索繁忙，请稍后重试");
    }
    if (error instanceof ListQueryError) return errorResponse(context, 422, "validation_failed", error.message);
    if (error instanceof HttpApiError) {
      if (error.retryAfterSeconds !== undefined) {
        context.header("retry-after", String(error.retryAfterSeconds));
      }
      return errorResponse(context, error.status, error.code, error.message, error.fields);
    }
    if (error instanceof IdentityError) {
      if (error.retryAfterSeconds !== undefined) {
        context.header("retry-after", String(error.retryAfterSeconds));
      }
      const status = identityStatus(error.code);
      return errorResponse(context, status, error.code, error.message);
    }
    if (error instanceof OrderError) {
      if (error.retryAfterSeconds !== undefined) {
        context.header("retry-after", String(error.retryAfterSeconds));
      }
      return errorResponse(context, orderStatus(error.code), error.code, error.message);
    }
    if (error instanceof ReconciliationError) {
      return errorResponse(
        context,
        reconciliationStatus(error.code),
        error.code,
        reconciliationMessage(error.code),
      );
    }
    if (error instanceof LedgerConflictError) {
      return errorResponse(
        context,
        ledgerConflictStatus(error.code),
        error.code,
        ledgerConflictMessage(error.code),
      );
    }
    if (error instanceof WebhookStoreError) {
      return errorResponse(
        context,
        webhookStoreStatus(error.code),
        error.code,
        webhookStoreMessage(error),
      );
    }
    if (error instanceof SettingsError) {
      return errorResponse(
        context,
        settingsStatus(error.code),
        error.code,
        error.message,
      );
    }

    console.error(
      JSON.stringify({
        level: "error",
        event: "http_request_failed",
        request_id: context.get("requestId"),
        message: error instanceof Error ? error.message : "unknown_error",
      }),
    );
    return errorResponse(context, 500, "internal_error", "服务器处理请求失败");
  });

  return app;
}

function requireAdminSession(identity: IdentityService, secureCookies: boolean): MiddlewareHandler<AppEnvironment> {
  return async (context, next) => {
    if (context.get("adminToken")) return next();
    const token = getCookie(context, sessionCookieName(secureCookies));
    // The console marks reads made without recent input, such as status polling.
    // They are served but do not postpone the idle expiry. Omitting the header
    // only restores the default, so it grants nothing to a caller.
    const unattended = ["GET", "HEAD"].includes(context.req.method) && context.req.header("x-perpay-unattended") === "1";
    const authenticated = token ? identity.authenticate(token, { touch: !unattended }) : undefined;
    if (!authenticated) throw new HttpApiError(401, "session_invalid", "会话不存在或已过期");
    context.set("adminSession", authenticated);
    const auditScope = currentAuditContext();
    if (auditScope) { auditScope.actorType = "ADMIN"; auditScope.actorId = authenticated.session.username; }
    await next();
  };
}

function requireFinancialWrite(
  identity: IdentityService,
  publicOrigin: string,
  secureCookies: boolean,
): MiddlewareHandler<AppEnvironment> {
  return async (context, next) => {
    if (!context.get("adminToken")) {
      requireSameOrigin(context, publicOrigin);
      requireCsrf(context, identity, secureCookies);
    }
    requireJsonContentType(context);
    await next();
  };
}

function publicCheckoutHelp(): string | null {
  return null;
}

function publicSystemName(dependencies: AppDependencies): string {
  try {
    return dependencies.settings?.display().systemName ?? "PerPay";
  } catch {
    return "PerPay";
  }
}

function publicCheckoutNotFoundDetail(dependencies: AppDependencies): string | null {
  try {
    return dependencies.settings?.display().checkoutNotFoundDetail ?? null;
  } catch {
    return null;
  }
}

function checkoutProductNameVisible(): boolean {
  return false;
}

function requireSettingsService(dependencies: AppDependencies): RuntimeSettingsService {
  if (!dependencies.settings) {
    throw new HttpApiError(503, "settings_unavailable", "运行配置服务不可用");
  }
  return dependencies.settings;
}

function expectedAssetVersion(context: Context<AppEnvironment>): string | null {
  const versions = context.req.queries("expected_version");
  const version = versions?.length === 1 ? versions[0] : undefined;
  if (version === "none") return null;
  if (!isCheckoutAssetVersion(version)) {
    throw new HttpApiError(422, "validation_failed", "请重新载入素材，核对版本后再操作。");
  }
  return version;
}

function settingsAuditContext(
  context: Context<AppEnvironment>,
  dependencies: AppDependencies,
) {
  const token = context.get("adminToken");
  if (token && !token.active()) throw new HttpApiError(401, "admin_token_invalid", "管理令牌无效或已过期。");
  return {
    actorId: token?.actorId ?? requireCurrentSession(context, dependencies.identity).session.username,
    expectedClientId: context.get("adminSiteId"),
    requestId: context.get("requestId"),
    remoteAddressHash: dependencies.identity.sourceHash(
      remoteAddress(context, dependencies.config.trustedProxy),
    ),
  };
}

async function settingsOperation<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof SettingsFieldError) throw error;
    if (error instanceof RangeError) {
      throw new HttpApiError(422, "settings_validation_failed", error.message);
    }
    throw error;
  }
}

function requireReconciliationStore(dependencies: AppDependencies): ReconciliationStore {
  if (!dependencies.reconciliation) {
    throw new HttpApiError(503, "reconciliation_unavailable", "对账服务不可用");
  }
  return dependencies.reconciliation;
}

function requireLedgerStore(dependencies: AppDependencies): LedgerStore {
  if (!dependencies.ledger) {
    throw new HttpApiError(503, "ledger_unavailable", "账务服务不可用");
  }
  return dependencies.ledger;
}

function requireWebhookStore(dependencies: AppDependencies): WebhookStore {
  if (!dependencies.webhookStore) {
    throw new HttpApiError(503, "webhook_unavailable", "通知服务不可用");
  }
  return dependencies.webhookStore;
}

function notifyWebhookAvailable(
  dependencies: AppDependencies,
  context: Context<AppEnvironment>,
): void {
  try {
    const result = dependencies.onWebhookAvailable?.();
    if (result) {
      void result.catch((error: unknown) => {
        console.error(JSON.stringify({
          level: "error",
          event: "webhook_scheduler_trigger_failed",
          request_id: context.get("requestId"),
          error_type: error instanceof Error ? error.name : "unknown_error",
        }));
      });
    }
  } catch (error) {
    console.error(JSON.stringify({
      level: "error",
      event: "webhook_scheduler_trigger_failed",
      request_id: context.get("requestId"),
      error_type: error instanceof Error ? error.name : "unknown_error",
    }));
  }
}

function requireCurrentSession(
  context: Context<AppEnvironment>,
  identity: IdentityService,
): AuthenticatedSession {
  const current = identity.authenticate(context.get("adminSession").token);
  if (!current) throw new HttpApiError(401, "session_invalid", "会话不存在或已过期");
  context.set("adminSession", current);
  return current;
}

function requireApiClient(
  dependencies: AppDependencies,
  maximumBodyBytes: number,
  failureAuditLimiter: ApiFailureAuditLimiter,
  preAuthBudget: PublicCheckoutRateLimiter,
  admitClient: (clientId: string) => Promise<boolean>,
  options?: { readonly requireDatabaseReady?: boolean },
): MiddlewareHandler<AppEnvironment> {
  return async (context, next) => {
    if (!dependencies.sites) {
      throw new HttpApiError(503, "system_not_configured", "收款系统尚未完成配置");
    }
    const sourceAddress = remoteAddress(context, dependencies.config.trustedProxy);
    if (!preAuthBudget.take(sourceAddress)) {
      throw new HttpApiError(429, "api_rate_limited", "API 请求过于频繁，请稍后重试", 1);
    }
    const authentication = readApiAuthentication(context);
    const target = originalRequestTarget(context);
    try {
      validateApiHeaderFormat(authentication);
      validateApiRequestTarget(target);
    } catch {
      throw new HttpApiError(401, "api_authentication_failed", "API 认证失败");
    }
    if (context.req.header("content-encoding") && context.req.header("content-encoding") !== "identity") {
      throw new HttpApiError(415, "unsupported_media_type", "不支持压缩的请求正文");
    }
    const body = await readBodyLimited(context, maximumBodyBytes);
    const nowMs = dependencies.apiClock?.() ?? Date.now();
    const verifiedAt = new Date(nowMs);
    let credential: ReturnType<SiteStore["credential"]>;
    try {
      credential = dependencies.sites.credential(authentication.clientId, authentication.keyId, nowMs);
    } catch (error) {
      if (!dependencies.database.probeHealth().ok) {
        throw new HttpApiError(503, "system_not_ready", "收款系统当前未就绪", 5);
      }
      throw error;
    }
    if (credential === null) {
      throw new HttpApiError(401, "api_authentication_failed", "API 认证失败");
    }
    const client = authentication.clientId === credential.apiClientId ? credential : undefined;
    if (!client) throw new HttpApiError(401, "api_authentication_failed", "API 认证失败");
    context.set("apiRawBody", body);

    let verified;
    try {
      verified = verifyApiRequestSignature({
        secret: credential.secret,
        method: context.req.method,
        target,
        body,
        authentication,
        now: verifiedAt,
      });
    } catch (error) {
      const errorCode = error instanceof ApiSignatureError ? error.code : "INVALID_SIGNATURE";
      auditApiFailure(
        dependencies.identity,
        failureAuditLimiter,
        client.clientId,
        "signature_invalid",
        context.get("requestId"),
        nowMs,
        errorCode,
      );
      throw new HttpApiError(401, "api_authentication_failed", "API 认证失败");
    }

    if (!await admitClient(client.clientId)) {
      throw new HttpApiError(429, "api_rate_limited", "API 请求过于频繁，请稍后重试", 1);
    }
    if (options?.requireDatabaseReady) {
      requirePaymentDatabaseReady(dependencies);
    }

    let nonceOutcome: "accepted" | "replayed" | "credential_mismatch";
    try {
      nonceOutcome = dependencies.identity.consumeApiNonceWithStatus(
        client.clientId,
        verified.nonce,
        verified.timestamp,
        client.keyVersion,
        client.secretFingerprint,
        // Grace or signature validity may have ended while this request waited.
        dependencies.apiClock?.() ?? Date.now(),
        dependencies.sites ? authentication.clientId : undefined,
      );
    } catch (error) {
      if (error instanceof IdentityError && error.code === "api_client_invalid") {
        throw new HttpApiError(401, "api_authentication_failed", "API 认证失败");
      }
      if (!dependencies.database.probeHealth().ok) {
        throw new HttpApiError(503, "system_not_ready", "收款系统当前未就绪", 5);
      }
      throw error;
    }
    if (nonceOutcome === "credential_mismatch") {
      throw new HttpApiError(401, "api_authentication_failed", "API 认证失败");
    }
    if (nonceOutcome === "replayed") {
      auditApiFailure(
        dependencies.identity,
        failureAuditLimiter,
        client.clientId,
        "nonce_replayed",
        context.get("requestId"),
        nowMs,
        "NONCE_REPLAYED",
      );
      throw new HttpApiError(409, "api_nonce_replayed", "请求 nonce 已被使用");
    }
    context.set("apiClientId", client.clientId);
    const query = new URL(context.req.url).searchParams;
    const names = [...query.keys()];
    if (names.length && ((context.req.method !== "GET" || !["/api/v2/orders", "/api/v2/events"].includes(context.req.path))
        || new Set(names).size !== names.length)) {
      throw new HttpApiError(400, "validation_failed", "请检查查询参数，不能重复提交同一字段。");
    }
    const auditScope = currentAuditContext();
    if (auditScope) {
      auditScope.actorType = "API_CLIENT"; auditScope.actorId = client.clientId;
      auditScope.siteId = client.clientId; auditScope.siteName = dependencies.sites?.get(client.clientId)?.configuration.name ?? null;
    }
    await next();
  };
}

function auditApiFailure(
  identity: IdentityService,
  limiter: ApiFailureAuditLimiter,
  clientId: string,
  reason: "signature_invalid" | "nonce_replayed",
  requestId: string,
  now: number,
  errorCode: string,
): void {
  const decision = limiter.record(`${clientId}\0${reason}`, now);
  if (!decision.audit) return;
  try {
    identity.auditApi({
      clientId,
      siteId: clientId,
      action: "api.authentication",
      outcome: "FAILURE",
      requestId,
      details: {
        reason,
        error_code: errorCode,
        suppressed_since_previous: decision.suppressed,
      },
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        level: "error",
        event: "api_authentication_audit_failed",
        request_id: requestId,
        message: error instanceof Error ? error.message : "unknown_error",
      }),
    );
  }
}

class ApiFailureAuditLimiter {
  static readonly WINDOW_MS = 60_000;
  static readonly MAX_BUCKETS = 1024;
  readonly #buckets = new Map<string, { windowStartedAt: number; count: number }>();

  record(key: string, now: number): { readonly audit: boolean; readonly suppressed: number } {
    const previous = this.#buckets.get(key);
    if (this.#buckets.size >= 256) {
      for (const [entryKey, entry] of this.#buckets) {
        if (
          entryKey !== key &&
          (now < entry.windowStartedAt || now - entry.windowStartedAt >= ApiFailureAuditLimiter.WINDOW_MS)
        ) {
          this.#buckets.delete(entryKey);
        }
      }
    }
    if (
      !previous ||
      now < previous.windowStartedAt ||
      now - previous.windowStartedAt >= ApiFailureAuditLimiter.WINDOW_MS
    ) {
      if (previous) {
        this.#buckets.delete(key);
      } else if (this.#buckets.size >= ApiFailureAuditLimiter.MAX_BUCKETS) {
        const oldest = this.#buckets.keys().next().value;
        if (oldest !== undefined) this.#buckets.delete(oldest);
      }
      this.#buckets.set(key, { windowStartedAt: now, count: 1 });
      return { audit: true, suppressed: Math.max(0, (previous?.count ?? 1) - 1) };
    }
    previous.count += 1;
    return { audit: false, suppressed: 0 };
  }
}

function requireSameOrigin(context: Context<AppEnvironment>, expectedOrigin: string): void {
  const origin = context.req.header("origin");
  if (origin !== expectedOrigin) {
    throw new HttpApiError(403, "origin_not_allowed", "请求来源不受信任");
  }
  const fetchSite = context.req.header("sec-fetch-site");
  if (fetchSite !== undefined && fetchSite !== "same-origin" && fetchSite !== "none") {
    throw new HttpApiError(403, "origin_not_allowed", "请求来源不受信任");
  }
}

function requireCsrf(
  context: Context<AppEnvironment>,
  identity: IdentityService,
  secureCookies: boolean,
): void {
  const csrf = context.req.header("x-csrf-token");
  const csrfCookie = getCookie(context, csrfCookieName(secureCookies));
  if (
    csrf === undefined ||
    csrfCookie === undefined ||
    csrf !== csrfCookie ||
    !identity.verifyCsrf(context.get("adminSession"), csrf)
  ) {
    throw new HttpApiError(403, "csrf_invalid", "CSRF 令牌无效");
  }
}

function requireJsonContentType(context: Context<AppEnvironment>): void {
  const contentType = context.req.header("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    throw new HttpApiError(415, "unsupported_media_type", "请求必须使用 application/json");
  }
}

async function readJson<T>(
  context: Context<AppEnvironment>,
  schema: z.ZodType<T>,
  maximumBytes: number,
): Promise<T> {
  const bytes = await readBodyLimited(context, maximumBytes);
  const parsed = parseJsonBytes(bytes, schema);
  const clientId = context.get("adminSiteId");
  if (clientId && parsed && typeof parsed === "object") {
    if ("api_client_id" in parsed || "api_client_ids" in parsed) throw new HttpApiError(422, "validation_failed", "网站身份只能由路径指定");
    if ([orderExportSchema, testPaymentRequestSchema, ignoreAllWorkItemsSchema, ignoreSelectedWorkItemsSchema].some(candidate => candidate as z.ZodType === schema)) {
      return { ...parsed, api_client_id: clientId };
    }
  }
  return parsed;
}

function parseJsonBytes<T>(bytes: Uint8Array, schema: z.ZodType<T>): T {
  let value: unknown;
  try {
    value = parseStrictJson(bytes);
  } catch (error) {
    if (error instanceof StrictJsonError && error.code === "DUPLICATE_KEY") {
      throw new HttpApiError(400, "duplicate_json_key", "请求体包含重复 JSON 字段");
    }
    throw new HttpApiError(400, "invalid_json", "请求体不是有效 JSON");
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    if ((schema as z.ZodType) === collectionPolicyInputSchema) {
      const timingHints = {
        scan_interval_seconds: "常规查账间隔须为 5～3600 秒的整数。",
        active_scan_interval_seconds: "活跃查账间隔须为 5～3600 秒的整数，且不能大于常规查账间隔。",
        minimum_scan_interval_seconds: "最小查账间隔须为 5～3600 秒且不能大于活跃查账间隔。",
        safety_lag_seconds: "查账延迟须为 5～300 秒的整数，且不能超过查账有效时限。",
        maximum_success_age_seconds: "查账有效时限须为 10～86400 秒的整数，且至少要是常规查账间隔的两倍。",
      };
      for (const [field, hint] of Object.entries(timingHints)) {
        if (parsed.error.issues.some((issue) => issue.path[0] === field)) throw new SettingsFieldError(field, hint);
      }
    }
    if ((schema as z.ZodType) === adminAccessInputSchema) {
      throw new SettingsFieldError("cidrs", parsed.error.issues[0]?.message ?? "白名单格式错误");
    }
    if ([createSiteInputSchema, changeSiteClientIdInputSchema, updateSiteInputSchema, updateSiteDefaultsInputSchema, createAlipayAccountInputSchema, updateAlipayAccountInputSchema].some(candidate => (candidate as z.ZodType) === schema)) {
      const issue = parsed.error.issues[0];
      if (issue?.path.length) throw new SettingsFieldError(issue.path.join("."), issue.message);
    }
    if ((schema as z.ZodType) === createOrderRequestSchema) {
      const fields: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path.length > 0 ? issue.path.join(".") : "_root";
        if (!(key in fields)) fields[key] = issue.message;
        if (Object.keys(fields).length >= 20) break;
      }
      throw new HttpApiError(422, "validation_failed", "请求字段校验失败", undefined, fields);
    }
    throw new HttpApiError(422, "validation_failed", "请求字段校验失败");
  }
  return parsed.data;
}

async function readBodyLimited(
  context: Context<AppEnvironment>,
  maximumBytes: number,
): Promise<Buffer> {
  const contentLength = parseContentLength(context.req.header("content-length"));
  if (contentLength !== undefined && contentLength > maximumBytes) {
    throw new HttpApiError(413, "request_body_too_large", "请求体超过允许大小");
  }

  const body = context.req.raw.body;
  if (body === null) return Buffer.alloc(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      totalBytes += result.value.byteLength;
      if (totalBytes > maximumBytes) {
        await reader.cancel().catch(() => undefined);
        throw new HttpApiError(413, "request_body_too_large", "请求体超过允许大小");
      }
      chunks.push(result.value);
    }
  } catch (error) {
    if (error instanceof HttpApiError) throw error;
    throw new HttpApiError(400, "request_body_unreadable", "无法读取请求体");
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, totalBytes);
}

function originalRequestTarget(context: Context<AppEnvironment>): string {
  const incomingTarget = context.env?.incoming?.url;
  if (typeof incomingTarget === "string") return incomingTarget;
  const url = new URL(context.req.url);
  return `${url.pathname}${url.search}`;
}

function setAuthenticationCookies(
  context: Context<AppEnvironment>,
  sessionToken: string,
  csrfToken: string,
  secure: boolean,
  maxAgeSeconds = SESSION_COOKIE_MAX_AGE_SECONDS,
): void {
  setCookie(context, sessionCookieName(secure), sessionToken, {
    path: "/",
    httpOnly: true,
    secure,
    sameSite: "Strict",
    maxAge: maxAgeSeconds,
    priority: "High",
  });
  setCookie(context, csrfCookieName(secure), csrfToken, {
    path: "/",
    httpOnly: false,
    secure,
    sameSite: "Strict",
    maxAge: maxAgeSeconds,
    priority: "High",
  });
}

function clearAuthenticationCookies(context: Context<AppEnvironment>, secure: boolean): void {
  context.header("clear-site-data", '"cookies", "cache"');
  deleteCookie(context, sessionCookieName(secure), {
    path: "/",
    secure,
    sameSite: "Strict",
  });
  deleteCookie(context, csrfCookieName(secure), {
    path: "/",
    secure,
    sameSite: "Strict",
  });
}

function sessionCookieName(secure: boolean): string {
  return secure ? SECURE_SESSION_COOKIE : SESSION_COOKIE;
}

function csrfCookieName(secure: boolean): string {
  return secure ? SECURE_CSRF_COOKIE : CSRF_COOKIE;
}

function readApiAuthentication(context: Context<AppEnvironment>): ApiRequestAuthentication {
  const clientId = context.req.header("x-perpay-client-id");
  const keyId = context.req.header("x-perpay-key-id");
  const timestamp = context.req.header("x-perpay-timestamp");
  const nonce = context.req.header("x-perpay-nonce");
  const signature = context.req.header("x-perpay-signature");
  if (!keyId || !clientId || !timestamp || !nonce || !signature || context.req.header("x-perpay-signature-version") !== undefined) {
    throw new HttpApiError(401, "api_authentication_failed", "API 认证失败");
  }
  return { keyId, clientId, timestamp, nonce, signature };
}

function clientUserAgent(context: Context<AppEnvironment>): string | undefined {
  const ua = context.req.header("user-agent");
  if (ua) return ua;
  const parts = [
    context.req.header("sec-ch-ua"),
    context.req.header("sec-ch-ua-platform"),
    context.req.header("sec-ch-ua-mobile"),
  ].filter((value): value is string => Boolean(value));
  return parts.length > 0 ? parts.join(" ") : undefined;
}

function identityContext(
  context: Context<AppEnvironment>,
  trustedProxy: TrustedProxyPolicy,
): {
  readonly requestId: string;
  readonly sourceAddress: string;
  readonly userAgent: string | undefined;
} {
  return {
    requestId: context.get("requestId"),
    sourceAddress: remoteAddress(context, trustedProxy),
    userAgent: clientUserAgent(context),
  };
}

function remoteAddress(
  context: Context<AppEnvironment>,
  trustedProxy: TrustedProxyPolicy,
): string {
  let peerAddress: string | undefined;
  try {
    peerAddress = getConnInfo(context).remote.address;
  } catch {
    peerAddress = undefined;
  }
  return resolveForwardedClientAddress(
    trustedProxy,
    peerAddress,
    context.req.header("x-forwarded-for"),
  );
}

function captureCheckoutAuditContext(dependencies: AppDependencies, token: string): void {
  const scope = currentAuditContext();
  if (!scope) return;
  // Pure lookup: audit enrichment must not invoke a lazy expiry or verification path.
  try {
    const row = dependencies.database.read(db => db.prepare(`SELECT orders.order_id, orders.api_client_id,
      json_extract(sites.configuration, '$.name') AS site_name FROM checkout_sessions checkout
      JOIN payment_orders orders USING(order_id) LEFT JOIN sites ON sites.client_id = orders.api_client_id
      WHERE checkout.token_digest = ?`).get(digestCheckoutToken(token)));
    if (row) {
      scope.siteId = String(row.api_client_id); scope.siteName = typeof row.site_name === "string" ? row.site_name : null;
      scope.subjectType = "order"; scope.subjectId = String(row.order_id);
    }
  } catch { /* A failed metadata lookup does not change a checkout result. */ }
}

function currentLedgerHealth(
  dependencies: AppDependencies,
  runtime: PaymentRuntimeStatus,
): RevisionedLedgerHealth {
  if (dependencies.ledgerHealth) {
    const health = dependencies.ledgerHealth();
    return {
      ...health,
      paymentRevision:
        health.paymentRevision ?? runtime.paymentRevision,
    };
  }
  return disabledLedgerHealth;
}

function currentReconciliationHealth(
  dependencies: AppDependencies,
  runtime: PaymentRuntimeStatus,
): RevisionedReconciliationHealth {
  if (dependencies.reconciliationHealth) {
    const health = dependencies.reconciliationHealth();
    return {
      ...health,
      paymentRevision:
        health.paymentRevision ?? runtime.paymentRevision,
    };
  }
  return disabledReconciliationHealth;
}

function currentRuntimeStatus(dependencies: AppDependencies): PaymentRuntimeStatus {
  if (dependencies.runtimeStatus) return dependencies.runtimeStatus();
  const snapshot = dependencies.settings?.instanceSnapshot();
  const accounts = dependencies.alipayAccounts?.store().snapshots()
    ?? dependencies.settings?.accountService()?.store().snapshots()
    ?? [];
  const primaryAccount =
    accounts.find(account => account.enabled && account.configured && isProductionProvider(account.provider))
    ?? accounts.find(account => isProductionProvider(account.provider))
    ?? null;
  const provider = primaryAccount?.provider ?? null;
  return {
    configured: accounts.some(account => account.environment === "PRODUCTION" && account.configured && account.enabled && isProductionProvider(account.provider)),
    transitioning: false,
    paymentRevision: snapshot?.paymentRevision ?? 0,
    activeProviderAccountKey: primaryAccount?.providerAccountKey ?? null,
    scanIntervalMilliseconds: provider?.scanIntervalMilliseconds ?? null,
    maximumSuccessAgeMilliseconds: provider?.maximumSuccessAgeMilliseconds ?? null,
  };
}

interface OperationalSummaries {
  readonly workItems: AdminWorkItemSummary | null;
  readonly conflicts: LedgerConflictSummary | null;
  readonly exceptions: FinancialExceptionSummary | null;
  readonly unavailable: boolean;
}

function recordDeduplicatedAdminAudit(
  dependencies: AppDependencies,
  context: Context<AppEnvironment>,
  input: {
    readonly actorId: string;
    readonly action: string;
    readonly subjectType: string;
    readonly subjectId: string;
    readonly dedupeSql: string;
    readonly dedupeKey: string;
    readonly failureEvent: string;
    readonly details: Record<string, unknown>;
  },
): void {
  try {
    dependencies.database.write((connection) => {
      if (connection.prepare(input.dedupeSql).get(input.dedupeKey)) return;
      appendAuditEvent(connection, {
        occurredAt: dependencies.clock?.() ?? Date.now(),
        actorType: "ADMIN",
        actorId: input.actorId,
        action: input.action,
        outcome: "SUCCESS",
        subjectType: input.subjectType,
        subjectId: input.subjectId,
        requestId: context.get("requestId"),
        context: { siteId: null, siteName: null },
        details: input.details,
      });
    });
  } catch (error) {
    console.error(JSON.stringify({
      level: "error",
      event: input.failureEvent,
      request_id: context.get("requestId"),
      error_type: error instanceof Error ? error.name : "unknown_error",
    }));
    dependencies.activity?.record({
      action: input.action,
      sourceType: "HTTP",
      actorType: "ADMIN",
      actorId: input.actorId,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      details: input.details,
    });
  }
}

function operationalSummaries(
  dependencies: AppDependencies,
  databaseReady: boolean,
  includeWorkItems = true,
): OperationalSummaries {
  if (!databaseReady) {
    return { conflicts: null, exceptions: null, workItems: null, unavailable: false };
  }
  let conflicts: LedgerConflictSummary | null = null;
  let exceptions: FinancialExceptionSummary | null = null;
  let unavailable = false;
  const providerAccountKey = dependencies.alipayAccounts ? null : currentRuntimeStatus(dependencies).activeProviderAccountKey;
  if (dependencies.ledger) {
    try {
      conflicts = dependencies.alipayAccounts || providerAccountKey
        ? dependencies.ledger.conflictSummary(providerAccountKey)
        : null;
    } catch {
      unavailable = true;
    }
  }
  if (dependencies.reconciliation) {
    try {
      exceptions = dependencies.alipayAccounts || providerAccountKey
        ? dependencies.reconciliation.exceptionSummary(providerAccountKey)
        : null;
    } catch {
      unavailable = true;
    }
  }
  let workItems: AdminWorkItemSummary | null = null;
  if (includeWorkItems) {
    try {
      workItems = adminWorkItemSummary(dependencies.database);
    } catch {
      unavailable = true;
    }
  }
  return { conflicts, exceptions, workItems, unavailable };
}

function serializeAlipayAccount(
  account: AlipayAccountView,
  dependencies: AppDependencies,
  healthById?: ReadonlyMap<string, { state: string; lastSuccessAt: number | null; lastErrorCode: string | null; collectionReady: boolean }>,
) {
  const health = healthById?.get(account.id) ?? dependencies.accountHealth?.(account.id);
  return { ...account, ...(health ? { health: { state: health.state, last_success_at: nullableIsoTime(health.lastSuccessAt), last_error_code: health.lastErrorCode, collection_ready: health.collectionReady }, manual_scan: dependencies.ledgerManualScan?.(account.id) } : {}) };
}

function readUnpaidOrdersCount(database: AppDatabase, databaseOk: boolean, now: number): number | undefined {
  if (!databaseOk) return undefined;
  try {
    return database.read((connection) => {
      const row = connection
        .prepare(
          "SELECT COUNT(*) AS count FROM payment_orders WHERE payment_status = 'UNPAID' AND checkout_status = 'OPEN' AND +expires_at > ?",
        )
        .get(now) as { count: bigint | number } | undefined;
      return row ? Number(row.count) : 0;
    });
  } catch {
    return undefined;
  }
}

async function systemStatus(dependencies: AppDependencies, administrator = false) {
  const database = dependencies.database.health();
  if (database.ok) {
    try {
      await warmWorkItemsIndex(dependencies.database);
    } catch {
      // Operational summaries report database unavailability if the connection closes mid-warmup.
    }
  }
  // Warming yields between slices. Capture all live counts after the last yield.
  const runtime = currentRuntimeStatus(dependencies);
  const ledger = currentLedgerHealth(dependencies, runtime);
  const reconciliation = currentReconciliationHealth(dependencies, runtime);
  const webhook = dependencies.webhookHealth?.() ?? disabledWebhookHealth;
  const accountHealthById = dependencies.accountHealthMap?.();
  const collection = collectionFreshness(dependencies, runtime, ledger, accountHealthById);
  const confirmation = confirmationFreshness(dependencies, runtime, reconciliation);
  const operations = operationalSummaries(dependencies, database.ok);
  const unpaidOrders = readUnpaidOrdersCount(
    dependencies.database,
    database.ok,
    dependencies.clock?.() ?? Date.now(),
  );
  const webhookStatusCounts =
    database.ok &&
    webhook.enabled &&
    dependencies.webhookStore &&
    (webhook.queuedDeliveries === undefined ||
      webhook.leasedDeliveries === undefined ||
      webhook.retryWaitDeliveries === undefined)
      ? (() => {
          try {
            return dependencies.webhookStore!.detailedCounts({ activePendingOnly: true });
          } catch {
            return undefined;
          }
        })()
      : undefined;
  // Capture diagnostics with the same synchronous runtime snapshot before awaiting backup I/O.
  const diagnostics = administrator ? ledgerDiagnostics(dependencies, runtime, ledger) : undefined;
  const manualScan = administrator ? currentLedgerManualScan(dependencies, database.ok) : undefined;
  const backup = await currentBackupHealth(dependencies);
  const configured = dependencies.identity.isInitialized() && runtime.configured;
  const ready = database.ok && configured && !runtime.transitioning &&
    collection.ready && confirmation.ready;
  const degraded = ready && (
    isBackgroundHealthDegraded(ledger, collection.ready) ||
    isBackgroundHealthDegraded(reconciliation) ||
    (webhook.lastErrorCode !== "webhook_delivery_failed" && isBackgroundHealthDegraded(webhook)) ||
    (backup.enabled && !backup.ok) ||
    operations.unavailable ||
    (operations.conflicts?.open ?? 0) > 0 ||
    (operations.exceptions?.open ?? 0) > 0
  );
  return {
    status: ready ? (degraded ? "degraded" : "ready") : "not_ready",
    version: APP_VERSION,
    instance_id: dependencies.database.instanceId(),
    ...(administrator ? { public_origin: dependencies.config.publicOrigin } : {}),
    initialized: dependencies.identity.isInitialized(),
    configured,
    settings_revision: dependencies.settings?.status().revision ?? null,
    payment_revision: runtime.paymentRevision,
    provider_account_key: runtime.activeProviderAccountKey,
    database,
    ledger: {
      ...serializeLedgerHealth(ledger, collection),
      ...(diagnostics ? { diagnostics } : {}),
      ...(manualScan ? { manual_scan: manualScan } : {}),
      conflicts: serializeLedgerConflictSummary(operations.conflicts),
    },
    reconciliation: {
      ...serializeReconciliationHealth(reconciliation, confirmation, unpaidOrders),
      exceptions: serializeFinancialExceptionSummary(operations.exceptions),
    },
    webhook: serializeWebhookHealth(webhook, webhookStatusCounts),
    work_items: operations.workItems,
    ...(dependencies.settings ? { backup_policy: dependencies.settings.publicView().backup } : {}),
    ...(administrator && dependencies.alipayAccounts ? { alipay_accounts: dependencies.alipayAccounts.list().map(account => serializeAlipayAccount(account, dependencies, accountHealthById)) } : {}),
    backup,
  };
}

function currentLedgerManualScan(dependencies: AppDependencies, databaseOk: boolean): LedgerManualScanStatus {
  let status: LedgerManualScanStatus;
  try {
    status = dependencies.ledgerManualScan?.() ?? { available: false, unavailable_reason: "not_configured", request: null };
  } catch {
    status = { available: false, unavailable_reason: "storage_unavailable", request: null };
  }
  const reason = dependencies.demoMode ? "demo_read_only" : !databaseOk ? "database_unavailable"
    : !dependencies.requestLedgerScan && status.available ? "stopped" : status.unavailable_reason;
  return { ...status, available: status.available && reason === null, unavailable_reason: reason };
}

function ledgerDiagnostics(
  dependencies: AppDependencies,
  runtime: PaymentRuntimeStatus,
  health: RevisionedLedgerHealth,
): LedgerDiagnostics {
  const unavailable: LedgerDiagnostics = {
    available: false, consecutive_failures: null, latest_failure: null,
    in_flight: health.inFlight, next_retry_at: null,
  };
  try {
    if (!runtime.activeProviderAccountKey) {
      return { ...unavailable, available: true, consecutive_failures: 0 };
    }
    const persisted = readLedgerFailureDiagnostic(dependencies.database, runtime.activeProviderAccountKey);
    const scheduled = health.enabled && !health.inFlight && health.state !== "stopped" &&
      !runtime.transitioning && health.paymentRevision === runtime.paymentRevision
      ? dependencies.ledgerNextRunAt?.() ?? null : null;
    return {
      available: true, consecutive_failures: persisted.consecutiveFailures,
      latest_failure: persisted.latestFailure, in_flight: health.inFlight,
      next_retry_at: scheduled !== null && Number.isSafeInteger(scheduled) && scheduled > 0
        ? new Date(scheduled).toISOString() : null,
    };
  } catch { return unavailable; }
}

function isBackgroundHealthDegraded(health: {
  readonly enabled: boolean;
  readonly state: string;
  readonly lastErrorCode: string | null;
  readonly consecutiveFailures: number;
}, normalCollectionReady = false): boolean {
  const compensationProgress = normalCollectionReady && health.lastErrorCode === "compensation_continuation";
  return health.enabled && (
    health.state === "degraded" ||
    (health.state === "catching_up" && !compensationProgress) ||
    health.state === "stopped" ||
    (health.lastErrorCode !== null && !compensationProgress) ||
    health.consecutiveFailures > 0
  );
}

// The old session's short-lived receipt is served by MaintenanceController before this route.
function authenticatedJob(job: import("../maintenance/model.ts").MaintenanceJob | null) {
  if (!job?.result?.requires_login) return job;
  return { ...job, result: { ...job.result, requires_login: false } };
}

async function currentBackupHealth(dependencies: AppDependencies) {
  if (!dependencies.backupHealth) return disabledBackupHealth;
  try {
    const health = await dependencies.backupHealth();
    const applicationInstanceId = dependencies.database.instanceId();
    const instanceMatches = health.instance_id === null
      ? null
      : health.instance_id === applicationInstanceId;
    const ok = health.ok && instanceMatches === true;
    const backupAvailable = health.backup_available && instanceMatches !== false;
    return Object.freeze({
      enabled: true,
      ...health,
      ok,
      status: ok ? "healthy" as const : "unhealthy" as const,
      backup_available: backupAvailable,
      instance_matches: instanceMatches,
    });
  } catch {
    return Object.freeze({
      ...disabledBackupHealth,
      enabled: true,
      ok: false,
      status: "unavailable" as const,
    });
  }
}

interface CollectionFreshness {
  readonly ready: boolean;
  readonly lastSuccessAgeMilliseconds: number | null;
  readonly maximumSuccessAgeMilliseconds: number | null;
}

function collectionFreshness(
  dependencies: AppDependencies,
  runtime: PaymentRuntimeStatus,
  health: RevisionedLedgerHealth,
  accountHealthById?: ReadonlyMap<string, { state: string; lastSuccessAt: number | null; lastErrorCode: string | null; collectionReady: boolean }>,
): CollectionFreshness {
  const maximumSuccessAgeMilliseconds = runtime.maximumSuccessAgeMilliseconds;
  if (dependencies.accountHealth && dependencies.alipayAccounts) {
    const resolvedMap = accountHealthById ?? dependencies.accountHealthMap?.();
    const ready = resolvedMap
      ? Array.from(resolvedMap.values()).some(item => item.collectionReady)
      : dependencies.alipayAccounts.list().some(account => dependencies.accountHealth!(account.id).collectionReady);
    const age = health.lastSuccessAt === null ? null : (dependencies.clock?.() ?? Date.now()) - health.lastSuccessAt;
    return { ready, lastSuccessAgeMilliseconds: age !== null && age >= 0 ? age : null, maximumSuccessAgeMilliseconds };
  }
  if (
    !runtime.configured ||
    runtime.transitioning ||
    maximumSuccessAgeMilliseconds === null ||
    !health.enabled ||
    health.paymentRevision !== runtime.paymentRevision
  ) {
    return {
      ready: false,
      lastSuccessAgeMilliseconds: null,
      maximumSuccessAgeMilliseconds,
    };
  }
  if (health.lastSuccessAt === null) {
    return {
      ready: false,
      lastSuccessAgeMilliseconds: null,
      maximumSuccessAgeMilliseconds,
    };
  }
  const now = dependencies.clock?.() ?? Date.now();
  if (!Number.isSafeInteger(now) || now < 0) {
    return {
      ready: false,
      lastSuccessAgeMilliseconds: null,
      maximumSuccessAgeMilliseconds,
    };
  }
  const successAge = now - health.lastSuccessAt;
  const validAge = Number.isSafeInteger(successAge) && successAge >= 0;
  return {
    ready:
      health.state !== "stopped" &&
      validAge &&
      successAge <= maximumSuccessAgeMilliseconds,
    lastSuccessAgeMilliseconds: validAge ? successAge : null,
    maximumSuccessAgeMilliseconds,
  };
}

interface ConfirmationFreshness {
  readonly ready: boolean;
  readonly lastSuccessAgeMilliseconds: number | null;
  readonly maximumSuccessAgeMilliseconds: number | null;
}

function confirmationFreshness(
  dependencies: AppDependencies,
  runtime: PaymentRuntimeStatus,
  health: RevisionedReconciliationHealth,
): ConfirmationFreshness {
  const maximumSuccessAgeMilliseconds = runtime.maximumSuccessAgeMilliseconds;
  if (
    (!dependencies.accountHealth && !runtime.configured) ||
    runtime.transitioning ||
    maximumSuccessAgeMilliseconds === null ||
    !health.enabled ||
    (!dependencies.accountHealth && health.paymentRevision !== runtime.paymentRevision) ||
    health.state === "stopped" ||
    health.lastSuccessAt === null
  ) {
    return {
      ready: false,
      lastSuccessAgeMilliseconds: null,
      maximumSuccessAgeMilliseconds,
    };
  }
  const now = dependencies.clock?.() ?? Date.now();
  if (!Number.isSafeInteger(now) || now < 0) {
    return {
      ready: false,
      lastSuccessAgeMilliseconds: null,
      maximumSuccessAgeMilliseconds,
    };
  }
  const successAge = now - health.lastSuccessAt;
  const validAge = Number.isSafeInteger(successAge) && successAge >= 0;
  return {
    ready: validAge && successAge <= maximumSuccessAgeMilliseconds,
    lastSuccessAgeMilliseconds: validAge ? successAge : null,
    maximumSuccessAgeMilliseconds,
  };
}

function requirePaymentEntryReady(dependencies: AppDependencies, alipayAccountId?: string): void {
  requirePaymentDatabaseReady(dependencies);
  const runtime = currentRuntimeStatus(dependencies);
  requirePaymentBackgroundReady(dependencies, runtime);
  if (alipayAccountId && dependencies.accountHealth) {
    const health = dependencies.accountHealth(alipayAccountId);
    const age = health.lastSuccessAt === null ? Infinity : (dependencies.clock?.() ?? Date.now()) - health.lastSuccessAt;
    const maximum = runtime.maximumSuccessAgeMilliseconds ?? 0;
    const hasBlockingError = health.lastErrorCode !== null && health.lastErrorCode !== "compensation_continuation";
    if (["unconfigured", "transitioning", "stopped"].includes(health.state) || hasBlockingError || age < 0 || age > maximum) {
      throw new HttpApiError(503, "reconciliation_not_ready", "这笔订单的收款账号暂时无法查账，请稍后重试。", 5);
    }
  }
}

function requirePaymentDatabaseReady(dependencies: AppDependencies): void {
  if (!dependencies.database.health().ok) {
    throw new HttpApiError(
      503,
      "system_not_ready",
      "收款系统当前未就绪",
      5,
    );
  }
}

function requirePaymentBackgroundReady(dependencies: AppDependencies, runtime = currentRuntimeStatus(dependencies)): void {
  if (!dependencies.identity.isInitialized() || (!dependencies.accountHealth && !runtime.configured)) {
    throw new HttpApiError(
      503,
      "system_not_configured",
      "收款系统尚未完成配置",
      5,
    );
  }
  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((runtime.scanIntervalMilliseconds ?? 5_000) / 1_000),
  );
  if (!dependencies.accountHealth && !collectionFreshness(dependencies, runtime, currentLedgerHealth(dependencies, runtime)).ready) {
    throw new HttpApiError(
      503,
      "reconciliation_not_ready",
      "查账和自动确认收款尚未就绪",
      retryAfterSeconds,
    );
  }
  const reconciliation = currentReconciliationHealth(dependencies, runtime);
  if (confirmationFreshness(dependencies, runtime, reconciliation).ready) return;
  throw new HttpApiError(
    503,
    "reconciliation_not_ready",
    "自动确认收款没有近期成功运行记录",
    retryAfterSeconds,
  );
}

function parseContentLength(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^(?:0|[1-9][0-9]*)$/.test(value)) {
    throw new HttpApiError(400, "invalid_content_length", "Content-Length 无效");
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new HttpApiError(400, "invalid_content_length", "Content-Length 无效");
  }
  return parsed;
}

function identityStatus(code: IdentityError["code"]): 401 | 403 | 409 | 429 | 503 {
  switch (code) {
    case "invalid_credentials":
    case "session_invalid":
    case "api_client_invalid":
      return 401;
    case "csrf_invalid":
    case "current_password_incorrect":
      return 403;
    case "password_unchanged":
    case "api_nonce_replayed":
    case "identity_already_initialized":
      return 409;
    case "auth_rate_limited":
      return 429;
    case "identity_not_initialized":
    case "password_work_busy":
      return 503;
  }
}

function orderStatus(code: OrderErrorCode): 404 | 409 | 422 | 503 {
  switch (code) {
    case "order_not_found":
    case "checkout_not_found":
      return 404;
    case "idempotency_conflict":
    case "merchant_order_no_conflict":
    case "order_archived":
    case "order_close_not_allowed":
      return 409;
    case "amount_slots_exhausted":
    case "alipay_accounts_unavailable":
    case "order_clock_unavailable":
    case "system_not_configured":
      return 503;
    case "webhook_disabled":
    case "webhook_target_invalid":
    case "webhook_target_not_allowed":
    case "no_eligible_amount":
    case "return_url_invalid":
    case "return_url_not_allowed":
      return 422;
  }
}

function settingsStatus(code: SettingsError["code"]): 409 | 422 | 503 {
  switch (code) {
    case "provider_application_key_missing":
    case "provider_application_key_verification_failed":
      return 422;
    case "settings_revision_conflict":
    case "provider_switch_blocked":
    case "provider_application_key_rotation_not_supported":
    case "provider_application_key_change_pending":
    case "provider_application_key_change_conflict":
      return 409;
    case "settings_not_configured":
      return 503;
  }
}

function reconciliationStatus(code: ReconciliationErrorCode): 404 | 409 | 503 {
  switch (code) {
    case "candidate_not_found":
    case "match_not_found":
      return 404;
    case "match_state_conflict":
    case "candidate_set_changed":
    case "operation_conflict":
      return 409;
    case "financial_clock_unavailable":
      return 503;
  }
}

function reconciliationMessage(code: ReconciliationErrorCode): string {
  switch (code) {
    case "candidate_not_found":
      return "可能匹配的记录或订单不存在";
    case "match_not_found":
      return "收款关联不存在";
    case "match_state_conflict":
      return "资金事实或处理状态已经变化";
    case "candidate_set_changed":
      return "可能匹配的记录集合已经变化，请刷新后重新判断";
    case "operation_conflict":
      return "资金操作编号已用于不同请求";
    case "financial_clock_unavailable":
      return "资金操作时钟暂时不可用";
  }
}

function ledgerConflictStatus(code: LedgerConflictError["code"]): 404 | 409 {
  switch (code) {
    case "ledger_conflict_not_found":
      return 404;
    case "ledger_conflict_state_conflict":
    case "ledger_conflict_action_not_allowed":
    case "ledger_conflict_operation_conflict":
      return 409;
  }
}

function ledgerConflictMessage(code: LedgerConflictError["code"]): string {
  switch (code) {
    case "ledger_conflict_not_found":
      return "账本冲突不存在";
    case "ledger_conflict_state_conflict":
      return "账本冲突处理状态已经变化";
    case "ledger_conflict_action_not_allowed":
      return "该账本冲突不允许执行此处理动作";
    case "ledger_conflict_operation_conflict":
      return "账本冲突处理编号已用于不同请求";
  }
}

function webhookStoreStatus(
  code: WebhookStoreError["code"],
): 404 | 409 | 503 {
  switch (code) {
    case "webhook_delivery_not_found":
      return 404;
    case "webhook_operation_conflict":
    case "webhook_delivery_state_conflict":
    case "webhook_payment_confirmation_revoked":
    case "webhook_disabled":
    case "webhook_target_inactive":
      return 409;
    case "webhook_unavailable":
    case "webhook_signing_key_rollback":
    case "webhook_signing_key_unavailable":
      return 503;
  }
}

function webhookStoreMessage(error: WebhookStoreError): string {
  if (/[\u3400-\u9fff]/u.test(error.message)) {
    return error.message;
  }
  switch (error.code) {
    case "webhook_delivery_not_found":
      return "通知投递不存在";
    case "webhook_operation_conflict":
      return "重新发送的操作编号已用于不同的通知请求";
    case "webhook_delivery_state_conflict":
      return "通知投递状态已经变化";
    case "webhook_payment_confirmation_revoked":
      return "原付款确认已撤销，不能重新发送成功通知，请核对订单当前状态。";
    case "webhook_disabled":
      return "通知功能未启用";
    case "webhook_target_inactive":
      return "通知目标不再属于当前允许的 origin";
    case "webhook_unavailable":
      return "通知服务暂时繁忙或不可用，请稍后重试";
    case "webhook_signing_key_rollback":
    case "webhook_signing_key_unavailable":
      return "通知签名密钥不可用";
  }
}

function requireResourceId(value: string, code: HttpErrorCode, message: string): string {
  if (!ORDER_ID_PATTERN.test(value)) throw new HttpApiError(404, code, message);
  return value;
}

function readAdminWorkItemPageQuery(context: Context<AppEnvironment>): {
  readonly apiClientId?: string;
  readonly apiClientIds?: readonly string[];
  readonly query: ListQuery<WorkItemSort>;
  readonly type: AdminWorkItemType; readonly visibility: AdminWorkItemVisibility; readonly limit: number; readonly cursor: AdminWorkItemCursor | null;
} {
  const values = adminQuery(context);
  for (const key of values.keys()) {
    if (!["api_client_id", "type", "visibility", "limit", "cursor", "q", "sort_by", "sort_order"].includes(key) || values.getAll(key).length > 1) {
      throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
    }
  }
  const rawApiClientId = values.get("api_client_id");
  const apiClientIds = rawApiClientId === null ? undefined : parseSiteClientIdFilter(rawApiClientId);
  if (rawApiClientId !== null && !apiClientIds) throw new HttpApiError(422, "validation_failed", "网站筛选无效");
  const type = values.get("type") ?? "ALL";
  const visibility = values.get("visibility") ?? "ACTIVE";
  const limitText = values.get("limit") ?? "100";
  if (!ADMIN_WORK_ITEM_TYPES.includes(type as AdminWorkItemType) || !ADMIN_WORK_ITEM_VISIBILITIES.includes(visibility as AdminWorkItemVisibility) ||
    !/^[1-9][0-9]{0,2}$/.test(limitText) || Number(limitText) > 200) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const query = readListQuery(values, WORK_ITEM_SORT_FIELDS, visibility === "IGNORED" ? "ignored_at" : "actionable_at", "desc");
  if (query.sortBy === "ignored_at" && visibility !== "IGNORED") throw new ListQueryError("忽略时间仅能用于已忽略视图");
  if (query.sortBy === "priority" && visibility !== "ACTIVE") throw new ListQueryError("优先级排序仅能用于待处理视图");
  return {
    ...(apiClientIds && apiClientIds.length === 1 ? { apiClientId: apiClientIds[0]! } : {}),
    ...(apiClientIds && apiClientIds.length > 0 ? { apiClientIds } : {}),
    query,
    type: type as AdminWorkItemType,
    visibility: visibility as AdminWorkItemVisibility,
    limit: Number(limitText),
    cursor: values.has("cursor") ? decodeAdminWorkItemCursor(values.get("cursor")!, type as AdminWorkItemType, visibility as AdminWorkItemVisibility, query, apiClientIds ?? undefined) : null,
  };
}

function encodeAdminWorkItemCursor(cursor: AdminWorkItemCursor | null, type: AdminWorkItemType, visibility: AdminWorkItemVisibility, query: ListQuery<WorkItemSort>, apiClientIds?: readonly string[]): string | null {
  return encodeListCursor("work-items", [query, type, visibility, canonicalSiteFilterScope(apiClientIds)], cursor ? cursor.position ?? {value: cursor.actionableAt, keys: [cursor.kind, cursor.itemId]} : null);
}

function decodeAdminWorkItemCursor(value: string, expectedType: AdminWorkItemType, visibility: AdminWorkItemVisibility, query: ListQuery<WorkItemSort>, apiClientIds?: readonly string[]): AdminWorkItemCursor {
  const priority = query.sortBy === "priority";
  const position = decodeListCursor(value, "work-items", [query, expectedType, visibility, canonicalSiteFilterScope(apiClientIds)], "number", priority ? 3 : 2);
  if (!position) throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  const offset = priority ? 1 : 0;
  const kind = position.keys[offset] as AdminWorkItemKind;
  const itemId = position.keys[offset + 1]!;
  if (position.value === null || (priority && !["0", "1"].includes(position.keys[0]!)) || !["FINANCIAL_EXCEPTION", "LEDGER_CONFLICT", "NOTIFICATION_FAILURE"].includes(kind) || (expectedType !== "ALL" && expectedType !== kind) || !ORDER_ID_PATTERN.test(itemId)) throw new ListQueryError("分页游标无效");
  return {actionableAt: position.value as number, kind, itemId, position};
}

function readAdminOrderPageQuery(context: Context<AppEnvironment>): {
  readonly limit: number;
  readonly query: ListQuery<OrderSort>;
  readonly filters: AdminOrderFilters;
  readonly cursor: AdminOrderCursor | null;
} {
  const values = adminQuery(context);
  const query = readListQuery(values, ORDER_SORT_FIELDS, "created_at", "desc");
  for (const key of values.keys()) {
    if (
      key !== "api_client_id" && key !== "alipay_account_id" && key !== "limit" &&
      key !== "checkout_status" &&
      key !== "payment_status" &&
      key !== "cursor" && key !== "q" && key !== "sort_by" && key !== "sort_order" && key !== "created_from" && key !== "created_to"
    ) {
      throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
    }
  }
  const limits = values.getAll("limit");
  if (
    limits.length > 1 ||
    (limits.length === 1 && !/^[1-9][0-9]{0,2}$/.test(limits[0] ?? ""))
  ) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const limit = limits.length === 0 ? 100 : Number(limits[0]);
  if (limit > 200) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const checkoutStatuses = values.getAll("checkout_status");
  const paymentStatuses = values.getAll("payment_status");
  if (checkoutStatuses.length > 1 || paymentStatuses.length > 1) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const checkoutStatus = checkoutStatuses[0] === undefined
    ? null
    : checkoutStatusSchema.safeParse(checkoutStatuses[0]);
  const paymentStatus = paymentStatuses[0] === undefined
    ? null
    : paymentStatusSchema.safeParse(paymentStatuses[0]);
  if (
    (checkoutStatus !== null && !checkoutStatus.success) ||
    (paymentStatus !== null && !paymentStatus.success)
  ) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const rawClientIds = values.getAll("api_client_id");
  const parsedClientIds = rawClientIds.length === 1 ? parseSiteClientIdFilter(rawClientIds[0]!) : null;
  if (rawClientIds.length > 1 || (rawClientIds.length === 1 && !parsedClientIds)) throw new HttpApiError(422, "validation_failed", "网站筛选无效。");
  const accountIds = values.getAll("alipay_account_id");
  if (accountIds.length > 1 || (accountIds.length === 1 && !alipayAccountIdSchema.safeParse(accountIds[0]).success)) throw new HttpApiError(422, "validation_failed", "收款账号筛选无效。");
  const filters: AdminOrderFilters = {
    ...(accountIds[0] ? { alipayAccountId: accountIds[0] } : {}),
    ...(parsedClientIds && parsedClientIds.length === 1
      ? { apiClientId: parsedClientIds[0]! }
      : parsedClientIds && parsedClientIds.length > 1
        ? { apiClientIds: parsedClientIds }
        : {}),
    checkoutStatus: checkoutStatus === null ? null : checkoutStatus.data,
    paymentStatus: paymentStatus === null ? null : paymentStatus.data,
  };
  const cursors = values.getAll("cursor");
  if (cursors.length > 1) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  return {
    limit,
    query,
    filters,
    cursor: cursors.length === 0
      ? null
      : decodeAdminOrderCursor(cursors[0] ?? "", filters, query),
  };
}

function encodeAdminOrderCursor(cursor: AdminOrderCursor | null, filters: AdminOrderFilters, query: ListQuery<OrderSort>): string | null {
  return encodeListCursor("orders", [query, filters], cursor ? cursor.position ?? {value: cursor.createdAt, keys: [cursor.orderId]} : null);
}

function decodeAdminOrderCursor(
  value: string,
  expectedFilters: AdminOrderFilters,
  query: ListQuery<OrderSort>,
): AdminOrderCursor {
  const position = decodeListCursor(value, "orders", [query, expectedFilters], "number");
  if (!position) throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  if (!ORDER_ID_PATTERN.test(position.keys[0]!) || (position.value === null && query.sortBy !== "received_amount_cents")) throw new ListQueryError("分页游标无效");
  return {createdAt: query.sortBy === "created_at" ? position.value as number : 0, orderId: position.keys[0]!, position};
}

function readLedgerConflictPageQuery(
  context: Context<AppEnvironment>,
  activeProviderAccountKey: string | null,
): {
  readonly query: ListQuery<ConflictSort>;
  readonly limit: number;
  readonly status: LedgerConflictStatus | "ALL";
  readonly providerAccountKey: string | null;
  readonly cursor: LedgerConflictCursor | null;
} {
  const values = new URL(context.req.url).searchParams;
  const query = readListQuery(values, CONFLICT_SORT_FIELDS, "created_at", "asc");
  for (const key of values.keys()) {
    if (
      key !== "limit" &&
      key !== "status" &&
      key !== "cursor" &&
      key !== "provider_account_key" && key !== "q" && key !== "sort_by" && key !== "sort_order"
    ) {
      throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
    }
  }
  const limits = values.getAll("limit");
  if (
    limits.length > 1 ||
    (limits.length === 1 && !/^[1-9][0-9]{0,2}$/.test(limits[0] ?? ""))
  ) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const limit = limits.length === 0 ? 100 : Number(limits[0]);
  if (limit > 200) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const statuses = values.getAll("status");
  if (statuses.length > 1) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const statusValue = statuses[0] ?? "OPEN";
  if (statusValue !== "ALL" && !LEDGER_CONFLICT_STATUSES.has(statusValue as LedgerConflictStatus)) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const status = statusValue as LedgerConflictStatus | "ALL";
  const providerAccountKeys = values.getAll("provider_account_key");
  if (providerAccountKeys.length > 1) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const providerAccountKey = providerAccountKeys.length === 0
    ? activeProviderAccountKey
    : requireProviderAccountKey(providerAccountKeys[0] ?? "");
  const cursors = values.getAll("cursor");
  if (cursors.length > 1) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  return {
    limit, query,
    status,
    providerAccountKey,
    cursor: cursors.length === 0
      ? null
      : decodeLedgerConflictCursor(cursors[0] ?? "", status, providerAccountKey, query),
  };
}

function encodeLedgerConflictCursor(cursor: LedgerConflictCursor | null, status: LedgerConflictStatus | "ALL", providerAccountKey: string | null, query: ListQuery<ConflictSort>): string | null {
  return encodeListCursor("conflicts", [query, status, providerAccountKey], cursor ? cursor.position ?? {value: cursor.createdAt, keys: [cursor.conflictId]} : null);
}

function decodeLedgerConflictCursor(
  value: string,
  expectedStatus: LedgerConflictStatus | "ALL",
  expectedProviderAccountKey: string | null,
  query: ListQuery<ConflictSort>,
): LedgerConflictCursor {
  const position = decodeListCursor(value, "conflicts", [query, expectedStatus, expectedProviderAccountKey], query.sortBy === "external_event_id" ? "string" : "number");
  if (!position) throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  if (!ORDER_ID_PATTERN.test(position.keys[0]!) || (position.value === null && query.sortBy !== "external_event_id")) throw new ListQueryError("分页游标无效");
  return {createdAt: query.sortBy === "created_at" ? position.value as number : 0, conflictId: position.keys[0]!, position};
}

function readPaymentMatchHistoryPageQuery(context: Context<AppEnvironment>): {
  readonly query: ListQuery<MatchSort>;
  readonly limit: number;
  readonly status: PaymentMatchStatus;
  readonly cursor: PaymentMatchHistoryCursor | null;
} {
  const values = new URL(context.req.url).searchParams;
  const query = readListQuery(values, MATCH_SORT_FIELDS, "event_sequence", "asc");
  for (const key of values.keys()) {
    if (key !== "limit" && key !== "status" && key !== "cursor" && key !== "q" && key !== "sort_by" && key !== "sort_order") {
      throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
    }
  }
  const limits = values.getAll("limit");
  if (
    limits.length > 1 ||
    (limits.length === 1 && !/^[1-9][0-9]{0,2}$/.test(limits[0] ?? ""))
  ) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const limit = limits.length === 0 ? 100 : Number(limits[0]);
  if (limit > 200) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const statuses = values.getAll("status");
  if (statuses.length > 1) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const statusValue = statuses[0] ?? "SETTLED";
  if (!PAYMENT_MATCH_STATUSES.has(statusValue as PaymentMatchStatus)) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const status = statusValue as PaymentMatchStatus;
  const cursors = values.getAll("cursor");
  if (cursors.length > 1) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  return {
    limit, query,
    status,
    cursor: cursors.length === 0
      ? null
      : decodePaymentMatchHistoryCursor(cursors[0] ?? "", status, query),
  };
}

function encodePaymentMatchHistoryCursor(
  cursor: PaymentMatchHistoryCursor | null,
  status: PaymentMatchStatus,
  query: ListQuery<MatchSort>,
): string | null {
  return encodeListCursor("matches", [query, status], cursor?.position ?? null);
}

function decodePaymentMatchHistoryCursor(
  value: string,
  expectedStatus: PaymentMatchStatus,
  query: ListQuery<MatchSort>,
): PaymentMatchHistoryCursor {
  const position = decodeListCursor(value, "matches", [query, expectedStatus], "number");
  if (!position) throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  if (position.value === null || !ORDER_ID_PATTERN.test(position.keys[0]!) || (query.sortBy === "event_sequence" && Number(position.value) < 1)) throw new ListQueryError("分页游标无效");
  return {eventSequence: query.sortBy === "event_sequence" ? position.value as number : 1, position};
}

function readExceptionPageQuery(
  context: Context<AppEnvironment>,
  activeProviderAccountKey: string | null,
): {
  readonly query: ListQuery<ExceptionSort>;
  readonly limit: number;
  readonly providerAccountKey: string | null;
  readonly cursor: FinancialExceptionCursor | null;
} {
  const values = new URL(context.req.url).searchParams;
  const query = readListQuery(values, EXCEPTION_SORT_FIELDS, "created_at", "asc");
  for (const key of values.keys()) {
    if (key !== "limit" && key !== "cursor" && key !== "provider_account_key" && key !== "q" && key !== "sort_by" && key !== "sort_order") {
      throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
    }
  }
  const limits = values.getAll("limit");
  if (limits.length > 1 || (limits.length === 1 && !/^[1-9][0-9]{0,2}$/.test(limits[0] ?? ""))) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const limit = limits.length === 0 ? 100 : Number(limits[0]);
  if (limit > 200) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const providerAccountKeys = values.getAll("provider_account_key");
  if (providerAccountKeys.length > 1) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const providerAccountKey = providerAccountKeys.length === 0
    ? activeProviderAccountKey
    : requireProviderAccountKey(providerAccountKeys[0] ?? "");
  const cursors = values.getAll("cursor");
  if (cursors.length > 1) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  return {
    limit, query,
    providerAccountKey,
    cursor: cursors.length === 0
      ? null
      : decodeExceptionCursor(cursors[0] ?? "", providerAccountKey, query),
  };
}

function encodeExceptionCursor(cursor: FinancialExceptionCursor | null, providerAccountKey: string | null, query: ListQuery<ExceptionSort>): string | null {
  return encodeListCursor("exceptions", [query, providerAccountKey], cursor ? cursor.position ?? {value: cursor.createdAt, keys: [cursor.exceptionId]} : null);
}

function decodeExceptionCursor(
  value: string,
  expectedProviderAccountKey: string | null,
  query: ListQuery<ExceptionSort>,
): FinancialExceptionCursor {
  const position = decodeListCursor(value, "exceptions", [query, expectedProviderAccountKey], "number");
  if (!position) throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  if (position.value === null || !ORDER_ID_PATTERN.test(position.keys[0]!)) throw new ListQueryError("分页游标无效");
  return {createdAt: position.value as number, exceptionId: position.keys[0]!, position};
}

function requireProviderAccountKey(value: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  return value;
}

function readWebhookDeliveryPageQuery(context: Context<AppEnvironment>): {
  readonly clientIds: readonly string[];
  readonly limit: number;
  readonly query: ListQuery<DeliverySort>;
  readonly status: WebhookDeliveryStatus | null;
  readonly latestOnly: boolean;
  readonly cursor: WebhookDeliveryCursor | null;
} {
  const values = adminQuery(context);
  const query = readListQuery(values, DELIVERY_SORT_FIELDS, "created_at", "asc");
  for (const key of values.keys()) {
    if (key !== "api_client_id" && key !== "limit" && key !== "status" && key !== "cursor" && key !== "q" && key !== "sort_by" && key !== "sort_order" && key !== "created_from" && key !== "created_to" && key !== "latest_only") {
      throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
    }
  }
  const latest = values.getAll("latest_only");
  if (latest.length > 1 || (latest.length && latest[0] !== "true" && latest[0] !== "false")) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const latestOnly = latest[0] === "true";
  const rawClientIds = values.getAll("api_client_id");
  const parsedClientIds = rawClientIds.length === 1 ? parseSiteClientIdFilter(rawClientIds[0]!) : null;
  if (rawClientIds.length > 1 || (rawClientIds.length === 1 && !parsedClientIds)) throw new HttpApiError(422, "validation_failed", "网站筛选无效");
  const clientIds = parsedClientIds ?? [];
  const limits = values.getAll("limit");
  if (
    limits.length > 1 ||
    (limits.length === 1 && !/^[1-9][0-9]{0,2}$/.test(limits[0] ?? ""))
  ) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const limit = limits.length === 0 ? 100 : Number(limits[0]);
  if (limit > 200) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const statuses = values.getAll("status");
  if (statuses.length > 1) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const statusValue = statuses[0];
  if (
    statusValue !== undefined &&
    !WEBHOOK_DELIVERY_STATUSES.has(statusValue as WebhookDeliveryStatus)
  ) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const status = statusValue as WebhookDeliveryStatus | undefined;
  const cursors = values.getAll("cursor");
  if (cursors.length > 1) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  return {
    limit,
    clientIds,
    query,
    latestOnly,
    status: status ?? null,
    cursor: cursors.length === 0
      ? null
      : decodeWebhookDeliveryCursor(cursors[0] ?? "", status ?? null, query, clientIds, latestOnly),
  };
}

function readOrderWebhookDeliveryPageQuery(
  context: Context<AppEnvironment>,
  orderId: string,
): {
  readonly limit: number;
  readonly cursor: WebhookDeliveryCursor | null;
} {
  const values = new URL(context.req.url).searchParams;
  for (const key of values.keys()) {
    if (key !== "limit" && key !== "cursor") {
      throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
    }
  }
  const limits = values.getAll("limit");
  if (
    limits.length > 1 ||
    (limits.length === 1 && !/^[1-9][0-9]{0,2}$/.test(limits[0] ?? ""))
  ) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const limit = limits.length === 0 ? 100 : Number(limits[0]);
  if (limit > 200) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const cursors = values.getAll("cursor");
  if (cursors.length > 1) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  return {
    limit,
    cursor: cursors.length === 0
      ? null
      : decodeOrderWebhookDeliveryCursor(cursors[0] ?? "", orderId),
  };
}

function encodeOrderWebhookDeliveryCursor(
  cursor: WebhookDeliveryCursor | null,
  orderId: string,
): string | null {
  if (!cursor) return null;
  return Buffer.from(
    `perpay:order-webhook-deliveries:v1\n${orderId}\n${cursor.createdAt}\n${cursor.deliveryId}`,
    "ascii",
  ).toString("base64url");
}

function decodeOrderWebhookDeliveryCursor(
  value: string,
  expectedOrderId: string,
): WebhookDeliveryCursor {
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(value)) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const decoded = Buffer.from(value, "base64url");
  if (decoded.toString("base64url") !== value || decoded.some((byte) => byte > 0x7f)) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  const match =
    /^perpay:order-webhook-deliveries:v1\n([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\n(0|[1-9][0-9]*)\n([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/
      .exec(decoded.toString("ascii"));
  const createdAt = Number(match?.[2]);
  if (!match || !Number.isSafeInteger(createdAt) || match[1] !== expectedOrderId) {
    throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  }
  return { createdAt, deliveryId: match[3]! };
}

function deliveryCursorScope(query: ListQuery<DeliverySort>, status: WebhookDeliveryStatus | null, clientIds: readonly string[], latestOnly: boolean) {
  // Keep cursors for the original, unfiltered list valid.
  const scope = [query, status, canonicalSiteFilterScope(clientIds)];
  return latestOnly ? [...scope, "latest"] : scope;
}

function encodeWebhookDeliveryCursor(cursor: WebhookDeliveryCursor | null, status: WebhookDeliveryStatus | null, query: ListQuery<DeliverySort>, clientIds: readonly string[], latestOnly: boolean): string | null {
  return encodeListCursor("deliveries", deliveryCursorScope(query, status, clientIds, latestOnly), cursor ? cursor.position ?? {value: cursor.createdAt, keys: [cursor.deliveryId]} : null);
}

function decodeWebhookDeliveryCursor(
  value: string,
  expectedStatus: WebhookDeliveryStatus | null,
  query: ListQuery<DeliverySort>,
  clientIds: readonly string[],
  latestOnly: boolean,
): WebhookDeliveryCursor {
  const position = decodeListCursor(value, "deliveries", deliveryCursorScope(query, expectedStatus, clientIds, latestOnly), "number");
  if (!position) throw new HttpApiError(422, "validation_failed", "查询参数校验失败");
  if (!ORDER_ID_PATTERN.test(position.keys[0]!) || (position.value === null && query.sortBy !== "next_attempt_at")) throw new ListQueryError("分页游标无效");
  return {createdAt: query.sortBy === "created_at" ? position.value as number : 0, deliveryId: position.keys[0]!, position};
}

function requireOrderId(value: string): string {
  if (!ORDER_ID_PATTERN.test(value)) throw orderNotFoundHttpError();
  return value;
}

function orderNotFoundHttpError(): HttpApiError {
  return new HttpApiError(404, "order_not_found", "订单不存在");
}

function serializeAdminOrderSummary(order: AdminOrderSummaryProjection) {
  return {
    order_id: order.orderId,
    api_client_id: order.apiClientId,
    alipay_account_id: order.alipayAccountId,
    alipay_account_name: order.alipayAccountName,
    provider_account_key: order.providerAccountKey,
    merchant_order_no: order.merchantOrderNo,
    requested_amount_cents: order.requestedAmountCents,
    payable_amount_cents: order.payableAmountCents,
    received_amount_cents: order.receivedAmountCents,
    currency: order.currency,
    product_name: order.productName,
    checkout: {
      status: order.checkout.status,
      expires_at: new Date(order.checkout.expiresAt).toISOString(),
      closed_at: nullableIsoTime(order.checkout.closedAt),
    },
    payment: {
      status: order.payment.status,
      basis: order.payment.basis,
      received_amount_cents: order.payment.receivedAmountCents,
    },
    refund: { status: order.refund.status },
    eligible_from: new Date(order.eligibleFrom).toISOString(),
    created_at: new Date(order.createdAt).toISOString(),
    updated_at: new Date(order.updatedAt).toISOString(),
    version: order.version,
  };
}

function serializeAdminWorkItem(item: AdminWorkItem) {
  const common = {
    type: item.kind,
    resource_id: item.itemId,
    provider_account_key: item.providerAccountKey,
    order_id: item.orderId,
    ledger_entry_id: item.ledgerEntryId,
    created_at: new Date(item.createdAt).toISOString(),
    actionable_at: new Date(item.actionableAt).toISOString(),
    ignored_at: nullableIsoTime(item.ignoredAt), ignored_by: item.ignoredBy, ended: item.ended,
  };
  switch (item.kind) {
    case "FINANCIAL_EXCEPTION":
      return {
        ...common,
        status: item.status,
        exception_type: item.exceptionType,
        candidate_id: item.candidateId,
        detail_url:
          `/api/admin/v1/reconciliation/exceptions/${encodeURIComponent(item.itemId)}`,
      };
    case "LEDGER_CONFLICT":
      return {
        ...common,
        status: item.status,
        conflict_type: item.conflictType,
        external_event_id: item.externalEventId,
        detail_url: `/api/admin/v1/ledger/conflicts/${encodeURIComponent(item.itemId)}`,
      };
    case "NOTIFICATION_FAILURE":
      return {
        ...common,
        status: item.status,
        event_type: item.eventType,
        attempt_count: item.attemptCount,
        next_attempt_at: item.status === "RETRY_WAIT"
          ? new Date(item.nextAttemptAt).toISOString()
          : null,
        last_error_code: item.lastErrorCode,
        dead_lettered_at: nullableIsoTime(item.deadLetteredAt),
        updated_at: new Date(item.updatedAt).toISOString(),
        detail_url: `/api/admin/v1/webhooks/deliveries/${encodeURIComponent(item.itemId)}`,
      };
  }
}

function serializeAdminOrderDetail(order: AdminOrderDetailProjection, database: AppDatabase,
  reconciliation?: ReconciliationStore, delegated = false) {
  const identity = adminOrderIdentities(database, [order.orderId]).get(order.orderId)!;
  const financialContext = reconciliation
    ? {
      matches: reconciliation.paymentMatchDetailsForOrder(order.orderId).map(match => serializePaymentMatchDetail(match, identity)),
      exceptions: serializeFinancialExceptions(reconciliation.financialExceptionsForOrder(order.orderId), database),
    }
    : { matches: [], exceptions: [] };
  return {
    ...serializeAdminOrderSummary(order),
    checkout_available: order.checkoutAvailable,
    order_origin: order.origin,
    site_name: identity.site_name,
    note: order.note,
    notification: { notify_url: delegated && order.notification.notifyUrl
      ? new URL(order.notification.notifyUrl).origin : order.notification.notifyUrl },
    latest_notification: latestOrderNotification(database, order.orderId),
    events: order.events.map((event) => ({
      event_id: event.eventId,
      sequence: event.sequence,
      event_type: event.eventType,
      occurred_at: new Date(event.occurredAt).toISOString(),
      details: parseStrictJson(Buffer.from(event.detailsJson, "utf8")),
    })),
    reconciliation: financialContext,
  };
}

function serializeOrder(order: OrderProjection, publicOrigin: string) {
  return {
    order_id: order.orderId,
    merchant_order_no: order.merchantOrderNo,
    requested_amount_cents: order.requestedAmountCents,
    payable_amount_cents: order.payableAmountCents,
    received_amount_cents: order.receivedAmountCents,
    currency: order.currency,
    product_name: order.productName,
    note: order.note,
    return_url: order.returnUrl,
    checkout: {
      status: order.checkout.status,
      token: order.checkoutToken,
      state_url: new URL(
        `/api/public/v1/checkouts/${encodeURIComponent(order.checkoutToken)}`,
        publicOrigin,
      ).toString(),
      checkout_url: new URL(
        `/checkout/${encodeURIComponent(order.checkoutToken)}`,
        publicOrigin,
      ).toString(),
      expires_at: new Date(order.checkout.expiresAt).toISOString(),
      closed_at: nullableIsoTime(order.checkout.closedAt),
    },
    payment: {
      status: order.payment.status,
      basis: order.payment.basis,
      received_amount_cents: order.payment.receivedAmountCents,
    },
    refund: { status: order.refund.status },
    notification: { notify_url: order.notification.notifyUrl },
    created_at: new Date(order.createdAt).toISOString(),
    updated_at: new Date(order.updatedAt).toISOString(),
    version: order.version,
  };
}

function serializeWebhookEvent(event: WebhookEvent) {
  return {
    event_id: event.eventId,
    event_type: event.eventType,
    order_id: event.orderId,
    order_version: event.orderVersion,
    payload: parseStrictJson(Buffer.from(event.payloadJson, "utf8")),
    payload_fingerprint: event.payloadFingerprint,
    created_at: new Date(event.createdAt).toISOString(),
  };
}

function serializeWebhookDeliverySummary(summary: WebhookDeliverySummary, reminderIgnored: boolean, delegated: boolean) {
  return {
    ...serializeWebhookDelivery(summary.delivery),
    reminder_ignored: reminderIgnored,
    is_latest: summary.isLatest,
    redelivery_blocked_reason: summary.redeliveryBlockedReason,
    last_http_status: summary.lastHttpStatus,
    event: {
      event_type: summary.eventType,
      order_id: summary.orderId,
    },
    target: {
      format: summary.targetFormat,
      target_url: delegated ? new URL(summary.targetUrl).origin : summary.targetUrl,
      url_fingerprint: summary.targetUrlFingerprint,
    },
  };
}

function serializeWebhookDeliveryDetail(
  detail: WebhookDeliveryDetail,
  siteName: string | null,
  reminderIgnored: boolean,
  delegated = false,
) {
  return {
    reminder_ignored: reminderIgnored,
    is_latest: detail.isLatest,
    latest_delivery_id: detail.latestDeliveryId,
    redelivery_blocked_reason: detail.redeliveryBlockedReason,
    delivery: serializeWebhookDelivery(detail.delivery),
    event: serializeWebhookEvent(detail.event),
    target: {
      target_id: detail.target.targetId,
      order_id: detail.target.orderId,
      api_client_id: detail.target.apiClientId,
      site_name: siteName,
      format: detail.target.format,
      target_url: delegated ? detail.target.allowedOrigin : detail.target.targetUrl,
      allowed_origin: detail.target.allowedOrigin,
      url_fingerprint: detail.target.urlFingerprint,
      created_at: new Date(detail.target.createdAt).toISOString(),
    },
  };
}

function serializeWebhookDeliveryDetailWithAttempts(
  detail: WebhookDeliveryDetail,
  siteName: string | null,
  reminderIgnored: boolean,
) {
  return {
    ...serializeWebhookDeliveryDetail(detail, siteName, reminderIgnored),
    attempts: detail.attempts.map(attempt => serializeWebhookAttempt(attempt)),
  };
}

function serializeWebhookDelivery(delivery: WebhookDelivery) {
  const retryPending = delivery.status === "PENDING" || delivery.status === "RETRY_WAIT";
  return {
    delivery_id: delivery.deliveryId,
    event_id: delivery.eventId,
    target_id: delivery.targetId,
    generation: delivery.generation,
    predecessor_delivery_id: delivery.predecessorDeliveryId,
    request_key: delivery.requestKey,
    requested_by_type: delivery.requestedByType,
    requested_by_actor_id: delivery.requestedByActorId,
    reason: delivery.reason,
    status: delivery.status,
    attempt_count: delivery.attemptCount,
    next_attempt_at: retryPending ? new Date(delivery.nextAttemptAt).toISOString() : null,
    lease_expires_at: nullableIsoTime(delivery.leaseExpiresAt),
    acknowledged_at: nullableIsoTime(delivery.acknowledgedAt),
    dead_lettered_at: nullableIsoTime(delivery.deadLetteredAt),
    last_error_code: delivery.lastErrorCode,
    created_at: new Date(delivery.createdAt).toISOString(),
    updated_at: new Date(delivery.updatedAt).toISOString(),
  };
}

function serializeWebhookBatchRetryResult(result: WebhookBatchRetryResult) {
  return {
    accepted_count: result.acceptedCount,
    started_count: result.startedCount,
    queued_count: result.queuedCount,
    skipped_count: result.skippedCount,
    items: result.items.map((item) => ({
      delivery_id: item.deliveryId,
      outcome: item.outcome,
      delivery: item.delivery ? serializeWebhookDelivery(item.delivery) : null,
      code: item.code,
      message: item.message,
    })),
  };
}

function serializeWebhookBatchRedeliverResult(result: WebhookBatchRedeliverResult) {
  return {
    operation_id: result.operationId,
    created_count: result.createdCount,
    replayed_count: result.replayedCount,
    skipped_count: result.skippedCount,
    items: result.items.map((item) => ({
      source_delivery_id: item.sourceDeliveryId,
      outcome: item.outcome,
      delivery: item.delivery ? serializeWebhookDelivery(item.delivery) : null,
      code: item.code,
      message: item.message,
    })),
  };
}

function serializeWebhookAttempt(attempt: WebhookAttempt, delegated = false) {
  return {
    ...(attempt.protocol ? { protocol: attempt.protocol, request_method: attempt.requestMethod,
      request_url: delegated ? null : attempt.requestUrl, request_fingerprint: attempt.requestFingerprint } : {}),
    ...(attempt.nativeVersion ? { native_version: attempt.nativeVersion,
      ...(attempt.nativeVersion === 2 ? { previous_key_id: attempt.previousKeyId ?? null } : {}) } : {}),
    attempt_id: attempt.attemptId,
    delivery_id: attempt.deliveryId,
    attempt_number: attempt.attemptNumber,
    key_version: attempt.keyVersion,
    key_id: attempt.keyId,
    request_timestamp: attempt.requestTimestamp,
    request_body_fingerprint: attempt.requestBodyFingerprint,
    outcome: attempt.outcome,
    resolved_addresses_fingerprint: attempt.resolvedAddressesFingerprint,
    connected_address: attempt.connectedAddress,
    http_status: attempt.httpStatus,
    response_bytes: attempt.responseBytes,
    response_fingerprint: attempt.responseFingerprint,
    ack_code: attempt.ackCode,
    error_code: attempt.errorCode,
    started_at: new Date(attempt.startedAt).toISOString(),
    finished_at: nullableIsoTime(attempt.finishedAt),
  };
}

function serializePublicCheckout(checkout: PublicCheckoutProjection) {
  return {
    ...(checkout.display ? { display: checkout.display } : {}),
    merchant_order_no: checkout.merchantOrderNo,
    requested_amount_cents: checkout.requestedAmountCents,
    currency: checkout.currency,
    product_name: checkout.productName,
    return_url: checkout.returnUrl,
    payment_instructions:
      checkout.paymentInstructions === null
        ? null
        : {
            payable_amount_cents: checkout.paymentInstructions.payableAmountCents,
            currency: checkout.paymentInstructions.currency,
            collection_code_payload: checkout.paymentInstructions.collectionCodePayload,
            fixed_amount_code: checkout.paymentInstructions.fixedAmountCode,
          },
    checkout: {
      status: checkout.checkout.status,
      expires_at: new Date(checkout.checkout.expiresAt).toISOString(),
      closed_at: nullableIsoTime(checkout.checkout.closedAt),
    },
    payment: {
      status: checkout.payment.status,
      basis: checkout.payment.basis,
      received_amount_cents: checkout.payment.receivedAmountCents,
    },
    refund: { status: checkout.refund.status },
  };
}

function serializeCandidate(candidate: MatchCandidate) {
  return {
    candidate_id: candidate.candidateId,
    ledger_entry_id: candidate.ledgerEntryId,
    order_id: candidate.orderId,
    slot_id: candidate.slotId,
    evidence_type: candidate.evidenceType,
    rule_version: candidate.ruleVersion,
    evidence: candidate.evidence,
    candidate_fingerprint: candidate.candidateFingerprint,
    status: candidate.status,
    decided_by_operation_id: candidate.decidedByOperationId,
    created_at: new Date(candidate.createdAt).toISOString(),
    updated_at: new Date(candidate.updatedAt).toISOString(),
    decided_at: nullableIsoTime(candidate.decidedAt),
  };
}

function serializePaymentMatch(match: PaymentMatch) {
  return {
    payment_match_id: match.paymentMatchId,
    ledger_entry_id: match.ledgerEntryId,
    order_id: match.orderId,
    candidate_id: match.candidateId,
    evidence_type: match.evidenceType,
    evidence: match.evidence,
    status: match.status,
    created_by_operation_id: match.createdByOperationId,
    resolved_by_operation_id: match.resolvedByOperationId,
    created_at: new Date(match.createdAt).toISOString(),
    updated_at: new Date(match.updatedAt).toISOString(),
    resolved_at: nullableIsoTime(match.resolvedAt),
  };
}

function serializePaymentMatchDetail(review: PaymentMatchDetail, identity: OrderIdentitySummary) {
  return {
    ...serializePaymentMatch(review.paymentMatch),
    candidate: review.candidate ? serializeCandidate(review.candidate) : null,
    creation_operation: serializeFinancialOperation(review.creationOperation),
    resolution_operation: review.resolutionOperation ? serializeFinancialOperation(review.resolutionOperation) : null,
    ledger_entry: serializeReconciliationLedger(review.ledgerEntry),
    order: serializeReconciliationOrder(review.order, identity),
  };
}

function serializeReconciliationLedger(entry: ReconciliationLedgerProjection) {
  return {
    ledger_entry_id: entry.ledgerEntryId,
    alipay_account_id: entry.alipayAccountId,
    alipay_account_name: entry.alipayAccountName,
    external_event_id: entry.externalEventId,
    semantic_fingerprint: entry.semanticFingerprint,
    occurred_at: new Date(entry.occurredAt).toISOString(),
    occurred_at_precision_milliseconds: entry.occurredAtPrecisionMilliseconds,
    occurred_at_interval_end_exclusive: new Date(
      entry.occurredAtIntervalEndExclusive,
    ).toISOString(),
    amount_cents: entry.amountCents,
    direction: entry.direction,
    currency: entry.currency,
    provider_order_no: entry.alipayOrderNo,
    merchant_order_no: entry.merchantOrderNo,
    memo: entry.transMemo,
    other_account: entry.otherAccount,
    state: entry.state,
    created_at: new Date(entry.createdAt).toISOString(),
    updated_at: new Date(entry.updatedAt).toISOString(),
  };
}

function serializeReconciliationOrder(order: ReconciliationOrderProjection, identity: OrderIdentitySummary) {
  return {
    order_id: order.orderId,
    api_client_id: identity.api_client_id,
    site_name: identity.site_name,
    merchant_order_no: order.merchantOrderNo,
    requested_amount_cents: order.requestedAmountCents,
    payable_amount_cents: order.payableAmountCents,
    received_amount_cents: order.receivedAmountCents,
    currency: order.currency,
    product_name: order.productName,
    note: order.note,
    checkout_status: order.checkoutStatus,
    payment_status: order.paymentStatus,
    payment_basis: order.paymentBasis,
    refund_status: order.refundStatus,
    eligible_from: new Date(order.eligibleFrom).toISOString(),
    created_at: new Date(order.createdAt).toISOString(),
    expires_at: new Date(order.expiresAt).toISOString(),
    closed_at: nullableIsoTime(order.closedAt),
    updated_at: new Date(order.updatedAt).toISOString(),
    version: order.version,
  };
}

function serializeFinancialOperation(result: FinancialDecisionResult["operation"]) {
  return {
    financial_operation_id: result.financialOperationId,
    operation_type: result.operationType,
    actor_type: result.actorType,
    actor_id: result.actorId,
    order_id: result.orderId,
    ledger_entry_id: result.ledgerEntryId,
    reverses_operation_id: result.reversesOperationId,
    reason: result.reason,
    request_fingerprint: result.requestFingerprint,
    created_at: new Date(result.createdAt).toISOString(),
  };
}

function serializeLedgerConflicts(conflicts: readonly LedgerConflict[], database: AppDatabase) {
  const ignored = adminIgnoredWorkItemIds(database, "LEDGER_CONFLICT", conflicts.map((item) => item.conflictId));
  const issueContexts = loadReconciliationIssueContexts(database, {
    ledgerEntryIds: conflicts.map((item) => item.existingLedgerEntryId),
    rawEventIds: conflicts.map((item) => item.rawEventId),
  });
  return conflicts.map((conflict) => serializeLedgerConflict(
    conflict,
    conflict.status === "OPEN" && ignored.has(conflict.conflictId),
    reconciliationIssueContext(issueContexts, {
      ledgerEntryId: conflict.existingLedgerEntryId,
      rawEventId: conflict.rawEventId,
    }),
  ));
}

function serializeLedgerConflict(conflict: LedgerConflict, reminderIgnored: boolean, context: ReconciliationIssueContext) {
  return {
    conflict_id: conflict.conflictId,
    reminder_ignored: reminderIgnored,
    provider_account_key: conflict.providerAccountKey,
    conflict_type: conflict.conflictType,
    raw_page_id: conflict.rawPageId,
    raw_event_id: conflict.rawEventId,
    existing_ledger_entry_id: conflict.existingLedgerEntryId,
    external_event_id: conflict.externalEventId,
    existing_semantic_fingerprint: conflict.existingSemanticFingerprint,
    incoming_semantic_fingerprint: conflict.incomingSemanticFingerprint,
    details: conflict.details,
    status: conflict.status,
    resolution: conflict.resolution,
    resolution_action: conflict.resolutionAction,
    resolution_operation_id: conflict.resolutionOperationId,
    resolution_fingerprint: conflict.resolutionFingerprint,
    conflict_fingerprint: conflict.conflictFingerprint,
    created_at: new Date(conflict.createdAt).toISOString(),
    resolved_at: nullableIsoTime(conflict.resolvedAt),
    context,
  };
}

function serializeLedgerConflictOperation(operation: LedgerConflictOperation) {
  return {
    conflict_operation_id: operation.conflictOperationId,
    operation_key: operation.operationKey,
    conflict_id: operation.conflictId,
    request_fingerprint: operation.requestFingerprint,
    action: operation.action,
    actor_type: operation.actorType,
    actor_id: operation.actorId,
    reason: operation.reason,
    created_at: new Date(operation.createdAt).toISOString(),
  };
}

function serializeLedgerConflictDetail(detail: LedgerConflictDetail, database: AppDatabase) {
  return {
    conflict: serializeLedgerConflicts([detail.conflict], database)[0]!,
    raw_page: detail.rawPage === null
      ? null
      : {
          raw_page_id: detail.rawPage.rawPageId,
          ingest_run_id: detail.rawPage.ingestRunId,
          provider_account_key: detail.rawPage.providerAccountKey,
          window_start: detail.rawPage.windowStart,
          window_end: detail.rawPage.windowEnd,
          page_no: detail.rawPage.pageNo,
          page_size: detail.rawPage.pageSize,
          total_size: detail.rawPage.totalSize,
          has_more: detail.rawPage.hasMore,
          request_fingerprint: detail.rawPage.requestFingerprint,
          response_fingerprint: detail.rawPage.responseFingerprint,
          http_status: detail.rawPage.httpStatus,
          signature_verified: detail.rawPage.signatureVerified,
          trace_id: detail.rawPage.traceId,
          received_at: new Date(detail.rawPage.receivedAt).toISOString(),
        },
    incoming_event: detail.incomingEvent === null
      ? null
      : {
          raw_event_id: detail.incomingEvent.rawEventId,
          raw_page_id: detail.incomingEvent.rawPageId,
          provider_account_key: detail.incomingEvent.providerAccountKey,
          ordinal: detail.incomingEvent.ordinal,
          external_event_id: detail.incomingEvent.externalEventId,
          occurred_at_text: detail.incomingEvent.occurredAtText,
          amount_text: detail.incomingEvent.amountText,
          direction_text: detail.incomingEvent.directionText,
          alipay_order_no: detail.incomingEvent.alipayOrderNo,
          merchant_order_no: detail.incomingEvent.merchantOrderNo,
          trans_memo: detail.incomingEvent.transMemo,
          other_account: detail.incomingEvent.otherAccount,
          payload_fingerprint: detail.incomingEvent.payloadFingerprint,
          observed_at: new Date(detail.incomingEvent.observedAt).toISOString(),
        },
    existing_ledger_entry: detail.existingLedgerEntry === null
      ? null
      : serializeConflictLedgerEntry(detail.existingLedgerEntry),
    resolution_operation: detail.resolutionOperation === null
      ? null
      : serializeLedgerConflictOperation(detail.resolutionOperation),
  };
}

function serializeConflictLedgerEntry(entry: LedgerEntry) {
  return {
    ledger_entry_id: entry.ledgerEntryId,
    provider_account_key: entry.providerAccountKey,
    raw_event_id: entry.rawEventId,
    external_event_id: entry.externalEventId,
    semantic_fingerprint: entry.semanticFingerprint,
    occurred_at: new Date(entry.occurredAt).toISOString(),
    occurred_at_precision_milliseconds: entry.occurredAtPrecisionMilliseconds,
    amount_cents: entry.amountCents,
    direction: entry.direction,
    currency: entry.currency,
    alipay_order_no: entry.alipayOrderNo,
    merchant_order_no: entry.merchantOrderNo,
    trans_memo: entry.transMemo,
    other_account: entry.otherAccount,
    state: entry.state,
    created_at: new Date(entry.createdAt).toISOString(),
    updated_at: new Date(entry.updatedAt).toISOString(),
  };
}

function serializeFinancialDecision(result: FinancialDecisionResult) {
  return {
    operation: serializeFinancialOperation(result.operation),
    payment_match: serializePaymentMatch(result.paymentMatch),
    order_id: result.orderId,
    ledger_entry_id: result.ledgerEntryId,
    order_version: result.orderVersion,
    replayed: result.replayed,
  };
}

function serializeFinancialExceptions(exceptions: readonly FinancialException[], database: AppDatabase) {
  const ignored = adminIgnoredWorkItemIds(database, "FINANCIAL_EXCEPTION", exceptions.map((item) => item.exceptionId));
  const issueContexts = loadReconciliationIssueContexts(database, {
    orderIds: exceptions.map((item) => item.orderId),
    ledgerEntryIds: exceptions.map((item) => item.ledgerEntryId),
  });
  return exceptions.map((exception) => serializeFinancialException(
    exception,
    exception.status === "OPEN" && ignored.has(exception.exceptionId),
    reconciliationIssueContext(issueContexts, {
      orderId: exception.orderId,
      ledgerEntryId: exception.ledgerEntryId,
    }),
  ));
}

function serializeFinancialException(exception: FinancialException, reminderIgnored: boolean, context: ReconciliationIssueContext) {
  return {
    exception_id: exception.exceptionId,
    reminder_ignored: reminderIgnored,
    provider_account_key: exception.providerAccountKey,
    exception_type: exception.exceptionType,
    ledger_entry_id: exception.ledgerEntryId,
    order_id: exception.orderId,
    candidate_id: exception.candidateId,
    context_key: exception.contextKey,
    details: exception.details,
    exception_fingerprint: exception.exceptionFingerprint,
    status: exception.status,
    resolution_operation_id: exception.resolutionOperationId,
    resolution: exception.resolution,
    created_at: new Date(exception.createdAt).toISOString(),
    resolved_at: nullableIsoTime(exception.resolvedAt),
    context,
  };
}

function nullableIsoTime(value: number | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

function serializeLedgerHealth(
  health: LedgerSchedulerHealth & { readonly enabled: boolean },
  freshness: CollectionFreshness,
) {
  return {
    enabled: health.enabled,
    state: health.state,
    in_flight: health.inFlight,
    last_attempt_at: health.lastAttemptAt,
    last_success_at: health.lastSuccessAt,
    last_error_code: health.lastErrorCode,
    consecutive_failures: health.consecutiveFailures,
    collection_ready: freshness.ready,
    last_success_age_milliseconds: freshness.lastSuccessAgeMilliseconds,
    maximum_success_age_milliseconds: freshness.maximumSuccessAgeMilliseconds,
  };
}

function serializeReconciliationHealth(
  health: ReconciliationSchedulerHealth & { readonly enabled: boolean },
  freshness: ConfirmationFreshness,
  unpaidOrders?: number,
) {
  return {
    enabled: health.enabled,
    state: health.state,
    in_flight: health.inFlight,
    last_attempt_at: health.lastAttemptAt,
    last_success_at: health.lastSuccessAt,
    last_error_code: health.lastErrorCode,
    consecutive_failures: health.consecutiveFailures,
    pending_orders: health.pendingOrders,
    ...(unpaidOrders !== undefined ? { unpaid_orders: unpaidOrders } : {}),
    continuation_pending: health.continuationPending,
    confirmation_ready: freshness.ready,
    last_success_age_milliseconds: freshness.lastSuccessAgeMilliseconds,
    maximum_success_age_milliseconds: freshness.maximumSuccessAgeMilliseconds,
  };
}

function serializeWebhookHealth(
  health: WebhookSchedulerHealth,
  fallbackCounts?: { readonly queued: number; readonly leased: number; readonly retryWait: number },
) {
  const queued = health.queuedDeliveries ?? fallbackCounts?.queued;
  const leased = health.leasedDeliveries ?? fallbackCounts?.leased;
  const retryWait = health.retryWaitDeliveries ?? fallbackCounts?.retryWait;
  return {
    enabled: health.enabled,
    state: health.state,
    in_flight: health.inFlight,
    last_attempt_at: health.lastAttemptAt,
    last_success_at: health.lastSuccessAt,
    last_error_code: health.lastErrorCode,
    consecutive_failures: health.consecutiveFailures,
    pending_deliveries: health.pendingDeliveries,
    ...(queued !== undefined ? { queued_deliveries: queued } : {}),
    ...(leased !== undefined ? { leased_deliveries: leased } : {}),
    ...(retryWait !== undefined ? { retry_wait_deliveries: retryWait } : {}),
    dead_letters: health.deadLetters,
  };
}

function serializeLedgerConflictSummary(summary: LedgerConflictSummary | null) {
  if (summary === null) return null;
  return {
    provider_account_key: summary.providerAccountKey,
    open: summary.open,
    resolved: summary.resolved,
    ignored: summary.ignored,
    total: summary.total,
    by_type: summary.byType.map((item) => ({
      conflict_type: item.conflictType,
      open: item.open,
      resolved: item.resolved,
      ignored: item.ignored,
      total: item.total,
    })),
  };
}

function serializeFinancialExceptionSummary(summary: FinancialExceptionSummary | null) {
  if (summary === null) return null;
  return {
    provider_account_key: summary.providerAccountKey,
    open: summary.open,
    resolved: summary.resolved,
    total: summary.total,
  };
}

function errorResponse(
  context: Context<AppEnvironment>,
  status: 400 | 401 | 403 | 404 | 409 | 410 | 413 | 415 | 422 | 429 | 500 | 503,
  code: HttpErrorCode,
  message: string,
  fields?: Readonly<Record<string, string>>,
): Response {
  const auditScope = currentAuditContext();
  if (auditScope) auditScope.errorCode = code;
  if (context.req.path.startsWith("/api/v2/")) {
    const retryable = status === 429 || status === 500 || (status === 503 &&
      !["site_paused", "system_not_configured", "webhook_disabled"].includes(code));
    return context.json({
      error: { code, retryable, hint: message, ...(fields ? { fields } : {}) },
      request_id: context.get("requestId"),
    }, status);
  }
  return context.json(
    {
      error: {
        code,
        message,
        request_id: context.get("requestId"),
        ...(fields ? { fields } : {}),
      },
    },
    status,
  );
}

class HttpApiError extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 422 | 429 | 503;
  readonly code: HttpErrorCode;
  readonly retryAfterSeconds: number | undefined;
  readonly fields: Readonly<Record<string, string>> | undefined;

  constructor(
    status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 422 | 429 | 503,
    code: HttpErrorCode,
    message: string,
    retryAfterSeconds?: number,
    fields?: Readonly<Record<string, string>>,
  ) {
    super(message);
    this.name = "HttpApiError";
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
    this.fields = fields;
  }
}

function serializeManualRecommendation(value: ManualRecommendation | null) {
  return value ? {
    amount_match: value.amountMatch,
    time_window_overlap: value.timeWindowOverlap,
    time_distance_milliseconds: value.timeDistanceMilliseconds,
    order_version: value.orderVersion,
    order_payment_status: value.orderPaymentStatus,
    ledger_match_count: value.ledgerMatchCount,
    ...(value.previousRefundOrderIds.length ? { previous_refund_order_ids: value.previousRefundOrderIds } : {}),
  } : null;
}

function scopedOrders(dependencies: AppDependencies, context: Context<AppEnvironment>): OrderService {
  return dependencies.sites ? dependencies.orders.forSite(context.get("apiClientId")) : dependencies.orders;
}
function serializeSite(site: SiteSnapshot) {
  return {
    client_id: site.clientId,
    api_client_id: site.apiClientId,
    revision: site.revision,
    configuration: site.configuration,
    secrets: site.secrets,
    api_key_id: site.apiKeyId,
    api_previous_expires_at: nullableIsoTime(site.apiPreviousExpiresAt),
    webhook_previous_expires_at: nullableIsoTime(site.webhookPreviousExpiresAt),
    webhook_key_id: site.webhookKeyId,
    created_at: new Date(site.createdAt).toISOString(),
    updated_at: new Date(site.updatedAt).toISOString(),
    deleted_at: site.deletedAt === null ? null : new Date(site.deletedAt).toISOString(),
  };
}

function adminQuery(context: Context<AppEnvironment>): URLSearchParams {
  const values = new URL(context.req.url).searchParams;
  const clientId = context.get("adminSiteId");
  if (clientId) values.set("api_client_id", clientId);
  return values;
}

function administratorEndpoint(context: Context<AppEnvironment>, suffix: string): string {
  const clientId = context.get("adminSiteId");
  return "/api/admin/v1" + (clientId ? "/sites/" + encodeURIComponent(clientId) : "") + suffix;
}

function publicCheckout(dependencies: AppDependencies, token: string) {
  const snapshot = dependencies.orders.publicCheckoutContext(token);
  const { checkout, orderId } = snapshot;
  const scope = currentAuditContext();
  if (scope) {
    scope.siteId = snapshot.siteId;
    scope.siteName = snapshot.siteName;
    scope.subjectType = "order";
    scope.subjectId = orderId;
  }
  if (!checkout.returnUrl || !dependencies.database.read(hasEpaySchema)) return snapshot;
  if (!dependencies.database.read(connection => readEpayOrder(connection, orderId))) return snapshot;
  const returnUrl = new URL(
    `/api/public/v1/checkouts/${encodeURIComponent(token)}/return`,
    dependencies.config.publicOrigin,
  ).href;
  return { ...snapshot, checkout: { ...checkout, returnUrl } };
}
