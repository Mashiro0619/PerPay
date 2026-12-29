import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, Link2Icon, SearchIcon } from "lucide-react";
import { cn } from "cn";
import {
  api,
  ApiError,
  refreshOperationalData,
  result,
  type AdminLedgerSummary,
  type ManualSettlementLedgerCandidate,
  type ManualSettlementOrderCandidate,
  type ManualSettlementPageInfo,
  type OrderIdentitySummary,
} from "@/api/client";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { SegmentedControl, type SegmentedOption } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { usePagedList } from "@/hooks/use-cursor-pagination";
import { money, preciseDateTime } from "@/lib/format";
import { useOperationKey } from "@/lib/idempotency";
import { submitManualSettlement } from "@/lib/site-api";
import { TOOLBAR_CONTROL_CLS } from "./page-toolbar";
import { ErrorState } from "./error-state";

type View = "recommended" | "all";
const VIEW_OPTIONS: readonly SegmentedOption<View>[] = [
  { value: "recommended", label: "推荐候选" },
  { value: "all", label: "全部可选" },
];

type Order = Pick<OrderIdentitySummary,
  "order_id" | "merchant_order_no" | "site_name" | "api_client_id" |
  "requested_amount_cents" | "payable_amount_cents"
> & { version?: number };
type Ledger = Pick<AdminLedgerSummary,
  "ledger_entry_id" | "external_event_id" | "occurred_at" | "amount_cents" |
  "alipay_account_name" | "alipay_account_id" | "other_account" | "memo" | "provider_order_no"
>;
type Source = { order: Order; relatedLedgerId?: string } | { ledger: Ledger };
type Candidate = ManualSettlementLedgerCandidate | ManualSettlementOrderCandidate;
type Review = { item: Candidate; reason: string; error?: string };

function candidateId(item: Candidate) {
  return "ledger_entry" in item ? item.ledger_entry.ledger_entry_id : item.order.order_id;
}

function LedgerEvidence({ entry }: { entry: Ledger }) {
  const account = entry.alipay_account_name ?? entry.alipay_account_id;
  return (
    <span className="flex min-w-0 flex-col gap-0.5 text-xs tabular-nums wrap-anywhere">
      <span className="flex flex-wrap gap-x-3">
        <span>流水号 {entry.external_event_id}</span>
        {entry.provider_order_no && entry.provider_order_no !== entry.external_event_id && (
          <span>支付宝业务号 {entry.provider_order_no}</span>
        )}
      </span>
      <span className="flex flex-wrap gap-x-3 text-muted-foreground">
        <span>{preciseDateTime(entry.occurred_at)}</span>
        {account && <span>收款 {account}</span>}
        {entry.other_account && <span>付款 {entry.other_account}</span>}
      </span>
      {entry.memo && <span className="text-muted-foreground">备注 {entry.memo}</span>}
    </span>
  );
}

function CandidateButton({ item, checked, disabled, onSelect }: {
  item: Candidate;
  checked: boolean;
  disabled: boolean;
  onSelect: () => void;
}) {
  const facts = item.recommendation;
  const entry = "ledger_entry" in item ? item.ledger_entry : null;
  const order = "order" in item ? item.order : null;
  return (
    <Button
      type="button"
      variant="ghost"
      aria-pressed={checked}
      disabled={disabled || !facts}
      onClick={onSelect}
      className={cn(
        "h-auto w-full justify-between gap-2 px-3 py-2.5 text-left font-normal whitespace-normal",
        checked && "border-foreground bg-background shadow-xs",
      )}
    >
      <span className="flex min-w-0 flex-col gap-1 wrap-anywhere">
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="font-medium tabular-nums">
            {order ? `应付 ${money(order.payable_amount_cents)}` : money(entry?.amount_cents)}
          </span>
          {facts && !facts.amount_match && <Badge variant="warning">金额不同</Badge>}
          {facts && !facts.time_window_overlap && <Badge variant="warning">付款时段外</Badge>}
          {facts?.order_payment_status === "DISPUTED" && <Badge variant="warning">订单有争议</Badge>}
          {Boolean(facts?.previous_refund_order_ids?.length) && <Badge variant="warning">原单有退款登记</Badge>}
          {checked && <CheckIcon data-icon="inline-end" aria-hidden="true" />}
        </span>
        {entry && <LedgerEvidence entry={entry} />}
        {order && (
          <>
            <span className="text-sm">{order.site_name ?? order.api_client_id} · {order.merchant_order_no}</span>
            <span className="text-xs text-muted-foreground">
              {preciseDateTime(order.created_at)} · {order.product_name}
            </span>
          </>
        )}
      </span>
    </Button>
  );
}

export function ManualSettlementDialog({ open, onOpenChange, siteId = null, source }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  siteId?: string | null;
  source: Source;
}) {
  const [submitting, setSubmitting] = useState(false);
  // Keep the outgoing form during the exit animation. Reopening starts a new review
  // even if the previous content is still mounted. The write lock survives both.
  const [visit, setVisit] = useState({ open, id: 0 });
  if (visit.open !== open) setVisit({ open, id: open ? visit.id + 1 : visit.id });
  const target = "order" in source
    ? [siteId, source.order.order_id, source.relatedLedgerId]
    : [siteId, null, source.ledger.ledger_entry_id];
  return (
    <Dialog open={open} onOpenChange={(next) => !submitting && onOpenChange(next)}>
      <DialogContent
        className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden sm:max-w-2xl"
        showCloseButton={!submitting}
      >
        <SettlementForm
          key={JSON.stringify([visit.id, ...target])}
          open={open}
          source={source}
          siteId={siteId}
          submitting={submitting}
          setSubmitting={setSubmitting}
          onClose={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

interface FormProps {
  open: boolean;
  source: Source;
  siteId: string | null;
  submitting: boolean;
  setSubmitting: (value: boolean) => void;
  onClose: () => void;
}

function SettlementForm(props: FormProps) {
  const { open, source, siteId, submitting } = props;
  const fixedOrder = "order" in source ? source.order : null;
  const fixedLedger = "ledger" in source ? source.ledger : null;
  const [relatedId, setRelatedId] = useState("order" in source ? source.relatedLedgerId : undefined);
  const [view, setView] = useState<View>(relatedId ? "all" : "recommended");
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const keyword = relatedId ?? debouncedQ;
  const paging = usePagedList(
    ["manual-settlement", siteId, fixedOrder?.order_id, fixedLedger?.ledger_entry_id],
    { view, limit: 20, ...(keyword ? { q: keyword } : {}) },
  );

  useEffect(() => {
    if (!open || q.trim() === debouncedQ) return;
    const timer = window.setTimeout(() => setDebouncedQ(q.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [open, q, debouncedQ]);

  const candidates = useQuery({
    queryKey: paging.queryKey,
    enabled: open,
    staleTime: 0,
    refetchOnWindowFocus: false,
    queryFn: ({ signal }): Promise<{ data: Candidate[]; page: ManualSettlementPageInfo }> => {
      if ("ledger" in source) {
        const query = { ...paging.params, ledger_entry_id: source.ledger.ledger_entry_id };
        return result(api.listManualSettlementOrders({ query, signal }));
      }
      const query = { ...paging.params, order_id: source.order.order_id };
      return siteId
        ? result(api.siteListManualSettlementLedgerEntries({ path: { clientId: siteId }, query, signal }))
        : result(api.listManualSettlementLedgerEntries({ query, signal }));
    },
  });
  const rows = candidates.data?.data ?? [];
  const nextCursor = candidates.data?.page.next_cursor;
  const waiting = candidates.fetchStatus !== "idle" || q.trim() !== debouncedQ;
  const related = relatedId ? rows.find((item) => candidateId(item) === relatedId) : undefined;
  const visible = relatedId ? (related ? [related] : []) : rows;

  return (
    <ReviewPanel {...props} related={related} rows={rows} available={candidates.isSuccess && !waiting}>
      {(selected, select) => (
        <>
          {relatedId ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium">本次异常流水</span>
              <Button variant="outline" size="sm" disabled={submitting} onClick={() => {
                setRelatedId(undefined);
                select();
              }}>
                改选流水
              </Button>
            </div>
          ) : (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <SegmentedControl
                size="sm"
                value={view}
                onChange={(next) => {
                  setView(next);
                  setDebouncedQ(q.trim());
                  select();
                }}
                disabled={submitting}
                options={VIEW_OPTIONS}
                ariaLabel="切换候选列表范围"
              />
              <InputGroup className={cn(TOOLBAR_CONTROL_CLS, "w-full sm:w-64")}>
                <InputGroupAddon align="inline-start">
                  <SearchIcon aria-hidden="true" />
                </InputGroupAddon>
                <InputGroupInput
                  value={q}
                  maxLength={100}
                  disabled={submitting}
                  onChange={(e) => {
                    setQ(e.target.value);
                    select();
                  }}
                  aria-label={fixedOrder ? "搜索候选流水" : "搜索候选订单"}
                  placeholder={fixedOrder ? "流水号、备注、付款方或金额" : "商户单号、商品名或金额"}
                />
              </InputGroup>
            </div>
          )}

          {candidates.error ? (
            <ErrorState error={candidates.error} onRetry={() => void candidates.refetch()} />
          ) : (
            <div
              key={`${view}:${keyword}:${paging.cursor}`}
              aria-busy={waiting}
              className={cn(
                "flex min-w-0 flex-col gap-1 overflow-y-auto overscroll-contain rounded-lg border bg-muted/20 p-1.5",
                relatedId ? "max-h-44 sm:max-h-48" : "max-h-44 min-h-24 sm:max-h-56 sm:min-h-28",
              )}
            >
              {waiting ? (
                <Skeleton className="h-20 w-full rounded-md" />
              ) : visible.length === 0 ? (
                <Empty>
                  <EmptyDescription>
                    {relatedId
                      ? "这笔流水无法关联。请检查已有收款关联和账本冲突，或改选其他流水。"
                      : view === "recommended"
                        ? "没有金额和时间都匹配的记录，请查看「全部可选」。"
                        : "没有符合条件的记录。"}
                  </EmptyDescription>
                </Empty>
              ) : (
                visible.map((item) => (
                  <CandidateButton
                    key={candidateId(item)}
                    item={item}
                    checked={selected === item}
                    disabled={submitting}
                    onSelect={() => select(item)}
                  />
                ))
              )}
            </div>
          )}

          {!relatedId && !candidates.error && (paging.hasPrev || nextCursor) && (
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="tabular-nums">第 {paging.pageIndex} 页 · {rows.length} 条</span>
              <div className="flex gap-1.5">
                <Button
                  variant="outline"
                  size="xs"
                  disabled={!paging.hasPrev || waiting || submitting}
                  onClick={() => { select(); paging.goPrev(); }}
                >
                  <ChevronLeftIcon data-icon="inline-start" aria-hidden="true" />
                  上一页
                </Button>
                <Button
                  variant="outline"
                  size="xs"
                  disabled={!nextCursor || waiting || submitting}
                  onClick={() => { select(); paging.goNext(nextCursor); }}
                >
                  下一页
                  <ChevronRightIcon data-icon="inline-end" aria-hidden="true" />
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </ReviewPanel>
  );
}

function ReviewPanel({
  open, source, siteId, submitting, setSubmitting, onClose, related, rows, available, children,
}: FormProps & {
  related: Candidate | undefined;
  rows: readonly Candidate[];
  available: boolean;
  children: (selected: Candidate | undefined, select: (item?: Candidate) => void) => ReactNode;
}) {
  const reasonId = useId();
  const getOpKey = useOperationKey();
  const fixedOrder = "order" in source ? source.order : null;
  const fixedLedger = "ledger" in source ? source.ledger : null;
  const [review, setReview] = useState<Review>();
  const selected = review?.item;
  const controls = useMemo(() => children(selected, (item) => {
    if (selected !== item) setReview(item ? { item, reason: "" } : undefined);
  }), [children, selected]);

  useEffect(() => {
    if (related?.recommendation && available && !selected) {
      setReview({ item: related, reason: "" });
    }
  }, [related, available, selected]);

  const facts = selected?.recommendation;
  const order = fixedOrder ?? (selected && "order" in selected ? selected.order : null);
  const ledger = fixedLedger ?? (selected && "ledger_entry" in selected ? selected.ledger_entry : null);
  const delta = order && ledger?.amount_cents != null ? ledger.amount_cents - order.payable_amount_cents : null;
  const previousRefunds = facts?.previous_refund_order_ids ?? [];
  const disputed = facts?.order_payment_status === "DISPUTED";
  const reasonRequired = disputed || previousRefunds.length > 0;
  // Keep the selected response as the submitted snapshot. A query refresh must never replace it.
  const stale = selected && (
    !rows.includes(selected) ||
    (fixedOrder?.version !== undefined && fixedOrder.version !== facts?.order_version)
  );
  const reason = review?.reason.trim() || null;
  const ready = open && available && !submitting && !stale && (!reasonRequired || reason !== null);
  const payload = ready && facts && order && ledger && delta !== null
    ? {
        order_id: order.order_id,
        order_version: facts.order_version,
        ledger_entry_id: ledger.ledger_entry_id,
        ledger_match_count: facts.ledger_match_count,
        previous_refund_order_ids: previousRefunds,
        reason,
      }
    : null;

  const handleConfirm = async (button: HTMLButtonElement) => {
    if (!payload || !review) return;
    setSubmitting(true);
    setReview({ ...review, error: undefined });
    try {
      await submitManualSettlement(siteId, { ...payload, financial_operation_id: getOpKey(payload) });
      toast.add({ title: disputed ? "已重新确认收款" : "已人工确认收款", type: "success" });
      getOpKey.reset();
      // The keyed form may already belong to a different review.
      if (button.isConnected) onClose();
      void refreshOperationalData();
    } catch (err) {
      setReview({ ...review, error: err instanceof Error ? err.message : "人工关联失败，请核对后重试。" });
      if (err instanceof ApiError && err.code === "match_state_conflict") {
        void refreshOperationalData();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <DialogHeader className="min-w-0 shrink-0">
        <DialogTitle>{!fixedOrder ? "选择关联订单" : disputed ? "重新核对收款" : "核对收款流水"}</DialogTitle>
        <DialogDescription className="wrap-anywhere">
          {fixedOrder && (
            <span className="flex flex-wrap gap-x-3">
              <span>{fixedOrder.site_name ?? fixedOrder.api_client_id}</span>
              <span>应付 {money(fixedOrder.payable_amount_cents)}</span>
              <span>商户单号 {fixedOrder.merchant_order_no}</span>
            </span>
          )}
          {fixedLedger && (
            <>
              实收 {money(fixedLedger.amount_cents)}
              <LedgerEvidence entry={fixedLedger} />
            </>
          )}
        </DialogDescription>
      </DialogHeader>

      <FieldGroup className="min-h-0 flex-1 gap-3 overflow-y-auto overscroll-contain pr-0.5">
        {controls}
        {stale ? (
          <Alert variant="warning" role="alert">
            <AlertDescription>订单或流水已变化，请关闭弹窗并重新核对。</AlertDescription>
          </Alert>
        ) : facts && order && ledger && delta !== null && (
          <Alert variant={delta || !facts.time_window_overlap || reasonRequired ? "warning" : "default"} aria-live="polite">
            <AlertTitle className="grid grid-cols-2 gap-x-3 gap-y-1 tabular-nums wrap-anywhere sm:grid-cols-4">
              <span>原价 {money(order.requested_amount_cents)}</span>
              <span>应付 {money(order.payable_amount_cents)}</span>
              <span>实收 {money(ledger.amount_cents)}</span>
              <span>{delta < 0 ? `少收 ${money(-delta)}` : delta > 0 ? `多收 ${money(delta)}` : "金额一致"}</span>
            </AlertTitle>
            <AlertDescription className="wrap-anywhere">
              {!facts.time_window_overlap && "入账时间与订单付款时段不符。"}
              确认后商户查单将看到已收款，可能立即发货或充值。已配置回调时还会发送通知。
              {disputed && <p>原收款确认已撤销，请说明重新确认的依据。</p>}
              {previousRefunds.length > 0 && (
                <p>原订单已登记线下退款，请核对退款并说明改认理由。原订单号 {previousRefunds.join("、")}</p>
              )}
            </AlertDescription>
          </Alert>
        )}

        {review && facts && !stale && (
          <Field data-disabled={submitting}>
            <FieldLabel htmlFor={reasonId}>{reasonRequired ? "核对理由（必填）" : "备注（可选）"}</FieldLabel>
            <Input
              id={reasonId}
              required={reasonRequired}
              maxLength={512}
              value={review.reason}
              onChange={(e) => setReview({ ...review, reason: e.target.value })}
              placeholder={reasonRequired ? "填写核对依据和确认原因" : "可记录付款凭证和核对结果"}
              disabled={submitting}
            />
          </Field>
        )}
        {review?.error && <ErrorState error={new Error(review.error)} title="关联失败" />}
      </FieldGroup>

      <DialogFooter className="shrink-0">
        <Button variant="outline" disabled={submitting} onClick={onClose}>取消</Button>
        <Button disabled={!payload} onClick={(event) => void handleConfirm(event.currentTarget)}>
          {submitting ? (
            <Spinner data-icon="inline-start" aria-hidden="true" />
          ) : (
            <Link2Icon data-icon="inline-start" aria-hidden="true" />
          )}
          {disputed ? "重新确认收款" : "确认已收款"}
        </Button>
      </DialogFooter>
    </>
  );
}
