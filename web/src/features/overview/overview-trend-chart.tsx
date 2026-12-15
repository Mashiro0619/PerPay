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

function OverviewTrendChart({
  chartType,
  chartData,
  metric,
  isCumulative,
  avgAmountYuan,
  todayIso,
}: {
  chartType: DashboardChartType;
  chartData: OverviewDailyPoint[];
  metric: OverviewMetricMode;
  isCumulative: boolean;
  avgAmountYuan: number;
  todayIso: string;
}) {
  const yAxisWidth = metric === "amount" ? (isCumulative ? 64 : 60) : isCumulative ? 44 : 38;
  const allZero = chartData.every((point) => {
    if (metric === "amount") {
      return isCumulative ? point.cumAmountYuan === 0 : point.amountYuan === 0;
    }
    if (metric === "orders") {
      return isCumulative
        ? point.cumOrdersCreated === 0 && point.cumConfirmations === 0
        : point.orders_created === 0 && point.confirmations === 0;
    }
    return isCumulative
      ? point.cumAck === 0 && point.cumFailed === 0
      : point.notifications_acknowledged === 0 && point.notifications_failed === 0;
  });
  const commonXAxis = (
    <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} minTickGap={30} />
  );
  const commonYAxis = (
    <YAxis
      tickLine={false}
      axisLine={false}
      width={yAxisWidth}
      domain={allZero ? [0, 1] : undefined}
      ticks={allZero ? [0] : undefined}
      tickFormatter={(v: number) =>
        metric === "amount" ? formatAxisYuan(v) : integerFormatter.format(v)
      }
    />
  );

  return (
    <ChartContainer config={chartConfig} className="aspect-auto h-[220px] w-full sm:h-[250px]">
      {chartType === "BAR" ? (
        <BarChart data={chartData} margin={{ left: 2, right: 8, top: 8, bottom: 0 }}>
          <CartesianGrid vertical={false} />
          {commonXAxis}
          {commonYAxis}
          {metric === "amount" && avgAmountYuan > 0 && (
            <ReferenceLine
              y={avgAmountYuan}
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
          {!isCumulative && metric === "amount" && avgAmountYuan > 0 && (
            <ReferenceLine
              y={avgAmountYuan}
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
  );
}

export default memo(OverviewTrendChart);
