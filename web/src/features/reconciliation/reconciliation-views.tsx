import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import {
  ArrowLeftRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  Code2Icon,
  EyeIcon,
  EyeOffIcon,
  InfoIcon,
  Link2Icon,
  MoreHorizontalIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { cn } from "cn";
import { api, refreshOperationalData, result } from "@/api/client";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyText } from "@/components/copy-text";
import { MetaRow, MobileBackLink, SectionBlock } from "@/components/detail-layout";
import { Disclosure } from "@/components/disclosure";
import { ErrorState } from "@/components/error-state";
import { JsonDialog } from "@/components/json-dialog";
import { ManualSettlementDialog } from "@/components/manual-settlement-dialog";
import { StatusDot, StatusPill } from "@/components/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
  parseSignedDecimalToCents,
  preciseDateTime,
  shortId,
  signedMoneyDelta,
} from "@/lib/format";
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
  type LabelSpec,
} from "@/lib/labels";
import { scopedPath } from "@/lib/scope";
import {
  fetchFinancialException,
  fetchMatchCandidate,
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

function formatDateTimeWithMs(iso: string, showMs: boolean): string {
  const base = preciseDateTime(iso);
  if (!showMs || base === "—") return base;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return base;
  return `${base}.${String(d.getMilliseconds()).padStart(3, "0")}`;
}

function formatTimeDelta(fromIso: string, toIso: string): string | null {
  const diffSec = Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 1000);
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
  backTo,
  backLabel = "返回",
}: {
  exceptionId: string;
  siteId?: string | null;
  mode?: "sheet" | "page";
  /** Omit duplicate title when wrapped inside DetailSheet that already shows the heading. */
  hideSheetHeading?: boolean;
  backTo?: string;
  backLabel?: string;
}) {
  const { demoReadOnly } = useAuth();
  const getOpKey = useOperationKey();
  const [manualOpen, setManualOpen] = useState(false);
  const [jsonOpen, setJsonOpen] = useState(false);
  const [toggling, setToggling] = useState(false);

  const query = useQuery({
    queryKey: ["exception-detail", siteId ?? "all", exceptionId],
    queryFn: ({ signal }) => fetchFinancialException(siteId, exceptionId, signal),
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
  const orderSummary = ex.context?.order_summary;
  const ledgerSummary = ex.context?.ledger_entry_summary;
  const details = ex.details;

  // For DUPLICATE_PAYMENT the referenced order is already confirmed; bind the extra ledger entry instead.
  const isDuplicatePayment = ex.exception_type === "DUPLICATE_PAYMENT";
  const manualOrderId = isDuplicatePayment ? undefined : (ex.order_id ?? undefined);
  const manualLedgerId = isDuplicatePayment
    ? (ex.ledger_entry_id ?? undefined)
    : !ex.order_id
      ? (ex.ledger_entry_id ?? undefined)
      : undefined;
  const canManualSettle =
    ex.status === "OPEN" && !demoReadOnly && Boolean(manualOrderId || (manualLedgerId && !siteId));

  const differenceCents =
    readDetailNumber(details, "difference_cents") ??
    (orderSummary && ledgerSummary && ledgerSummary.direction === "CREDIT"
      ? ledgerSummary.amount_cents - orderSummary.payable_amount_cents
      : null);
  const checkoutStatusRaw = readDetailString(details, "checkout_status");
  const candidateCount = readDetailNumber(details, "candidate_count");
  const overlappingCount = readDetailNumber(details, "overlapping_settled_order_count");
  const detailReason = readDetailString(details, "reason");
  const hasDiagnosticFacts =
    checkoutStatusRaw !== null ||
    candidateCount !== null ||
    overlappingCount !== null ||
    detailReason !== null ||
    (differenceCents !== null && (!orderSummary || !ledgerSummary));

  const timeDelta =
    orderSummary?.payment_confirmed_at && ledgerSummary
      ? formatTimeDelta(orderSummary.payment_confirmed_at, ledgerSummary.occurred_at)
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
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {canManualSettle && (
            <Button size="sm" onClick={() => setManualOpen(true)}>
              <Link2Icon data-icon="inline-start" aria-hidden="true" />
              {isDuplicatePayment ? "关联至其他订单" : "人工关联核销"}
            </Button>
          )}
          {ex.status === "OPEN" &&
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
              render={<Link to={scopedPath(`/orders/${encodeURIComponent(ex.order_id)}`, siteId)} />}
              nativeButton={false}
            >
              查看订单
              <ArrowUpRightIcon data-icon="inline-end" aria-hidden="true" />
            </Button>
          )}
          {ex.ledger_entry_id && (
            <Button
              variant="outline"
              size="sm"
              render={
                <Link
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
              <ArrowUpRightIcon data-icon="inline-end" aria-hidden="true" />
            </Button>
          )}
          {ex.candidate_id ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button type="button" variant="outline" size="icon-sm" aria-label="更多操作" />
                }
              >
                <MoreHorizontalIcon aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-40">
                <DropdownMenuGroup>
                  <DropdownMenuItem
                    render={
                      <Link
                        to={scopedPath(
                          `/reconciliation/candidates/${encodeURIComponent(ex.candidate_id)}`,
                          siteId,
                        )}
                      />
                    }
                  >
                    查看候选记录
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setJsonOpen(true)}>
                    <Code2Icon aria-hidden="true" />
                    查看原始数据
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground hover:text-foreground"
              onClick={() => setJsonOpen(true)}
            >
              <Code2Icon data-icon="inline-start" aria-hidden="true" />
              原始数据
            </Button>
          )}
        </div>
      </div>

      {/* Visual amount / time comparison banner when both sides exist */}
      {orderSummary && ledgerSummary && (
        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-2.5 rounded-lg border px-4 py-3 text-xs tabular-nums",
            differenceCents !== null && differenceCents !== 0
              ? "border-warning-foreground/25 bg-warning/25"
              : "bg-muted/35",
          )}
        >
          <div className="flex flex-wrap items-center gap-2 text-foreground">
            <span>
              订单应付{" "}
              <strong className="font-semibold">{money(orderSummary.payable_amount_cents)}</strong>
            </span>
            <ArrowLeftRightIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <span>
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
                  differenceCents !== 0 &&
                    "border-warning-foreground/30 text-warning-foreground",
                )}
              >
                {differenceCents === 0 ? "金额一致" : `差额 ${signedMoneyDelta(differenceCents)}`}
              </Badge>
            )}
            {timeDelta && (
              <span className="text-muted-foreground">较原确认{timeDelta}</span>
            )}
          </div>
        </div>
      )}

      {hasDiagnosticFacts && (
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
            <MetaRow label="重叠已确认订单" value={`${overlappingCount} 笔`} tabular />
          )}
          {detailReason && (
            <MetaRow
              label="异常说明"
              value={EXCEPTION_REASON_LABEL[detailReason] ?? detailReason}
              multiline
            />
          )}
        </div>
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
                    label="实收金额"
                    value={money(orderSummary.received_amount_cents)}
                    tabular
                  />
                )}
                {orderSummary.payment_confirmed_at && (
                  <MetaRow
                    label="确认时间"
                    value={preciseDateTime(orderSummary.payment_confirmed_at)}
                    tabular
                  />
                )}
              </div>
            </SectionBlock>
          )}

          {ledgerSummary && (
            <SectionBlock title="关联流水">
              <div className="rounded-lg border bg-card px-4 py-3">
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

      <ManualSettlementDialog
        open={manualOpen}
        onOpenChange={setManualOpen}
        siteId={siteId}
        orderId={manualOrderId}
        ledgerEntryId={manualLedgerId}
        contextHint={
          isDuplicatePayment && ledgerSummary
            ? `额外流水 ${shortId(ledgerSummary.external_event_id)}（${money(ledgerSummary.amount_cents)}）`
            : orderSummary
              ? `订单 ${orderSummary.merchant_order_no}（应付 ${money(orderSummary.payable_amount_cents)}）`
              : undefined
        }
      />

      <JsonDialog open={jsonOpen} onOpenChange={setJsonOpen} title="异常原始数据" value={ex} />
    </div>
  );
}

export function ConflictDetailView({
  conflictId,
  mode = "page",
  hideSheetHeading = false,
  backTo,
  backLabel = "返回账本冲突",
}: {
  conflictId: string;
  mode?: "page" | "sheet";
  /** Omit duplicate title when wrapped inside DetailSheet that already shows the heading. */
  hideSheetHeading?: boolean;
  backTo?: string;
  backLabel?: string;
}) {
  const { demoReadOnly } = useAuth();
  const getOpKey = useOperationKey();
  const [resolveAction, setResolveAction] = useState<
    "KEEP_EXISTING" | "ACKNOWLEDGE_ISOLATED" | null
  >(null);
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
  const statusMeta = CONFLICT_STATUS_META[conflict.status] ?? {
    label: conflict.status,
    tone: "muted" as const,
  };

  // Match backend rules in src/ledger/store.ts:
  // - DUPLICATE_EXTERNAL_ID -> ONLY KEEP_EXISTING
  // - RAW_PAGE_VARIANT      -> auto-resolved via CONFIRM_VARIANT on later scans (no manual resolution)
  // - MISSING_EXTERNAL_ID / INVALID_* -> ONLY ACKNOWLEDGE_ISOLATED
  const isDuplicate = conflict.conflict_type === "DUPLICATE_EXTERNAL_ID";
  const isRawVariant = conflict.conflict_type === "RAW_PAGE_VARIANT";
  const canKeepExisting = conflict.status === "OPEN" && isDuplicate && Boolean(existing);
  const canAckIsolated = conflict.status === "OPEN" && !isRawVariant && !isDuplicate;

  const diagnosticHint = CONFLICT_TYPE_HINT[conflict.conflict_type];
  const detailReason = readDetailString(conflict.details, "reason");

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

  const normalizeDirection = (raw: string | null | undefined): "CREDIT" | "DEBIT" | null => {
    if (!raw) return null;
    const key = raw.trim().toUpperCase();
    if (key === "CREDIT" || key === "收入" || key === "IN") return "CREDIT";
    if (key === "DEBIT" || key === "支出" || key === "OUT") return "DEBIT";
    return null;
  };

  const formatIncomingDirection = (raw: string | null | undefined): string => {
    if (!raw) return "—";
    const norm = normalizeDirection(raw);
    return norm ? (LEDGER_DIRECTION_LABEL[norm] ?? raw) : raw;
  };

  const formatIncomingAmount = (
    raw: string | null | undefined,
    directionRaw: string | null | undefined,
  ): string => {
    if (!raw) return "—";
    const parsed = parseSignedDecimalToCents(raw);
    if (parsed !== null) {
      if (parsed < 0) return `-${money(Math.abs(parsed))}`;
      if (normalizeDirection(directionRaw) === "DEBIT") return `-${money(parsed)}`;
      return money(parsed);
    }
    return raw;
  };

  const existingPrecision =
    readDetailNumber(conflict.details, "existing_occurred_at_precision_milliseconds") ??
    existing?.occurred_at_precision_milliseconds ??
    1000;
  const incomingPrecision =
    readDetailNumber(conflict.details, "incoming_occurred_at_precision_milliseconds") ?? 1000;
  const showMilliseconds =
    existingPrecision < 1000 ||
    incomingPrecision < 1000 ||
    Boolean(incoming?.occurred_at_text && /\.\d{1,3}/.test(incoming.occurred_at_text));

  const formatIncomingTime = (raw: string | null | undefined): string => {
    if (!raw) return "—";
    const trimmed = raw.trim();
    if (/^\d{4}-\d{2}-\d{2}[T ]/.test(trimmed)) {
      const hasZone = /(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(trimmed);
      const normalized = hasZone ? trimmed : `${trimmed.replace(" ", "T")}+08:00`;
      const parsed = Date.parse(normalized);
      if (!Number.isNaN(parsed)) {
        return formatDateTimeWithMs(new Date(parsed).toISOString(), showMilliseconds);
      }
    }
    return raw;
  };

  const allDiffRows: Array<{ label: string; before: string; after: string }> = [
    {
      label: "外部流水号",
      before: existing?.external_event_id ?? "—",
      after: incoming?.external_event_id ?? "—",
    },
    {
      label: "金额",
      before: existing
        ? `${existing.direction === "DEBIT" ? "-" : ""}${money(existing.amount_cents)}`
        : "—",
      after: formatIncomingAmount(incoming?.amount_text, incoming?.direction_text),
    },
    {
      label: "方向",
      before: existing ? (LEDGER_DIRECTION_LABEL[existing.direction] ?? existing.direction) : "—",
      after: formatIncomingDirection(incoming?.direction_text),
    },
    {
      label: "入账时间",
      before: existing ? formatDateTimeWithMs(existing.occurred_at, showMilliseconds) : "—",
      after: formatIncomingTime(incoming?.occurred_at_text),
    },
    ...(showMilliseconds
      ? [
          {
            label: "时间精度",
            before: existing ? `${existingPrecision} ms` : "—",
            after: incoming ? `${incomingPrecision} ms` : "—",
          },
        ]
      : []),
    {
      label: "支付宝业务号",
      before: existing?.alipay_order_no ?? "—",
      after: incoming?.alipay_order_no ?? "—",
    },
    {
      label: "商户订单号",
      before: existing?.merchant_order_no ?? "—",
      after: incoming?.merchant_order_no ?? "—",
    },
    {
      label: "对方账户",
      before: existing?.other_account ?? "—",
      after: incoming?.other_account ?? "—",
    },
    {
      label: "备注",
      before: existing?.trans_memo ?? "—",
      after: incoming?.trans_memo ?? "—",
    },
  ];
  const diffRows = allDiffRows.filter((r) => r.before !== "—" || r.after !== "—");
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

  const suggestedActionText =
    conflict.status !== "OPEN"
      ? (CONFLICT_ACTION_LABEL[conflict.resolution_action ?? resOp?.action ?? ""] ?? "已处理")
      : isRawVariant
        ? "等待后续补查自动确认"
        : isDuplicate
          ? "核对后保留既有记录"
          : "核对后确认隔离异常";

  const alertBlock = (diagnosticHint || detailReason) && (
    <Alert>
      <InfoIcon aria-hidden="true" />
      <AlertTitle>处理说明</AlertTitle>
      <AlertDescription className="flex flex-col gap-1">
        {diagnosticHint && <span>{diagnosticHint}</span>}
        {detailReason && (
          <span className="text-xs text-foreground/85">原因：{conflictReasonLabel(detailReason)}</span>
        )}
      </AlertDescription>
    </Alert>
  );

  const variantCard = isRawVariant && (existingFp || incomingFp || existingRawPageId || incomingRawPageId) && (
    <SectionBlock
      title="拉取内容核对"
      description="同一时间段两次从支付宝拉取的账单内容摘要存在差异"
    >
      <div className="rounded-lg border bg-card px-4 py-3">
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
    </SectionBlock>
  );

  const diffSection = (existing || incoming) && diffRows.length > 0 && (
    <SectionBlock
      title={isSingleRecordView ? "隔离记录字段" : "字段对比"}
      description={
        isSingleRecordView
          ? "该记录因格式或关键字段缺失被直接隔离，账本中无对应既有记录"
          : "差异字段已使用柔和高亮标出，双方均为空的字段已折叠"
      }
    >
      <div className="overflow-hidden rounded-lg border bg-card">
        <Table containerLabel={isSingleRecordView ? "隔离原始记录" : "账本冲突对比"}>
          <TableHeader className="bg-muted">
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-24 pl-4 text-xs sm:w-28">字段</TableHead>
              {isSingleRecordView ? (
                <TableHead className="pr-4 text-xs">新拉取原始值</TableHead>
              ) : (
                <>
                  <TableHead className="text-xs">已有记录</TableHead>
                  <TableHead className="pr-4 text-xs">新拉取记录</TableHead>
                </>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {diffRows.map((r) => {
              const differs = Boolean(existing && incoming && r.before !== r.after);
              return (
                <TableRow
                  key={r.label}
                  className={cn(differs && "bg-warning/45 hover:bg-warning/60")}
                >
                  <TableCell className="pl-4 text-xs text-muted-foreground">{r.label}</TableCell>
                  {isSingleRecordView ? (
                    <TableCell className="pr-4 font-mono text-xs whitespace-normal break-all">
                      {r.after}
                    </TableCell>
                  ) : (
                    <>
                      <TableCell className="font-mono text-xs whitespace-normal break-all">
                        {r.before}
                      </TableCell>
                      <TableCell className="pr-4 font-mono text-xs whitespace-normal break-all">
                        {r.after}
                      </TableCell>
                    </>
                  )}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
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
    <Disclosure label="拉取批次信息" defaultOpen={!existing && !incoming}>
      <div className="rounded-lg border border-border/75 bg-muted/20 px-4 py-2.5">
        <MetaRow
          label="时间窗口"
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

  const summaryCard = (
    <div className="flex flex-col gap-3 rounded-lg border bg-card p-4 sm:p-5">
      <div className="flex flex-col">
        <MetaRow
          label="冲突类型"
          value={CONFLICT_TYPE_LABEL[conflict.conflict_type] ?? conflict.conflict_type}
        />
        <MetaRow label="当前状态" value={<StatusPill spec={statusMeta} size="xs" />} />
        <MetaRow label="发现时间" value={preciseDateTime(conflict.created_at)} tabular />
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
        <MetaRow label="建议处理" value={suggestedActionText} />
      </div>
      <Disclosure label="技术标识">
        <div className="flex flex-col">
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
                <span className="font-mono" title={conflict.external_event_id}>
                  {shortId(conflict.external_event_id)}
                </span>{" "}
                ·{" "}
              </>
            )}
            记录于 {preciseDateTime(conflict.created_at)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {canKeepExisting && !demoReadOnly && (
            <Button size="sm" onClick={() => setResolveAction("KEEP_EXISTING")}>
              <ShieldCheckIcon data-icon="inline-start" aria-hidden="true" />
              保留既有记录
            </Button>
          )}
          {canAckIsolated && !demoReadOnly && (
            <Button size="sm" onClick={() => setResolveAction("ACKNOWLEDGE_ISOLATED")}>
              <CheckIcon data-icon="inline-start" aria-hidden="true" />
              确认隔离异常
            </Button>
          )}
          {conflict.status === "OPEN" && !demoReadOnly && (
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
              render={<Link to={`/ledger/${encodeURIComponent(existing.ledger_entry_id)}`} />}
              nativeButton={false}
            >
              已有流水
              <ArrowUpRightIcon data-icon="inline-end" aria-hidden="true" />
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground hover:text-foreground"
            onClick={() => setJsonOpen(true)}
          >
            <Code2Icon data-icon="inline-start" aria-hidden="true" />
            原始数据
          </Button>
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
        </div>
      )}

      <ConfirmDialog
        open={resolveAction !== null}
        onOpenChange={(open) => !open && setResolveAction(null)}
        title={resolveAction === "KEEP_EXISTING" ? "保留既有入账记录" : "确认隔离异常记录"}
        description={
          resolveAction === "KEEP_EXISTING"
            ? "保留账本内原有流水不变，并忽略本次拉取的重复或变动副本。"
            : "将该异常原始记录保持隔离状态，不参与自动对账与入账。"
        }
        confirmLabel="确认提交"
        pending={resolving}
        reasonLabel="核对说明"
        reasonRequired
        reasonPlaceholder="填写核实依据，便于后续审计…"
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
  backLabel = "返回收款关联",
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
  const meta = MATCH_STATUS_META[m.status] ?? { label: m.status, tone: "muted" as const };
  const orderStatus = orderPrimaryStatus(m.order.payment_status, m.order.checkout_status);
  const ledgerTo = siteId
    ? scopedPath(
        `/reconciliation/ledger/${encodeURIComponent(m.ledger_entry_id)}?order_id=${encodeURIComponent(m.order_id)}`,
        siteId,
      )
    : `/ledger/${encodeURIComponent(m.ledger_entry_id)}`;

  const handleReverse = async (reason: string) => {
    setReversing(true);
    try {
      const opId = getOpKey({ paymentMatchId, reason });
      await submitReverseMatch(siteId, paymentMatchId, { financial_operation_id: opId, reason });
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
                  {money(m.ledger_entry.amount_cents)}
                </h1>
              ) : (
                <span className="text-2xl leading-none font-semibold tracking-[-0.03em] text-foreground tabular-nums">
                  {money(m.ledger_entry.amount_cents)}
                </span>
              )}
              <StatusPill spec={meta} size={mode === "sheet" ? "xs" : "sm"} />
              <span className="text-xs text-muted-foreground">
                {MATCH_EVIDENCE_LABEL[m.evidence_type] ?? m.evidence_type}
              </span>
            </div>
            <p className="text-xs text-muted-foreground tabular-nums">
              关联于 {preciseDateTime(m.created_at)}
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
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground hover:text-foreground"
              onClick={() => setJsonOpen(true)}
            >
              <Code2Icon data-icon="inline-start" aria-hidden="true" />
              原始数据
            </Button>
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
              render={<Link to={scopedPath(`/orders/${encodeURIComponent(m.order_id)}`, siteId)} />}
              nativeButton={false}
            >
              打开
              <ArrowUpRightIcon data-icon="inline-end" aria-hidden="true" />
            </Button>
          }
        >
          <div className="rounded-lg border bg-card px-4 py-3">
            <MetaRow
              label="商户单号"
              value={<CopyText subtle value={m.order.merchant_order_no} label="商户单号" />}
            />
            <MetaRow label="商品" value={m.order.product_name} />
            <MetaRow label="网站" value={m.order.site_name ?? m.order.api_client_id} />
            <MetaRow label="应付" value={money(m.order.payable_amount_cents)} tabular />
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
              render={<Link to={ledgerTo} />}
              nativeButton={false}
            >
              打开
              <ArrowUpRightIcon data-icon="inline-end" aria-hidden="true" />
            </Button>
          }
        >
          <div className="rounded-lg border bg-card px-4 py-3">
            <MetaRow label="入账金额" value={money(m.ledger_entry.amount_cents)} tabular />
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
                  truncate
                />
              }
            />
          </div>
        </SectionBlock>
      </div>

      <SectionBlock title="操作记录">
        <div className="rounded-lg border bg-card px-4 py-3">
          <MetaRow
            label="创建方式"
            value={m.creation_operation.actor_type === "ADMIN" ? "管理员操作" : "系统自动"}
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

      <ConfirmDialog
        open={reverseOpen}
        onOpenChange={setReverseOpen}
        title="撤销收款关联"
        description="撤销后订单将标记为争议状态，流水将恢复未关联，且不能再重发成功通知。"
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

  return (
    <div className="flex flex-col gap-5">
      <div className="rounded-lg border bg-card p-5">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <StatusPill spec={spec} />
            <span className="text-xs text-muted-foreground">规则 v{c.rule_version}</span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="text-muted-foreground hover:text-foreground"
            onClick={() => setJsonOpen(true)}
          >
            <Code2Icon data-icon="inline-start" aria-hidden="true" />
            原始数据
          </Button>
        </div>
        <MetaRow
          label="关联订单"
          value={
            <span className="inline-flex items-center gap-2">
              <CopyText subtle value={c.order_id} label="订单 ID" truncate />
              <Link
                to={scopedPath(`/orders/${encodeURIComponent(c.order_id)}`, siteId)}
                className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
              >
                打开
              </Link>
            </span>
          }
        />
        <MetaRow
          label="关联流水"
          value={
            <span className="inline-flex items-center gap-2">
              <CopyText subtle value={c.ledger_entry_id} label="流水 ID" truncate />
              <Link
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
              </Link>
            </span>
          }
        />
        <MetaRow label="生成时间" value={preciseDateTime(c.created_at)} tabular />
        {c.decided_at && <MetaRow label="裁决时间" value={preciseDateTime(c.decided_at)} tabular />}
      </div>

      {evidenceEntries.length > 0 && (
        <SectionBlock title="匹配证据">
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
        </SectionBlock>
      )}

      <Disclosure label="技术标识">
        <div className="rounded-lg border border-border/75 bg-muted/20 px-4 py-2.5">
          <MetaRow
            label="候选 ID"
            value={<CopyText subtle value={c.candidate_id} label="候选 ID" truncate />}
          />
          <MetaRow
            label="对账时段编号"
            value={<CopyText subtle value={c.slot_id} label="对账时段编号" truncate />}
          />
          <MetaRow
            label="候选指纹"
            value={<CopyText subtle value={c.candidate_fingerprint} label="候选指纹" truncate />}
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
    queryFn: ({ signal }) => fetchReconciliationLedger(siteId, ledgerEntryId, orderId, signal),
  });
  const candidatesQuery = useQuery({
    queryKey: ["recon-ledger-candidates", siteId ?? "all", ledgerEntryId, orderId ?? null],
    enabled: Boolean(entryQuery.data?.data),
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
                render={<Link to={`/ledger/${encodeURIComponent(e.ledger_entry_id)}`} />}
                nativeButton={false}
              >
                完整流水页
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="text-muted-foreground hover:text-foreground"
              onClick={() => setJsonOpen(true)}
            >
              <Code2Icon data-icon="inline-start" aria-hidden="true" />
              原始数据
            </Button>
          </div>
        </div>
        <Separator className="bg-border/70" />
        <div className="flex flex-col">
          {e.alipay_account_name && <MetaRow label="收款账号" value={e.alipay_account_name} />}
          <MetaRow label="入账时间" value={preciseDateTime(e.occurred_at)} tabular />
          <MetaRow
            label="外部流水号"
            value={<CopyText subtle value={e.external_event_id} label="外部流水号" truncate />}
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
            暂无系统生成的候选匹配记录。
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
                  className="flex items-center justify-between gap-2 px-4 py-3 text-sm"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <StatusDot label={spec.label} tone={spec.tone} className="text-xs" />
                    <CopyText subtle value={c.order_id} label="订单 ID" truncate />
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="ghost"
                      size="xs"
                      render={
                        <Link to={scopedPath(`/orders/${encodeURIComponent(c.order_id)}`, siteId)} />
                      }
                      nativeButton={false}
                    >
                      订单
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      render={
                        <Link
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
