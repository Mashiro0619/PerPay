import { AUDIT_CATEGORY_LABELS, type AuditCategory } from "../../../src/shared/audit";
import type {
  AdminLedgerEntryState,
  AdminOrderEvent,
  AdminOrderNotificationSummary,
  AlipayAccount,
  CheckoutStatus,
  FinancialException,
  LedgerConflictType,
  PaymentStatus,
  WebhookAttemptOutcome,
  WebhookDeliveryStatus,
} from "@/api/client";

export type StatusTone = "success" | "warning" | "danger" | "muted" | "neutral";

export interface LabelSpec {
  readonly label: string;
  readonly tone: StatusTone;
}

// Keys come from query parameters, log fields and server responses, including unknown values.
// A missing label must not resolve to an inherited property such as "constructor".
function labelTable<T extends object>(entries: T): T {
  return Object.assign(Object.create(null), entries);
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

export function ledgerStateSpec(state: string): LabelSpec {
  return LEDGER_STATE_META[state as AdminLedgerEntryState] ?? { label: state, tone: "muted" };
}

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

export const MANUAL_SCAN_UNAVAILABLE_LABEL: Record<string, string> = labelTable({
  demo_read_only: "本地演示环境未连接支付宝，暂不支持手动查账",
  not_configured: "尚未完成收款账号密钥配置",
  account_disabled: "该收款账号已停用",
  transitioning: "查账服务正在启动或切换状态，请稍候",
  stopped: "查账服务已停止",
  stopping: "系统正在停止，暂不可查账",
  storage_unavailable: "存储暂不可用，无法执行查账",
  database_unavailable: "数据库暂不可用，无法执行查账",
  in_progress: "已有查账任务正在执行",
  maintenance: "系统维护期间暂停查账",
  unavailable: "支付宝查账服务暂不可用",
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

export const AUDIT_SOURCE_LABEL: Record<string, string> = labelTable({
  CORE: "核心审计",
  HTTP: "接口访问",
  BACKGROUND: "后台任务",
  MAINTENANCE: "系统维护",
  INTERNAL: "内部事件",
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

export function webhookErrorLabel(code: string | null | undefined): string {
  if (!code) return "";
  return WEBHOOK_ERROR_CODE_LABEL[code] ?? code;
}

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

export const ACTOR_TYPE_LABEL: Record<string, string> = labelTable({
  ADMIN: "管理员",
  API_CLIENT: "业务网站",
  SYSTEM: "系统",
  ANONYMOUS: "匿名",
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

export function webhookEventLabel(eventType: string | null | undefined): string {
  if (!eventType) return "—";
  return WEBHOOK_EVENT_LABEL[eventType] ?? eventType;
}

export function auditCategoryLabel(category: AuditCategory): string {
  return Object.hasOwn(AUDIT_CATEGORY_LABELS, category) ? AUDIT_CATEGORY_LABELS[category] : category;
}

export const AUDIT_ACTION_LABEL: Record<string, string> = labelTable({
  "activity.capture_gap": "活动记录采样缺口",
  "admin.allowlist_disabled": "关闭 IP 白名单",
  "admin.initialized": "初始化管理员账号",
  "admin.login": "管理员登录",
  "admin.logout": "管理员退出登录",
  "admin.password_changed": "修改管理员密码",
  "admin.password_recover": "恢复管理员密码",
  "admin.session_revoked": "下线单个会话",
  "admin.sessions_revoke_all": "下线全部会话",
  "admin.sessions_revoke_others": "下线其他设备会话",
  "alipay_account.application_key_activated": "启用新应用密钥对",
  "alipay_account.application_key_discarded": "丢弃待启用密钥对",
  "alipay_account.application_key_generated": "生成应用密钥对",
  "alipay_account.application_key_prepared": "预生成应用密钥对",
  "alipay_account.application_key_regenerated": "重新生成应用密钥对",
  "alipay_account.checked": "测试收款账号连接",
  "alipay_account.created": "新增收款账号",
  "alipay_account.deleted": "删除收款账号",
  "alipay_account.updated": "更新收款账号",
  "api.authentication": "接口鉴权",
  "api_client.initialized": "初始化 API 客户端密钥",
  "api_client.rotated": "轮换 API 客户端密钥",
  "audit.export_generated": "导出审计日志",
  "backup.command.invalid": "无效的备份命令",
  "backup.cycle": "执行定时备份",
  "backup.delete": "删除备份文件",
  "backup.download_requested": "下载备份文件",
  "backup.files.list": "列出备份文件",
  "backup.health": "备份健康检查",
  "backup.list": "查询备份清单",
  "backup.lock.clear": "清理备份锁",
  "backup.lock.inspect": "检查备份锁状态",
  "backup.restore": "恢复数据库备份",
  "backup.retention": "清理过期备份",
  "backup.run_once": "执行即时备份",
  "backup.scheduler": "备份调度器运行",
  "checkout_asset.deleted": "删除收银台图片",
  "checkout_asset.updated": "上传收银台图片",
  "checkout_theme.created": "新建收银台主题",
  "checkout_theme.deleted": "删除收银台主题",
  "checkout_theme.synced": "同步收银台主题到站点",
  "checkout_theme.updated": "更新收银台主题",
  "epay.configuration_exported": "导出易支付对接配置",
  "epay.configuration_updated": "更新易支付配置",
  "epay.secret_rotated": "轮换易支付密钥",
  "epay.secret_viewed": "查看易支付密钥",
  "financial.auto_settlement": "自动对账确认收款",
  "financial.manual_settlement": "人工确认收款",
  "financial.reverse_settlement": "撤销收款关联",
  "financial.record_refund": "记录退款状态",
  "financial.supersede_candidate": "替换候选匹配",
  "financial.match_reversed": "撤销收款关联",
  "financial.refund_recorded": "记录退款状态",
  "history.archive.created": "创建历史归档",
  "history.archive.deleted": "删除历史归档",
  "history.archive.download_requested": "下载历史归档",
  "http.request": "接口请求",
  "ledger.conflict_existing_kept": "账本冲突保留原流水",
  "ledger.conflict_isolation_acknowledged": "确认隔离记录",
  "ledger.conflict_variant_confirmed": "确认接受变动记录",
  "ledger.manual_scan_requested": "手动触发流水查账",
  "ledger.scan": "支付宝流水扫描",
  "ledger_scheduler_failed": "流水扫描调度异常",
  "maintenance.backups.list": "列出维护备份",
  "maintenance.command.invalid": "无效的维护命令",
  "maintenance.completed": "维护任务完成",
  "maintenance.database.compact": "压缩数据库",
  "maintenance.history.archive": "执行历史数据归档",
  "maintenance.lock.clear": "清理维护锁",
  "maintenance.lock.inspect": "检查维护锁状态",
  "maintenance.publication_lock.clear": "清理发布锁",
  "maintenance.publication_lock.inspect": "检查发布锁状态",
  "maintenance.quarantine.delete": "删除隔离记录",
  "maintenance.quarantine.list": "列出隔离记录",
  "maintenance.quarantine.prune": "清理过期隔离记录",
  "maintenance.requested": "发起维护任务",
  "maintenance.restore": "执行维护恢复",
  "maintenance.storage.inspect": "检查存储占用",
  "orders.checkout_closed": "关闭订单收银台",
  "orders.checkout_expired": "订单收银台过期",
  "orders.created": "创建收款订单",
  "orders.export_generated": "导出订单 CSV",
  "orders.refund_mark": "更新订单退款标记",
  "reconciliation.sweep": "自动对账巡检",
  "reconciliation_entry_failed": "单条流水对账失败",
  "reconciliation_order_failed": "单笔订单对账失败",
  "reconciliation_scheduler_startup_failed": "对账调度器启动失败",
  "reconciliation_sweep_trigger_failed": "触发对账巡检失败",
  "settings.admin_access_updated": "更新后台访问控制",
  "settings.advanced_updated": "更新高级参数",
  "settings.backup_updated": "更新自动备份策略",
  "settings.collection_code_updated": "更新收款码配置",
  "settings.collection_policy_updated": "更新查账与默认策略",
  "settings.collection_updated": "更新收款配置",
  "settings.display_updated": "更新品牌与展示设置",
  "settings.notifications_updated": "更新通知策略",
  "settings.provider_application_key_activated": "启用新应用密钥对",
  "settings.provider_application_key_discarded": "丢弃待启用密钥对",
  "settings.provider_application_key_generated": "生成应用密钥对",
  "settings.provider_application_key_prepared": "预生成应用密钥对",
  "settings.provider_application_key_regenerated": "重新生成应用密钥对",
  "settings.provider_updated": "更新支付渠道配置",
  "settings.secret_revealed": "查看系统密钥",
  "settings.webhook_secret_rotated": "轮换回调签名密钥",
  "site.client_id_changed": "修改站点 Client ID",
  "site.checkout_theme_synced": "同步收银台主题",
  "site.checkout_theme_unbound": "解绑收银台主题",
  "site.created": "新建业务网站",
  "site.deleted": "删除业务网站",
  "site.secret_rotated": "轮换站点密钥",
  "site.secret_viewed": "查看站点密钥",
  "site.updated": "更新业务网站配置",
  "site_defaults.updated": "更新新站点默认策略",
  "system.start_failed": "系统启动失败",
  "system.started": "系统启动完成",
  "system.stopped": "系统已停止",
  "system.stopping": "系统正在停止",
  "system.update_requested": "发起系统更新",
  "webhook.delivery": "投递回调通知",
  "webhook.delivery_batch_redelivered": "批量补发回调通知",
  "webhook.delivery_batch_retried": "批量重试回调通知",
  "webhook.delivery_redelivered": "补发回调通知",
  "webhook.delivery_retried": "重试回调通知",
  "webhook.dispatch": "派发回调事件",
  "webhook.signing_key_initialized": "初始化回调签名密钥",
  "webhook.signing_key_rotated": "轮换回调签名密钥",
  "webhook_delivery_trigger_failed": "触发回调投递失败",
  "webhook_manual_retry_failed": "手动重试回调失败",
  "webhook_scheduler_failed": "回调调度器运行异常",
  "webhook_scheduler_startup_failed": "回调调度器启动失败",
  "work_items.ignore": "忽略待处理提醒",
  "work_items.ignore_all": "全部忽略待处理提醒",
  "work_items.ignore_selected": "批量忽略待处理提醒",
  "work_items.restore": "恢复待处理提醒",
});

export function auditActionLabel(action: string | null | undefined): string {
  if (!action) return "—";
  return AUDIT_ACTION_LABEL[action] ?? action;
}

export const AUDIT_SUBJECT_TYPE_LABEL: Record<string, string> = labelTable({
  order: "收款订单",
  website: "业务网站",
  site: "业务网站",
  alipay_account: "收款账号",
  provider_account: "支付渠道账号",
  financial_operation: "账务操作",
  ledger_entry: "支付宝流水",
  ledger_conflict: "账本冲突",
  payment_match: "收款关联",
  financial_exception: "账务异常",
  webhook_delivery: "回调投递",
  webhook_signing_key: "回调签名密钥",
  admin_session: "管理员会话",
  admin_sessions: "管理员会话集",
  admin_identity: "管理员凭据",
  administrator: "管理员",
  runtime_configuration: "运行时配置",
  history_archive: "历史归档",
  backup: "数据库备份",
  checkout_theme: "收银台主题",
  maintenance: "维护任务",
  maintenance_lock: "维护锁",
  restore_quarantine_collection: "恢复隔离区",
  api_client: "API 客户端",
  order_export: "订单导出",
  audit_export: "审计导出",
  activity_source: "活动采样源",
  admin_operation: "管理操作",
  instance: "系统实例",
  work_item: "待处理事项",
  work_items: "待处理事项集",
});

export function auditSubjectTypeLabel(type: string | null | undefined): string {
  if (!type) return "—";
  return AUDIT_SUBJECT_TYPE_LABEL[type] ?? type;
}

export const AUDIT_FIELD_LABEL: Record<string, string> = labelTable({
  name: "名称",
  enabled: "启用状态",
  deleted: "已删除",
  environment: "运行环境",
  accepting_orders: "接收新订单",
  notifications_enabled: "异步回调通知",
  notification_origin: "回调通知域名",
  return_origin: "付款回跳域名",
  order_ttl_seconds: "订单有效期",
  amount_reuse_cooldown_seconds: "金额复用冷却",
  amount_offset_mode: "调价方式",
  amount_offset_maximum_cents: "调价上限",
  allow_zero_amount_offset: "优先按原价收款",
  pending_order_limit: "同时待付上限",
  system_name: "系统名称",
  dashboard_chart_type: "总览默认图表",
  dashboard_work_items_layout: "待处理布局",
  "dashboard_sections.summary_cards": "总览指标卡",
  "dashboard_sections.trend": "总览趋势图",
  "dashboard_sections.site_overview": "总览站点分布",
  "dashboard_sections.work_items": "总览待处理",
  "dashboard_sections.recent_orders": "总览近期订单",
  admin_access: "后台访问控制",
  allowlist_enabled: "启用 IP 白名单",
  allowed_cidrs: "允许的 IP 网段",
  backup_interval_seconds: "自动备份间隔",
  backup_keep_count: "备份保留份数",
  interval_seconds: "备份间隔",
  retain_count: "保留份数",
  keep_count: "保留份数",
  api_client_id: "公开 Client ID",
  api_secret: "API 签名密钥",
  webhook_secret: "回调签名密钥",
  app_id: "开放平台 AppID",
  provider_app_id: "开放平台 AppID",
  provider_environment: "支付宝环境",
  provider_private_key: "应用私钥",
  provider_public_key: "支付宝公钥",
  private_key: "应用私钥",
  public_key: "支付宝公钥",
  pending_private_key: "待启用应用私钥",
  code_payload: "收款码链接",
  collection_code_payload: "收款码链接",
  collection_qr_text: "收款码链接",
  "collection.accounts": "收款账号",
  accounts: "收款账号列表",
  provider_timeout_milliseconds: "查账请求超时",
  provider_scan_interval_milliseconds: "常规查账间隔",
  provider_minimum_scan_interval_milliseconds: "最小查账间隔",
  provider_active_scan_interval_milliseconds: "活跃查账间隔",
  provider_safety_lag_milliseconds: "回看延迟",
  provider_maximum_success_age_milliseconds: "同步超时告警阈值",
  webhook_enabled: "启用回调通知",
  webhook_allowed_origin: "允许的回调域名",
  webhook_timeout_milliseconds: "回调单次超时",
  webhook_maximum_attempts: "回调最大重试次数",
  webhook_retry_base_milliseconds: "回调初始重试间隔",
  webhook_retry_maximum_milliseconds: "回调最大重试间隔",
  timeout_milliseconds: "单次请求超时",
  maximum_attempts: "最大尝试次数",
  retry_base_seconds: "初始重试间隔",
  retry_maximum_seconds: "最大重试间隔",
  checkout_key_rotation_days: "令牌密钥轮换周期",
  checkout_terminal_observation_seconds: "收银台关闭或过期后可查询时长",
  checkout_name: "收银台显示名称",
  checkout_logo_png_base64: "品牌 Logo",
  checkout_desktop_layout: "桌面端布局",
  checkout_accent: "品牌强调色",
  checkout_default_locale: "默认语言",
  checkout_auto_return_seconds: "成功自动回跳",
  checkout_help_url: "帮助链接",
  checkout_help_label: "帮助链接文字",
  checkout_not_found_detail: "链接失效兜底文案",
  checkout_show_brand: "显示品牌抬头",
  checkout_show_theme_toggle: "显示主题切换",
  checkout_show_locale_toggle: "显示语言切换",
  checkout_show_product_name: "显示商品名称",
  checkout_show_merchant_order_no: "显示商户单号",
  checkout_show_countdown: "显示过期倒计时",
  checkout_show_amount_adjustment: "显示调价提示",
  checkout_show_mobile_launch: "显示移动端唤起按钮",
  checkout_show_instructions: "显示扫码付款指引",
  checkout_show_expired_guidance: "显示过期页说明",
  checkout_show_download_qr: "显示下载二维码",
  checkout_show_copy_amount: "显示复制金额",
  checkout_show_help_link: "显示帮助链接",
  checkout_instructions_text: "扫码指引文案",
  checkout_amount_adjustment_text: "调价说明",
  checkout_notice_text: "收银台公告",
  checkout_confirmed_text: "付款成功文案",
  checkout_expired_text: "订单过期文案",
  checkout_disputed_text: "争议提示文案",
  checkout_closed_text: "订单关闭文案",
  v1_enabled: "易支付 V1",
  v2_enabled: "易支付 V2",
  payment_status: "支付状态",
  checkout_status: "收银台状态",
  refund_marked: "退款标记",
  mode: "分配策略",
  reason: "原因说明",
  note: "备注",
  error_code: "错误码",
  http_status: "HTTP 状态",
  method: "请求方法",
  route: "请求路径",
  count: "数量",
  ignored_count: "忽略数量",
  retried_count: "重试数量",
  skipped_count: "跳过数量",
  redelivered_count: "补发数量",
  order_id: "系统订单号",
  merchant_order_no: "商户单号",
  ledger_entry_id: "流水记录 ID",
  external_event_id: "外部流水号",
  payment_match_id: "收款关联 ID",
  delivery_id: "投递记录 ID",
  archive_id: "归档 ID",
  backup_name: "备份文件名",
  backup_sha256: "备份校验值 (SHA-256)",
  backup_size_bytes: "备份大小",
  safety_backup_name: "安全快照文件",
  sha256: "SHA-256 校验值",
  theme_id: "主题 ID",
  theme_name: "主题名称",
  checkout_theme_id: "关联主题 ID",
  checkout_theme_name: "关联主题",
  asset_kind: "素材类型",
  asset_version: "素材版本",
  synced_site_count: "同步站点数",
  target_site_ids: "目标站点",
  operation_id: "操作幂等 ID",
  target_version: "目标版本",
  channel: "更新通道",
  amount_cents: "金额",
  payable_amount_cents: "应付金额",
  received_amount_cents: "实收金额",
  requested_amount_cents: "原始金额",
  difference_cents: "差额",
  revision: "配置版本",
  order_version: "订单版本",
  from: "起始日期",
  to: "截止日期",
  row_count: "导出行数",
  size_bytes: "文件大小",
  client_id: "站点 Client ID",
  site_name: "站点名称",
  account_id: "收款账号 ID",
  account_name: "收款账号名称",
  fingerprint: "密钥指纹",
  key_id: "密钥 ID",
  action: "处理动作",
  conflict_type: "冲突类型",
  exception_type: "异常类型",
  event_type: "事件类型",
  protocol: "接入协议",
  session_id: "会话 ID",
  generation: "会话代数",
  session_generation: "会话代数",
  revoked_count: "下线数量",
  kind: "任务类型",
  status: "状态",
  outcome: "结果",
  duration_ms: "耗时（毫秒）",
});

export function auditFieldLabel(field: string): string {
  const leaf = field.slice(field.lastIndexOf(".") + 1);
  const known = AUDIT_FIELD_LABEL[field] ?? AUDIT_FIELD_LABEL[leaf];
  if (known) return known;
  if (leaf.startsWith("checkout_show_")) return `收银台显示 · ${leaf.slice("checkout_show_".length)}`;
  if (leaf.startsWith("checkout_")) return `收银台 · ${leaf.slice("checkout_".length)}`;
  return field;
}
