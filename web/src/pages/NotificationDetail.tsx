import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData } from "@tanstack/react-query";
import { AlertTriangle, Check, ChevronDown, ChevronRight, Copy, Eye, EyeOff, RefreshCw, RotateCcw, Send } from "lucide-react";
import { useParams } from "react-router";
import {
  queryClient,
  result,
  type AdminOrderDetail,
  type WebhookAttempt,
  type WebhookDeliveryDetail,
} from "@/api/client";
import { money, preciseDateTime } from "@/lib/format";
import { notificationErrorName } from "@/lib/detail-summary";
import { label } from "@/lib/labels";
import {
  refreshNotificationProjections,
  refreshNotificationRecords,
} from "@/lib/record-refresh";
import { cn } from "@/lib/utils";
import { useQuery } from "@/lib/workspace-query";
import { Link, useDetailBack, type ListReturn } from "@/navigation";
import { useWorkspace, useWorkspaceApi } from "@/workspace";
import { SiteHoverLink } from "@/components/admin/entity-hover-cards";
import {
  BackLink,
  DetailTwoColumn,
  MetaRow,
  PageHeader,
  PageRefreshButton,
  PageShell,
} from "@/components/admin/page-shell";
import {
  MobileBottomActionBar,
  MobileHeaderActions,
  MobileHeaderBack,
} from "@/components/site-header";
import { DeliveryStatusPill, OrderStatusPill, StatusPill } from "@/components/admin/status-pill";
import {
  deliveryAdvice,
  deliveryPhrase,
  deliveryState,
  nextAttemptLabel,
  useRedelivery,
  useRetryDelivery,
} from "@/components/detail/NotificationEvidence";
import { useReminderVisibilityAction } from "@/components/detail/use-reminder-visibility";
import { ErrorNotice, QueryView } from "@/components/request-state";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";

export default function NotificationDetail() {
  const { deliveryId = "" } = useParams();
  return <DeliveryDetailWorkspace key={deliveryId} deliveryId={deliveryId} />;
}

function DeliveryDetailWorkspace({ deliveryId }: { deliveryId: string }) {
  const api = useWorkspaceApi();
  const { clientId } = useWorkspace();
  const back = useDetailBack("/notifications", "返回回调监控");

  const deliveryQuery = useQuery({
    queryKey: ["notification", deliveryId],
    queryFn: ({ signal }) =>
      result(api.getWebhookDelivery({ path: { deliveryId }, signal })),
    refetchInterval: (q) => {
      const detail = q.state.data?.data;
      if (!detail) return false;
      const s = detail.delivery.status;
      if (s === "LEASED") return 1_500;
      if (
        detail.is_latest &&
        !deliveryState(detail).confirmationRevoked &&
        (s === "PENDING" || s === "RETRY_WAIT")
      ) {
        return 5_000;
      }
      return false;
    },
  });

  const hasAttempts = (deliveryQuery.data?.data.delivery.attempt_count ?? 0) > 0;
  const attemptsQuery = useQuery({
    queryKey: [
      "notification-attempts",
      deliveryId,
      deliveryQuery.data?.data.delivery.attempt_count,
      deliveryQuery.data?.data.delivery.status,
    ],
    enabled: deliveryQuery.isSuccess && hasAttempts,
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      result(api.listWebhookDeliveryAttempts({ path: { deliveryId }, signal })),
  });

  const orderId = deliveryQuery.data?.data.event.order_id;
  const deliveryStatus = deliveryQuery.data?.data.delivery.status;
  const previousStatus = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!deliveryStatus || !orderId) return;
    const prior = previousStatus.current;
    previousStatus.current = deliveryStatus;
    if (prior && prior !== deliveryStatus) {
      void refreshNotificationProjections(orderId);
    }
  }, [deliveryStatus, orderId]);

  const orderQuery = useQuery({
    queryKey: ["order", orderId],
    enabled: Boolean(orderId),
    queryFn: ({ signal }) =>
      result(api.getAdministratorOrder({ path: { orderId: orderId! }, signal })),
  });

  const refreshing =
    deliveryQuery.isFetching || attemptsQuery.isFetching || orderQuery.isFetching;

  function refreshAll() {
    void deliveryQuery.refetch();
    void queryClient.invalidateQueries({
      predicate: (q) =>
        q.queryKey.includes("notification-attempts") && q.queryKey.includes(deliveryId),
    });
    if (orderId) void orderQuery.refetch();
  }

  return (
    <PageShell width="lg">
      <MobileHeaderBack back={back} />
      {!deliveryQuery.data && (
        <div className="hidden md:flex">
          <BackLink back={back} />
        </div>
      )}
      <QueryView query={deliveryQuery}>
        {({ data }) => (
          <DeliveryRecordView
            detail={data}
            attempts={hasAttempts ? (attemptsQuery.data?.data ?? []) : []}
            attemptsPending={hasAttempts && attemptsQuery.isPending}
            attemptsError={hasAttempts ? attemptsQuery.error : null}
            onRetryAttempts={() => void attemptsQuery.refetch()}
            order={orderQuery.data?.data}
            clientId={clientId}
            back={back}
            refreshing={refreshing}
            onRefresh={refreshAll}
          />
        )}
      </QueryView>
    </PageShell>
  );
}

function DeliveryRecordView({
  detail,
  attempts,
  attemptsPending,
  attemptsError,
  onRetryAttempts,
  order,
  clientId,
  back,
  refreshing,
  onRefresh,
}: {
  detail: WebhookDeliveryDetail;
  attempts: readonly WebhookAttempt[];
  attemptsPending: boolean;
  attemptsError: Error | null;
  onRetryAttempts: () => void;
  order: AdminOrderDetail | undefined;
  clientId: string | null;
  back: ListReturn;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const delivery = detail.delivery;
  const redelivery = useRedelivery({ ...detail, attempts });
  const retry = useRetryDelivery(detail);
  const { confirmationRevoked, retryable, resendable, nextAttemptAt } =
    deliveryState(detail);
  const showNextAttempt = Boolean(nextAttemptAt && delivery.status !== "LEASED");

  const canToggleReminder =
    detail.is_latest &&
    !confirmationRevoked &&
    (delivery.status === "RETRY_WAIT" ||
      delivery.status === "DEAD_LETTER" ||
      (delivery.status === "LEASED" &&
        delivery.attempt_count >= 1 &&
        Boolean(delivery.last_error_code)));
  const reminderIgnored = canToggleReminder && Boolean(detail.reminder_ignored);
  const reminder = useReminderVisibilityAction({
    type: "NOTIFICATION_FAILURE",
    resourceId: delivery.delivery_id,
    ignored: reminderIgnored,
    enabled: canToggleReminder,
    onRefresh: () => refreshNotificationRecords(detail.event.order_id, delivery.delivery_id),
  });

  const advice = deliveryAdvice(detail, attempts);
  const [payloadCopied, setPayloadCopied] = useState(false);
  const [expandedAttemptUrls, setExpandedAttemptUrls] = useState<ReadonlySet<string>>(() => new Set());
  const payloadCopyTimer = useRef<number | null>(null);
  const payloadJson = useMemo(
    () => JSON.stringify(detail.event.payload, null, 2),
    [detail.event.payload],
  );
  useEffect(() => {
    return () => {
      if (payloadCopyTimer.current !== null) window.clearTimeout(payloadCopyTimer.current);
    };
  }, []);
  function copyPayloadJson() {
    if (!navigator.clipboard?.writeText) {
      toast.add({ title: "当前浏览器不支持自动复制", type: "error", timeout: 3000 });
      return;
    }
    void navigator.clipboard.writeText(payloadJson).then(
      () => {
        setPayloadCopied(true);
        toast.add({ title: "已复制事件 Payload JSON", type: "success", timeout: 2400 });
        if (payloadCopyTimer.current !== null) window.clearTimeout(payloadCopyTimer.current);
        payloadCopyTimer.current = window.setTimeout(() => setPayloadCopied(false), 1800);
      },
      () => {
        toast.add({ title: "复制失败，请手动选中复制", type: "error", timeout: 3000 });
      },
    );
  }

  const hasBottomActions = Boolean(retryable || resendable || reminder.action);

  return (
    <div className="flex flex-col gap-6">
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
      </MobileHeaderActions>

      {hasBottomActions && (
        <MobileBottomActionBar aria-label="回调投递主要操作">
          {retryable && (
            <Button
              type="button"
              className="min-h-10 min-w-0 flex-1"
              disabled={retry.pending}
              onClick={() => retry.run()}
            >
              {retry.pending ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <Send data-icon="inline-start" />
              )}
              <span className="truncate">立即重试</span>
            </Button>
          )}
          {resendable && (
            <Button
              type="button"
              variant={delivery.status === "DEAD_LETTER" ? "default" : "outline"}
              className="min-h-10 min-w-0 flex-1"
              disabled={redelivery.sent}
              onClick={(e) => redelivery.open(e.currentTarget)}
            >
              <RotateCcw data-icon="inline-start" />
              <span className="truncate">
                {delivery.status === "DEAD_LETTER" ? "重新发送通知" : "手动重发"}
              </span>
            </Button>
          )}
          {reminder.action && (
            <Button
              type="button"
              variant="outline"
              className={cn(
                "min-h-10 shrink-0",
                !retryable && !resendable && "flex-1",
              )}
              disabled={reminder.action.disabled}
              onClick={(e) => reminder.action?.onSelect?.(e.currentTarget)}
            >
              {reminderIgnored ? (
                <Eye data-icon="inline-start" />
              ) : (
                <EyeOff data-icon="inline-start" />
              )}
              {reminder.action.label}
            </Button>
          )}
        </MobileBottomActionBar>
      )}

      <PageHeader
        back={back}
        eyebrow={
          <span className="font-mono text-xs text-muted-foreground">
            Webhook 投递 #{delivery.delivery_id}
          </span>
        }
        title={label(detail.event.event_type)}
        badge={
          <div className="flex flex-wrap items-center gap-1.5">
            <DeliveryStatusPill
              status={delivery.status}
              confirmationRevoked={confirmationRevoked}
            />
            {!detail.is_latest && (
              <Badge variant="secondary" className="font-normal">
                已被重发替代
              </Badge>
            )}
            {reminderIgnored && (
              <StatusPill tone="neutral" dot={false}>
                提醒已忽略
              </StatusPill>
            )}
          </div>
        }
        description={
          <span>
            {deliveryPhrase(detail, attempts)} · 已尝试 {delivery.attempt_count} 次
            {showNextAttempt ? ` · ${nextAttemptLabel(detail)} ${preciseDateTime(nextAttemptAt!)}` : ""}
          </span>
        }
        keepDescriptionOnMobile
        hideActionsOnMobile
        actions={
          <>
            {retryable && (
              <Button
                type="button"
                size="sm"
                disabled={retry.pending}
                onClick={() => retry.run()}
              >
                {retry.pending ? (
                  <Spinner data-icon="inline-start" />
                ) : (
                  <Send data-icon="inline-start" />
                )}
                立即重试
              </Button>
            )}
            {resendable && (
              <Button
                type="button"
                variant={delivery.status === "DEAD_LETTER" ? "default" : "outline"}
                size="sm"
                disabled={redelivery.sent}
                onClick={(e) => redelivery.open(e.currentTarget)}
              >
                <RotateCcw data-icon="inline-start" />
                {delivery.status === "DEAD_LETTER" ? "重新发送通知" : "手动重发"}
              </Button>
            )}
            {reminder.action && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={reminder.action.disabled}
                onClick={(e) => reminder.action?.onSelect?.(e.currentTarget)}
              >
                {reminderIgnored ? (
                  <Eye data-icon="inline-start" />
                ) : (
                  <EyeOff data-icon="inline-start" />
                )}
                {reminder.action.label}
              </Button>
            )}
            <PageRefreshButton busy={refreshing} onClick={onRefresh} />
          </>
        }
      />

      {advice && (
        <Alert
          variant={
            delivery.status === "DEAD_LETTER" && !confirmationRevoked
              ? "destructive"
              : "default"
          }
          className="rounded-xl px-4 py-3"
        >
          <AlertTriangle />
          <AlertTitle>投递诊断建议</AlertTitle>
          <AlertDescription>{advice}</AlertDescription>
        </Alert>
      )}

      <DetailTwoColumn
        mobileRailFirst
        main={
          <>
            <Card>
            <CardHeader>
              <CardTitle>HTTP 请求发送记录 ({attempts.length})</CardTitle>
              <CardDescription>
                按最新尝试在前的顺序记录每次推送状态码、耗时、响应摘要与回执码（发送的事件 Payload 见下方；出于安全与数据最小化原则，不持久化对端原始响应正文）。
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <ErrorNotice error={attemptsError} retry={onRetryAttempts} />
              {attemptsPending ? (
                <Skeleton className="h-32 w-full" />
              ) : attemptsError && attempts.length === 0 ? null : attempts.length === 0 ? (
                <p className="text-sm text-muted-foreground">尚未发出首次 HTTP 请求。</p>
              ) : (
                <div className="flex flex-col divide-y rounded-xl border">
                  {[...attempts]
                    .sort((a, b) => b.attempt_number - a.attempt_number)
                    .map((att) => {
                      const durationMs =
                        att.finished_at && att.started_at
                          ? Math.max(
                              0,
                              Date.parse(att.finished_at) - Date.parse(att.started_at),
                            )
                          : null;
                      const acked = att.outcome === "ACKNOWLEDGED";
                      const inProgress = att.outcome === "STARTED";
                      return (
                        <div
                          key={att.attempt_id}
                          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                        >
                          <div className="flex flex-col gap-0.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-medium">
                                第 {att.attempt_number} 次请求
                              </span>
                              {inProgress ? (
                                <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                                  <Spinner className="size-3" aria-hidden="true" />
                                  发送进行中
                                </span>
                              ) : att.http_status !== null ? (
                                <span
                                  className={cn(
                                    "rounded px-1.5 py-0.5 font-mono text-xs",
                                    acked
                                      ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                                      : "bg-destructive/10 text-destructive",
                                  )}
                                >
                                  HTTP {att.http_status}
                                </span>
                              ) : (
                                <span
                                  className={cn(
                                    "rounded px-1.5 py-0.5 text-xs",
                                    att.error_code
                                      ? "bg-destructive/10 text-destructive"
                                      : "bg-muted text-muted-foreground",
                                  )}
                                >
                                  {att.error_code
                                    ? notificationErrorName(att.error_code)
                                    : "未返回状态码"}
                                </span>
                              )}
                              {durationMs !== null && (
                                <span
                                  className={cn(
                                    "rounded px-1.5 py-0.5 font-mono text-[11px] tabular-nums",
                                    durationMs >= 2000
                                      ? "bg-amber-500/12 text-amber-700 dark:text-amber-300"
                                      : "text-muted-foreground",
                                  )}
                                >
                                  {durationMs} ms
                                </span>
                              )}
                              {att.request_method && (
                                <span className="rounded border bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                                  {att.request_method}
                                </span>
                              )}
                              {att.ack_code && (
                                <span className="rounded border bg-muted/40 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                                  ACK: {att.ack_code}
                                </span>
                              )}
                            </div>
                            {att.error_code && att.http_status !== null && !acked && (
                              <div className="text-xs text-destructive">
                                {notificationErrorName(att.error_code)}
                              </div>
                            )}
                            {(att.connected_address || att.response_bytes !== null || att.response_fingerprint) && (
                              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                                {att.connected_address && <span>目标 IP {att.connected_address}</span>}
                                {att.response_bytes !== null && <span>响应 {att.response_bytes} B</span>}
                                {att.response_fingerprint && (
                                  <span title={`SHA256:${att.response_fingerprint}`}>
                                    响应摘要 {att.response_fingerprint.slice(0, 10)}…
                                  </span>
                                )}
                                <span>密钥 v{att.key_version}</span>
                              </div>
                            )}
                            {att.request_url && (() => {
                              const urlOpen = expandedAttemptUrls.has(att.attempt_id);
                              return (
                                <div className="mt-1 flex flex-col items-start gap-1 text-xs">
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="xs"
                                    aria-expanded={urlOpen}
                                    className="h-6 px-1.5 text-[11px] font-normal text-muted-foreground hover:text-foreground max-md:min-h-9 max-md:px-2"
                                    onClick={() =>
                                      setExpandedAttemptUrls((prev) => {
                                        const next = new Set(prev);
                                        if (next.has(att.attempt_id)) next.delete(att.attempt_id);
                                        else next.add(att.attempt_id);
                                        return next;
                                      })
                                    }
                                  >
                                    {urlOpen ? (
                                      <ChevronDown data-icon="inline-start" aria-hidden="true" />
                                    ) : (
                                      <ChevronRight data-icon="inline-start" aria-hidden="true" />
                                    )}
                                    {urlOpen ? "收起实际请求 URL" : "查看实际请求 URL（含签名参数）"}
                                  </Button>
                                  {urlOpen && (
                                    <p className="w-full break-all rounded-md bg-muted/60 px-2.5 py-1.5 font-mono text-[11px] text-foreground">
                                      {att.request_url}
                                    </p>
                                  )}
                                </div>
                              );
                            })()}
                          </div>
                          <span className="text-xs text-muted-foreground tabular-nums">
                            {preciseDateTime(att.started_at)}
                          </span>
                        </div>
                      );
                    })}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
              <div className="flex min-w-0 flex-col gap-1">
                <CardTitle>事件请求 Payload</CardTitle>
                <CardDescription>
                  不可变事件快照，
                  <span
                    title={`SHA256:${detail.event.payload_fingerprint}`}
                    className="font-mono text-[11px]"
                  >
                    SHA256:{detail.event.payload_fingerprint.slice(0, 12)}…
                  </span>
                </CardDescription>
              </div>
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="max-md:min-h-9 max-md:px-3"
                onClick={copyPayloadJson}
              >
                {payloadCopied ? (
                  <Check data-icon="inline-start" className="text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Copy data-icon="inline-start" />
                )}
                {payloadCopied ? "已复制" : "复制 JSON"}
              </Button>
            </CardHeader>
            <CardContent>
              <pre
                tabIndex={0}
                aria-label="事件请求 Payload JSON"
                className="max-h-72 overflow-auto rounded-xl border bg-muted/40 p-3 font-mono text-[11px] leading-relaxed text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                {payloadJson}
              </pre>
            </CardContent>
          </Card>
          </>
        }
        rail={
          <>
            <Card size="sm">
              <CardHeader>
                <CardTitle>回调目标与事件信息</CardTitle>
              </CardHeader>
              <CardContent className="divide-y">
                {!clientId && (
                  <MetaRow
                    label="目标商户网站"
                    value={
                      <SiteHoverLink
                        clientId={detail.target.api_client_id}
                        name={detail.target.site_name}
                      />
                    }
                  />
                )}
                <MetaRow
                  label="回调协议"
                  value={label(detail.target.format)}
                />
                <MetaRow
                  label="回调 Endpoint"
                  value={detail.target.target_url}
                  mono
                  multiline
                  copyValue={detail.target.target_url}
                />
                {!detail.is_latest && detail.latest_delivery_id && (
                  <MetaRow
                    label="后续结果"
                    value={
                      <Link
                        to={`/notifications/${encodeURIComponent(detail.latest_delivery_id)}`}
                        className="font-medium underline underline-offset-4"
                      >
                        查看最新重发
                      </Link>
                    }
                  />
                )}
                {delivery.predecessor_delivery_id && (
                  <MetaRow
                    label="原投递记录"
                    value={
                      <Link
                        to={`/notifications/${encodeURIComponent(delivery.predecessor_delivery_id)}`}
                        className="font-medium underline underline-offset-4"
                      >
                        查看原通知
                      </Link>
                    }
                  />
                )}
                <MetaRow
                  label="事件编号"
                  value={detail.event.event_id}
                  mono
                  copyValue={detail.event.event_id}
                />
                <MetaRow label="创建时间" value={preciseDateTime(delivery.created_at)} />
                {delivery.acknowledged_at && (
                  <MetaRow
                    label="确认回执时间"
                    value={preciseDateTime(delivery.acknowledged_at)}
                  />
                )}
                {delivery.requested_by_type === "ADMIN" && (
                  <MetaRow
                    label="重发发起人"
                    value={delivery.requested_by_actor_id ?? "管理员"}
                  />
                )}
                {delivery.reason && (
                  <MetaRow
                    label="重发理由"
                    value={delivery.reason}
                    multiline={delivery.reason.length > 14}
                  />
                )}
              </CardContent>
            </Card>

            <Card size="sm">
              <CardHeader>
                <CardTitle>关联业务订单</CardTitle>
              </CardHeader>
              <CardContent className="divide-y">
                {order ? (
                  <>
                    <MetaRow
                      label="商品名称"
                      value={
                        <Link
                          to={`/orders/${encodeURIComponent(order.order_id)}`}
                          className="font-medium underline underline-offset-4"
                        >
                          {order.product_name}
                        </Link>
                      }
                    />
                    <MetaRow
                      label="应付金额"
                      value={money(order.payable_amount_cents)}
                    />
                    <MetaRow
                      label="订单状态"
                      value={
                        <OrderStatusPill
                          paymentStatus={order.payment.status}
                          checkoutStatus={order.checkout.status}
                          refundMarked={order.refund_mark.marked}
                        />
                      }
                    />
                    <MetaRow
                      label="商户订单号"
                      value={order.merchant_order_no}
                      mono
                      copyValue={order.merchant_order_no}
                    />
                  </>
                ) : (
                  <MetaRow
                    label="内部订单号"
                    value={
                      <Link
                        to={`/orders/${encodeURIComponent(detail.event.order_id)}`}
                        className="font-mono text-xs underline underline-offset-4"
                      >
                        {detail.event.order_id}
                      </Link>
                    }
                  />
                )}
              </CardContent>
            </Card>
          </>
        }
      />

      {redelivery.dialog}
    </div>
  );
}
