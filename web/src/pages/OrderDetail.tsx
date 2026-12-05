import { useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  Clock,
  Code2,
  Copy,
  ExternalLink,
  FileText,
  History,
  Link2,
  MoreHorizontal,
  RefreshCw,
  RotateCcw,
  Send,
  Webhook,
  X,
  XCircle,
} from "lucide-react";
import { useParams } from "react-router";
import {
  queryClient,
  refreshOperationalData,
  result,
  type AdminOrderDetail,
  type FinancialException,
  type PaymentMatchDetail,
} from "@/api/client";
import {
  eventExplanation,
  isHistoricalException,
  notificationErrorName,
} from "@/lib/detail-summary";
import { dateTime, money, preciseDateTime, shortId } from "@/lib/format";
import { label } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { useQuery } from "@/lib/workspace-query";
import { Link, useDetailBack } from "@/navigation";
import { useWorkspace, useWorkspaceApi } from "@/workspace";
import { AccountHoverLink, SiteHoverLink } from "@/components/admin/entity-hover-cards";
import {
  BackLink,
  CopyableText,
  InlineCopyButton,
  PageShell,
} from "@/components/admin/page-shell";
import {
  MobileBottomActionBar,
  MobileHeaderActions,
  MobileHeaderBack,
} from "@/components/site-header";
import {
  DeliveryStatusPill,
  OrderStatusPill,
  StatusPill,
} from "@/components/admin/status-pill";
import { statusLabel } from "@/components/business-status";
import {
  disputeState,
  useIgnoreDisputeReminder,
  useRestoreDisputeReminder,
} from "@/components/detail/disputed-order-actions";
import { useAssociateIncome, useReverseMatch } from "@/components/detail/FinancialActions";
import { deliveryState, useRedelivery } from "@/components/detail/NotificationEvidence";
import { useOrderNotifications } from "@/components/detail/OrderNotificationRecords";
import { CursorPagination } from "@/components/cursor-pagination";
import { toast } from "@/components/ui/toast";
import { useSuccessToast } from "@/components/Feedback";
import { ReasonDialog } from "@/components/ReasonDialog";
import { ErrorNotice, QueryView } from "@/components/request-state";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/ui/code-block";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { RefundMarkStatus, useRefundMark } from "./RefundMark";

const CLOSE_ORDER_QUICK_REASONS = [
  "测试订单手动关闭",
  "买家取消订单",
  "异常挂单释放金额槽位",
] as const;

const LONG_NOTE_THRESHOLD = 220;

const INSET_SURFACE =
  "rounded-lg bg-muted/45 ring-1 ring-foreground/[0.06] dark:bg-background/50 dark:ring-foreground/[0.07]";

function compactDateTime(value: string | null | undefined): string {
  const full = dateTime(value);
  return /^\d{4}\//.test(full) ? full.slice(5) : full;
}

function progressTime(
  value: string | null | undefined,
  baseIso: string,
): string {
  const compact = compactDateTime(value);
  const baseCompact = compactDateTime(baseIso);
  const parts = compact.split(" ");
  const baseParts = baseCompact.split(" ");
  if (parts.length === 2 && baseParts.length === 2 && parts[0] === baseParts[0]) {
    return parts[1] ?? compact;
  }
  return compact;
}

function checkoutWindowLabel(createdAt: string, expiresAt: string): string | null {
  const diffMin = Math.round((Date.parse(expiresAt) - Date.parse(createdAt)) / 60_000);
  if (!Number.isFinite(diffMin) || diffMin <= 0) return null;
  if (diffMin < 60) return `有效窗 ${diffMin} 分钟`;
  const hours = diffMin / 60;
  return Number.isInteger(hours) ? `有效窗 ${hours} 小时` : `有效窗 ${hours.toFixed(1)} 小时`;
}

function urlHost(raw: string | null | undefined): string {
  if (!raw) return "";
  try {
    return new URL(raw).host;
  } catch {
    return raw;
  }
}

function formatEventDelta(currentIso: string, previousIso: string): string | null {
  const deltaSec = Math.round((Date.parse(currentIso) - Date.parse(previousIso)) / 1000);
  if (!Number.isFinite(deltaSec) || deltaSec <= 0) return null;
  if (deltaSec < 60) return `+${deltaSec} 秒`;
  if (deltaSec < 3600) {
    const mins = Math.floor(deltaSec / 60);
    const secs = deltaSec % 60;
    return secs ? `+${mins} 分 ${secs} 秒` : `+${mins} 分`;
  }
  if (deltaSec < 86400) {
    const hours = deltaSec / 3600;
    return Number.isInteger(hours) ? `+${hours} 小时` : `+${hours.toFixed(1)} 小时`;
  }
  const days = Math.floor(deltaSec / 86400);
  const remHours = Math.floor((deltaSec % 86400) / 3600);
  return remHours ? `+${days} 天 ${remHours} 小时` : `+${days} 天`;
}

export function OrderDetail() {
  const api = useWorkspaceApi();
  const { orderId = "" } = useParams();
  const back = useDetailBack("/orders", "返回订单列表");

  const orderQuery = useQuery({
    queryKey: ["order", orderId],
    queryFn: ({ signal }) =>
      result(api.getAdministratorOrder({ path: { orderId }, signal })),
  });

  function refreshAll() {
    void orderQuery.refetch();
    void queryClient.invalidateQueries({
      predicate: (q) =>
        q.queryKey.includes("order-notifications") && q.queryKey.includes(orderId),
    });
  }

  return (
    <PageShell width="xl">
      <MobileHeaderBack back={back} />
      <div className="hidden items-center justify-between gap-3 md:flex">
        <BackLink back={back} />
      </div>
      <QueryView query={orderQuery}>
        {({ data }) => (
          <OrderDetailWorkspace
            key={data.order_id}
            order={data}
            refreshing={orderQuery.isFetching}
            onRefresh={refreshAll}
          />
        )}
      </QueryView>
    </PageShell>
  );
}

export default OrderDetail;

type ProgressStep = {
  label: string;
  meta: string;
  tone: "done" | "warn" | "error" | "muted";
};

function OrderDetailWorkspace({
  order,
  refreshing,
  onRefresh,
}: {
  order: AdminOrderDetail;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const { clientId } = useWorkspace();
  const api = useWorkspaceApi();
  const successToast = useSuccessToast();
  const [closeDialogOpen, setCloseDialogOpen] = useState(false);
  const [jsonOpen, setJsonOpen] = useState(false);
  const [noteExpanded, setNoteExpanded] = useState(false);
  const [reversedOpen, setReversedOpen] = useState(false);
  const closeTriggerRef = useRef<HTMLElement | null>(null);

  const matches = order.reconciliation.matches;
  const activeMatches = matches.filter((m) => m.status === "SETTLED");
  const singleActiveMatch = activeMatches.length === 1 ? activeMatches[0] : undefined;
  const reversedMatches = matches.filter((m) => m.status === "REVERSED");
  const openExceptions = order.reconciliation.exceptions.filter(
    (ex) => !isHistoricalException(ex),
  );

  const unpaid = order.payment.status === "UNPAID";
  const confirmed = order.payment.status === "CONFIRMED";
  const checkoutOpen = order.checkout.status === "OPEN";
  const dispute = order.payment.status === "DISPUTED" ? disputeState(order) : null;
  const unresolvedDispute = Boolean(dispute && !dispute.refunded);
  const canClose = unpaid && checkoutOpen;
  const emphasizeAssociate =
    unresolvedDispute || openExceptions.length > 0 || (unpaid && checkoutOpen);

  const received = order.received_amount_cents;
  const paid = received !== null && received !== undefined && received > 0;
  const hasRefund = order.refund_mark.marked || order.refund.status !== "NONE";
  const heroAmount = money(paid && !dispute ? received : order.payable_amount_cents);
  const offsetCents = order.payable_amount_cents - order.requested_amount_cents;
  const difference = paid ? received - order.payable_amount_cents : 0;
  const windowHint =
    unpaid && checkoutOpen
      ? checkoutWindowLabel(order.created_at, order.checkout.expires_at)
      : null;

  const hasNotifyUrl = Boolean(order.notification.notify_url);
  const notifications = useOrderNotifications(order.order_id, {
    enabled: !unpaid && hasNotifyUrl,
  });
  const redelivery = useRedelivery(notifications.actionable);
  const actionableState = notifications.actionable
    ? deliveryState(notifications.actionable)
    : null;

  const showDeliveryStage = !unpaid;
  const showDeliverySection = !unpaid && hasNotifyUrl;

  const refund = useRefundMark(order);
  const associate = useAssociateIncome({
    orderId: order.order_id,
    orderLabel: order.product_name,
    orderSubtitle: `应付 ${money(order.payable_amount_cents)} · #${order.merchant_order_no}`,
    orderAmountCents: order.payable_amount_cents,
    isDisputed: Boolean(dispute),
    resetKey: order.version,
    ...(dispute ? { actionLabel: "重新核对并确认收款" } : {}),
  });

  const checkoutUrl =
    "/api/admin/v1" +
    (clientId ? `/sites/${encodeURIComponent(clientId)}` : "") +
    `/orders/${encodeURIComponent(order.order_id)}/checkout`;
  const checkoutLabel = unpaid && checkoutOpen ? "打开收银台" : "查看收银台";

  const confirmedEvent = order.events.findLast(
    (e) => e.event_type === "PAYMENT_CONFIRMED",
  );
  const pageOneLatestDeliveryRef = useRef<
    ReturnType<typeof useOrderNotifications>["deliveries"][number] | null
  >(null);
  if (notifications.pagination.page === 1 && notifications.query.isSuccess) {
    pageOneLatestDeliveryRef.current = notifications.deliveries[0] ?? null;
  }
  const latestDelivery =
    notifications.pagination.page === 1
      ? (notifications.deliveries[0] ?? null)
      : pageOneLatestDeliveryRef.current;
  const deliveryFormat =
    latestDelivery?.target.format ?? notifications.deliveries[0]?.target.format;
  const webhookMethod =
    deliveryFormat === "EPAY_V1" || deliveryFormat === "EPAY_V2"
      ? "GET"
      : deliveryFormat === "NATIVE_JSON_V1"
        ? "POST"
        : null;
  const noteText = order.note?.trim() ?? "";
  const isLongNote =
    noteText.length > LONG_NOTE_THRESHOLD || noteText.split(/\r?\n/).length > 4;
  const orderedEvents = order.events.toSorted((a, b) => b.sequence - a.sequence);

  const rawJson = useMemo(
    () => (jsonOpen ? JSON.stringify(order, null, 2) : ""),
    [jsonOpen, order],
  );

  const hasRefundHistory =
    order.refund_mark.marked || order.refund_mark_history.length > 0;

  function copyWithToast(value: string, message: string) {
    if (!navigator.clipboard?.writeText) {
      toast.add({
        title: "复制失败，请选中文本手动复制",
        type: "error",
        timeout: 4000,
      });
      return;
    }
    void navigator.clipboard
      .writeText(value)
      .then(() => {
        successToast(message);
      })
      .catch(() => {
        toast.add({
          title: "复制失败，请选中文本手动复制",
          type: "error",
          timeout: 4000,
        });
      });
  }

  const showAssociateAction = unpaid || unresolvedDispute;
  const showRetryAction = Boolean(
    !unpaid &&
      !unresolvedDispute &&
      notifications.actionable &&
      actionableState?.retryable,
  );
  const showMobileBottomBar = showAssociateAction || showRetryAction;
  const showMobileCheckoutInBar = unpaid && checkoutOpen;

  const progressSteps = buildProgressSteps({
    order,
    confirmedAt: confirmedEvent?.occurred_at ?? null,
    latestDelivery,
    showDeliveryStage,
    notificationsPending: showDeliverySection && notifications.query.isPending,
    disputeMuted: Boolean(dispute && (dispute.allDismissed || dispute.refunded)),
    disputeAllDismissed: Boolean(dispute?.allDismissed),
  });

  function renderMoreMenu(includeCheckoutLink: boolean) {
    const hasDeadLetterResend = Boolean(
      actionableState?.resendable &&
        notifications.actionable?.delivery.status === "DEAD_LETTER",
    );
    const hasTopGroup =
      includeCheckoutLink || Boolean(refund.action) || hasDeadLetterResend;

    return (
      <DropdownMenuContent align="end" className="w-52">
        {hasTopGroup && (
          <>
            <DropdownMenuGroup>
              {includeCheckoutLink && (
                <DropdownMenuItem
                  render={
                    <a
                      href={checkoutUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    />
                  }
                >
                  <ExternalLink aria-hidden="true" />
                  {checkoutLabel}
                </DropdownMenuItem>
              )}
              {refund.action && (
                <DropdownMenuItem onClick={() => refund.action?.onSelect?.(null)}>
                  <RotateCcw aria-hidden="true" />
                  {refund.action.label}
                </DropdownMenuItem>
              )}
              {hasDeadLetterResend && (
                <DropdownMenuItem
                  disabled={redelivery.sent}
                  onClick={(e) => redelivery.open(e.currentTarget)}
                >
                  <Send aria-hidden="true" />
                  重新发送死信回调
                </DropdownMenuItem>
              )}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
          </>
        )}

        <DropdownMenuGroup>
          <DropdownMenuItem
            onClick={() => copyWithToast(order.merchant_order_no, "已复制商户订单号")}
          >
            <Copy aria-hidden="true" />
            复制商户订单号
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => copyWithToast(order.order_id, "已复制内部订单号")}
          >
            <Copy aria-hidden="true" />
            复制内部订单号
          </DropdownMenuItem>
        </DropdownMenuGroup>

        {canClose && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem
                variant="destructive"
                onClick={(e) => {
                  closeTriggerRef.current = e.currentTarget;
                  setCloseDialogOpen(true);
                }}
              >
                <XCircle aria-hidden="true" />
                关闭订单收银台
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </>
        )}
      </DropdownMenuContent>
    );
  }

  const showFocusedAlert = Boolean(
    dispute ||
      openExceptions.length > 0 ||
      (showRetryAction && notifications.actionable),
  );
  const reconciliationSubtitle = singleActiveMatch
    ? `${singleActiveMatch.evidence_type === "MANUAL" ? "人工核定关联" : "系统自动匹配"} · 支付宝入账凭证`
    : activeMatches.length > 1
      ? `共 ${activeMatches.length} 笔已结算入账流水`
      : unresolvedDispute
        ? "原收款关联已撤销，请核实付款人后重新确认"
        : dispute
          ? "争议订单保留历史对账记录"
          : checkoutOpen
            ? "自动查账持续监听中，买家付款后数秒内确认"
            : "收银台已结束，尚未关联入账流水";
  const reconciliationIconTone: SectionIconTone =
    activeMatches.length > 0
      ? "success"
      : unresolvedDispute
        ? "error"
        : checkoutOpen
          ? "warn"
          : "neutral";
  const reconciliationIcon =
    activeMatches.length > 0 ? (
      <CheckCircle2 className="size-4" aria-hidden="true" />
    ) : unresolvedDispute ? (
      <AlertTriangle className="size-4" aria-hidden="true" />
    ) : checkoutOpen ? (
      <Clock className="size-4" aria-hidden="true" />
    ) : (
      <XCircle className="size-4" aria-hidden="true" />
    );

  const deliveryCountLabel =
    notifications.count !== undefined && notifications.count > 0
      ? `共 ${notifications.count} 条`
      : null;

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <MobileHeaderActions>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="刷新"
          title="刷新"
          disabled={refreshing}
          onClick={onRefresh}
        >
          <RefreshCw aria-hidden="true" className={cn(refreshing && "animate-spin")} />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="更多订单操作"
              />
            }
          >
            <MoreHorizontal aria-hidden="true" />
          </DropdownMenuTrigger>
          {renderMoreMenu(!showMobileCheckoutInBar)}
        </DropdownMenu>
      </MobileHeaderActions>

      {showMobileBottomBar && (
        <MobileBottomActionBar aria-label="订单主要操作">
          {showAssociateAction && (
            <Button
              type="button"
              variant={emphasizeAssociate ? "default" : "outline"}
              className="min-h-10 min-w-0 flex-1"
              disabled={associate.action.disabled}
              onClick={(e) => {
                if ("onSelect" in associate.action && associate.action.onSelect) {
                  associate.action.onSelect(e.currentTarget);
                }
              }}
            >
              <Link2 data-icon="inline-start" aria-hidden="true" />
              <span className="truncate">{associate.action.label}</span>
            </Button>
          )}
          {showRetryAction && notifications.actionable && (
            <Button
              type="button"
              className="min-h-10 min-w-0 flex-1"
              disabled={notifications.retry.isPending(
                notifications.actionable.delivery.delivery_id,
              )}
              onClick={() => {
                const t = notifications.actionable;
                if (t) {
                  notifications.retry.run(t.delivery.delivery_id, t.event.order_id);
                }
              }}
            >
              <Send data-icon="inline-start" aria-hidden="true" />
              <span className="truncate">立即重试通知</span>
            </Button>
          )}
          {showMobileCheckoutInBar && (
            <a
              href={checkoutUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonVariants({
                variant: "outline",
                className: "min-h-10 shrink-0",
              })}
            >
              收银台
              <ExternalLink data-icon="inline-end" aria-hidden="true" />
            </a>
          )}
        </MobileBottomActionBar>
      )}

      {/* Executive Stripe/Vercel Header (aligned with NotificationDetail & Overview) */}
      <header className="flex min-w-0 flex-col gap-3 md:flex-row md:items-end md:justify-between md:gap-8">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
            <span>交易订单</span>
            <span
              aria-hidden="true"
              className="inline-block size-0.5 rounded-full bg-muted-foreground/60"
            />
            <span>创建于 {dateTime(order.created_at)}</span>
            {windowHint && (
              <>
                <span
                  aria-hidden="true"
                  className="inline-block size-0.5 rounded-full bg-muted-foreground/60"
                />
                <span>{windowHint}</span>
              </>
            )}
          </p>

          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <h1 className="text-[2rem] leading-none font-semibold tracking-tight text-foreground tabular-nums sm:text-[2.25rem]">
              {heroAmount}
            </h1>
            <OrderStatusPill
              paymentStatus={order.payment.status}
              checkoutStatus={order.checkout.status}
              refundMarked={order.refund_mark.marked}
            />
            {paid && difference !== 0 && (
              <StatusPill tone="warning">
                {dispute ? "原记" : "实收"}
                {difference > 0 ? "多收" : "少收"} {money(Math.abs(difference))}
              </StatusPill>
            )}
          </div>

          <p className="max-w-3xl text-sm leading-snug wrap-break-word text-foreground/85 sm:text-[15px]">
            {order.product_name}
          </p>
        </div>

        <div
          data-page-header-actions=""
          className="hidden shrink-0 flex-wrap items-center gap-2 md:flex"
        >
          {showAssociateAction && (
            <Button
              type="button"
              variant={emphasizeAssociate ? "default" : "outline"}
              size="sm"
              disabled={associate.action.disabled}
              onClick={(e) => {
                if ("onSelect" in associate.action && associate.action.onSelect) {
                  associate.action.onSelect(e.currentTarget);
                }
              }}
            >
              <Link2 data-icon="inline-start" aria-hidden="true" />
              {associate.action.label}
            </Button>
          )}

          {showRetryAction && notifications.actionable && (
            <Button
              type="button"
              size="sm"
              disabled={notifications.retry.isPending(
                notifications.actionable.delivery.delivery_id,
              )}
              onClick={() => {
                const t = notifications.actionable;
                if (t) {
                  notifications.retry.run(t.delivery.delivery_id, t.event.order_id);
                }
              }}
            >
              <Send data-icon="inline-start" aria-hidden="true" />
              立即重试通知
            </Button>
          )}

          <a
            href={checkoutUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonVariants({
              variant: "outline",
              size: "sm",
            })}
          >
            {checkoutLabel}
            <ExternalLink data-icon="inline-end" aria-hidden="true" />
          </a>

          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label="刷新"
                  disabled={refreshing}
                  onClick={onRefresh}
                />
              }
            >
              <RefreshCw
                aria-hidden="true"
                className={cn(refreshing && "animate-spin")}
              />
            </TooltipTrigger>
            <TooltipContent>刷新订单状态</TooltipContent>
          </Tooltip>

          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label="更多订单操作"
                />
              }
            >
              <MoreHorizontal aria-hidden="true" />
            </DropdownMenuTrigger>
            {renderMoreMenu(false)}
          </DropdownMenu>
        </div>
      </header>

      {/* Single Unified Diagnostic Alert ONLY when abnormal */}
      {showFocusedAlert && (
        <FocusedOrderAlert
          dispute={dispute}
          hasOnlyReversedMatches={!activeMatches.length && reversedMatches.length > 0}
          openExceptions={openExceptions}
          retryDelivery={
            !dispute && showRetryAction ? notifications.actionable : null
          }
        />
      )}

      {/* Cohesive Two-Column Card Grid (matching PerPay Overview & NotificationDetail) */}
      <div className="grid min-w-0 grid-cols-1 items-start gap-3.5 lg:grid-cols-[minmax(0,1fr)_20.5rem] lg:gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
        {/* Left Main Cards */}
        <div className="order-2 flex min-w-0 flex-col gap-3.5 lg:order-1">
          {/* Card 1: Payment & Reconciliation */}
          <Card className="gap-3.5 p-4 sm:px-5 sm:py-4">
            <section
              aria-labelledby="order-section-reconciliation"
              className="flex min-w-0 flex-col gap-3.5"
            >
              <SectionCardHeader
                id="order-section-reconciliation"
                icon={reconciliationIcon}
                iconTone={reconciliationIconTone}
                title="收款与对账"
                subtitle={reconciliationSubtitle}
                stackActionOnMobile
                action={
                  singleActiveMatch ? (
                    <MatchHeaderActions match={singleActiveMatch} />
                  ) : null
                }
              />

              {activeMatches.length === 0 && reversedMatches.length === 0 ? (
                <div className={cn(INSET_SURFACE, "px-4 py-3.5 text-xs leading-relaxed text-muted-foreground")}>
                  {checkoutOpen
                    ? `买家按 ${money(order.payable_amount_cents)} 完成支付宝转账后，系统会自动核销并更新订单状态；如遇特殊转账，可点击「人工关联收款」处理。`
                    : "该订单不再接收新付款。若后续排查到买家迟付转账，仍可通过「人工关联收款」手工补录核销。"}
                </div>
              ) : (
                <div className="flex min-w-0 flex-col gap-3">
                  {singleActiveMatch ? (
                    <MatchTileGrid match={singleActiveMatch} order={order} />
                  ) : (
                    activeMatches.map((match) => (
                      <MultiMatchPanel
                        key={match.payment_match_id}
                        match={match}
                        order={order}
                      />
                    ))
                  )}

                  {reversedMatches.length > 0 && (
                    <ReversedMatchesDisclosure
                      matches={reversedMatches}
                      order={order}
                      open={reversedOpen}
                      onOpenChange={setReversedOpen}
                    />
                  )}
                </div>
              )}
            </section>
          </Card>

          {/* Card 2: Webhook Deliveries */}
          {showDeliverySection && (
            <Card className="gap-3 p-4 sm:px-5 sm:py-4">
              <section
                aria-labelledby="order-section-webhooks"
                className="flex min-w-0 flex-col gap-3"
              >
                <SectionCardHeader
                  id="order-section-webhooks"
                  icon={<Webhook className="size-4" aria-hidden="true" />}
                  iconTone={showRetryAction ? "warn" : "neutral"}
                  title="回调投递"
                  badge={deliveryCountLabel}
                  subtitle={
                    order.notification.notify_url ? (
                      <CopyableText
                        value={order.notification.notify_url}
                        label="复制回调地址"
                        showValueInTooltip
                        className="-ml-1 max-w-full font-mono text-xs text-muted-foreground"
                      >
                        {webhookMethod ? `${webhookMethod} ` : ""}
                        {urlHost(order.notification.notify_url)}
                      </CopyableText>
                    ) : (
                      "向商户网站推送的签名回调记录"
                    )
                  }
                />

                <ErrorNotice
                  error={notifications.query.error}
                  retry={() => void notifications.query.refetch()}
                />

                {notifications.query.isPending ? (
                  <div className={cn(INSET_SURFACE, "flex flex-col gap-2 px-4 py-3")}>
                    <Skeleton className="h-4 w-36" />
                    <Skeleton className="h-3 w-52" />
                  </div>
                ) : notifications.query.error &&
                  notifications.deliveries.length === 0 ? null : notifications
                    .deliveries.length === 0 ? (
                  <div className={cn(INSET_SURFACE, "px-4 py-3 text-xs text-muted-foreground")}>
                    {notifications.pagination.page > 1
                      ? "此页暂无投递记录"
                      : "暂未生成投递记录，系统正在准备推送签名回调通知"}
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    {notifications.deliveries.map((item) => {
                      const d = item.delivery;
                      const state = deliveryState(item);
                      const busy = notifications.retry.isPending(d.delivery_id);
                      return (
                        <div
                          key={d.delivery_id}
                          className={cn(
                            INSET_SURFACE,
                            "flex flex-col gap-1.5 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3",
                            !item.is_latest && "opacity-75",
                          )}
                        >
                          <div className="flex min-w-0 flex-1 flex-col gap-1">
                            <div className="flex min-w-0 items-center justify-between gap-2">
                              <div className="flex min-w-0 flex-wrap items-center gap-2">
                                <span className="text-[13px] font-medium text-foreground">
                                  {label(item.event.event_type)}
                                </span>
                                <DeliveryStatusPill
                                  status={d.status}
                                  confirmationRevoked={state.confirmationRevoked}
                                />
                                {!item.is_latest && (
                                  <Badge
                                    variant="secondary"
                                    className="h-5 rounded px-1.5 text-[11px] font-normal"
                                  >
                                    已被重发替代
                                  </Badge>
                                )}
                                {d.last_error_code &&
                                  d.status !== "ACKNOWLEDGED" &&
                                  !state.confirmationRevoked && (
                                    <span className="rounded bg-destructive/10 px-1.5 py-0.5 font-mono text-[11px] text-destructive dark:text-red-300">
                                      {notificationErrorName(d.last_error_code)}
                                    </span>
                                  )}
                              </div>
                              <Link
                                to={`/notifications/${encodeURIComponent(d.delivery_id)}`}
                                className={buttonVariants({
                                  variant: "ghost",
                                  size: "xs",
                                  className:
                                    "-mr-1.5 shrink-0 text-muted-foreground hover:text-foreground sm:hidden max-md:min-h-8 max-md:px-2",
                                })}
                              >
                                日志
                                <ArrowUpRight data-icon="inline-end" aria-hidden="true" />
                              </Link>
                            </div>
                            <div className="font-mono text-xs text-muted-foreground tabular-nums">
                              {d.attempt_count === 0
                                ? "尚未尝试"
                                : `第 ${d.attempt_count} 次尝试`}{" "}
                              · {preciseDateTime(d.created_at)}
                            </div>
                          </div>

                          <div
                            className={cn(
                              "shrink-0 items-center gap-1.5 sm:flex",
                              state.retryable ||
                                (state.resendable && d.status === "DEAD_LETTER")
                                ? "flex justify-start pt-0.5 sm:justify-end sm:pt-0"
                                : "hidden",
                            )}
                          >
                            {state.retryable && (
                              <Button
                                type="button"
                                variant="outline"
                                size="xs"
                                className="max-md:min-h-9 max-md:px-3"
                                disabled={busy}
                                onClick={() =>
                                  notifications.retry.run(
                                    d.delivery_id,
                                    item.event.order_id,
                                  )
                                }
                              >
                                {busy && <Spinner data-icon="inline-start" />}
                                重试
                              </Button>
                            )}
                            {state.resendable && d.status === "DEAD_LETTER" && (
                              <OrderDeliveryRedeliverButton item={item} />
                            )}
                            <Link
                              to={`/notifications/${encodeURIComponent(d.delivery_id)}`}
                              className={buttonVariants({
                                variant: "ghost",
                                size: "xs",
                                className:
                                  "hidden text-muted-foreground hover:text-foreground sm:inline-flex",
                              })}
                            >
                              投递日志
                              <ArrowUpRight data-icon="inline-end" aria-hidden="true" />
                            </Link>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {(notifications.pagination.page > 1 ||
                  notifications.query.data?.page.next_cursor) && (
                  <CursorPagination
                    previousLabel={notifications.pagination.previousLabel}
                    page={notifications.pagination.page}
                    count={notifications.deliveries.length}
                    hasNext={Boolean(notifications.query.data?.page.next_cursor)}
                    pending={notifications.query.isFetching}
                    onPrevious={notifications.pagination.previous}
                    onNext={() =>
                      notifications.pagination.next(
                        notifications.query.data?.page.next_cursor ?? null,
                      )
                    }
                  />
                )}
              </section>
            </Card>
          )}

          {/* Card 3: Order Note */}
          {noteText && (
            <Card className="gap-3 p-4 sm:px-5 sm:py-4">
              <section
                aria-labelledby="order-section-note"
                className="flex min-w-0 flex-col gap-2.5"
              >
                <SectionCardHeader
                  id="order-section-note"
                  icon={<FileText className="size-4" aria-hidden="true" />}
                  iconTone="neutral"
                  title="订单备注与说明"
                  badge={isLongNote ? `${noteText.length} 字` : null}
                  action={<InlineCopyButton value={noteText} label="复制订单备注" />}
                />

                <div className={cn(INSET_SURFACE, "px-3.5 py-2.5")}>
                  <p
                    className={cn(
                      "text-[13px] leading-relaxed whitespace-pre-wrap wrap-break-word text-foreground/85",
                      isLongNote && !noteExpanded && "line-clamp-4",
                    )}
                  >
                    {noteText}
                  </p>
                </div>

                {isLongNote && (
                  <div className="flex justify-start">
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      aria-expanded={noteExpanded}
                      onClick={() => setNoteExpanded((prev) => !prev)}
                      className="-ml-2 text-muted-foreground hover:text-foreground max-md:min-h-9"
                    >
                      <ChevronDown
                        data-icon="inline-start"
                        aria-hidden="true"
                        className={cn(
                          "transition-transform duration-(--motion-fast) ease-(--motion-ease-move)",
                          noteExpanded && "rotate-180",
                        )}
                      />
                      {noteExpanded ? "收起备注" : "展开完整备注"}
                    </Button>
                  </div>
                )}
              </section>
            </Card>
          )}

          {/* Card 4: Activity Timeline */}
          <Card className="gap-3 p-4 sm:px-5 sm:py-4">
            <section
              aria-labelledby="order-section-timeline"
              className="flex min-w-0 flex-col gap-3"
            >
              <SectionCardHeader
                id="order-section-timeline"
                icon={<History className="size-4" aria-hidden="true" />}
                iconTone="neutral"
                title="事件时间轴"
                badge={orderedEvents.length > 0 ? `共 ${orderedEvents.length} 条` : null}
              />

              {orderedEvents.length === 0 ? (
                <p className="text-xs text-muted-foreground">暂无事件记录</p>
              ) : (
                <ol className="flex flex-col gap-3">
                  {orderedEvents.map((event, idx) => {
                    const prev = orderedEvents[idx + 1];
                    const deltaLabel = prev
                      ? formatEventDelta(event.occurred_at, prev.occurred_at)
                      : null;
                    const exp = eventExplanation(event);
                    const isConfirmed = event.event_type === "PAYMENT_CONFIRMED";
                    const isDisputed = event.event_type === "PAYMENT_DISPUTED";
                    const isRefund = event.event_type === "REFUND_UPDATED";
                    const isTerminalUnpaid =
                      event.event_type === "CHECKOUT_EXPIRED" ||
                      event.event_type === "CHECKOUT_CLOSED";
                    const isLatest = idx === 0;
                    return (
                      <li
                        key={event.event_id}
                        className="flex min-w-0 items-start justify-between gap-4 px-0.5"
                      >
                        <div className="flex min-w-0 items-start gap-3">
                          <span
                            aria-hidden="true"
                            className={cn(
                              "mt-1.5 size-2 shrink-0 rounded-full ring-[3px]",
                              isConfirmed
                                ? "bg-emerald-500 ring-emerald-500/20"
                                : isDisputed
                                  ? "bg-destructive ring-destructive/20"
                                  : isRefund
                                    ? "bg-amber-500 ring-amber-500/20"
                                    : isTerminalUnpaid
                                      ? "bg-muted-foreground/70 ring-muted-foreground/15"
                                      : isLatest
                                        ? "bg-foreground ring-foreground/15"
                                        : "bg-muted-foreground/50 ring-muted-foreground/15",
                            )}
                          />
                          <div className="flex min-w-0 flex-col gap-0.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={cn(
                                  "text-[13px] leading-snug text-foreground",
                                  isLatest ? "font-medium" : "text-foreground/85",
                                )}
                              >
                                {label(event.event_type)}
                              </span>
                              {deltaLabel && (
                                <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] leading-none text-muted-foreground tabular-nums">
                                  {deltaLabel}
                                </span>
                              )}
                            </div>
                            {exp && (
                              <p className="text-xs leading-relaxed text-muted-foreground">
                                {exp}
                              </p>
                            )}
                          </div>
                        </div>
                        <span className="mt-0.5 shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                          {compactDateTime(event.occurred_at)}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              )}
            </section>
          </Card>
        </div>

        {/* Right Sticky Inspector Cards (2 balanced cards like NotificationDetail) */}
        <aside className="order-1 flex min-w-0 flex-col gap-3.5 lg:sticky lg:top-16 lg:order-2">
          {/* Right Card 1: Progress + Amount Composition */}
          <Card className="gap-3.5 p-4 sm:px-5 sm:py-4">
            <section
              aria-labelledby="order-inspector-amount"
              className="flex flex-col gap-4"
            >
              <div className="flex items-center justify-between gap-2">
                <h2
                  id="order-inspector-amount"
                  className="text-sm font-semibold tracking-tight text-foreground"
                >
                  状态与金额
                </h2>
                <span className="font-mono text-xs text-muted-foreground tabular-nums">
                  {progressSteps.filter((s) => s.tone === "done").length}/{progressSteps.length}
                </span>
              </div>

              {/* Sleek 2/3-segment hairline progress track (zero text arrows, zero wrap) */}
              <div
                aria-label="订单处理进度"
                className={cn(
                  "grid gap-2",
                  progressSteps.length === 3 ? "grid-cols-3" : "grid-cols-2",
                )}
              >
                {progressSteps.map((step, index) => (
                  <div key={`${step.label}-${index}`} className="flex min-w-0 flex-col gap-1.5">
                    <div
                      aria-hidden="true"
                      className={cn(
                        "h-1 w-full rounded-full",
                        step.tone === "done"
                          ? "bg-emerald-500"
                          : step.tone === "warn"
                            ? "bg-amber-500"
                            : step.tone === "error"
                              ? "bg-destructive"
                              : "bg-foreground/12",
                      )}
                    />
                    <span
                      className={cn(
                        "truncate text-xs font-medium",
                        step.tone === "error"
                          ? "text-destructive dark:text-red-300"
                          : step.tone === "warn"
                            ? "text-amber-800 dark:text-amber-400"
                            : step.tone === "done"
                              ? "text-foreground"
                              : "text-muted-foreground",
                      )}
                    >
                      {step.label}
                    </span>
                    <span className="truncate font-mono text-[11px] text-muted-foreground tabular-nums">
                      {step.meta}
                    </span>
                  </div>
                ))}
              </div>

              {/* Recessed Amount Composition */}
              <div className={cn(INSET_SURFACE, "flex flex-col gap-2 px-3.5 py-3 text-xs")}>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-muted-foreground">商品原价</span>
                  <span className="font-medium text-foreground tabular-nums">
                    {money(order.requested_amount_cents)}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-muted-foreground">防撞尾数</span>
                  <span className="text-foreground/85 tabular-nums">
                    {offsetCents === 0
                      ? "无调节"
                      : offsetCents > 0
                        ? `+${money(offsetCents)}`
                        : money(offsetCents)}
                  </span>
                </div>
                {paid && difference !== 0 && (
                  <>
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="text-muted-foreground">买方应付</span>
                      <span className="text-foreground tabular-nums">
                        {money(order.payable_amount_cents)}
                      </span>
                    </div>
                    <div className="flex items-baseline justify-between gap-3 text-amber-800 dark:text-amber-300">
                      <span>与应付差额</span>
                      <span className="font-mono font-medium tabular-nums">
                        {difference > 0 ? "+" : "-"}
                        {money(Math.abs(difference))}
                      </span>
                    </div>
                  </>
                )}
                {dispute ? (
                  <div
                    className={cn(
                      "flex items-baseline justify-between gap-2 pt-0.5",
                      dispute.refunded
                        ? "text-muted-foreground"
                        : "text-destructive dark:text-red-300",
                    )}
                  >
                    <span className="font-medium">
                      {dispute.refunded
                        ? order.refund_mark.marked
                          ? "已标退款"
                          : "已有退款"
                        : "争议核对中"}
                    </span>
                    <span className="font-medium tabular-nums">
                      {paid ? `原记 ${money(received)}` : "待核实"}
                    </span>
                  </div>
                ) : hasRefund ? (
                  <div className="flex items-baseline justify-between gap-2 text-muted-foreground">
                    <span>退款状态</span>
                    <span className="font-medium text-foreground">
                      {order.refund_mark.marked
                        ? "已标退款"
                        : statusLabel(order.refund.status)}
                    </span>
                  </div>
                ) : !paid && !checkoutOpen ? (
                  <div className="flex items-baseline justify-between gap-3 text-muted-foreground">
                    <span>实际入账</span>
                    <span className="font-mono tabular-nums">{money(0)}</span>
                  </div>
                ) : null}
              </div>
            </section>
          </Card>

          {/* Right Card 2: Order Attribution & Technical Snapshot */}
          <Card className="gap-3.5 p-4 sm:px-5 sm:py-4">
            <section
              aria-labelledby="order-inspector-meta"
              className="flex flex-col gap-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <h2
                  id="order-inspector-meta"
                  className="text-sm font-semibold tracking-tight text-foreground"
                >
                  订单信息
                </h2>
                <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                  v{order.version}
                </span>
              </div>

              <dl className="flex flex-col gap-1">
                {!clientId && (
                  <InspectorRow
                    label="所属网站"
                    value={
                      <SiteHoverLink
                        clientId={order.api_client_id}
                        name={order.site_name}
                      />
                    }
                  />
                )}
                <InspectorRow
                  label="收款账号"
                  value={
                    <AccountHoverLink
                      accountId={order.alipay_account_id}
                      name={order.alipay_account_name}
                    />
                  }
                />
                <InspectorRow
                  label="商户单号"
                  value={order.merchant_order_no}
                  title={order.merchant_order_no}
                  mono
                  copyValue={order.merchant_order_no}
                  copyLabel="复制商户订单号"
                />
                <InspectorRow
                  label="内部编号"
                  value={shortId(order.order_id)}
                  title={order.order_id}
                  mono
                  copyValue={order.order_id}
                  copyLabel="复制内部订单号"
                />
                {!showDeliverySection && order.notification.notify_url && (
                  <InspectorRow
                    label="回调地址"
                    value={urlHost(order.notification.notify_url)}
                    title={order.notification.notify_url}
                    mono
                    copyValue={order.notification.notify_url}
                    copyLabel="复制回调地址"
                  />
                )}
                {confirmed ? (
                  <InspectorRow
                    label="确认时间"
                    value={compactDateTime(
                      confirmedEvent?.occurred_at ?? order.updated_at,
                    )}
                    title={dateTime(confirmedEvent?.occurred_at ?? order.updated_at)}
                    tabular
                  />
                ) : dispute ? (
                  confirmedEvent ? (
                    <InspectorRow
                      label="原确认时间"
                      value={compactDateTime(confirmedEvent.occurred_at)}
                      title={dateTime(confirmedEvent.occurred_at)}
                      tabular
                    />
                  ) : (
                    <InspectorRow
                      label="最近更新"
                      value={compactDateTime(order.updated_at)}
                      title={dateTime(order.updated_at)}
                      tabular
                    />
                  )
                ) : order.checkout.status === "CLOSED" && order.checkout.closed_at ? (
                  <InspectorRow
                    label="关闭时间"
                    value={compactDateTime(order.checkout.closed_at)}
                    title={dateTime(order.checkout.closed_at)}
                    tabular
                  />
                ) : (
                  <InspectorRow
                    label="过期时间"
                    value={
                      <span
                        className={cn(
                          checkoutOpen && "text-amber-800 dark:text-amber-400",
                        )}
                      >
                        {compactDateTime(order.checkout.expires_at)}
                      </span>
                    }
                    title={dateTime(order.checkout.expires_at)}
                    tabular
                  />
                )}
              </dl>

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setJsonOpen(true)}
                className="w-full justify-between text-xs font-normal text-muted-foreground hover:text-foreground"
              >
                <span className="inline-flex items-center gap-1.5">
                  <Code2 className="size-3.5" aria-hidden="true" />
                  查看 JSON 快照
                </span>
                <ArrowUpRight className="size-3.5 opacity-60" aria-hidden="true" />
              </Button>
            </section>
          </Card>

          {/* Conditional Right Card 3: Refund Mark History */}
          {hasRefundHistory && (
            <Card className="gap-3 p-4 sm:p-5">
              <section
                aria-labelledby="order-inspector-refund"
                className="flex flex-col gap-2.5"
              >
                <h2
                  id="order-inspector-refund"
                  className="text-sm font-semibold tracking-tight text-foreground"
                >
                  管理员退款备注
                </h2>
                <RefundMarkStatus order={order} />
              </section>
            </Card>
          )}
        </aside>
      </div>

      {/* Technical JSON Snapshot Slide-Over Sheet */}
      <Sheet open={jsonOpen} onOpenChange={setJsonOpen}>
        <SheetContent
          side="right"
          showCloseButton={false}
          className="flex w-full min-w-0 flex-col gap-0 p-0 max-sm:w-full! max-sm:max-w-full! sm:max-w-xl"
        >
          <SheetHeader className="flex-row items-start justify-between gap-3 px-5 pt-4 pb-2">
            <div className="flex min-w-0 flex-col gap-1">
              <SheetTitle>订单技术快照</SheetTitle>
              <SheetDescription className="truncate font-mono text-xs">
                {order.order_id} · v{order.version}
              </SheetDescription>
            </div>
            <SheetClose
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="关闭技术快照"
                />
              }
            >
              <X aria-hidden="true" />
            </SheetClose>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-4 pt-2 pb-4">
            <CodeBlock size="sm" className="min-h-0 flex-1">
              <CodeBlockHeader className="pb-2">
                <CodeBlockTitle className="font-mono text-xs text-muted-foreground">
                  order-{order.merchant_order_no}.json
                </CodeBlockTitle>
                <CodeBlockActions>
                  <CodeBlockCopyButton
                    value={rawJson}
                    label="复制完整 JSON"
                    copiedLabel="已复制 JSON"
                  />
                </CodeBlockActions>
              </CodeBlockHeader>
              <CodeBlockContent className="min-h-0 flex-1" lineNumbers>
                {rawJson}
              </CodeBlockContent>
            </CodeBlock>
          </div>
        </SheetContent>
      </Sheet>

      {/* Action Dialogs */}
      {refund.dialog}
      {associate.dialog}
      {redelivery.dialog}
      {closeDialogOpen && (
        <ReasonDialog
          key={order.order_id}
          intent="destructive"
          finalFocus={() => closeTriggerRef.current}
          title="关闭订单收银台"
          description="关闭后该订单收银台立即失效，并释放占用的应付金额防撞槽位；不会影响已入账收款。"
          action="确认关闭订单"
          reasonRequired={false}
          quickReasons={CLOSE_ORDER_QUICK_REASONS}
          onClose={() => setCloseDialogOpen(false)}
          execute={(reason, operationId, signal) =>
            result(
              api.closeAdministratorOrder({
                path: { orderId: order.order_id },
                body: { operation_id: operationId, ...(reason ? { reason } : {}) },
                signal,
              }),
            )
          }
          onSuccess={() => {
            setCloseDialogOpen(false);
            successToast("订单收银台已关闭");
            void refreshOperationalData();
            void queryClient.invalidateQueries({ queryKey: ["order", order.order_id] });
          }}
        />
      )}
    </div>
  );
}

type SectionIconTone = "success" | "warn" | "error" | "neutral";

function SectionCardHeader({
  id,
  icon,
  iconTone = "neutral",
  title,
  badge,
  subtitle,
  action,
  stackActionOnMobile = false,
}: {
  id: string;
  icon: ReactNode;
  iconTone?: SectionIconTone;
  title: string;
  badge?: string | null;
  subtitle?: ReactNode;
  action?: ReactNode;
  stackActionOnMobile?: boolean;
}) {
  const hasSubtitle = Boolean(subtitle);
  return (
    <div
      className={cn(
        "flex min-w-0 justify-between gap-x-3 gap-y-2.5",
        stackActionOnMobile
          ? "flex-col sm:flex-row sm:items-start"
          : hasSubtitle
            ? "flex-wrap items-start"
            : "items-center",
      )}
    >
      <div
        className={cn(
          "flex min-w-0 flex-1 gap-2.5",
          hasSubtitle ? "items-start" : "items-center",
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            "flex size-8 shrink-0 items-center justify-center rounded-lg ring-1",
            iconTone === "success"
              ? "bg-emerald-500/10 text-emerald-700 ring-emerald-500/20 dark:text-emerald-400"
              : iconTone === "warn"
                ? "bg-amber-500/10 text-amber-800 ring-amber-500/20 dark:text-amber-400"
                : iconTone === "error"
                  ? "bg-destructive/10 text-destructive ring-destructive/20 dark:text-red-300"
                  : "bg-muted/70 text-muted-foreground ring-foreground/[0.06]",
          )}
        >
          {icon}
        </span>
        <div
          className={cn(
            "flex min-w-0 flex-1 flex-col gap-0.5",
            hasSubtitle && "pt-0.5",
          )}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h2
              id={id}
              className="text-sm leading-tight font-semibold tracking-tight text-foreground"
            >
              {title}
            </h2>
            {badge && (
              <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] leading-none text-muted-foreground tabular-nums">
                {badge}
              </span>
            )}
          </div>
          {subtitle && (
            <div className="min-w-0 text-xs leading-snug text-muted-foreground">
              {subtitle}
            </div>
          )}
        </div>
      </div>
      {action && (
        <div
          className={cn(
            "flex shrink-0 items-center",
            stackActionOnMobile && "pl-10.5 sm:pl-0",
          )}
        >
          {action}
        </div>
      )}
    </div>
  );
}

function buildProgressSteps({
  order,
  confirmedAt,
  latestDelivery,
  showDeliveryStage,
  notificationsPending,
  disputeMuted,
  disputeAllDismissed,
}: {
  order: AdminOrderDetail;
  confirmedAt: string | null;
  latestDelivery: ReturnType<typeof useOrderNotifications>["deliveries"][number] | null;
  showDeliveryStage: boolean;
  notificationsPending: boolean;
  disputeMuted: boolean;
  disputeAllDismissed: boolean;
}): ProgressStep[] {
  const steps: ProgressStep[] = [
    {
      label: "创建订单",
      meta: progressTime(order.created_at, order.created_at),
      tone: "done",
    },
  ];

  if (order.payment.status === "CONFIRMED") {
    steps.push({
      label: "确认入账",
      meta: confirmedAt ? progressTime(confirmedAt, order.created_at) : "已完成",
      tone: "done",
    });
  } else if (order.payment.status === "DISPUTED") {
    steps.push({
      label: disputeAllDismissed
        ? "已忽略"
        : disputeMuted
          ? "已标退款"
          : "对账争议",
      meta: disputeMuted ? "保留记录" : "待核对",
      tone: disputeMuted ? "muted" : "error",
    });
  } else if (order.checkout.status === "OPEN") {
    steps.push({
      label: "等待扫码",
      meta: `${progressTime(order.checkout.expires_at, order.created_at)} 截止`,
      tone: "warn",
    });
  } else {
    steps.push({
      label: statusLabel(order.checkout.status),
      meta: progressTime(
        order.checkout.closed_at ?? order.checkout.expires_at,
        order.created_at,
      ),
      tone: "muted",
    });
  }

  if (showDeliveryStage) {
    if (!order.notification.notify_url) {
      steps.push({ label: "网站回调", meta: "未配置", tone: "muted" });
    } else if (notificationsPending) {
      steps.push({ label: "网站回调", meta: "读取中…", tone: "muted" });
    } else {
      const latestState = latestDelivery ? deliveryState(latestDelivery) : null;
      const revoked = Boolean(latestState?.confirmationRevoked);
      const deliveryStatus = latestDelivery?.delivery.status as string | undefined;
      const delivered =
        deliveryStatus === "ACKNOWLEDGED" ||
        deliveryStatus === "SUCCEEDED" ||
        deliveryStatus === "DELIVERED";
      const failed =
        !revoked &&
        (deliveryStatus === "DEAD_LETTER" || deliveryStatus === "RETRY_WAIT");

      if (revoked) {
        steps.push({
          label: "网站回调",
          meta: delivered ? "已撤销" : "原单撤销",
          tone: "muted",
        });
      } else if (delivered && latestDelivery) {
        steps.push({
          label: "回调送达",
          meta: progressTime(latestDelivery.delivery.created_at, order.created_at),
          tone: "done",
        });
      } else if (failed && latestDelivery) {
        steps.push({
          label: deliveryStatus === "DEAD_LETTER" ? "回调死信" : "重试中",
          meta:
            latestDelivery.delivery.attempt_count > 0
              ? `失败 ${latestDelivery.delivery.attempt_count} 次`
              : "待重试",
          tone: deliveryStatus === "DEAD_LETTER" ? "error" : "warn",
        });
      } else {
        steps.push({ label: "网站回调", meta: "待推送", tone: "muted" });
      }
    }
  }

  return steps;
}

function FocusedOrderAlert({
  dispute,
  hasOnlyReversedMatches,
  openExceptions,
  retryDelivery,
}: {
  dispute: ReturnType<typeof disputeState> | null;
  hasOnlyReversedMatches: boolean;
  openExceptions: FinancialException[];
  retryDelivery: ReturnType<typeof useOrderNotifications>["deliveries"][number] | null;
}) {
  if (dispute) {
    const muted = dispute.allDismissed || dispute.refunded;
    const primaryException = openExceptions[0];
    const title = dispute.allDismissed
      ? "争议提醒已忽略"
      : dispute.refunded
        ? "争议订单已记录退款"
        : primaryException
          ? `原收款关联存在争议 · ${label(primaryException.exception_type)}`
          : "这笔订单当前处于争议核对状态";
    const hasActions =
      openExceptions.length > 0 ||
      dispute.dismissible.size > 0 ||
      dispute.restorable.size > 0;

    return (
      <div
        role="alert"
        className={cn(
          "flex flex-col gap-3 rounded-xl px-4 py-3.5 ring-1 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5",
          muted
            ? "bg-card text-foreground ring-foreground/10"
            : "bg-destructive/[0.06] text-foreground ring-destructive/30",
        )}
      >
        <div className="flex min-w-0 items-start gap-3">
          <span
            aria-hidden="true"
            className={cn(
              "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg ring-1",
              muted
                ? "bg-muted text-muted-foreground ring-foreground/[0.06]"
                : "bg-destructive/12 text-destructive ring-destructive/20 dark:text-red-300",
            )}
          >
            <AlertTriangle className="size-4" />
          </span>
          <div className="flex min-w-0 flex-col gap-0.5">
            <span
              className={cn(
                "text-sm font-semibold tracking-tight",
                !muted && "text-destructive dark:text-red-300",
              )}
            >
              {title}
            </span>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {dispute.notice(hasOnlyReversedMatches)}
              {openExceptions.length > 1 &&
                `（另有 ${openExceptions.length - 1} 项待核对异常）`}
            </p>
          </div>
        </div>
        {hasActions && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 pl-11 sm:pl-0">
            {openExceptions.map((ex, idx) => (
              <Link
                key={ex.exception_id}
                to={`/reconciliation/exceptions/${encodeURIComponent(ex.exception_id)}`}
                className={buttonVariants({
                  variant: "outline",
                  size: "xs",
                  className: "max-md:min-h-9 max-md:px-3",
                })}
              >
                {openExceptions.length === 1
                  ? "查看异常详情"
                  : `异常 ${idx + 1}：${label(ex.exception_type)}`}
              </Link>
            ))}
            {[...dispute.dismissible].map((exId) => (
              <DisputeReminderButton
                key={`ignore:${exId}`}
                exceptionId={exId}
                mode="ignore"
              />
            ))}
            {[...dispute.restorable].map((exId) => (
              <DisputeReminderButton
                key={`restore:${exId}`}
                exceptionId={exId}
                mode="restore"
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  const firstException = openExceptions[0];
  if (firstException) {
    return (
      <div
        role="alert"
        className="flex flex-col gap-3 rounded-xl bg-amber-500/[0.07] px-4 py-3.5 ring-1 ring-amber-500/30 sm:flex-row sm:items-center sm:justify-between sm:px-5"
      >
        <div className="flex min-w-0 items-start gap-3">
          <span
            aria-hidden="true"
            className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-800 ring-1 ring-amber-500/20 dark:text-amber-400"
          >
            <AlertTriangle className="size-4" />
          </span>
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-sm font-semibold tracking-tight text-foreground">
              {label(firstException.exception_type)}
              {openExceptions.length > 1 && ` 等 ${openExceptions.length} 项待核对异常`}
            </span>
            <span className="text-xs text-muted-foreground tabular-nums">
              发现于 {preciseDateTime(firstException.created_at)}
            </span>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 pl-11 sm:pl-0">
          {openExceptions.map((ex, idx) => (
            <Link
              key={ex.exception_id}
              to={`/reconciliation/exceptions/${encodeURIComponent(ex.exception_id)}`}
              className={buttonVariants({
                variant: "outline",
                size: "xs",
                className: "max-md:min-h-9 max-md:px-3",
              })}
            >
              {openExceptions.length === 1 ? "查看异常详情" : `查看异常 ${idx + 1}`}
            </Link>
          ))}
        </div>
      </div>
    );
  }

  if (retryDelivery) {
    const d = retryDelivery.delivery;
    return (
      <div
        role="status"
        className="flex flex-col gap-3 rounded-xl bg-amber-500/[0.07] px-4 py-3.5 ring-1 ring-amber-500/30 sm:flex-row sm:items-center sm:justify-between sm:px-5"
      >
        <div className="flex min-w-0 items-start gap-3">
          <span
            aria-hidden="true"
            className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-800 ring-1 ring-amber-500/20 dark:text-amber-400"
          >
            <AlertTriangle className="size-4" />
          </span>
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-sm font-semibold tracking-tight text-foreground">
              网站回调暂未送达
            </span>
            <span className="text-xs leading-relaxed text-muted-foreground">
              收款本身已确认，无需买家重复付款
              {d.last_error_code
                ? `（最近错误：${notificationErrorName(d.last_error_code)}）`
                : ""}
              。可点击「立即重试通知」补发。
            </span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2 pl-11 sm:pl-0">
          <Link
            to={`/notifications/${encodeURIComponent(d.delivery_id)}`}
            className={buttonVariants({
              variant: "outline",
              size: "xs",
              className: "max-md:min-h-9 max-md:px-3",
            })}
          >
            查看投递日志
          </Link>
        </div>
      </div>
    );
  }

  return null;
}

function MatchHeaderActions({
  match,
  reversed = false,
}: {
  match: PaymentMatchDetail;
  reversed?: boolean;
}) {
  const reverse = useReverseMatch(reversed ? undefined : match, true);
  return (
    <>
      <div className="flex shrink-0 items-center gap-1.5">
        <Link
          global
          to={`/reconciliation/transactions/${encodeURIComponent(match.ledger_entry_id)}`}
          className={buttonVariants({
            variant: "outline",
            size: "xs",
            className: "max-md:min-h-8 max-md:px-2.5",
          })}
        >
          {reversed ? "查看原流水" : "查看流水"}
          <ArrowUpRight data-icon="inline-end" aria-hidden="true" />
        </Link>
        {reverse.action && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="text-destructive hover:bg-destructive/10 hover:text-destructive max-md:min-h-8 max-md:px-2"
            disabled={reverse.action.disabled}
            onClick={(e) => reverse.action?.onSelect?.(e.currentTarget)}
          >
            {reverse.action.label}
          </Button>
        )}
      </div>
      {reverse.dialog}
    </>
  );
}

function MatchTileGrid({
  match,
  order,
  reversed = false,
}: {
  match: PaymentMatchDetail;
  order: AdminOrderDetail;
  reversed?: boolean;
}) {
  const entry = match.ledger_entry;
  const isManual = match.evidence_type === "MANUAL";
  const crossAccount = Boolean(
    order.alipay_account_id &&
      entry.alipay_account_id &&
      entry.alipay_account_id !== order.alipay_account_id,
  );
  const tradeNo = entry.provider_order_no || entry.external_event_id;
  const hasSeparateLedgerNo = Boolean(
    entry.provider_order_no && entry.external_event_id !== entry.provider_order_no,
  );
  const showDistinctMemo = Boolean(
    entry.memo && entry.memo.trim() && entry.memo.trim() !== order.product_name.trim(),
  );
  const showAmount = entry.amount_cents !== order.payable_amount_cents;
  const creationReason = match.creation_operation.reason;
  const reversalReason = match.resolution_operation?.reason ?? null;

  const tiles: Array<{ key: string; label: string; value: ReactNode; mono?: boolean }> = [
    {
      key: "payer",
      label: reversed ? "原付款人" : "付款人",
      value: (
        <span className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="truncate text-[13px] font-medium text-foreground">
            {entry.other_account || "—"}
          </span>
          <Badge variant="secondary" className="h-4.5 rounded px-1.5 text-[11px] font-normal">
            {isManual ? "人工关联" : "自动匹配"}
          </Badge>
          {crossAccount && (
            <StatusPill tone="warning" dot={false}>
              跨账号
            </StatusPill>
          )}
        </span>
      ),
    },
    {
      key: "occurred",
      label: reversed ? "原入账时间" : "入账时间",
      mono: true,
      value: preciseDateTime(entry.occurred_at),
    },
    {
      key: "tradeNo",
      label: "支付宝单号",
      mono: true,
      value: (
        <CopyableText value={tradeNo} label="复制支付宝单号" className="-ml-1">
          {tradeNo}
        </CopyableText>
      ),
    },
  ];

  if (hasSeparateLedgerNo) {
    tiles.push({
      key: "ledgerNo",
      label: "支付宝流水号",
      mono: true,
      value: (
        <CopyableText
          value={entry.external_event_id}
          label="复制支付宝流水号"
          className="-ml-1"
        >
          {entry.external_event_id}
        </CopyableText>
      ),
    });
  }
  if (reversed && match.resolved_at) {
    tiles.push({
      key: "resolved",
      label: "撤销时间",
      mono: true,
      value: preciseDateTime(match.resolved_at),
    });
  }
  if (crossAccount && entry.alipay_account_name) {
    tiles.push({
      key: "account",
      label: "实际入账账号",
      value: entry.alipay_account_name,
    });
  }
  if (showAmount) {
    tiles.push({
      key: "amount",
      label: "流水入账金额",
      mono: true,
      value: money(entry.amount_cents),
    });
  }

  return (
    <dl className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-2">
      {tiles.map((tile, idx) => {
        const stretchLast = tiles.length % 2 === 1 && idx === tiles.length - 1;
        return (
          <div
            key={tile.key}
            className={cn(
              INSET_SURFACE,
              "flex min-w-0 flex-col gap-1 px-3.5 py-2.5",
              stretchLast && "sm:col-span-2",
            )}
          >
            <dt className="text-xs text-muted-foreground">{tile.label}</dt>
            <dd
              className={cn(
                "flex min-w-0 items-center text-[13px] font-medium text-foreground",
                tile.mono && "font-mono text-xs font-normal tabular-nums",
              )}
            >
              {typeof tile.value === "string" ? (
                <span className="truncate" title={tile.value}>
                  {tile.value}
                </span>
              ) : (
                tile.value
              )}
            </dd>
          </div>
        );
      })}
      {showDistinctMemo && (
        <div className={cn(INSET_SURFACE, "flex min-w-0 flex-col gap-1 px-3.5 py-2.5 sm:col-span-2")}>
          <dt className="text-xs text-muted-foreground">支付宝备注</dt>
          <dd className="text-xs leading-relaxed wrap-break-word text-foreground/90">
            {entry.memo}
          </dd>
        </div>
      )}
      {creationReason && (
        <div className={cn(INSET_SURFACE, "flex min-w-0 flex-col gap-1 px-3.5 py-2.5 sm:col-span-2")}>
          <dt className="text-xs text-muted-foreground">关联说明</dt>
          <dd className="text-xs leading-relaxed wrap-break-word text-muted-foreground">
            {creationReason}
          </dd>
        </div>
      )}
      {reversed && reversalReason && (
        <div className={cn(INSET_SURFACE, "flex min-w-0 flex-col gap-1 px-3.5 py-2.5 sm:col-span-2")}>
          <dt className="text-xs text-muted-foreground">撤销说明</dt>
          <dd className="text-xs leading-relaxed wrap-break-word text-muted-foreground">
            {reversalReason}
          </dd>
        </div>
      )}
    </dl>
  );
}

function MultiMatchPanel({
  match,
  order,
  reversed = false,
}: {
  match: PaymentMatchDetail;
  order: AdminOrderDetail;
  reversed?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2.5 rounded-lg bg-muted/25 p-3 ring-1 ring-foreground/[0.06] dark:bg-background/30">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill tone={reversed ? "neutral" : "success"}>
            {reversed ? "已撤销" : "已结算"}
          </StatusPill>
          <span className="text-sm font-semibold text-foreground tabular-nums">
            {money(match.ledger_entry.amount_cents)}
          </span>
        </div>
        <MatchHeaderActions match={match} reversed={reversed} />
      </div>
      <MatchTileGrid match={match} order={order} reversed={reversed} />
    </div>
  );
}

function ReversedMatchesDisclosure({
  matches,
  order,
  open,
  onOpenChange,
}: {
  matches: PaymentMatchDetail[];
  order: AdminOrderDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const first = matches[0];
  const summaryTrade = first
    ? first.ledger_entry.provider_order_no || first.ledger_entry.external_event_id
    : "";
  const summary = first
    ? `${first.ledger_entry.other_account || "未知付款人"} · ${summaryTrade}`
    : "";

  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <div className={cn(INSET_SURFACE, "overflow-hidden")}>
        <CollapsibleTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              className="h-auto w-full justify-between gap-3 rounded-none px-3.5 py-2.5 text-left font-normal hover:bg-foreground/[0.04]"
            />
          }
        >
          <div className="min-w-0 flex-1">
            <div className="text-xs font-medium text-foreground">
              历史已撤销关联（{matches.length}）
            </div>
            {!open && summary && (
              <div className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
                {summary}
              </div>
            )}
          </div>
          <ChevronDown
            aria-hidden="true"
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform duration-(--motion-fast) ease-(--motion-ease-move)",
              open && "rotate-180",
            )}
          />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="flex flex-col gap-2.5 px-3 pb-3">
            {matches.map((match) => (
              <MultiMatchPanel
                key={match.payment_match_id}
                match={match}
                order={order}
                reversed
              />
            ))}
          </div>
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}

function InspectorRow({
  label: rowLabel,
  value,
  title,
  mono = false,
  tabular = false,
  copyValue,
  copyLabel,
}: {
  label: string;
  value: ReactNode;
  title?: string;
  mono?: boolean;
  tabular?: boolean;
  copyValue?: string;
  copyLabel?: string;
}) {
  const plainValue = typeof value === "string" || typeof value === "number";
  return (
    <div className="-mx-2 flex min-w-0 items-center justify-between gap-3 rounded-md px-2 py-1.5 text-xs transition-colors hover:bg-muted/50">
      <dt className="shrink-0 text-muted-foreground">{rowLabel}</dt>
      <dd
        className={cn(
          "flex min-w-0 flex-1 items-center justify-end gap-1 text-right text-foreground",
          mono && "font-mono",
          tabular && "tabular-nums",
        )}
      >
        {copyValue && plainValue ? (
          <CopyableText
            value={copyValue}
            label={copyLabel ?? `复制${rowLabel}`}
            align="right"
            showValueInTooltip={Boolean(title && title !== value)}
          >
            {value}
          </CopyableText>
        ) : (
          <>
            <span
              className="min-w-0 truncate font-medium"
              title={title ?? (typeof value === "string" ? value : undefined)}
            >
              {value}
            </span>
            {copyValue && (
              <InlineCopyButton
                value={copyValue}
                label={copyLabel ?? `复制${rowLabel}`}
              />
            )}
          </>
        )}
      </dd>
    </div>
  );
}

function DisputeReminderButton({
  exceptionId,
  mode,
}: {
  exceptionId: string;
  mode: "ignore" | "restore";
}) {
  const ignore = useIgnoreDisputeReminder(exceptionId);
  const restore = useRestoreDisputeReminder(exceptionId);
  const current = mode === "ignore" ? ignore : restore;
  return (
    <div className="flex flex-col gap-1">
      <Button
        type="button"
        variant="outline"
        size="xs"
        className="max-md:min-h-9 max-md:px-3"
        disabled={current.action.disabled}
        onClick={(e) => {
          if ("onSelect" in current.action && current.action.onSelect) {
            current.action.onSelect(e.currentTarget);
          }
        }}
      >
        {current.action.label}
      </Button>
      {current.error && <ErrorNotice error={current.error} />}
    </div>
  );
}

function OrderDeliveryRedeliverButton({
  item,
}: {
  item: ReturnType<typeof useOrderNotifications>["deliveries"][number];
}) {
  const redelivery = useRedelivery(item);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="xs"
        className="max-md:min-h-9 max-md:px-3"
        disabled={redelivery.sent}
        onClick={(e) => redelivery.open(e.currentTarget)}
      >
        {redelivery.sent ? "已重发" : "重发"}
      </Button>
      {redelivery.dialog}
    </>
  );
}
