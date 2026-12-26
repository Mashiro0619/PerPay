import { lazy, Suspense, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useAuth } from "@/context/auth";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearchParams } from "react-router";
import {
  AlertTriangleIcon,
  AreaChartIcon,
  ArrowUpRightIcon,
  BarChart3Icon,
  CheckCircle2Icon,
  InfoIcon,
  TrendingUpIcon,
} from "lucide-react";
import { cn } from "cn";
import {
  api,
  ApiError,
  result,
  type AdminOrderSummary,
  type DashboardChartType,
  type SystemAnalyticsEnvelope,
  type SystemStatus,
} from "@/api/client";
import { CopyText } from "@/components/copy-text";
import { useDetailSelection } from "@/components/detail-navigation";
import { DetailSheet } from "@/components/detail-sheet";
import { ErrorState } from "@/components/error-state";
import { ShareBar } from "@/components/micro-viz";
import { StatusPill } from "@/components/status-badge";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useWorkspace } from "@/context/workspace";
import { canCollect } from "@/lib/site-collection";
import { MobileOrderSummary } from "@/features/orders/mobile-order-summary";
import { OrderAmount } from "@/features/orders/order-amount";
import { OrderDetailView } from "@/features/orders/order-detail-view";
import type {
  OverviewDailyPoint as DailyPoint,
  OverviewMetricMode as MetricMode,
} from "@/features/overview/overview-trend-chart";
import {
  compactDateTime,
  count,
  formatPercent,
  money,
  preciseDateTime,
  shortId,
} from "@/lib/format";
import { orderPrimaryStatus } from "@/lib/labels";
import { scopedPath, siteBasePath } from "@/lib/scope";
import { fetchAnalytics, fetchOrders } from "@/lib/site-api";
import { beijingDate, createdDatePreset } from "../../../src/shared/created-dates";

const OverviewTrendChart = lazy(() => import("@/features/overview/overview-trend-chart"));

type RangeDays = "90" | "30" | "7";
type OverviewTab = "orders" | "sites" | "daily";

const RANGE_ITEMS: Array<{ value: RangeDays; label: string }> = [
  { value: "7", label: "近 7 天" },
  { value: "30", label: "近 30 天" },
  { value: "90", label: "近 90 天" },
];

const METRIC_ITEMS: Array<{ value: MetricMode; label: string; headline: string }> = [
  { value: "amount", label: "收款金额", headline: "收款金额" },
  { value: "orders", label: "订单笔数", headline: "订单与确认" },
  { value: "webhooks", label: "回调投递", headline: "回调投递" },
];

const CHART_TYPE_ITEMS: Array<{
  value: DashboardChartType;
  label: string;
  icon: typeof AreaChartIcon;
}> = [
  { value: "AREA", label: "趋势图", icon: AreaChartIcon },
  { value: "BAR", label: "柱状图", icon: BarChart3Icon },
  { value: "CUMULATIVE", label: "累计图", icon: TrendingUpIcon },
];

const EMPTY_ORDERS: AdminOrderSummary[] = [];

const isRange = (raw: unknown): raw is RangeDays => raw === "7" || raw === "30" || raw === "90";
const isMetric = (raw: unknown): raw is MetricMode =>
  raw === "amount" || raw === "orders" || raw === "webhooks";
const isChartType = (raw: unknown): raw is DashboardChartType =>
  raw === "AREA" || raw === "BAR" || raw === "CUMULATIVE";
const isInteractiveTarget = (target: EventTarget | null) =>
  target instanceof Element && Boolean(target.closest("a, button"));

function shortDateLabel(isoDate: string): string {
  const parts = isoDate.split("-");
  return parts.length === 3 ? `${Number(parts[1])}/${Number(parts[2])}` : isoDate;
}

function optionalPercent(part: number | undefined, total: number | undefined): string | null {
  return part !== undefined && total !== undefined && total > 0 ? formatPercent(part, total) : null;
}

function queryData<T>(query: { data?: T; error: unknown }): T | undefined {
  const { error } = query;
  return error instanceof ApiError && (error.status === 401 || error.status === 403)
    ? undefined
    : query.data;
}

function getServiceAlertMessage(siteId: string | null, status: SystemStatus | null): string | null {
  if (siteId || !status?.configured) return null;
  const impaired = (state: string) => state === "degraded" || state === "stopped";
  if (!status.database.ok) return "数据库连接异常，请立即前往系统运维排查。";
  if (impaired(status.ledger.state)) return "支付宝流水同步异常，请检查密钥和网络。";
  if (
    status.status === "not_ready" ||
    impaired(status.reconciliation.state) ||
    impaired(status.webhook.state)
  ) {
    return "对账或通知有延迟，请查看系统运维。";
  }
  return null;
}

// Derived telemetry computed transparently from `daily[]` (no fabricated estimates).
function buildDailyView(
  daily: SystemAnalyticsEnvelope["data"]["daily"] | undefined,
  todayIso: string,
) {
  const yuan = (cents: number) => Number((cents / 100).toFixed(2));
  const chartData: DailyPoint[] = [];
  let peakAmount: DailyPoint | undefined;
  let peakOrders: DailyPoint | undefined;

  for (const d of daily ?? []) {
    const prev = chartData.at(-1);
    const cumAmountCents = (prev?.cumAmountCents ?? 0) + d.confirmed_amount_cents;
    const point: DailyPoint = {
      ...d,
      day: shortDateLabel(d.date),
      amountYuan: yuan(d.confirmed_amount_cents),
      cumAmountCents,
      cumAmountYuan: yuan(cumAmountCents),
      cumOrdersCreated: (prev?.cumOrdersCreated ?? 0) + d.orders_created,
      cumConfirmations: (prev?.cumConfirmations ?? 0) + d.confirmations,
      cumAck: (prev?.cumAck ?? 0) + d.notifications_acknowledged,
      cumFailed: (prev?.cumFailed ?? 0) + d.notifications_failed,
    };
    chartData.push(point);
    if (!peakAmount || point.confirmed_amount_cents > peakAmount.confirmed_amount_cents) {
      peakAmount = point;
    }
    if (!peakOrders || point.orders_created > peakOrders.orders_created) {
      peakOrders = point;
    }
  }

  const dailyDesc = [...chartData].reverse();
  const last = chartData.at(-1);
  if (!last || !peakAmount || !peakOrders) {
    return { chartData, dailyDesc, stats: null };
  }

  // Daily averages and week-over-week comparisons omit a partial last day. Peaks include it.
  const hasPartialToday = last.date === todayIso && chartData.length > 1;
  const sampleCount = hasPartialToday ? chartData.length - 1 : chartData.length;
  const sampleEnd = chartData[sampleCount - 1]!;
  const avgAmountCents = Math.round(sampleEnd.cumAmountCents / sampleCount);

  let halfDeltaPct: number | null = null;
  if (sampleCount >= 14) {
    const week = (end: number) => chartData
      .slice(end - 7, end)
      .reduce((sum, day) => sum + day.confirmed_amount_cents, 0);
    const recent = week(sampleCount);
    const prior = week(sampleCount - 7);
    if (prior > 0) halfDeltaPct = Math.round(((recent - prior) / prior) * 100);
  }

  return {
    chartData,
    dailyDesc,
    stats: {
      today: hasPartialToday ? last : null,
      avgAmountCents,
      avgAmountYuan: yuan(avgAmountCents),
      peakAmount,
      maxAmountCents: Math.max(peakAmount.confirmed_amount_cents, 1),
      avgOrders: (sampleEnd.cumOrdersCreated / sampleCount).toFixed(1),
      peakOrders,
      totals: last,
      halfDeltaPct,
    },
  };
}

type DailyStats = NonNullable<ReturnType<typeof buildDailyView>["stats"]>;

const KPI_CARD_BASE =
  "@container/card gap-1.5 bg-card py-3 shadow-xs [--card-spacing:--spacing(3)] has-data-[slot=card-footer]:pb-3 sm:gap-2.5 sm:py-5 sm:[--card-spacing:--spacing(5)] sm:has-data-[slot=card-footer]:pb-4";
const KPI_FOOTER =
  "mt-auto flex-wrap gap-x-3 gap-y-1 border-t-0 bg-transparent py-0 text-xs text-muted-foreground tabular-nums sm:min-h-6";
const OVERVIEW_TAB_TRIGGER =
  "shrink-0 px-1.5 text-xs min-[24rem]:px-2.5 max-[18rem]:min-w-0 max-[18rem]:flex-1 max-[18rem]:px-0 max-[18rem]:text-[5vw] sm:px-3 sm:text-sm";

export function OverviewPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    siteId,
    sites,
    sitesLoaded,
    status,
    settings,
    siteName,
    workItemCount,
    workItemsSummary,
    workItemsLoading,
    refetchWorkItems,
  } = useWorkspace();

  const rawRange = searchParams.get("range");
  const rawMetric = searchParams.get("metric");
  const rawTab = searchParams.get("tab");
  const rawChart = searchParams.get("chart");
  const range: RangeDays = isRange(rawRange) ? rawRange : "30";
  const metric: MetricMode = isMetric(rawMetric) ? rawMetric : "amount";
  const tableTab: OverviewTab =
    rawTab === "daily" ? "daily" : rawTab === "sites" && !siteId ? "sites" : "orders";

  const [activeOrderId, setActiveOrderId] = useDetailSelection();
  const lastOrderRef = useRef<{ siteId: string | null; order: AdminOrderSummary } | null>(null);

  const updateParam = (key: string, val: string, defaultVal: string) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (val === defaultVal) next.delete(key);
        else next.set(key, val);
        return next;
      },
      { replace: true },
    );
  };

  const handleRangeChange = (next: unknown) => {
    if (isRange(next)) updateParam("range", next, "30");
  };

  useEffect(() => {
    lastOrderRef.current = null;
  }, [siteId]);

  const rangeNum = Number(range) as 7 | 30 | 90;
  const chartParam = isChartType(rawChart) ? rawChart : rawChart === "LINE" ? "AREA" : null;
  const rawDefaultChart = settings?.display.dashboard_chart_type;
  const defaultChartType: DashboardChartType = isChartType(rawDefaultChart)
    ? rawDefaultChart
    : "AREA";
  const chartType = chartParam ?? defaultChartType;
  const isCumulative = chartType === "CUMULATIVE";
  const todayIso = beijingDate();

  const analyticsQuery = useQuery({
    queryKey: ["analytics", siteId ?? "all", rangeNum],
    queryFn: ({ signal }) => fetchAnalytics(siteId, rangeNum, signal),
  });

  const siteOverviewQuery = useQuery({
    queryKey: ["site-overview", rangeNum],
    enabled: !siteId && tableTab === "sites",
    queryFn: ({ signal }) =>
      result(
        api.listSiteOverview({
          query: { range: rangeNum, limit: 10, sort_by: "amount" },
          signal,
        }),
      ),
  });

  const recentOrdersQuery = useQuery({
    queryKey: ["overview-recent-orders", siteId ?? "all"],
    queryFn: ({ signal }) =>
      fetchOrders(
        siteId,
        { sort_by: "created_at", sort_order: "desc", limit: 10 },
        signal,
      ),
  });

  const analytics = queryData(analyticsQuery)?.data;
  const recentOrders = queryData(recentOrdersQuery)?.data ?? EMPTY_ORDERS;
  const siteOverview = queryData(siteOverviewQuery);

  const { chartData, dailyDesc, stats: dailyStats } = useMemo(
    () => buildDailyView(analytics?.daily, todayIso),
    [analytics?.daily, todayIso],
  );

  const everRate = optionalPercent(analytics?.orders.ever_confirmed, analytics?.orders.created);
  const currentRate = optionalPercent(analytics?.orders.confirmed, analytics?.orders.created);
  const webhookRate = optionalPercent(
    analytics?.notifications.acknowledged,
    analytics && analytics.notifications.acknowledged + analytics.notifications.failed,
  );

  // A configured account alone says nothing about site binding or the first order.
  const showSetup = Boolean(
    !siteId &&
      status &&
      sitesLoaded &&
      (!status.configured || (recentOrdersQuery.isSuccess && recentOrders.length === 0)),
  );

  const siteRanking = useMemo(() => {
    const items = siteOverview?.data ?? [];
    const total = siteOverview?.total_confirmed_amount_cents ?? 0;
    return items.map((item) => ({
      item,
      base: siteBasePath(item.client_id),
      shareLabel: formatPercent(item.confirmed_amount_cents, total),
      ratio: total > 0 ? item.confirmed_amount_cents / total : 0,
      amount: money(item.confirmed_amount_cents),
    }));
  }, [siteOverview]);
  const totalSitesCount = siteOverview?.total_sites ?? siteRanking.length;
  const siteSkeletonCount = sites.length > 0 ? Math.min(sites.length, 10) : 8;

  // Match the Beijing dates returned by the server, even across midnight.
  const preset = createdDatePreset(rangeNum);
  const from = analytics?.daily[0]?.date ?? preset.from;
  const to = analytics?.daily.at(-1)?.date ?? preset.to;
  const periodPath = (path: "/orders" | "/notifications", filters: Record<string, string> = {}) =>
    `${scopedPath(path, siteId)}?${new URLSearchParams({ ...filters, from, to })}`;
  const orderSite = (row: AdminOrderSummary) => row.site_name ?? siteName(row.api_client_id);

  const activeOrderIndex = activeOrderId
    ? recentOrders.findIndex((o) => o.order_id === activeOrderId)
    : -1;
  const matchedOrder = activeOrderIndex >= 0 ? (recentOrders[activeOrderIndex] ?? null) : null;
  if (matchedOrder) lastOrderRef.current = { siteId, order: matchedOrder };
  const cachedOrder = lastOrderRef.current?.siteId === siteId ? lastOrderRef.current.order : null;
  const activeOrder = matchedOrder ?? (cachedOrder?.order_id === activeOrderId ? cachedOrder : null);
  const stepOrder = (delta: -1 | 1) => {
    const next = recentOrders[activeOrderIndex + delta];
    if (activeOrderIndex >= 0 && next) setActiveOrderId(next.order_id);
  };

  const activeMetric = METRIC_ITEMS.find((item) => item.value === metric) ?? METRIC_ITEMS[0]!;
  const metricHeadline = `${activeMetric.headline}${isCumulative ? "累计" : "趋势"}`;
  const signedDelta =
    dailyStats?.halfDeltaPct != null
      ? `${dailyStats.halfDeltaPct >= 0 ? "+" : ""}${dailyStats.halfDeltaPct}%`
      : null;

  const tabAction =
    tableTab === "orders"
      ? { label: "全部订单", to: scopedPath("/orders", siteId) }
      : tableTab === "sites" && !siteId
        ? { label: "管理网站", to: "/sites" }
        : null;

  const serviceAlertMessage = getServiceAlertMessage(siteId, status);
  const chartSkeleton = <Skeleton className="h-[220px] w-full rounded-lg sm:h-[250px]" />;

  return (
    <div className="admin-panel-enter flex flex-1 flex-col gap-4 md:gap-5">
      {showSetup && <SetupGuideCard />}

      {serviceAlertMessage && (
        <Alert variant="destructive">
          <AlertTriangleIcon aria-hidden="true" />
          <AlertTitle>系统服务存在异常</AlertTitle>
          <AlertDescription>{serviceAlertMessage}</AlertDescription>
          <AlertAction>
            <Button
              size="xs"
              variant="outline"
              render={<Link to="/system" />}
              nativeButton={false}
            >
              查看运维状态
            </Button>
          </AlertAction>
        </Alert>
      )}

      {analyticsQuery.error && <QueryError query={analyticsQuery} />}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <span className="text-xs text-muted-foreground tabular-nums">
            <span className="hidden sm:inline">{from} 至 {to}</span>
            <span className="sm:hidden">{shortDateLabel(from)} 至 {shortDateLabel(to)}</span>
            {" · 北京时间"}
          </span>
          <Popover>
            <PopoverTrigger render={<Button variant="ghost" size="sm" aria-label="统计说明" />}>
              <InfoIcon data-icon="inline-start" aria-hidden="true" />
              <span className="hidden sm:inline">统计说明</span>
            </PopoverTrigger>
            <PopoverContent align="start" className="max-h-[75dvh] w-88 overflow-y-auto p-4">
              <PopoverTitle>统计说明</PopoverTitle>
              <dl className="flex flex-col gap-3 text-sm">
                <div>
                  <dt className="font-medium">本期订单实收</dt>
                  <dd className="text-muted-foreground">
                    只算本期创建且目前已确认的订单，每笔计一次。未扣除线下退款。
                  </dd>
                </div>
                {!siteId && (
                  <div>
                    <dt className="font-medium">网站收款排行</dt>
                    <dd className="text-muted-foreground">
                      按收款确认时间统计。跨期订单可能与按下单时间统计的「本期订单实收」归属不同。
                    </dd>
                  </div>
                )}
                <div>
                  <dt className="font-medium">确认率</dt>
                  <dd className="text-muted-foreground">
                    本期创建的订单中，当前已确认的占比。
                    {analytics && everRate !== null && analytics.orders.disputed > 0 && (
                      <>加上后来转为争议的订单，共 {count(analytics.orders.ever_confirmed)} 笔（{everRate}）。</>
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="font-medium">回调送达率</dt>
                  <dd className="text-muted-foreground">
                    本期创建的回调中，只统计已送达和已失败的批次。补发成功后，原失败批次仍计入统计。
                  </dd>
                </div>
                <div>
                  <dt className="font-medium">收款趋势</dt>
                  <dd className="text-muted-foreground">
                    按确认时间统计，也包括之前创建的订单。撤销不扣减，重新确认再计一次。
                    {analytics && (
                      <>本期确认 {count(analytics.confirmations.count)} 次，共 {money(analytics.confirmations.amount_cents)}。</>
                    )}
                  </dd>
                </div>
              </dl>
            </PopoverContent>
          </Popover>
        </div>
        <ToggleGroup
          spacing={0}
          multiple={false}
          variant="outline"
          size="sm"
          value={[range]}
          onValueChange={(value) => handleRangeChange(value[0])}
          aria-label="统计时间范围"
          className="hidden *:data-[slot=toggle-group-item]:px-3! sm:flex"
        >
          {RANGE_ITEMS.map((item) => (
            <ToggleGroupItem key={item.value} value={item.value}>
              {item.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>

        <Select value={range} items={RANGE_ITEMS} onValueChange={handleRangeChange}>
          <SelectTrigger
            size="sm"
            aria-label={`统计时间范围 近 ${range} 天`}
            className="w-auto min-w-[92px] px-2 sm:hidden"
          >
            <SelectValue placeholder="近 30 天" />
          </SelectTrigger>
          <SelectContent align="end">
            <SelectGroup>
              {RANGE_ITEMS.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </div>
      <section
        aria-label="核心收款指标"
        className="grid grid-cols-1 @min-[17rem]/main:grid-cols-2 gap-2 sm:gap-4 @4xl/main:grid-cols-4"
      >
        <KpiCard
          label="本期订单实收"
          to={periodPath("/orders", { tab: "confirmed" })}
          loading={analyticsQuery.isPending}
          skeletonWidth="w-32"
          value={analytics ? money(analytics.orders.current_received_amount_cents) : "—"}
          layout="amount"
          footer={analytics ? `已确认 ${count(analytics.orders.confirmed)} 笔` : "—"}
        />

        <KpiCard
          label="创建订单"
          to={periodPath("/orders")}
          title="查看本期创建的所有订单"
          loading={analyticsQuery.isPending}
          skeletonWidth="w-20"
          value={analytics ? count(analytics.orders.created) : "—"}
          footer={
            analytics && currentRate !== null ? (
              <>
                <span>确认率 {currentRate}</span>
                <Link className="hover:underline" to={periodPath("/orders", { tab: "disputed" })}>
                  争议 {count(analytics.orders.disputed)} 笔
                </Link>
              </>
            ) : analytics ? (
              "本期暂无订单"
            ) : (
              "—"
            )
          }
        />

        <KpiCard
          label="回调送达率"
          to={periodPath("/notifications")}
          loading={analyticsQuery.isPending}
          skeletonWidth="w-16"
          value={webhookRate ?? "—"}
          footer={
            analytics ? (
              <>
                <Link className="hover:underline" to={periodPath("/notifications", { status: "ACKNOWLEDGED" })}>
                  已送达 {count(analytics.notifications.acknowledged)} 批
                </Link>
                <Link className="hover:underline" to={periodPath("/notifications", { status: "DEAD_LETTER" })}>
                  本期失败 {count(analytics.notifications.failed)} 批
                </Link>
              </>
            ) : (
              "—"
            )
          }
        />

        {/* Card 4: Live Actionable Work Items (direct drill-down triage links) */}
        <KpiCard
          label="待处理事项"
          to={scopedPath("/work-items", siteId)}
          title="当前未忽略且仍需人工核对的事项总数"
          loading={workItemsLoading}
          skeletonWidth="w-14"
          value={workItemCount === undefined ? "—" : count(workItemCount)}
          action={
            !workItemsLoading && workItemCount === 0 ? (
              <StatusPill size="xs" label="暂无提醒" tone="muted" />
            ) : undefined
          }
          layout="work"
          footer={
            workItemsLoading ? (
              <span className="text-muted-foreground">加载中…</span>
            ) : workItemCount === undefined ? (
              <div className="flex items-center gap-2">
                暂时无法获取
                <Button size="xs" variant="outline" onClick={() => refetchWorkItems()}>
                  重试
                </Button>
              </div>
            ) : !siteId && workItemsSummary ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 max-sm:justify-end max-sm:gap-x-1.5">
                <WorkItemLink type="FINANCIAL_EXCEPTION" color="bg-warning-foreground">
                  异常 {count(workItemsSummary.financial_exceptions)}
                </WorkItemLink>
                <WorkItemLink type="LEDGER_CONFLICT" color="bg-danger-foreground">
                  冲突 {count(workItemsSummary.ledger_conflicts)}
                </WorkItemLink>
                <WorkItemLink type="NOTIFICATION_FAILURE" color="bg-foreground/65">
                  <span>
                    <span className="sr-only sm:@[264px]/card:not-sr-only">需关注的</span>通知 {count(workItemsSummary.notification_failures)}
                  </span>
                </WorkItemLink>
              </div>
            ) : (
              <span className="text-muted-foreground">未忽略的异常和通知</span>
            )
          }
        />
      </section>

      {/* Band 2: Interactive Trend Chart with telemetry summary strip, chart-type switcher & reference line */}
      <Card className="@container/card relative gap-4 overflow-hidden bg-card py-4 shadow-xs [--card-spacing:--spacing(4)] sm:gap-5 sm:py-5 sm:[--card-spacing:--spacing(6)]">
        {analyticsQuery.isFetching && !analyticsQuery.isPending && (
          <div
            aria-hidden="true"
            className="admin-progress-line pointer-events-none absolute inset-x-0 top-0 z-10 h-[2px]"
          />
        )}
        <CardHeader className="flex flex-col gap-3 @[600px]/card:flex-row @[600px]/card:items-start @[600px]/card:justify-between">
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle>{metricHeadline}</CardTitle>
              {signedDelta && metric === "amount" && (
                <Badge
                  variant="secondary"
                  className="h-5 px-1.5 text-[11px] font-medium tabular-nums"
                  title={`近 7 个完整日较前 7 日 ${signedDelta}`}
                >
                  近 7 个完整日环比 {signedDelta}
                </Badge>
              )}
            </div>
            {metric === "amount" && (
              <CardDescription className="text-xs">按收款确认时间</CardDescription>
            )}
          </div>
          <div className="flex w-full shrink-0 flex-wrap items-center justify-between gap-1.5 sm:gap-2 @[600px]/card:w-auto @[600px]/card:justify-end">
            <Select
              value={metric}
              items={METRIC_ITEMS}
              onValueChange={(value) => {
                if (isMetric(value)) updateParam("metric", value, "amount");
              }}
            >
              <SelectTrigger
                size="sm"
                aria-label={activeMetric.label}
                aria-description="切换统计指标"
                className="w-auto min-w-[92px] px-2 sm:w-[104px] sm:px-2.5"
              >
                <SelectValue placeholder="收款金额" />
              </SelectTrigger>
              <SelectContent align="start">
                <SelectGroup>
                  {METRIC_ITEMS.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>

            <ToggleGroup
              spacing={0}
              multiple={false}
              variant="outline"
              size="sm"
              value={[chartType]}
              onValueChange={(value) => {
                const next = value[0];
                if (isChartType(next)) updateParam("chart", next, defaultChartType);
              }}
              aria-label="切换图表样式"
              className="flex *:data-[slot=toggle-group-item]:w-7! *:data-[slot=toggle-group-item]:px-0! sm:*:data-[slot=toggle-group-item]:w-8!"
            >
              {CHART_TYPE_ITEMS.map((item) => {
                const Icon = item.icon;
                return (
                  <Tooltip key={item.value}>
                    <TooltipTrigger
                      render={
                        <ToggleGroupItem value={item.value} aria-label={item.label}>
                          <Icon className="size-3.5" aria-hidden="true" />
                        </ToggleGroupItem>
                      }
                    />
                    <TooltipContent>{item.label}</TooltipContent>
                  </Tooltip>
                );
              })}
            </ToggleGroup>
          </div>
        </CardHeader>

        {/* Compact telemetry strip + series legend (reserve height during initial pending to avoid Band 3 jump) */}
        <TrendTelemetryStrip
          pending={analyticsQuery.isPending}
          stats={dailyStats}
          metric={metric}
          isCumulative={isCumulative}
          confirmedTotalCents={
            analytics?.confirmations.amount_cents ?? dailyStats?.totals.cumAmountCents ?? 0
          }
        />

        <CardContent className="px-2 pt-1 sm:px-6 sm:pt-2">
          {analyticsQuery.isPending ? (
            chartSkeleton
          ) : (
            <Suspense fallback={chartSkeleton}>
              <OverviewTrendChart
                chartType={chartType}
                chartData={chartData}
                metric={metric}
                isCumulative={isCumulative}
                avgAmountYuan={dailyStats?.avgAmountYuan ?? 0}
                todayIso={todayIso}
              />
            </Suspense>
          )}
        </CardContent>
      </Card>

        {/* Band 3: Interactive Detail Explorer */}
      <Tabs
        value={tableTab}
        onValueChange={(value) => {
          if (value === "orders" || value === "daily" || (value === "sites" && !siteId)) {
            updateParam("tab", value, "orders");
          }
        }}
        className="w-full flex-col justify-start gap-3 sm:gap-4"
      >
        <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
          <TabsList aria-label="选择总览明细视图" className="max-w-full flex-wrap justify-start max-[18rem]:w-full">
            <TabsTrigger value="orders" className={OVERVIEW_TAB_TRIGGER}>
              近期订单
            </TabsTrigger>
            {!siteId && (
              <TabsTrigger value="sites" className={OVERVIEW_TAB_TRIGGER}>
                业务网站
              </TabsTrigger>
            )}
            <TabsTrigger value="daily" className={OVERVIEW_TAB_TRIGGER}>
              每日明细
            </TabsTrigger>
          </TabsList>

          {tabAction ? (
            <Button
              variant="outline"
              size="sm"
              className="ml-auto shrink-0 px-2.5 text-xs sm:px-3 sm:text-sm"
              render={<Link to={tabAction.to} />}
              nativeButton={false}
            >
              {tabAction.label}
              <ArrowUpRightIcon data-icon="inline-end" aria-hidden="true" />
            </Button>
          ) : (
            <span className="ml-auto inline-flex h-7 items-center text-xs text-muted-foreground tabular-nums">
              <span className="hidden sm:inline">近 {range} 天 · </span>共 {count(dailyDesc.length)} 天
            </span>
          )}
        </div>

        {/* Tab 1: Recent Orders */}
        <TabsContent value="orders" className="relative flex flex-col gap-3 lg:min-h-[540px]">
          {recentOrdersQuery.error ? (
            <QueryError query={recentOrdersQuery} />
          ) : recentOrdersQuery.isPending ? (
            <TabSkeletonCard>
              {Array.from({ length: 10 }, (_, i) => (
                <div
                  key={`osk-${i}`}
                  className="flex flex-col gap-1 px-3 py-3 @min-[56rem]/main:h-12 @min-[56rem]/main:flex-row @min-[56rem]/main:items-center @min-[56rem]/main:justify-between @min-[56rem]/main:gap-4 @min-[56rem]/main:px-4 @min-[56rem]/main:py-0"
                >
                  <div className="flex items-center justify-between gap-3 @min-[56rem]/main:flex-1">
                    <Skeleton className="h-5 w-40 sm:w-48 @min-[56rem]/main:h-4" />
                    <Skeleton className="h-5 w-20 @min-[56rem]/main:h-4 @min-[56rem]/main:w-24" />
                  </div>
                  <div className="flex items-center justify-between gap-3 @min-[56rem]/main:hidden">
                    <Skeleton className="h-4 w-36" />
                    <Skeleton className="h-4 w-16" />
                  </div>
                  <div className="flex items-center justify-between gap-3 @min-[56rem]/main:hidden">
                    <Skeleton className="h-4 w-24" />
                    <Skeleton className="h-4 w-14" />
                  </div>
                </div>
              ))}
            </TabSkeletonCard>
          ) : recentOrders.length === 0 ? (
            <TabEmptyPanel title="暂无订单" description="等待业务网站创建订单。" />
          ) : (
            <>
              <div className="hidden overflow-hidden rounded-lg border bg-card @min-[56rem]/main:block">
                <Table containerLabel="近期订单">
                  <TableHeader className="bg-muted">
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="pl-4">商品</TableHead>
                      <TableHead>商户单号</TableHead>
                      {!siteId && <TableHead>业务网站</TableHead>}
                      <TableHead>状态</TableHead>
                      <TableHead className="text-right">订单金额</TableHead>
                      <TableHead className="pr-4 text-right">创建时间</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {recentOrders.map((row) => {
                      const st = orderPrimaryStatus(row.payment.status, row.checkout.status);
                      const isLivePending =
                        row.payment.status === "UNPAID" && row.checkout.status === "OPEN";
                      const isActive = activeOrderId === row.order_id;

                      return (
                        <TableRow
                          key={row.order_id}
                          data-state={isActive ? "selected" : undefined}
                          onClick={(e) => {
                            if (!isInteractiveTarget(e.target)) setActiveOrderId(row.order_id);
                          }}
                          className="h-12 cursor-pointer"
                        >
                          <TableCell className="max-w-[260px] pl-4 font-medium">
                            <Button
                              type="button"
                              variant="link"
                              onClick={(e) => {
                                e.stopPropagation();
                                setActiveOrderId(row.order_id);
                              }}
                              className="h-auto max-w-full justify-start p-0 text-left font-medium text-foreground"
                            >
                              <span className="truncate">{row.product_name}</span>
                            </Button>
                          </TableCell>
                          <TableCell className="max-w-[210px] text-muted-foreground">
                            <CopyText
                              subtle
                              value={row.merchant_order_no}
                              label="商户单号"
                              className="max-w-full"
                            />
                          </TableCell>
                          {!siteId && (
                            <TableCell className="max-w-[160px] truncate text-sm text-muted-foreground">
                              {orderSite(row)}
                            </TableCell>
                          )}
                          <TableCell>
                            <StatusPill spec={st} size="xs" pulse={isLivePending} />
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            <OrderAmount order={row} />
                          </TableCell>
                          <TableCell
                            title={preciseDateTime(row.created_at)}
                            className="pr-4 text-right text-xs text-muted-foreground tabular-nums"
                          >
                            {compactDateTime(row.created_at)}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>

              <ul className="divide-y overflow-hidden rounded-lg border bg-card @min-[56rem]/main:hidden">
                {recentOrders.map((row) => (
                  <li key={row.order_id}>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => setActiveOrderId(row.order_id)}
                      className="flex h-auto w-full flex-col items-stretch rounded-none border-0 px-3 py-3 text-left whitespace-normal hover:bg-muted/45 focus-visible:ring-2 focus-visible:ring-inset"
                    >
                      <MobileOrderSummary order={row} site={siteId ? undefined : orderSite(row)} />
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </TabsContent>

        {/* Tab 2: Site Revenue Ranking (global scope only, clickable rows, consistent <1% label) */}
        {!siteId && (
          <TabsContent value="sites" className="relative flex flex-col gap-3 lg:min-h-[540px]">
            {siteOverviewQuery.error ? (
              <QueryError query={siteOverviewQuery} />
            ) : siteOverviewQuery.isPending ? (
              <TabSkeletonCard>
                {Array.from({ length: siteSkeletonCount }, (_, i) => (
                  <div
                    key={`ssk-${i}`}
                    className="flex flex-col gap-2 px-4 py-3 lg:flex-row lg:items-center lg:justify-between lg:gap-4 lg:py-3.5"
                  >
                    <div className="flex items-center justify-between gap-3 lg:flex-1">
                      <Skeleton className="h-5 w-36 sm:w-44 lg:h-4" />
                      <Skeleton className="h-5 w-20 lg:h-4 lg:w-24" />
                    </div>
                    <div className="flex items-center gap-3 lg:hidden">
                      <Skeleton className="h-1.5 flex-1 rounded-full" />
                      <Skeleton className="h-4 w-20 shrink-0" />
                    </div>
                  </div>
                ))}
              </TabSkeletonCard>
            ) : siteRanking.length === 0 ? (
              <TabEmptyPanel
                title="暂无业务网站"
                description="前往业务网站页面创建并绑定收款账号。"
              />
            ) : (
              <>
                <div className="hidden overflow-hidden rounded-lg border bg-card lg:block">
                  <Table containerLabel="业务网站收款排行">
                    <TableHeader className="bg-muted">
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="pl-4">业务网站</TableHead>
                        <TableHead>状态</TableHead>
                        <TableHead className="w-48">在用站点占比</TableHead>
                        <TableHead className="text-right">确认 / 待付</TableHead>
                        <TableHead className="text-right">待处理</TableHead>
                        <TableHead className="pr-4 text-right">近 {range} 天收款</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {siteRanking.map(({ item, base, shareLabel, ratio, amount }) => (
                        <TableRow
                          key={item.client_id}
                          onClick={(e) => {
                            if (!isInteractiveTarget(e.target)) void navigate(base);
                          }}
                          className="h-12 cursor-pointer"
                        >
                          <TableCell className="pl-4 font-medium">
                            <div className="flex items-center gap-2">
                              <Link to={base} className="truncate hover:underline">
                                {item.name}
                              </Link>
                              {!item.notifications_enabled && (
                                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground">
                                  无回调
                                </span>
                              )}
                            </div>
                          </TableCell>
                          <TableCell>
                            <StatusPill
                              size="xs"
                              label={item.accepting_orders ? "接单中" : "已暂停"}
                              tone={item.accepting_orders ? "success" : "muted"}
                            />
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-2.5">
                              <ShareBar ratio={ratio} height={6} className="flex-1" />
                              <span className="w-10 shrink-0 text-right text-xs text-muted-foreground tabular-nums">
                                {shareLabel}
                              </span>
                            </div>
                          </TableCell>
                          <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
                            <span className="text-foreground">{count(item.confirmed_count)}</span>
                            <span className="mx-1">/</span>
                            <span>{count(item.pending_orders)}</span>
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {item.work_items > 0 ? (
                              <Badge
                                variant="outline"
                                className="tabular-nums hover:border-foreground/30"
                                render={<Link to={`${base}/work-items`} />}
                              >
                                {count(item.work_items)}
                              </Badge>
                            ) : (
                              <span className="text-muted-foreground">0</span>
                            )}
                          </TableCell>
                          <TableCell className="pr-4 text-right font-medium tabular-nums">
                            {amount}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>

                <div className="divide-y overflow-hidden rounded-lg border bg-card lg:hidden">
                  {siteRanking.map(({ item, base, shareLabel, amount }) => (
                    <Link
                      key={item.client_id}
                      to={base}
                      className="flex flex-col gap-2 px-4 py-3 transition-colors hover:bg-muted/45"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span className="truncate text-sm font-medium text-foreground">
                          {item.name}
                        </span>
                        <span className="shrink-0 text-sm font-medium tabular-nums">
                          {amount}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
                        <span>{count(item.confirmed_count)} 笔 · 占比 {shareLabel}</span>
                        {!item.accepting_orders && <span>已暂停</span>}
                        {item.work_items > 0 && (
                          <span className="ml-auto text-warning-foreground">待处理 {count(item.work_items)}</span>
                        )}
                      </div>
                    </Link>
                  ))}
                </div>

                {(totalSitesCount > siteRanking.length || siteOverview?.page.next_cursor) && (
                  <div className="flex items-center justify-between px-1 text-xs text-muted-foreground">
                    <span className="tabular-nums">
                      仅展示收款前 {siteRanking.length} 个（共 {count(totalSitesCount)} 个在用网站）
                    </span>
                    <Link to="/sites" className="font-medium text-foreground hover:underline">
                      查看全部网站 →
                    </Link>
                  </div>
                )}
              </>
            )}
          </TabsContent>
        )}

        {/* Tab 3: Daily Breakdown (full natural page flow, zero inner vertical scroll trap) */}
        <TabsContent value="daily" className="relative flex flex-col gap-3 lg:min-h-[540px]">
          {analyticsQuery.isPending ? (
            <TabSkeletonCard>
              <div className="flex items-center justify-between gap-4 bg-muted px-4 py-2.5">
                <Skeleton className="h-4 w-12" />
                <Skeleton className="h-4 w-28 sm:w-44" />
              </div>
              {Array.from({ length: Math.min(rangeNum, 12) }, (_, i) => (
                <div key={`dsk-${i}`} className="flex h-11 items-center justify-between gap-4 px-4">
                  <Skeleton className="h-3.5 w-16 sm:w-24" />
                  <div className="flex items-center gap-4 sm:gap-8">
                    <Skeleton className="h-3.5 w-8" />
                    <Skeleton className="h-3.5 w-16" />
                    <Skeleton className="hidden h-3.5 w-14 sm:block" />
                  </div>
                </div>
              ))}
            </TabSkeletonCard>
          ) : !dailyStats ? (
            <div className="rounded-lg border bg-card py-14 text-center text-sm text-muted-foreground">
              选定周期内暂无每日数据。
            </div>
          ) : (
            <div className="@container/daily rounded-lg border bg-card">
              <Table
                containerClassName="rounded-lg @min-[36rem]/daily:overflow-visible"
                className="overview-daily max-sm:text-xs max-sm:[&_td]:px-1.5 max-sm:[&_th]:px-1.5"
                containerLabel="每日汇总明细"
              >
                <TableHeader className="bg-muted [&_th]:sticky [&_th]:top-(--header-height) [&_th]:z-10 [&_th]:bg-muted [&_th]:shadow-[inset_0_-1px_0_var(--border)]">
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="pl-4">日期</TableHead>
                    <TableHead className="text-right">创建</TableHead>
                    <TableHead className="text-right">确认次数</TableHead>
                    <TableHead className="text-right">确认金额</TableHead>
                    <TableHead className="hidden pr-4 text-right sm:table-cell">
                      通知（送达 / 失败）
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {dailyDesc.map((d) => {
                    const isToday = d.date === todayIso;
                    const peakRatio = d.confirmed_amount_cents / dailyStats.maxAmountCents;
                    return (
                      <TableRow key={d.date} className={cn("h-11", isToday && "bg-muted/30")}>
                        <TableCell className="pl-4 font-mono text-xs text-muted-foreground tabular-nums">
                          <span className="inline-flex items-center gap-1.5">
                            <span className={cn("hidden sm:inline", isToday && "font-medium text-foreground")}>
                              {d.date}
                            </span>
                            <time className="sm:hidden" dateTime={d.date}>
                              {isToday ? "今日" : d.date.slice(5)}
                            </time>
                            {isToday && (
                              <span className="hidden rounded bg-muted sm:inline px-1 py-0.5 font-sans text-[10px] text-foreground">
                                今日
                              </span>
                            )}
                          </span>
                        </TableCell>
                        <DailyCountCells created={d.orders_created} confirmed={d.confirmations} />
                        <TableCell className="text-right font-medium tabular-nums">
                          <div className="flex flex-col items-end gap-1">
                            <span>{money(d.confirmed_amount_cents)}</span>
                            <span className="hidden w-24 lg:block">
                              <ShareBar ratio={peakRatio} height={4} />
                            </span>
                          </div>
                        </TableCell>
                        <DailyNotificationCell
                          ack={d.notifications_acknowledged}
                          failed={d.notifications_failed}
                        />
                      </TableRow>
                    );
                  })}
                </TableBody>
                <TableFooter>
                  <TableRow className="h-11 hover:bg-transparent">
                    <TableCell className="pl-4 text-xs font-medium text-foreground">
                      <span className="hidden sm:inline">近 {range} 天</span>合计
                    </TableCell>
                    <DailyCountCells
                      created={dailyStats.totals.cumOrdersCreated}
                      confirmed={dailyStats.totals.cumConfirmations}
                    />
                    <TableCell className="text-right font-semibold tabular-nums">
                      {money(dailyStats.totals.cumAmountCents)}
                    </TableCell>
                    <DailyNotificationCell
                      ack={dailyStats.totals.cumAck}
                      failed={dailyStats.totals.cumFailed}
                    />
                  </TableRow>
                </TableFooter>
              </Table>
            </div>
          )}
        </TabsContent>
      </Tabs>

      {/* Quick Order Detail Sheet */}
      <DetailSheet
        open={activeOrderId !== null}
        onOpenChange={(open) => !open && setActiveOrderId(null)}
        title={activeOrder?.product_name ?? shortId(activeOrderId)}
        description={activeOrder?.merchant_order_no}
        position={
          activeOrderIndex >= 0
            ? { current: activeOrderIndex + 1, total: recentOrders.length }
            : null
        }
        fullPageTo={
          activeOrderId
            ? scopedPath(`/orders/${encodeURIComponent(activeOrderId)}`, siteId)
            : undefined
        }
        scrollResetKey={activeOrderId}
        hasPrev={activeOrderIndex > 0}
        hasNext={activeOrderIndex >= 0 && activeOrderIndex < recentOrders.length - 1}
        onPrev={() => stepOrder(-1)}
        onNext={() => stepOrder(1)}
      >
        {activeOrderId && (
          <OrderDetailView
            key={`${siteId ?? "all"}:${activeOrderId}`}
            orderId={activeOrderId}
            siteId={siteId}
            mode="sheet"
          />
        )}
      </DetailSheet>
    </div>
  );
}

function SetupGuideCard() {
  const { session, demoReadOnly } = useAuth();
  const { accounts, sites, openTestPayment } = useWorkspace();
  const available = new Set(accounts.filter(canCollect).map((account) => account.id));
  const hasReadyAccount = available.size > 0;
  const testSite = sites.find(({ configuration }) =>
    configuration.accepting_orders &&
    configuration.collection?.accounts.some((route) => available.has(route.account_id)),
  );

  const steps = [
    {
      step: 1,
      done: hasReadyAccount,
      current: !hasReadyAccount,
      title: "配置支付宝收款账号",
      desc: hasReadyAccount ? "收款账号已配置。" : "添加收款码，配置支付宝应用和密钥。",
      cta: hasReadyAccount ? "管理账号" : "前往配置账号",
      to: "/accounts",
    },
    {
      step: 2,
      done: Boolean(testSite),
      current: hasReadyAccount && !testSite,
      title: "新建并绑定业务网站",
      desc: testSite
        ? `已绑定「${testSite.configuration.name}」。`
        : sites.length > 0
          ? "请核对网站的接单开关和收款账号。"
          : "选择收款账号，设置网站名称和域名。",
      cta: sites.length > 0 ? "查看网站" : "新建业务网站",
      to: sites.length > 0 ? "/sites" : "/sites/new",
    },
    {
      step: 3,
      done: false,
      current: Boolean(testSite),
      title: "发起一笔测试收款",
      desc: demoReadOnly
        ? "只读演示无法创建测试订单。"
        : session?.temporaryPreview
          ? "使用演示订单查看付款流程，不会实际转账。"
          : "测试需实际付款。要验证回调，请从业务网站下单。",
      cta: "发起测试收款",
      onClick: () => openTestPayment(testSite?.client_id),
      disabled: demoReadOnly || !testSite,
    },
  ];

  return (
    <Card className="gap-4 py-4 shadow-xs sm:py-5">
      <CardHeader className="gap-1">
        <CardTitle className="text-base">3 步完成首次收款配置</CardTitle>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-3 @3xl/main:grid-cols-3">
        {steps.map((item) => (
          <div
            key={item.step}
            className={cn(
              "flex flex-col justify-between gap-3 rounded-lg border p-3.5",
              item.current ? "border-foreground/35 bg-muted/35" : "bg-card",
            )}
          >
            <div className="flex items-start gap-2.5">
              {item.done ? (
                <CheckCircle2Icon
                  className="mt-0.5 size-4 shrink-0 text-success-foreground"
                  aria-hidden="true"
                />
              ) : (
                <span
                  aria-hidden="true"
                  className={cn(
                    "mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full border font-mono text-[10px] font-semibold tabular-nums",
                    item.current
                      ? "border-foreground bg-foreground text-background"
                      : "border-border text-muted-foreground",
                  )}
                >
                  {item.step}
                </span>
              )}
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-sm font-medium text-foreground">{item.title}</span>
                <span className="text-xs leading-relaxed wrap-anywhere text-muted-foreground">
                  {item.desc}
                </span>
              </div>
            </div>
            <div>
              <Button
                size="xs"
                variant={item.current ? "default" : "outline"}
                {...(item.to
                  ? { render: <Link to={item.to} />, nativeButton: false }
                  : { type: "button", onClick: item.onClick, disabled: item.disabled })}
              >
                {item.cta}
              </Button>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function WorkItemLink({ type, color, children }: {
  type: "FINANCIAL_EXCEPTION" | "LEDGER_CONFLICT" | "NOTIFICATION_FAILURE";
  color: string;
  children: ReactNode;
}) {
  return (
    <Link
      to={`/work-items?type=${type}`}
      className="inline-flex min-h-6 items-center gap-1 transition-colors hover:text-foreground hover:underline"
    >
      <span aria-hidden="true" className={cn("size-1.5 rounded-full", color)} />
      {children}
    </Link>
  );
}

function KpiCard(props: {
  label: string;
  to: string;
  title?: string;
  value: ReactNode;
  loading: boolean;
  skeletonWidth: string;
  action?: ReactNode;
  footer: ReactNode;
  layout?: "amount" | "work";
}) {
  const amount = props.layout === "amount";
  const work = props.layout === "work";
  const standard = !props.layout;
  return (
    <Card className={cn(
      KPI_CARD_BASE,
      !standard && "col-span-full sm:@xl/main:col-span-1",
      work && "max-sm:flex-row max-sm:flex-wrap max-sm:items-center max-sm:justify-between",
    )}>
      <CardHeader className={cn(
        "gap-1",
        work && "max-sm:flex max-sm:items-center max-sm:gap-2 max-sm:pr-0 max-sm:shrink-0 max-sm:[container-type:normal] max-sm:whitespace-nowrap",
      )}>
        <CardDescription>
          <Link
            to={props.to}
            title={props.title}
            className={cn(
              "inline-flex min-h-6 items-center gap-1 hover:text-foreground",
              standard && "whitespace-nowrap text-xs transition-colors sm:text-sm",
              work && "text-muted-foreground transition-colors",
            )}
          >
            {amount ? props.label : <span>{props.label}</span>}
            <ArrowUpRightIcon
              aria-hidden="true"
              className={cn(
                "size-3 opacity-60",
                standard && "hidden @[175px]/card:inline-block",
                work && "hidden @[320px]/card:inline-block sm:inline-block",
              )}
            />
          </Link>
        </CardDescription>
        <CardTitle className={cn(
          "font-semibold tracking-tight tabular-nums",
          amount && "min-w-0 text-[min(1.875rem,14cqi)] wrap-anywhere",
          standard && "text-xl sm:text-2xl @[240px]/card:text-3xl",
          work && "text-base sm:text-2xl sm:@[240px]/card:text-3xl",
        )}>
          {props.loading ? <Skeleton className={cn("h-8", props.skeletonWidth)} /> : props.value}
        </CardTitle>
        {props.action && <CardAction>{props.action}</CardAction>}
      </CardHeader>
      <CardFooter className={cn(
        KPI_FOOTER,
        standard && "@max-[204px]/card:flex-col @max-[204px]/card:items-start",
        work && "max-sm:my-auto max-sm:ml-auto max-sm:pl-0",
      )}>
        {props.footer}
      </CardFooter>
    </Card>
  );
}

function TrendTelemetryStrip({
  pending,
  stats,
  metric,
  isCumulative,
  confirmedTotalCents,
}: {
  pending: boolean;
  stats: DailyStats | null;
  metric: MetricMode;
  isCumulative: boolean;
  confirmedTotalCents: number;
}) {
  if (pending) {
    return (
      <div
        aria-hidden="true"
        className="order-1 flex min-h-[37px] items-center justify-between gap-4 border-y border-border/60 bg-muted/25 px-4 py-2 sm:order-none sm:px-6"
      >
        <Skeleton className="h-4 w-56" />
        <Skeleton className="hidden h-4 w-28 sm:block" />
      </div>
    );
  }
  if (!stats) return null;

  const em = (val: ReactNode, danger = false) => (
    <strong className={cn("font-medium", danger ? "text-danger-foreground" : "text-foreground")}>
      {val}
    </strong>
  );
  const legend =
    metric === "orders"
      ? [
          { dot: "bg-primary", label: "确认收款" },
          { dot: "bg-chart-2", label: "创建订单" },
        ]
      : metric === "webhooks"
        ? [
            { dot: "bg-primary", label: "通知送达" },
            { dot: "bg-danger-foreground", label: "失败批次" },
          ]
        : null;

  return (
    <div className="order-1 flex min-h-[37px] flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-y border-border/60 bg-muted/25 px-4 py-2 text-xs tabular-nums sm:order-none sm:px-6">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
        {metric === "amount" ? (
          <>
            {isCumulative && <span>周期累计 {em(money(confirmedTotalCents))}</span>}
            <span className={cn(!isCumulative && "inline-flex items-center gap-1.5")}>
              {!isCumulative && (
                <span
                  aria-hidden="true"
                  className="inline-block w-3 border-t border-dashed border-muted-foreground/75"
                />
              )}
              日均确认金额（不含今日） {em(money(stats.avgAmountCents))}
            </span>
            {!isCumulative && (
              <span>
                峰值 {em(money(stats.peakAmount.confirmed_amount_cents))} ({shortDateLabel(stats.peakAmount.date)})
              </span>
            )}
            {stats.today && (
              <span>
                {isCumulative ? "今日新增" : "今日"} {em(money(stats.today.confirmed_amount_cents))}
              </span>
            )}
          </>
        ) : metric === "orders" ? (
          <>
            {isCumulative && (
              <span>
                周期累计 {em(count(stats.totals.cumConfirmations))} 确认 /{" "}
                {em(count(stats.totals.cumOrdersCreated))} 创建
              </span>
            )}
            <span>日均创建（不含今日） {em(stats.avgOrders)} 笔</span>
            {isCumulative ? (
              stats.today && <span>今日新增 {em(count(stats.today.orders_created))} 笔</span>
            ) : (
              <span>
                峰值 {em(count(stats.peakOrders.orders_created))} 笔 ({shortDateLabel(stats.peakOrders.date)})
              </span>
            )}
          </>
        ) : (
          <>
            <span>
              {isCumulative ? "周期累计送达" : "送达"} {em(count(stats.totals.cumAck))} 批
            </span>
            <span>
              {isCumulative ? "累计失败" : "失败"}{" "}
              {em(count(stats.totals.cumFailed), stats.totals.cumFailed > 0)} 批
            </span>
          </>
        )}
      </div>
      {legend && (
        <div className="flex items-center gap-3 text-muted-foreground">
          {legend.map((item) => (
            <span key={item.label} className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className={cn("size-2 rounded-full", item.dot)} />
              {item.label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function QueryError({ query }: { query: { error: unknown; refetch: () => unknown } }) {
  return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
}

function TabSkeletonCard({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-[540px]">
      <div className="divide-y overflow-hidden rounded-lg border bg-card">{children}</div>
    </div>
  );
}

function TabEmptyPanel({ title, description }: { title: string; description: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-1 rounded-lg border bg-card px-4 py-14 text-center">
      <span className="text-sm font-medium text-foreground">{title}</span>
      <span className="text-xs text-muted-foreground">{description}</span>
    </div>
  );
}

function DailyCountCells({ created, confirmed }: { created: number; confirmed: number }) {
  return (
    <>
      <TableCell className="text-right tabular-nums">
        <span className="hidden @max-[18rem]/daily:inline">创建 </span>{count(created)}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        <span className="hidden @max-[18rem]/daily:inline">确认 </span>{count(confirmed)}
      </TableCell>
    </>
  );
}

function DailyNotificationCell({ ack, failed }: { ack: number; failed: number }) {
  return (
    <TableCell className="hidden pr-4 text-right text-xs tabular-nums sm:table-cell">
      <span className="text-muted-foreground">{count(ack)}</span>
      <span className="mx-1 text-muted-foreground">/</span>
      <span className={failed > 0 ? "font-medium text-danger-foreground" : "text-muted-foreground"}>
        {count(failed)}
      </span>
    </TableCell>
  );
}
