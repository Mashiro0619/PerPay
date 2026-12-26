import type { Context, Hono } from "hono";
import { AlipayAccountError } from "../alipay-accounts/model.ts";
import { currentAuditContext } from "../audit/context.ts";
import { BackupDownloadError } from "../backup/catalog.ts";
import { CheckoutThemeError } from "../checkout-themes/store.ts";
import { AdminOperationError } from "../database/admin-operation-store.ts";
import { DatabaseLeaseUnavailable } from "../database/database.ts";
import { SearchBusyError } from "../database/search.ts";
import { EpayError } from "../epay/store.ts";
import { IdentityError } from "../identity/service.ts";
import { ForwardedAddressError } from "../infrastructure/network/trusted-proxy.ts";
import { LedgerConflictError } from "../ledger/model.ts";
import { MaintenanceError } from "../maintenance/model.ts";
import { WebhookTargetError } from "../notifications/model.ts";
import { WebhookStoreError } from "../notifications/store.ts";
import { NativeCursorError } from "../orders/native.ts";
import { OrderError } from "../orders/service.ts";
import { ReconciliationError } from "../reconciliation/store.ts";
import { SettingsError } from "../settings/store.ts";
import { SettingsFieldError } from "../settings/validation.ts";
import { ListQueryError } from "../shared/list-query.ts";
import { SiteError } from "../sites/store.ts";
import type { AppEnvironment } from "./app.ts";
import type { HttpErrorCode } from "./error-codes.ts";

type RequestErrorStatus = 400 | 401 | 403 | 404 | 409 | 413 | 415 | 422 | 429 | 503;

export class HttpApiError extends Error {
  readonly status: RequestErrorStatus;
  readonly code: HttpErrorCode;
  readonly retryAfterSeconds: number | undefined;
  readonly fields: Readonly<Record<string, string>> | undefined;

  constructor(
    status: RequestErrorStatus,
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

// These services already provide the public message.
type RequestError = IdentityError | OrderError | SettingsError | SiteError | EpayError | AlipayAccountError;
const requestStatus = {
  invalid_credentials: 401,
  session_invalid: 401,
  api_client_invalid: 401,
  csrf_invalid: 403,
  current_password_incorrect: 403,
  password_unchanged: 409,
  api_nonce_replayed: 409,
  identity_already_initialized: 409,
  auth_rate_limited: 429,
  identity_not_initialized: 503,
  password_work_busy: 503,
  order_not_found: 404,
  checkout_not_found: 404,
  idempotency_conflict: 409,
  merchant_order_no_conflict: 409,
  order_archived: 409,
  order_close_not_allowed: 409,
  amount_slots_exhausted: 503,
  alipay_accounts_unavailable: 503,
  order_clock_unavailable: 503,
  system_not_configured: 503,
  webhook_disabled: 422,
  webhook_target_invalid: 422,
  webhook_target_not_allowed: 422,
  no_eligible_amount: 422,
  return_url_invalid: 422,
  return_url_not_allowed: 422,
  provider_application_key_missing: 422,
  provider_application_key_verification_failed: 422,
  settings_revision_conflict: 409,
  provider_switch_blocked: 409,
  provider_application_key_rotation_not_supported: 409,
  provider_application_key_change_pending: 409,
  provider_application_key_change_conflict: 409,
  settings_not_configured: 503,
  site_not_found: 404,
  site_revision_conflict: 409,
  site_operation_conflict: 409,
  site_client_id_conflict: 409,
  site_has_history: 409,
  site_paused: 503,
  site_order_limit_exceeded: 503,
  site_secret_missing: 409,
  site_collection_required: 422,
  site_collection_invalid: 422,
  epay_revision_conflict: 409,
  epay_secret_missing: 422,
  epay_not_configured: 422,
  alipay_account_not_found: 404,
  alipay_account_revision_conflict: 409,
  alipay_account_creation_conflict: 409,
  alipay_account_in_use: 409,
  alipay_account_app_conflict: 409,
  alipay_account_not_configured: 409,
} as const satisfies Record<RequestError["code"], RequestErrorStatus>;

// The same code can have a different status at delivery time than at order creation.
type ProcessingError = ReconciliationError | LedgerConflictError | WebhookStoreError;
const processingErrors = {
  candidate_not_found: [404, "可能匹配的记录或订单不存在"],
  match_not_found: [404, "收款关联不存在"],
  match_state_conflict: [409, "资金事实或处理状态已经变化"],
  candidate_set_changed: [409, "可能匹配的记录集合已经变化，请刷新后重新判断"],
  operation_conflict: [409, "资金操作编号已用于不同请求"],
  financial_clock_unavailable: [503, "资金操作时钟暂时不可用"],
  ledger_conflict_not_found: [404, "账本冲突不存在"],
  ledger_conflict_state_conflict: [409, "账本冲突处理状态已经变化"],
  ledger_conflict_action_not_allowed: [409, "该账本冲突不允许执行此处理动作"],
  ledger_conflict_operation_conflict: [409, "账本冲突处理编号已用于不同请求"],
  webhook_delivery_not_found: [404, "通知投递不存在"],
  webhook_operation_conflict: [409, "重新发送的操作编号已用于不同的通知请求"],
  webhook_delivery_state_conflict: [409, "通知投递状态已经变化"],
  webhook_payment_confirmation_revoked: [409, "原付款确认已撤销，不能重新发送成功通知，请核对订单当前状态。"],
  webhook_disabled: [409, "通知功能未启用"],
  webhook_target_inactive: [409, "通知目标不再属于当前允许的 origin"],
  webhook_unavailable: [503, "通知服务暂时繁忙或不可用，请稍后重试"],
  webhook_signing_key_rollback: [503, "通知签名密钥不可用"],
  webhook_signing_key_unavailable: [503, "通知签名密钥不可用"],
} as const satisfies Record<ProcessingError["code"], readonly [404 | 409 | 503, string]>;

const themeErrors = {
  theme_not_found: [404, "checkout_theme_not_found"],
  theme_revision_conflict: [409, "checkout_theme_revision_conflict"],
  theme_limit_exceeded: [409, "checkout_theme_limit_exceeded"],
  asset_owner_not_found: [404, "checkout_asset_owner_not_found"],
  asset_not_found: [404, "checkout_asset_not_found"],
  asset_invalid: [422, "checkout_asset_invalid"],
  asset_version_conflict: [409, "checkout_asset_version_conflict"],
} as const satisfies Record<CheckoutThemeError["code"], readonly [404 | 409 | 422, HttpErrorCode]>;

export function registerHttpErrors(app: Hono<AppEnvironment>) {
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
    if (error instanceof BackupDownloadError || error instanceof MaintenanceError || error instanceof AdminOperationError) {
      return errorResponse(context, error.status, error.code, error.message);
    }
    if (error instanceof CheckoutThemeError) {
      const [status, code] = themeErrors[error.code];
      return errorResponse(context, status, code, error.message);
    }
    if (error instanceof WebhookTargetError) {
      return errorResponse(context, 422, error.code, "请填写本站允许的 HTTPS 通知地址。");
    }
    if (error instanceof ForwardedAddressError) {
      return errorResponse(context, 400, "forwarded_header_invalid", "受信代理提供的 X-Forwarded-For 无效");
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
    if (
      error instanceof HttpApiError || error instanceof IdentityError ||
      error instanceof OrderError || error instanceof SiteError
    ) {
      if (error.retryAfterSeconds !== undefined) context.header("retry-after", String(error.retryAfterSeconds));
      if (error instanceof HttpApiError) return errorResponse(context, error.status, error.code, error.message, error.fields);
      const fields = error.code === "site_client_id_conflict" ? { client_id: error.message } : undefined;
      return errorResponse(context, requestStatus[error.code], error.code, error.message, fields);
    }
    if (error instanceof SettingsError || error instanceof EpayError || error instanceof AlipayAccountError) {
      return errorResponse(context, requestStatus[error.code], error.code, error.message);
    }
    if (error instanceof ReconciliationError || error instanceof LedgerConflictError || error instanceof WebhookStoreError) {
      const [status, fallback] = processingErrors[error.code];
      const message = error instanceof WebhookStoreError && /[\u3400-\u9fff]/u.test(error.message)
        ? error.message : fallback;
      return errorResponse(context, status, error.code, message);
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
}

function errorResponse(
  context: Context<AppEnvironment>,
  status: RequestErrorStatus | 410 | 500,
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
