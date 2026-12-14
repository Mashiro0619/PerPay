import type { AuditActorType, AuditCaptureState, AuditChange, AuditEventItem, AuditFilters, AuditJsonValue, AuditSource } from "../../../src/shared/audit";
import {
  CHECKOUT_BRAND_ACCENT_LABELS,
  CHECKOUT_DESKTOP_LAYOUT_LABELS,
  isCheckoutBrandAccent,
  isCheckoutDesktopLayout,
} from "../../../src/shared/checkout-display";
import { CHECKOUT_LOCALE_LABELS, isCheckoutLocale } from "../../../src/shared/checkout-i18n";
import { sessionDevice } from "./session-device";
import { formatDashboardSectionsSummary } from "./dashboard-sections";

export const AUDIT_ACTOR_LABELS: Readonly<Record<AuditActorType, string>> = {
  ADMIN: "管理员", API_CLIENT: "业务网站", SYSTEM: "系统", ANONYMOUS: "未登录访问",
};
export const AUDIT_SOURCE_LABELS: Readonly<Record<AuditSource, string>> = {
  core: "核心审计", activity: "活动记录",
};
export const AUDIT_RECORD_LABELS: Readonly<Record<AuditEventItem["source_type"], string>> = {
  CORE: "核心审计", HTTP: "接口访问", BACKGROUND: "后台任务", MAINTENANCE: "维护与备份", INTERNAL: "系统活动",
};

export const AUDIT_VIEWS = [
  { id: "core", label: "操作审计", source: "core", category: null },
  { id: "requests", label: "接口访问", source: "activity", category: "requests" },
  { id: "background", label: "后台任务", source: "activity", category: "background" },
  { id: "maintenance", label: "维护活动", source: null, category: "maintenance" },
  { id: "all", label: "全部记录", source: null, category: null },
] as const;
export type AuditView = (typeof AUDIT_VIEWS)[number]["id"];
export function selectedAuditView(filters: AuditFilters) {
  return AUDIT_VIEWS.find(view => view.source === (filters.source ?? null) && view.category === (filters.category ?? null));
}
export function auditViewValues(id: AuditView): Record<string, string | null> {
  const view = AUDIT_VIEWS.find(view => view.id === id)!;
  return { source: view.source, category: view.category, view: id === "all" ? "all" : null };
}

export function auditCaptureLabel(capture?: AuditCaptureState): string {
  if (!capture) return "日志记录状态";
  if (capture.dropped_events > 0 || capture.spool_gap_count > 0) return "部分日志未记录";
  if (capture.state === "unavailable") return "日志记录状态暂不可用";
  if (capture.state === "degraded") return "日志记录异常";
  if (capture.write_failures > 0 || capture.spool_failures > 0) return "曾有日志记录异常";
  return "记录正常";
}

const fieldLabels: Readonly<Record<string, string>> = {
  api_client_id: "网站 ID",
  name: "名称", enabled: "启用状态", deleted: "删除状态", accepting_orders: "接收新订单", notifications_enabled: "付款通知",
  notification_origin: "通知域名", return_origin: "返回域名", "collection.mode": "支付宝账号分配方式", "collection.accounts": "参与收款的账号",
  system_name: "系统名称", checkout_desktop_layout: "桌面端版式", checkout_brand_accent: "品牌强调色", checkout_logo_png_base64: "商户 Logo", checkout_locale: "收银台语言", checkout_show_locale_toggle: "显示顶部语言切换", checkout_auto_return_seconds: "付款成功自动返回（秒）", checkout_name: "收银台名称", checkout_help_url: "收银台帮助链接", checkout_help_label: "帮助链接文案", checkout_show_brand: "显示顶部品牌与名称", checkout_show_product_name: "显示商品名称",
  checkout_show_merchant_order_no: "显示商家订单号", checkout_show_countdown: "显示剩余支付倒计时", checkout_show_amount_adjustment: "显示金额微调明细",
  checkout_show_qr_tools: "二维码工具栏（旧版）", checkout_show_alipay_launch: "显示“打开支付宝”按钮", checkout_show_theme_toggle: "显示顶部外观切换",
  checkout_show_payment_instructions: "显示待付款指引文案", checkout_show_expired_detail: "显示付款时间已过说明", checkout_show_disputed_detail: "显示付款待商家核实说明", checkout_show_closed_detail: "显示订单已关闭说明",
  checkout_payment_instructions: "待付款指引文案", checkout_adjustment_hint: "金额微调提示文案", checkout_notice: "收银台自定义公告",
  checkout_confirmed_detail: "付款成功说明", checkout_expired_detail: "付款时间已过说明", checkout_disputed_detail: "付款待商家核实说明", checkout_closed_detail: "订单已关闭说明",
  checkout_not_found_detail: "订单不存在（404）说明",
  dashboard_chart_type: "收款趋势默认图形", dashboard_sections: "总览显示模块", dashboard_work_items_layout: "待处理排列方式",
  "dashboard_sections.summary_cards": "总览模块：核心指标", "dashboard_sections.trend": "总览模块：收款趋势", "dashboard_sections.site_overview": "总览模块：各网站概览", "dashboard_sections.work_items": "总览模块：待处理", "dashboard_sections.recent_orders": "总览模块：最近订单",
  order_ttl_seconds: "收银台有效期（秒）", allow_zero_amount_offset: "允许原价起", amount_offset_direction: "金额微调方向", amount_offset_maximum_cents: "最大微调金额（分）", amount_reuse_cooldown_seconds: "同金额冷却时长（秒）", pending_order_limit: "待付款订单上限（笔）",
  app_id: "App ID", environment: "支付宝环境", code_payload: "收款码", collection_code_payload: "收款码",
  private_key: "应用私钥", provider_private_key: "应用私钥", public_key: "支付宝公钥", provider_public_key: "支付宝公钥", pending_private_key: "待启用应用私钥",
  api_secret: "API 密钥", webhook_secret: "通知签名密钥", cidrs: "管理员 IP 白名单", admin_access_enabled: "管理员 IP 白名单开关",
  v1_key: "易支付 V1 商户密钥", v2_merchant: "易支付 V2 商户私钥", v2_platform: "易支付 V2 平台私钥",
  timeout_milliseconds: "请求超时（毫秒）", provider_timeout_milliseconds: "查账请求超时（毫秒）", maximum_attempts: "最多发送次数（次）",
  retry_base_seconds: "首次重试间隔（秒）", retry_maximum_seconds: "最大重试间隔（秒）",
  provider_scan_interval_milliseconds: "常规查账间隔（毫秒）", provider_active_scan_interval_milliseconds: "活跃查账间隔（毫秒）",
  provider_minimum_scan_interval_milliseconds: "最小查账间隔（毫秒）", provider_safety_lag_milliseconds: "查账延迟（毫秒）", provider_maximum_success_age_milliseconds: "查账有效时限（毫秒）",
  interval_seconds: "备份间隔（秒）", keep_count: "保留备份数量（份）", backup_enabled: "自动备份开关", backup_interval_milliseconds: "备份间隔（毫秒）", backup_keep_count: "保留备份数量（份）",
  backup_name: "备份名称", backup_sha256: "备份摘要（SHA-256）", backup_size_bytes: "备份大小（字节）",
  database_bytes_before: "压缩前大小（字节）", database_bytes_after: "压缩后大小（字节）", reclaimed_bytes: "回收空间（字节）",
  quarantine_name: "隔离文件名称", quarantine_sha256: "隔离文件摘要（SHA-256）", quarantine_size_bytes: "隔离文件大小（字节）",
  quarantined_database_name: "恢复前隔离文件", restore_completed: "恢复已完成", instance_id: "实例编号", schema_version: "数据库结构版本",
  lock_kind: "锁类别", lock_fingerprint: "锁标识", lock_created_at: "锁创建时间", lock_readable: "锁记录可读取",
  force_abandon_lease: "强制释放维护锁", finalize_interrupted_restore: "完成中断的恢复",
  checkout_key_rotation_days: "收银台链接密钥更换周期（天）", checkout_terminal_observation_seconds: "订单结束后收银台可查时长（秒）",
  target_version: "目标版本", previous_version: "更新前版本", create_backup: "更新前备份",
  kind: "维护类型", before: "归档截止日期", archive_id: "归档编号", sha256: "文件摘要（SHA-256）", size_bytes: "文件大小（字节）",
  order_count: "订单数量", ledger_count: "流水数量", safety_backup_name: "恢复前安全备份", requires_login: "需重新登录",
  scan_request_id: "查账任务编号", connected: "连接状态",
  delivery_count: "所选通知数量", accepted_count: "已受理数量", queued_count: "排队等待数量",
  skipped_count: "跳过数量", created_count: "新创建数量", replayed_count: "幂等重放数量",
  operation_id: "操作编号", reason: "原因", admin_reason: "关闭原因",
};
export function auditFieldLabel(field: string): string {
  return fieldLabels[field] ?? fieldLabels[field.split(".").at(-1)!] ?? field;
}
const subjectLabels: Readonly<Record<string, string>> = {
  settings: "系统设置", runtime_configuration: "系统设置", site: "业务网站", website: "业务网站", site_defaults: "新网站默认设置", alipay_account: "支付宝账号", provider_account: "支付宝账号",
  admin: "管理员", administrator: "管理员", admin_identity: "管理员账户", administrator_session: "登录会话", admin_session: "登录会话", admin_sessions: "登录会话", api_client: "调用凭据",
  order: "订单", payment_order: "订单", order_export: "订单导出", ledger: "支付宝账本", ledger_entry: "支付宝流水", ledger_conflict: "账本冲突", payment_match: "收款关联", financial_exception: "账务异常", financial_operation: "账务操作",
  webhook_delivery: "付款通知", notification: "付款通知", webhook_signing_key: "通知签名密钥", audit_export: "审计导出",
  history_archive: "历史归档", admin_operation: "管理员操作", maintenance: "维护任务", instance: "系统实例", activity_source: "活动日志来源",
  backup: "备份文件", restore_quarantine: "恢复前隔离文件", restore_quarantine_collection: "恢复前隔离文件集合", maintenance_lock: "维护锁",
};
export function auditSubjectLabel(type: string | null): string { return type ? subjectLabels[type] ?? type : "未记录"; }

const actions: Readonly<Record<string, string>> = {
  "admin.initialized": "初始化管理员", "admin.login": "管理员登录", "admin.logout": "退出登录",
  "admin.password_changed": "修改管理员密码", "admin.password_recover": "恢复管理员密码",
  "admin.allowlist_disabled": "停用管理员 IP 白名单（离线恢复）", "admin.session_revoked": "强制下线登录设备",
  "admin.sessions_revoke_all": "退出全部设备", "admin.sessions_revoke_others": "退出其他设备",
  "api.authentication": "接口身份验证",
  "api_client.initialized": "初始化调用凭据", "api_client.rotated": "更换调用凭据",
  "site.created": "添加网站", "site.updated": "更新业务网站", "site.deleted": "删除网站",
  "site.client_id_changed": "更换网站 ID",
  "site.secret_rotated": "更换网站密钥", "site.secret_viewed": "查看网站密钥", "site_defaults.updated": "更新新网站默认设置",
  "epay.configuration_updated": "更新易支付设置", "epay.secret_viewed": "查看易支付密钥",
  "epay.configuration_exported": "导出网站接入配置", "epay.secret_rotated": "更换易支付密钥",
  "alipay_account.created": "添加支付宝账号", "alipay_account.updated": "更新支付宝账号", "alipay_account.deleted": "删除支付宝账号",
  "alipay_account.checked": "测试支付宝账号连接",
  "alipay_account.application_key_generated": "生成账号应用密钥", "alipay_account.application_key_regenerated": "重新生成账号应用密钥",
  "alipay_account.application_key_prepared": "准备账号应用密钥", "alipay_account.application_key_activated": "启用账号应用密钥",
  "alipay_account.application_key_discarded": "放弃账号待用密钥",
  "settings.admin_access_updated": "更新管理员 IP 白名单", "settings.advanced_updated": "更新高级设置",
  "settings.backup_updated": "更新备份设置", "settings.collection_code_updated": "更新收款码",
  "settings.collection_policy_updated": "更新查账策略", "settings.collection_updated": "更新收款设置",
  "settings.display_updated": "更新显示设置", "settings.notifications_updated": "更新通知设置",
  "settings.provider_updated": "更新支付宝配置", "settings.secret_revealed": "查看密钥",
  "settings.webhook_secret_rotated": "更换通知密钥", "settings.provider_application_key_generated": "生成应用密钥",
  "settings.provider_application_key_regenerated": "重新生成应用密钥", "settings.provider_application_key_prepared": "准备应用密钥",
  "settings.provider_application_key_activated": "启用应用密钥", "settings.provider_application_key_discarded": "放弃待用密钥",
  "orders.created": "创建订单", "orders.checkout_closed": "关闭收银台", "orders.checkout_expired": "收银台已过期",
  "orders.export_generated": "导出订单", "orders.refund_mark": "更新退款标记",
  "financial.auto_settlement": "自动确认收款", "financial.manual_settlement": "人工确认收款",
  "financial.reverse_settlement": "撤销收款关联", "financial.supersede_candidate": "更新待确认的收款关联",
  "financial.record_refund": "记录历史退款",
  "work_items.ignore_all": "批量忽略提醒", "work_items.ignore_selected": "忽略已选提醒", "work_items.ignore": "忽略提醒", "work_items.restore": "恢复提醒",
  "webhook.delivery_redelivered": "重新发送通知", "webhook.delivery_retried": "立即重试通知", "webhook.delivery_batch_retried": "批量重试通知", "webhook.delivery_batch_redelivered": "批量重新发送通知", "webhook.signing_key_initialized": "初始化通知签名密钥",
  "webhook.signing_key_rotated": "更换通知签名密钥", "webhook.delivery": "发送通知", "webhook.dispatch": "通知调度",
  "http.request": "接口请求", "http.read": "接口查询", "audit.export": "导出审计日志（旧版）", "audit.export_generated": "导出审计日志",
  "ledger.scan": "自动查账", "ledger.manual_scan_requested": "手动触发查账", "ledger.conflict_existing_kept": "保留已有流水",
  "ledger.conflict_isolation_acknowledged": "确认隔离并关闭冲突", "ledger.conflict_variant_confirmed": "已确认账单变动",
  "reconciliation.sweep": "执行自动对账", "activity.capture_gap": "部分活动日志未记录",
  "backup.scheduler": "备份调度", "backup.run_once": "立即备份", "backup.health": "检查备份状态",
  "backup.restore": "恢复备份", "backup.delete": "删除备份", "backup.download_requested": "下载备份文件", "backup.lock.clear": "清理备份锁",
  "backup.list": "查看备份列表", "backup.files.list": "查看备份文件", "backup.lock.inspect": "检查备份锁",
  "backup.command.invalid": "无效备份命令", "backup.cycle": "执行备份任务", "backup.retention": "清理过期备份",
  "maintenance.requested": "提交维护任务", "maintenance.completed": "完成维护任务",
  "maintenance.publication_lock.clear": "清理状态发布锁", "maintenance.lock.clear": "清理维护锁",
  "maintenance.quarantine.delete": "删除隔离数据", "maintenance.quarantine.prune": "清理隔离数据",
  "maintenance.restore": "执行数据恢复", "maintenance.backups.list": "查看维护备份",
  "maintenance.storage.inspect": "查看数据库空间", "maintenance.database.compact": "整理压缩数据库",
  "maintenance.history.archive": "归档历史数据", "history.archive.created": "创建历史归档",
  "history.archive.deleted": "永久删除历史归档", "history.archive.download_requested": "下载历史归档",
  "maintenance.quarantine.list": "查看隔离列表", "maintenance.lock.inspect": "检查维护锁",
  "maintenance.publication_lock.inspect": "检查状态发布锁", "maintenance.command.invalid": "无效维护命令",
  "reconciliation_scheduler_startup_failed": "对账调度器启动失败", "webhook_scheduler_startup_failed": "通知调度器启动失败",
  "reconciliation_sweep_trigger_failed": "触发自动对账失败", "ledger_scheduler_failed": "查账任务调度失败",
  "webhook_delivery_trigger_failed": "触发通知发送失败", "webhook_manual_retry_failed": "手动重试通知失败",
  "reconciliation_entry_failed": "流水对账失败",
  "reconciliation_order_failed": "订单对账失败", "webhook_scheduler_failed": "通知调度失败",
  "system.started": "系统启动", "system.stopping": "系统正在停止", "system.stopped": "系统停止",
  "system.start_failed": "系统启动失败", "system.failed": "系统运行异常",
  "system.update_requested": "发起在线更新",
};
export function auditActionLabel(action: string): string { return actions[action] ?? action; }

const timestamp = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
});
export function auditDateTime(value: string | null): string {
  if (!value) return "未记录";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "未记录" : timestamp.format(date);
}
export function auditDuration(value: number | null): string {
  if (value === null) return "未记录";
  if (value < 1000) return `${Number(value.toFixed(2))} 毫秒`;
  return `${Number((value / 1000).toFixed(3))} 秒`;
}

type AuditRequestContext = Pick<AuditEventItem, "context_recorded" | "source_type" | "http_method" | "route" | "request_id">;

export function auditContextUnavailable(event: AuditRequestContext): string {
  const http = event.source_type === "HTTP" || event.http_method || event.route || (event.source_type === "CORE" && event.request_id);
  if (!http && (event.source_type === "BACKGROUND" || event.source_type === "MAINTENANCE" || event.source_type === "INTERNAL")) return "不适用";
  return event.context_recorded ? "未记录" : "当时未记录";
}

export function auditClientLabel(event: AuditRequestContext & Pick<AuditEventItem, "user_agent">): string {
  if (!event.user_agent) return auditContextUnavailable(event);
  const device = sessionDevice(event.user_agent);
  if (device.browser !== "未知浏览器" || device.operatingSystem !== "未知系统") return device.label;
  const program = /^(curl|Wget|PostmanRuntime|node-fetch|undici|python-requests|python-httpx|Go-http-client)(?:\/|\s|$)/i.exec(event.user_agent)?.[1];
  return program ? `${program} 客户端` : "其他客户端";
}

const chartTypeLabels: Readonly<Record<string, string>> = {
  AREA: "面积图",
  BAR: "柱状图",
  LINE: "累计图",
};

const workItemsLayoutLabels: Readonly<Record<string, string>> = {
  STACKED: "独立成行",
  SIDE_BY_SIDE: "与订单并排",
};

const ignoreScopeLabels: Readonly<Record<string, string>> = {
  single: "单条提醒",
  selected: "已选提醒",
  all: "全部筛选结果（跨页）",
};

const maintenanceKindLabels: Readonly<Record<string, string>> = {
  BACKUP: "立即备份",
  ARCHIVE: "历史归档",
  RESTORE: "恢复备份",
  DELETE_BACKUP: "删除备份",
};

export function auditValue(value: AuditJsonValue | undefined, field?: string): string {
  if (value === undefined) return "未记录";
  const leafField = field?.split(".").at(-1);
  if (leafField === "checkout_logo_png_base64") {
    if (value === null) return "默认图标";
    if (typeof value === "string" && value.startsWith("png:")) {
      return `自定义 Logo（${value.slice(4)}）`;
    }
    if (typeof value === "string" && value) return "自定义 Logo";
  }
  if (leafField === "checkout_auto_return_seconds") {
    if (value === null) return "关闭";
    if (typeof value === "number") return `${value} 秒`;
  }
  if (value === null) return "未设置";
  if (typeof value === "boolean") return value ? "是" : "否";
  if (field === "kind" && typeof value === "string" && maintenanceKindLabels[value]) {
    return maintenanceKindLabels[value]!;
  }
  if (field === "ignore_scope" && typeof value === "string" && ignoreScopeLabels[value]) {
    return ignoreScopeLabels[value]!;
  }
  if (field === "dashboard_chart_type" && typeof value === "string" && chartTypeLabels[value]) {
    return chartTypeLabels[value]!;
  }
  if (field === "dashboard_work_items_layout" && typeof value === "string" && workItemsLayoutLabels[value]) {
    return workItemsLayoutLabels[value]!;
  }
  if (field === "dashboard_sections" && typeof value === "object" && !Array.isArray(value)) {
    return formatDashboardSectionsSummary(value as Readonly<Record<string, unknown>>);
  }
  if (leafField === "checkout_desktop_layout" && isCheckoutDesktopLayout(value)) {
    return CHECKOUT_DESKTOP_LAYOUT_LABELS[value];
  }
  if (leafField === "checkout_brand_accent" && isCheckoutBrandAccent(value)) {
    return CHECKOUT_BRAND_ACCENT_LABELS[value];
  }
  if (leafField === "checkout_locale" && isCheckoutLocale(value)) {
    return CHECKOUT_LOCALE_LABELS[value];
  }
  return typeof value === "string" ? (value || "（空）") : JSON.stringify(value, null, 2);
}

export function auditChangeValues(change: AuditChange): readonly [string, string] {
  if (change.kind === "value") return [auditValue(change.before, change.field), auditValue(change.after, change.field)];
  const before = change.configured_before === undefined ? "原值未记录" : change.configured_before ? "已配置" : "未配置";
  const after = change.configured_after === undefined ? "已变更（值不记录）"
    : change.configured_after ? change.configured_before ? "已更换（值不记录）" : "已配置（值不记录）" : "已清除";
  return [before, after];
}

export function auditEventHref(event: Pick<AuditEventItem, "source" | "event_id">): string {
  return `/audit/${event.source}/${encodeURIComponent(event.event_id)}`;
}
