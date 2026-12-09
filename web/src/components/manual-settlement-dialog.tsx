import { useEffect, useId, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, Link2Icon, SearchIcon } from "lucide-react";
import { cn } from "cn";
import {
  api,
  refreshOperationalData,
  result,
  type ManualSettlementLedgerCandidate,
  type ManualSettlementOrderCandidate,
} from "@/api/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { SegmentedControl, type SegmentedOption } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { useCursorPagination } from "@/hooks/use-cursor-pagination";
import { dateTime, money, shortId } from "@/lib/format";
import { useOperationKey } from "@/lib/idempotency";
import { submitManualSettlement } from "@/lib/site-api";
import { TOOLBAR_CONTROL_CLS } from "./page-toolbar";
import { ErrorState } from "./error-state";

const VIEW_OPTIONS: readonly SegmentedOption<"recommended" | "all">[] = [
  { value: "recommended", label: "推荐候选" },
  { value: "all", label: "全部可选" },
];

/**
 * Manual reconciliation dialog supporting both directions:
 * - Given an `orderId`, pick a matching ledger entry candidate.
 * - Given a `ledgerEntryId`, pick a matching order candidate.
 */
export function ManualSettlementDialog({
  open,
  onOpenChange,
  siteId = null,
  orderId,
  ledgerEntryId,
  contextHint,
  onSettled,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  siteId?: string | null;
  orderId?: string;
  ledgerEntryId?: string;
  contextHint?: string;
  onSettled?: () => void;
}) {
  const mode = orderId ? "pick-ledger" : "pick-order";
  const reasonId = useId();
  const [view, setView] = useState<"recommended" | "all">("recommended");
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [selectedId, setSelectedId] = useState<string>("");
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const getOpKey = useOperationKey();
  const paging = useCursorPagination(
    `${open ? "1" : "0"}|${siteId ?? ""}|${mode}|${orderId ?? ""}|${ledgerEntryId ?? ""}|${view}|${debouncedQ}`,
  );
  const currentCursor = paging.cursor;

  const resetDialogState = () => {
    setView("recommended");
    setQ("");
    setDebouncedQ("");
    setSelectedId("");
    setReason("");
    setSubmitError(null);
  };

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      setDebouncedQ(q.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [open, q]);

  useEffect(() => {
    setSelectedId("");
  }, [view, debouncedQ, currentCursor]);

  useEffect(() => {
    setSelectedId("");
    setReason("");
    setSubmitError(null);
  }, [orderId, ledgerEntryId]);

  const ledgerCandidatesQuery = useQuery({
    queryKey: [
      "manual-settlement-ledger",
      siteId ?? "all",
      orderId,
      view,
      debouncedQ,
      currentCursor ?? null,
    ],
    enabled: open && mode === "pick-ledger" && Boolean(orderId),
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => {
      const query = {
        order_id: orderId!,
        view,
        limit: 20,
        ...(debouncedQ ? { q: debouncedQ } : {}),
        ...(currentCursor ? { cursor: currentCursor } : {}),
      };
      if (siteId) {
        return result(
          api.siteListManualSettlementLedgerEntries({
            path: { clientId: siteId },
            query,
            signal,
          }),
        );
      }
      return result(api.listManualSettlementLedgerEntries({ query, signal }));
    },
  });

  const orderCandidatesQuery = useQuery({
    queryKey: [
      "manual-settlement-orders",
      ledgerEntryId,
      view,
      debouncedQ,
      currentCursor ?? null,
    ],
    enabled: open && mode === "pick-order" && Boolean(ledgerEntryId),
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      result(
        api.listManualSettlementOrders({
          query: {
            ledger_entry_id: ledgerEntryId!,
            view,
            limit: 20,
            ...(debouncedQ ? { q: debouncedQ } : {}),
            ...(currentCursor ? { cursor: currentCursor } : {}),
          },
          signal,
        }),
      ),
  });

  const activeQuery = mode === "pick-ledger" ? ledgerCandidatesQuery : orderCandidatesQuery;
  const isPlaceholder = activeQuery.isPlaceholderData;
  const ledgerRows: readonly ManualSettlementLedgerCandidate[] =
    ledgerCandidatesQuery.data?.data ?? [];
  const orderRows: readonly ManualSettlementOrderCandidate[] =
    orderCandidatesQuery.data?.data ?? [];
  const selectedInCurrentRows =
    !isPlaceholder &&
    Boolean(selectedId) &&
    (mode === "pick-ledger"
      ? ledgerRows.some((r) => r.ledger_entry.ledger_entry_id === selectedId)
      : orderRows.some((r) => r.order.order_id === selectedId));
  const nextCursor =
    mode === "pick-ledger"
      ? (ledgerCandidatesQuery.data?.page.next_cursor ?? null)
      : (orderCandidatesQuery.data?.page.next_cursor ?? null);

  const handleConfirm = async () => {
    const resolvedOrderId = orderId ?? selectedId;
    const resolvedLedgerId = ledgerEntryId ?? selectedId;
    if (!resolvedOrderId || !resolvedLedgerId) return;

    setSubmitting(true);
    setSubmitError(null);
    try {
      const opId = getOpKey({
        order_id: resolvedOrderId,
        ledger_entry_id: resolvedLedgerId,
        reason: reason.trim() || null,
      });
      await submitManualSettlement(siteId, {
        financial_operation_id: opId,
        order_id: resolvedOrderId,
        ledger_entry_id: resolvedLedgerId,
        reason: reason.trim() || null,
      });
      toast.add({ title: "人工关联收款已完成", type: "success" });
      getOpKey.reset();
      await refreshOperationalData();
      onSettled?.();
      onOpenChange(false);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "人工关联失败，请核对后重试。");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !submitting && onOpenChange(next)}
      onOpenChangeComplete={(next) => {
        if (!next) resetDialogState();
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader className="min-w-0 pr-8">
          <DialogTitle className="leading-snug">
            {mode === "pick-ledger" ? "选择收款流水并人工确认" : "选择订单并人工关联"}
          </DialogTitle>
          <DialogDescription>
            {contextHint ?? "核对金额与付款时间后提交关联，系统将同步记录审计日志。"}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <SegmentedControl
              size="sm"
              value={view}
              onChange={setView}
              options={VIEW_OPTIONS}
              ariaLabel="切换候选列表范围"
            />
            <InputGroup className={cn(TOOLBAR_CONTROL_CLS, "w-full sm:w-64")}>
              <InputGroupAddon align="inline-start">
                <SearchIcon aria-hidden="true" />
              </InputGroupAddon>
              <InputGroupInput
                value={q}
                onChange={(e) => setQ(e.target.value)}
                aria-label={mode === "pick-ledger" ? "搜索候选流水" : "搜索候选订单"}
                className="text-base md:text-sm"
                placeholder={mode === "pick-ledger" ? "搜索流水号/备注/付款方…" : "搜索商户单号/商品名…"}
              />
            </InputGroup>
          </div>

          {activeQuery.error ? (
            <ErrorState error={activeQuery.error} onRetry={() => void activeQuery.refetch()} />
          ) : (
          <div className="relative h-60 overflow-y-auto overscroll-contain rounded-lg border bg-muted/20 p-1.5">
            {activeQuery.isFetching && !activeQuery.isPending && (
              <div
                aria-hidden="true"
                className="admin-progress-line pointer-events-none sticky inset-x-0 top-0 z-10 h-[2px]"
              />
            )}
            {activeQuery.isPending ? (
              <div className="flex flex-col gap-2 p-2">
                <Skeleton className="h-12 w-full rounded-md" />
                <Skeleton className="h-12 w-full rounded-md" />
                <Skeleton className="h-12 w-full rounded-md" />
              </div>
            ) : mode === "pick-ledger" ? (
              ledgerRows.length === 0 ? (
                <div className="py-10 text-center text-sm text-muted-foreground">
                  {view === "recommended" ? "暂无推荐流水，可切换到「全部可选」查找。" : "没有可关联的流水记录。"}
                </div>
              ) : (
                <div className="flex flex-col gap-1">
                  {ledgerRows.map((item) => {
                    const entry = item.ledger_entry;
                    const checked = selectedId === entry.ledger_entry_id;
                    return (
                      <Button
                        key={entry.ledger_entry_id}
                        type="button"
                        variant="ghost"
                        aria-pressed={checked}
                        onClick={() => setSelectedId(entry.ledger_entry_id)}
                        className={cn(
                          "h-auto w-full justify-between rounded-md border px-3 py-2.5 text-left font-normal",
                          checked
                            ? "border-foreground bg-background shadow-xs"
                            : "border-transparent hover:bg-background/80",
                        )}
                      >
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-medium tabular-nums">
                              {money(entry.amount_cents)}
                            </span>
                            {item.recommendation?.amount_match && (
                              <Badge variant="success">金额一致</Badge>
                            )}
                            {item.recommendation?.time_window_overlap && (
                              <Badge variant="secondary">时间吻合</Badge>
                            )}
                          </div>
                          <span className="truncate text-xs text-muted-foreground tabular-nums">
                            {dateTime(entry.occurred_at)} ·{" "}
                            {entry.other_account ?? entry.memo ?? shortId(entry.external_event_id)}
                          </span>
                        </div>
                        {checked && <CheckIcon className="shrink-0 text-foreground" aria-hidden="true" />}
                      </Button>
                    );
                  })}
                </div>
              )
            ) : orderRows.length === 0 ? (
              <div className="py-10 text-center text-sm text-muted-foreground">
                {view === "recommended" ? "暂无推荐订单，可切换到「全部可选」查找。" : "没有可关联的订单。"}
              </div>
            ) : (
              <div className="flex flex-col gap-1">
                {orderRows.map((item) => {
                  const order = item.order;
                  const checked = selectedId === order.order_id;
                  return (
                    <Button
                      key={order.order_id}
                      type="button"
                      variant="ghost"
                      aria-pressed={checked}
                      onClick={() => setSelectedId(order.order_id)}
                      className={cn(
                        "h-auto w-full justify-between rounded-md border px-3 py-2.5 text-left font-normal",
                        checked
                          ? "border-foreground bg-background shadow-xs"
                          : "border-transparent hover:bg-background/80",
                      )}
                    >
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate font-mono text-sm font-medium">
                            {order.merchant_order_no}
                          </span>
                          <span className="text-xs text-muted-foreground tabular-nums">
                            {money(order.payable_amount_cents)}
                          </span>
                          {item.recommendation?.amount_match && (
                            <Badge variant="success">金额一致</Badge>
                          )}
                          {item.recommendation?.time_window_overlap && (
                            <Badge variant="secondary">时间吻合</Badge>
                          )}
                        </div>
                        <span className="truncate text-xs text-muted-foreground tabular-nums">
                          {order.product_name} · {dateTime(order.created_at)}
                        </span>
                      </div>
                      {checked && <CheckIcon className="shrink-0 text-foreground" aria-hidden="true" />}
                    </Button>
                  );
                })}
              </div>
            )}
          </div>
          )}

          {!activeQuery.error && (paging.hasPrev || Boolean(nextCursor)) && (
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="tabular-nums">
                第 {paging.pageIndex} 页 · 本页{" "}
                {mode === "pick-ledger" ? ledgerRows.length : orderRows.length} 条
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={!paging.hasPrev || activeQuery.isFetching}
                  onClick={paging.goPrev}
                >
                  <ChevronLeftIcon data-icon="inline-start" aria-hidden="true" />
                  上一页
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={!nextCursor || activeQuery.isFetching}
                  onClick={() => paging.goNext(nextCursor)}
                >
                  下一页
                  <ChevronRightIcon data-icon="inline-end" aria-hidden="true" />
                </Button>
              </div>
            </div>
          )}

          <Field>
            <FieldLabel htmlFor={reasonId}>备注说明（可选）</FieldLabel>
            <Textarea
              id={reasonId}
              rows={2}
              maxLength={512}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="例如：买家过期后补转，已核对支付宝账单尾号…"
              disabled={submitting}
            />
          </Field>

          {submitError && <ErrorState error={new Error(submitError)} title="关联失败" />}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button
            type="button"
            disabled={!selectedInCurrentRows || submitting}
            onClick={() => void handleConfirm()}
          >
            {submitting ? (
              <Spinner data-icon="inline-start" aria-hidden="true" />
            ) : (
              <Link2Icon data-icon="inline-start" aria-hidden="true" />
            )}
            确认关联
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
