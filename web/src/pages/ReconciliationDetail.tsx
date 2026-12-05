import { useState } from "react";
import { ArrowLeft, Eye, EyeOff, FileQuestion, Link2, RefreshCw } from "lucide-react";
import { Navigate, useLocation, useParams } from "react-router";
import {
  result,
  type FinancialException,
  type LedgerConflictDetail,
  type PaymentMatchDetail,
} from "@/api/client";
import {
  exceptionExplanation,
  exceptionResolution,
  exceptionStateLabel,
} from "@/lib/detail-summary";
import { dateTime, money } from "@/lib/format";
import { label } from "@/lib/labels";
import { refreshFinancialRecords, refreshReconciliationDetails } from "@/lib/record-refresh";
import { useQuery } from "@/lib/workspace-query";
import { Link, useDetailBack, type ListReturn } from "@/navigation";
import { useWorkspace, useWorkspaceApi } from "@/workspace";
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
import { cn } from "@/lib/utils";
import { OrderStatusPill, StatusPill } from "@/components/admin/status-pill";
import { statusLabel } from "@/components/business-status";
import { ConflictComparison } from "@/components/detail/ConflictComparison";
import { useAssociateIncome, useReverseMatch } from "@/components/detail/FinancialActions";
import { useReminderVisibilityAction } from "@/components/detail/use-reminder-visibility";
import { useSuccessToast } from "@/components/Feedback";
import { ReasonDialog } from "@/components/ReasonDialog";
import { QueryView } from "@/components/request-state";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { LedgerDetailRedirect } from "./ReconciliationRedirect";

export default function ReconciliationDetail() {
  const { clientId } = useWorkspace();
  const { kind = "", resourceId = "" } = useParams();

  if (clientId && kind === "conflicts") {
    return (
      <PageShell width="sm">
        <Alert>
          <AlertDescription>
            账本冲突属于全局支付宝渠道，请前往{" "}
            <Link global to="/work-items" className="underline underline-offset-4">
              全局待办收件箱
            </Link>{" "}
            查看。
          </AlertDescription>
        </Alert>
      </PageShell>
    );
  }
  if (kind === "conflicts") return <ConflictDetailPage key={resourceId} resourceId={resourceId} />;
  if (kind === "matches") return <MatchDetailPage key={resourceId} resourceId={resourceId} />;
  if (kind === "exceptions") return <ExceptionDetailPage key={resourceId} resourceId={resourceId} />;
  if (kind === "ledger") {
    return clientId ? (
      <Navigate replace to={`/work-items`} />
    ) : (
      <LedgerDetailRedirect />
    );
  }
  return <ReconciliationRecovery />;
}

export function ReconciliationRecovery() {
  const back = useDetailBack("/work-items", "返回待办收件箱");
  return (
    <PageShell width="sm">
      <MobileHeaderBack back={back} />
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FileQuestion />
          </EmptyMedia>
          <EmptyTitle>未找到这条对账记录</EmptyTitle>
          <EmptyDescription>记录地址无效或已被归档清理。</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Link to={back.to} state={back.state} className={buttonVariants({ variant: "outline" })}>
            <ArrowLeft data-icon="inline-start" />
            {back.label}
          </Link>
        </EmptyContent>
      </Empty>
    </PageShell>
  );
}

function ConflictDetailPage({ resourceId }: { resourceId: string }) {
  const api = useWorkspaceApi();
  const back = useDetailBack("/work-items", "返回待办收件箱");

  const query = useQuery({
    queryKey: ["conflict", resourceId],
    queryFn: ({ signal }) =>
      result(api.getLedgerConflict({ path: { conflictId: resourceId }, signal })),
  });

  return (
    <PageShell width="lg">
      <MobileHeaderBack back={back} />
      {!query.data && (
        <div className="hidden md:flex">
          <BackLink back={back} />
        </div>
      )}
      <QueryView query={query}>
        {({ data }) => (
          <ConflictDetailContent
            data={data}
            back={back}
            refreshing={query.isFetching}
          />
        )}
      </QueryView>
    </PageShell>
  );
}

function ConflictDetailContent({
  data,
  back,
  refreshing,
}: {
  data: LedgerConflictDetail;
  back: ListReturn;
  refreshing: boolean;
}) {
  const api = useWorkspaceApi();
  const successToast = useSuccessToast();
  const [confirmOpen, setConfirmOpen] = useState(false);

  const conflict = data.conflict;
  const conflictIgnored = conflict.status === "OPEN" && conflict.reminder_ignored;
  const canResolve =
    conflict.status === "OPEN" && conflict.conflict_type !== "RAW_PAGE_VARIANT";
  const action =
    conflict.conflict_type === "DUPLICATE_EXTERNAL_ID"
      ? "KEEP_EXISTING"
      : "ACKNOWLEDGE_ISOLATED";
  const reminder = useReminderVisibilityAction({
    type: "LEDGER_CONFLICT",
    resourceId: conflict.conflict_id,
    ignored: conflictIgnored,
    enabled: conflict.status === "OPEN",
    onRefresh: refreshFinancialRecords,
  });
  const hasComparison = Boolean(data.incoming_event || data.existing_ledger_entry);

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <MobileHeaderActions>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="刷新"
          title="刷新"
          disabled={refreshing}
          onClick={() => void refreshReconciliationDetails()}
        >
          <RefreshCw aria-hidden="true" className={cn(refreshing && "animate-spin")} />
        </Button>
      </MobileHeaderActions>

      {(canResolve || reminder.action) && (
        <MobileBottomActionBar aria-label="冲突处理主要操作">
          {canResolve && (
            <Button
              type="button"
              className="min-h-10 min-w-0 flex-1"
              onClick={() => setConfirmOpen(true)}
            >
              <span className="truncate">{label(action)}</span>
            </Button>
          )}
          {reminder.action && (
            <Button
              type="button"
              variant="outline"
              className={cn("min-h-10 shrink-0", !canResolve && "flex-1")}
              disabled={reminder.action.disabled}
              onClick={(e) => reminder.action?.onSelect?.(e.currentTarget)}
            >
              {conflictIgnored ? (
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
        title={label(conflict.conflict_type)}
        badge={
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusPill
              tone={
                conflict.status === "OPEN" && !conflictIgnored
                  ? "danger"
                  : "neutral"
              }
            >
              {conflict.status === "OPEN" ? "待处理" : statusLabel(conflict.status)}
            </StatusPill>
            {conflictIgnored && (
              <StatusPill tone="neutral" dot={false}>
                提醒已忽略
              </StatusPill>
            )}
          </div>
        }
        description={`发现于 ${dateTime(conflict.created_at)}${conflict.resolved_at ? ` · 处理于 ${dateTime(conflict.resolved_at)}` : ""}`}
        keepDescriptionOnMobile
        hideActionsOnMobile
        actions={
          <>
            {canResolve && (
              <Button type="button" size="sm" onClick={() => setConfirmOpen(true)}>
                {label(action)}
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
                {conflictIgnored ? (
                  <Eye data-icon="inline-start" />
                ) : (
                  <EyeOff data-icon="inline-start" />
                )}
                {reminder.action.label}
              </Button>
            )}
            <PageRefreshButton
              busy={refreshing}
              onClick={() => void refreshReconciliationDetails()}
            />
          </>
        }
      />

      <DetailTwoColumn
        main={
          <Card>
            <CardHeader>
              <CardTitle>
                {hasComparison ? "账单差异对照" : "查账批次变动说明"}
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {hasComparison ? (
                <ConflictComparison detail={data} />
              ) : (
                <>
                  <p className="text-sm leading-relaxed text-muted-foreground">
                    {conflict.conflict_type === "RAW_PAGE_VARIANT"
                      ? "同一时间窗内支付宝返回的原始账单分页内容与历史抓取结果存在差异，系统已保留原始快照供核查；该类型属于分页级提示，无单笔字段对照记录。"
                      : "此冲突记录不包含可逐字段比对的单笔入账或历史流水快照，请结合查账批次元数据核对。"}
                  </p>
                  {data.raw_page && (
                    <div className="divide-y rounded-lg border bg-muted/20 px-4 py-1">
                      <MetaRow
                        label="查账时间窗"
                        value={`${dateTime(data.raw_page.window_start)} ~ ${dateTime(data.raw_page.window_end)}`}
                      />
                      <MetaRow
                        label="分页编号"
                        value={String(data.raw_page.page_no)}
                        mono
                      />
                      <MetaRow
                        label="原始页记录 ID"
                        value={data.raw_page.raw_page_id}
                        mono
                        copyValue={data.raw_page.raw_page_id}
                      />
                    </div>
                  )}
                </>
              )}
            </CardContent>
          </Card>
        }
        rail={
          <Card size="sm">
            <CardHeader>
              <CardTitle>冲突与抓取元数据</CardTitle>
            </CardHeader>
            <CardContent className="divide-y">
              <MetaRow
                label="冲突编号"
                value={conflict.conflict_id}
                mono
                copyValue={conflict.conflict_id}
              />
              {conflict.external_event_id && (
                <MetaRow
                  label="支付宝流水号"
                  value={conflict.external_event_id}
                  mono
                  copyValue={conflict.external_event_id}
                />
              )}
              {conflict.existing_ledger_entry_id && (
                <MetaRow
                  label="关联已有流水"
                  value={
                    <Link
                      global
                      to={`/reconciliation/transactions/${encodeURIComponent(conflict.existing_ledger_entry_id)}`}
                      className="text-xs font-medium underline underline-offset-4"
                    >
                      查看流水 →
                    </Link>
                  }
                />
              )}
              {data.raw_page && (
                <>
                  <MetaRow
                    label="抓取时间"
                    value={dateTime(data.raw_page.received_at)}
                  />
                  <MetaRow
                    label="支付宝验签"
                    value={
                      <StatusPill
                        tone={data.raw_page.signature_verified ? "success" : "danger"}
                        dot={false}
                      >
                        {data.raw_page.signature_verified ? "验签通过" : "验签未通过"}
                      </StatusPill>
                    }
                  />
                </>
              )}
              {conflict.status !== "OPEN" && (
                <>
                  {conflict.resolution_action && (
                    <MetaRow
                      label="处理动作"
                      value={label(conflict.resolution_action)}
                    />
                  )}
                  {conflict.resolved_at && (
                    <MetaRow
                      label="处理时间"
                      value={dateTime(conflict.resolved_at)}
                    />
                  )}
                  {data.resolution_operation && (
                    <>
                      <MetaRow
                        label="操作人"
                        value={
                          data.resolution_operation.actor_id ??
                          (data.resolution_operation.actor_type === "ADMIN"
                            ? "管理员"
                            : "系统")
                        }
                      />
                      {data.resolution_operation.reason && (
                        <MetaRow
                          label="处理理由"
                          value={data.resolution_operation.reason}
                          multiline={data.resolution_operation.reason.length > 14}
                        />
                      )}
                    </>
                  )}
                </>
              )}
            </CardContent>
          </Card>
        }
      />

      {confirmOpen && (
        <ReasonDialog
          title={label(action)}
          description={
            action === "KEEP_EXISTING"
              ? "保留已有流水记录，忽略本次冲突返回。"
              : "维持该异常记录隔离状态并关闭此冲突提醒。"
          }
          action="确认处理"
          onClose={() => setConfirmOpen(false)}
          execute={(reason, operationId, signal) =>
            result(
              api.resolveLedgerConflict({
                path: { conflictId: conflict.conflict_id },
                signal,
                body: { conflict_operation_id: operationId, action, reason },
              }),
            )
          }
          onSuccess={() => {
            setConfirmOpen(false);
            successToast("冲突已处理");
            void refreshFinancialRecords();
          }}
        />
      )}
    </div>
  );
}

function ExceptionDetailPage({ resourceId }: { resourceId: string }) {
  const api = useWorkspaceApi();
  const back = useDetailBack("/work-items", "返回待办收件箱");
  const query = useQuery({
    queryKey: ["exception", resourceId],
    queryFn: ({ signal }) =>
      result(api.getFinancialException({ path: { exceptionId: resourceId }, signal })),
  });

  return (
    <PageShell width="lg">
      <MobileHeaderBack back={back} />
      {!query.data && (
        <div className="hidden md:flex">
          <BackLink back={back} />
        </div>
      )}
      <QueryView query={query}>
        {({ data: exception }) => (
          <ExceptionDetailBody
            exception={exception}
            back={back}
            refreshing={query.isFetching}
            onRefresh={() => void query.refetch()}
          />
        )}
      </QueryView>
    </PageShell>
  );
}

function ExceptionDetailBody({
  exception,
  back,
  refreshing,
  onRefresh,
}: {
  exception: FinancialException;
  back: ListReturn;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const api = useWorkspaceApi();
  const orderQuery = useQuery({
    queryKey: ["order", exception.order_id],
    enabled: Boolean(exception.order_id),
    queryFn: ({ signal }) =>
      result(api.getAdministratorOrder({ path: { orderId: exception.order_id! }, signal })),
  });
  const order = orderQuery.data?.data;
  const ledgerSummary = exception.context?.ledger_entry_summary ?? null;
  const retired = ["UNMATCHED_DEBIT", "UNLINKED_REFUND"].includes(
    exception.exception_type,
  );
  const isSettlementReversed =
    exception.exception_type === "RECONCILIATION_CONFLICT" &&
    exception.details.reason === "settlement_reversed";
  const orderRefunded = Boolean(
    order && (order.refund_mark.marked || order.refund.status !== "NONE"),
  );
  const orderEligible =
    !exception.order_id ||
    (order != null &&
      !orderRefunded &&
      (order.payment.status === "UNPAID" || order.payment.status === "DISPUTED"));
  const ledgerEligible =
    isSettlementReversed || !ledgerSummary || ledgerSummary.direction === "CREDIT";
  const canAssociate =
    !retired &&
    exception.status === "OPEN" &&
    orderEligible &&
    ledgerEligible;

  const isDisputed = order?.payment.status === "DISPUTED";
  const reminderIgnored = exception.status === "OPEN" && !retired && exception.reminder_ignored;
  const reminder = useReminderVisibilityAction({
    type: "FINANCIAL_EXCEPTION",
    resourceId: exception.exception_id,
    ignored: reminderIgnored,
    enabled: exception.status === "OPEN" && !retired,
    onRefresh: refreshFinancialRecords,
  });

  const associate = useAssociateIncome({
    orderId: exception.order_id ?? "",
    ledgerId: isSettlementReversed ? "" : (exception.ledger_entry_id ?? ""),
    orderLabel: order?.product_name,
    orderSubtitle: order
      ? `应付 ${money(order.payable_amount_cents)} · #${order.merchant_order_no}`
      : undefined,
    orderAmountCents: order?.payable_amount_cents ?? null,
    ledgerLabel:
      !isSettlementReversed && ledgerSummary
        ? `${money(ledgerSummary.amount_cents)} · ${ledgerSummary.other_account || dateTime(ledgerSummary.occurred_at)}`
        : undefined,
    ledgerSubtitle:
      !isSettlementReversed && ledgerSummary
        ? `${dateTime(ledgerSummary.occurred_at)} · ${ledgerSummary.provider_order_no || ledgerSummary.external_event_id}`
        : undefined,
    ledgerAmountCents: !isSettlementReversed ? (ledgerSummary?.amount_cents ?? null) : null,
    isDisputed,
    actionLabel: isDisputed ? "重新核对并确认收款" : "人工关联收款",
    resetKey: `${exception.status}:${order?.version ?? 0}`,
  });

  const resolutionText = exceptionResolution(exception);
  const stateTone =
    retired || reminderIgnored
      ? "neutral"
      : exception.status === "RESOLVED"
        ? "success"
        : "warning";

  const isRefreshingAll = refreshing || orderQuery.isFetching;

  return (
    <div className="flex flex-col gap-6">
      <MobileHeaderActions>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="刷新"
          title="刷新"
          disabled={isRefreshingAll}
          onClick={() => {
            onRefresh();
            if (exception.order_id) void orderQuery.refetch();
          }}
        >
          <RefreshCw aria-hidden="true" className={cn(isRefreshingAll && "animate-spin")} />
        </Button>
      </MobileHeaderActions>

      {(canAssociate || reminder.action) && (
        <MobileBottomActionBar aria-label="异常处理主要操作">
          {canAssociate &&
            ("to" in associate.action && associate.action.to ? (
              <Link
                global={associate.action.global}
                to={associate.action.to}
                className={buttonVariants({ className: "min-h-10 min-w-0 flex-1" })}
              >
                <Link2 data-icon="inline-start" />
                <span className="truncate">{associate.action.label}</span>
              </Link>
            ) : (
              <Button
                type="button"
                className="min-h-10 min-w-0 flex-1"
                disabled={associate.action.disabled}
                onClick={(e) => {
                  if ("onSelect" in associate.action && associate.action.onSelect) {
                    associate.action.onSelect(e.currentTarget);
                  }
                }}
              >
                <Link2 data-icon="inline-start" />
                <span className="truncate">{associate.action.label}</span>
              </Button>
            ))}
          {reminder.action && (
            <Button
              type="button"
              variant="outline"
              className={cn("min-h-10 shrink-0", !canAssociate && "flex-1")}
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
        title={label(exception.exception_type)}
        badge={
          <StatusPill tone={stateTone}>
            {exceptionStateLabel(exception)}
          </StatusPill>
        }
        description={exceptionExplanation(exception)}
        keepDescriptionOnMobile
        hideActionsOnMobile
        actions={
          <>
            {canAssociate &&
              ("to" in associate.action && associate.action.to ? (
                <Link
                  global={associate.action.global}
                  to={associate.action.to}
                  className={buttonVariants({ size: "sm" })}
                >
                  <Link2 data-icon="inline-start" />
                  {associate.action.label}
                </Link>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  disabled={associate.action.disabled}
                  onClick={(e) => {
                    if ("onSelect" in associate.action && associate.action.onSelect) {
                      associate.action.onSelect(e.currentTarget);
                    }
                  }}
                >
                  <Link2 data-icon="inline-start" />
                  {associate.action.label}
                </Button>
              ))}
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
            <PageRefreshButton
              busy={refreshing || orderQuery.isFetching}
              onClick={() => {
                onRefresh();
                if (exception.order_id) void orderQuery.refetch();
              }}
            />
          </>
        }
      />

      <DetailTwoColumn
        main={
          <>
            {exception.status === "RESOLVED" && (resolutionText || exception.resolved_at) && (
              <Alert className="rounded-xl px-4 py-3">
                <AlertDescription>
                  {resolutionText ?? "该账务异常已处理完成。"}
                  {exception.resolved_at ? `（处理于 ${dateTime(exception.resolved_at)}）` : ""}
                </AlertDescription>
              </Alert>
            )}
            {(exception.order_id || !ledgerSummary) && (
              <Card>
                <CardHeader>
                  <CardTitle>关联业务订单</CardTitle>
                </CardHeader>
                <CardContent className="divide-y">
                  {!exception.order_id ? (
                    <p className="text-sm text-muted-foreground">尚未关联业务订单</p>
                  ) : order ? (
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
                      <MetaRow label="应付金额" value={money(order.payable_amount_cents)} />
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
                          to={`/orders/${encodeURIComponent(exception.order_id)}`}
                          className="font-mono text-xs underline underline-offset-4"
                        >
                          {exception.order_id}
                        </Link>
                      }
                      copyValue={exception.order_id}
                    />
                  )}
                </CardContent>
              </Card>
            )}

            {ledgerSummary && (
              <Card>
                <CardHeader>
                  <CardTitle>
                    {ledgerSummary.direction === "CREDIT" && !retired
                      ? "关联收入流水摘要"
                      : "原始流水记录摘要"}
                  </CardTitle>
                </CardHeader>
                <CardContent className="divide-y">
                  <MetaRow
                    label={ledgerSummary.direction === "CREDIT" ? "入账金额" : "交易金额"}
                    value={`${ledgerSummary.direction === "CREDIT" ? "+" : "-"}${money(ledgerSummary.amount_cents)}`}
                  />
                  <MetaRow label="收支方向" value={statusLabel(ledgerSummary.direction)} />
                  <MetaRow label="交易对方" value={ledgerSummary.other_account || "未提供"} />
                  <MetaRow label="交易时间" value={dateTime(ledgerSummary.occurred_at)} />
                  <MetaRow
                    label="支付宝单号"
                    value={ledgerSummary.provider_order_no || ledgerSummary.external_event_id}
                    mono
                    copyValue={ledgerSummary.provider_order_no || ledgerSummary.external_event_id}
                  />
                  {ledgerSummary.memo && (
                    <MetaRow
                      label="支付宝备注"
                      value={ledgerSummary.memo}
                      multiline={ledgerSummary.memo.length > 14}
                    />
                  )}
                </CardContent>
              </Card>
            )}
          </>
        }
        rail={
          <Card size="sm">
            <CardHeader>
              <CardTitle>异常标识</CardTitle>
            </CardHeader>
            <CardContent className="divide-y">
              <MetaRow
                label="异常编号"
                value={exception.exception_id}
                mono
                copyValue={exception.exception_id}
              />
              {exception.ledger_entry_id && (
                <MetaRow
                  label="关联流水"
                  value={
                    <Link
                      global
                      to={`/reconciliation/transactions/${encodeURIComponent(exception.ledger_entry_id)}`}
                      className="font-mono text-xs underline underline-offset-4"
                    >
                      查看流水 →
                    </Link>
                  }
                />
              )}
              <MetaRow label="发现时间" value={dateTime(exception.created_at)} />
              {exception.resolved_at && (
                <MetaRow label="处理时间" value={dateTime(exception.resolved_at)} />
              )}
            </CardContent>
          </Card>
        }
      />
      {associate.dialog}
    </div>
  );
}

function MatchDetailPage({ resourceId }: { resourceId: string }) {
  const { clientId } = useWorkspace();
  const location = useLocation();
  const api = useWorkspaceApi();
  const back = useDetailBack("/orders", "返回列表");
  const query = useQuery({
    queryKey: ["match", resourceId],
    queryFn: ({ signal }) =>
      result(api.getPaymentMatch({ path: { paymentMatchId: resourceId }, signal })),
  });

  return (
    <PageShell width="sm">
      <MobileHeaderBack back={back} />
      {!query.data && (
        <div className="hidden md:flex">
          <BackLink back={back} />
        </div>
      )}
      <QueryView query={query}>
        {({ data }) => {
          if (!clientId) {
            return (
              <Navigate
                replace
                to={{
                  pathname: `/reconciliation/transactions/${encodeURIComponent(data.ledger_entry_id)}`,
                  search: location.search,
                }}
                state={location.state}
              />
            );
          }
          return (
            <MatchDetailContent
              data={data}
              back={back}
              refreshing={query.isFetching}
              onRefresh={() => void query.refetch()}
            />
          );
        }}
      </QueryView>
    </PageShell>
  );
}

function MatchDetailContent({
  data,
  back,
  refreshing,
  onRefresh,
}: {
  data: PaymentMatchDetail;
  back: ListReturn;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const reverse = useReverseMatch(data, true);
  const tradeNo = data.ledger_entry.provider_order_no || data.ledger_entry.external_event_id;
  return (
    <div className="flex min-w-0 flex-col gap-6">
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
      {reverse.action && (
        <MobileBottomActionBar aria-label="收款关联主要操作">
          <Button
            type="button"
            variant="outline"
            className="min-h-10 min-w-0 flex-1 text-destructive hover:bg-destructive/10 hover:text-destructive"
            disabled={reverse.action.disabled}
            onClick={(e) => reverse.action?.onSelect?.(e.currentTarget)}
          >
            {reverse.action.label}
          </Button>
        </MobileBottomActionBar>
      )}
      <PageHeader
        back={back}
        title={`收款关联 · ${money(data.ledger_entry.amount_cents)}`}
        badge={
          <StatusPill tone={data.status === "SETTLED" ? "success" : "neutral"}>
            {data.status === "SETTLED" ? "已关联" : "已撤销"}
          </StatusPill>
        }
        hideActionsOnMobile
        actions={
          <>
            {reverse.action && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                disabled={reverse.action.disabled}
                onClick={(e) => reverse.action?.onSelect?.(e.currentTarget)}
              >
                {reverse.action.label}
              </Button>
            )}
            <PageRefreshButton busy={refreshing} onClick={onRefresh} />
          </>
        }
      />
      <Card>
        <CardContent className="divide-y">
          <MetaRow
            label="关联订单"
            value={
              <Link
                to={`/orders/${encodeURIComponent(data.order_id)}`}
                className="font-medium underline underline-offset-4"
              >
                {data.order.product_name}
              </Link>
            }
          />
          <MetaRow
            label="商户单号"
            value={data.order.merchant_order_no}
            mono
            copyValue={data.order.merchant_order_no}
          />
          <MetaRow label="应付金额" value={money(data.order.payable_amount_cents)} />
          <MetaRow label="关联方式" value={statusLabel(data.evidence_type)} />
          <MetaRow label="交易对方" value={data.ledger_entry.other_account || "—"} />
          <MetaRow
            label="支付宝单号"
            value={tradeNo}
            mono
            copyValue={tradeNo}
          />
          <MetaRow label="入账时间" value={dateTime(data.ledger_entry.occurred_at)} />
          <MetaRow label="关联建立时间" value={dateTime(data.created_at)} />
          {data.ledger_entry.memo && (
            <MetaRow
              label="支付宝备注"
              value={data.ledger_entry.memo}
              multiline={data.ledger_entry.memo.length > 14}
            />
          )}
          {data.creation_operation.reason && (
            <MetaRow
              label="关联说明"
              value={data.creation_operation.reason}
              multiline={data.creation_operation.reason.length > 14}
            />
          )}
          {data.status === "REVERSED" && data.resolved_at && (
            <MetaRow label="撤销时间" value={dateTime(data.resolved_at)} />
          )}
          {data.status === "REVERSED" && data.resolution_operation?.reason && (
            <MetaRow
              label="撤销说明"
              value={data.resolution_operation.reason}
              multiline={data.resolution_operation.reason.length > 14}
            />
          )}
        </CardContent>
      </Card>
      {reverse.dialog}
    </div>
  );
}
