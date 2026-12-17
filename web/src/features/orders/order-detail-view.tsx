import { useEffect, useMemo, useState } from "react";
import { ORDER_ORIGIN_LABEL } from "../../../../src/shared/order-origin";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { DetailLink } from "@/components/detail-navigation";
import {
  AlertTriangleIcon,
  ChevronRightIcon,
  BanIcon,
  Code2Icon,
  ExternalLinkIcon,
  EyeIcon,
  EyeOffIcon,
  Link2Icon,
  MoreHorizontalIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SendIcon,
  TagIcon,
} from "lucide-react";
import { cn } from "cn";
import {
  ApiError,
  refreshOperationalData,
  type AdminOrderDetail,
  type OrderWebhookDeliveryDetail,
} from "@/api/client";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyText } from "@/components/copy-text";
import {
  MetaRow,
  MobileBackLink,
  safeUrlOrigin,
  SectionBlock,
  StepProgressBar,
} from "@/components/detail-layout";
import { Disclosure } from "@/components/disclosure";
import { ErrorState } from "@/components/error-state";
import { JsonDialog } from "@/components/json-dialog";
import { ManualSettlementDialog } from "@/components/manual-settlement-dialog";
import { StatusPill } from "@/components/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonBusyContent } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@/components/ui/field";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { useAuth } from "@/context/auth";
import { useWorkspace } from "@/context/workspace";
import {
  compactTimelineTime,
  money,
  preciseDateTime,
  signedMoneyDelta,
} from "@/lib/format";
import { useOperationKey } from "@/lib/idempotency";
import {
  CHECKOUT_STATUS_META,
  EXCEPTION_TYPE_LABEL,
  MATCH_EVIDENCE_LABEL,
  MATCH_STATUS_META,
  ORDER_EVENT_LABEL,
  ORDER_NOTIFICATION_META,
  orderPrimaryStatus,
  PAYMENT_BASIS_LABEL,
  REFUND_STATUS_META,
  WEBHOOK_FORMAT_LABEL,
  WEBHOOK_STATUS_META,
  webhookErrorLabel,
  webhookEventLabel,
} from "@/lib/labels";
import { scopedPath } from "@/lib/scope";
import { canRedeliverWebhook } from "@/lib/webhook-actions";
import {
  closeOrder,
  fetchOrderDeliveries,
  fetchOrderDetail,
  ignoreAllWorkItems,
  orderCheckoutRedirectUrl,
  redeliverWebhook,
  restoreWorkItem,
  retryWebhook,
  setOrderRefundMark,
  submitReverseMatch,
} from "@/lib/site-api";

import { orderAmount } from "./order-amount";

function formatElapsedDelta(baseIso: string, targetIso: string): string | null {
  const baseMs = Date.parse(baseIso);
  const targetMs = Date.parse(targetIso);
  if (!Number.isFinite(baseMs) || !Number.isFinite(targetMs)) return null;
  const diffSec = Math.floor(targetMs / 1000) - Math.floor(baseMs / 1000);
  if (diffSec <= 0) return null;
  if (diffSec < 60) return `+${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins < 60) return secs > 0 ? `+${mins}m ${String(secs).padStart(2, "0")}s` : `+${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hrs < 24) return remMins > 0 ? `+${hrs}h ${remMins}m` : `+${hrs}h`;
  const days = Math.floor(hrs / 24);
  return `+${days}d`;
}

function OrderNumberRow({ label, value }: { label: string; value: string }) {
  return (
    <MetaRow
      label={label}
      wrap
      value={
        <CopyText
          subtle
          wrap
          label={label}
          value={value}
          className="text-right! leading-5 [&>span]:text-balance"
        />
      }
    />
  );
}

export function OrderDetailView({
  orderId,
  siteId = null,
  mode = "page",
  backTo,
}: {
  orderId: string;
  siteId?: string | null;
  mode?: "sheet" | "page";
  backTo?: string;
}) {
  const { demoReadOnly } = useAuth();
  const { siteName, settings } = useWorkspace();
  const systemName = settings?.display.system_name?.trim() || "PerPay";
  const getOpKey = useOperationKey();

  const [closeOpen, setCloseOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [manualOrder, setManualOrder] = useState<AdminOrderDetail | null>(null);
  const [reverseMatchId, setReverseMatchId] = useState<string | null>(null);
  const [reversing, setReversing] = useState(false);
  const [refundTarget, setRefundTarget] = useState<{
    orderId: string;
    orderVersion: number;
    markVersion: number;
    match: AdminOrderDetail["reconciliation"]["matches"][number];
  } | null>(null);
  const [refundMarked, setRefundMarked] = useState(false);
  const [refundNote, setRefundNote] = useState("");
  const [refundSaving, setRefundSaving] = useState(false);
  const [redeliverId, setRedeliverId] = useState<string | null>(null);
  const [redelivering, setRedelivering] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [reminderBusyId, setReminderBusyId] = useState<string | null>(null);
  const [jsonOpen, setJsonOpen] = useState(false);
  const [noteExpanded, setNoteExpanded] = useState(false);

  useEffect(() => {
    setCloseOpen(false);
    setManualOrder(null);
    setReverseMatchId(null);
    setRefundTarget(null);
    setRedeliverId(null);
    setJsonOpen(false);
    setNoteExpanded(false);
    getOpKey.reset();
  }, [orderId, getOpKey]);

  const detailQuery = useQuery({
    queryKey: ["order-detail", siteId ?? "all", orderId],
    placeholderData: mode === "sheet" ? keepPreviousData : undefined,
    queryFn: ({ signal }) => fetchOrderDetail(siteId, orderId, signal),
  });

  const deliveriesQuery = useQuery({
    queryKey: ["order-deliveries", siteId ?? "all", orderId],
    placeholderData: mode === "sheet" ? keepPreviousData : undefined,
    queryFn: ({ signal }) => fetchOrderDeliveries(siteId, orderId, signal),
  });

  const order: AdminOrderDetail | undefined = detailQuery.data?.data;
  const deliveries: readonly OrderWebhookDeliveryDetail[] = deliveriesQuery.data?.data ?? [];

  const eventsDesc = useMemo(
    () => (order ? [...order.events].reverse() : []),
    [order],
  );

  if (detailQuery.isPending) {
    if (mode === "page") {
      return (
        <div className="flex flex-col gap-6">
          {backTo && <MobileBackLink to={backTo} label="返回订单" />}
          <div className="flex flex-col gap-2">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-10 w-48" />
            <Skeleton className="h-4 w-64" />
          </div>
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_336px]">
            <div className="flex flex-col gap-6">
              <Skeleton className="h-36 w-full rounded-xl" />
              <Skeleton className="h-36 w-full rounded-xl" />
            </div>
            <Skeleton className="h-72 w-full rounded-xl" />
          </div>
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-40 w-full rounded-xl" />
        <Skeleton className="h-32 w-full rounded-xl" />
      </div>
    );
  }

  if (detailQuery.error || !order) {
    if (detailQuery.error instanceof ApiError && detailQuery.error.status === 404) {
      return (
        <div className="flex flex-col items-start gap-3">
          <p className="font-medium">订单不存在</p>
          <Button variant="outline" nativeButton={false} render={<Link to={backTo ?? scopedPath("/orders", siteId)} />}>
            返回订单
          </Button>
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-4">
        {mode === "page" && backTo && <MobileBackLink to={backTo} label="返回订单" />}
        <ErrorState
          error={detailQuery.error ?? new Error("找不到该订单。")}
          onRetry={() => void detailQuery.refetch()}
        />
      </div>
    );
  }

  const staleOrder = detailQuery.isPlaceholderData || order.order_id !== orderId;
  const staleDeliveries =
    staleOrder ||
    deliveriesQuery.isPlaceholderData ||
    deliveries.some((item) => item.event.order_id !== orderId);
  const primaryStatus = orderPrimaryStatus(order.payment.status, order.checkout.status);
  const paymentLabel = order.payment.status === "CONFIRMED" ? "已收款" : primaryStatus.label;
  const checkoutLabel = order.checkout.status === "OPEN" && order.payment.status !== "UNPAID"
    ? "已停止收款"
    : CHECKOUT_STATUS_META[order.checkout.status].label;
  const isLivePending = order.payment.status === "UNPAID" && order.checkout.status === "OPEN";
  const isTerminalUnpaid = order.payment.status === "UNPAID" && !isLivePending;
  const isTerminal = order.payment.status === "CONFIRMED" || isTerminalUnpaid;
  const canClose = !staleOrder && isLivePending;
  const canRefundMark =
    !staleOrder &&
    (order.refund_mark.marked ||
      ((order.payment.status === "CONFIRMED" || order.payment.status === "DISPUTED") &&
        (order.payment.received_amount_cents ?? 0) > 0));
  const canManualSettle = !staleOrder && order.payment.status !== "CONFIRMED" &&
    !order.refund_mark.marked && order.refund.status === "NONE";
  const openExceptions = order.reconciliation.exceptions.filter((e) => e.status === "OPEN");
  const hasOffset = order.payable_amount_cents !== order.requested_amount_cents;
  const offsetDelta = order.payable_amount_cents - order.requested_amount_cents;
  const { headline, received, variance } = orderAmount(order);
  const showAmountBreakdown = hasOffset || variance !== null;
  const resolvedSiteName = order.site_name ?? siteName(order.api_client_id);
  const checkoutUrl = orderCheckoutRedirectUrl(siteId, order.order_id);

  const activeMatches = order.reconciliation.matches.filter((m) => m.status === "SETTLED");
  const reverseTarget = activeMatches.find((match) => match.payment_match_id === reverseMatchId);
  const reversedMatches = order.reconciliation.matches.filter((m) => m.status !== "SETTLED");

  const confirmedEv = eventsDesc.find((e) => e.event_type === "PAYMENT_CONFIRMED");
  const refundMatch = order.reconciliation.matches.find(
    (match) => match.payment_match_id === confirmedEv?.details.payment_match_id,
  );
  const refundChanged = refundTarget !== null && (
    refundTarget.orderId !== order.order_id ||
    refundTarget.orderVersion !== order.version ||
    refundTarget.markVersion !== order.refund_mark.version ||
    refundTarget.match.payment_match_id !== refundMatch?.payment_match_id
  );
  const endedEv = eventsDesc.find(
    (e) => e.event_type === "CHECKOUT_CLOSED" || e.event_type === "CHECKOUT_EXPIRED",
  );
  const paymentEvent = order.payment.status === "DISPUTED"
    ? eventsDesc.find((event) => event.event_type === "PAYMENT_DISPUTED")
    : confirmedEv;
  const notification = order.latest_notification;
  const eventLabel = notification && {
    PAYMENT_CONFIRMED: "收款通知",
    PAYMENT_DISPUTED: "争议通知",
    REFUND_UPDATED: "退款通知",
  }[notification.event_type];

  // 3-step hairline lifecycle bar: 下单 → 收款 → 通知
  const paymentStepState =
    order.payment.status === "CONFIRMED"
      ? "done"
      : order.payment.status === "DISPUTED"
        ? "error"
        : isLivePending
          ? "active"
          : "idle";
  const notifyStepState = !order.notification.notify_url
    ? "skipped"
    : !notification
      ? "idle"
      : notification.status === "ACKNOWLEDGED"
        ? "done"
        : notification.status === "DEAD_LETTER"
          ? "error"
          : "active";
  const notifyStepLabel = !order.notification.notify_url
    ? "未配置回调"
    : notification
      ? `${eventLabel}${ORDER_NOTIFICATION_META[notification.status].label}`
      : "尚无通知事件";

  const lifecycleSteps = [
    {
      label: "已下单",
      meta: compactTimelineTime(order.created_at, order.created_at),
      state: "done" as const,
    },
    {
      label: paymentLabel,
      meta: paymentEvent
        ? compactTimelineTime(paymentEvent.occurred_at, order.created_at)
        : endedEv
          ? compactTimelineTime(endedEv.occurred_at, order.created_at)
          : undefined,
      state: paymentStepState,
    },
    {
      label: notifyStepLabel,
      meta: notification?.completed_at
        ? compactTimelineTime(notification.completed_at, order.created_at)
        : undefined,
      state: notifyStepState,
    },
  ] as const;

  const handleClose = async (reason: string) => {
    if (staleOrder) return;
    const targetOrderId = order.order_id;
    setClosing(true);
    try {
      const opId = getOpKey({ kind: "close", orderId: targetOrderId, reason });
      await closeOrder(siteId, targetOrderId, {
        operation_id: opId,
        ...(reason ? { reason } : {}),
      });
      toast.add({ title: "收银台已关闭", type: "success" });
      setCloseOpen(false);
      getOpKey.reset();
      await refreshOperationalData();
    } catch (err) {
      toast.add({
        title: "关闭失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setClosing(false);
    }
  };

  const handleReverse = async (reason: string) => {
    if (staleOrder || !reverseMatchId) return;
    setReversing(true);
    try {
      const opId = getOpKey({ kind: "reverse", reverseMatchId, reason });
      await submitReverseMatch(siteId, reverseMatchId, {
        financial_operation_id: opId,
        reason,
      });
      toast.add({ title: "已撤销收款关联", type: "success" });
      setReverseMatchId(null);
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

  const openRefundDialog = () => {
    if (!refundMatch || staleOrder) return;
    setRefundTarget({
      orderId: order.order_id,
      orderVersion: order.version,
      markVersion: order.refund_mark.version,
      match: refundMatch,
    });
    // Opening from "标记已退款" on an unmarked order defaults the switch ON so saving actually marks it.
    setRefundMarked(order.refund_mark.marked || true);
    setRefundNote(order.refund_mark.note ?? "");
  };

  const handleSaveRefundMark = async () => {
    if (staleOrder || !refundTarget || refundChanged) return;
    const payload = {
      version: refundTarget.markVersion,
      order_version: refundTarget.orderVersion,
      payment_match_id: refundTarget.match.payment_match_id,
      marked: refundMarked,
      ...(refundNote.trim() ? { note: refundNote.trim() } : {}),
    };
    setRefundSaving(true);
    try {
      await setOrderRefundMark(siteId, refundTarget.orderId, {
        operation_id: getOpKey({ kind: "refund-mark", orderId: refundTarget.orderId, ...payload }),
        ...payload,
      });
      toast.add({ title: refundMarked ? "已标记为已退款" : "已取消退款标记", type: "success" });
      setRefundTarget(null);
      getOpKey.reset();
      await refreshOperationalData();
    } catch (err) {
      if (err instanceof ApiError && err.code === "refund_mark_version_conflict") {
        void detailQuery.refetch();
      }
      toast.add({
        title: "更新退款标记失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setRefundSaving(false);
    }
  };

  const handleRetry = async (deliveryId: string) => {
    if (staleDeliveries) return;
    setRetryingId(deliveryId);
    try {
      await retryWebhook(siteId, deliveryId);
      toast.add({ title: "已安排立即重试通知", type: "success" });
      await refreshOperationalData();
    } catch (err) {
      toast.add({
        title: "重试失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setRetryingId(null);
    }
  };

  const redeliveryTarget = deliveries.find((item) => item.delivery.delivery_id === redeliverId);
  const canConfirmRedelivery = !staleDeliveries && !!redeliveryTarget &&
    canRedeliverWebhook(redeliveryTarget, redeliveryTarget.delivery.status);
  const handleRedeliver = async (reason: string) => {
    if (!canConfirmRedelivery || !redeliverId) return;
    setRedelivering(true);
    try {
      const opId = getOpKey({ kind: "redeliver", redeliverId, reason });
      await redeliverWebhook(siteId, redeliverId, { redelivery_id: opId, reason });
      toast.add({ title: "已创建补发通知任务", type: "success" });
      setRedeliverId(null);
      getOpKey.reset();
      await refreshOperationalData();
    } catch (err) {
      toast.add({
        title: "补发失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setRedelivering(false);
    }
  };

  const highlightManualSettle =
    order.payment.status === "DISPUTED" || (isTerminalUnpaid && openExceptions.length > 0);
  const collapseManualSettleOnTiny =
    canManualSettle && !demoReadOnly && !highlightManualSettle && !isTerminal;
  const collapseCheckoutOnTiny =
    !isTerminal && canManualSettle && !demoReadOnly && highlightManualSettle;

  const actionControls = (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {canManualSettle && !demoReadOnly && (
        <Button
          variant={highlightManualSettle ? "default" : "secondary"}
          size="sm"
          className={cn(collapseManualSettleOnTiny && "max-[24rem]:hidden")}
          onClick={() => setManualOrder(order)}
        >
          <Link2Icon data-icon="inline-start" aria-hidden="true" />
          {order.payment.status === "DISPUTED" ? "重新核对收款" : "人工确认收款"}
        </Button>
      )}
      {!isTerminal && (
        <Button
          variant="ghost"
          size="sm"
          className={cn(
            "text-muted-foreground hover:text-foreground",
            collapseCheckoutOnTiny && "max-[24rem]:hidden",
          )}
          render={<a href={checkoutUrl} target="_blank" rel="noopener noreferrer" />}
          nativeButton={false}
        >
          <ExternalLinkIcon data-icon="inline-start" aria-hidden="true" />
          打开收银台
        </Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button type="button" variant="outline" size="icon-sm" aria-label="更多操作" />
          }
        >
          <MoreHorizontalIcon aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          <DropdownMenuGroup>
            {isTerminal && (
              <DropdownMenuItem
                render={<a href={checkoutUrl} target="_blank" rel="noopener noreferrer" />}
              >
                <ExternalLinkIcon aria-hidden="true" />
                预览收银台页
              </DropdownMenuItem>
            )}
            {collapseCheckoutOnTiny && (
              <DropdownMenuItem
                className="min-[24rem]:hidden"
                render={<a href={checkoutUrl} target="_blank" rel="noopener noreferrer" />}
              >
                <ExternalLinkIcon aria-hidden="true" />
                打开收银台
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onClick={() => setJsonOpen(true)}>
              <Code2Icon aria-hidden="true" />
              查看原始数据
            </DropdownMenuItem>
          </DropdownMenuGroup>
          {collapseManualSettleOnTiny && (
            <>
              <DropdownMenuSeparator className="min-[24rem]:hidden" />
              <DropdownMenuGroup className="min-[24rem]:hidden">
                <DropdownMenuItem onClick={() => setManualOrder(order)}>
                  <Link2Icon aria-hidden="true" />
                  人工确认收款
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </>
          )}
          {canRefundMark && refundMatch && !demoReadOnly && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem onClick={openRefundDialog}>
                  <TagIcon aria-hidden="true" />
                  {order.refund_mark.marked ? "编辑退款标记" : "标记已退款"}
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </>
          )}
          {canClose && !demoReadOnly && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem variant="destructive" onClick={() => setCloseOpen(true)}>
                  <BanIcon aria-hidden="true" />
                  关闭收银台
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );

  const renderMatchTile = (match: AdminOrderDetail["reconciliation"]["matches"][number]) => {
    const showAmount = match.ledger_entry.amount_cents !== order.payable_amount_cents;
    const ledgerTo = siteId
      ? scopedPath(
          `/reconciliation/ledger/${encodeURIComponent(match.ledger_entry_id)}?order_id=${encodeURIComponent(order.order_id)}`,
          siteId,
        )
      : `/ledger/${encodeURIComponent(match.ledger_entry_id)}`;
    return (
      <div
        key={match.payment_match_id}
        className="flex flex-col justify-between gap-2.5 rounded-lg border bg-card p-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <StatusPill
              label={MATCH_STATUS_META[match.status]?.label ?? match.status}
              tone={MATCH_STATUS_META[match.status]?.tone ?? "muted"}
              size="xs"
            />
            <span className="text-xs text-muted-foreground">
              {MATCH_EVIDENCE_LABEL[match.evidence_type] ?? match.evidence_type}
            </span>
          </div>
          {showAmount && (
            <span className="text-sm font-semibold tabular-nums">
              {money(match.ledger_entry.amount_cents)}
            </span>
          )}
        </div>
        <div className="flex flex-col gap-0.5 text-xs text-muted-foreground">
          <span className="tabular-nums">入账 {preciseDateTime(match.ledger_entry.occurred_at)}</span>
          {match.ledger_entry.other_account && (
            <span className="truncate text-foreground/85">{match.ledger_entry.other_account}</span>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/75 pt-2">
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="xs"
              className="-ml-2 text-muted-foreground hover:text-foreground"
              render={
                <DetailLink
                  returnLabel="返回匹配"
                  to={scopedPath(
                    `/reconciliation/matches/${encodeURIComponent(match.payment_match_id)}`,
                    siteId,
                  )}
                />
              }
              nativeButton={false}
            >
              匹配详情
            </Button>
            <Button
              variant="ghost"
              size="xs"
              className="text-muted-foreground hover:text-foreground"
              render={<DetailLink returnLabel="返回流水" to={ledgerTo} />}
              nativeButton={false}
            >
              流水
            </Button>
          </div>
          {match.status === "SETTLED" && !demoReadOnly && !staleOrder && (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="text-muted-foreground hover:text-foreground"
                    aria-label="凭证更多操作"
                  />
                }
              >
                <MoreHorizontalIcon aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-36">
                <DropdownMenuGroup>
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() => {
                      if (!staleOrder) setReverseMatchId(match.payment_match_id);
                    }}
                  >
                    <RotateCcwIcon aria-hidden="true" />
                    撤销收款关联
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
    );
  };

  const handleToggleExceptionReminder = async (exceptionId: string, currentlyIgnored: boolean) => {
    if (staleOrder) return;
    setReminderBusyId(exceptionId);
    try {
      const opId = getOpKey({ exceptionId, ignore: !currentlyIgnored });
      if (currentlyIgnored) {
        await restoreWorkItem(siteId, "FINANCIAL_EXCEPTION", exceptionId, opId);
        toast.add({ title: "已恢复异常提醒", type: "success" });
      } else {
        await ignoreAllWorkItems(siteId, {
          operation_id: opId,
          type: "FINANCIAL_EXCEPTION",
          resource_id: exceptionId,
        });
        toast.add({ title: "已忽略此异常提醒", type: "success" });
      }
      getOpKey.reset();
      await refreshOperationalData();
    } catch (err) {
      toast.add({
        title: "更新提醒状态失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setReminderBusyId(null);
    }
  };

  const disputeGuidance = (() => {
    if (order.payment.status !== "DISPUTED") return null;
    const reversedOnly = activeMatches.length === 0 && reversedMatches.length > 0;
    if (order.refund_mark.marked) {
      return reversedOnly
        ? "收款关联已撤销，已标记线下退款。核实后可忽略提醒，记录仍会保留。"
        : "已标记线下退款。核实后可忽略提醒，记录仍会保留。";
    }
    return reversedOnly
      ? "收款关联已撤销。请核对付款人、凭证和金额，再确认收款或标记已退款。"
      : "请核对付款人、凭证和实收金额，再确认收款或标记已退款。";
  })();

  const disputeBanner = (order.payment.status === "DISPUTED" || openExceptions.length > 0) && (
    <Alert variant="destructive">
      <AlertTriangleIcon aria-hidden="true" />
      <AlertTitle>
        {order.payment.status === "DISPUTED"
          ? "该订单存在收款争议"
          : `存在 ${openExceptions.length} 条待处理异常`}
      </AlertTitle>
      <AlertDescription className="flex flex-col gap-2">
        {disputeGuidance && <p className="text-xs leading-relaxed">{disputeGuidance}</p>}
        {openExceptions.map((ex) => {
          const canToggleReminder =
            !staleOrder &&
            !demoReadOnly &&
            (ex.reminder_ignored ||
              (ex.exception_type !== "UNMATCHED_DEBIT" &&
                ex.exception_type !== "UNLINKED_REFUND"));
          const busy = reminderBusyId === ex.exception_id;
          return (
            <div
              key={ex.exception_id}
              className="flex flex-wrap items-center justify-between gap-2 border-t border-current/15 pt-1.5 first:border-t-0 first:pt-0"
            >
              <span className="inline-flex items-center gap-1.5 text-xs font-medium">
                <span>{EXCEPTION_TYPE_LABEL[ex.exception_type] ?? ex.exception_type}</span>
                {ex.reminder_ignored && (
                  <Badge variant="outline" className="h-4 border-current/30 px-1 text-[10px] text-inherit">
                    已忽略提醒
                  </Badge>
                )}
              </span>
              <div className="flex items-center gap-2">
                {canToggleReminder && (
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    disabled={reminderBusyId !== null}
                    className="h-auto p-0 text-inherit underline opacity-85 hover:opacity-100"
                    onClick={() =>
                      void handleToggleExceptionReminder(ex.exception_id, ex.reminder_ignored)
                    }
                  >
                    {busy ? (
                      <Spinner data-icon="inline-start" aria-hidden="true" />
                    ) : ex.reminder_ignored ? (
                      <EyeIcon data-icon="inline-start" aria-hidden="true" />
                    ) : (
                      <EyeOffIcon data-icon="inline-start" aria-hidden="true" />
                    )}
                    {ex.reminder_ignored ? "恢复提醒" : "忽略提醒"}
                  </Button>
                )}
                <Button
                  variant="link"
                  size="xs"
                  className="h-auto p-0 text-inherit underline"
                  render={
                    <DetailLink
                      returnLabel="返回异常"
                      to={scopedPath(
                        `/reconciliation/exceptions/${encodeURIComponent(ex.exception_id)}`,
                        siteId,
                      )}
                    />
                  }
                  nativeButton={false}
                >
                  去处理
                  <ChevronRightIcon data-icon="inline-end" aria-hidden="true" />
                </Button>
              </div>
            </div>
          );
        })}
      </AlertDescription>
    </Alert>
  );

  const matchSection = (
    <SectionBlock
      title="收款凭证"
      description={
        order.payment.status === "CONFIRMED"
          ? `确认方式：${PAYMENT_BASIS_LABEL[order.payment.basis] ?? order.payment.basis}`
          : undefined
      }
    >
      {activeMatches.length === 0 ? (
        <div className="rounded-lg border border-dashed px-4 py-6 text-center text-xs text-muted-foreground">
          {reversedMatches.length > 0 ? "原收款关联已撤销。" : "暂未关联支付宝收款流水。"}
        </div>
      ) : (
        <div
          className={cn(
            "grid grid-cols-1 gap-3",
            mode === "page" && activeMatches.length > 1 && "sm:grid-cols-2",
          )}
        >
          {activeMatches.map(renderMatchTile)}
        </div>
      )}
      {reversedMatches.length > 0 && (
        <Disclosure label={`已撤销关联（${reversedMatches.length}）`}>
          <div className="grid grid-cols-1 gap-2.5">{reversedMatches.map(renderMatchTile)}</div>
        </Disclosure>
      )}
    </SectionBlock>
  );

  const notificationsSection = (
    <SectionBlock
      title="回调通知"
      description={order.notification.notify_url ?? undefined}
    >
      {deliveriesQuery.isPending ? (
        <Skeleton className="h-16 w-full rounded-xl" />
      ) : deliveriesQuery.error ? (
        <ErrorState
          error={deliveriesQuery.error}
          onRetry={() => void deliveriesQuery.refetch()}
        />
      ) : deliveries.length === 0 ? (
        <div className="rounded-lg border border-dashed px-4 py-6 text-center text-xs text-muted-foreground">
          {notification?.status === "UNMATERIALIZED"
            ? `${eventLabel}已记录，未生成投递批次。`
            : !order.notification.notify_url ? "未配置回调地址。" : "暂无回调投递记录。"}
        </div>
      ) : (
        <div className="divide-y divide-border/70 overflow-hidden rounded-lg border bg-card">
          {deliveries.map((item) => {
            const d = item.delivery;
            const meta = WEBHOOK_STATUS_META[d.status] ?? {
              label: d.status,
              tone: "muted" as const,
            };
            const canRetry =
              !staleDeliveries &&
              item.is_latest &&
              !item.redelivery_blocked_reason &&
              d.status === "RETRY_WAIT";
            const canRedeliver = !staleDeliveries && canRedeliverWebhook(item, d.status);
            const lastHttp =
              [...item.attempts].reverse().find((a) => a.outcome !== "STARTED")?.http_status ??
              item.attempts.at(-1)?.http_status ??
              null;
            return (
              <div key={d.delivery_id} className="flex flex-col gap-2 px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusPill
                      spec={meta}
                      size="xs"
                      pulse={d.status === "PENDING" || d.status === "LEASED"}
                    />
                    <span className="text-[13px] font-medium text-foreground">
                      {webhookEventLabel(item.event.event_type)}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {WEBHOOK_FORMAT_LABEL[item.target.format] ?? item.target.format}
                    </span>
                    {lastHttp !== null && (
                      <Badge
                        variant="outline"
                        className={cn(
                          "h-5 font-mono text-[10.5px] tabular-nums",
                          lastHttp >= 200 && lastHttp < 300
                            ? "border-success-foreground/25 text-success-foreground"
                            : "border-danger-foreground/25 text-danger-foreground",
                        )}
                      >
                        HTTP {lastHttp}
                      </Badge>
                    )}
                    {!item.is_latest && (
                      <span className="rounded bg-muted px-1 py-0.5 text-[10.5px] text-muted-foreground">
                        旧批次
                      </span>
                    )}
                    {item.redelivery_blocked_reason === "payment_confirmation_revoked" && (
                      <span
                        className="rounded bg-warning/25 px-1.5 py-0.5 text-[10.5px] text-warning-foreground"
                        title="收款确认已撤销，不能重试或补发"
                      >
                        确认已撤销
                      </span>
                    )}
                  </div>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    第 {d.attempt_count} 次
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="min-w-0 truncate tabular-nums">
                    {d.acknowledged_at ? (
                      `送达于 ${preciseDateTime(d.acknowledged_at)}`
                    ) : d.last_error_code ? (
                      <span className="text-danger-foreground" title={d.last_error_code}>
                        {webhookErrorLabel(d.last_error_code)}
                      </span>
                    ) : (
                      `创建于 ${preciseDateTime(d.created_at)}`
                    )}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="ghost"
                      size="xs"
                      render={
                        <DetailLink
                          returnLabel="返回通知"
                          to={scopedPath(
                            `/notifications/${encodeURIComponent(d.delivery_id)}`,
                            siteId,
                          )}
                        />
                      }
                      nativeButton={false}
                    >
                      详情
                    </Button>
                    {canRetry && !demoReadOnly && (
                      <Button
                        variant="outline"
                        size="xs"
                        disabled={retryingId === d.delivery_id}
                        onClick={() => void handleRetry(d.delivery_id)}
                      >
                        {retryingId === d.delivery_id ? (
                          <Spinner data-icon="inline-start" aria-hidden="true" />
                        ) : (
                          <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
                        )}
                        重试
                      </Button>
                    )}
                    {canRedeliver && !demoReadOnly && (
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => {
                          if (!staleDeliveries) setRedeliverId(d.delivery_id);
                        }}
                      >
                        <SendIcon data-icon="inline-start" aria-hidden="true" />
                        补发
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </SectionBlock>
  );

  const timelineSection = (
    <SectionBlock title="状态时间线">
      {eventsDesc.length === 0 ? (
        <p className="text-xs text-muted-foreground">暂无事件记录。</p>
      ) : (
        <div className="rounded-lg border bg-card px-4 py-3.5">
          <ol className="flex flex-col">
            {eventsDesc.map((ev, index) => {
              const expiredAfterPayment = ev.event_type === "CHECKOUT_EXPIRED" &&
                order.payment.status === "CONFIRMED" && confirmedEv &&
                Date.parse(confirmedEv.occurred_at) <= Date.parse(ev.occurred_at);
              const delta = formatElapsedDelta(order.created_at, ev.occurred_at);
              return (
                <li key={ev.event_id} className="flex items-stretch gap-3">
                  <div className="flex flex-col items-center pt-1.5">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "size-2 shrink-0 rounded-full",
                        index === 0 && !expiredAfterPayment ? "bg-foreground" : "bg-border",
                      )}
                    />
                    {index < eventsDesc.length - 1 && (
                      <span aria-hidden="true" className="my-1 w-px flex-1 bg-border/80" />
                    )}
                  </div>
                  <div
                    className={cn(
                      "flex min-w-0 flex-1 items-baseline justify-between gap-2 text-[13px]",
                      index < eventsDesc.length - 1 ? "pb-3.5" : "pb-0.5",
                    )}
                  >
                    <span
                      className={cn(
                        expiredAfterPayment ? "text-muted-foreground" : index === 0 ? "font-medium text-foreground" : "text-foreground/80",
                      )}
                    >
                      {expiredAfterPayment ? "付款入口到期" : ORDER_EVENT_LABEL[ev.event_type] ?? ev.event_type}
                    </span>
                    <span
                      title={preciseDateTime(ev.occurred_at)}
                      className="flex shrink-0 items-baseline gap-2 text-xs text-muted-foreground tabular-nums"
                    >
                      {delta && <span className="font-mono text-[11px]">{delta}</span>}
                      <span>{compactTimelineTime(ev.occurred_at, order.created_at)}</span>
                    </span>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </SectionBlock>
  );

  const checkoutEndLabel =
    order.checkout.status === "CLOSED"
      ? "关闭时间"
      : order.checkout.status === "EXPIRED"
        ? "过期时间"
        : "结束时间";

  const primaryTimestamp = paymentEvent
    ? {
        field: "payment" as const,
        label: paymentEvent.event_type === "PAYMENT_DISPUTED" ? "争议时间" : "确认时间",
        value: preciseDateTime(paymentEvent.occurred_at),
      }
    : order.checkout.closed_at
      ? {
          field: "closed_at" as const,
          label: checkoutEndLabel,
          value: preciseDateTime(order.checkout.closed_at),
        }
      : {
          field: "expires_at" as const,
          label: "计划到期时间",
          value: preciseDateTime(order.checkout.expires_at),
        };

  const inspectorCard = (
    <div className="flex flex-col gap-4 rounded-lg border bg-card p-4 sm:p-5">
      <StepProgressBar steps={lifecycleSteps} ariaLabel="订单生命周期进度" />

      {showAmountBreakdown && (
        <>
          <Separator className="bg-border/70" />
          <div className="flex flex-col gap-1">
            {hasOffset && (
              <>
                <MetaRow label="原始金额" value={money(order.requested_amount_cents)} tabular />
                <MetaRow label="调价金额" value={signedMoneyDelta(offsetDelta)} tabular />
              </>
            )}
            <MetaRow label="应付金额" value={money(order.payable_amount_cents)} tabular />
            {received != null && <MetaRow label="实收金额" value={money(received)} tabular />}
            {variance && (
              <MetaRow
                label="收款差额"
                value={<span className="font-medium text-warning-foreground">{variance}</span>}
                tabular
              />
            )}
          </div>
        </>
      )}

      <Separator className="bg-border/70" />
      <div className="flex flex-col">
        {mode === "sheet" && (
          <>
            <OrderNumberRow label="商户单号" value={order.merchant_order_no} />
            <MetaRow label="所属网站" value={resolvedSiteName} />
          </>
        )}
        <MetaRow
          label="收款账号"
          value={order.alipay_account_name ?? order.alipay_account_id ?? "—"}
        />
        <MetaRow label={primaryTimestamp.label} value={primaryTimestamp.value} tabular />
        {order.order_origin === "UNATTRIBUTED" && (
          <MetaRow label="订单来源" value="历史订单，仅后台可查" />
        )}
        {order.note && (() => {
          const isLongNote = order.note.length > 120 || order.note.split("\n").length > 3;
          return (
            <MetaRow
              label="订单备注"
              multiline
              value={
                isLongNote ? (
                  <div className="flex flex-col items-end gap-1">
                    <span className={cn(!noteExpanded && "line-clamp-3")}>{order.note}</span>
                    <Button
                      type="button"
                      variant="link"
                      size="xs"
                      className="h-auto p-0 text-xs text-muted-foreground hover:text-foreground"
                      onClick={() => setNoteExpanded((v) => !v)}
                    >
                      {noteExpanded ? "收起" : "展开全部"}
                    </Button>
                  </div>
                ) : (
                  order.note
                )
              }
            />
          );
        })()}
      </div>

      {(order.refund_mark.marked || order.refund_mark_history.length > 0) && (
        <>
          <Separator className="bg-border/70" />
          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-foreground">人工退款标记</span>
            <MetaRow label="当前状态" value={order.refund_mark.marked ? "已线下退款" : "未标记"} />
            {order.refund_mark.note && (
              <MetaRow label="备注" value={order.refund_mark.note} multiline />
            )}
            {order.refund_mark_history.length > 1 && (
              <Disclosure label={`变更记录（${order.refund_mark_history.length}）`}>
                <div className="flex flex-col gap-1.5 text-xs text-muted-foreground">
                  {order.refund_mark_history.map((h) => (
                    <div key={h.operation_id} className="flex items-start justify-between gap-2">
                      <span className="min-w-0 wrap-anywhere">
                        {h.marked ? "标记已退款" : "取消标记"}
                        {h.note ? ` · ${h.note}` : ""}
                      </span>
                      <span className="shrink-0 tabular-nums">
                        {preciseDateTime(h.updated_at)}
                      </span>
                    </div>
                  ))}
                </div>
              </Disclosure>
            )}
          </div>
        </>
      )}

      <Disclosure label="更多时间与编号">
        <div className="flex flex-col">
          {order.order_origin !== "UNATTRIBUTED" && (
            <MetaRow label="订单来源" value={ORDER_ORIGIN_LABEL[order.order_origin]} />
          )}
          <MetaRow label="收银台状态" value={checkoutLabel} />
          <MetaRow label="创建时间" value={preciseDateTime(order.created_at)} tabular />
          {primaryTimestamp.field !== "expires_at" && (
            <MetaRow label="计划到期时间" value={preciseDateTime(order.checkout.expires_at)} tabular />
          )}
          {order.checkout.closed_at && primaryTimestamp.field !== "closed_at" && (
            <MetaRow label={checkoutEndLabel} value={preciseDateTime(order.checkout.closed_at)} tabular />
          )}
          <OrderNumberRow label="系统订单号" value={order.order_id} />
        </div>
      </Disclosure>
    </div>
  );

  return (
    <>
      {mode === "page" ? (
        <div className="flex flex-col gap-6">
          <header className="flex flex-col gap-3 border-b border-border/75 pb-5">
            {backTo && <MobileBackLink to={backTo} label="返回订单" />}
            <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
              <div className="flex min-w-0 flex-col gap-1.5">
                <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                  <span>订单</span>
                  <span
                    aria-hidden="true"
                    className="inline-block size-0.5 shrink-0 rounded-full bg-muted-foreground/55"
                  />
                  <span className="min-w-0 wrap-anywhere">{resolvedSiteName}</span>
                  <span
                    aria-hidden="true"
                    className="inline-block size-0.5 shrink-0 rounded-full bg-muted-foreground/55"
                  />
                  <span>{preciseDateTime(order.created_at)}</span>
                </p>
                <div className="flex flex-wrap items-center gap-2.5">
                  <h1 className="text-3xl leading-none font-semibold tracking-[-0.03em] text-foreground tabular-nums md:text-[34px]">
                    {headline}
                  </h1>
                  <StatusPill spec={primaryStatus} pulse={isLivePending} />
                  {order.refund_mark.marked && <Badge variant="outline">已退</Badge>}
                  {order.refund.status !== "NONE" && (
                    <StatusPill spec={REFUND_STATUS_META[order.refund.status]} size="xs" />
                  )}
                </div>
                <div className="flex min-w-0 flex-col items-start gap-1 pt-0.5 text-sm text-muted-foreground sm:flex-row sm:flex-wrap sm:items-center sm:gap-2">
                  <span className="min-w-0 font-medium text-foreground/90 wrap-break-word">
                    {order.product_name}
                  </span>
                  <span
                    aria-hidden="true"
                    className="hidden size-0.5 shrink-0 rounded-full bg-muted-foreground/55 sm:inline-block"
                  />
                  <CopyText subtle wrap value={order.merchant_order_no} label="商户单号" className="[&>span]:text-balance" />
                </div>
              </div>
              {actionControls}
            </div>
          </header>

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_336px] xl:gap-8">
            <div className="flex min-w-0 flex-col gap-6">
              {disputeBanner}
              {matchSection}
              {notificationsSection}
              {timelineSection}
            </div>
            <aside className="order-first flex min-w-0 flex-col gap-4 self-start xl:sticky xl:top-[calc(var(--header-height)+1rem)] xl:order-none">
              {inspectorCard}
            </aside>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/75 pb-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-2xl font-semibold tracking-[-0.03em] text-foreground tabular-nums">
                {headline}
              </span>
              <StatusPill spec={primaryStatus} size="xs" pulse={isLivePending} />
              {order.refund_mark.marked && (
                <Badge variant="outline" className="h-5 text-xs">
                  已退
                </Badge>
              )}
              {order.refund.status !== "NONE" && (
                <StatusPill spec={REFUND_STATUS_META[order.refund.status]} size="xs" />
              )}
            </div>
            {actionControls}
          </div>
          {disputeBanner}
          {inspectorCard}
          {matchSection}
          {notificationsSection}
          {timelineSection}
        </div>
      )}

      <ConfirmDialog
        open={closeOpen && !staleOrder}
        onOpenChange={setCloseOpen}
        title="关闭收银台"
        description={`关闭订单 ${order.merchant_order_no} 的收银台后，买家将看不到付款码。若已转账，请到「待处理」核对收款。`}
        confirmLabel="确认关闭"
        destructive
        pending={closing}
        reasonLabel="关闭原因"
        reasonPlaceholder="例如：买家取消下单"
        onConfirm={handleClose}
      />

      <ConfirmDialog
        open={!!reverseTarget && !staleOrder}
        onOpenChange={(open) => !open && setReverseMatchId(null)}
        title="撤销收款关联"
        description="订单将转为「有争议」，流水解除关联。原收款通知不能再重试或补发。"
        summary={reverseTarget && (
          <>
            <span>{resolvedSiteName} · 入账 {money(reverseTarget.ledger_entry.amount_cents)}</span>
            <span className="font-mono text-xs">{order.merchant_order_no}</span>
          </>
        )}
        confirmLabel="确认撤销"
        destructive
        pending={reversing}
        reasonLabel="撤销原因"
        reasonRequired
        reasonPlaceholder="例如：误关联至其他买家同额转账"
        onConfirm={handleReverse}
      />

      <ConfirmDialog
        open={canConfirmRedelivery}
        onOpenChange={(open) => !open && setRedeliverId(null)}
        title="补发回调通知"
        description="将向业务网站再次发送这条通知。请先确认商户不会重复发货或充值。"
        summary={redeliveryTarget && (
          <>
            <span>{resolvedSiteName} · {webhookEventLabel(redeliveryTarget.event.event_type)}</span>
            <span className="font-mono text-xs">{order.merchant_order_no}</span>
            <span className="text-xs text-muted-foreground">
              目标域名{" "}
              <span className="font-mono text-foreground">
                {redeliveryTarget.target.allowed_origin?.trim() ||
                  safeUrlOrigin(redeliveryTarget.target.target_url) ||
                  "—"}
              </span>
            </span>
          </>
        )}
        confirmLabel="确认补发"
        pending={redelivering}
        reasonLabel="补发原因"
        reasonRequired
        reasonPlaceholder="例如：业务站短暂故障已恢复"
        onConfirm={handleRedeliver}
      />

      <Dialog
        open={refundTarget !== null && refundTarget.orderId === order.order_id && !staleOrder}
        onOpenChange={(open) => { if (!open && !refundSaving) setRefundTarget(null); }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader className="min-w-0 pr-8">
            <DialogTitle className="leading-snug">人工退款标记</DialogTitle>
            <DialogDescription>
              仅记录已在线下完成的退款，{systemName} 不会发起退款或转账。请在支付宝退回资金后再登记。
            </DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void handleSaveRefundMark();
            }}
          >
            {refundTarget && (
              <div className="flex min-w-0 flex-col gap-1 text-sm">
                <span>
                  {refundTarget.match.status === "REVERSED" ? "最近一次已撤销的收款" : "本次收款"}
                  {" · "}{money(refundTarget.match.ledger_entry.amount_cents)}
                </span>
                <span className="text-muted-foreground">{preciseDateTime(refundTarget.match.ledger_entry.occurred_at)}</span>
                <span className="break-all text-muted-foreground">流水号 {refundTarget.match.ledger_entry.external_event_id}</span>
              </div>
            )}
            {refundChanged && (
              <p role="alert" className="text-sm text-destructive">
                订单、收款关联或退款标记已变化，请关闭窗口并重新核对。
              </p>
            )}
            <Field
              orientation="horizontal"
              className="justify-between rounded-lg border border-border/80 bg-muted/35 p-3"
            >
              <FieldLabel htmlFor="refund-mark-switch" className="font-medium">
                标记为已退款
              </FieldLabel>
              <Switch
                id="refund-mark-switch"
                checked={refundMarked}
                onCheckedChange={(v) => setRefundMarked(Boolean(v))}
                disabled={refundSaving}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="refund-mark-note">备注（可选）</FieldLabel>
              <Textarea
                id="refund-mark-note"
                rows={3}
                maxLength={500}
                value={refundNote}
                onChange={(e) => setRefundNote(e.target.value)}
                placeholder="填写支付宝退款单号或说明…"
                disabled={refundSaving}
              />
            </Field>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={refundSaving}
                onClick={() => setRefundTarget(null)}
              >
                取消
              </Button>
              <Button
                type="submit"
                disabled={
                  refundSaving ||
                  refundChanged ||
                  (refundMarked === order.refund_mark.marked &&
                    refundNote.trim() === (order.refund_mark.note ?? "").trim())
                }
              >
                <ButtonBusyContent pending={refundSaving}>保存标记</ButtonBusyContent>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ManualSettlementDialog
        open={manualOrder?.order_id === orderId && !staleOrder}
        onOpenChange={(open) => !open && setManualOrder(null)}
        siteId={siteId}
        source={{ order: manualOrder ?? order }}
      />

      <JsonDialog
        open={jsonOpen}
        onOpenChange={setJsonOpen}
        title="订单原始数据"
        description={order.merchant_order_no}
        value={order}
      />
    </>
  );
}
