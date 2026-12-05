import type { AdminWorkItem } from "../api/client";

const labels: Record<string, string> = {
  UNMATCHED_CREDIT: "收入尚未匹配订单", UNMATCHED_DEBIT: "支出尚未匹配订单", AMBIGUOUS_MATCH: "存在多条可能匹配的记录",
  CHECKOUT_ENDED_PAYMENT: "收银台结束后收到付款", DUPLICATE_PAYMENT: "订单重复付款", AMOUNT_MISMATCH: "实收金额不符",
  UNLINKED_REFUND: "退款流水尚未关联", RECONCILIATION_CONFLICT: "对账结果冲突", RAW_PAGE_VARIANT: "查账结果发生变动",
  DUPLICATE_EXTERNAL_ID: "支付宝流水号重复", MISSING_EXTERNAL_ID: "缺少支付宝流水号", INVALID_AMOUNT: "支付宝交易金额无法解析",
  INVALID_TIMESTAMP: "流水时间无法解析", INVALID_DIRECTION: "收支方向无效", INVALID_SHAPE: "账单数据格式异常",
  CREATED: "订单已创建", CHECKOUT_CLOSED: "收银台已关闭", CHECKOUT_EXPIRED: "收银台已过期", PAYMENT_CONFIRMED: "收款已确认",
  PAYMENT_DISPUTED: "收款有争议", REFUND_UPDATED: "退款记录已更新", ACKNOWLEDGED: "通知已确认", HTTP_ERROR: "HTTP 错误",
  NETWORK_ERROR: "网络连接失败", TIMEOUT: "请求超时", INVALID_ACKNOWLEDGEMENT: "对方的确认回执无效", IN_FLIGHT: "发送中",
  STARTED: "发送已开始", RETRYABLE_FAILURE: "发送失败（可重试错误）", PERMANENT_FAILURE: "发送失败（不可重试错误）", OUTCOME_UNKNOWN: "发送结果未知",
  KEEP_EXISTING: "保留已有流水", ACKNOWLEDGE_ISOLATED: "确认隔离并关闭冲突", CONFIRM_VARIANT: "已确认账单变动",
  healthy: "运行正常", running: "运行中", catching_up: "查询历史账单", degraded: "运行异常", idle: "等待执行", stopped: "已停止",
  UNALLOCATED: "未分配", CANDIDATE: "可能匹配", ALLOCATED: "已分配", CONFLICT: "存在冲突", ISOLATED: "已隔离", IGNORED: "已忽略",
  NATIVE_JSON_V1: "原生 JSON", EPAY_V1: "易支付 V1", EPAY_V2: "易支付 V2",
};

export function label(value: string | null | undefined): string { return value ? labels[value] ?? value : "—"; }

export function workItemTitle(item: AdminWorkItem): string {
  if (item.type === "FINANCIAL_EXCEPTION") return label(item.exception_type);
  if (item.type === "LEDGER_CONFLICT") return label(item.conflict_type);
  const titles = {
    PENDING: "通知待发送",
    LEASED: "通知发送中",
    RETRY_WAIT: "通知等待重试",
    ACKNOWLEDGED: "通知已确认",
    DEAD_LETTER: "通知已停止重试",
  };
  return titles[item.status];
}

export function workItemHref(item: AdminWorkItem): string {
  return item.type === "NOTIFICATION_FAILURE" ? `/notifications/${item.resource_id}`
    : `/reconciliation/${item.type === "LEDGER_CONFLICT" ? "conflicts" : "exceptions"}/${item.resource_id}`;
}
