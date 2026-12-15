import { useEffect, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { DetailLink } from "@/components/detail-navigation";
import {
  ArrowLeftRightIcon,
  ChevronRightIcon,
  CheckIcon,
  EyeIcon,
  EyeOffIcon,
  InfoIcon,
  Link2Icon,
  RotateCcwIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { cn } from "cn";
import { api, refreshOperationalData, result } from "@/api/client";
import { MAX_RECEIVED_AMOUNT_CENTS } from "../../../../src/shared/order-amount";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyText } from "@/components/copy-text";
import { MetaRow, MobileBackLink, SectionBlock } from "@/components/detail-layout";
import { Disclosure } from "@/components/disclosure";
import { ErrorState } from "@/components/error-state";
import { JsonDialog } from "@/components/json-dialog";
import { ManualSettlementDialog } from "@/components/manual-settlement-dialog";
import { RawJsonMenu } from "@/components/raw-json-menu";
import { StatusDot, StatusPill } from "@/components/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { toast } from "@/components/ui/toast";
import { useAuth } from "@/context/auth";
import {
  money,
  preciseDateTime,
  signedMoneyDelta,
} from "@/lib/format";
import { buildConflictComparison, type ConflictComparisonRow } from "@/lib/conflict-comparison";
import { useOperationKey } from "@/lib/idempotency";
import {
  auditFieldLabel,
  CANDIDATE_STATUS_LABEL,
  CHECKOUT_STATUS_META,
  CONFLICT_ACTION_LABEL,
  conflictReasonLabel,
  CONFLICT_STATUS_META,
  CONFLICT_TYPE_HINT,
  CONFLICT_TYPE_LABEL,
  EXCEPTION_REASON_LABEL,
  EXCEPTION_TYPE_LABEL,
  LEDGER_DIRECTION_LABEL,
  LEDGER_STATE_META,
  MATCH_EVIDENCE_LABEL,
  MATCH_STATUS_META,
  orderPrimaryStatus,
  REFUND_STATUS_META,
  type LabelSpec,
} from "@/lib/labels";
import { scopedPath } from "@/lib/scope";
import {
  fetchFinancialException,
  fetchMatchCandidate,
  fetchOrderDetail,
  fetchPaymentMatch,
  fetchReconciliationLedger,
  fetchReconciliationLedgerCandidates,
  ignoreAllWorkItems,
  ignoreSelectedWorkItems,
  restoreWorkItem,
  submitReverseMatch,
} from "@/lib/site-api";

function ledgerStateSpec(state: string): LabelSpec {
  return (
    (LEDGER_STATE_META as Record<string, LabelSpec | undefined>)[state] ?? {
      label: state,
      tone: "muted",
    }
  );
}

function readDetailString(details: Record<string, unknown> | undefined, key: string): string | null {
  const v = details?.[key];
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function readDetailNumber(details: Record<string, unknown> | undefined, key: string): number | null {
  const v = details?.[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function formatTimeDelta(fromIso: string, toIso: string): string | null {
  const fromMs = Date.parse(fromIso);
  const toMs = Date.parse(toIso);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return null;
  const diffSec = Math.floor(toMs / 1000) - Math.floor(fromMs / 1000);
  if (!Number.isFinite(diffSec)) return null;
  const abs = Math.abs(diffSec);
  const sign = diffSec >= 0 ? "晚" : "早";
  if (abs < 60) return `${sign} ${abs} 秒`;
  const mins = Math.floor(abs / 60);
  const secs = abs % 60;
  if (mins < 60) return secs > 0 ? `${sign} ${mins} 分 ${secs} 秒` : `${sign} ${mins} 分钟`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  if (hrs < 24) return rem > 0 ? `${sign} ${hrs} 小时 ${rem} 分` : `${sign} ${hrs} 小时`;
  return `${sign} ${Math.floor(hrs / 24)} 天`;
}

/** Single middle truncation preserving ample tail characters so narrow rows never double-truncate. */
function compactTailId(value: string): string {
  return value.length > 15 ? `${value.slice(0, 4)}…${value.slice(-8)}` : value;
}

const EXCEPTION_RESOLUTION_LABEL: Record<string, string> = {
  auto_settled: "系统自动确认收款",
  manually_settled: "管理员人工确认收款",
  dispute_reconfirmed: "已重新确认争议订单",
  superseded_by_settlement: "流水已确认至其他订单",
};

const RESOLVED_EXCEPTION_FACT_LABEL: Record<string, string> = {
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
};

const KNOWN_CONFLICT_REASON_LABELS: Record<string, string> = {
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
};

function describeConflictReason(
  raw: string | null,
  amountText: string | null | undefined,
): { display: string | null; technicalRaw: string | null } {
  if (!raw) return { display: null, technicalRaw: null };
  const trimmed = raw.trim();
  if (trimmed === "amount is not a supported CNY decimal") {
    const tooManyDecimals = Boolean(
      amountText && /^[+-]?\d+\.\d{3,}$/.test(amountText.trim()),
    );
    return {
      display: tooManyDecimals
        ? "金额的小数位超过两位，不符合人民币金额要求。"
        : "金额格式不符合人民币数值要求（最多两位小数）。",
      technicalRaw: trimmed,
    };
  }
  const known = KNOWN_CONFLICT_REASON_LABELS[trimmed];
  if (known) {
    return { display: known, technicalRaw: trimmed };
  }
  const labelTranslated = conflictReasonLabel(trimmed);
  if (labelTranslated !== trimmed) {
    return { display: labelTranslated, technicalRaw: trimmed };
  }
  if (/[\u4e00-\u9fff]/.test(trimmed)) {
    return { display: trimmed, technicalRaw: null };
  }
  return { display: null, technicalRaw: trimmed };
}

function formatEvidenceValue(key: string, value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value === "number") {
    if (key.endsWith("_cents")) return money(value);
    if (key.endsWith("_milliseconds") || key.endsWith("_ms")) return `${value} ms`;
    return String(value);
  }
  if (typeof value === "string") {
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value)) {
      const formatted = preciseDateTime(value);
      if (formatted !== "—") return formatted;
    }
    return value;
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function ExceptionDetailView({
  exceptionId,
  siteId = null,
  mode = "page",
  hideSheetHeading = false,
  hideReminderAction = false,
  backTo,
  backLabel = "返回",
}: {
  exceptionId: string;
  siteId?: string | null;
  mode?: "sheet" | "page";
  /** Omit duplicate title when wrapped inside DetailSheet that already shows the heading. */
  hideSheetHeading?: boolean;
  /** Suppress duplicate ignore/restore button when parent triage frame already owns it. */
  hideReminderAction?: boolean;
  backTo?: string;
  backLabel?: string;
}) {
  const { demoReadOnly } = useAuth();
  const getOpKey = useOperationKey();
  const [manualExceptionId, setManualExceptionId] = useState<string | null>(null);
  const [jsonOpen, setJsonOpen] = useState(false);
  const [toggling, setToggling] = useState(false);

  const query = useQuery({
    queryKey: ["exception-detail", siteId ?? "all", exceptionId],
    queryFn: ({ signal }) => fetchFinancialException(siteId, exceptionId, signal),
  });

  // Only a reconciliation conflict needs live status alongside the original evidence.
  const loadedEx = query.data?.data?.exception_type === "RECONCILIATION_CONFLICT" ? query.data.data : undefined;
  const targetOrderId = loadedEx?.context?.order_summary
    ? (loadedEx.order_id ?? loadedEx.context.order_summary.order_id)
    : null;
  const targetLedgerId = loadedEx?.context?.ledger_entry_summary
    ? (loadedEx.ledger_entry_id ?? loadedEx.context.ledger_entry_summary.ledger_entry_id)
    : null;

  const orderQuery = useQuery({
    queryKey: ["order-detail", siteId ?? "all", targetOrderId],
    enabled: Boolean(targetOrderId),
    retry: false,
    queryFn: ({ signal }) => fetchOrderDetail(siteId, targetOrderId!, signal),
  });

  const ledgerQuery = useQuery({
    queryKey: ["recon-ledger", siteId ?? "all", targetLedgerId, loadedEx?.order_id ?? null],
    enabled: Boolean(targetLedgerId),
    retry: false,
    queryFn: ({ signal }) =>
      fetchReconciliationLedger(siteId, targetLedgerId!, loadedEx?.order_id ?? undefined, signal),
  });

  if (query.isPending) {
    return (
      <div className="flex flex-col gap-4">
        {mode === "page" && backTo && <MobileBackLink to={backTo} label={backLabel} />}
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-36 w-full rounded-xl" />
      </div>
    );
  }
  if (query.error || !query.data?.data) {
    return (
      <div className="flex flex-col gap-4">
        {mode === "page" && backTo && <MobileBackLink to={backTo} label={backLabel} />}
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      </div>
    );
  }

  const ex = query.data.data;
  const isResolved = ex.status === "RESOLVED";
  const orderSummary = ex.context?.order_summary;
  const ledgerSummary = ex.context?.ledger_entry_summary;
  const details = ex.details;
  const orderDetail =
    orderQuery.data?.data?.order_id === targetOrderId ? orderQuery.data.data : undefined;
  const ledgerDetail =
    ledgerQuery.data?.data?.ledger_entry_id === targetLedgerId
      ? ledgerQuery.data.data
      : undefined;

  // For DUPLICATE_PAYMENT the referenced order is already confirmed; bind the extra ledger entry instead.
  const isDuplicatePayment = ex.exception_type === "DUPLICATE_PAYMENT";
  const credit = ledgerSummary?.direction === "CREDIT" ? ledgerSummary : null;
  const overAmountLimit = credit && credit.amount_cents > MAX_RECEIVED_AMOUNT_CENTS;
  const manualSource = !isDuplicatePayment && orderSummary
    ? { order: orderSummary, relatedLedgerId: credit?.ledger_entry_id }
    : credit && !siteId ? { ledger: credit } : null;
  const canManualSettle = ex.status === "OPEN" && !demoReadOnly && manualSource && !overAmountLimit;

  const differenceCents =
    readDetailNumber(details, "difference_cents") ??
    (orderSummary && ledgerSummary && ledgerSummary.direction === "CREDIT"
      ? ledgerSummary.amount_cents - orderSummary.payable_amount_cents
      : null);
  const checkoutStatusRaw = readDetailString(details, "checkout_status");
  const candidateCount = readDetailNumber(details, "candidate_count");
  const overlappingCount = readDetailNumber(details, "overlapping_settled_order_count");
  const detailReason = readDetailString(details, "reason");
  const wasReversed = detailReason === "settlement_reversed";
  const reversedMatchId = wasReversed ? readDetailString(details, "payment_match_id") : null;
  const reversedMatch = orderDetail
    ? (reversedMatchId
        ? orderDetail.reconciliation.matches.find(
            (match) => match.payment_match_id === reversedMatchId && match.status === "REVERSED",
          )
        : undefined) ??
      orderDetail.reconciliation.matches.find((match) => match.status === "REVERSED")
    : undefined;
  const isHistoricalConfirmation = orderDetail
    ? orderDetail.payment.status !== "CONFIRMED"
    : wasReversed && !isResolved;
  const hasDiagnosticFacts =
    checkoutStatusRaw !== null ||
    candidateCount !== null ||
    overlappingCount !== null ||
    (detailReason !== null && (isResolved || !wasReversed)) ||
    (differenceCents !== null && (!orderSummary || !ledgerSummary));
  const resolutionKind = readDetailString(ex.resolution ?? undefined, "resolution");
  const resolutionLabel = resolutionKind
    ? (EXCEPTION_RESOLUTION_LABEL[resolutionKind] ?? resolutionKind)
    : null;
  const resolutionMatchId = readDetailString(ex.resolution ?? undefined, "payment_match_id");

  const timeDelta =
    orderSummary?.payment_confirmed_at && ledgerSummary
      ? formatTimeDelta(orderSummary.payment_confirmed_at, ledgerSummary.occurred_at)
      : null;
  const hasPriorConfirmationContext = isDuplicatePayment || isHistoricalConfirmation;
  const timeDeltaText = timeDelta
    ? hasPriorConfirmationContext
      ? `较原确认${timeDelta}`
      : !isResolved
        ? `较订单确认${timeDelta}`
        : null
    : null;
  const discoveryReasonText = detailReason
    ? isResolved
      ? (RESOLVED_EXCEPTION_FACT_LABEL[detailReason] ?? EXCEPTION_REASON_LABEL[detailReason] ?? detailReason)
      : (EXCEPTION_REASON_LABEL[detailReason] ?? detailReason)
    : null;

  const toggleReminder = async () => {
    setToggling(true);
    try {
      const opId = getOpKey({ exceptionId, ignore: !ex.reminder_ignored });
      if (ex.reminder_ignored) {
        await restoreWorkItem(siteId, "FINANCIAL_EXCEPTION", exceptionId, opId);
        toast.add({ title: "已恢复待处理提醒", type: "success" });
      } else {
        await ignoreAllWorkItems(siteId, {
          operation_id: opId,
          type: "FINANCIAL_EXCEPTION",
          resource_id: exceptionId,
        });
        toast.add({ title: "已忽略此提醒", type: "success" });
      }
      getOpKey.reset();
      await refreshOperationalData();
    } catch (err) {
      toast.add({
        title: "操作失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setToggling(false);
    }
  };

  return (
    <div className="@container flex flex-col gap-5">
      <div className="flex flex-col gap-3 border-b border-border/75 pb-4">
        {mode === "page" && backTo && <MobileBackLink to={backTo} label={backLabel} />}
        {mode === "page" && <p className="text-xs text-muted-foreground">账务异常</p>}
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            {mode === "page" ? (
              <h1 className="text-[22px] leading-tight font-semibold tracking-[-0.025em] text-foreground md:text-2xl">
                {EXCEPTION_TYPE_LABEL[ex.exception_type] ?? ex.exception_type}
              </h1>
            ) : !hideSheetHeading ? (
              <h2 className="text-lg font-semibold tracking-tight text-foreground">
                {EXCEPTION_TYPE_LABEL[ex.exception_type] ?? ex.exception_type}
              </h2>
            ) : null}
            <StatusPill
              label={ex.status === "OPEN" ? "待处理" : "已解决"}
              tone={ex.status === "OPEN" ? "warning" : "success"}
              size={mode === "sheet" ? "xs" : "sm"}
            />
            {ex.reminder_ignored && <Badge variant="secondary">已忽略提醒</Badge>}
          </div>
          <p className="text-xs text-muted-foreground tabular-nums">
            发现于 {preciseDateTime(ex.created_at)}
            {ex.resolved_at ? ` · 解决于 ${preciseDateTime(ex.resolved_at)}` : ""}
          </p>
        </div>
        {wasReversed && !isResolved && (
          <p className="text-sm text-warning-foreground">{EXCEPTION_REASON_LABEL.settlement_reversed}</p>
        )}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {canManualSettle && (
            <Button size="sm" onClick={() => setManualExceptionId(exceptionId)}>
              <Link2Icon data-icon="inline-start" aria-hidden="true" />
              {isDuplicatePayment ? "关联至其他订单" : wasReversed ? "重新核对收款" : "人工确认收款"}
            </Button>
          )}
          {!hideReminderAction &&
            ex.status === "OPEN" &&
            !demoReadOnly &&
            (ex.reminder_ignored ||
              (ex.exception_type !== "UNMATCHED_DEBIT" &&
                ex.exception_type !== "UNLINKED_REFUND")) && (
              <Button
                variant="outline"
                size="sm"
                disabled={toggling}
                onClick={() => void toggleReminder()}
              >
                {toggling ? (
                  <Spinner data-icon="inline-start" aria-hidden="true" />
                ) : ex.reminder_ignored ? (
                  <EyeIcon data-icon="inline-start" aria-hidden="true" />
                ) : (
                  <EyeOffIcon data-icon="inline-start" aria-hidden="true" />
                )}
                {ex.reminder_ignored ? "恢复提醒" : "忽略提醒"}
              </Button>
            )}
          {ex.order_id && (
            <Button
              variant="outline"
              size="sm"
              render={<DetailLink returnLabel="返回订单" to={scopedPath(`/orders/${encodeURIComponent(ex.order_id)}`, siteId)} />}
              nativeButton={false}
            >
              查看订单
              <ChevronRightIcon data-icon="inline-end" aria-hidden="true" />
            </Button>
          )}
          {ex.ledger_entry_id && (
            <Button
              variant="outline"
              size="sm"
              render={
                <DetailLink
                  returnLabel="返回流水"
                  to={
                    siteId
                      ? scopedPath(
                          `/reconciliation/ledger/${encodeURIComponent(ex.ledger_entry_id)}${ex.order_id ? `?order_id=${encodeURIComponent(ex.order_id)}` : ""}`,
                          siteId,
                        )
                      : `/ledger/${encodeURIComponent(ex.ledger_entry_id)}`
                  }
                />
              }
              nativeButton={false}
            >
              查看流水
              <ChevronRightIcon data-icon="inline-end" aria-hidden="true" />
            </Button>
          )}
          <RawJsonMenu
            onInspectJson={() => setJsonOpen(true)}
            extraItems={
              ex.candidate_id ? (
                <DropdownMenuItem
                  render={
                    <DetailLink
                      returnLabel="返回候选记录"
                      to={scopedPath(
                        `/reconciliation/candidates/${encodeURIComponent(ex.candidate_id)}`,
                        siteId,
                      )}
                    />
                  }
                >
                  查看候选记录
                </DropdownMenuItem>
              ) : undefined
            }
          />
        </div>
      </div>

      {isResolved && (
        <SectionBlock title="处理结果">
          <div className="rounded-lg border bg-card px-4 py-3">
            <MetaRow label="当前状态" value={<StatusPill label="已解决" tone="success" size="xs" />} />
            {resolutionLabel && <MetaRow label="处理方式" value={resolutionLabel} />}
            {ex.resolved_at && (
              <MetaRow label="处理时间" value={preciseDateTime(ex.resolved_at)} tabular />
            )}
            {resolutionMatchId && (
              <MetaRow
                label="收款关联"
                value={
                  <DetailLink
                    returnLabel="返回匹配"
                    to={scopedPath(
                      `/reconciliation/matches/${encodeURIComponent(resolutionMatchId)}`,
                      siteId,
                    )}
                    className="text-xs font-medium text-foreground underline underline-offset-4 hover:text-foreground/80"
                  >
                    查看收款关联
                  </DetailLink>
                }
              />
            )}
          </div>
        </SectionBlock>
      )}

      {overAmountLimit && (
        <Alert variant="warning">
          <AlertDescription>
            这笔流水超过订单实收上限 {money(MAX_RECEIVED_AMOUNT_CENTS)}，无法人工关联。
          </AlertDescription>
        </Alert>
      )}
      {/* Visual amount / time comparison banner when both sides exist */}
      {orderSummary && ledgerSummary && (
        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-2.5 rounded-lg border px-4 py-3 text-xs tabular-nums",
            !isResolved && differenceCents !== null && differenceCents !== 0
              ? "border-warning-foreground/25 bg-warning/25"
              : "bg-muted/35",
          )}
        >
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-foreground">
            <span className="whitespace-nowrap">
              订单应付{" "}
              <strong className="font-semibold">{money(orderSummary.payable_amount_cents)}</strong>
            </span>
            <ArrowLeftRightIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <span className="whitespace-nowrap">
              流水{ledgerSummary.direction === "DEBIT" ? "支出" : "实收"}{" "}
              <strong className="font-semibold">
                {ledgerSummary.direction === "DEBIT" ? "-" : ""}
                {money(ledgerSummary.amount_cents)}
              </strong>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {differenceCents !== null && (
              <Badge
                variant={differenceCents === 0 ? "secondary" : "outline"}
                className={cn(
                  "h-5 font-mono text-[11px] tabular-nums",
                  !isResolved &&
                    differenceCents !== 0 &&
                    "border-warning-foreground/30 text-warning-foreground",
                )}
              >
                {differenceCents === 0 ? "金额一致" : `差额 ${signedMoneyDelta(differenceCents)}`}
              </Badge>
            )}
            {timeDeltaText && (
              <span className="text-muted-foreground">{timeDeltaText}</span>
            )}
          </div>
        </div>
      )}

      {hasDiagnosticFacts && (
        isResolved ? (
          <SectionBlock title="发现时">
            <div className="rounded-lg border border-border/75 bg-muted/25 px-4 py-2.5">
              <MetaRow label="发现时间" value={preciseDateTime(ex.created_at)} tabular />
              {differenceCents !== null && (!orderSummary || !ledgerSummary) && (
                <MetaRow label="金额差额" value={signedMoneyDelta(differenceCents)} mono tabular />
              )}
              {checkoutStatusRaw && (
                <MetaRow
                  label="触发时收银台状态"
                  value={
                    CHECKOUT_STATUS_META[checkoutStatusRaw as keyof typeof CHECKOUT_STATUS_META]
                      ?.label ?? checkoutStatusRaw
                  }
                />
              )}
              {candidateCount !== null && (
                <MetaRow label="候选匹配数" value={`${candidateCount} 笔`} tabular />
              )}
              {overlappingCount !== null && (
                <MetaRow label="同时段已确认订单" value={`${overlappingCount} 笔`} tabular />
              )}
              {discoveryReasonText && (
                <MetaRow
                  label="异常说明"
                  value={discoveryReasonText}
                  multiline
                />
              )}
            </div>
          </SectionBlock>
        ) : (
          <div className="rounded-lg border border-border/75 bg-muted/25 px-4 py-2.5">
            {differenceCents !== null && (!orderSummary || !ledgerSummary) && (
              <MetaRow label="金额差额" value={signedMoneyDelta(differenceCents)} mono tabular />
            )}
            {checkoutStatusRaw && (
              <MetaRow
                label="触发时收银台状态"
                value={
                  CHECKOUT_STATUS_META[checkoutStatusRaw as keyof typeof CHECKOUT_STATUS_META]
                    ?.label ?? checkoutStatusRaw
                }
              />
            )}
            {candidateCount !== null && (
              <MetaRow label="候选匹配数" value={`${candidateCount} 笔`} tabular />
            )}
            {overlappingCount !== null && (
              <MetaRow label="同时段已确认订单" value={`${overlappingCount} 笔`} tabular />
            )}
            {discoveryReasonText && !wasReversed && (
              <MetaRow
                label="异常说明"
                value={discoveryReasonText}
                multiline
              />
            )}
          </div>
        )
      )}

      {(orderSummary || ledgerSummary) && (
        <div
          className={cn(
            "grid grid-cols-1 gap-4",
            orderSummary && ledgerSummary && "@xl:grid-cols-2",
          )}
        >
          {orderSummary && (
            <SectionBlock title="关联订单">
              <div className="rounded-lg border bg-card px-4 py-3">
                {(orderDetail || orderQuery.isLoading) && (
                  <MetaRow
                    label="当前状态"
                    value={
                      orderDetail ? (
                        <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          <StatusPill
                            spec={orderPrimaryStatus(orderDetail.payment.status, orderDetail.checkout.status)}
                            size="xs"
                          />
                          {orderDetail.refund_mark.marked && (
                            <Badge variant="outline" className="h-5 px-1.5 text-xs">
                              已退
                            </Badge>
                          )}
                          {orderDetail.refund.status !== "NONE" && (
                            <StatusPill spec={REFUND_STATUS_META[orderDetail.refund.status]} size="xs" />
                          )}
                        </span>
                      ) : (
                        <Skeleton className="h-5 w-14 rounded-full" />
                      )
                    }
                  />
                )}
                <MetaRow
                  label="商户单号"
                  value={<CopyText subtle value={orderSummary.merchant_order_no} label="商户单号" />}
                />
                {orderSummary.site_name && (
                  <MetaRow label="所属网站" value={orderSummary.site_name} />
                )}
                <MetaRow label="商品" value={orderSummary.product_name} />
                {orderSummary.requested_amount_cents !== orderSummary.payable_amount_cents && (
                  <MetaRow
                    label="原始金额"
                    value={money(orderSummary.requested_amount_cents)}
                    tabular
                  />
                )}
                <MetaRow
                  label="应付金额"
                  value={money(orderSummary.payable_amount_cents)}
                  tabular
                />
                {orderSummary.received_amount_cents !== null && (
                  <MetaRow
                    label={isHistoricalConfirmation ? "原实收金额" : "实收金额"}
                    value={money(orderSummary.received_amount_cents)}
                    tabular
                  />
                )}
                {orderSummary.payment_confirmed_at && (
                  <MetaRow
                    label={isHistoricalConfirmation ? "原确认时间" : "确认时间"}
                    value={preciseDateTime(orderSummary.payment_confirmed_at)}
                    tabular
                  />
                )}
                {wasReversed && reversedMatch?.resolved_at && (
                  <MetaRow
                    label="撤销时间"
                    value={preciseDateTime(reversedMatch.resolved_at)}
                    tabular
                  />
                )}
                {wasReversed && reversedMatch?.resolution_operation?.reason && (
                  <MetaRow
                    label="撤销说明"
                    value={reversedMatch.resolution_operation.reason}
                    multiline
                  />
                )}
                {wasReversed && reversedMatchId && (
                  <MetaRow
                    label="撤销记录"
                    value={
                      <DetailLink
                        returnLabel="返回匹配"
                        to={scopedPath(
                          `/reconciliation/matches/${encodeURIComponent(reversedMatchId)}`,
                          siteId,
                        )}
                        className="text-xs font-medium text-foreground underline underline-offset-4 hover:text-foreground/80"
                      >
                        查看原收款关联
                      </DetailLink>
                    }
                  />
                )}
              </div>
            </SectionBlock>
          )}

          {ledgerSummary && (
            <SectionBlock title="关联流水">
              <div className="rounded-lg border bg-card px-4 py-3">
                {(ledgerDetail || ledgerQuery.isLoading) && (
                  <MetaRow
                    label="当前状态"
                    value={
                      ledgerDetail ? (
                        <StatusPill spec={ledgerStateSpec(ledgerDetail.state)} size="xs" />
                      ) : (
                        <Skeleton className="h-5 w-14 rounded-full" />
                      )
                    }
                  />
                )}
                <MetaRow
                  label="金额"
                  value={`${ledgerSummary.direction === "DEBIT" ? "-" : ""}${money(ledgerSummary.amount_cents)}`}
                  tabular
                />
                <MetaRow
                  label="方向"
                  value={
                    LEDGER_DIRECTION_LABEL[ledgerSummary.direction] ?? ledgerSummary.direction
                  }
                />
                <MetaRow
                  label="入账时间"
                  value={preciseDateTime(ledgerSummary.occurred_at)}
                  tabular
                />
                {ledgerSummary.other_account && (
                  <MetaRow label="对方账户" value={ledgerSummary.other_account} wrap />
                )}
                {ledgerSummary.memo && <MetaRow label="账单备注" value={ledgerSummary.memo} multiline />}
                {ledgerSummary.provider_order_no &&
                  ledgerSummary.provider_order_no !== ledgerSummary.external_event_id && (
                    <MetaRow
                      label="支付宝业务号"
                      value={
                        <CopyText
                          subtle
                          value={ledgerSummary.provider_order_no}
                          label="支付宝业务号"
                          truncate
                        />
                      }
                    />
                  )}
                <MetaRow
                  label="外部流水号"
                  value={
                    <CopyText
                      subtle
                      value={ledgerSummary.external_event_id}
                      label="外部流水号"
                      truncate
                    />
                  }
                />
              </div>
            </SectionBlock>
          )}
        </div>
      )}

      <Disclosure label="技术标识">
        <div className="rounded-lg border border-border/75 bg-muted/20 px-4 py-2.5">
          <MetaRow
            label="异常 ID"
            value={<CopyText subtle value={ex.exception_id} label="异常 ID" truncate />}
          />
          <MetaRow
            label="关联键"
            value={<CopyText subtle value={ex.context_key} label="关联键" truncate />}
          />
        </div>
      </Disclosure>

      {manualSource && (
        <ManualSettlementDialog
          open={manualExceptionId === exceptionId}
          onOpenChange={(open) => !open && setManualExceptionId(null)}
          siteId={siteId}
          source={manualSource}
        />
      )}

      <JsonDialog open={jsonOpen} onOpenChange={setJsonOpen} title="异常原始数据" value={ex} />
    </div>
  );
}

export function ConflictDetailView({
  conflictId,
  mode = "page",
  hideSheetHeading = false,
  hideReminderAction = false,
  backTo,
  backLabel = "返回待处理",
}: {
  conflictId: string;
  mode?: "page" | "sheet";
  /** Omit duplicate title when wrapped inside DetailSheet that already shows the heading. */
  hideSheetHeading?: boolean;
  /** Suppress duplicate ignore/restore button when parent triage frame already owns it. */
  hideReminderAction?: boolean;
  backTo?: string;
  backLabel?: string;
}) {
  const { demoReadOnly } = useAuth();
  const getOpKey = useOperationKey();
  const [resolveAction, setResolveAction] = useState<
    "KEEP_EXISTING" | "ACKNOWLEDGE_ISOLATED" | null
  >(null);
  const lastResolveActionRef = useRef<"KEEP_EXISTING" | "ACKNOWLEDGE_ISOLATED" | null>(null);
  if (resolveAction) lastResolveActionRef.current = resolveAction;
  const dialogResolveAction = resolveAction ?? lastResolveActionRef.current;
  const [resolving, setResolving] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [jsonOpen, setJsonOpen] = useState(false);

  const query = useQuery({
    queryKey: ["conflict-detail", conflictId],
    queryFn: ({ signal }) => result(api.getLedgerConflict({ path: { conflictId }, signal })),
  });

  if (query.isPending) {
    return (
      <div className="flex flex-col gap-4">
        {mode === "page" && backTo && <MobileBackLink to={backTo} label={backLabel} />}
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-48 w-full rounded-xl" />
      </div>
    );
  }
  if (query.error || !query.data?.data) {
    return (
      <div className="flex flex-col gap-4">
        {mode === "page" && backTo && <MobileBackLink to={backTo} label={backLabel} />}
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      </div>
    );
  }

  const detail = query.data.data;
  const {
    conflict,
    existing_ledger_entry: existing,
    incoming_event: incoming,
    raw_page: rawPage,
    resolution_operation: resOp,
  } = detail;
  // Match backend rules in src/ledger/store.ts:
  // - DUPLICATE_EXTERNAL_ID -> ONLY KEEP_EXISTING
  // - RAW_PAGE_VARIANT      -> auto-resolved via CONFIRM_VARIANT on later scans (no manual resolution)
  // - MISSING_EXTERNAL_ID / INVALID_* -> ONLY ACKNOWLEDGE_ISOLATED
  const isDuplicate = conflict.conflict_type === "DUPLICATE_EXTERNAL_ID";
  const isRawVariant = conflict.conflict_type === "RAW_PAGE_VARIANT";
  const isWaitingRescan = isRawVariant && conflict.status === "OPEN";
  const statusMeta: LabelSpec = isWaitingRescan
    ? { label: "等待补查", tone: "neutral" }
    : (CONFLICT_STATUS_META[conflict.status] ?? {
        label: conflict.status,
        tone: "muted",
      });
  const canKeepExisting = conflict.status === "OPEN" && isDuplicate && Boolean(existing) &&
    !conflict.details.both_recorded;
  const canAckIsolated = conflict.status === "OPEN" && !isRawVariant && !isDuplicate;

  const diagnosticHint = conflict.status === "OPEN" ? CONFLICT_TYPE_HINT[conflict.conflict_type] : null;
  const detailReason = readDetailString(conflict.details, "reason");
  const { display: friendlyReason, technicalRaw: technicalReason } = describeConflictReason(
    detailReason,
    incoming?.amount_text,
  );

  const handleResolve = async (reason: string) => {
    if (!resolveAction) return;
    setResolving(true);
    try {
      const opId = getOpKey({ conflictId, action: resolveAction, reason });
      await result(
        api.resolveLedgerConflict({
          path: { conflictId },
          body: { conflict_operation_id: opId, action: resolveAction, reason },
        }),
      );
      toast.add({ title: "账本冲突已处理", type: "success" });
      setResolveAction(null);
      getOpKey.reset();
      await refreshOperationalData();
    } catch (err) {
      toast.add({
        title: "处理失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setResolving(false);
    }
  };

  const toggleReminder = async () => {
    setToggling(true);
    try {
      const opId = getOpKey({ conflictId, ignore: !conflict.reminder_ignored });
      if (conflict.reminder_ignored) {
        await restoreWorkItem(null, "LEDGER_CONFLICT", conflictId, opId);
        toast.add({ title: "已恢复待处理提醒", type: "success" });
      } else {
        await ignoreSelectedWorkItems(null, {
          operation_id: opId,
          items: [{ type: "LEDGER_CONFLICT", resource_id: conflictId }],
        });
        toast.add({ title: "已忽略此提醒", type: "success" });
      }
      getOpKey.reset();
      await refreshOperationalData();
    } catch (err) {
      toast.add({
        title: "操作失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setToggling(false);
    }
  };

  const comparisonRows = buildConflictComparison(detail);
  const canCompareBoth = Boolean(existing && incoming);
  const attentionRows = comparisonRows.filter((r) => r.differs || r.invalid);
  const matchingRows = comparisonRows.filter((r) => !r.differs && !r.invalid);
  const isSingleRecordView = !existing && Boolean(incoming);

  const existingRawPageId = readDetailString(conflict.details, "existing_raw_page_id");
  const incomingRawPageId =
    readDetailString(conflict.details, "incoming_raw_page_id") ?? rawPage?.raw_page_id ?? null;
  const requestFingerprint =
    readDetailString(conflict.details, "request_fingerprint") ??
    rawPage?.request_fingerprint ??
    null;
  const existingFp =
    conflict.existing_semantic_fingerprint ??
    readDetailString(conflict.details, "existing_semantic_fingerprint") ??
    readDetailString(conflict.details, "existing_response_fingerprint");
  const incomingFp =
    conflict.incoming_semantic_fingerprint ??
    readDetailString(conflict.details, "incoming_semantic_fingerprint") ??
    readDetailString(conflict.details, "incoming_response_fingerprint") ??
    rawPage?.response_fingerprint ??
    null;

  const alertBlock = (diagnosticHint || friendlyReason) && (
    <Alert>
      <InfoIcon aria-hidden="true" />
      <AlertTitle>冲突说明</AlertTitle>
      <AlertDescription className="flex flex-col gap-1">
        {diagnosticHint && <span>{diagnosticHint}</span>}
        {friendlyReason && (
          <span className="text-xs text-foreground/85">原因：{friendlyReason}</span>
        )}
      </AlertDescription>
    </Alert>
  );

  const variantCard = isRawVariant && (existingFp || incomingFp || existingRawPageId || incomingRawPageId) && (
    <Disclosure
      variant="bordered"
      label="账单页编号与指纹"
    >
      <div className="flex flex-col">
        {existingRawPageId && (
          <MetaRow
            label="已有原始页 ID"
            value={<CopyText subtle value={existingRawPageId} label="已有原始页 ID" truncate />}
          />
        )}
        {incomingRawPageId && (
          <MetaRow
            label="本次原始页 ID"
            value={<CopyText subtle value={incomingRawPageId} label="本次原始页 ID" truncate />}
          />
        )}
        {existingFp && (
          <MetaRow
            label="已有页指纹"
            value={<CopyText subtle value={existingFp} label="已有页指纹" truncate />}
          />
        )}
        {incomingFp && (
          <MetaRow
            label="本次页指纹"
            value={<CopyText subtle value={incomingFp} label="本次页指纹" truncate />}
          />
        )}
        {requestFingerprint && (
          <MetaRow
            label="请求参数指纹"
            value={<CopyText subtle value={requestFingerprint} label="请求参数指纹" truncate />}
          />
        )}
      </div>
    </Disclosure>
  );

  const renderComparisonTable = (rows: readonly ConflictComparisonRow[], tableLabel: string) => (
    <div className="overflow-hidden rounded-lg border bg-card">
      <Table containerLabel={tableLabel}>
        <TableHeader className="bg-muted">
          <TableRow className="hover:bg-transparent">
            <TableHead className="w-28 pl-4 text-xs sm:w-32">字段</TableHead>
            {isSingleRecordView ? (
              <TableHead className="pr-4 text-xs">原始值</TableHead>
            ) : (
              <>
                <TableHead className="text-xs">本次账单</TableHead>
                <TableHead className="pr-4 text-xs">原有记录</TableHead>
              </>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => {
            const flagged = r.differs || r.invalid;
            return (
              <TableRow
                key={r.name}
                className={cn(flagged && "bg-danger/15 hover:bg-danger/25")}
              >
                <TableCell className="pl-4 text-xs text-muted-foreground">
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    <span className={cn(flagged && "font-medium text-foreground")}>{r.name}</span>
                    {r.invalid ? (
                      <Badge variant="destructive" className="h-4 px-1 text-[10px]">
                        异常
                      </Badge>
                    ) : r.differs && canCompareBoth ? (
                      <Badge
                        variant="outline"
                        className="h-4 border-danger-foreground/30 px-1 text-[10px] text-danger-foreground"
                      >
                        差异
                      </Badge>
                    ) : null}
                  </span>
                </TableCell>
                {isSingleRecordView ? (
                  <TableCell
                    className={cn(
                      "pr-4 font-mono text-xs whitespace-normal break-all",
                      r.invalid && "font-medium text-danger-foreground",
                    )}
                  >
                    {r.incoming ?? "未提供"}
                  </TableCell>
                ) : (
                  <>
                    <TableCell
                      className={cn(
                        "font-mono text-xs whitespace-normal break-all",
                        flagged && "font-medium text-danger-foreground",
                      )}
                    >
                      {r.incoming ?? "—"}
                    </TableCell>
                    <TableCell className="pr-4 font-mono text-xs whitespace-normal break-all text-foreground/85">
                      {r.existing ?? "—"}
                    </TableCell>
                  </>
                )}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );

  const diffSection = (existing || incoming) && comparisonRows.length > 0 && (
    <SectionBlock
      title={isSingleRecordView ? "隔离记录" : "流水对比"}
      description={
        isSingleRecordView
          ? undefined
          : attentionRows.length > 0
            ? `${attentionRows.length} 项差异 · ${matchingRows.length} 项一致`
            : "所比对的字段均一致"
      }
    >
      <div className="flex flex-col gap-3">
        {canCompareBoth ? (
          <>
            {attentionRows.length > 0 &&
              renderComparisonTable(attentionRows, "账本冲突差异字段对比")}
            {matchingRows.length > 0 && (
              <Disclosure
                variant="bordered"
                label={`一致字段（${matchingRows.length}）`}
                defaultOpen={attentionRows.length === 0}
              >
                {renderComparisonTable(matchingRows, "账本冲突一致字段对照")}
              </Disclosure>
            )}
          </>
        ) : (
          renderComparisonTable(comparisonRows, "隔离原始记录字段")
        )}
      </div>
    </SectionBlock>
  );

  const resolutionSection = resOp && (
    <SectionBlock title="处理结论">
      <div className="rounded-lg border bg-card px-4 py-3">
        <MetaRow
          label="处理方式"
          value={CONFLICT_ACTION_LABEL[resOp.action] ?? resOp.action}
        />
        <MetaRow label="执行主体" value={resOp.actor_type === "ADMIN" ? "管理员" : "系统自动"} />
        <MetaRow label="处理说明" value={resOp.reason} multiline />
        <MetaRow label="处理时间" value={preciseDateTime(resOp.created_at)} tabular />
      </div>
    </SectionBlock>
  );

  const rawPageSection = rawPage && (
    <Disclosure label="查账批次" defaultOpen={!existing && !incoming}>
      <div className="rounded-lg border border-border/75 bg-muted/20 px-4 py-2.5">
        <MetaRow
          label="查账时段"
          value={`${preciseDateTime(rawPage.window_start)} 至 ${preciseDateTime(rawPage.window_end)}`}
          tabular
          wrap
        />
        <MetaRow
          label="页码 / 数量"
          value={`第 ${rawPage.page_no} 页（共 ${rawPage.total_size} 条）`}
          tabular
        />
        <MetaRow label="验签状态" value={rawPage.signature_verified ? "已验证" : "未通过"} />
        <MetaRow label="HTTP 状态" value={rawPage.http_status} mono />
        {rawPage.trace_id && (
          <MetaRow
            label="链路 ID"
            value={<CopyText subtle value={rawPage.trace_id} label="链路 ID" truncate />}
          />
        )}
      </div>
    </Disclosure>
  );

  const technicalDisclosure = (
    <Disclosure label="技术信息">
      <div
        className={cn(
          "flex flex-col",
          mode === "sheet" && "rounded-lg border border-border/75 bg-muted/20 px-4 py-2.5",
        )}
      >
        {technicalReason && (
          <MetaRow label="原始原因" value={technicalReason} mono wrap />
        )}
        <MetaRow
          label="冲突 ID"
          value={<CopyText subtle value={conflict.conflict_id} label="冲突 ID" truncate />}
        />
        <MetaRow
          label="冲突指纹"
          value={
            <CopyText subtle value={conflict.conflict_fingerprint} label="冲突指纹" truncate />
          }
        />
      </div>
    </Disclosure>
  );

  const summaryCard = (
    <div className="flex flex-col gap-3 rounded-lg border bg-card p-4 sm:p-5">
      <div className="flex flex-col">
        {!resOp && conflict.resolution_action && (
          <MetaRow
            label="处理方式"
            value={CONFLICT_ACTION_LABEL[conflict.resolution_action] ?? conflict.resolution_action}
          />
        )}
        {conflict.resolved_at && (
          <MetaRow label="解决时间" value={preciseDateTime(conflict.resolved_at)} tabular />
        )}
        {conflict.external_event_id && (
          <MetaRow
            label="外部流水号"
            value={
              <CopyText
                subtle
                value={conflict.external_event_id}
                label="外部流水号"
                truncate
              />
            }
          />
        )}
      </div>
      {technicalDisclosure}
    </div>
  );

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3 border-b border-border/75 pb-4">
        {mode === "page" && backTo && <MobileBackLink to={backTo} label={backLabel} />}
        {mode === "page" && <p className="text-xs text-muted-foreground">账本冲突</p>}
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            {mode === "page" ? (
              <h1 className="text-[22px] leading-tight font-semibold tracking-[-0.025em] text-foreground md:text-2xl">
                {CONFLICT_TYPE_LABEL[conflict.conflict_type] ?? conflict.conflict_type}
              </h1>
            ) : !hideSheetHeading ? (
              <h2 className="text-lg font-semibold tracking-tight text-foreground">
                {CONFLICT_TYPE_LABEL[conflict.conflict_type] ?? conflict.conflict_type}
              </h2>
            ) : null}
            <StatusPill spec={statusMeta} size={mode === "sheet" ? "xs" : "sm"} />
            {conflict.reminder_ignored && <Badge variant="secondary">已忽略提醒</Badge>}
          </div>
          <p className="text-xs text-muted-foreground tabular-nums">
            {conflict.external_event_id && (
              <>
                流水号{" "}
                <span className="font-mono break-all" title={conflict.external_event_id}>
                  {conflict.external_event_id}
                </span>{" "}
                ·{" "}
              </>
            )}
            发现于 {preciseDateTime(conflict.created_at)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {canKeepExisting && !demoReadOnly && (
            <Button size="sm" onClick={() => setResolveAction("KEEP_EXISTING")}>
              <ShieldCheckIcon data-icon="inline-start" aria-hidden="true" />
              保留原流水
            </Button>
          )}
          {canAckIsolated && !demoReadOnly && (
            <Button size="sm" onClick={() => setResolveAction("ACKNOWLEDGE_ISOLATED")}>
              <CheckIcon data-icon="inline-start" aria-hidden="true" />
              确认隔离
            </Button>
          )}
          {!hideReminderAction && conflict.status === "OPEN" && !demoReadOnly && (
            <Button
              variant="outline"
              size="sm"
              disabled={toggling}
              onClick={() => void toggleReminder()}
            >
              {toggling ? (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              ) : conflict.reminder_ignored ? (
                <EyeIcon data-icon="inline-start" aria-hidden="true" />
              ) : (
                <EyeOffIcon data-icon="inline-start" aria-hidden="true" />
              )}
              {conflict.reminder_ignored ? "恢复提醒" : "忽略提醒"}
            </Button>
          )}
          {existing && (
            <Button
              variant="outline"
              size="sm"
              render={<DetailLink returnLabel="返回流水" to={`/ledger/${encodeURIComponent(existing.ledger_entry_id)}`} />}
              nativeButton={false}
            >
              已有流水
              <ChevronRightIcon data-icon="inline-end" aria-hidden="true" />
            </Button>
          )}
          <RawJsonMenu onInspectJson={() => setJsonOpen(true)} />
        </div>
      </div>

      {mode === "page" ? (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_300px] xl:gap-8">
          <div className="flex min-w-0 flex-col gap-5">
            {alertBlock}
            {variantCard}
            {diffSection}
            {resolutionSection}
            {rawPageSection}
          </div>
          <aside className="order-first min-w-0 self-start xl:sticky xl:top-[calc(var(--header-height)+1rem)] xl:order-none">
            {summaryCard}
          </aside>
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          {alertBlock}
          {variantCard}
          {diffSection}
          {resolutionSection}
          {rawPageSection}
          {technicalDisclosure}
        </div>
      )}

      <ConfirmDialog
        open={resolveAction !== null}
        onOpenChange={(open) => !open && setResolveAction(null)}
        title={dialogResolveAction === "KEEP_EXISTING" ? "保留原流水" : "确认隔离记录"}
        description={
          dialogResolveAction === "KEEP_EXISTING"
            ? "保留原有流水记录，忽略本次查到的不同记录。"
            : "该记录将继续隔离，不入账，也不参与自动对账。"
        }
        summary={
          <>
            {conflict.external_event_id && <span className="font-mono text-xs">{conflict.external_event_id}</span>}
            {dialogResolveAction === "KEEP_EXISTING" && canCompareBoth && attentionRows.length > 0 ? (
              attentionRows.map((row) => (
                <div key={row.name} className="text-xs">
                  <span className="font-medium text-foreground">{row.name}</span>
                  <div className="font-medium text-foreground">保留 {row.existing ?? "未提供"}</div>
                  <div className="text-muted-foreground">忽略本次 {row.incoming ?? "未提供"}</div>
                </div>
              ))
            ) : dialogResolveAction === "KEEP_EXISTING" && existing ? (
              <div className="text-xs font-medium text-foreground">
                保留 {existing.direction === "DEBIT" ? "-" : ""}{money(existing.amount_cents)}
              </div>
            ) : (
              attentionRows.map((row) => (
                <div key={row.name} className="text-xs">
                  <span className="font-medium">{row.name}</span>
                  <div>本次账单 {row.incoming ?? "未提供"}</div>
                  {canCompareBoth && <div>原有记录 {row.existing ?? "未提供"}</div>}
                </div>
              ))
            )}
          </>
        }
        confirmLabel={dialogResolveAction === "KEEP_EXISTING" ? "保留原流水" : "确认隔离"}
        pending={resolving}
        reasonLabel="核对说明"
        reasonRequired
        reasonPlaceholder="填写核对依据…"
        onConfirm={handleResolve}
      />

      <JsonDialog open={jsonOpen} onOpenChange={setJsonOpen} title="冲突原始数据" value={detail} />
    </div>
  );
}

export function MatchDetailView({
  paymentMatchId,
  siteId = null,
  mode = "page",
  backTo,
  backLabel = "返回关联列表",
}: {
  paymentMatchId: string;
  siteId?: string | null;
  mode?: "sheet" | "page";
  backTo?: string;
  backLabel?: string;
}) {
  const { demoReadOnly } = useAuth();
  const getOpKey = useOperationKey();
  const [reverseOpen, setReverseOpen] = useState(false);
  const [reversing, setReversing] = useState(false);
  const [jsonOpen, setJsonOpen] = useState(false);

  useEffect(() => {
    setReverseOpen(false);
    setJsonOpen(false);
    getOpKey.reset();
  }, [paymentMatchId, getOpKey]);

  const query = useQuery({
    queryKey: ["match-detail", siteId ?? "all", paymentMatchId],
    queryFn: ({ signal }) => fetchPaymentMatch(siteId, paymentMatchId, signal),
  });

  if (query.isPending) {
    return (
      <div className="flex flex-col gap-4">
        {mode === "page" && backTo && <MobileBackLink to={backTo} label={backLabel} />}
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-40 w-full rounded-xl" />
      </div>
    );
  }
  if (query.error || !query.data?.data) {
    return (
      <div className="flex flex-col gap-4">
        {mode === "page" && backTo && <MobileBackLink to={backTo} label={backLabel} />}
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      </div>
    );
  }

  const m = query.data.data;
  const staleMatch = query.isPlaceholderData || m.payment_match_id !== paymentMatchId;
  const meta = MATCH_STATUS_META[m.status] ?? { label: m.status, tone: "muted" as const };
  const orderStatus = orderPrimaryStatus(m.order.payment_status, m.order.checkout_status);
  const ledgerTo = siteId
    ? scopedPath(
        `/reconciliation/ledger/${encodeURIComponent(m.ledger_entry_id)}?order_id=${encodeURIComponent(m.order_id)}`,
        siteId,
      )
    : `/ledger/${encodeURIComponent(m.ledger_entry_id)}`;

  const handleReverse = async (reason: string) => {
    if (staleMatch) return;
    const targetMatchId = m.payment_match_id;
    setReversing(true);
    try {
      const opId = getOpKey({ paymentMatchId: targetMatchId, reason });
      await submitReverseMatch(siteId, targetMatchId, { financial_operation_id: opId, reason });
      toast.add({ title: "已撤销收款关联", type: "success" });
      setReverseOpen(false);
      getOpKey.reset();
      await refreshOperationalData();
    } catch (err) {
      toast.add({
        title: "撤销失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setReversing(false);
    }
  };

  const amountDelta = m.ledger_entry.amount_cents - m.order.payable_amount_cents;
  const creator = m.creation_operation.actor_type === "ADMIN" ? "管理员操作" : "系统自动";
  const hasOperationDetails = Boolean(m.creation_operation.reason || (m.status === "REVERSED" && m.resolution_operation));

  return (
    <div className="@container flex flex-col gap-5">
      <div className="flex flex-col gap-3 border-b border-border/75 pb-4">
        {mode === "page" && backTo && <MobileBackLink to={backTo} label={backLabel} />}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="flex flex-col gap-1.5">
            {mode === "page" && <p className="text-xs text-muted-foreground">收款关联</p>}
            <div className="flex flex-wrap items-center gap-2">
              {mode === "page" ? (
                <h1 className="text-3xl leading-none font-semibold tracking-[-0.03em] text-foreground tabular-nums md:text-[34px]">
                  入账 {money(m.ledger_entry.amount_cents)}
                </h1>
              ) : (
                <span className="text-2xl leading-none font-semibold tracking-[-0.03em] text-foreground tabular-nums">
                  入账 {money(m.ledger_entry.amount_cents)}
                </span>
              )}
              <StatusPill spec={meta} size={mode === "sheet" ? "xs" : "sm"} />
              <span className="text-xs text-muted-foreground">
                {MATCH_EVIDENCE_LABEL[m.evidence_type] ?? m.evidence_type}
              </span>
            </div>
          <p className="flex flex-wrap gap-x-3 gap-y-1 text-sm tabular-nums">
            <span>应付 {money(m.order.payable_amount_cents)}</span>
            {amountDelta !== 0 && <span className="text-warning-foreground">差额 {signedMoneyDelta(amountDelta)}</span>}
          </p>
            <p className="text-xs text-muted-foreground tabular-nums">
              {!hasOperationDetails && `${creator} · `}关联于 {preciseDateTime(m.created_at)}
              {m.status === "REVERSED" && m.resolved_at
                ? ` · 撤销于 ${preciseDateTime(m.resolved_at)}`
                : ""}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {m.status === "SETTLED" && !demoReadOnly && (
              <Button variant="destructive" size="sm" onClick={() => setReverseOpen(true)}>
                <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
                撤销关联
              </Button>
            )}
            <RawJsonMenu onInspectJson={() => setJsonOpen(true)} />
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 @xl:grid-cols-2">
        <SectionBlock
          title="对应订单"
          action={
            <Button
              variant="ghost"
              size="xs"
              className="-mr-2 text-muted-foreground hover:text-foreground"
              render={<DetailLink returnLabel="返回订单" to={scopedPath(`/orders/${encodeURIComponent(m.order_id)}`, siteId)} />}
              nativeButton={false}
            >
              打开
              <ChevronRightIcon data-icon="inline-end" aria-hidden="true" />
            </Button>
          }
        >
          <div className="rounded-lg border bg-card px-4 py-3">
            <MetaRow
              label="商户单号"
              value={<CopyText subtle wrap value={m.order.merchant_order_no} label="商户单号" />}
            />
            <MetaRow label="商品" value={m.order.product_name} />
            <MetaRow label="网站" value={m.order.site_name ?? m.order.api_client_id} />
            <MetaRow label="当前状态" value={<StatusPill spec={orderStatus} size="xs" />} />
          </div>
        </SectionBlock>

        <SectionBlock
          title="对应流水"
          action={
            <Button
              variant="ghost"
              size="xs"
              className="-mr-2 text-muted-foreground hover:text-foreground"
              render={<DetailLink returnLabel="返回流水" to={ledgerTo} />}
              nativeButton={false}
            >
              打开
              <ChevronRightIcon data-icon="inline-end" aria-hidden="true" />
            </Button>
          }
        >
          <div className="rounded-lg border bg-card px-4 py-3">
            <MetaRow label="入账时间" value={preciseDateTime(m.ledger_entry.occurred_at)} tabular />
            {m.ledger_entry.other_account && (
              <MetaRow label="对方账户" value={m.ledger_entry.other_account} wrap />
            )}
            {m.ledger_entry.memo && <MetaRow label="备注" value={m.ledger_entry.memo} multiline />}
            <MetaRow
              label="外部流水号"
              value={
                <CopyText
                  subtle
                  value={m.ledger_entry.external_event_id}
                  label="外部流水号"
                  wrap
                />
              }
            />
          </div>
        </SectionBlock>
      </div>

      {hasOperationDetails && (
        <SectionBlock title="操作记录">
          <div className="rounded-lg border bg-card px-4 py-3">
            <MetaRow
              label="创建方式"
              value={creator}
            />
            {m.creation_operation.reason && (
              <MetaRow label="创建备注" value={m.creation_operation.reason} multiline />
            )}
            {m.status === "REVERSED" && m.resolution_operation && (
              <>
                <Separator className="my-1 bg-border/70" />
                <MetaRow label="撤销说明" value={m.resolution_operation.reason ?? "—"} multiline />
                <MetaRow
                  label="撤销时间"
                  value={preciseDateTime(m.resolution_operation.created_at)}
                  tabular
                />
              </>
            )}
          </div>
        </SectionBlock>
      )}

      <ConfirmDialog
        open={reverseOpen}
        onOpenChange={setReverseOpen}
        title="撤销收款关联"
        description="订单将转为「有争议」，流水解除关联。原收款通知不能再重试或补发。"
        summary={
          <>
            <span>{m.order.site_name ?? m.order.api_client_id} · 入账 {money(m.ledger_entry.amount_cents)}</span>
            <span className="font-mono text-xs">{m.order.merchant_order_no}</span>
            <span className="font-mono text-xs">流水 {m.ledger_entry.external_event_id}</span>
          </>
        }
        confirmLabel="确认撤销"
        destructive
        pending={reversing}
        reasonLabel="撤销原因"
        reasonRequired
        reasonPlaceholder="例如：误关联至其他买家同额转账"
        onConfirm={handleReverse}
      />

      <JsonDialog open={jsonOpen} onOpenChange={setJsonOpen} title="匹配原始数据" value={m} />
    </div>
  );
}

export function CandidateDetailView({
  candidateId,
  siteId = null,
}: {
  candidateId: string;
  siteId?: string | null;
}) {
  const [jsonOpen, setJsonOpen] = useState(false);
  const query = useQuery({
    queryKey: ["candidate-detail", siteId ?? "all", candidateId],
    queryFn: ({ signal }) => fetchMatchCandidate(siteId, candidateId, signal),
  });

  if (query.isPending) return <Skeleton className="h-44 w-full rounded-xl" />;
  if (query.error || !query.data?.data) {
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  }
  const c = query.data.data;
  const spec = CANDIDATE_STATUS_LABEL[c.status] ?? {
    label: c.status,
    tone: "muted" as const,
  };
  const evidenceEntries = Object.entries(c.evidence ?? {});
  const amount = readDetailNumber(c.evidence, "amount_cents");
  const occurredAt = readDetailNumber(c.evidence, "occurred_at");
  const occupiedFrom = readDetailNumber(c.evidence, "slot_occupied_from");
  const releasedAt = readDetailNumber(c.evidence, "slot_released_at");

  return (
    <div className="flex flex-col gap-5">
      <div className="rounded-lg border bg-card p-5">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <StatusPill spec={spec} />
            <span className="text-xs text-muted-foreground">规则 v{c.rule_version}</span>
          </div>
          <RawJsonMenu size="icon-xs" onInspectJson={() => setJsonOpen(true)} />
        </div>
        {amount !== null && <MetaRow label="匹配金额" value={money(amount)} tabular />}
        {occurredAt !== null && <MetaRow label="入账时间" value={preciseDateTime(occurredAt)} tabular />}
        {occupiedFrom !== null && <MetaRow label="金额占用开始" value={preciseDateTime(occupiedFrom)} tabular />}
        {releasedAt !== null && <MetaRow label="金额释放时间" value={preciseDateTime(releasedAt)} tabular />}
        <MetaRow
          label="关联订单"
          value={
            <span className="inline-flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-0.5">
              <CopyText
                subtle
                value={c.order_id}
                display={compactTailId(c.order_id)}
                label="订单 ID"
                className="shrink-0"
              />
              <DetailLink
                returnLabel="返回订单"
                to={scopedPath(`/orders/${encodeURIComponent(c.order_id)}`, siteId)}
                className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
              >
                打开
              </DetailLink>
            </span>
          }
        />
        <MetaRow
          label="关联流水"
          value={
            <span className="inline-flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-0.5">
              <CopyText
                subtle
                value={c.ledger_entry_id}
                display={compactTailId(c.ledger_entry_id)}
                label="流水 ID"
                className="shrink-0"
              />
              <DetailLink
                returnLabel="返回流水"
                to={
                  siteId
                    ? scopedPath(
                        `/reconciliation/ledger/${encodeURIComponent(c.ledger_entry_id)}?order_id=${encodeURIComponent(c.order_id)}`,
                        siteId,
                      )
                    : `/ledger/${encodeURIComponent(c.ledger_entry_id)}`
                }
                className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
              >
                打开
              </DetailLink>
            </span>
          }
        />
        <MetaRow label="生成时间" value={preciseDateTime(c.created_at)} tabular />
        {c.decided_at && <MetaRow label="处理时间" value={preciseDateTime(c.decided_at)} tabular />}
      </div>

      {evidenceEntries.length > 0 && (
        <Disclosure label="原始匹配证据">
          <div className="rounded-lg border bg-card px-4 py-3">
            {evidenceEntries.map(([k, v]) => {
              const label = auditFieldLabel(k);
              return (
                <MetaRow
                  key={k}
                  label={label}
                  labelClassName={label === k ? "font-mono text-xs" : undefined}
                  value={formatEvidenceValue(k, v)}
                  mono={typeof v === "number" || (typeof v === "string" && /^[0-9a-f-]{12,}$/i.test(v))}
                  wrap
                />
              );
            })}
          </div>
        </Disclosure>
      )}

      <Disclosure label="技术标识">
        <div className="rounded-lg border border-border/75 bg-muted/20 px-4 py-2.5">
          <MetaRow
            label="候选 ID"
            value={
              <CopyText
                subtle
                value={c.candidate_id}
                display={compactTailId(c.candidate_id)}
                label="候选 ID"
                className="shrink-0"
              />
            }
          />
          <MetaRow
            label="对账时段编号"
            value={
              <CopyText
                subtle
                value={c.slot_id}
                display={compactTailId(c.slot_id)}
                label="对账时段编号"
                className="shrink-0"
              />
            }
          />
          <MetaRow
            label="候选指纹"
            value={
              <CopyText
                subtle
                value={c.candidate_fingerprint}
                display={compactTailId(c.candidate_fingerprint)}
                label="候选指纹"
                className="shrink-0"
              />
            }
          />
        </div>
      </Disclosure>

      <JsonDialog open={jsonOpen} onOpenChange={setJsonOpen} title="候选匹配证据" value={c} />
    </div>
  );
}

export function ReconciliationLedgerView({
  ledgerEntryId,
  orderId,
  siteId = null,
}: {
  ledgerEntryId: string;
  orderId?: string;
  siteId?: string | null;
}) {
  const [jsonOpen, setJsonOpen] = useState(false);
  const entryQuery = useQuery({
    queryKey: ["recon-ledger", siteId ?? "all", ledgerEntryId, orderId ?? null],
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => fetchReconciliationLedger(siteId, ledgerEntryId, orderId, signal),
  });
  const candidatesQuery = useQuery({
    queryKey: ["recon-ledger-candidates", siteId ?? "all", ledgerEntryId, orderId ?? null],
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      fetchReconciliationLedgerCandidates(siteId, ledgerEntryId, orderId, signal),
  });

  if (entryQuery.isPending) return <Skeleton className="h-44 w-full rounded-xl" />;
  if (entryQuery.error || !entryQuery.data?.data) {
    return <ErrorState error={entryQuery.error} onRetry={() => void entryQuery.refetch()} />;
  }
  const e = entryQuery.data.data;
  const candidates = candidatesQuery.data?.data ?? [];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3 rounded-lg border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-2xl font-semibold tracking-tight tabular-nums">
              {e.direction === "DEBIT" ? "-" : ""}
              {money(e.amount_cents)}
            </span>
            <StatusPill spec={ledgerStateSpec(e.state)} size="xs" />
            <span className="text-xs text-muted-foreground">
              {LEDGER_DIRECTION_LABEL[e.direction] ?? e.direction}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {!siteId && (
              <Button
                variant="outline"
                size="xs"
                render={<DetailLink returnLabel="返回流水" to={`/ledger/${encodeURIComponent(e.ledger_entry_id)}`} />}
                nativeButton={false}
              >
                完整流水页
              </Button>
            )}
            <RawJsonMenu size="icon-xs" onInspectJson={() => setJsonOpen(true)} />
          </div>
        </div>
        <Separator className="bg-border/70" />
        <div className="flex flex-col">
          {e.alipay_account_name && <MetaRow label="收款账号" value={e.alipay_account_name} />}
          <MetaRow label="入账时间" value={preciseDateTime(e.occurred_at)} tabular />
          <MetaRow
            label="外部流水号"
            value={<CopyText subtle value={e.external_event_id} label="外部流水号" wrap />}
          />
          {e.other_account && <MetaRow label="对方账户" value={e.other_account} wrap />}
          {e.memo && <MetaRow label="备注" value={e.memo} multiline />}
        </div>
      </div>

      <SectionBlock
        title={
          candidatesQuery.isPending ? (
            "候选订单"
          ) : (
            <span className="tabular-nums">候选订单（{candidates.length}）</span>
          )
        }
      >
        {candidatesQuery.isPending ? (
          <Skeleton className="h-20 w-full rounded-xl" />
        ) : candidatesQuery.error ? (
          <ErrorState
            error={candidatesQuery.error}
            onRetry={() => void candidatesQuery.refetch()}
          />
        ) : candidates.length === 0 ? (
          <div className="rounded-lg border border-dashed px-4 py-6 text-center text-xs text-muted-foreground">
            暂无候选订单。
          </div>
        ) : (
          <div className="divide-y divide-border/70 overflow-hidden rounded-lg border bg-card">
            {candidates.map((c) => {
              const spec = CANDIDATE_STATUS_LABEL[c.status] ?? {
                label: c.status,
                tone: "muted" as const,
              };
              return (
                <div
                  key={c.candidate_id}
                  className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 px-4 py-3 text-sm"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <StatusDot label={spec.label} tone={spec.tone} className="text-xs" />
                    <CopyText
                      subtle
                      value={c.order_id}
                      display={compactTailId(c.order_id)}
                      label="订单 ID"
                      className="shrink-0"
                    />
                  </div>
                  <div className="ml-auto flex shrink-0 items-center gap-1">
                    <Button
                      variant="ghost"
                      size="xs"
                      render={
                        <DetailLink returnLabel="返回订单" to={scopedPath(`/orders/${encodeURIComponent(c.order_id)}`, siteId)} />
                      }
                      nativeButton={false}
                    >
                      订单
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      render={
                        <DetailLink
                          returnLabel="返回候选记录"
                          to={scopedPath(
                            `/reconciliation/candidates/${encodeURIComponent(c.candidate_id)}`,
                            siteId,
                          )}
                        />
                      }
                      nativeButton={false}
                    >
                      证据
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </SectionBlock>

      <JsonDialog
        open={jsonOpen}
        onOpenChange={setJsonOpen}
        title="对账流水原始数据"
        value={{ entry: e, candidates }}
      />
    </div>
  );
}
