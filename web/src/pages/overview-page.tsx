import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearchParams } from "react-router";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  XAxis,
  YAxis,
} from "recharts";
import {
  AlertTriangleIcon,
  AreaChartIcon,
  ArrowUpRightIcon,
  BarChart3Icon,
  CheckCircle2Icon,
  ChevronRightIcon,
  TrendingUpIcon,
} from "lucide-react";
import { cn } from "cn";
import {
  api,
  result,
  type AdminOrderSummary,
  type AdminWorkItem,
  type DashboardChartType,
} from "@/api/client";
import { CopyText } from "@/components/copy-text";
import { DetailSheet } from "@/components/detail-sheet";
import { ErrorState } from "@/components/error-state";
import { MiniSparkline, ProportionalBar, ShareBar } from "@/components/micro-viz";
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
  ChartContainer,
  ChartTooltip,
  type ChartConfig,
} from "@/components/ui/chart";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useWorkspace } from "@/context/workspace";
import { OrderDetailView } from "@/features/orders/order-detail-view";
import { useScrollFade } from "@/hooks/use-scroll-fade";
import {
  compactDateTime,
  count,
  money,
  preciseDateTime,
  shortId,
  signedMoneyDelta,
} from "@/lib/format";
import {
  CONFLICT_TYPE_LABEL,
  EXCEPTION_TYPE_LABEL,
  orderPrimaryStatus,
  webhookErrorLabel,
  webhookEventLabel,
} from "@/lib/labels";
import { scopedPath, siteBasePath, workItemDetailPath } from "@/lib/scope";
import { fetchAnalytics, fetchOrders, fetchWorkItems } from "@/lib/site-api";
import { beijingDate } from "../../../src/shared/created-dates";

type RangeDays = "90" | "30" | "7";
type MetricMode = "amount" | "orders" | "webhooks";
type OverviewTab = "orders" | "work-items" | "sites" | "daily";

interface DailyPoint {
  date: string;
  day: string;
  amountYuan: number;
  confirmed_amount_cents: number;
  orders_created: number;
  confirmations: number;
  notifications_acknowledged: number;
  notifications_failed: number;
  cumAmountCents: number;
  cumAmountYuan: number;
  cumOrdersCreated: number;
  cumConfirmations: number;
  cumAck: number;
  cumFailed: number;
}

const RANGE_ITEMS: Array<{ value: RangeDays; label: string }> = [
  { value: "7", label: "近 7 天" },
  { value: "30", label: "近 30 天" },
  { value: "90", label: "近 90 天" },
];

const METRIC_ITEMS: Array<{ value: MetricMode; label: string; short: string }> = [
  { value: "amount", label: "收款金额", short: "金额" },
  { value: "orders", label: "订单笔数", short: "订单" },
  { value: "webhooks", label: "回调投递", short: "回调" },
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

const chartConfig: ChartConfig = {
  amountYuan: { label: "确认金额", color: "var(--primary)" },
  cumAmountYuan: { label: "累计确认金额", color: "var(--primary)" },
  orders_created: { label: "创建订单", color: "var(--chart-2)" },
  cumOrdersCreated: { label: "累计创建订单", color: "var(--chart-2)" },
  confirmations: { label: "确认收款", color: "var(--primary)" },
  cumConfirmations: { label: "累计确认收款", color: "var(--primary)" },
  notifications_acknowledged: { label: "通知送达", color: "var(--primary)" },
  cumAck: { label: "累计通知送达", color: "var(--primary)" },
  notifications_failed: { label: "通知失败", color: "var(--danger-foreground)" },
  cumFailed: { label: "累计通知失败", color: "var(--danger-foreground)" },
};

const integerFormatter = new Intl.NumberFormat("zh-CN");

function formatAxisYuan(value: number): string {
  if (Math.abs(value) >= 100_000) return `¥${integerFormatter.format(Math.round(value / 10_000))}万`;
  if (Math.abs(value) >= 10_000) return `¥${(value / 10_000).toFixed(1).replace(/\.0$/, "")}万`;
  return `¥${integerFormatter.format(Math.round(value))}`;
}

function shortDateLabel(isoDate: string): string {
  const parts = isoDate.split("-");
  if (parts.length !== 3) return isoDate;
  return `${Number(parts[1])}/${Number(parts[2])}`;
}

function formatSharePct(part: number, total: number): { label: string; ratio: number } {
  if (total <= 0 || part <= 0) return { label: "0%", ratio: 0 };
  const ratio = part / total;
  const pct = Math.round(ratio * 100);
  if (pct === 0) return { label: "<1%", ratio };
  return { label: `${pct}%`, ratio };
}

function parseRange(raw: string | null): RangeDays {
  return raw === "7" || raw === "30" || raw === "90" ? raw : "30";
}

function parseMetric(raw: string | null): MetricMode {
  return raw === "amount" || raw === "orders" || raw === "webhooks" ? raw : "amount";
}

function normalizeChartType(raw: unknown): DashboardChartType {
  return raw === "BAR" || raw === "CUMULATIVE" ? raw : "AREA";
}

function parseChartTypeParam(raw: string | null): DashboardChartType | null {
  if (raw === "AREA" || raw === "BAR" || raw === "CUMULATIVE") return raw;
  if (raw === "LINE") return "AREA";
  return null;
}

function parseTab(raw: string | null, siteId: string | null): OverviewTab {
  if (raw === "work-items" || raw === "daily") return raw;
  if (raw === "sites" && !siteId) return "sites";
  return "orders";
}

function workItemHeadline(item: AdminWorkItem): string {
  if (item.type === "FINANCIAL_EXCEPTION") {
    return EXCEPTION_TYPE_LABEL[item.exception_type] ?? item.exception_type;
  }
  if (item.type === "LEDGER_CONFLICT") {
    return CONFLICT_TYPE_LABEL[item.conflict_type] ?? item.conflict_type;
  }
  return item.status === "RETRY_WAIT"
    ? `通知待重试 · ${webhookEventLabel(item.event_type)}`
    : `通知失败 · ${webhookEventLabel(item.event_type)}`;
}

function workItemIsDanger(item: AdminWorkItem): boolean {
  if (item.type === "LEDGER_CONFLICT") return true;
  if (item.type === "NOTIFICATION_FAILURE") return item.status !== "RETRY_WAIT";
  return false;
}

/** Rich CSP-safe Recharts tooltip showing fixed 2-decimal currency and daily context. */
function OverviewTooltip({
  active,
  payload,
  metric,
  todayIso,
  cumulative = false,
}: {
  active?: boolean;
  payload?: ReadonlyArray<{ payload?: DailyPoint }>;
  metric: MetricMode;
  todayIso: string;
  cumulative?: boolean;
}) {
  if (!active || !payload?.length) return null;
  const point = payload[0]?.payload;
  if (!point) return null;
  const isToday = point.date === todayIso;
  const dayRate =
    point.orders_created > 0
      ? Math.round((point.confirmations / point.orders_created) * 100)
      : null;

  return (
    <div className="min-w-44 rounded-lg border border-border/80 bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      <div className="mb-1.5 flex items-center justify-between gap-3 border-b border-border/60 pb-1">
        <span className="font-mono font-medium tabular-nums">{point.date}</span>
        {isToday && <span className="text-[11px] text-muted-foreground">今日进行中</span>}
      </div>
      {metric === "amount" ? (
        <div className="flex flex-col gap-1 tabular-nums">
          {cumulative ? (
            <>
              <div className="flex items-center justify-between gap-4">
                <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                  <span aria-hidden="true" className="size-2 rounded-full bg-primary" />
                  截至当日累计
                </span>
                <span className="font-semibold text-foreground">
                  {money(point.cumAmountCents)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-4 text-[11px] text-muted-foreground">
                <span>当日新增</span>
                <span className="font-medium text-foreground">
                  {money(point.confirmed_amount_cents)}
                </span>
              </div>
            </>
          ) : (
            <div className="flex items-center justify-between gap-4">
              <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                <span aria-hidden="true" className="size-2 rounded-full bg-primary" />
                确认金额
              </span>
              <span className="font-semibold text-foreground">
                {money(point.confirmed_amount_cents)}
              </span>
            </div>
          )}
          <div className="flex items-center justify-between gap-4 text-[11px] text-muted-foreground">
            <span>{cumulative ? "当日确认 / 创建" : "确认 / 创建"}</span>
            <span>
              {count(point.confirmations)} / {count(point.orders_created)} 笔
              {dayRate !== null ? ` · ${dayRate}%` : ""}
            </span>
          </div>
        </div>
      ) : metric === "orders" ? (
        <div className="flex flex-col gap-1 tabular-nums">
          <div className="flex items-center justify-between gap-4">
            <span className="inline-flex items-center gap-1.5 text-muted-foreground">
              <span aria-hidden="true" className="size-2 rounded-full bg-primary" />
              {cumulative ? "截至当日累计确认" : "确认收款"}
            </span>
            <span className="font-semibold text-foreground">
              {count(cumulative ? point.cumConfirmations : point.confirmations)} 笔
            </span>
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="inline-flex items-center gap-1.5 text-muted-foreground">
              <span aria-hidden="true" className="size-2 rounded-full bg-chart-2" />
              {cumulative ? "截至当日累计创建" : "创建订单"}
            </span>
            <span className="font-medium text-foreground">
              {count(cumulative ? point.cumOrdersCreated : point.orders_created)} 笔
            </span>
          </div>
          <div className="flex items-center justify-between gap-4 text-[11px] text-muted-foreground">
            <span>{cumulative ? "当日新增" : "当日金额"}</span>
            <span>
              {cumulative
                ? `${count(point.confirmations)} / ${count(point.orders_created)} 笔`
                : money(point.confirmed_amount_cents)}
            </span>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-1 tabular-nums">
          <div className="flex items-center justify-between gap-4">
            <span className="inline-flex items-center gap-1.5 text-muted-foreground">
              <span aria-hidden="true" className="size-2 rounded-full bg-primary" />
              {cumulative ? "截至当日累计送达" : "通知送达"}
            </span>
            <span className="font-semibold text-foreground">
              {count(cumulative ? point.cumAck : point.notifications_acknowledged)} 笔
            </span>
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="inline-flex items-center gap-1.5 text-muted-foreground">
              <span aria-hidden="true" className="size-2 rounded-full bg-danger-foreground" />
              {cumulative ? "截至当日累计失败" : "通知失败"}
            </span>
            <span
              className={cn(
                "font-medium",
                (cumulative ? point.cumFailed : point.notifications_failed) > 0
                  ? "text-danger-foreground"
                  : "text-foreground",
              )}
            >
              {count(cumulative ? point.cumFailed : point.notifications_failed)} 笔
            </span>
          </div>
          {cumulative && (
            <div className="flex items-center justify-between gap-4 text-[11px] text-muted-foreground">
              <span>当日新增</span>
              <span>
                {count(point.notifications_acknowledged)} 送达 / {count(point.notifications_failed)} 失败
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const KPI_CARD_BASE =
  "@container/card gap-3 bg-card py-4 shadow-xs [--card-spacing:--spacing(4)] has-data-[slot=card-footer]:pb-4 sm:gap-4 sm:py-5 sm:[--card-spacing:--spacing(5)] sm:has-data-[slot=card-footer]:pb-5";

export function OverviewPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    siteId,
    sites,
    accounts,
    status,
    settings,
    siteName,
    workItemCount,
    workItemsSummary,
    workItemsLoading,
    openTestPayment,
  } = useWorkspace();

  const range = parseRange(searchParams.get("range"));
  const metric = parseMetric(searchParams.get("metric"));
  const tableTab = parseTab(searchParams.get("tab"), siteId);

  const [activeOrderId, setActiveOrderId] = useState<string | null>(null);
  const lastOrderRef = useRef<AdminOrderSummary | null>(null);
  const tabScrollRef = useScrollFade<HTMLDivElement>(tableTab);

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

  // Clear open order drawer ONLY when switching workspace scope (not on tab click).
  useEffect(() => {
    setActiveOrderId(null);
    lastOrderRef.current = null;
  }, [siteId]);

  const rangeNum = Number(range) as 7 | 30 | 90;
  const chartParam = parseChartTypeParam(searchParams.get("chart"));
  const defaultChartType = normalizeChartType(settings?.display.dashboard_chart_type);
  const chartType = chartParam ?? defaultChartType;
  const hasReadyAccount = accounts.some((a) => a.enabled && a.configured);
  const isCumulative = chartType === "CUMULATIVE";
  const todayIso = useMemo(() => beijingDate(), []);

  const analyticsQuery = useQuery({
    queryKey: ["analytics", siteId ?? "all", rangeNum],
    queryFn: ({ signal }) => fetchAnalytics(siteId, rangeNum, signal),
    placeholderData: keepPreviousData,
  });

  const siteOverviewQuery = useQuery({
    queryKey: ["site-overview", rangeNum],
    enabled: !siteId,
    queryFn: ({ signal }) =>
      result(
        api.listSiteOverview({
          query: { range: rangeNum, limit: 10, sort_by: "amount" },
          signal,
        }),
      ),
    placeholderData: keepPreviousData,
  });

  const workItemsQuery = useQuery({
    queryKey: ["overview-work-items", siteId ?? "all"],
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      fetchWorkItems(
        siteId,
        { visibility: "ACTIVE", sort_by: "priority", sort_order: "desc", limit: 10 },
        signal,
      ),
  });

  const recentOrdersQuery = useQuery({
    queryKey: ["overview-recent-orders", siteId ?? "all"],
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      fetchOrders(
        siteId,
        { sort_by: "created_at", sort_order: "desc", limit: 10 },
        signal,
      ),
  });

  const analytics = analyticsQuery.data?.data;
  const settledRangeRef = useRef(range);
  if (!analyticsQuery.isPlaceholderData && analytics) {
    settledRangeRef.current = range;
  }
  const displayedRange = analyticsQuery.isPlaceholderData ? settledRangeRef.current : range;
  const chartData = useMemo<DailyPoint[]>(() => {
    let cumAmountCents = 0;
    let cumOrdersCreated = 0;
    let cumConfirmations = 0;
    let cumAck = 0;
    let cumFailed = 0;
    return (analytics?.daily ?? []).map((d) => {
      cumAmountCents += d.confirmed_amount_cents;
      cumOrdersCreated += d.orders_created;
      cumConfirmations += d.confirmations;
      cumAck += d.notifications_acknowledged;
      cumFailed += d.notifications_failed;
      return {
        ...d,
        day: shortDateLabel(d.date),
        amountYuan: Number((d.confirmed_amount_cents / 100).toFixed(2)),
        cumAmountCents,
        cumAmountYuan: Number((cumAmountCents / 100).toFixed(2)),
        cumOrdersCreated,
        cumConfirmations,
        cumAck,
        cumFailed,
      };
    });
  }, [analytics]);
  const dailyDesc = useMemo(() => [...chartData].reverse(), [chartData]);

  // Derived telemetry computed transparently from `daily[]` (no fabricated estimates).
  const dailyStats = useMemo(() => {
    if (chartData.length === 0) return null;
    // Exclude trailing partial "today" when computing completed-day daily average & peak if >= 2 days.
    const last = chartData.at(-1)!;
    const hasPartialToday = last.date === todayIso && chartData.length > 1;
    const sample = hasPartialToday ? chartData.slice(0, -1) : chartData;
    const totalAmount = sample.reduce((s, d) => s + d.confirmed_amount_cents, 0);
    const avgAmountCents = sample.length > 0 ? Math.round(totalAmount / sample.length) : 0;
    const peakAmount = chartData.reduce(
      (best, d) => (d.confirmed_amount_cents > best.confirmed_amount_cents ? d : best),
      chartData[0]!,
    );
    const maxAmountCents = Math.max(peakAmount.confirmed_amount_cents, 1);

    const avgOrders =
      sample.length > 0
        ? (sample.reduce((s, d) => s + d.orders_created, 0) / sample.length).toFixed(1)
        : "0";
    const peakOrders = chartData.reduce(
      (best, d) => (d.orders_created > best.orders_created ? d : best),
      chartData[0]!,
    );
    const totalFailed = chartData.reduce((s, d) => s + d.notifications_failed, 0);
    const totalAck = chartData.reduce((s, d) => s + d.notifications_acknowledged, 0);

    // Compare recent complete half-window vs prior half-window (only meaningful for 30d/90d when prior > 0).
    let halfDeltaPct: number | null = null;
    if (sample.length >= 14) {
      const span = Math.min(7, Math.floor(sample.length / 2));
      const recent = sample.slice(-span).reduce((s, d) => s + d.confirmed_amount_cents, 0);
      const prior = sample.slice(-span * 2, -span).reduce((s, d) => s + d.confirmed_amount_cents, 0);
      if (prior > 0) {
        halfDeltaPct = Math.round(((recent - prior) / prior) * 100);
      }
    }

    return {
      hasPartialToday,
      today: hasPartialToday ? last : null,
      avgAmountCents,
      avgAmountYuan: Number((avgAmountCents / 100).toFixed(2)),
      peakAmount,
      maxAmountCents,
      avgOrders,
      peakOrders,
      totalFailed,
      totalAck,
      halfDeltaPct,
      sparkValues: sample.map((d) => d.confirmed_amount_cents),
    };
  }, [chartData, todayIso]);

  const avgTicketCents = useMemo(() => {
    if (!analytics || analytics.confirmations.count === 0) return null;
    return Math.round(analytics.confirmations.amount_cents / analytics.confirmations.count);
  }, [analytics]);

  const conversionRate = useMemo(() => {
    if (!analytics || analytics.orders.created === 0) return null;
    return Math.round((analytics.orders.ever_confirmed / analytics.orders.created) * 100);
  }, [analytics]);

  const webhookRate = useMemo(() => {
    if (!analytics) return null;
    const total = analytics.notifications.acknowledged + analytics.notifications.failed;
    if (total === 0) return null;
    return Math.round((analytics.notifications.acknowledged / total) * 100);
  }, [analytics]);

  const recentOrders = recentOrdersQuery.data?.data ?? [];
  const workItems = workItemsQuery.data?.data ?? [];
  const siteRanking = siteOverviewQuery.data?.data ?? [];
  const totalSiteAmount = siteOverviewQuery.data?.total_confirmed_amount_cents ?? 0;
  const totalSitesCount = siteOverviewQuery.data?.total_sites ?? siteRanking.length;

  const dateRangeText = useMemo(() => {
    const first = analytics?.daily[0]?.date;
    const last = analytics?.daily.at(-1)?.date;
    if (first && last) return `${first} 至 ${last}`;
    return null;
  }, [analytics]);

  const activeOrderIndex = activeOrderId
    ? recentOrders.findIndex((o) => o.order_id === activeOrderId)
    : -1;
  const matchedOrder = activeOrderIndex >= 0 ? recentOrders[activeOrderIndex]! : null;
  if (matchedOrder) lastOrderRef.current = matchedOrder;
  const activeOrder = matchedOrder ?? (lastOrderRef.current?.order_id === activeOrderId ? lastOrderRef.current : null);

  const metricHeadline = isCumulative
    ? metric === "amount"
      ? "收款金额累计"
      : metric === "orders"
        ? "订单与确认累计"
        : "回调投递累计"
    : metric === "amount"
      ? "收款金额趋势"
      : metric === "orders"
        ? "订单与确认趋势"
        : "回调投递趋势";

  const tabAction = useMemo(() => {
    if (tableTab === "orders") {
      return { label: "全部订单", to: scopedPath("/orders", siteId) };
    }
    if (tableTab === "work-items") {
      return { label: "进入待处理", to: scopedPath("/work-items", siteId) };
    }
    if (tableTab === "sites" && !siteId) {
      return { label: "管理网站", to: "/sites" };
    }
    return null;
  }, [tableTab, siteId]);

  const coreServiceImpaired = Boolean(
    !siteId &&
      status &&
      status.configured &&
      (!status.database.ok ||
        status.status === "not_ready" ||
        status.ledger.state === "degraded" ||
        status.ledger.state === "stopped" ||
        status.reconciliation.state === "degraded" ||
        status.reconciliation.state === "stopped" ||
        status.webhook.state === "degraded" ||
        status.webhook.state === "stopped"),
  );

  const yAxisWidth = metric === "amount" ? (isCumulative ? 64 : 60) : isCumulative ? 44 : 38;
  const commonXAxis = (
    <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} minTickGap={30} />
  );
  const commonYAxis = (
    <YAxis
      tickLine={false}
      axisLine={false}
      width={yAxisWidth}
      tickFormatter={(v: number) =>
        metric === "amount" ? formatAxisYuan(v) : integerFormatter.format(v)
      }
    />
  );

  return (
    <div className="admin-panel-enter flex flex-1 flex-col gap-4 md:gap-5">
      {status && !status.configured && !siteId && (
        <Card className="gap-4 py-4 shadow-xs sm:py-5">
          <CardHeader className="gap-1">
            <CardTitle className="text-base">3 步完成首次收款配置</CardTitle>
            <CardDescription>
              按顺序配置支付宝收款账号与业务网站后，即可发起测试收款并开启自动对账。
            </CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-3 @3xl/main:grid-cols-3">
            {[
              {
                step: 1,
                done: hasReadyAccount,
                current: !hasReadyAccount,
                title: "配置支付宝收款账号",
                desc: hasReadyAccount
                  ? "已存在可用的支付宝收款账号。"
                  : "填写 AppID 与密钥，让系统能够自动查询收款账单。",
                cta: hasReadyAccount ? "管理账号" : "前往配置账号",
                to: "/accounts",
              },
              {
                step: 2,
                done: sites.length > 0,
                current: hasReadyAccount && sites.length === 0,
                title: "新建并绑定业务网站",
                desc:
                  sites.length > 0
                    ? `已创建 ${sites.length} 个业务网站，请确保其已绑定收款账号。`
                    : "创建业务网站并获取 API / 易支付接入凭证与独立收银台。",
                cta: sites.length > 0 ? "查看网站" : "新建业务网站",
                to: sites.length > 0 ? "/sites" : "/sites/new",
              },
              {
                step: 3,
                done: false,
                current: hasReadyAccount && sites.length > 0,
                title: "发起一笔测试收款",
                desc: "用 ¥0.01 小额订单验证扫码收银台、查账入账与回调链路。",
                cta: "发起测试收款",
                onClick: () => openTestPayment(),
                disabled: !hasReadyAccount || sites.length === 0,
              },
            ].map((item) => (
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
                    <span className="text-xs leading-relaxed text-muted-foreground">
                      {item.desc}
                    </span>
                  </div>
                </div>
                <div>
                  {"onClick" in item && item.onClick ? (
                    <Button
                      type="button"
                      size="xs"
                      variant={item.current ? "default" : "outline"}
                      disabled={item.disabled}
                      onClick={item.onClick}
                    >
                      {item.cta}
                    </Button>
                  ) : (
                    <Button
                      size="xs"
                      variant={item.current ? "default" : "outline"}
                      render={<Link to={item.to!} />}
                      nativeButton={false}
                    >
                      {item.cta}
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {coreServiceImpaired && status && (
        <Alert variant="destructive">
          <AlertTriangleIcon aria-hidden="true" />
          <AlertTitle>系统服务存在异常</AlertTitle>
          <AlertDescription>
            {!status.database.ok
              ? "数据库连接异常，请立即前往系统运维排查。"
              : status.ledger.state === "degraded" || status.ledger.state === "stopped"
                ? "支付宝流水同步当前降级或失败，请检查密钥与网络状态。"
                : "后台对账或通知服务出现延迟，建议前往系统运维排查。"}
          </AlertDescription>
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

      {analyticsQuery.error && (
        <ErrorState
          error={analyticsQuery.error}
          onRetry={() => void analyticsQuery.refetch()}
        />
      )}

      {/* Band 1: Bespoke financial telemetry cards — compact 2-col hero layout on mobile so chart stays above the fold */}
      <section
        aria-label="核心收款指标"
        className="grid grid-cols-2 gap-3 sm:gap-4 @4xl/main:grid-cols-4"
      >
        {/* Card 1: Confirmed Revenue (confirmation-event cohort) */}
        <Card className={cn(KPI_CARD_BASE, "col-span-2 @xl/main:col-span-1")}>
          <CardHeader className="gap-1">
            <CardDescription className="flex items-center gap-1.5">
              <Link
                to={`${scopedPath("/orders", siteId)}?tab=confirmed`}
                className="inline-flex min-h-6 items-center gap-1 text-muted-foreground transition-colors hover:text-foreground"
                title="按确认收款事件时间汇总（包含跨期确认与后续争议订单），点击查看已确认订单"
              >
                <span>确认收款金额</span>
                <ArrowUpRightIcon className="size-3 opacity-60" aria-hidden="true" />
              </Link>
            </CardDescription>
            <CardTitle className="text-2xl font-semibold tracking-tight tabular-nums @[240px]/card:text-3xl">
              {analyticsQuery.isPending ? (
                <Skeleton className="h-8 w-32" />
              ) : analytics ? (
                money(analytics.confirmations.amount_cents)
              ) : (
                "—"
              )}
            </CardTitle>
            <CardAction>
              {analytics && (
                <Badge
                  variant="outline"
                  className="tabular-nums"
                  title={`近 ${range} 天确认收款事件次数`}
                >
                  {count(analytics.confirmations.count)} 笔
                </Badge>
              )}
            </CardAction>
          </CardHeader>
          <CardFooter className="mt-auto flex-col items-stretch gap-2 border-t-0 bg-transparent py-0 text-xs">
            <div className="flex h-5 items-end">
              {dailyStats && dailyStats.sparkValues.length >= 2 && (
                <MiniSparkline values={dailyStats.sparkValues} className="h-5" />
              )}
            </div>
            <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-muted-foreground tabular-nums">
              <span className="font-medium text-foreground">
                {avgTicketCents !== null ? `笔均 ${money(avgTicketCents)}` : `近 ${range} 天确认汇总`}
              </span>
              <span>
                {analytics
                  ? `待付 ${count(analytics.pending.orders)} 笔`
                  : analyticsQuery.error
                    ? "指标加载失败"
                    : "加载中…"}
              </span>
            </div>
          </CardFooter>
        </Card>

        {/* Card 2: Orders Created (order-creation cohort with transparent ever_confirmed breakdown) */}
        <Card className={KPI_CARD_BASE}>
          <CardHeader className="gap-1">
            <CardDescription>
              <Link
                to={scopedPath("/orders", siteId)}
                className="inline-flex min-h-6 items-center gap-1 whitespace-nowrap text-[11.5px] text-muted-foreground transition-colors hover:text-foreground sm:text-xs"
                title="按订单创建时间汇总，成交率 =（已确认 + 争议）/ 创建总数"
              >
                <span>创建订单</span>
                <ArrowUpRightIcon
                  className="hidden size-3 opacity-60 @[175px]/card:inline-block"
                  aria-hidden="true"
                />
              </Link>
            </CardDescription>
            <CardTitle className="text-xl font-semibold tracking-tight tabular-nums sm:text-2xl @[240px]/card:text-3xl">
              {analyticsQuery.isPending ? (
                <Skeleton className="h-8 w-20" />
              ) : analytics ? (
                count(analytics.orders.created)
              ) : (
                "—"
              )}
            </CardTitle>
            <CardAction>
              {conversionRate !== null && (
                <Badge
                  variant="outline"
                  className="px-1.5 text-[10.5px] tabular-nums @[175px]/card:px-2 @[175px]/card:text-xs"
                  title={
                    analytics
                      ? `曾确认 ${count(analytics.orders.ever_confirmed)} / 创建 ${count(analytics.orders.created)}`
                      : undefined
                  }
                >
                  成交 {conversionRate}%
                </Badge>
              )}
            </CardAction>
          </CardHeader>
          <CardFooter className="mt-auto flex-col items-stretch gap-2 border-t-0 bg-transparent py-0 text-xs">
            <div className="flex h-5 items-end pb-1">
              {analytics && (
                <ProportionalBar
                  height={4}
                  segments={[
                    {
                      key: "confirmed",
                      label: "已确认",
                      value: analytics.orders.confirmed,
                      className: "fill-foreground",
                    },
                    {
                      key: "disputed",
                      label: "有争议",
                      value: analytics.orders.disputed,
                      className: "fill-danger-foreground",
                    },
                    {
                      key: "unpaid",
                      label: "未付款",
                      value: analytics.orders.unpaid,
                      className: "fill-muted-foreground/30",
                    },
                  ]}
                />
              )}
            </div>
            <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-muted-foreground tabular-nums">
              <span className="truncate font-medium text-foreground">
                {analytics
                  ? analytics.orders.disputed > 0
                    ? `确认 ${count(analytics.orders.confirmed)} · 争议 ${count(analytics.orders.disputed)}`
                    : `已确认 ${count(analytics.orders.confirmed)} 笔`
                  : "订单统计"}
              </span>
              <span className="truncate">
                {analytics
                  ? `未付 ${count(analytics.orders.unpaid)} 笔`
                  : analyticsQuery.error
                    ? "指标加载失败"
                    : "加载中…"}
              </span>
            </div>
          </CardFooter>
        </Card>

        {/* Card 3: Webhook Delivery Rate (clearly labels window failures vs live pending queue) */}
        <Card className={KPI_CARD_BASE}>
          <CardHeader className="gap-1">
            <CardDescription>
              <Link
                to={scopedPath("/notifications", siteId)}
                className="inline-flex min-h-6 items-center gap-1 whitespace-nowrap text-[11.5px] text-muted-foreground transition-colors hover:text-foreground sm:text-xs"
                title="统计周期内已终态回调的送达比例（按周期投递批次统计，含后续已补发的旧失败批次）"
              >
                <span>回调送达率</span>
                <ArrowUpRightIcon
                  className="hidden size-3 opacity-60 @[175px]/card:inline-block"
                  aria-hidden="true"
                />
              </Link>
            </CardDescription>
            <CardTitle className="text-xl font-semibold tracking-tight tabular-nums sm:text-2xl @[240px]/card:text-3xl">
              {analyticsQuery.isPending ? (
                <Skeleton className="h-8 w-16" />
              ) : webhookRate !== null ? (
                `${webhookRate}%`
              ) : (
                "—"
              )}
            </CardTitle>
            <CardAction>
              {analytics && (
                <Badge
                  variant="outline"
                  className={cn(
                    "px-1.5 text-[10.5px] tabular-nums @[175px]/card:px-2 @[175px]/card:text-xs",
                    analytics.notifications.failed > 0 && "text-danger-foreground",
                  )}
                  title="统计周期内累计进入死信的投递批次（含已重发替代的旧批次）"
                >
                  {analytics.notifications.failed > 0
                    ? `失败 ${count(analytics.notifications.failed)}`
                    : "正常"}
                </Badge>
              )}
            </CardAction>
          </CardHeader>
          <CardFooter className="mt-auto flex-col items-stretch gap-2 border-t-0 bg-transparent py-0 text-xs">
            <div className="flex h-5 items-end pb-1">
              {analytics && (
                <ProportionalBar
                  height={4}
                  segments={[
                    {
                      key: "ack",
                      label: "已送达",
                      value: analytics.notifications.acknowledged,
                      className: "fill-foreground",
                    },
                    {
                      key: "pending",
                      label: "周期内待发",
                      value: analytics.notifications.pending,
                      className: "fill-warning-foreground",
                    },
                    {
                      key: "failed",
                      label: "周期内失败",
                      value: analytics.notifications.failed,
                      className: "fill-danger-foreground",
                    },
                  ]}
                />
              )}
            </div>
            <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-muted-foreground tabular-nums">
              <span className="truncate font-medium text-foreground">
                {analytics
                  ? `已送达 ${count(analytics.notifications.acknowledged)} 笔`
                  : "异步通知"}
              </span>
              <span className="truncate">
                {analytics
                  ? `待发 ${count(analytics.pending.notifications)} 笔`
                  : analyticsQuery.error
                    ? "指标加载失败"
                    : "加载中…"}
              </span>
            </div>
          </CardFooter>
        </Card>

        {/* Card 4: Live Actionable Work Items (direct drill-down triage links) */}
        <Card className={cn(KPI_CARD_BASE, "col-span-2 @xl/main:col-span-1")}>
          <CardHeader className="gap-1">
            <CardDescription>
              <Link
                to={scopedPath("/work-items", siteId)}
                className="inline-flex min-h-6 items-center gap-1 text-muted-foreground transition-colors hover:text-foreground"
                title="当前未忽略且仍需人工核对的事项总数"
              >
                <span>待处理事项</span>
                <ArrowUpRightIcon className="size-3 opacity-60" aria-hidden="true" />
              </Link>
            </CardDescription>
            <CardTitle className="text-2xl font-semibold tracking-tight tabular-nums @[240px]/card:text-3xl">
              {workItemsLoading ? (
                <Skeleton className="h-8 w-14" />
              ) : (
                count(workItemCount)
              )}
            </CardTitle>
            <CardAction>
              {!workItemsLoading && workItemCount === 0 && (
                <StatusPill size="xs" label="已清空" tone="success" />
              )}
            </CardAction>
          </CardHeader>
          <CardFooter className="mt-auto flex-col items-stretch gap-2 border-t-0 bg-transparent py-0 text-xs">
            <div className="flex h-5 items-end pb-1">
              {!workItemsLoading && !siteId && workItemsSummary && (
                <ProportionalBar
                  height={4}
                  segments={[
                    {
                      key: "exceptions",
                      label: "账务异常",
                      value: workItemsSummary.financial_exceptions,
                      className: "fill-warning-foreground",
                    },
                    {
                      key: "conflicts",
                      label: "账本冲突",
                      value: workItemsSummary.ledger_conflicts,
                      className: "fill-danger-foreground",
                    },
                    {
                      key: "webhooks",
                      label: "通知失败",
                      value: workItemsSummary.notification_failures,
                      className: "fill-foreground/65",
                    },
                  ]}
                />
              )}
            </div>
            <div className="flex min-h-6 items-center tabular-nums">
              {workItemsLoading ? (
                <span className="text-muted-foreground">加载中…</span>
              ) : !siteId && workItemsSummary ? (
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-muted-foreground">
                  <Link
                    to="/work-items?type=FINANCIAL_EXCEPTION"
                    className="inline-flex min-h-6 items-center gap-1 transition-colors hover:text-foreground hover:underline"
                  >
                    <span aria-hidden="true" className="size-1.5 rounded-full bg-warning-foreground" />
                    异常 {count(workItemsSummary.financial_exceptions)}
                  </Link>
                  <Link
                    to="/work-items?type=LEDGER_CONFLICT"
                    className="inline-flex min-h-6 items-center gap-1 transition-colors hover:text-foreground hover:underline"
                  >
                    <span aria-hidden="true" className="size-1.5 rounded-full bg-danger-foreground" />
                    冲突 {count(workItemsSummary.ledger_conflicts)}
                  </Link>
                  <Link
                    to="/work-items?type=NOTIFICATION_FAILURE"
                    className="inline-flex min-h-6 items-center gap-1 transition-colors hover:text-foreground hover:underline"
                  >
                    <span aria-hidden="true" className="size-1.5 rounded-full bg-foreground/65" />
                    通知 {count(workItemsSummary.notification_failures)}
                  </Link>
                </div>
              ) : (
                <span className="text-muted-foreground">未忽略的异常与失败通知</span>
              )}
            </div>
          </CardFooter>
        </Card>
      </section>

      {/* Band 2: Interactive Trend Chart with telemetry summary strip, chart-type switcher & reference line */}
      <Card className="@container/card relative gap-4 overflow-hidden bg-card py-4 shadow-xs [--card-spacing:--spacing(4)] sm:gap-5 sm:py-5 sm:[--card-spacing:--spacing(6)]">
        {analyticsQuery.isFetching && !analyticsQuery.isPending && (
          <div
            aria-hidden="true"
            className="admin-progress-line pointer-events-none absolute inset-x-0 top-0 z-10 h-[2px]"
          />
        )}
        <CardHeader className="gap-2">
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle>{metricHeadline}</CardTitle>
              {dailyStats?.halfDeltaPct !== null &&
                dailyStats?.halfDeltaPct !== undefined &&
                metric === "amount" && (
                  <Badge
                    variant="secondary"
                    className="h-5 px-1.5 text-[11px] font-medium tabular-nums"
                    title={`近 7 个完整日较前 7 日 ${dailyStats.halfDeltaPct >= 0 ? "+" : ""}${dailyStats.halfDeltaPct}%`}
                  >
                    近 7 日 {dailyStats.halfDeltaPct >= 0 ? "+" : ""}
                    {dailyStats.halfDeltaPct}%
                  </Badge>
                )}
            </div>
            <CardDescription className="tabular-nums">
              <span className="hidden @[540px]/card:inline">
                {dateRangeText
                  ? `近 ${displayedRange} 天汇总 · ${dateRangeText}`
                  : `近 ${displayedRange} 天汇总`}
              </span>
              <span className="@[540px]/card:hidden">近 {displayedRange} 天</span>
            </CardDescription>
          </div>
          <CardAction className="flex flex-wrap items-center justify-end gap-1.5 sm:gap-2">
            <Select
              value={metric}
              items={METRIC_ITEMS}
              onValueChange={(value) => {
                if (value === "amount" || value === "orders" || value === "webhooks") {
                  updateParam("metric", value, "amount");
                }
              }}
            >
              <SelectTrigger size="sm" aria-label="切换统计指标" className="w-26 md:h-8">
                <SelectValue placeholder="收款金额" />
              </SelectTrigger>
              <SelectContent align="end">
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
                if (next === "AREA" || next === "BAR" || next === "CUMULATIVE") {
                  updateParam("chart", next, defaultChartType);
                }
              }}
              aria-label="切换图表样式"
              className="flex *:data-[slot=toggle-group-item]:w-8! *:data-[slot=toggle-group-item]:px-0!"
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

            <ToggleGroup
              spacing={0}
              multiple={false}
              variant="outline"
              size="sm"
              value={[range]}
              onValueChange={(value) => {
                const next = value[0];
                if (next === "90" || next === "30" || next === "7") {
                  updateParam("range", next, "30");
                }
              }}
              aria-label="统计时间范围"
              className="hidden *:data-[slot=toggle-group-item]:px-3! @[820px]/card:flex"
            >
              <ToggleGroupItem value="7">近 7 天</ToggleGroupItem>
              <ToggleGroupItem value="30">近 30 天</ToggleGroupItem>
              <ToggleGroupItem value="90">近 90 天</ToggleGroupItem>
            </ToggleGroup>

            <Select
              value={range}
              items={RANGE_ITEMS}
              onValueChange={(value) => {
                if (value === "90" || value === "30" || value === "7") {
                  updateParam("range", value, "30");
                }
              }}
            >
              <SelectTrigger
                size="sm"
                aria-label="统计时间范围"
                className="flex w-25 **:data-[slot=select-value]:block **:data-[slot=select-value]:truncate md:h-8 @[820px]/card:hidden"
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
          </CardAction>
        </CardHeader>

        {/* Compact telemetry strip + series legend (reserve height during initial pending to avoid Band 3 jump) */}
        {analyticsQuery.isPending ? (
          <div
            aria-hidden="true"
            className="flex min-h-[37px] items-center justify-between gap-4 border-y border-border/60 bg-muted/25 px-4 py-2 sm:px-6"
          >
            <Skeleton className="h-4 w-56" />
            <Skeleton className="hidden h-4 w-28 sm:block" />
          </div>
        ) : dailyStats ? (
          <div className="flex min-h-[37px] flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-y border-border/60 bg-muted/25 px-4 py-2 text-xs tabular-nums sm:px-6">
            {metric === "amount" ? (
              <>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  {isCumulative ? (
                    <>
                      <span className="text-muted-foreground">
                        周期累计{" "}
                        <strong className="font-medium text-foreground">
                          {money(analytics?.confirmations.amount_cents ?? chartData.at(-1)?.cumAmountCents ?? 0)}
                        </strong>
                      </span>
                      <span className="text-muted-foreground">
                        日均增速{" "}
                        <strong className="font-medium text-foreground">
                          {money(dailyStats.avgAmountCents)}
                        </strong>
                      </span>
                      {dailyStats.today && (
                        <span className="text-muted-foreground">
                          今日新增{" "}
                          <strong className="font-medium text-foreground">
                            {money(dailyStats.today.confirmed_amount_cents)}
                          </strong>
                        </span>
                      )}
                    </>
                  ) : (
                    <>
                      <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                        <span
                          aria-hidden="true"
                          className="inline-block w-3 border-t border-dashed border-muted-foreground/75"
                        />
                        日均 <strong className="font-medium text-foreground">{money(dailyStats.avgAmountCents)}</strong>
                      </span>
                      <span className="text-muted-foreground">
                        峰值{" "}
                        <strong className="font-medium text-foreground">
                          {money(dailyStats.peakAmount.confirmed_amount_cents)}
                        </strong>{" "}
                        ({shortDateLabel(dailyStats.peakAmount.date)})
                      </span>
                      {dailyStats.today && (
                        <span className="text-muted-foreground">
                          今日进行中{" "}
                          <strong className="font-medium text-foreground">
                            {money(dailyStats.today.confirmed_amount_cents)}
                          </strong>
                        </span>
                      )}
                    </>
                  )}
                </div>
              </>
            ) : metric === "orders" ? (
              <>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
                  {isCumulative ? (
                    <>
                      <span>
                        周期累计{" "}
                        <strong className="font-medium text-foreground">
                          {count(chartData.at(-1)?.cumConfirmations ?? 0)}
                        </strong>{" "}
                        确认 /{" "}
                        <strong className="font-medium text-foreground">
                          {count(chartData.at(-1)?.cumOrdersCreated ?? 0)}
                        </strong>{" "}
                        创建
                      </span>
                      <span>
                        日均增速 <strong className="font-medium text-foreground">{dailyStats.avgOrders}</strong> 笔
                      </span>
                      {dailyStats.today && (
                        <span>
                          今日新增{" "}
                          <strong className="font-medium text-foreground">
                            {count(dailyStats.today.orders_created)}
                          </strong>{" "}
                          笔
                        </span>
                      )}
                    </>
                  ) : (
                    <>
                      <span>
                        日均创建 <strong className="font-medium text-foreground">{dailyStats.avgOrders}</strong> 笔
                      </span>
                      <span>
                        峰值{" "}
                        <strong className="font-medium text-foreground">
                          {count(dailyStats.peakOrders.orders_created)}
                        </strong>{" "}
                        笔 ({shortDateLabel(dailyStats.peakOrders.date)})
                      </span>
                    </>
                  )}
                </div>
                <div className="flex items-center gap-3 text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <span aria-hidden="true" className="size-2 rounded-full bg-primary" />
                    确认收款
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span aria-hidden="true" className="size-2 rounded-full bg-chart-2" />
                    创建订单
                  </span>
                </div>
              </>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
                  <span>
                    {isCumulative ? "周期累计送达" : "送达"}{" "}
                    <strong className="font-medium text-foreground">{count(dailyStats.totalAck)}</strong> 笔
                  </span>
                  <span>
                    {isCumulative ? "累计失败" : "失败"}{" "}
                    <strong
                      className={cn(
                        "font-medium",
                        dailyStats.totalFailed > 0 ? "text-danger-foreground" : "text-foreground",
                      )}
                    >
                      {count(dailyStats.totalFailed)}
                    </strong>{" "}
                    笔
                  </span>
                </div>
                <div className="flex items-center gap-3 text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <span aria-hidden="true" className="size-2 rounded-full bg-primary" />
                    通知送达
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span aria-hidden="true" className="size-2 rounded-full bg-danger-foreground" />
                    通知失败
                  </span>
                </div>
              </>
            )}
          </div>
        ) : null}

        <CardContent className="px-2 pt-1 sm:px-6 sm:pt-2">
          {analyticsQuery.isPending ? (
            <Skeleton className="h-[220px] w-full rounded-lg sm:h-[250px]" />
          ) : (
            <div
              className={cn(
                "transition-opacity duration-(--motion-fast)",
                analyticsQuery.isPlaceholderData && "opacity-65",
              )}
            >
              <ChartContainer config={chartConfig} className="aspect-auto h-[220px] w-full sm:h-[250px]">
                {chartType === "BAR" ? (
                  <BarChart data={chartData} margin={{ left: 2, right: 8, top: 8, bottom: 0 }}>
                    <CartesianGrid vertical={false} />
                    {commonXAxis}
                    {commonYAxis}
                    {metric === "amount" && dailyStats && dailyStats.avgAmountYuan > 0 && (
                      <ReferenceLine
                        y={dailyStats.avgAmountYuan}
                        stroke="var(--muted-foreground)"
                        strokeOpacity={0.45}
                        strokeDasharray="4 4"
                      />
                    )}
                    <ChartTooltip
                      cursor={{ fill: "var(--muted)", opacity: 0.45 }}
                      content={<OverviewTooltip metric={metric} todayIso={todayIso} />}
                    />
                    {metric === "amount" ? (
                      <Bar
                        dataKey="amountYuan"
                        name="确认金额"
                        isAnimationActive={false}
                        fill="var(--primary)"
                        radius={[4, 4, 0, 0]}
                        maxBarSize={28}
                      />
                    ) : metric === "orders" ? (
                      <>
                        <Bar
                          dataKey="orders_created"
                          name="创建订单"
                          isAnimationActive={false}
                          fill="var(--chart-2)"
                          fillOpacity={0.35}
                          radius={[4, 4, 0, 0]}
                          maxBarSize={20}
                        />
                        <Bar
                          dataKey="confirmations"
                          name="确认收款"
                          isAnimationActive={false}
                          fill="var(--primary)"
                          radius={[4, 4, 0, 0]}
                          maxBarSize={20}
                        />
                      </>
                    ) : (
                      <>
                        <Bar
                          dataKey="notifications_acknowledged"
                          name="通知送达"
                          isAnimationActive={false}
                          fill="var(--primary)"
                          radius={[4, 4, 0, 0]}
                          maxBarSize={20}
                        />
                        <Bar
                          dataKey="notifications_failed"
                          name="通知失败"
                          isAnimationActive={false}
                          fill="var(--danger-foreground)"
                          radius={[4, 4, 0, 0]}
                          maxBarSize={20}
                        />
                      </>
                    )}
                  </BarChart>
                ) : (
                  <AreaChart data={chartData} margin={{ left: 2, right: 8, top: 8, bottom: 0 }}>
                    <defs>
                      <linearGradient id="fillOverviewPrimary" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="var(--primary)" stopOpacity={0.26} />
                        <stop offset="95%" stopColor="var(--primary)" stopOpacity={0.01} />
                      </linearGradient>
                      <linearGradient id="fillOverviewSecondary" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="var(--chart-2)" stopOpacity={0.2} />
                        <stop offset="95%" stopColor="var(--chart-2)" stopOpacity={0.01} />
                      </linearGradient>
                      <linearGradient id="fillOverviewDanger" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="var(--danger-foreground)" stopOpacity={0.22} />
                        <stop offset="95%" stopColor="var(--danger-foreground)" stopOpacity={0.01} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid vertical={false} />
                    {commonXAxis}
                    {commonYAxis}
                    {!isCumulative && metric === "amount" && dailyStats && dailyStats.avgAmountYuan > 0 && (
                      <ReferenceLine
                        y={dailyStats.avgAmountYuan}
                        stroke="var(--muted-foreground)"
                        strokeOpacity={0.45}
                        strokeDasharray="4 4"
                      />
                    )}
                    <ChartTooltip
                      cursor={{ stroke: "var(--border)", strokeDasharray: "3 3" }}
                      content={<OverviewTooltip metric={metric} todayIso={todayIso} cumulative={isCumulative} />}
                    />
                    {metric === "amount" ? (
                      <Area
                        type="monotone"
                        dataKey={isCumulative ? "cumAmountYuan" : "amountYuan"}
                        name={isCumulative ? "累计确认金额" : "确认金额"}
                        isAnimationActive={false}
                        stroke="var(--primary)"
                        strokeWidth={1.75}
                        fill="url(#fillOverviewPrimary)"
                      />
                    ) : metric === "orders" ? (
                      <>
                        <Area
                          type="monotone"
                          dataKey={isCumulative ? "cumOrdersCreated" : "orders_created"}
                          name={isCumulative ? "累计创建订单" : "创建订单"}
                          isAnimationActive={false}
                          stroke="var(--chart-2)"
                          strokeWidth={1.4}
                          fill="url(#fillOverviewSecondary)"
                        />
                        <Area
                          type="monotone"
                          dataKey={isCumulative ? "cumConfirmations" : "confirmations"}
                          name={isCumulative ? "累计确认收款" : "确认收款"}
                          isAnimationActive={false}
                          stroke="var(--primary)"
                          strokeWidth={1.75}
                          fill="url(#fillOverviewPrimary)"
                        />
                      </>
                    ) : (
                      <>
                        <Area
                          type="monotone"
                          dataKey={isCumulative ? "cumAck" : "notifications_acknowledged"}
                          name={isCumulative ? "累计通知送达" : "通知送达"}
                          isAnimationActive={false}
                          stroke="var(--primary)"
                          strokeWidth={1.75}
                          fill="url(#fillOverviewPrimary)"
                        />
                        <Area
                          type="monotone"
                          dataKey={isCumulative ? "cumFailed" : "notifications_failed"}
                          name={isCumulative ? "累计通知失败" : "通知失败"}
                          isAnimationActive={false}
                          stroke="var(--danger-foreground)"
                          strokeWidth={1.5}
                          fill="url(#fillOverviewDanger)"
                        />
                      </>
                    )}
                  </AreaChart>
                )}
              </ChartContainer>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Band 3: Interactive 4-Tab Detail Explorer */}
      <Tabs
        value={tableTab}
        onValueChange={(value) => updateParam("tab", value as OverviewTab, "orders")}
        className="w-full flex-col justify-start gap-3 sm:gap-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label className="sr-only">选择总览明细视图</Label>
          <TabsList
            ref={tabScrollRef}
            className="admin-scroll-fade max-w-full flex-nowrap justify-start overflow-x-auto **:data-[slot=badge]:h-5 **:data-[slot=badge]:min-w-5 **:data-[slot=badge]:rounded-full **:data-[slot=badge]:px-1.5"
          >
            <TabsTrigger value="orders" className="shrink-0">
              近期订单
            </TabsTrigger>
            <TabsTrigger value="work-items" className="shrink-0">
              <span>待处理</span>
              {workItemCount > 0 && (
                <Badge
                  variant="outline"
                  className="bg-background text-xs text-foreground tabular-nums"
                >
                  {workItemCount > 99 ? "99+" : workItemCount}
                </Badge>
              )}
            </TabsTrigger>
            {!siteId && (
              <TabsTrigger value="sites" className="shrink-0">
                业务网站
              </TabsTrigger>
            )}
            <TabsTrigger value="daily" className="shrink-0">
              每日明细
            </TabsTrigger>
          </TabsList>

          {tabAction && (
            <Button
              variant="outline"
              size="sm"
              className="ml-auto shrink-0"
              render={<Link to={tabAction.to} />}
              nativeButton={false}
            >
              {tabAction.label}
              <ArrowUpRightIcon data-icon="inline-end" aria-hidden="true" />
            </Button>
          )}
        </div>

        {/* Tab 1: Recent Orders */}
        <TabsContent value="orders" className="relative flex flex-col gap-3">
          {recentOrdersQuery.error ? (
            <ErrorState
              error={recentOrdersQuery.error}
              onRetry={() => void recentOrdersQuery.refetch()}
            />
          ) : recentOrdersQuery.isPending ? (
            <div className="divide-y rounded-lg border bg-card">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={`osk-${i}`} className="flex items-center justify-between gap-4 px-4 py-3.5">
                  <Skeleton className="h-4 w-48" />
                  <Skeleton className="h-4 w-24" />
                </div>
              ))}
            </div>
          ) : recentOrders.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-1 rounded-lg border bg-card px-4 py-14 text-center">
              <span className="text-sm font-medium text-foreground">暂无订单</span>
              <span className="text-xs text-muted-foreground">等待业务网站创建订单。</span>
            </div>
          ) : (
            <>
              <div className="hidden overflow-hidden rounded-lg border bg-card lg:block">
                <Table containerLabel="近期订单">
                  <TableHeader className="bg-muted">
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="pl-4">商品</TableHead>
                      <TableHead>商户单号</TableHead>
                      {!siteId && <TableHead>业务网站</TableHead>}
                      <TableHead>状态</TableHead>
                      <TableHead className="text-right">应付金额</TableHead>
                      <TableHead className="pr-4 text-right">创建时间</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {recentOrders.map((row) => {
                      const st = orderPrimaryStatus(row.payment.status, row.checkout.status);
                      const isLivePending =
                        row.payment.status === "UNPAID" && row.checkout.status === "OPEN";
                      const isActive = activeOrderId === row.order_id;
                      const offset = row.payable_amount_cents - row.requested_amount_cents;
                      return (
                        <TableRow
                          key={row.order_id}
                          data-state={isActive ? "selected" : undefined}
                          onClick={(e) => {
                            if ((e.target as HTMLElement).closest("button, a")) return;
                            setActiveOrderId(row.order_id);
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
                              {row.site_name ?? siteName(row.api_client_id)}
                            </TableCell>
                          )}
                          <TableCell>
                            <StatusPill spec={st} size="xs" pulse={isLivePending} />
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            <div className="flex flex-col items-end">
                              <span className="text-sm font-medium text-foreground">
                                {money(row.payable_amount_cents)}
                              </span>
                              {offset !== 0 && (
                                <span
                                  title={`原价 ${money(row.requested_amount_cents)}`}
                                  className="text-xs text-muted-foreground"
                                >
                                  {signedMoneyDelta(offset)}
                                </span>
                              )}
                            </div>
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

              <div className="divide-y overflow-hidden rounded-lg border bg-card lg:hidden">
                {recentOrders.map((row) => {
                  const st = orderPrimaryStatus(row.payment.status, row.checkout.status);
                  const isLivePending =
                    row.payment.status === "UNPAID" && row.checkout.status === "OPEN";
                  return (
                    <Button
                      key={row.order_id}
                      type="button"
                      variant="ghost"
                      onClick={() => setActiveOrderId(row.order_id)}
                      className="flex h-auto w-full items-center justify-between gap-3 rounded-none px-4 py-3 text-left font-normal whitespace-normal hover:bg-muted/45"
                    >
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="truncate text-sm font-medium text-foreground">
                          {row.product_name}
                        </span>
                        <span className="truncate font-mono text-xs text-muted-foreground tabular-nums">
                          {row.merchant_order_no}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2.5">
                        <div className="flex flex-col items-end gap-0.5">
                          <span className="text-sm font-medium text-foreground tabular-nums">
                            {money(row.payable_amount_cents)}
                          </span>
                          <span className="text-[11px] text-muted-foreground tabular-nums">
                            {compactDateTime(row.created_at)}
                          </span>
                        </div>
                        <StatusPill spec={st} size="xs" pulse={isLivePending} />
                      </div>
                    </Button>
                  );
                })}
              </div>
            </>
          )}
        </TabsContent>

        {/* Tab 2: Pending Work Items (entire desktop row clickable, accurate tone & diagnostics) */}
        <TabsContent value="work-items" className="relative flex flex-col gap-3">
          {workItemsQuery.error ? (
            <ErrorState
              error={workItemsQuery.error}
              onRetry={() => void workItemsQuery.refetch()}
            />
          ) : workItemsQuery.isPending ? (
            <div className="divide-y rounded-lg border bg-card">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={`wsk-${i}`} className="flex items-center justify-between gap-4 px-4 py-3.5">
                  <Skeleton className="h-4 w-44" />
                  <Skeleton className="h-4 w-20" />
                </div>
              ))}
            </div>
          ) : workItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-lg border bg-card px-4 py-14 text-center">
              <CheckCircle2Icon className="size-5 text-success-foreground" aria-hidden="true" />
              <span className="text-sm font-medium text-foreground">全部处理完毕</span>
              <span className="text-xs text-muted-foreground">
                当前没有积压的异常订单、对账冲突或失败通知。
              </span>
            </div>
          ) : (
            <>
              <div className="hidden overflow-hidden rounded-lg border bg-card lg:block">
                <Table containerLabel="待处理事项">
                  <TableHeader className="bg-muted">
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="pl-4">事项类型</TableHead>
                      <TableHead>关联单号 / 标识</TableHead>
                      <TableHead>诊断</TableHead>
                      <TableHead className="text-right">金额</TableHead>
                      <TableHead className="w-24 pr-4 text-right">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {workItems.map((item) => {
                      const danger = workItemIsDanger(item);
                      const detailTo = workItemDetailPath(item, siteId);
                      const refText =
                        item.order_summary?.merchant_order_no ??
                        (item.type === "LEDGER_CONFLICT" ? item.external_event_id : null) ??
                        shortId(item.resource_id);
                      const diag =
                        item.type === "NOTIFICATION_FAILURE"
                          ? [
                              item.last_error_code ? webhookErrorLabel(item.last_error_code) : null,
                              item.attempt_count > 0 ? `已试 ${item.attempt_count} 次` : null,
                            ]
                              .filter(Boolean)
                              .join(" · ") || "待排查"
                          : item.order_summary
                            ? siteName(item.order_summary.api_client_id)
                            : "全局账本";
                      return (
                        <TableRow
                          key={`${item.type}-${item.resource_id}`}
                          onClick={(e) => {
                            if ((e.target as HTMLElement).closest("a, button")) return;
                            void navigate(detailTo, { state: { from: "work-items" } });
                          }}
                          className="h-12 cursor-pointer"
                        >
                          <TableCell className="pl-4">
                            <span className="inline-flex items-center gap-2 font-medium text-foreground">
                              <span
                                aria-hidden="true"
                                className={cn(
                                  "size-1.5 shrink-0 rounded-full",
                                  danger ? "bg-danger-foreground" : "bg-warning-foreground",
                                )}
                              />
                              {workItemHeadline(item)}
                            </span>
                          </TableCell>
                          <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                            {refText}
                          </TableCell>
                          <TableCell className="max-w-[200px] truncate text-xs text-muted-foreground">
                            {diag}
                          </TableCell>
                          <TableCell className="text-right font-medium tabular-nums">
                            {item.order_summary
                              ? money(item.order_summary.payable_amount_cents)
                              : "—"}
                          </TableCell>
                          <TableCell className="pr-4 text-right">
                            <Button
                              variant="ghost"
                              size="xs"
                              render={
                                <Link to={detailTo} state={{ from: "work-items" }} />
                              }
                              nativeButton={false}
                            >
                              处理
                              <ChevronRightIcon data-icon="inline-end" aria-hidden="true" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>

              <div className="divide-y overflow-hidden rounded-lg border bg-card lg:hidden">
                {workItems.map((item) => {
                  const danger = workItemIsDanger(item);
                  const refText =
                    item.order_summary?.merchant_order_no ??
                    (item.type === "LEDGER_CONFLICT" ? item.external_event_id : null) ??
                    shortId(item.resource_id);
                  return (
                    <Link
                      key={`${item.type}-${item.resource_id}`}
                      to={workItemDetailPath(item, siteId)}
                      state={{ from: "work-items" }}
                      className="flex items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/45"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          aria-hidden="true"
                          className={cn(
                            "size-1.5 shrink-0 rounded-full",
                            danger ? "bg-danger-foreground" : "bg-warning-foreground",
                          )}
                        />
                        <div className="flex min-w-0 flex-col">
                          <span className="truncate text-sm font-medium text-foreground">
                            {workItemHeadline(item)}
                          </span>
                          <span className="truncate font-mono text-xs text-muted-foreground tabular-nums">
                            {refText}
                          </span>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {item.order_summary && (
                          <span className="text-sm font-medium tabular-nums">
                            {money(item.order_summary.payable_amount_cents)}
                          </span>
                        )}
                        <ChevronRightIcon
                          aria-hidden="true"
                          className="size-4 text-muted-foreground"
                        />
                      </div>
                    </Link>
                  );
                })}
              </div>
            </>
          )}
        </TabsContent>

        {/* Tab 3: Site Revenue Ranking (global scope only, clickable rows, consistent <1% label) */}
        {!siteId && (
          <TabsContent value="sites" className="relative flex flex-col gap-3">
            {siteOverviewQuery.error ? (
              <ErrorState
                error={siteOverviewQuery.error}
                onRetry={() => void siteOverviewQuery.refetch()}
              />
            ) : siteOverviewQuery.isPending ? (
              <div className="divide-y rounded-lg border bg-card">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={`ssk-${i}`} className="flex items-center justify-between gap-4 px-4 py-3.5">
                    <Skeleton className="h-4 w-40" />
                    <Skeleton className="h-4 w-24" />
                  </div>
                ))}
              </div>
            ) : siteRanking.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-1 rounded-lg border bg-card px-4 py-14 text-center">
                <span className="text-sm font-medium text-foreground">暂无业务网站</span>
                <span className="text-xs text-muted-foreground">
                  前往业务网站页面创建并绑定收款账号。
                </span>
              </div>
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
                      {siteRanking.map((item) => {
                        const { label: shareLabel, ratio } = formatSharePct(
                          item.confirmed_amount_cents,
                          totalSiteAmount,
                        );
                        const base = siteBasePath(item.client_id);
                        return (
                          <TableRow
                            key={item.client_id}
                            onClick={(e) => {
                              if ((e.target as HTMLElement).closest("a, button")) return;
                              void navigate(base);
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
                              {money(item.confirmed_amount_cents)}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>

                <div className="divide-y overflow-hidden rounded-lg border bg-card lg:hidden">
                  {siteRanking.map((item) => {
                    const { label: shareLabel, ratio } = formatSharePct(
                      item.confirmed_amount_cents,
                      totalSiteAmount,
                    );
                    return (
                      <Link
                        key={item.client_id}
                        to={siteBasePath(item.client_id)}
                        className="flex flex-col gap-2 px-4 py-3 transition-colors hover:bg-muted/45"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <span className="truncate text-sm font-medium text-foreground">
                            {item.name}
                          </span>
                          <span className="shrink-0 text-sm font-medium tabular-nums">
                            {money(item.confirmed_amount_cents)}
                          </span>
                        </div>
                        <div className="flex items-center gap-3">
                          <ShareBar ratio={ratio} height={6} className="flex-1" />
                          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                            {shareLabel} · {count(item.confirmed_count)} 笔
                          </span>
                        </div>
                      </Link>
                    );
                  })}
                </div>

                {(totalSitesCount > siteRanking.length || siteOverviewQuery.data?.page.next_cursor) && (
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

        {/* Tab 4: Daily Breakdown (with conversion % and peak-normalized ShareBar) */}
        <TabsContent value="daily" className="relative flex flex-col gap-3">
          {analyticsQuery.isPending ? (
            <Skeleton className="h-[240px] w-full rounded-lg" />
          ) : dailyDesc.length === 0 ? (
            <div className="rounded-lg border bg-card py-14 text-center text-sm text-muted-foreground">
              选定周期内暂无每日数据。
            </div>
          ) : (
            <div className="overflow-hidden rounded-lg border bg-card">
              <Table
                containerLabel="每日汇总明细"
                containerTabIndex={0}
                containerClassName="max-h-[400px] overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <TableHeader className="sticky top-0 z-10 bg-muted">
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="pl-4">日期</TableHead>
                    <TableHead className="text-right">创建</TableHead>
                    <TableHead className="text-right">确认</TableHead>
                    <TableHead className="hidden text-right md:table-cell">确认/创建</TableHead>
                    <TableHead className="hidden w-36 lg:table-cell">金额分布</TableHead>
                    <TableHead className="text-right">确认金额</TableHead>
                    <TableHead className="hidden pr-4 text-right sm:table-cell">
                      通知（送达 / 失败）
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {dailyDesc.map((d) => {
                    const isToday = d.date === todayIso;
                    const rate =
                      d.orders_created > 0
                        ? `${Math.round((d.confirmations / d.orders_created) * 100)}%`
                        : "—";
                    const peakRatio = dailyStats
                      ? d.confirmed_amount_cents / dailyStats.maxAmountCents
                      : 0;
                    return (
                      <TableRow key={d.date} className={cn("h-11", isToday && "bg-muted/30")}>
                        <TableCell className="pl-4 font-mono text-xs text-muted-foreground tabular-nums">
                          <span className="inline-flex items-center gap-1.5">
                            <span className={isToday ? "font-medium text-foreground" : undefined}>
                              {d.date}
                            </span>
                            {isToday && (
                              <span className="rounded bg-muted px-1 py-0.5 font-sans text-[10px] text-foreground">
                                今日
                              </span>
                            )}
                          </span>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {count(d.orders_created)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {count(d.confirmations)}
                        </TableCell>
                        <TableCell className="hidden text-right text-xs text-muted-foreground tabular-nums md:table-cell">
                          {rate}
                        </TableCell>
                        <TableCell className="hidden lg:table-cell">
                          <ShareBar ratio={peakRatio} height={4} />
                        </TableCell>
                        <TableCell className="text-right font-medium tabular-nums">
                          {money(d.confirmed_amount_cents)}
                        </TableCell>
                        <TableCell className="hidden pr-4 text-right text-xs tabular-nums sm:table-cell">
                          <span className="text-muted-foreground">
                            {count(d.notifications_acknowledged)}
                          </span>
                          <span className="mx-1 text-muted-foreground">/</span>
                          <span
                            className={
                              d.notifications_failed > 0
                                ? "font-medium text-danger-foreground"
                                : "text-muted-foreground"
                            }
                          >
                            {count(d.notifications_failed)}
                          </span>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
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
        onPrev={() => {
          if (activeOrderIndex > 0) setActiveOrderId(recentOrders[activeOrderIndex - 1]!.order_id);
        }}
        onNext={() => {
          if (activeOrderIndex >= 0 && activeOrderIndex < recentOrders.length - 1) {
            setActiveOrderId(recentOrders[activeOrderIndex + 1]!.order_id);
          }
        }}
      >
        {activeOrderId && (
          <OrderDetailView orderId={activeOrderId} siteId={siteId} mode="sheet" />
        )}
      </DetailSheet>
    </div>
  );
}
