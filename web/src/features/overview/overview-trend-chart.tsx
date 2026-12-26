import { memo } from "react";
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
import { cn } from "cn";
import type { DashboardChartType } from "@/api/client";
import {
  ChartContainer,
  ChartTooltip,
  type ChartConfig,
} from "@/components/ui/chart";
import { count, money } from "@/lib/format";

export type OverviewMetricMode = "amount" | "orders" | "webhooks";

export interface OverviewDailyPoint {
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

const colors = {
  primary: { color: "var(--primary)", gradient: "fillOverviewPrimary", opacity: 0.26, width: 1.75 },
  secondary: { color: "var(--chart-2)", gradient: "fillOverviewSecondary", opacity: 0.2, width: 1.4 },
  danger: { color: "var(--danger-foreground)", gradient: "fillOverviewDanger", opacity: 0.22, width: 1.5 },
};

// Draw the daily and cumulative series in the same order in every view.
const series = {
  amount: [
    { day: "amountYuan", total: "cumAmountYuan", label: "确认金额", style: colors.primary },
  ],
  orders: [
    { day: "orders_created", total: "cumOrdersCreated", label: "创建订单", style: colors.secondary },
    { day: "confirmations", total: "cumConfirmations", label: "确认收款", style: colors.primary },
  ],
  webhooks: [
    { day: "notifications_acknowledged", total: "cumAck", label: "通知送达", style: colors.primary },
    { day: "notifications_failed", total: "cumFailed", label: "通知失败", style: colors.danger },
  ],
} as const;

const chartConfig: ChartConfig = {};
for (const { day, total, label, style } of Object.values(series).flat()) {
  chartConfig[day] = { label, color: style.color };
  chartConfig[total] = { label: `累计${label}`, color: style.color };
}

const detailClass = "flex items-center justify-between gap-4 text-[11px] text-muted-foreground";

const integerFormatter = new Intl.NumberFormat("zh-CN");

function formatAxisYuan(value: number): string {
  if (Math.abs(value) >= 100_000) return `¥${integerFormatter.format(Math.round(value / 10_000))}万`;
  if (Math.abs(value) >= 10_000) return `¥${(value / 10_000).toFixed(1).replace(/\.0$/, "")}万`;
  return `¥${integerFormatter.format(Math.round(value))}`;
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
  payload?: ReadonlyArray<{ payload?: OverviewDailyPoint }>;
  metric: OverviewMetricMode;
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
  const orderCounts = `${count(point.confirmations)} / ${count(point.orders_created)} 笔`;
  const failed = cumulative ? point.cumFailed : point.notifications_failed;
  const row = (label: string, value: string, dot?: string, danger = false) => (
    <div className="flex items-center justify-between gap-4">
      <span className="inline-flex items-center gap-1.5 text-muted-foreground">
        <span aria-hidden="true" className={cn("size-2 rounded-full", dot ?? "bg-primary")} />
        {label}
      </span>
      <span className={cn(
        dot ? "font-medium" : "font-semibold",
        danger ? "text-danger-foreground" : "text-foreground",
      )}>
        {value}
      </span>
    </div>
  );

  return (
    <div className="min-w-44 rounded-lg border border-border/80 bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      <div className="mb-1.5 flex items-center justify-between gap-3 border-b border-border/60 pb-1">
        <span className="font-mono font-medium tabular-nums">{point.date}</span>
        {isToday && <span className="text-[11px] text-muted-foreground">今日进行中</span>}
      </div>
      <div className="flex flex-col gap-1 tabular-nums">
        {metric === "amount" ? (
          <>
            {row(
              cumulative ? "截至当日累计" : "确认金额",
              money(cumulative ? point.cumAmountCents : point.confirmed_amount_cents),
            )}
            {cumulative && (
              <div className={detailClass}>
                <span>当日新增</span>
                <span className="font-medium text-foreground">{money(point.confirmed_amount_cents)}</span>
              </div>
            )}
            <div className={detailClass}>
              <span>{cumulative ? "当日确认 / 创建" : "确认 / 创建"}</span>
              <span>{orderCounts}{dayRate !== null ? ` · ${dayRate}%` : ""}</span>
            </div>
          </>
        ) : metric === "orders" ? (
          <>
            {row(
              cumulative ? "截至当日累计确认" : "确认收款",
              `${count(cumulative ? point.cumConfirmations : point.confirmations)} 笔`,
            )}
            {row(
              cumulative ? "截至当日累计创建" : "创建订单",
              `${count(cumulative ? point.cumOrdersCreated : point.orders_created)} 笔`,
              "bg-chart-2",
            )}
            <div className={detailClass}>
              <span>{cumulative ? "当日新增" : "当日金额"}</span>
              <span>{cumulative ? orderCounts : money(point.confirmed_amount_cents)}</span>
            </div>
          </>
        ) : (
          <>
            {row(
              cumulative ? "截至当日累计送达" : "通知送达",
              `${count(cumulative ? point.cumAck : point.notifications_acknowledged)} 笔`,
            )}
            {row(cumulative ? "截至当日累计失败" : "通知失败", `${count(failed)} 笔`, "bg-danger-foreground", failed > 0)}
            {cumulative && (
              <div className={detailClass}>
                <span>当日新增</span>
                <span>{count(point.notifications_acknowledged)} 送达 / {count(point.notifications_failed)} 失败</span>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function OverviewTrendChart({
  chartType,
  chartData,
  metric,
  avgAmountYuan,
  todayIso,
}: {
  chartType: DashboardChartType;
  chartData: OverviewDailyPoint[];
  metric: OverviewMetricMode;
  avgAmountYuan: number;
  todayIso: string;
}) {
  const isCumulative = chartType === "CUMULATIVE";
  const bars = chartType === "BAR";
  const Chart = bars ? BarChart : AreaChart;
  const lines = series[metric];
  const yAxisWidth = metric === "amount" ? (isCumulative ? 64 : 60) : isCumulative ? 44 : 38;
  const allZero = chartData.every((point) =>
    lines.every(({ day, total }) => point[isCumulative ? total : day] === 0),
  );

  return (
    <ChartContainer config={chartConfig} className="aspect-auto h-[220px] w-full sm:h-[250px]">
      <Chart data={chartData} margin={{ left: 2, right: 8, top: 8, bottom: 0 }}>
        {!bars && (
          <defs>
            {Object.values(colors).map(({ gradient, color, opacity }) => (
              <linearGradient key={gradient} id={gradient} x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor={color} stopOpacity={opacity} />
                <stop offset="95%" stopColor={color} stopOpacity={0.01} />
              </linearGradient>
            ))}
          </defs>
        )}
        <CartesianGrid vertical={false} />
        <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} minTickGap={30} />
        <YAxis
          tickLine={false}
          axisLine={false}
          width={yAxisWidth}
          domain={allZero ? [0, 1] : undefined}
          ticks={allZero ? [0] : undefined}
          tickFormatter={metric === "amount" ? formatAxisYuan : integerFormatter.format}
        />
        {!isCumulative && metric === "amount" && avgAmountYuan > 0 && (
          <ReferenceLine
            y={avgAmountYuan}
            stroke="var(--muted-foreground)"
            strokeOpacity={0.45}
            strokeDasharray="4 4"
          />
        )}
        <ChartTooltip
          cursor={bars
            ? { fill: "var(--muted)", opacity: 0.45 }
            : { stroke: "var(--border)", strokeDasharray: "3 3" }}
          content={<OverviewTooltip metric={metric} todayIso={todayIso} cumulative={isCumulative} />}
        />
        {lines.map(({ day, total, label, style }) => bars ? (
          <Bar
            key={day}
            dataKey={day}
            name={label}
            isAnimationActive={false}
            fill={style.color}
            fillOpacity={style === colors.secondary ? 0.35 : undefined}
            radius={[4, 4, 0, 0]}
            maxBarSize={metric === "amount" ? 28 : 20}
          />
        ) : (
          <Area
            key={day}
            type="monotone"
            dataKey={isCumulative ? total : day}
            name={isCumulative ? `累计${label}` : label}
            isAnimationActive={false}
            stroke={style.color}
            strokeWidth={style.width}
            fill={`url(#${style.gradient})`}
          />
        ))}
      </Chart>
    </ChartContainer>
  );
}

export default memo(OverviewTrendChart);
