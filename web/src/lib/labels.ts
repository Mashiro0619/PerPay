import type {
  AdminLedgerEntryState,
  AdminOrderEvent,
  AdminOrderNotificationSummary,
  AdminOrderSummary,
  AlipayAccount,
  CheckoutStatus,
  FinancialException,
  LedgerConflictType,
  PaymentStatus,
  WebhookAttemptOutcome,
  WebhookDeliveryStatus,
} from "@/api/client";
import { labelLookup, labelTable } from "./label-table";

export type StatusTone = "success" | "warning" | "danger" | "muted" | "neutral";

export interface LabelSpec {
  readonly label: string;
  readonly tone: StatusTone;
}

export function accountCollectionStatus(account: AlipayAccount): LabelSpec {
  if (account.environment === "SANDBOX") return { label: "旧沙箱账号", tone: "danger" };
  if (!account.enabled) return { label: "已停用", tone: "muted" };
  if (!account.configured) return { label: "待完善", tone: "warning" };
  // A previous manual connection test cannot establish current scan coverage.
  const health = account.health;
  if (health?.collection_ready) return { label: "已就绪", tone: "success" };
  if (health?.last_error_code || health?.state === "stopped" || health?.last_success_at) {
    return { label: "暂不可收款", tone: "danger" };
  }
  if (account.last_check && !account.last_check.ok) return { label: "连接异常", tone: "danger" };
  return { label: "等待查账", tone: "warning" };
}

export const PAYMENT_STATUS_META: Record<PaymentStatus, LabelSpec> = labelTable({
  UNPAID: { label: "待付款", tone: "muted" },
  CONFIRMED: { label: "已确认", tone: "success" },
  DISPUTED: { label: "有争议", tone: "danger" },
});

export const CHECKOUT_STATUS_META: Record<CheckoutStatus, LabelSpec> = labelTable({
  OPEN: { label: "开放中", tone: "neutral" },
  EXPIRED: { label: "已过期", tone: "muted" },
  CLOSED: { label: "已关闭", tone: "muted" },
});

export function orderPrimaryStatus(payment: PaymentStatus, checkout: CheckoutStatus): LabelSpec {
  if (payment === "CONFIRMED" || payment === "DISPUTED") return PAYMENT_STATUS_META[payment];
  if (checkout === "OPEN") return { label: PAYMENT_STATUS_META.UNPAID.label, tone: "warning" };
  return CHECKOUT_STATUS_META[checkout === "CLOSED" ? "CLOSED" : "EXPIRED"];
}

export function orderStatusProps({ payment, checkout }: AdminOrderSummary) {
  return {
    ...orderPrimaryStatus(payment.status, checkout.status),
    pulse: payment.status === "UNPAID" && checkout.status === "OPEN",
  };
}

export const PAYMENT_BASIS_LABEL: Record<string, string> = labelTable({
  NONE: "未确认",
  INFERRED: "自动匹配",
  MANUAL: "人工确认",
});

export const REFUND_STATUS_META: Record<string, LabelSpec> = labelTable({
  NONE: { label: "无退款", tone: "muted" },
  PARTIAL: { label: "部分退款", tone: "warning" },
  FULL: { label: "全额退款", tone: "neutral" },
});

export const WEBHOOK_STATUS_META: Record<WebhookDeliveryStatus, LabelSpec> = labelTable({
  PENDING: { label: "待发送", tone: "muted" },
  LEASED: { label: "发送中", tone: "neutral" },
  RETRY_WAIT: { label: "等待重试", tone: "warning" },
  ACKNOWLEDGED: { label: "已送达", tone: "success" },
  DEAD_LETTER: { label: "投递失败", tone: "danger" },
});

export const ORDER_NOTIFICATION_META: Record<
  NonNullable<AdminOrderNotificationSummary["status"]>,
  LabelSpec
> = labelTable({
  NOT_CONFIGURED: { label: "未配置", tone: "muted" },
  NO_EVENT: { label: "无需通知", tone: "muted" },
  UNMATERIALIZED: { label: "无投递记录", tone: "muted" },
  ...WEBHOOK_STATUS_META,
});

export function orderNotification(order: AdminOrderSummary): LabelSpec | null {
  const status = order.notification_summary?.status;
  if (!status || status === "NO_EVENT" || status === "NOT_CONFIGURED") return null;
  return ORDER_NOTIFICATION_META[status] ?? { label: status, tone: "muted" };
}

export const WEBHOOK_OUTCOME_META: Record<WebhookAttemptOutcome, LabelSpec> = labelTable({
  STARTED: { label: "进行中", tone: "neutral" },
  ACKNOWLEDGED: WEBHOOK_STATUS_META.ACKNOWLEDGED,
  RETRYABLE_FAILURE: { label: "可重试失败", tone: "warning" },
  PERMANENT_FAILURE: { label: "永久失败", tone: "danger" },
  OUTCOME_UNKNOWN: { label: "结果未知", tone: "warning" },
});

export const WEBHOOK_FORMAT_LABEL: Record<string, string> = labelTable({
  NATIVE_JSON_V2: "原生 JSON",
  EPAY_V1: "易支付 V1",
  EPAY_V2: "易支付 V2",
  native: "原生 JSON",
  epay_v1: "易支付 V1",
  epay_v2: "易支付 V2",
});

export const ORDER_EVENT_LABEL: Record<AdminOrderEvent["event_type"], string> = labelTable({
  CREATED: "创建订单",
  CHECKOUT_CLOSED: "关闭收银台",
  CHECKOUT_EXPIRED: "收银台过期",
  PAYMENT_CONFIRMED: "确认收款",
  PAYMENT_DISPUTED: "付款争议",
  REFUND_UPDATED: "退款状态变更",
});

export const LEDGER_STATE_META: Record<AdminLedgerEntryState, LabelSpec> = labelTable({
  UNALLOCATED: { label: "未关联", tone: "muted" },
  CANDIDATE: { label: "待核对", tone: "warning" },
  ALLOCATED: { label: "已入账", tone: "success" },
  CONFLICT: { label: "有冲突", tone: "danger" },
  ISOLATED: { label: "已隔离", tone: "danger" },
  IGNORED: { label: "已忽略", tone: "muted" },
});

function statusLookup(labels: Record<string, LabelSpec>) {
  return (value: string): LabelSpec => labels[value] ?? { label: value, tone: "muted" };
}

export const ledgerStateSpec = statusLookup(LEDGER_STATE_META);

export const LEDGER_DIRECTION_LABEL: Record<string, string> = labelTable({
  CREDIT: "收入",
  DEBIT: "支出",
});

export const EXCEPTION_TYPE_LABEL: Record<FinancialException["exception_type"], string> = labelTable({
  UNMATCHED_CREDIT: "未匹配收款",
  UNMATCHED_DEBIT: "未匹配支出",
  AMBIGUOUS_MATCH: "多笔候选冲突",
  CHECKOUT_ENDED_PAYMENT: "过期/关闭后付款",
  DUPLICATE_PAYMENT: "重复付款",
  AMOUNT_MISMATCH: "金额不一致",
  UNLINKED_REFUND: "未关联退款",
  RECONCILIATION_CONFLICT: "对账状态冲突",
});

export const CONFLICT_TYPE_LABEL: Record<LedgerConflictType, string> = labelTable({
  RAW_PAGE_VARIANT: "账单页内容变化",
  DUPLICATE_EXTERNAL_ID: "同一流水号的记录不一致",
  MISSING_EXTERNAL_ID: "缺少流水号",
  INVALID_AMOUNT: "流水金额异常",
  INVALID_TIMESTAMP: "时间格式异常",
  INVALID_DIRECTION: "收支方向异常",
  INVALID_SHAPE: "记录结构异常",
});

const CONFLICT_REASON_TRANSLATIONS: Record<string, string> = labelTable({
  "amount is missing": "账单记录缺少金额。",
  "amount is outside the supported range": "金额为零或超出支持范围。",
  "occurred time is missing": "账单记录缺少入账时间。",
  "occurred time offset is invalid": "入账时间的时区偏移无效。",
  "occurred time is invalid": "入账时间格式无效，无法识别。",
  "direction is missing": "账单记录缺少收支方向。",
  "direction is invalid": "收支方向无法识别为收入或支出。",
  "provider event has no account-scoped external ID": "账单记录缺少外部流水号。",
  "provider event fields are outside the persistence contract": "账单记录字段超长或结构不符合要求。",
  "provider event normalization failed": "账单记录格式异常，无法解析。",
  "same external ID has a different normalized semantic fingerprint":
    "同一流水号的金额、时间或账户等信息不一致",
  "same external ID has a different declared timestamp precision":
    "同一流水号的时间精度不一致",
});

export function conflictReasonLabel(raw: string | null | undefined): string {
  if (!raw) return "—";
  return CONFLICT_REASON_TRANSLATIONS[raw.trim()] ?? raw;
}

export const CONFLICT_TYPE_HINT: Record<LedgerConflictType, string> = labelTable({
  RAW_PAGE_VARIANT:
    "同一时段的支付宝账单有变化。系统会在补查结果稳定后自动处理，无需手动确认。",
  DUPLICATE_EXTERNAL_ID:
    "对照支付宝账单核实差异，避免将同一笔钱重复入账。",
  MISSING_EXTERNAL_ID:
    "缺少外部流水号，记录已隔离，未入账。",
  INVALID_AMOUNT:
    "金额无效或与收支方向不符，记录已隔离，未入账。",
  INVALID_TIMESTAMP:
    "无法识别入账时间，记录已隔离，未入账。",
  INVALID_DIRECTION:
    "无法判断是收入还是支出，记录已隔离，未入账。",
  INVALID_SHAPE:
    "账单信息不全或格式有误，记录已隔离，未入账。",
});

export const CONFLICT_ACTION_LABEL: Record<string, string> = labelTable({
  KEEP_EXISTING: "保留原流水",
  ACKNOWLEDGE_ISOLATED: "确认隔离",
  CONFIRM_VARIANT: "自动确认变动",
});

export const BACKUP_ERROR_STAGE_LABEL: Record<string, string> = labelTable({
  state: "状态读取",
  database_backup: "数据库备份",
  verification: "校验归档",
  retention: "清理旧备份",
  restore: "恢复备份",
  unknown: "未知阶段",
});

export const OFFICIAL_UPDATE_DISABLED_LABEL: Record<string, string> = labelTable({
  demo_read_only: "当前演示环境未启用官方更新检查。",
  disabled_by_config: "已通过配置关闭官方更新检查。",
  not_configured: "未配置官方更新检查地址。",
});

export const ALIPAY_ENV_LABEL: Record<string, string> = labelTable({
  PRODUCTION: "正式环境",
  SANDBOX: "沙箱环境",
});

export const CANDIDATE_STATUS_LABEL: Record<string, LabelSpec> = labelTable({
  ELIGIBLE: { label: "待选", tone: "warning" },
  SELECTED: { label: "已选用", tone: "success" },
  SUPERSEDED: { label: "已替代", tone: "muted" },
});

export const WEBHOOK_ERROR_CODE_LABEL: Record<string, string> = labelTable({
  // Transport errors (src/notifications/transport.ts)
  payment_confirmation_revoked: "付款确认已撤销",
  webhook_target_invalid: "回调地址无效",
  target_address_forbidden: "目标地址受限（内网/保留段）",
  target_address_limit: "目标解析地址超限",
  dns_no_addresses: "域名无可用解析记录",
  dns_failed: "域名解析失败",
  transport_timeout: "请求超时",
  transport_cancelled: "请求已取消",
  transport_cancelled_before_send: "停机前取消，等待重试",
  transport_network: "网络连接失败",
  tls_verification_failed: "TLS 证书校验失败",
  request_headers_invalid: "请求头无效",
  request_body_too_large: "请求体过大",
  response_status_invalid: "响应状态码无效",
  response_headers_invalid: "响应头无效",
  response_body_too_large: "响应体过大",
  // Ack assessment errors (src/notifications/model.ts)
  http_status_not_ack: "商户接口未返回 HTTP 200",
  ack_content_type_invalid: "应答 Content-Type 无效",
  ack_content_encoding_invalid: "应答编码不受支持",
  ack_json_invalid: "应答 JSON 无法解析",
  ack_shape_invalid: "应答格式不符合约定",
  ack_event_mismatch: "应答 event_id 不匹配",
  ack_delivery_mismatch: "应答 delivery_id 不匹配",
  acknowledged: "已确认送达",
  // Legacy / generic fallback codes
  invalid_ack: "应答内容无效",
  http_error: "HTTP 响应异常",
  http_rejected: "目标拒绝接收",
  timeout: "请求超时",
  dns_error: "域名解析失败",
  tls_error: "TLS 证书校验失败",
  connection_refused: "连接被拒绝",
  network_error: "网络连接失败",
  forbidden_target: "目标地址受限",
  redirect_blocked: "已拦截重定向",
  response_too_large: "响应体过大",
  lease_recovered: "投递任务超时后已恢复",
  attempt_lease_expired: "投递任务超时",
  lease_expired_outcome_unknown: "投递任务超时，结果未知",
  signing_key_unavailable: "签名密钥不可用",
});

export const EXCEPTION_RESOLUTION_LABEL: Record<string, string> = labelTable({
  auto_settled: "系统自动确认收款",
  manually_settled: "管理员人工确认收款",
  dispute_reconfirmed: "已重新确认争议订单",
  superseded_by_settlement: "流水已确认至其他订单",
});

export const RESOLVED_EXCEPTION_FACT_LABEL: Record<string, string> = labelTable({
  possible_underpayment: "发现时入账金额低于应付金额。",
  possible_overpayment: "发现时入账金额高于应付金额。",
  exact_amount_arrived_after_checkout_end: "收银台结束后收到同额付款。",
  no_exact_amount_slot_interval: "付款时段内未找到应付金额一致的订单。",
  order_already_has_primary_settlement: "发现时该订单已有一笔确认收款。",
  disputed_order_reconfirmed_with_another_payment: "原订单已用另一笔流水重新确认。",
  settlement_reversed: "原收款关联曾被管理员撤销。",
  checkout_closed: "收银台关闭后收到付款流水。",
  checkout_expired: "收银台过期后收到付款流水。",
  amount_mismatch: "发现时实收金额与订单应付金额不一致。",
  duplicate_payment: "发现时订单已确认收款，又收到一笔同额付款。",
  multiple_candidates: "发现时多笔订单或流水符合条件。",
});

export const EXCEPTION_REASON_LABEL: Record<string, string> = labelTable({
  possible_underpayment: "入账金额低于应付金额，请核对付款凭证。",
  possible_overpayment: "入账金额高于应付金额，请核对付款凭证。",
  exact_amount_arrived_after_checkout_end: "收银台结束后收到同额付款。",
  no_exact_amount_slot_interval: "付款时段内没有找到应付金额一致的订单。",
  order_already_has_primary_settlement: "该订单已有一笔确认收款，请核对这笔额外入账。",
  disputed_order_reconfirmed_with_another_payment: "原订单已用另一笔流水重新确认，请核对这笔入账。",
  settlement_reversed: "原收款关联已被管理员撤销，请重新核对订单与流水状态。",
  checkout_closed: "收银台关闭后收到付款流水。",
  checkout_expired: "收银台过期后收到付款流水。",
  amount_mismatch: "实收金额与订单应付金额不一致。",
  duplicate_payment: "订单已确认收款，又收到一笔同额付款。",
  multiple_candidates: "多笔订单或流水符合条件，请核对付款凭证。",
});

export const webhookErrorLabel = labelLookup(WEBHOOK_ERROR_CODE_LABEL, "");

export const CONFLICT_STATUS_META: Record<string, LabelSpec> = labelTable({
  OPEN: { label: "待处理", tone: "danger" },
  RESOLVED: { label: "已解决", tone: "success" },
  IGNORED: { label: "已忽略", tone: "muted" },
});

export const MATCH_STATUS_META: Record<string, LabelSpec> = labelTable({
  SETTLED: { label: "已关联", tone: "success" },
  REVERSED: { label: "已撤销", tone: "muted" },
});

export const MATCH_EVIDENCE_LABEL: Record<string, string> = labelTable({
  AMOUNT_INFERRED: "金额自动匹配",
  MANUAL: "人工确认",
});

export const matchStatusSpec = statusLookup(MATCH_STATUS_META);
export const candidateStatusSpec = statusLookup(CANDIDATE_STATUS_LABEL);
const conflictStatusSpec = statusLookup(CONFLICT_STATUS_META);

export function matchEvidenceLabel(type: string) {
  return MATCH_EVIDENCE_LABEL[type] ?? type;
}

export function conflictState({ status, conflict_type }: { status: string; conflict_type: string }) {
  const waiting = status === "OPEN" && conflict_type === "RAW_PAGE_VARIANT";
  const spec: LabelSpec = waiting
    ? { label: "等待补查", tone: "neutral" }
    : conflictStatusSpec(status);
  return { spec, needsReview: status === "OPEN" && !waiting };
}

export const WORK_ITEM_TYPE_LABEL: Record<string, string> = labelTable({
  ALL: "全部类型",
  FINANCIAL_EXCEPTION: "账务异常",
  LEDGER_CONFLICT: "账本冲突",
  NOTIFICATION_FAILURE: "需关注的通知",
});

export const HEALTH_STATE_META: Record<string, LabelSpec> = labelTable({
  ready: { label: "运行正常", tone: "success" },
  healthy: { label: "正常", tone: "success" },
  running: { label: "运行中", tone: "success" },
  catching_up: { label: "追赶补查", tone: "warning" },
  idle: { label: "空闲", tone: "muted" },
  degraded: { label: "降级", tone: "warning" },
  not_ready: { label: "未就绪", tone: "danger" },
  stopped: { label: "已停止", tone: "danger" },
  disabled: { label: "未启用", tone: "muted" },
  unhealthy: { label: "异常", tone: "danger" },
  unavailable: { label: "不可用", tone: "danger" },
});

export const COLLECTION_MODE_LABEL: Record<string, string> = labelTable({
  FIXED: "固定单账号",
  RANDOM: "随机分配",
  WEIGHTED: "按权重分配",
});

export const MAINTENANCE_KIND_LABEL: Record<string, string> = labelTable({
  BACKUP: "数据库备份",
  RESTORE: "数据库恢复",
  DELETE_BACKUP: "删除备份",
  ARCHIVE: "历史归档",
});

export const MAINTENANCE_STATUS_META: Record<string, LabelSpec> = labelTable({
  QUEUED: { label: "排队中", tone: "muted" },
  RUNNING: { label: "执行中", tone: "warning" },
  SUCCEEDED: { label: "已完成", tone: "success" },
  FAILED: { label: "失败", tone: "danger" },
});

export const SCAN_KIND_LABEL: Record<string, string> = labelTable({
  NORMAL: "常规轮询",
  COMPENSATION_10M: "10 分钟补查",
  COMPENSATION_1H: "1 小时补查",
  COMPENSATION_1D: "24 小时补查",
});

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatRelativeAge(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec} 秒前`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  return `${Math.floor(hour / 24)} 天前`;
}

const WEBHOOK_EVENT_LABEL: Record<string, string> = labelTable({
  ...ORDER_EVENT_LABEL,
  "payment.confirmed": ORDER_EVENT_LABEL.PAYMENT_CONFIRMED,
  "payment.disputed": ORDER_EVENT_LABEL.PAYMENT_DISPUTED,
  "order.expired": "订单过期",
  "order.closed": "订单关闭",
  "refund.updated": ORDER_EVENT_LABEL.REFUND_UPDATED,
});

export const webhookEventLabel = labelLookup(WEBHOOK_EVENT_LABEL);
