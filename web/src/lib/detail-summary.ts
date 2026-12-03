import type {
  AdminOrderEvent,
  FinancialException,
  MatchCandidate,
  WebhookAttempt,
} from "../api/client";
import { BUSINESS_TIME_ZONE, money } from "./format";

const timestampFormatters = [0, 3].map(
  (digits) =>
    new Intl.DateTimeFormat("zh-CN", {
      timeZone: BUSINESS_TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
      ...(digits ? { fractionalSecondDigits: 3 as const } : {}),
    }),
);
export function detailTimestamp(
  value: string | number | null | undefined,
): string {
  if (value === null || value === undefined) return "—";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  return timestampFormatters[date.getUTCMilliseconds() ? 1 : 0]!.format(date);
}

export function textField(
  record: Record<string, unknown> | null | undefined,
  name: string,
): string | null {
  const value = record?.[name];
  return typeof value === "string" && value.trim() ? value : null;
}
export function numberField(
  record: Record<string, unknown> | null | undefined,
  name: string,
): number | null {
  const value = record?.[name];
  return typeof value === "number" && Number.isSafeInteger(value)
    ? value
    : null;
}
export type CandidateOrderRelease =
  | { checkout: { status: string; closed_at: string | null } }
  | { checkout_status: string; closed_at: string | null };

function orderReleaseState(order?: CandidateOrderRelease | null): {
  status?: string;
  releasedAt: number | null;
} {
  if (!order) return { releasedAt: null };
  const status = "checkout" in order ? order.checkout.status : order.checkout_status;
  const closedAt = "checkout" in order ? order.checkout.closed_at : order.closed_at;
  const parsed = closedAt ? Date.parse(closedAt) : NaN;
  return {
    status,
    releasedAt: Number.isFinite(parsed) ? parsed : null,
  };
}

export function candidateFacts(
  candidate: MatchCandidate,
  order?: CandidateOrderRelease | null,
): Array<[string, string]> {
  const evidence = candidate.evidence;
  if (evidence.schema !== "perpay:match-candidate:v3") return [];
  const amount = numberField(evidence, "amount_cents");
  const occurred = numberField(evidence, "occurred_at");
  const start = numberField(evidence, "slot_occupied_from");
  const end = numberField(evidence, "slot_released_at");
  const current = orderReleaseState(order);
  const interval =
    start !== null && start >= 0
      ? end !== null && end >= start
        ? `${detailTimestamp(start)} 至 ${detailTimestamp(end)}`
        : evidence.slot_released_at === null
          ? current.releasedAt !== null && current.releasedAt >= start
            ? `${detailTimestamp(start)} 至 ${detailTimestamp(current.releasedAt)}（匹配时尚未释放）`
            : current.status === "OPEN"
              ? `${detailTimestamp(start)} 起（当前仍在占用中）`
              : `${detailTimestamp(start)} 起（匹配时尚未释放）`
          : `${detailTimestamp(start)} 起（未记录释放时间）`
      : null;
  return [
    ...(amount !== null && amount > 0
      ? [["交易金额", money(amount)] as [string, string]]
      : []),
    ...(occurred !== null && occurred >= 0
      ? [["支付宝交易时间", detailTimestamp(occurred)] as [string, string]]
      : []),
    ...(interval !== null
      ? [["金额占用时间", interval] as [string, string]]
      : []),
  ];
}
/** Candidate facts that the ledger entry shown beside them does not already state. */
export function candidateFactsBeyondLedger(
  candidate: MatchCandidate,
  ledger?: { amount_cents: number; occurred_at: string } | undefined,
  order?: CandidateOrderRelease | null,
): Array<[string, string]> {
  return candidateFacts(candidate, order).filter(
    ([name]) =>
      !ledger ||
      (name === "交易金额"
        ? numberField(candidate.evidence, "amount_cents") !==
          ledger.amount_cents
        : name === "支付宝交易时间"
          ? numberField(candidate.evidence, "occurred_at") !==
            Date.parse(ledger.occurred_at)
          : true),
  );
}
/**
 * What a candidate currently means for its order and entry, and whether an
 * administrator may still associate the two. `payment` is null until the
 * order has been read.
 */
export function candidateGuidance(
  candidate: Pick<MatchCandidate, "status">,
  entry: { direction: string; state: string } | undefined,
  payment: string | null,
): { canAssociate: boolean; guidance: string } {
  const canAssociate =
    candidate.status === "ELIGIBLE" &&
    entry?.direction === "CREDIT" &&
    ["UNALLOCATED", "CANDIDATE", "CONFLICT"].includes(entry.state) &&
    payment === "UNPAID";
  let guidance = "订单或流水当前不可人工关联。";
  if (candidate.status === "SELECTED") {
    guidance = payment === "CONFIRMED"
      ? "已选用，订单收款已确认。"
      : payment === "DISPUTED"
        ? "曾被选用，收款有争议，请核对收款关联记录。"
        : "已选用，请以订单当前收款状态为准。";
  } else if (candidate.status === "SUPERSEDED") {
    guidance = "已被替代，仅供查阅。";
  } else if (canAssociate) {
    guidance = "仅为匹配建议，核对订单与流水后可人工关联，尚未确认收款。";
  } else if (!entry || payment === null) {
    guidance = "订单或流水状态未知，暂不能人工关联。";
  } else if (payment === "CONFIRMED") {
    guidance = "订单收款已确认，不能再次关联。";
  } else if (payment === "DISPUTED") {
    guidance = "收款有争议，请核对收款关联记录。";
  }
  return { canAssociate, guidance };
}
export function isHistoricalException(exception: FinancialException): boolean {
  return (
    exception.status !== "OPEN" ||
    exception.reminder_ignored ||
    ["UNMATCHED_DEBIT", "UNLINKED_REFUND"].includes(exception.exception_type)
  );
}
export function exceptionStateLabel(exception: FinancialException): string {
  if (["UNMATCHED_DEBIT", "UNLINKED_REFUND"].includes(exception.exception_type))
    return "历史记录";
  if (exception.status === "RESOLVED") return "已处理";
  return exception.reminder_ignored ? "未处理 · 提醒已忽略" : "待处理";
}
export function exceptionExplanation(exception: FinancialException): string {
  const details = exception.details;
  switch (exception.exception_type) {
    case "UNMATCHED_CREDIT":
      return "未找到金额与付款时间窗口相符的订单。";
    case "UNMATCHED_DEBIT":
    case "UNLINKED_REFUND":
      return "旧版支出提示，不再提醒。";
    case "AMBIGUOUS_MATCH": {
      const count = numberField(details, "candidate_count");
      return count !== null && count > 1
        ? "同一笔收入存在 " + count + " 条可能匹配的记录，无法唯一确认订单。"
        : "这笔收入存在多条可能匹配的记录，不能仅凭金额确认归属。";
    }
    case "AMOUNT_MISMATCH": {
      const expected = numberField(details, "expected_amount_cents");
      const actual = numberField(details, "actual_amount_cents");
      return expected !== null && actual !== null
        ? "支付宝交易金额 " +
            money(actual) +
            " 与可能关联订单的应付 " +
            money(expected) +
            " 不一致；此关联仅为推断。"
        : "支付宝交易金额与可能关联订单的应付金额不同，尚不能确认归属。";
    }
    case "CHECKOUT_ENDED_PAYMENT":
      return "流水发生在收银台关闭或过期之后，系统未自动确认这笔订单的收款。";
    case "DUPLICATE_PAYMENT":
      return "可能对应的订单已存在收款关联，本笔收入未被重复计入。";
    case "RECONCILIATION_CONFLICT":
      return details.reason === "settlement_reversed"
        ? "收款关联已撤销，订单进入争议状态。"
        : "当前对账记录存在冲突，不能直接视为有效收款。";
  }
}
export function exceptionResolution(
  exception: FinancialException,
): string | null {
  const resolution = textField(exception.resolution, "resolution");
  const labels: Record<string, string> = {
    auto_settled: "已由系统建立收款关联。",
    manually_settled: "已由管理员建立收款关联。",
    dispute_reconfirmed: "已重新核对付款凭证并确认本订单收款。",
    superseded_by_settlement: "该流水已关联到另一订单，相关异常已结束。",
  };
  if (resolution && labels[resolution]) return labels[resolution];
  return null;
}
export function eventExplanation(event: AdminOrderEvent): string | null {
  if (event.event_type === "PAYMENT_CONFIRMED") {
    if (event.details.evidence_type === "MANUAL") return "管理员人工关联";
    if (event.details.evidence_type === "AMOUNT_INFERRED")
      return "PerPay 按金额和付款时间推断";
  }
  if (event.event_type === "CHECKOUT_CLOSED") {
    if (event.details.reason === "admin_request") return "管理员手动关闭";
    if (event.details.reason === "api_request") return "业务网站接口关闭";
  }
  return null;
}
export function latestAttempt(
  attempts: readonly WebhookAttempt[],
): WebhookAttempt | undefined {
  return attempts.reduce<WebhookAttempt | undefined>(
    (latest, attempt) =>
      !latest || attempt.attempt_number > latest.attempt_number
        ? attempt
        : latest,
    undefined,
  );
}
const notificationErrorNames: Record<string, string> = {
  payment_confirmation_revoked: "原付款确认已撤销，已停止发送",
  INVALID_ACKNOWLEDGEMENT: "对方的确认回执无效",
  TIMEOUT: "请求超时",
  NETWORK_ERROR: "网络连接失败",
  http_status_not_ack: "HTTP 状态不符合确认要求",
  ack_content_type_invalid: "对方的确认回执类型不正确",
  ack_content_encoding_invalid: "对方的确认回执编码不正确",
  ack_json_invalid: "对方的确认回执不是有效 JSON",
  ack_shape_invalid: "对方的确认回执格式不正确",
  ack_event_mismatch: "确认的事件编号不匹配",
  ack_delivery_mismatch: "确认的通知编号不匹配",
  transport_timeout: "请求超时",
  transport_network: "网络连接失败",
  transport_cancelled: "通知发送已取消",
  dns_no_addresses: "通知域名未解析到地址",
  dns_failed: "通知域名解析失败",
  tls_verification_failed: "通知地址的 TLS 证书验证失败",
  target_address_forbidden: "通知地址被安全规则拦截",
  target_address_limit: "通知地址数量超出限制",
  webhook_target_invalid: "通知地址无效",
  response_headers_invalid: "响应头无效",
  response_body_too_large: "响应内容过大",
  request_body_too_large: "请求内容过大",
  request_headers_invalid: "请求头无效",
  lease_expired_outcome_unknown: "发送超时，结果未知",
};
export function notificationErrorName(code: string): string {
  return notificationErrorNames[code] ?? "通知发送结果需核查";
}
export function attemptResult(attempt: WebhookAttempt | undefined): string {
  if (!attempt) return "尚未开始发送";
  const http =
    attempt.http_status === null
      ? "未收到 HTTP 响应"
      : "HTTP " + attempt.http_status;
  if (attempt.outcome === "ACKNOWLEDGED") return http + " · 通知已确认";
  if (attempt.outcome === "STARTED") return "发送进行中，尚未确认结果";
  const result = attempt.error_code ?? attempt.ack_code;
  const reason =
    result === "http_status_not_ack" && attempt.http_status !== null
      ? "状态不符合确认要求"
      : result
        ? notificationErrorName(result)
        : attempt.outcome === "OUTCOME_UNKNOWN"
          ? "结果未知"
          : "未收到对方的有效确认回执";
  return http + " · " + reason;
}

export function notificationRecoveryHint(code: string | null): string {
  if (code === "payment_confirmation_revoked") return "请核对订单当前收款状态；重新确认收款后，系统会为新的确认事件生成通知。";
  if (!code) return "检查业务网站的接收日志，确认可用后再操作。";
  if (code === "lease_expired_outcome_unknown") return "发送结果暂时无法确定，请先核对业务网站的接收记录，避免重复处理。";
  if (code === "ack_event_mismatch" || code === "ack_delivery_mismatch") return "对方返回的确认回执与本次通知不符，请检查通知接收程序。";
  if (/tls|certificate/i.test(code)) return "检查业务网站 HTTPS 证书、有效期和证书链。";
  if (/dns|network|timeout|transport/i.test(code)) return "检查通知域名解析、服务器网络及业务接口响应时间。";
  if (/ack_/i.test(code) || code === "INVALID_ACKNOWLEDGEMENT") return "业务网站已响应，但确认回执格式不正确；请核对通知接收程序返回的确认回执。";
  if (/http_/i.test(code)) return "检查业务接口的 HTTP 状态及服务日志，修复接收接口。";
  if (/forbidden|target|address/i.test(code)) return "请核对业务网站的回调通知配置，确认目标地址符合公网安全要求。";
  return "请查看发送记录，核对业务网站的接收日志和通知配置；确认处理结果后再操作。";
}
