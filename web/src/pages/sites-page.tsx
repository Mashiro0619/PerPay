import { useMemo } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearchParams } from "react-router";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  GlobeIcon,
  LayoutGridIcon,
  ListIcon,
  MoreHorizontalIcon,
  PlusIcon,
} from "lucide-react";
import { cn } from "cn";
import { api, result } from "@/api/client";
import { CopyText } from "@/components/copy-text";
import { DataTable, type ColumnDef } from "@/components/data-table";
import { ErrorState } from "@/components/error-state";
import {
  ProportionalBar,
  ShareBar,
  type ProportionalSegment,
} from "@/components/micro-viz";
import { PageShell } from "@/components/page-header";
import {
  PageToolbar,
  TOOLBAR_CONTROL_CLS,
  ToolbarResetButton,
  ToolbarSearch,
  ToolbarSelect,
} from "@/components/page-toolbar";
import { StatusPill } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useAuth } from "@/context/auth";
import { useCursorPagination } from "@/hooks/use-cursor-pagination";
import { useScrollFade } from "@/hooks/use-scroll-fade";
import { count, money, shortId } from "@/lib/format";
import { siteBasePath } from "@/lib/scope";

type RangeDays = "7" | "30" | "90";
type SortKey = "amount" | "work_items" | "client_id";
type StatusFilter = "all" | "accepting" | "paused";
type ViewMode = "grid" | "list";

interface SiteOverviewRow {
  readonly client_id: string;
  readonly api_client_id?: string;
  readonly name: string;
  readonly accepting_orders: boolean;
  readonly notifications_enabled: boolean;
  readonly confirmed_count: number;
  readonly confirmed_amount_cents: number;
  readonly pending_orders: number;
  readonly work_items: number;
}

const RANGE_OPTIONS: ReadonlyArray<{ value: RangeDays; label: string }> = [
  { value: "7", label: "近 7 天" },
  { value: "30", label: "近 30 天" },
  { value: "90", label: "近 90 天" },
];

const SORT_ITEMS: ReadonlyArray<{ value: SortKey; label: string }> = [
  { value: "amount", label: "按收款金额" },
  { value: "work_items", label: "按待处理数" },
  { value: "client_id", label: "按站点标识" },
];

const SEGMENT_TONES = [
  { bar: "fill-foreground", dot: "bg-foreground" },
  { bar: "fill-foreground/65", dot: "bg-foreground/65" },
  { bar: "fill-foreground/42", dot: "bg-foreground/42" },
  { bar: "fill-foreground/24", dot: "bg-foreground/24" },
] as const;

function formatShareLabel(amountCents: number, totalCents: number): string {
  if (amountCents <= 0 || totalCents <= 0) return "0%";
  const pct = (amountCents / totalCents) * 100;
  return pct > 0 && pct < 1 ? "<1%" : `${Math.round(pct)}%`;
}

function parseRangeParam(raw: string | null): RangeDays {
  return raw === "7" || raw === "90" ? raw : "30";
}

function parseStatusParam(raw: string | null): StatusFilter {
  return raw === "accepting" || raw === "paused" ? raw : "all";
}

function parseSortParam(raw: string | null): SortKey {
  return raw === "work_items" || raw === "client_id" ? raw : "amount";
}

function parseViewParam(raw: string | null): ViewMode {
  return raw === "list" ? "list" : "grid";
}

export function SitesPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { demoReadOnly } = useAuth();
  const range = parseRangeParam(searchParams.get("range"));
  const statusTab = parseStatusParam(searchParams.get("status"));
  const sortBy = parseSortParam(searchParams.get("sort"));
  const viewMode = parseViewParam(searchParams.get("view"));
  const q = searchParams.get("q") ?? "";
  const rangeNum = Number(range) as 7 | 30 | 90;
  const tabScrollRef = useScrollFade<HTMLDivElement>(statusTab);

  const updateParams = (updates: Record<string, string | null>) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [key, val] of Object.entries(updates)) {
          if (val === null || val === "") next.delete(key);
          else next.set(key, val);
        }
        return next;
      },
      { replace: true },
    );
  };
  const {
    cursor: currentCursor,
    pageIndex: pageNumber,
    hasPrev,
    goNext: pushCursor,
    goPrev: popCursor,
    reset: resetCursors,
  } = useCursorPagination(`${rangeNum}|${sortBy}|${q}`);

  const query = useQuery({
    queryKey: ["sites-overview-page", rangeNum, sortBy, q, currentCursor ?? null],
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      result(
        api.listSiteOverview({
          query: {
            range: rangeNum,
            sort_by: sortBy,
            limit: 50,
            ...(q.trim() ? { q: q.trim() } : {}),
            ...(currentCursor ? { cursor: currentCursor } : {}),
          },
          signal,
        }),
      ),
  });

  const allRows: readonly SiteOverviewRow[] = query.data?.data ?? [];
  const rows = useMemo(() => {
    if (statusTab === "accepting") return allRows.filter((r) => r.accepting_orders);
    if (statusTab === "paused") return allRows.filter((r) => !r.accepting_orders);
    return allRows;
  }, [allRows, statusTab]);

  const acceptingCount = useMemo(
    () => allRows.filter((r) => r.accepting_orders).length,
    [allRows],
  );
  const pausedCount = allRows.length - acceptingCount;
  const totalSites = query.data?.total_sites ?? allRows.length;
  const totalAmount =
    query.data?.total_confirmed_amount_cents ??
    allRows.reduce((sum, r) => sum + r.confirmed_amount_cents, 0);
  const totalConfirmedCount = useMemo(
    () => allRows.reduce((sum, r) => sum + r.confirmed_count, 0),
    [allRows],
  );
  const totalWorkItems = useMemo(
    () => allRows.reduce((sum, r) => sum + r.work_items, 0),
    [allRows],
  );
  const nextCursor = query.data?.page.next_cursor ?? null;
  const isPaginated = totalSites > allRows.length || hasPrev || Boolean(nextCursor);
  const dirty = q !== "" || sortBy !== "amount" || statusTab !== "all";

  // Stepped monochrome portfolio breakdown for top 4 sites + "其他" (only when all sites are loaded in amount order)
  const portfolio = useMemo(() => {
    if (isPaginated || sortBy !== "amount" || allRows.length <= 1 || totalAmount <= 0 || q.trim() !== "") {
      return null;
    }
    const sorted = [...allRows]
      .filter((r) => r.confirmed_amount_cents > 0)
      .sort((a, b) => b.confirmed_amount_cents - a.confirmed_amount_cents);
    if (sorted.length === 0) return null;
    const top = sorted.slice(0, 4);
    const topSum = top.reduce((s, r) => s + r.confirmed_amount_cents, 0);
    const otherSum = Math.max(0, totalAmount - topSum);
    const segments: ProportionalSegment[] = top.map((r, i) => ({
      key: r.client_id,
      label: r.name,
      value: r.confirmed_amount_cents,
      className: SEGMENT_TONES[i]!.bar,
    }));
    const legend: Array<{ key: string; label: string; dot: string; share: string }> = top.map(
      (r, i) => ({
        key: r.client_id,
        label: r.name,
        dot: SEGMENT_TONES[i]!.dot,
        share: formatShareLabel(r.confirmed_amount_cents, totalAmount),
      }),
    );
    if (otherSum > 0) {
      segments.push({
        key: "_other",
        label: "其他站点",
        value: otherSum,
        className: "fill-muted-foreground/28",
      });
      legend.push({
        key: "_other",
        label: "其他",
        dot: "bg-muted-foreground/40",
        share: formatShareLabel(otherSum, totalAmount),
      });
    }
    return { segments, legend };
  }, [isPaginated, sortBy, allRows, totalAmount, q]);

  const listColumns = useMemo<ColumnDef<SiteOverviewRow>[]>(
    () => [
      {
        id: "site",
        header: "网站",
        cell: (row) => {
          const cid = row.api_client_id ?? row.client_id;
          return (
            <div className="flex max-w-[280px] min-w-0 flex-col gap-0.5">
              <span className="truncate font-medium text-foreground">{row.name}</span>
              <CopyText
                subtle
                value={cid}
                display={shortId(cid)}
                label="站点标识"
                className="w-fit text-xs text-muted-foreground"
              />
            </div>
          );
        },
      },
      {
        id: "status",
        header: "状态",
        className: "w-[96px]",
        cell: (row) => (
          <StatusPill
            label={row.accepting_orders ? "接单中" : "已暂停"}
            tone={row.accepting_orders ? "success" : "muted"}
            size="xs"
          />
        ),
      },
      {
        id: "notify",
        header: "回调",
        className: "hidden w-[84px] lg:table-cell",
        headerClassName: "hidden lg:table-cell",
        cell: (row) => (
          <span
            className={cn(
              "text-xs",
              row.notifications_enabled ? "text-foreground" : "text-muted-foreground",
            )}
          >
            {row.notifications_enabled ? "已开启" : "未开启"}
          </span>
        ),
      },
      {
        id: "amount",
        header: `近 ${range} 天确认收款`,
        align: "right",
        className: "w-[200px]",
        cell: (row) => {
          const share = formatShareLabel(row.confirmed_amount_cents, totalAmount);
          const ratio = totalAmount > 0 ? row.confirmed_amount_cents / totalAmount : 0;
          return (
            <div className="flex flex-col items-end gap-1">
              <div className="flex items-baseline gap-2 tabular-nums">
                <span className="font-medium text-foreground">
                  {money(row.confirmed_amount_cents)}
                </span>
                {totalSites > 1 && (
                  <span className="text-[11px] text-muted-foreground">{share}</span>
                )}
              </div>
              {totalSites > 1 && <ShareBar ratio={ratio} height={4} className="w-28" />}
            </div>
          );
        },
      },
      {
        id: "orders",
        header: "确认 / 待付",
        align: "right",
        className: "hidden w-[112px] md:table-cell",
        headerClassName: "hidden md:table-cell",
        cell: (row) => (
          <span className="text-xs text-muted-foreground tabular-nums">
            {count(row.confirmed_count)} / {count(row.pending_orders)}
          </span>
        ),
      },
      {
        id: "work_items",
        header: "待处理",
        align: "right",
        className: "w-[96px]",
        cell: (row) =>
          row.work_items > 0 ? (
            <Badge
              variant="outline"
              className="gap-1.5 text-xs tabular-nums hover:bg-muted"
              render={
                <Link
                  to={`${siteBasePath(row.client_id)}/work-items`}
                  onClick={(e) => e.stopPropagation()}
                />
              }
            >
              <span
                aria-hidden="true"
                className="size-1.5 rounded-full bg-warning-foreground"
              />
              {count(row.work_items)}
            </Badge>
          ) : (
            <span className="text-xs text-muted-foreground tabular-nums">0</span>
          ),
      },
      {
        id: "actions",
        header: "",
        align: "right",
        className: "w-[72px]",
        cell: (row) => {
          const baseTo = siteBasePath(row.client_id);
          return (
            <div
              className="inline-flex items-center justify-end"
              onClick={(e) => e.stopPropagation()}
            >
              <Button
                variant="ghost"
                size="xs"
                className="text-muted-foreground hover:text-foreground"
                render={<Link to={`${baseTo}/settings`} />}
                nativeButton={false}
              >
                设置
              </Button>
            </div>
          );
        },
      },
    ],
    [range, totalAmount, totalSites],
  );

  const renderTabCount = (n: number, active: boolean) =>
    n > 0 ? (
      <Badge
        variant="outline"
        className={cn(
          "ml-1.5 h-4 min-w-4 rounded-full px-1 text-[11px] font-medium tabular-nums",
          active
            ? "bg-background text-foreground"
            : "border-transparent bg-muted text-muted-foreground",
        )}
      >
        {count(n)}
      </Badge>
    ) : null;

  const isSingleCard = rows.length === 1;

  return (
    <PageShell width="xl">
      {/* Status pill tabs paired with range ToggleGroup & create action (no duplicate h1) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs
          value={statusTab}
          onValueChange={(v) => {
            if (v === "all" || v === "accepting" || v === "paused") {
              updateParams({ status: v === "all" ? null : v });
            }
          }}
          className="max-w-full min-w-0"
        >
          <TabsList
            ref={tabScrollRef}
            className="admin-scroll-fade flex-nowrap overflow-x-auto"
          >
            <TabsTrigger value="all" className="shrink-0">
              全部
              {renderTabCount(totalSites, statusTab === "all")}
            </TabsTrigger>
            <TabsTrigger value="accepting" className="shrink-0">
              接单中
              {!isPaginated && renderTabCount(acceptingCount, statusTab === "accepting")}
            </TabsTrigger>
            <TabsTrigger value="paused" className="shrink-0">
              已暂停
              {!isPaginated && renderTabCount(pausedCount, statusTab === "paused")}
            </TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="flex w-full items-center justify-between gap-2 sm:w-auto sm:justify-end">
          <ToggleGroup
            value={[range]}
            onValueChange={(vals) => {
              const next = vals[0];
              if (next === "7" || next === "30" || next === "90") {
                updateParams({ range: next === "30" ? null : next });
                resetCursors();
              }
            }}
            variant="outline"
            size="sm"
            spacing={0}
            aria-label="统计周期"
          >
            {RANGE_OPTIONS.map((opt) => (
              <ToggleGroupItem key={opt.value} value={opt.value} className="h-9 px-2 text-xs sm:px-2.5 sm:text-sm md:h-8">
                {opt.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          {!demoReadOnly && (
            <Button
              className={cn(TOOLBAR_CONTROL_CLS, "shrink-0")}
              render={<Link to="/sites/new" />}
              nativeButton={false}
            >
              <PlusIcon data-icon="inline-start" aria-hidden="true" />
              新建网站
            </Button>
          )}
        </div>
      </div>

      <PageToolbar
        end={
          <div className="hidden items-center gap-2 sm:flex">
            <ToolbarSelect
              value={sortBy}
              onChange={(v) => {
                updateParams({ sort: v === "amount" ? null : v });
                resetCursors();
              }}
              items={SORT_ITEMS}
              ariaLabel="排序方式"
            />
            <ToggleGroup
              value={[viewMode]}
              onValueChange={(vals) => {
                const next = vals[0];
                if (next === "grid" || next === "list") {
                  updateParams({ view: next === "grid" ? null : next });
                }
              }}
              variant="outline"
              size="sm"
              spacing={0}
              aria-label="切换视图"
            >
              <ToggleGroupItem
                value="grid"
                aria-label="卡片视图"
                className="h-9 w-9 px-0 md:h-8 md:w-8"
              >
                <LayoutGridIcon className="size-3.5" aria-hidden="true" />
              </ToggleGroupItem>
              <ToggleGroupItem
                value="list"
                aria-label="列表视图"
                className="h-9 w-9 px-0 md:h-8 md:w-8"
              >
                <ListIcon className="size-3.5" aria-hidden="true" />
              </ToggleGroupItem>
            </ToggleGroup>
          </div>
        }
      >
        <ToolbarSearch
          value={q}
          onChange={(v) => {
            updateParams({ q: v || null });
            resetCursors();
          }}
          placeholder="搜索网站名称或站点标识…"
          ariaLabel="搜索业务网站"
          className="flex-1 sm:flex-none"
        />
        <ToolbarSelect
          value={sortBy}
          onChange={(v) => {
            updateParams({ sort: v === "amount" ? null : v });
            resetCursors();
          }}
          items={SORT_ITEMS}
          ariaLabel="排序方式"
          className="shrink-0 sm:hidden"
        />
        <ToolbarResetButton
          visible={dirty}
          onReset={() => {
            updateParams({ q: null, sort: null, status: null });
            resetCursors();
          }}
        />
      </PageToolbar>

      {/* Portfolio breakdown strip placed below PageToolbar so typing/sorting never shifts controls */}
      {portfolio && (
        <Card className="flex flex-col gap-3 px-5 py-4 shadow-xs">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="flex flex-wrap items-baseline gap-2.5 tabular-nums">
              <span className="text-xs text-muted-foreground">近 {range} 天全部站点确认收款</span>
              <span className="text-lg font-semibold tracking-tight text-foreground">
                {money(totalAmount)}
              </span>
            </div>
            <span className="text-xs text-muted-foreground tabular-nums">
              共 {count(totalSites)} 个站点 · {totalSites > allRows.length ? "本页 " : ""}
              {count(totalConfirmedCount)} 笔确认
              {totalWorkItems > 0 ? ` · 站点待处理 ${count(totalWorkItems)} 条` : ""}
            </span>
          </div>
          <ProportionalBar
            segments={portfolio.segments}
            height={8}
            ariaLabel={`近 ${range} 天站点收款占比分布`}
          />
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {portfolio.legend.map((item) => (
              <span key={item.key} className="inline-flex max-w-[200px] items-center gap-1.5">
                <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", item.dot)} />
                <span className="truncate text-foreground/90">{item.label}</span>
                <span className="shrink-0 font-mono text-[11px] tabular-nums">{item.share}</span>
              </span>
            ))}
          </div>
        </Card>
      )}

      {query.error && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}

      {query.isPending ? (
        <div className="grid grid-cols-1 gap-4 @2xl/main:grid-cols-2 @5xl/main:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={`ssk-${i}`} className="h-48 w-full rounded-lg" />
          ))}
        </div>
      ) : query.error && rows.length === 0 ? null : rows.length === 0 ? (
        <div className="relative flex flex-col gap-4">
          {query.isFetching && !query.isPending && (
            <div
              aria-hidden="true"
              className="admin-progress-line pointer-events-none absolute inset-x-0 -top-2 z-10 h-[2px]"
            />
          )}
          <Card className="overflow-hidden py-0 shadow-xs">
            <Empty className="min-h-60 border-0 py-14">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <GlobeIcon aria-hidden="true" />
                </EmptyMedia>
                <EmptyTitle>
                  {hasPrev && allRows.length === 0
                    ? "当前页无网站"
                    : allRows.length === 0 && !q
                      ? "还没有业务网站"
                      : "没有符合条件的网站"}
                </EmptyTitle>
                <EmptyDescription>
                  {hasPrev && allRows.length === 0
                    ? "该页数据可能已被移除，可返回上一页继续查看。"
                    : allRows.length === 0 && !q
                      ? "创建业务网站即可获取专属接口密钥与独立收银台外观。"
                      : "当前筛选条件下没有匹配的业务网站。"}
                </EmptyDescription>
              </EmptyHeader>
              {!hasPrev && allRows.length === 0 && !q && !demoReadOnly ? (
                <EmptyContent>
                  <Button size="sm" render={<Link to="/sites/new" />} nativeButton={false}>
                    <PlusIcon data-icon="inline-start" aria-hidden="true" />
                    新建网站
                  </Button>
                </EmptyContent>
              ) : dirty ? (
                <EmptyContent>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      updateParams({ q: null, sort: null, status: null });
                      resetCursors();
                    }}
                  >
                    重置筛选
                  </Button>
                </EmptyContent>
              ) : null}
            </Empty>
          </Card>
          {(hasPrev || Boolean(nextCursor)) && (
            <div className="flex items-center justify-between px-1 text-xs text-muted-foreground">
              <span className="tabular-nums">第 {pageNumber} 页 · 当前筛选 0 个网站</span>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!hasPrev || query.isFetching}
                  onClick={popCursor}
                >
                  <ChevronLeftIcon data-icon="inline-start" aria-hidden="true" />
                  上一页
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!nextCursor || query.isFetching}
                  onClick={() => nextCursor && pushCursor(nextCursor)}
                >
                  下一页
                  <ChevronRightIcon data-icon="inline-end" aria-hidden="true" />
                </Button>
              </div>
            </div>
          )}
        </div>
      ) : viewMode === "list" ? (
        <DataTable
          rows={rows}
          columns={listColumns}
          getRowId={(r) => r.client_id}
          tableLabel="业务网站列表"
          fetching={query.isFetching && !query.isPending}
          onRowClick={(r) => void navigate(siteBasePath(r.client_id))}
          pagination={
            hasPrev || Boolean(nextCursor)
              ? {
                  hasPrev,
                  hasNext: Boolean(nextCursor),
                  pageNumber,
                  onPrev: popCursor,
                  onNext: () => nextCursor && pushCursor(nextCursor),
                  onFirst: resetCursors,
                  loading: query.isFetching,
                  countLabel: `${rows.length} 个网站`,
                }
              : undefined
          }
          footerSummary={
            <span className="tabular-nums">
              本页合计 {money(rows.reduce((s, r) => s + r.confirmed_amount_cents, 0))}
            </span>
          }
          renderMobileCard={(row) => {
            const baseTo = siteBasePath(row.client_id);
            return (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium text-foreground">{row.name}</span>
                  <StatusPill
                    label={row.accepting_orders ? "接单中" : "已暂停"}
                    tone={row.accepting_orders ? "success" : "muted"}
                    size="xs"
                  />
                </div>
                <div className="flex items-baseline justify-between gap-2 tabular-nums">
                  <span className="text-lg font-semibold text-foreground">
                    {money(row.confirmed_amount_cents)}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    确认 {count(row.confirmed_count)}
                    {totalSites > 1
                      ? ` · 占比 ${formatShareLabel(row.confirmed_amount_cents, totalAmount)}`
                      : ""}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>{row.notifications_enabled ? "回调已开启" : "回调未开启"}</span>
                  {row.work_items > 0 && (
                    <Link
                      to={`${baseTo}/work-items`}
                      onClick={(e) => e.stopPropagation()}
                      className="font-medium text-warning-foreground underline underline-offset-4"
                    >
                      待处理 {count(row.work_items)}
                    </Link>
                  )}
                </div>
              </div>
            );
          }}
        />
      ) : (
        <div className="relative flex flex-col gap-4">
          {query.isFetching && !query.isPending && (
            <div
              aria-hidden="true"
              className="admin-progress-line pointer-events-none absolute inset-x-0 -top-2 z-10 h-[2px]"
            />
          )}
          <div
            className={cn(
              "grid grid-cols-1 gap-4",
              isSingleCard
                ? "max-w-3xl"
                : rows.length === 2
                  ? "@2xl/main:grid-cols-2"
                  : "@2xl/main:grid-cols-2 @5xl/main:grid-cols-3",
            )}
          >
            {rows.map((row) => {
              const cid = row.api_client_id ?? row.client_id;
              const ratio = totalAmount > 0 ? row.confirmed_amount_cents / totalAmount : 0;
              const shareLabel = formatShareLabel(row.confirmed_amount_cents, totalAmount);
              const baseTo = siteBasePath(row.client_id);

              return (
                <Card
                  key={row.client_id}
                  onClick={(e) => {
                    if ((e.target as HTMLElement).closest('a,button,[role="menuitem"]')) return;
                    void navigate(baseTo);
                  }}
                  className="admin-card-interactive group/site flex cursor-pointer flex-col gap-0 overflow-hidden py-0 shadow-xs"
                >
                  <div
                    className={cn(
                      "flex flex-col",
                      isSingleCard && "@2xl/main:flex-row @2xl/main:items-stretch",
                    )}
                  >
                    {/* Header */}
                    <div
                      className={cn(
                        "flex items-start justify-between gap-3 px-5 pt-5 pb-3",
                        isSingleCard &&
                          "@2xl/main:w-1/2 @2xl/main:border-r @2xl/main:border-border/70 @2xl/main:pb-5",
                      )}
                    >
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <h2
                          title={row.name}
                          className="min-w-0 truncate text-base font-semibold tracking-tight text-foreground"
                        >
                          <Link
                            to={baseTo}
                            className="inline-flex min-h-6 max-w-full items-center truncate rounded-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <span className="truncate">{row.name}</span>
                          </Link>
                        </h2>
                        <CopyText
                          subtle
                          value={cid}
                          display={shortId(cid)}
                          label="站点标识"
                          className="min-h-6 w-fit text-xs text-muted-foreground"
                        />
                        {isSingleCard && (
                          <span className="pt-2 text-xs text-muted-foreground">
                            异步回调：{row.notifications_enabled ? "已开启" : "未开启"}
                          </span>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <StatusPill
                          label={row.accepting_orders ? "接单中" : "已暂停"}
                          tone={row.accepting_orders ? "success" : "muted"}
                          size="xs"
                          className="shrink-0"
                        />
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            render={
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                className="text-muted-foreground hover:text-foreground"
                                aria-label={`${row.name} 配置菜单`}
                              />
                            }
                          >
                            <MoreHorizontalIcon aria-hidden="true" />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="min-w-36">
                            <DropdownMenuItem
                              onClick={() => void navigate(`${baseTo}/settings`)}
                            >
                              基本信息与接入
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onClick={() => void navigate(`${baseTo}/settings/checkout`)}
                            >
                              收银台外观
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onClick={() => void navigate(`${baseTo}/settings/integration`)}
                            >
                              接口与密钥
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>

                    {/* Metric block */}
                    <div
                      className={cn(
                        "flex flex-col gap-3 px-5 pb-5",
                        isSingleCard && "@2xl/main:w-1/2 @2xl/main:justify-center @2xl/main:pt-5",
                      )}
                    >
                      <div className="flex items-end justify-between gap-3">
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <span className="text-xs text-muted-foreground">确认收款</span>
                          <span className="truncate text-2xl leading-tight font-semibold tracking-tight text-foreground tabular-nums">
                            {money(row.confirmed_amount_cents)}
                          </span>
                        </div>
                        {row.work_items > 0 && (
                          <Badge
                            variant="outline"
                            title={`查看 ${row.name} 的 ${row.work_items} 条待处理事项`}
                            className="shrink-0 gap-1.5 text-xs tabular-nums transition-colors hover:bg-muted"
                            render={<Link to={`${baseTo}/work-items`} />}
                          >
                            <span
                              aria-hidden="true"
                              className="size-1.5 rounded-full bg-warning-foreground"
                            />
                            待处理 {count(row.work_items)}
                          </Badge>
                        )}
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
                          <span>
                            确认 {count(row.confirmed_count)} · 待付 {count(row.pending_orders)}
                          </span>
                          {totalSites > 1 && (
                            <span className="font-medium text-foreground">占比 {shareLabel}</span>
                          )}
                        </div>
                        {totalSites > 1 && <ShareBar ratio={ratio} height={6} />}
                      </div>
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>

          {(hasPrev || Boolean(nextCursor)) && (
            <div className="flex items-center justify-between px-1 text-xs text-muted-foreground">
              <span className="tabular-nums">
                第 {pageNumber} 页 · 当前 {rows.length} 个网站
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!hasPrev || query.isFetching}
                  onClick={popCursor}
                >
                  <ChevronLeftIcon data-icon="inline-start" aria-hidden="true" />
                  上一页
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!nextCursor || query.isFetching}
                  onClick={() => nextCursor && pushCursor(nextCursor)}
                >
                  下一页
                  <ChevronRightIcon data-icon="inline-end" aria-hidden="true" />
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </PageShell>
  );
}
