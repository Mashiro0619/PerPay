import { useCallback, useId, useMemo, useState } from "react";
import { useIsFetching, useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  LineChart as LineChartIcon,
  Plus,
  RefreshCw,
  Table2,
} from "lucide-react";
import { Navigate, useLocation } from "react-router";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  XAxis,
  YAxis,
} from "recharts";
import {
  refreshOperationalData,
  type SystemAnalytics,
  type SystemStatus,
} from "@/api/client";
import { MobileHeaderActions } from "@/components/site-header";
import { SystemStatusBoundary } from "@/features/system-status";
import { useOverview } from "@/features/overview/use-overview";
import { useSiteOverview } from "@/hooks/use-site-overview";
import {
  accountHealth,
  accountState,
  accountStateTone,
  alipayAccountsQuery,
  isAccountProductionReady,
} from "@/lib/alipay-accounts";
import { count, dateTime, money } from "@/lib/format";
import {
  deferredInstance,
  isOnboardingDeferred,
  onboardingPath,
} from "@/lib/onboarding";
import { cn } from "@/lib/utils";
import { Link, useNavigate } from "@/navigation";
import { useListReturnRestoration } from "@/lib/list-return";
import { useWorkspace } from "@/workspace";
import { SiteHoverLink } from "@/components/admin/entity-hover-cards";
import { PageHeader, PageRefreshButton, PageShell, shouldIgnoreRowClick } from "@/components/admin/page-shell";
import { OrderStatusPill, StatusPill, WorkItemTypePill } from "@/components/admin/status-pill";
import { ErrorNotice, ReadPausedNotice } from "@/components/request-state";
import { TestPaymentButton } from "@/components/test-payment-provider";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { workItemTitle } from "@/lib/labels";

function collectionReadinessReason(ledger: SystemStatus["ledger"]) {
  if (!ledger.enabled || ledger.state === "stopped") return "自动查账服务未运行";
  if (ledger.last_success_at === null)
    return "尚未完成首次支付宝查账，请核查收款渠道配置";
  const age = ledger.last_success_age_milliseconds;
  const maximumAge = ledger.maximum_success_age_milliseconds;
  if (typeof age === "number" && typeof maximumAge === "number" && age > maximumAge)
    return "最近一次查账成功时间已超出安全阈值";
  return "收款查账暂未就绪";
}

function formatAgeSeconds(ms: number | null | undefined): string {
  if (typeof ms !== "number" || ms < 0) return "未记录";
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec} 秒前`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} 分钟前`;
  return `${Math.round(min / 60)} 小时前`;
}

const chartConfig = {
  amount: { label: "确认金额 (元)", color: "var(--chart-1)" },
  confirmations: { label: "确认笔数", color: "var(--chart-1)" },
} satisfies ChartConfig;

export default function Dashboard() {
  return (
    <SystemStatusBoundary>
      <DashboardContent />
    </SystemStatusBoundary>
  );
}

function DashboardContent() {
  const navigate = useNavigate();
  const {
    clientId,
    range,
    analytics,
    settings,
    status,
    orders,
    work,
    workSummary,
    unavailable,
    checking,
    changeRange,
  } = useOverview();
  const { site } = useWorkspace();
  const location = useLocation();
  const fetchingAny = useIsFetching({ queryKey: ["analytics"] }) > 0;

  const [activeMetric, setActiveMetric] = useState<"amount" | "confirmations">("amount");
  const [chartMode, setChartMode] = useState<"area" | "bar" | "table">("area");

  const accountsQuery = useQuery({
    ...alipayAccountsQuery,
    enabled: !clientId,
  });

  const siteOverview = useSiteOverview(range, 10, "amount", !clientId);

  const handleRestoreUiState = useCallback(
    (ui: { activeMetric?: unknown; chartMode?: unknown }) => {
      if (ui.activeMetric === "amount" || ui.activeMetric === "confirmations") {
        setActiveMetric(ui.activeMetric);
      }
      if (ui.chartMode === "area" || ui.chartMode === "bar" || ui.chartMode === "table") {
        setChartMode(ui.chartMode);
      }
    },
    [],
  );

  const { recordAttrs, rememberBeforeLeave, clearRecent } = useListReturnRestoration<{
    activeMetric: "amount" | "confirmations";
    chartMode: "area" | "bar" | "table";
  }>({
    ready: Boolean(
      (!analytics.isPlaceholderData && analytics.data) ||
        orders.data ||
        (!clientId && accountsQuery.data),
    ),
    notifyWhenMissing: false,
    onRestoreUiState: handleRestoreUiState,
    filterSignature: `${clientId ?? "global"}:${range}`,
  });

  const uiSnapshot = useMemo(
    () => ({ activeMetric, chartMode }),
    [activeMetric, chartMode],
  );

  const instanceId = status.data?.data.instance_id;
  if (
    !clientId &&
    settings.data &&
    !settings.isError &&
    !settings.data.data.completion.complete &&
    instanceId &&
    deferredInstance(location.state) !== instanceId &&
    !isOnboardingDeferred(instanceId)
  ) {
    return <Navigate to={onboardingPath()} replace />;
  }

  const state = status.data?.data;
  const blocked =
    state &&
    (state.status === "not_ready" ||
      !state.configured ||
      !state.database.ok ||
      !state.ledger.collection_ready ||
      !state.reconciliation.confirmation_ready);
  const reason = !state?.configured
    ? "收款渠道与网站配置尚未完成"
    : !state.database.ok
      ? "主数据库暂不可用"
      : !state.ledger.collection_ready
        ? collectionReadinessReason(state.ledger)
        : !state.reconciliation.confirmation_ready
          ? "自动对账确认未就绪，请检查服务状态"
          : "收款服务尚未就绪";

  const data = analytics.isPlaceholderData ? undefined : analytics.data?.data;
  const workPending = clientId
    ? workSummary.isPending
    : checking || status.isPending;
  const workError = clientId
    ? workSummary.isError
    : unavailable || status.isError || (Boolean(state) && state?.work_items == null);
  const workTotal: number | null =
    workPending || workError
      ? null
      : clientId
        ? !workSummary.isPlaceholderData
          ? (workSummary.data?.data?.total ?? 0)
          : null
        : (state?.work_items?.total ?? null);

  const firstOrder =
    orders.isSuccess &&
    !orders.isPlaceholderData &&
    orders.data.data.length === 0 &&
    data?.orders.created === 0 &&
    data.confirmations.count === 0;

  const siteConfiguration = site?.data?.data.configuration;
  const collectionConfigured = settings.data?.data.completion.complete;
  const sitePaused = siteConfiguration?.accepting_orders === false;
  const siteNeedsAccount =
    !!siteConfiguration && !siteConfiguration.collection?.accounts.length;
  const hasZeroSites =
    !clientId &&
    siteOverview.query.isSuccess &&
    (siteOverview.latest?.total_sites ?? siteOverview.sites.length) === 0;
  const canStartTestPayment = Boolean(
    collectionConfigured &&
      !blocked &&
      (!clientId ? !hasZeroSites : !sitePaused && !siteNeedsAccount),
  );
  const showBlockingBanner =
    (!checking && blocked) || Boolean(clientId && (siteNeedsAccount || sitePaused));
  const workBreakdown =
    !clientId && state?.work_items
      ? [
          state.work_items.financial_exceptions > 0 &&
            `异常 ${count(state.work_items.financial_exceptions)}`,
          state.work_items.ledger_conflicts > 0 &&
            `冲突 ${count(state.work_items.ledger_conflicts)}`,
          state.work_items.notification_failures > 0 &&
            `回调 ${count(state.work_items.notification_failures)}`,
        ]
          .filter(Boolean)
          .join(" · ") || null
      : null;

  return (
    <PageShell width="xl" data-overview-layout>
      {clientId ? (
        <MobileHeaderActions>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="刷新"
            title="刷新"
            disabled={fetchingAny}
            onClick={() => {
              clearRecent();
              void refreshOperationalData();
            }}
          >
            <RefreshCw
              aria-hidden="true"
              className={fetchingAny ? "animate-spin" : undefined}
            />
          </Button>
        </MobileHeaderActions>
      ) : (
        <>
          <MobileHeaderActions>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="刷新"
              title="刷新"
              disabled={fetchingAny}
              onClick={() => {
                clearRecent();
                void refreshOperationalData();
              }}
            >
              <RefreshCw
                aria-hidden="true"
                className={fetchingAny ? "animate-spin" : undefined}
              />
            </Button>
            <TestPaymentButton
              variant="ghost"
              size="icon"
              iconOnly
              aria-label="发起测试收款"
              title="发起测试收款"
              disabled={!canStartTestPayment}
            >
              发起测试收款
            </TestPaymentButton>
          </MobileHeaderActions>
          <PageHeader
            title="经营概览"
            description="实时汇总支付宝查账确认收款、在途订单与接入网站动态。"
            hideActionsOnMobile
            actions={
              <>
                <PageRefreshButton
                  busy={fetchingAny}
                  onClick={() => {
                    clearRecent();
                    void refreshOperationalData();
                  }}
                />
                <TestPaymentButton
                  size="sm"
                  variant="default"
                  disabled={!canStartTestPayment}
                >
                  发起测试收款
                </TestPaymentButton>
              </>
            }
          />
        </>
      )}

      <ErrorNotice
        scope="page"
        error={settings.error}
        retry={() => void settings.refetch()}
      />

      {/* Conditional High-Signal Banners: Invisible when everything is healthy */}
      {!checking && blocked ? (
        <Alert variant="destructive" className="rounded-xl px-4 py-3">
          <AlertCircle />
          <AlertTitle>{clientId ? "当前收款链路未就绪" : "网关已暂停接收新订单"}</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{reason}</span>
            <Link
              global
              to={
                settings.data && !settings.data.data.completion.complete
                  ? onboardingPath()
                  : "/system"
              }
              className={buttonVariants({ variant: "outline", size: "xs" })}
            >
              {settings.data && !settings.data.data.completion.complete
                ? "完成首次配置"
                : "前往服务自检"}
              <ArrowRight data-icon="inline-end" />
            </Link>
          </AlertDescription>
        </Alert>
      ) : null}

      {clientId && (siteNeedsAccount || sitePaused) && (
        <Alert className="rounded-xl px-4 py-3">
          <AlertCircle />
          <AlertTitle>
            {siteNeedsAccount ? "本站尚未绑定收款账号" : "本站当前已暂停接收新订单"}
          </AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>
              {siteNeedsAccount
                ? "请前往「收款账号分配」勾选至少一个已就绪的生产环境支付宝账号，否则无法创建新订单。"
                : "新订单创建接口已暂停，原有订单的查账与回调仍正常运行。"}
            </span>
            <Link
              global
              to={`/sites/${encodeURIComponent(clientId)}/settings/${siteNeedsAccount ? "collection" : "basic"}`}
              className={buttonVariants({ variant: "outline", size: "xs" })}
            >
              {siteNeedsAccount ? "分配收款账号" : "前往基本设置"}
              <ArrowRight data-icon="inline-end" />
            </Link>
          </AlertDescription>
        </Alert>
      )}

      {firstOrder && !showBlockingBanner && (
        <Card className="border-dashed">
          <CardHeader>
            <CardTitle>准备迎接第一笔收款</CardTitle>
            <CardDescription>
              {!collectionConfigured
                ? "请先连接一个支付宝收款账号并完成开放平台密钥配对，随后即可为业务网站接单。"
                : blocked
                  ? "收款链路暂未就绪，请先处理上方提示的运行异常后再发起测试收款。"
                  : !clientId
                    ? hasZeroSites
                      ? "收款渠道已就绪，先创建首个商户网站获取 API 密钥与收银台配置。"
                      : "收款渠道已就绪，现在可以创建业务网站或直接发起一笔真实测试收款验证全链路。"
                    : siteNeedsAccount
                      ? "本站尚未绑定收款渠道，请前往「收款账号分配」勾选可用支付宝号。"
                      : sitePaused
                        ? "本站当前处于暂停接单状态，在基本设置中开启后即可接收新订单。"
                        : "本站配置已就绪，点击下方「测试本站收款」即可体验完整扫码与自动查账回调。"}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {!collectionConfigured ? (
              <Link global to={onboardingPath()} className={buttonVariants()}>
                进入首次配置向导
              </Link>
            ) : blocked ? (
              <Link global to="/system" className={buttonVariants({ variant: "outline" })}>
                前往服务自检
              </Link>
            ) : clientId && (siteNeedsAccount || sitePaused) ? (
              <Link
                global
                to={`/sites/${encodeURIComponent(clientId)}/settings/${siteNeedsAccount ? "collection" : "basic"}`}
                className={buttonVariants()}
              >
                {siteNeedsAccount ? "分配收款账号" : "前往基本设置"}
              </Link>
            ) : !clientId && hasZeroSites ? (
              <Link global to="/sites/new" className={buttonVariants()}>
                <Plus data-icon="inline-start" />
                新建商户网站
              </Link>
            ) : (
              <>
                <TestPaymentButton variant="default" disabled={!canStartTestPayment}>
                  {clientId ? "测试本站收款" : "发起测试收款"}
                </TestPaymentButton>
                {!clientId && (
                  <Link global to="/sites/new" className={buttonVariants({ variant: "outline" })}>
                    <Plus data-icon="inline-start" />
                    新建商户网站
                  </Link>
                )}
              </>
            )}
          </CardContent>
        </Card>
      )}

      {analytics.isPaused ? (
        <ReadPausedNotice retainedData={data !== undefined} />
      ) : (
        <ErrorNotice
          scope="page"
          error={analytics.error}
          retainedData={data !== undefined}
          retry={() => void analytics.refetch()}
        />
      )}

      {/* Unified Hero Analytics Card (KPI Strip + Interactive Chart) */}
      <HeroAnalyticsCard
        analytics={data}
        pending={analytics.isPending || analytics.isPlaceholderData}
        error={analytics.isError}
        range={range}
        onRangeChange={changeRange}
        workTotal={workTotal}
        workBreakdown={workBreakdown}
        workPending={workPending}
        workError={workError}
        clientId={clientId}
        activeMetric={activeMetric}
        onActiveMetricChange={setActiveMetric}
        chartMode={chartMode}
        onChartModeChange={setChartMode}
        onRefresh={
          clientId
            ? () => {
                clearRecent();
                void refreshOperationalData();
              }
            : undefined
        }
        refreshing={fetchingAny}
      />

      {/* Operational 7:5 Split */}
      <div className="grid min-w-0 grid-cols-1 items-start gap-6 xl:grid-cols-12">
        <Card className="min-w-0 xl:col-span-7">
          <CardHeader>
            <CardTitle>最新交易订单</CardTitle>
            <CardDescription>最近创建的收款单与实时确认状态</CardDescription>
            <CardAction>
              <Link
                to="/orders"
                className={buttonVariants({ variant: "ghost", size: "xs" })}
              >
                全部订单
                <ArrowUpRight data-icon="inline-end" />
              </Link>
            </CardAction>
          </CardHeader>
          <CardContent className="px-0 pb-0">
            {orders.isPending ? (
              <div className="flex flex-col gap-3 px-4 pb-4">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            ) : orders.error ? (
              <div className="px-4 pb-4">
                <ErrorNotice error={orders.error} retry={() => void orders.refetch()} />
              </div>
            ) : orders.data.data.length === 0 ? (
              <div className="px-4 pb-6">
                <Empty>
                  <EmptyHeader>
                    <EmptyTitle>暂无交易订单</EmptyTitle>
                    <EmptyDescription>新发起的收款订单将实时呈现在这里。</EmptyDescription>
                  </EmptyHeader>
                </Empty>
              </div>
            ) : (
              <>
                <div className="divide-y md:hidden" data-mobile-recent-orders>
                  {orders.data.data.slice(0, 8).map((order) => (
                    <Link
                      key={order.order_id}
                      to={`/orders/${encodeURIComponent(order.order_id)}`}
                      onClick={() => rememberBeforeLeave(order.order_id, uiSnapshot)}
                      {...recordAttrs(order.order_id)}
                      className="flex flex-col gap-1.5 px-4 py-3 transition-colors active:bg-muted/50"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <span className="line-clamp-2 min-w-0 flex-1 text-sm font-medium text-foreground">
                          {order.product_name}
                        </span>
                        <span className="shrink-0 text-sm font-semibold whitespace-nowrap text-foreground tabular-nums">
                          {money(order.payable_amount_cents)}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                        <OrderStatusPill
                          paymentStatus={order.payment.status}
                          checkoutStatus={order.checkout.status}
                          refundMarked={order.refund_mark.marked}
                        />
                        <span className="truncate tabular-nums">
                          {!clientId && order.site_name ? `${order.site_name} · ` : ""}
                          {dateTime(order.created_at).slice(5)}
                        </span>
                      </div>
                    </Link>
                  ))}
                </div>
                <div className="hidden md:block">
                  <Table className="table-fixed">
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-auto pl-4">
                      {clientId ? "商品 / 商户单号" : "商品 / 订单来源"}
                    </TableHead>
                    <TableHead className="w-[5.75rem] pr-3 text-right sm:w-[6.75rem]">应付金额</TableHead>
                    <TableHead className="w-[6.75rem] pr-4 pl-2 sm:w-[7.5rem] sm:pr-2 sm:pl-3">状态</TableHead>
                    <TableHead className="hidden w-28 pr-4 text-right sm:table-cell">创建时间</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {orders.data.data.slice(0, 8).map((order) => (
                    <TableRow
                      key={order.order_id}
                      {...recordAttrs(order.order_id)}
                      className="group cursor-pointer"
                      onClick={(event) => {
                        if (shouldIgnoreRowClick(event)) return;
                        rememberBeforeLeave(order.order_id, uiSnapshot);
                        void navigate(`/orders/${encodeURIComponent(order.order_id)}`);
                      }}
                    >
                      <TableCell className="min-w-0 overflow-hidden pl-4">
                        <Link
                          to={`/orders/${encodeURIComponent(order.order_id)}`}
                          onClick={() => rememberBeforeLeave(order.order_id, uiSnapshot)}
                          title={order.product_name}
                          className="block truncate font-medium text-foreground group-hover:underline"
                        >
                          {order.product_name}
                        </Link>
                        <div className="flex min-w-0 items-center gap-1.5 overflow-hidden text-xs text-muted-foreground">
                          {!clientId && (
                            <>
                              <SiteHoverLink
                                clientId={order.api_client_id}
                                name={order.site_name}
                                className="max-w-36 shrink-0 truncate text-muted-foreground hover:text-foreground hover:underline"
                              />
                              <span aria-hidden="true" className="shrink-0">·</span>
                            </>
                          )}
                          <span className="min-w-0 truncate font-mono">{order.merchant_order_no}</span>
                        </div>
                      </TableCell>
                      <TableCell className="pr-3 text-right font-medium whitespace-nowrap tabular-nums">
                        {money(order.payable_amount_cents)}
                      </TableCell>
                      <TableCell className="pr-4 pl-2 whitespace-nowrap sm:pr-2 sm:pl-3">
                        <OrderStatusPill
                          paymentStatus={order.payment.status}
                          checkoutStatus={order.checkout.status}
                          refundMarked={order.refund_mark.marked}
                        />
                      </TableCell>
                      <TableCell className="hidden pr-4 text-right text-xs whitespace-nowrap text-muted-foreground tabular-nums sm:table-cell">
                        {dateTime(order.created_at).slice(5)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        <div className="flex min-w-0 flex-col gap-6 xl:col-span-5">
          {!clientId ? (
            <>
              {/* Live Alipay Channel Heartbeat Card */}
              <Card>
                <CardHeader>
                  <CardTitle>收款渠道脉搏</CardTitle>
                  <CardDescription>
                    {state?.ledger.collection_ready
                      ? `查账心跳正常 · 最近成功 ${formatAgeSeconds(state.ledger.last_success_age_milliseconds)}`
                      : "请检查支付宝账号开放平台配置"}
                  </CardDescription>
                  <CardAction>
                    <Link
                      global
                      to="/settings/accounts"
                      className={buttonVariants({ variant: "ghost", size: "xs" })}
                    >
                      管理渠道
                      <ArrowUpRight data-icon="inline-end" />
                    </Link>
                  </CardAction>
                </CardHeader>
                <CardContent>
                  {accountsQuery.isPending ? (
                    <Skeleton className="h-16 w-full" />
                  ) : accountsQuery.error ? (
                    <ErrorNotice
                      error={accountsQuery.error}
                      retry={() => void accountsQuery.refetch()}
                    />
                  ) : (accountsQuery.data?.data.length ?? 0) === 0 ? (
                    <Empty>
                      <EmptyHeader>
                        <EmptyTitle>尚未添加支付宝账号</EmptyTitle>
                        <EmptyDescription>添加账号后即可自动轮询账单对账。</EmptyDescription>
                      </EmptyHeader>
                      <EmptyContent>
                        <Link
                          global
                          to="/settings/accounts/new"
                          className={buttonVariants({ size: "sm" })}
                        >
                          添加收款账号
                        </Link>
                      </EmptyContent>
                    </Empty>
                  ) : (
                    <div className="flex flex-col divide-y">
                      {accountsQuery.data!.data.map((account) => {
                        const ready = isAccountProductionReady(account);
                        const stateTone = accountStateTone(account);
                        return (
                          <Link
                            key={account.id}
                            global
                            to={`/settings/accounts/${encodeURIComponent(account.id)}`}
                            onClick={() => rememberBeforeLeave(account.id, uiSnapshot)}
                            {...recordAttrs(account.id)}
                            className="-mx-2 flex items-center justify-between gap-3 rounded-lg px-2 py-2.5 transition-colors hover:bg-muted/50"
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <span
                                className={cn(
                                  "size-2 shrink-0 rounded-full",
                                  ready
                                    ? "bg-emerald-500"
                                    : stateTone === "danger"
                                      ? "bg-destructive"
                                      : stateTone === "warning"
                                        ? "bg-amber-500"
                                        : "bg-muted-foreground/40",
                                )}
                              />
                              <div className="min-w-0">
                                <div className="truncate text-sm font-medium">
                                  {account.name}
                                </div>
                                <div className="truncate text-xs text-muted-foreground">
                                  {account.environment === "PRODUCTION" && account.configured
                                    ? account.sites.length > 0
                                      ? `服务 ${account.sites.length} 个网站 · ${accountHealth(account)}`
                                      : `暂未分配给网站 · ${accountHealth(account)}`
                                    : account.app_id
                                      ? `AppID ${account.app_id}`
                                      : accountState(account)}
                                </div>
                              </div>
                            </div>
                            <StatusPill tone={stateTone} dot={false}>
                              {accountState(account)}
                            </StatusPill>
                          </Link>
                        );
                      })}
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Top Merchant Sites Revenue Share */}
              <Card>
                <CardHeader>
                  <CardTitle>商户网站收款贡献</CardTitle>
                  <CardDescription>近 {range} 天各接入网站确认收款占比</CardDescription>
                  <CardAction>
                    <Link
                      global
                      to="/sites"
                      className={buttonVariants({ variant: "ghost", size: "xs" })}
                    >
                      网站目录
                      <ArrowUpRight data-icon="inline-end" />
                    </Link>
                  </CardAction>
                </CardHeader>
                <CardContent>
                  {siteOverview.pending ? (
                    <div className="flex flex-col gap-3">
                      <Skeleton className="h-10 w-full" />
                      <Skeleton className="h-10 w-full" />
                    </div>
                  ) : siteOverview.query.error ? (
                    <ErrorNotice
                      error={siteOverview.query.error}
                      retry={siteOverview.refresh}
                    />
                  ) : siteOverview.sites.length === 0 ? (
                    <Empty>
                      <EmptyHeader>
                        <EmptyTitle>暂无接入网站</EmptyTitle>
                        <EmptyDescription>创建商户网站以获取专属 API 密钥与收银台。</EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  ) : (
                    <SiteRevenueContribution
                      sites={siteOverview.sites}
                      range={range}
                      totalConfirmedCents={siteOverview.latest?.total_confirmed_amount_cents}
                    />
                  )}
                </CardContent>
              </Card>
            </>
          ) : (
            /* Single-Site Right Column: Site Triage Queue Preview */
            <Card>
              <CardHeader>
                <CardTitle>本站待办事项</CardTitle>
                <CardDescription>本站需人工核对的账务异常或失败回调</CardDescription>
                <CardAction>
                  <Link
                    to="/work-items"
                    className={buttonVariants({ variant: "ghost", size: "xs" })}
                  >
                    收件箱
                    <ArrowUpRight data-icon="inline-end" />
                  </Link>
                </CardAction>
              </CardHeader>
              <CardContent>
                {work.isPending ? (
                  <Skeleton className="h-20 w-full" />
                ) : work.error ? (
                  <ErrorNotice error={work.error} retry={() => void work.refetch()} />
                ) : (work.data?.data.length ?? 0) === 0 ? (
                  <div className="flex items-center gap-2.5 rounded-lg bg-emerald-500/8 px-3.5 py-3 text-sm text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 className="size-4 shrink-0" />
                    <span>本站当前无任何异常待办，一切运行顺畅。</span>
                  </div>
                ) : (
                  <div className="flex flex-col divide-y">
                    {work.data!.data.slice(0, 6).map((item) => {
                      const itemKey = `${item.type}:${item.resource_id}`;
                      return (
                      <Link
                        key={itemKey}
                        to={`/work-items?selected=${encodeURIComponent(itemKey)}`}
                        onClick={() => rememberBeforeLeave(itemKey, uiSnapshot)}
                        {...recordAttrs(itemKey)}
                        className="-mx-2 flex items-center justify-between gap-3 rounded-lg px-2 py-2.5 transition-colors hover:bg-muted/50"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-sm font-medium">
                            {workItemTitle(item)}
                          </div>
                          <div className="truncate text-xs text-muted-foreground tabular-nums">
                            {dateTime(item.created_at)}
                          </div>
                        </div>
                        <WorkItemTypePill type={item.type} />
                      </Link>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </PageShell>
  );
}

function SiteRevenueContribution({
  sites,
  range,
  totalConfirmedCents,
}: {
  sites: ReadonlyArray<{
    client_id: string;
    name: string;
    accepting_orders: boolean;
    confirmed_amount_cents: number;
    work_items?: number;
  }>;
  range: 7 | 30 | 90;
  totalConfirmedCents?: number | undefined;
}) {
  const sorted = useMemo(
    () =>
      [...sites].sort(
        (a, b) => b.confirmed_amount_cents - a.confirmed_amount_cents,
      ),
    [sites],
  );
  const sumLoaded = sorted.reduce((acc, s) => acc + s.confirmed_amount_cents, 0);
  const totalAmount =
    typeof totalConfirmedCents === "number" && totalConfirmedCents >= sumLoaded
      ? totalConfirmedCents
      : sumLoaded;

  if (totalAmount === 0) {
    return (
      <p className="rounded-lg border border-dashed px-3.5 py-5 text-center text-xs text-muted-foreground">
        近 {range} 天暂无确认收款记录（共 {count(sorted.length)} 个接入网站）。
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3.5">
      {sorted.slice(0, 6).map((siteItem) => {
        const roundedPct = Math.round((siteItem.confirmed_amount_cents / totalAmount) * 100);
        const isTinyNonZero = siteItem.confirmed_amount_cents > 0 && roundedPct === 0;
        const pctLabel = isTinyNonZero ? "<1%" : `${roundedPct}%`;
        const progressValue = isTinyNonZero ? 1 : roundedPct;
        return (
          <div key={siteItem.client_id} className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between gap-2 text-sm">
              <div className="flex min-w-0 items-center gap-2">
                <SiteHoverLink
                  clientId={siteItem.client_id}
                  name={siteItem.name}
                  className="truncate font-medium text-foreground hover:underline"
                />
                {!siteItem.accepting_orders && (
                  <span className="shrink-0 text-[11px] text-muted-foreground">
                    已暂停
                  </span>
                )}
              </div>
              <div className="shrink-0 text-right tabular-nums">
                <span className="font-medium">
                  {money(siteItem.confirmed_amount_cents)}
                </span>
                <span className="ml-1.5 text-xs text-muted-foreground">
                  {pctLabel}
                </span>
              </div>
            </div>
            <Progress
              value={progressValue}
              aria-label={
                isTinyNonZero
                  ? `${siteItem.name} 收款占比不足 1%`
                  : `${siteItem.name} 收款占比 ${roundedPct}%`
              }
              className="h-1.5"
            />
          </div>
        );
      })}
    </div>
  );
}

function HeroAnalyticsCard({
  analytics,
  pending,
  error,
  range,
  onRangeChange,
  workTotal,
  workBreakdown,
  workPending,
  workError,
  clientId,
  activeMetric,
  onActiveMetricChange,
  chartMode,
  onChartModeChange,
  onRefresh,
  refreshing = false,
}: {
  analytics: SystemAnalytics | undefined;
  pending: boolean;
  error: boolean;
  range: 7 | 30 | 90;
  onRangeChange: (value: string) => void;
  workTotal: number | null;
  workBreakdown?: string | null | undefined;
  workPending: boolean;
  workError: boolean;
  clientId: string | null;
  activeMetric: "amount" | "confirmations";
  onActiveMetricChange: (metric: "amount" | "confirmations") => void;
  chartMode: "area" | "bar" | "table";
  onChartModeChange: (mode: "area" | "bar" | "table") => void;
  onRefresh?: (() => void) | undefined;
  refreshing?: boolean;
}) {
  const gradientId = useId().replace(/:/g, "");

  const today = analytics?.daily.at(-1);
  const everConfirmedOrders = analytics
    ? (analytics.orders.ever_confirmed ?? analytics.orders.confirmed + analytics.orders.disputed)
    : 0;
  const conversionRate =
    analytics && analytics.orders.created > 0
      ? Math.min(
          100,
          Math.round((everConfirmedOrders / analytics.orders.created) * 1000) / 10,
        )
      : null;
  const conversionTitle =
    analytics && analytics.orders.created > 0 && analytics.orders.disputed > 0
      ? `新建 ${count(analytics.orders.created)} 笔中曾确认 ${count(everConfirmedOrders)} 笔（当前有效 ${count(analytics.orders.confirmed)} 笔，争议 ${count(analytics.orders.disputed)} 笔）`
      : undefined;

  const series = useMemo(
    () =>
      (analytics?.daily ?? []).map((day) => ({
        date: day.date,
        shortDate: day.date.slice(5).replace("-", "/"),
        amount: Number((day.confirmed_amount_cents / 100).toFixed(2)),
        amountCents: day.confirmed_amount_cents,
        confirmations: day.confirmations,
        createdOrders: day.orders_created,
      })),
    [analytics],
  );

  return (
    <Card className="overflow-hidden py-0 gap-0">
      {/* Interactive 4-Column KPI Header Strip */}
      <div className="grid grid-cols-2 divide-x divide-y border-b lg:grid-cols-4 lg:divide-y-0">
        <Button
          type="button"
          variant="ghost"
          aria-pressed={activeMetric === "amount"}
          onClick={() => onActiveMetricChange("amount")}
          className={cn(
            "relative flex h-auto min-w-0 flex-col items-start justify-start gap-1 rounded-none border-0 px-3.5 py-3 text-left font-normal whitespace-normal transition-colors duration-(--motion-fast) hover:bg-muted/40 focus-visible:z-10 focus-visible:ring-inset active:scale-100! sm:gap-1.5 sm:px-5 sm:py-4",
            activeMetric === "amount" && "bg-muted/35",
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute inset-x-0 top-0 h-0.5 origin-center bg-foreground transition-[scale,opacity,transform] duration-(--motion-base) ease-(--motion-ease-move) lg:top-auto lg:bottom-0",
              activeMetric === "amount" ? "scale-x-100 opacity-100" : "scale-x-0 opacity-0",
            )}
          />
          <span className="text-xs font-medium text-muted-foreground">
            近 {range} 天确认收款
          </span>
          {pending && !analytics ? (
            <Skeleton className="h-7 w-28" />
          ) : (
            <span className="text-lg font-semibold tracking-tight text-foreground tabular-nums sm:text-2xl">
              {analytics ? money(analytics.confirmations.amount_cents) : "—"}
            </span>
          )}
          <span className="text-xs text-muted-foreground tabular-nums">
            今日 {today ? money(today.confirmed_amount_cents) : "—"}
          </span>
        </Button>

        <Button
          type="button"
          variant="ghost"
          aria-pressed={activeMetric === "confirmations"}
          onClick={() => onActiveMetricChange("confirmations")}
          className={cn(
            "relative flex h-auto min-w-0 flex-col items-start justify-start gap-1 rounded-none border-0 px-3.5 py-3 text-left font-normal whitespace-normal transition-colors duration-(--motion-fast) hover:bg-muted/40 focus-visible:z-10 focus-visible:ring-inset active:scale-100! sm:gap-1.5 sm:px-5 sm:py-4",
            activeMetric === "confirmations" && "bg-muted/35",
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute inset-x-0 top-0 h-0.5 origin-center bg-foreground transition-[scale,opacity,transform] duration-(--motion-base) ease-(--motion-ease-move) lg:top-auto lg:bottom-0",
              activeMetric === "confirmations" ? "scale-x-100 opacity-100" : "scale-x-0 opacity-0",
            )}
          />
          <span className="text-xs font-medium text-muted-foreground">
            近 {range} 天确认笔数
          </span>
          {pending && !analytics ? (
            <Skeleton className="h-7 w-20" />
          ) : (
            <span className="text-lg font-semibold tracking-tight text-foreground tabular-nums sm:text-2xl">
              {analytics ? `${count(analytics.confirmations.count)} 笔` : "—"}
            </span>
          )}
          <span
            title={conversionTitle}
            className="max-w-full text-xs leading-snug text-muted-foreground tabular-nums"
          >
            {conversionRate !== null
              ? `新建 ${count(analytics!.orders.created)} 笔 · 确认率 ${conversionRate}%`
              : `今日 ${today ? count(today.confirmations) : "—"} 笔`}
          </span>
        </Button>

        <Link
          to="/orders?payment=UNPAID&checkout=OPEN"
          className="group/kpi relative flex min-w-0 flex-col items-start justify-start gap-1 px-3.5 py-3 transition-colors duration-(--motion-fast) hover:bg-muted/40 focus-visible:z-10 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset focus-visible:outline-none sm:gap-1.5 sm:px-5 sm:py-4"
        >
          <span className="flex w-full items-center justify-between text-xs font-medium text-muted-foreground">
            <span>收款中在途单</span>
            <ArrowUpRight className="size-3.5 opacity-60 transition-[transform,translate,opacity] duration-(--motion-fast) group-hover/kpi:translate-x-0.5 group-hover/kpi:-translate-y-0.5 group-hover/kpi:opacity-100" />
          </span>
          {pending && !analytics ? (
            <Skeleton className="h-7 w-16" />
          ) : (
            <span className="text-lg font-semibold tracking-tight text-foreground tabular-nums sm:text-2xl">
              {analytics ? count(analytics.pending.orders) : "—"}
            </span>
          )}
          <span className="text-xs text-muted-foreground">
            {analytics && analytics.pending.orders > 0
              ? "买家收银台有效期内"
              : "当前无排队待付订单"}
          </span>
        </Link>

        <Link
          to="/work-items"
          className="group/kpi flex min-w-0 flex-col items-start justify-start gap-1 px-3.5 py-3 transition-colors duration-(--motion-fast) hover:bg-muted/40 sm:gap-1.5 sm:px-5 sm:py-4"
        >
          <span className="flex w-full items-center justify-between text-xs font-medium text-muted-foreground">
            <span>{clientId ? "本站待处理" : "待办收件箱"}</span>
            <ArrowUpRight className="size-3.5 opacity-60 transition-[transform,translate,opacity] duration-(--motion-fast) group-hover/kpi:translate-x-0.5 group-hover/kpi:-translate-y-0.5 group-hover/kpi:opacity-100" />
          </span>
          {workPending && workTotal === null ? (
            <Skeleton className="h-7 w-16" />
          ) : (
            <span
              className={cn(
                "text-lg font-semibold tracking-tight tabular-nums sm:text-2xl",
                workTotal !== null && workTotal > 0
                  ? "text-amber-600 dark:text-amber-400"
                  : "text-foreground",
              )}
            >
              {workTotal !== null ? count(workTotal) : "—"}
            </span>
          )}
          <span className="max-w-full truncate text-xs text-muted-foreground tabular-nums">
            {workError
              ? "待办计数暂不可用"
              : workTotal === null
                ? "正在读取待办计数…"
                : workTotal > 0
                  ? (workBreakdown ?? "点击查看待处理事项")
                  : "全部账务与回调清零"}
          </span>
        </Link>
      </div>

      {/* Chart Controls Row */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/15 px-3.5 py-2.5 sm:px-5">
        <div className="text-xs font-medium text-muted-foreground">
          {chartMode === "table"
            ? "每日确认收款明细"
            : activeMetric === "amount"
              ? "每日确认收款金额趋势"
              : "每日确认收款笔数趋势"}
          {series.length > 0 && (
            <span className="ml-2 font-normal tabular-nums">
              （{series[0]!.date} ~ {series.at(-1)!.date}）
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup
            value={[String(range)]}
            onValueChange={(values) => {
              const next = values[0];
              if (next) onRangeChange(next);
            }}
            variant="outline"
            size="sm"
            spacing={0}
          >
            <ToggleGroupItem value="7">7 天</ToggleGroupItem>
            <ToggleGroupItem value="30">30 天</ToggleGroupItem>
            <ToggleGroupItem value="90">90 天</ToggleGroupItem>
          </ToggleGroup>

          <ToggleGroup
            value={[chartMode]}
            onValueChange={(values) => {
              const next = values[0] as "area" | "bar" | "table" | undefined;
              if (next) onChartModeChange(next);
            }}
            variant="outline"
            size="sm"
            spacing={0}
          >
            <ToggleGroupItem value="area" aria-label="面积趋势图">
              <LineChartIcon />
            </ToggleGroupItem>
            <ToggleGroupItem value="bar" aria-label="柱状对比图">
              <BarChart3 />
            </ToggleGroupItem>
            <ToggleGroupItem value="table" aria-label="按日明细表">
              <Table2 />
            </ToggleGroupItem>
          </ToggleGroup>
          {onRefresh && (
            <PageRefreshButton
              busy={Boolean(refreshing)}
              className="hidden md:inline-flex"
              onClick={onRefresh}
            />
          )}
        </div>
      </div>

      {/* Chart / Daily Table Canvas */}
      <div className="p-3.5 sm:p-5">
        {pending && !analytics ? (
          <Skeleton className="h-52 w-full rounded-lg sm:h-64" />
        ) : error && !analytics ? (
          <div className="flex h-52 items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground sm:h-64">
            趋势数据暂不可用，请重试刷新。
          </div>
        ) : chartMode === "table" ? (
          <div key={`table:${range}`} className="admin-panel-enter max-h-72 overflow-x-auto overflow-y-auto rounded-lg border">
            <Table className="w-full text-xs sm:table-fixed sm:text-sm">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-24 px-2.5 sm:w-auto sm:px-4">
                    日期<span className="hidden sm:inline">（北京时间）</span>
                  </TableHead>
                  <TableHead className="w-12 px-1.5 text-right sm:w-24 sm:px-4">新建</TableHead>
                  <TableHead className="w-12 px-1.5 text-right sm:w-24 sm:px-4">确认</TableHead>
                  <TableHead className="px-2.5 text-right whitespace-nowrap sm:w-36 sm:px-4">
                    确认<span className="hidden sm:inline">收款</span>额
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {[...series].reverse().map((row, idx) => (
                  <TableRow key={row.date}>
                    <TableCell className="px-2.5 font-medium whitespace-nowrap tabular-nums sm:px-4">
                      <span className="sm:hidden">{row.shortDate}</span>
                      <span className="hidden sm:inline">{row.date}</span>
                      {idx === 0 && (
                        <span className="ml-1 text-[11px] text-muted-foreground sm:ml-1.5 sm:text-xs">今日</span>
                      )}
                    </TableCell>
                    <TableCell className="px-1.5 text-right tabular-nums sm:px-4">
                      {count(row.createdOrders)}
                    </TableCell>
                    <TableCell className="px-1.5 text-right tabular-nums sm:px-4">
                      {count(row.confirmations)}
                    </TableCell>
                    <TableCell className="px-2.5 text-right font-medium whitespace-nowrap tabular-nums sm:px-4">
                      {money(row.amountCents)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : chartMode === "bar" ? (
          <div key={`bar:${activeMetric}:${range}`} className="admin-bar-grow">
          <ChartContainer config={chartConfig} className="aspect-auto h-52 w-full sm:h-64">
            <BarChart data={series} margin={{ left: 0, right: 8, top: 8, bottom: 0 }}>
              <CartesianGrid vertical={false} strokeDasharray="3 3" />
              <XAxis
                dataKey="shortDate"
                tickLine={false}
                axisLine={false}
                tickMargin={8}
                minTickGap={24}
              />
              <YAxis
                tickLine={false}
                axisLine={false}
                width={50}
                allowDecimals={activeMetric === "amount"}
                tickFormatter={(v: number) =>
                  activeMetric === "amount"
                    ? v >= 10000
                      ? `¥${(v / 1000).toFixed(v % 1000 === 0 ? 0 : 1)}k`
                      : `¥${v.toLocaleString("zh-CN")}`
                    : String(v)
                }
              />
              <ChartTooltip
                content={
                  <ChartTooltipContent
                    labelFormatter={(_, payload) => String(payload?.[0]?.payload?.date ?? "")}
                    formatter={(value) => {
                      const num = typeof value === "number" ? value : Number(value ?? 0);
                      return (
                        <div className="flex flex-1 items-center justify-between gap-4 leading-none">
                          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                            <span className="size-2 shrink-0 rounded-[2px] bg-chart-1" aria-hidden="true" />
                            {activeMetric === "amount" ? "确认收款" : "确认笔数"}
                          </span>
                          <span className="font-mono font-medium text-foreground tabular-nums">
                            {activeMetric === "amount"
                              ? money(Math.round(num * 100))
                              : `${count(Math.round(num))} 笔`}
                          </span>
                        </div>
                      );
                    }}
                  />
                }
              />
              <Bar
                dataKey={activeMetric}
                name={activeMetric === "amount" ? "确认收款" : "确认笔数"}
                fill="var(--chart-1)"
                radius={[4, 4, 0, 0]}
                isAnimationActive={false}
              />
            </BarChart>
          </ChartContainer>
          </div>
        ) : (
          <div key={`area:${activeMetric}:${range}`} className="admin-chart-reveal">
          <ChartContainer config={chartConfig} className="aspect-auto h-52 w-full sm:h-64">
            <AreaChart data={series} margin={{ left: 0, right: 8, top: 8, bottom: 0 }}>
              <defs>
                <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="var(--chart-1)" stopOpacity={0.26} />
                  <stop offset="95%" stopColor="var(--chart-1)" stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid vertical={false} strokeDasharray="3 3" />
              <XAxis
                dataKey="shortDate"
                tickLine={false}
                axisLine={false}
                tickMargin={8}
                minTickGap={24}
              />
              <YAxis
                tickLine={false}
                axisLine={false}
                width={50}
                allowDecimals={activeMetric === "amount"}
                tickFormatter={(v: number) =>
                  activeMetric === "amount"
                    ? v >= 10000
                      ? `¥${(v / 1000).toFixed(v % 1000 === 0 ? 0 : 1)}k`
                      : `¥${v.toLocaleString("zh-CN")}`
                    : String(v)
                }
              />
              <ChartTooltip
                content={
                  <ChartTooltipContent
                    labelFormatter={(_, payload) => String(payload?.[0]?.payload?.date ?? "")}
                    formatter={(value) => {
                      const num = typeof value === "number" ? value : Number(value ?? 0);
                      return (
                        <div className="flex flex-1 items-center justify-between gap-4 leading-none">
                          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                            <span className="size-2 shrink-0 rounded-[2px] bg-chart-1" aria-hidden="true" />
                            {activeMetric === "amount" ? "确认收款" : "确认笔数"}
                          </span>
                          <span className="font-mono font-medium text-foreground tabular-nums">
                            {activeMetric === "amount"
                              ? money(Math.round(num * 100))
                              : `${count(Math.round(num))} 笔`}
                          </span>
                        </div>
                      );
                    }}
                  />
                }
              />
              <Area
                type="monotone"
                dataKey={activeMetric}
                name={activeMetric === "amount" ? "确认收款" : "确认笔数"}
                stroke="var(--chart-1)"
                strokeWidth={2}
                fill={`url(#${gradientId})`}
                isAnimationActive={false}
              />
            </AreaChart>
          </ChartContainer>
          </div>
        )}
      </div>
    </Card>
  );
}
