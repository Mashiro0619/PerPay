import { DetailLink } from "@/components/detail-navigation";
import {
  AlertTriangleIcon,
  ChevronRightIcon,
  EyeIcon,
  EyeOffIcon,
} from "lucide-react";
import { cn } from "cn";
import type { WebhookAttempt, WebhookDeliveryDetail } from "@/api/client";
import { CopyText } from "@/components/copy-text";
import {
  MetaRow,
  MobileBackLink,
  SectionBlock,
} from "@/components/detail-layout";
import { Disclosure } from "@/components/disclosure";
import { ErrorState } from "@/components/error-state";
import { RawJsonAction } from "@/components/raw-json-menu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useDetailPair } from "@/hooks/use-detail-pair";
import { useIsMobile } from "@/hooks/use-mobile";
import { StatusDot, StatusPill } from "@/components/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code-block";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { useAuth } from "@/context/auth";
import { useWorkspace } from "@/context/workspace";
import { preciseDateTime, shortId } from "@/lib/format";
import { useReminderAction } from "@/lib/detail-actions";
import {
  formatBytes,
  WEBHOOK_FORMAT_LABEL,
  WEBHOOK_OUTCOME_META,
  WEBHOOK_STATUS_META,
  webhookErrorLabel,
  webhookEventLabel,
} from "@/lib/labels";
import { scopedPath } from "@/lib/scope";
import { fetchWebhookAttempts, fetchWebhookDelivery } from "@/lib/site-api";
import { DeliveryAction } from "./delivery-action";

export function NotificationDetailView({
  deliveryId,
  siteId = null,
  mode = "page",
  backTo,
  backLabel = "返回回调通知",
  hideReminderAction = false,
}: {
  deliveryId: string;
  siteId?: string | null;
  mode?: "sheet" | "page";
  backTo?: string;
  backLabel?: string;
  /** Suppress duplicate ignore/restore button when parent triage frame already owns it. */
  hideReminderAction?: boolean;
}) {
  const { siteName } = useWorkspace();
  const [detailQuery, attemptsQuery] = useDetailPair(
    [siteId, deliveryId],
    ["notification-detail", (signal) => fetchWebhookDelivery(siteId, deliveryId, signal)],
    ["notification-attempts", (signal) => fetchWebhookAttempts(siteId, deliveryId, signal)],
    mode === "sheet",
  );

  if (detailQuery.isPending) {
    if (mode === "page") {
      return (
        <div className="flex flex-col gap-6">
          {backTo && <MobileBackLink to={backTo} label={backLabel} />}
          <div className="flex flex-col gap-2">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-8 w-52" />
            <Skeleton className="h-4 w-72" />
          </div>
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_336px]">
            <Skeleton className="h-48 w-full rounded-xl" />
            <Skeleton className="h-64 w-full rounded-xl" />
          </div>
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-40 w-full rounded-xl" />
      </div>
    );
  }

  if (detailQuery.error || !detailQuery.data?.data) {
    return (
      <div className="flex flex-col gap-4">
        {mode === "page" && backTo && <MobileBackLink to={backTo} label={backLabel} />}
        <ErrorState
          error={detailQuery.error ?? new Error("找不到该通知记录。")}
          onRetry={() => void detailQuery.refetch()}
        />
      </div>
    );
  }

  const detail = detailQuery.data.data;
  const { delivery, event, target } = detail;
  const staleDelivery = detailQuery.isPlaceholderData || delivery.delivery_id !== deliveryId;
  const attempts: readonly WebhookAttempt[] = attemptsQuery.data?.data ?? [];
  const statusMeta = WEBHOOK_STATUS_META[delivery.status] ?? {
    label: delivery.status,
    tone: "muted" as const,
  };
  const lastAttempt = staleDelivery ? undefined : attempts.at(-1);
  const latestAttemptKeyId = lastAttempt?.key_id ?? null;
  const failedHttp = delivery.last_error_code === "http_status_not_ack" &&
    lastAttempt?.attempt_number === delivery.attempt_count && lastAttempt.error_code === delivery.last_error_code
    ? lastAttempt.http_status
    : null;
  const merchantOrderNo = (event.payload as Record<string, unknown> | null)?.merchant_order_no;
  const payloadOrderNo = typeof merchantOrderNo === "string" ? merchantOrderNo : null;
  const orderNo = payloadOrderNo ?? event.order_id;
  const reminderIgnored = Boolean(detail.reminder_ignored);
  const formatLabel = WEBHOOK_FORMAT_LABEL[target.format] ?? target.format;
  const resolvedSite = target.site_name ?? siteName(target.api_client_id);
  const isAcknowledged = delivery.status === "ACKNOWLEDGED";
  const isDeadLetter = delivery.status === "DEAD_LETTER";
  const nextAttemptLabel =
    delivery.status === "RETRY_WAIT" && delivery.attempt_count > 0
      ? "下次重试"
      : "计划发送";

  const inFlight = delivery.status === "PENDING" || delivery.status === "LEASED";
  const payloadText = JSON.stringify(event.payload, null, 2);

  const actionControls = (
    <NotificationActions
      key={JSON.stringify([siteId, deliveryId])}
      siteId={siteId}
      detail={detail}
      attempts={attempts}
      siteName={resolvedSite}
      orderNo={orderNo}
      stale={staleDelivery}
      hideReminder={hideReminderAction}
    />
  );

  const alerts = (
    <>
      {detail.redelivery_blocked_reason === "historical_refund" && (
        <Alert>
          <AlertDescription>历史退款通知仅供核账，不能重试或补发。</AlertDescription>
        </Alert>
      )}
      {detail.redelivery_blocked_reason === "payment_confirmation_revoked" && (
        <Alert variant="destructive">
          <AlertTriangleIcon aria-hidden="true" />
          <AlertTitle>收款确认已撤销</AlertTitle>
          <AlertDescription>
            这条通知不能重试或补发，请核对关联订单。
          </AlertDescription>
        </Alert>
      )}
      {!detail.is_latest && detail.latest_delivery_id && (
        <Alert>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>这条通知已安排过补发。</span>
            <Button
              variant="outline"
              size="xs"
              render={
                <DetailLink
                  returnLabel="返回通知"
                  to={scopedPath(
                    `/notifications/${encodeURIComponent(detail.latest_delivery_id)}`,
                    siteId,
                  )}
                />
              }
              nativeButton={false}
            >
              查看最新投递
            </Button>
          </AlertDescription>
        </Alert>
      )}
    </>
  );

  const attemptsSection = (
    <SectionBlock
      title="投递记录"
      description={
        <span className="tabular-nums">
          共 {delivery.attempt_count} 次{isDeadLetter ? " · 已停止重试" : ""}
        </span>
      }
    >
      {attemptsQuery.isPending ? (
        <Skeleton className="h-20 w-full rounded-xl" />
      ) : attemptsQuery.error ? (
        <ErrorState error={attemptsQuery.error} onRetry={() => void attemptsQuery.refetch()} />
      ) : attempts.length === 0 ? (
        <div className="rounded-lg border border-dashed px-4 py-6 text-center text-xs text-muted-foreground">
          尚未发送。
        </div>
      ) : (
        <div className="divide-y divide-border/70 overflow-hidden rounded-lg border bg-card">
          {[...attempts].sort((a, b) => b.attempt_number - a.attempt_number).map((a) => {
            const oMeta = WEBHOOK_OUTCOME_META[a.outcome] ?? {
              label: a.outcome,
              tone: "muted" as const,
            };
            const latency =
              a.finished_at && a.started_at
                ? Math.max(0, new Date(a.finished_at).getTime() - new Date(a.started_at).getTime())
                : null;
            return (
              <div key={a.attempt_id} className="flex flex-col gap-1.5 px-4 py-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs text-muted-foreground tabular-nums">
                      #{a.attempt_number}
                    </span>
                    <StatusDot label={oMeta.label} tone={oMeta.tone} className="text-[13px]" />
                    {a.http_status !== null && (
                      <Badge
                        variant="outline"
                        className={cn(
                          "h-5 font-mono text-[11px] tabular-nums",
                          a.outcome === "ACKNOWLEDGED"
                            ? "border-success-foreground/25 text-success-foreground"
                            : "border-danger-foreground/25 text-danger-foreground",
                        )}
                      >
                        HTTP {a.http_status}
                      </Badge>
                    )}
                  </div>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {preciseDateTime(a.started_at)}
                    {latency !== null ? ` · ${latency} ms` : ""}
                  </span>
                </div>
                {a.error_code && !(a.http_status && a.error_code === "http_status_not_ack") && (
                  <span className="text-xs text-danger-foreground wrap-anywhere">{webhookErrorLabel(a.error_code)}</span>
                )}
                {(a.error_code ||
                  a.ack_code ||
                  a.key_id ||
                  a.request_method ||
                  a.connected_address ||
                  a.response_bytes !== null) && (
                  <Disclosure label={`第 ${a.attempt_number} 次投递详情`}>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      {a.error_code && a.error_code !== a.ack_code && (
                        <span className="wrap-anywhere">错误码：<span className="font-mono">{a.error_code}</span></span>
                      )}
                      {a.ack_code && (
                        <span className="wrap-anywhere">
                          应答：<span className="font-mono">{a.ack_code}</span>
                        </span>
                      )}
                      {a.native_version && <span>原生 v{a.native_version}{a.previous_key_id ? " · 双签" : ""}</span>}
                      {a.key_id && (
                        <span className="inline-flex items-center gap-1">
                          <span>签名密钥</span>
                          <CopyText subtle value={a.key_id} label="签名 Key ID" truncate />
                        </span>
                      )}
                      {a.previous_key_id && (
                        <span className="inline-flex items-center gap-1">
                          <span>上一把密钥</span>
                          <CopyText subtle value={a.previous_key_id} label="上一把签名密钥编号" truncate />
                        </span>
                      )}
                      {a.request_method && <span className="font-mono">{a.request_method}</span>}
                      {a.connected_address && (
                        <span className="font-mono wrap-anywhere">{a.connected_address}</span>
                      )}
                      {a.response_bytes !== null && (
                        <span className="tabular-nums">{formatBytes(a.response_bytes)}</span>
                      )}
                    </div>
                  </Disclosure>
                )}
              </div>
            );
          })}
        </div>
      )}
    </SectionBlock>
  );

  const payloadDisclosure = (
    <Disclosure variant="bordered" label="查看回调内容" hint={event.event_type}>
      <CodeBlock title="JSON" value={payloadText} language="json" maxHeight="max-h-72" />
    </Disclosure>
  );

  const hasTopFacts = Boolean(
    isDeadLetter || delivery.requested_by_type === "ADMIN" || delivery.last_error_code || delivery.reason,
  );

  const metaCard = (
    <div className="flex flex-col gap-3 rounded-lg border bg-card p-4 sm:p-5">
      {hasTopFacts && (
        <>
          <div className="flex flex-col">
            {isDeadLetter && (
              <MetaRow
                label="最终状态"
                value={<span className="font-medium text-danger-foreground">已停止重试</span>}
              />
            )}
            {delivery.requested_by_type === "ADMIN" && (
              <MetaRow label="触发来源" value="管理员补发" />
            )}
            {delivery.last_error_code && (
              <MetaRow
                label={
                  inFlight
                    ? "上次失败原因"
                    : "最近错误"
                }
                value={
                  <span
                    className={
                      inFlight
                        ? "text-muted-foreground"
                        : "text-danger-foreground"
                    }
                    title={delivery.last_error_code}
                  >
                    {failedHttp ? `商户接口返回 HTTP ${failedHttp}` : webhookErrorLabel(delivery.last_error_code)}
                  </span>
                }
                wrap
              />
            )}
            {(failedHttp === 404 || failedHttp === 410) && (
              <p className="text-xs text-muted-foreground">请核对回调地址，确认商户接口已恢复。</p>
            )}
            {delivery.reason && <MetaRow label="补发原因" value={delivery.reason} multiline />}
          </div>
          <Separator className="bg-border/70" />
        </>
      )}
      <div className="flex flex-col">
        <MetaRow label="创建时间" value={preciseDateTime(delivery.created_at)} tabular />
        {delivery.next_attempt_at && !isAcknowledged && !isDeadLetter && (
          <MetaRow label={nextAttemptLabel} value={preciseDateTime(delivery.next_attempt_at)} tabular />
        )}
        {delivery.acknowledged_at && (
          <MetaRow label="送达时间" value={preciseDateTime(delivery.acknowledged_at)} tabular />
        )}
        {delivery.dead_lettered_at && (
          <MetaRow label="失败时间" value={preciseDateTime(delivery.dead_lettered_at)} tabular />
        )}
      </div>
      <Disclosure label="技术标识">
        <div className="flex flex-col">
          <MetaRow label="允许域名" value={target.allowed_origin} mono wrap />
          <MetaRow label="投递批次" value={`第 ${delivery.generation} 批`} tabular />
          <MetaRow
            label="投递 ID"
            value={<CopyText subtle value={delivery.delivery_id} label="投递 ID" truncate />}
          />
          <MetaRow
            label="事件 ID"
            value={<CopyText subtle value={event.event_id} label="事件 ID" truncate />}
          />
          {latestAttemptKeyId && (
            <MetaRow
              label="最近签名 Key ID"
              value={
                <CopyText
                  subtle
                  value={latestAttemptKeyId}
                  label="签名 Key ID"
                  truncate
                />
              }
            />
          )}
          {delivery.predecessor_delivery_id && (
            <MetaRow
              label="前序投递"
              value={
                <DetailLink
                  to={scopedPath(
                    `/notifications/${encodeURIComponent(delivery.predecessor_delivery_id)}`,
                    siteId,
                  )}
                  className="font-mono text-xs underline underline-offset-4"
                >
                  {shortId(delivery.predecessor_delivery_id)}
                </DetailLink>
              }
            />
          )}
        </div>
      </Disclosure>
    </div>
  );

  return mode === "page" ? (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-3 border-b border-border/75 pb-5">
        {backTo && <MobileBackLink to={backTo} label={backLabel} />}
        <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div className="flex min-w-0 flex-col gap-1.5">
            <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <span>回调通知</span>
              <span
                aria-hidden="true"
                className="inline-block size-0.5 shrink-0 rounded-full bg-muted-foreground/55"
              />
              <span>{resolvedSite}</span>
              <span
                aria-hidden="true"
                className="inline-block size-0.5 shrink-0 rounded-full bg-muted-foreground/55"
              />
              <span>{formatLabel}</span>
            </p>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="min-w-0 text-[22px] leading-tight font-semibold tracking-[-0.025em] text-foreground md:text-2xl">
                {webhookEventLabel(event.event_type)}
              </h1>
              <StatusPill
                spec={statusMeta}
                pulse={inFlight}
              />
              {isDeadLetter && <Badge variant="outline">已停止重试</Badge>}
              {!detail.is_latest && <Badge variant="secondary">历史批次</Badge>}
              {reminderIgnored && <Badge variant="secondary">已忽略提醒</Badge>}
            </div>
            <CopyText label={payloadOrderNo ? "复制商户单号" : "复制订单编号"}
              value={orderNo} wrap className="w-fit font-mono text-sm" />
            <p className="break-all font-mono text-xs text-muted-foreground">
              {target.target_url}
            </p>
          </div>
          {actionControls}
        </div>
      </header>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_336px] xl:gap-8">
        <div className="flex min-w-0 flex-col gap-6">
          {alerts}
          {attemptsSection}
          {payloadDisclosure}
        </div>
        <aside className="order-first min-w-0 self-start xl:sticky xl:top-[calc(var(--header-height)+1rem)] xl:order-none">
          {metaCard}
        </aside>
      </div>
    </div>
  ) : (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3 border-b border-border/75 pb-4">
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill
            spec={statusMeta}
            size="xs"
            pulse={inFlight}
          />
          {isDeadLetter && (
            <Badge variant="outline" className="h-5 text-xs">
              已停止重试
            </Badge>
          )}
          <span className="text-xs text-muted-foreground">
            {formatLabel} · {resolvedSite}
          </span>
          {!detail.is_latest && (
            <Badge variant="outline" className="h-5 text-xs">
              历史批次
            </Badge>
          )}
          {reminderIgnored && (
            <Badge variant="secondary" className="h-5 text-xs">
              已忽略提醒
            </Badge>
          )}
        </div>
        <p className="break-all font-mono text-xs text-muted-foreground">
          {target.target_url}
        </p>
        {actionControls}
      </div>
      {alerts}
      {metaCard}
      {attemptsSection}
      {payloadDisclosure}
    </div>
  );
}

function NotificationActions({
  siteId,
  detail,
  attempts,
  siteName,
  orderNo,
  stale,
  hideReminder,
}: {
  siteId: string | null;
  detail: WebhookDeliveryDetail;
  attempts: readonly WebhookAttempt[];
  siteName: string;
  orderNo: string;
  stale: boolean;
  hideReminder: boolean;
}) {
  const { demoReadOnly } = useAuth();
  const { sites } = useWorkspace();
  const isMobile = useIsMobile();
  const [reminderBusyId, changeReminder] = useReminderAction(siteId, "NOTIFICATION_FAILURE", detail.delivery.delivery_id);
  const { delivery, event, target } = detail;
  const isAcknowledged = delivery.status === "ACKNOWLEDGED";
  const canAct = !stale && !demoReadOnly;
  const deliverySite = sites.find((s) => s.client_id === target.api_client_id);
  const originInactive = deliverySite && (
    deliverySite.deleted_at || (deliverySite.configuration.notification_origin ?? null) !== target.allowed_origin
  );
  const ignored = Boolean(detail.reminder_ignored);
  const canToggleReminder = canAct && !hideReminder && !originInactive && !isAcknowledged &&
    detail.is_latest && !detail.redelivery_blocked_reason &&
    (delivery.status === "DEAD_LETTER" || delivery.status === "RETRY_WAIT" || ignored);
  const toggling = reminderBusyId !== null;
  const toggle = () => changeReminder(delivery.delivery_id, ignored);
  const label = ignored ? "恢复提醒" : "忽略提醒";
  const Eye = ignored ? EyeIcon : EyeOffIcon;
  const ReminderIcon = toggling ? Spinner : Eye;

  const orderLinkButton = (
    <Button
      variant={isAcknowledged ? "default" : "outline"}
      size="sm"
      render={<DetailLink returnLabel="返回订单" to={scopedPath(`/orders/${encodeURIComponent(event.order_id)}`, siteId)} />}
      nativeButton={false}
    >
      关联订单
      <ChevronRightIcon data-icon="inline-end" aria-hidden="true" />
    </Button>
  );

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      {isAcknowledged && orderLinkButton}
      {canAct && <DeliveryAction detail={detail} siteId={siteId} siteName={siteName} orderNo={orderNo} />}
      {canToggleReminder && !isMobile && (
        <Button variant="outline" size="sm" disabled={toggling} onClick={toggle}>
          <ReminderIcon data-icon="inline-start" aria-hidden="true" />
          {label}
        </Button>
      )}
      {!isAcknowledged && orderLinkButton}
      <RawJsonAction
        key={delivery.delivery_id}
        title="通知原始数据"
        value={{ detail, attempts }}
        extraItems={isMobile && canToggleReminder && (
          <DropdownMenuItem disabled={toggling} onClick={toggle}>
            <Eye aria-hidden="true" />
            {label}
          </DropdownMenuItem>
        )}
      />
    </div>
  );
}
