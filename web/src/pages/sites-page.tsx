import { useEffect, useMemo, useState } from "react";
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
import { api, ApiError, result } from "@/api/client";
import { CopyText } from "@/components/copy-text";
import { DataTable, type ColumnDef } from "@/components/data-table";
import { ErrorState } from "@/components/error-state";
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
import { useIsMobile } from "@/hooks/use-mobile";
import { count, formatPercent, money } from "@/lib/format";
import { siteBasePath } from "@/lib/scope";
import { useWorkspace } from "@/context/workspace";
import { indexAccountsBySite, siteCollectionStatus } from "@/lib/site-collection";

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

function isAccessLostError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}

export function SitesPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { demoReadOnly, session } = useAuth();
  const { accounts } = useWorkspace();
  const accountsBySite = useMemo(() => indexAccountsBySite(accounts), [accounts]);
  const isMobile = useIsMobile();
  const range = parseRangeParam(searchParams.get("range"));
  const statusTab = parseStatusParam(searchParams.get("status"));
  const sortBy = parseSortParam(searchParams.get("sort"));
  const viewMode = parseViewParam(searchParams.get("view"));
  const q = searchParams.get("q") ?? "";
  const rangeNum = Number(range) as 7 | 30 | 90;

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
  } = useCursorPagination(`${rangeNum}|${sortBy}|${statusTab}|${q}`);

  const query = useQuery({
    queryKey: ["sites-overview-page", rangeNum, sortBy, statusTab, q, currentCursor ?? null],
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      result(
        api.listSiteOverview({
          query: {
            range: rangeNum,
            sort_by: sortBy,
            limit: 50,
            ...(statusTab !== "all" ? { accepting_orders: statusTab === "accepting" } : {}),
            ...(q.trim() ? { q: q.trim() } : {}),
            ...(currentCursor ? { cursor: currentCursor } : {}),
          },
          signal,
        }),
      ),
  });

  const accessLost = isAccessLostError(query.error);
  const liveCounts: { total: number; accepting: number | undefined } | null =
    !accessLost && session && query.data && query.data.total_sites !== undefined
      ? {
          total: query.data.total_sites,
          accepting: query.data.total_accepting_sites,
        }
      : null;
  const [lastTabCounts, setLastTabCounts] = useState<{
    total: number;
    accepting: number | undefined;
  } | null>(() =>
    !accessLost &&
    session &&
    query.data &&
    !query.isPlaceholderData &&
    query.data.total_sites !== undefined
      ? {
          total: query.data.total_sites,
          accepting: query.data.total_accepting_sites,
        }
      : null,
  );

  useEffect(() => {
    if (accessLost || !session) {
      setLastTabCounts(null);
      return;
    }
    if (liveCounts && !query.isPlaceholderData) {
      setLastTabCounts((prev) =>
        prev && prev.total === liveCounts.total && prev.accepting === liveCounts.accepting
          ? prev
          : liveCounts,
      );
    }
  }, [accessLost, session, liveCounts?.total, liveCounts?.accepting, query.isPlaceholderData]);

  // Only the global tab counts are independent of the period, filters and cursor.
  const displayCounts = accessLost || !session ? null : (liveCounts ?? lastTabCounts);
  const countsStale = Boolean(query.error && !accessLost && displayCounts);
  const currentPage = accessLost || !session || query.isPlaceholderData ? undefined : query.data;
  const rows: readonly SiteOverviewRow[] = currentPage?.data ?? [];
  const totalSites = displayCounts?.total ?? rows.length;
  const acceptingCount = displayCounts?.accepting;
  const pausedCount =
    displayCounts !== null && displayCounts.accepting !== undefined
      ? Math.max(0, displayCounts.total - displayCounts.accepting)
      : undefined;
  const totalAmount = currentPage?.total_confirmed_amount_cents ??
    rows.reduce((sum, row) => sum + row.confirmed_amount_cents, 0);
  const totalConfirmedCount = rows.reduce((sum, row) => sum + row.confirmed_count, 0);
  const totalWorkItems = rows.reduce((sum, row) => sum + row.work_items, 0);
  const nextCursor = currentPage?.page.next_cursor ?? null;
  const dirty = q !== "" || sortBy !== "amount" || statusTab !== "all";
  const noSites = totalSites === 0 && !q && statusTab === "all";

  // Only show totals derived from rows when all sites are on this page.
  const showSiteSummary = !hasPrev && !nextCursor && statusTab === "all" && !q.trim() &&
    rows.length === totalSites && rows.length > 1 && totalAmount > 0;

  const listColumns = useMemo<ColumnDef<SiteOverviewRow>[]>(
    () => [
      {
        id: "site",
        header: "网站",
        className: "min-w-[160px]",
        cell: (row) => {
          const cid = row.api_client_id ?? row.client_id;
          return (
            <div className="flex w-0 min-w-full flex-col gap-0.5">
              <span className="truncate font-medium text-foreground">{row.name}</span>
              <CopyText
                subtle
                value={cid}
                truncate="middle"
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
        className: "w-[124px]",
        cell: (row) => (
          <StatusPill
            spec={siteCollectionStatus(row.accepting_orders, accountsBySite.get(row.client_id) ?? [])}
            size="xs"
          />
        ),
      },
      {
        id: "notify",
        header: "回调",
        className: "w-20",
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
        className: "w-[176px]",
        cell: (row) => (
          <div className="flex items-baseline justify-end gap-2 tabular-nums">
            <span className="font-medium text-foreground">{money(row.confirmed_amount_cents)}</span>
            {totalSites > 1 && (
              <span className="w-8 text-xs text-muted-foreground">
                {formatPercent(row.confirmed_amount_cents, totalAmount)}
              </span>
            )}
          </div>
        ),
      },
      {
        id: "orders",
        header: "确认 / 待付",
        align: "right",
        className: "w-[96px]",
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
        className: "w-[76px]",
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
    [accountsBySite, range, totalAmount, totalSites],
  );

  const renderTabCount = (n: number, active: boolean) =>
    n > 0 ? (
      <Badge
        variant="outline"
        title={countsStale ? "刷新失败，暂显示上次计数" : undefined}
        className={cn(
          "h-4 min-w-4 rounded-full px-1 text-[11px] font-medium tabular-nums @min-[20rem]/main:ml-1.5",
          active
            ? "bg-background text-foreground"
            : "border-transparent bg-muted text-muted-foreground",
          countsStale && "opacity-65",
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
        <div className="flex max-w-full min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          <Tabs
            value={statusTab}
            onValueChange={(v) => {
              if (v === "all" || v === "accepting" || v === "paused") {
                updateParams({ status: v === "all" ? null : v });
                resetCursors();
              }
            }}
            className="max-w-full min-w-0"
          >
            <TabsList
              className="flex-wrap gap-y-0.5 @max-[20rem]/main:*:data-[slot=tabs-trigger]:grow @max-[20rem]/main:*:data-[slot=tabs-trigger]:gap-1 @max-[20rem]/main:*:data-[slot=tabs-trigger]:px-1.5 @max-[20rem]/main:*:data-[slot=tabs-trigger]:text-xs"
            >
              <TabsTrigger value="all" className="shrink-0">
                全部
                {displayCounts !== null && renderTabCount(displayCounts.total, statusTab === "all")}
              </TabsTrigger>
              <TabsTrigger value="accepting" className="shrink-0">
                未暂停
                {acceptingCount !== undefined && renderTabCount(acceptingCount, statusTab === "accepting")}
              </TabsTrigger>
              <TabsTrigger value="paused" className="shrink-0">
                已暂停
                {pausedCount !== undefined && renderTabCount(pausedCount, statusTab === "paused")}
              </TabsTrigger>
            </TabsList>
          </Tabs>
          {countsStale && (
            <span className="text-xs text-muted-foreground">刷新失败，暂显示上次计数</span>
          )}
        </div>

        <div className="flex w-full flex-wrap items-center justify-between gap-2 sm:w-auto sm:justify-end">
          <ToolbarSelect
            value={range}
            items={RANGE_OPTIONS}
            ariaLabel="统计周期"
            className="@min-[14rem]/main:hidden"
            onChange={(next) => {
              updateParams({ range: next === "30" ? null : next });
              resetCursors();
            }}
          />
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
            className="max-w-full @max-[14rem]/main:hidden"
          >
            {RANGE_OPTIONS.map((opt) => (
              <ToggleGroupItem key={opt.value} value={opt.value} className="h-8 min-w-0 px-2 max-[18rem]:flex-1 max-[18rem]:px-1! text-xs sm:px-2.5 sm:text-sm">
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

      <PageToolbar>
        <ToolbarSearch
          value={q}
          onChange={(v) => {
            updateParams({ q: v || null });
            resetCursors();
          }}
          placeholder={isMobile ? "搜索网站" : "搜索网站名称或站点标识…"}
          ariaLabel="搜索业务网站"
          className="min-w-[110px] flex-1 sm:min-w-0 sm:flex-none"
        />
        <ToolbarResetButton
          visible={dirty}
          onReset={() => {
            updateParams({ q: null, sort: null, status: null });
            resetCursors();
          }}
        />
        <div className="flex min-w-0 flex-wrap items-center gap-2 sm:ml-auto">
          <ToolbarSelect
            value={sortBy}
            onChange={(v) => {
              updateParams({ sort: v === "amount" ? null : v });
              resetCursors();
            }}
            items={SORT_ITEMS}
            ariaLabel="排序方式"
          />
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="sm:hidden"
            aria-label={viewMode === "grid" ? "切换为列表视图" : "切换为卡片视图"}
            onClick={() => updateParams({ view: viewMode === "grid" ? "list" : null })}
          >
            {viewMode === "grid" ? <ListIcon aria-hidden="true" /> : <LayoutGridIcon aria-hidden="true" />}
          </Button>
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
            className="hidden sm:inline-flex"
          >
            <ToggleGroupItem
              value="grid"
              aria-label="卡片视图"
              className="size-8 px-0"
            >
              <LayoutGridIcon className="size-3.5" aria-hidden="true" />
            </ToggleGroupItem>
            <ToggleGroupItem
              value="list"
              aria-label="列表视图"
              className="size-8 px-0"
            >
              <ListIcon className="size-3.5" aria-hidden="true" />
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </PageToolbar>

      {showSiteSummary && (
        <Card className="flex-row flex-wrap items-baseline justify-between gap-x-5 gap-y-1.5 px-4 py-3 text-muted-foreground tabular-nums shadow-xs sm:px-5">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="text-xs sm:text-sm">近 {range} 天全部网站确认收款</span>
            <span className="text-lg font-semibold tracking-tight text-foreground">
              {money(totalAmount)}
            </span>
          </div>
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs">
            <span>{count(totalSites)} 个网站</span>
            <span>已确认 {count(totalConfirmedCount)} 笔</span>
            {totalWorkItems > 0 && (
              <span title="各业务网站名下的待处理合计，不含未归属站点的全局账本事项">
                站内待处理 {count(totalWorkItems)} 项
              </span>
            )}
          </div>
        </Card>
      )}

      {query.error && (
        <ErrorState
          title={countsStale ? "刷新失败" : "读取失败"}
          error={query.error}
          onRetry={() => void query.refetch()}
        />
      )}

      {query.isPending || query.isPlaceholderData ? (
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
                  {hasPrev
                    ? "当前页无网站"
                    : noSites
                      ? "还没有业务网站"
                      : "没有符合条件的网站"}
                </EmptyTitle>
                <EmptyDescription>
                  {hasPrev
                    ? "请返回上一页。"
                    : noSites
                      ? "先建站并绑定收款账号，再生成接口密钥。"
                      : "试试其他关键词或重置筛选。"}
                </EmptyDescription>
              </EmptyHeader>
              {!hasPrev && noSites && !demoReadOnly ? (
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
          footerSummary={!showSiteSummary && (
            <span className="tabular-nums">
              本页合计 {money(rows.reduce((s, r) => s + r.confirmed_amount_cents, 0))}
            </span>
          )}
          renderMobileCard={(row) => (
            <div className="flex flex-col gap-1">
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <span className="min-w-0 grow basis-28 truncate font-medium text-foreground">
                  {row.name}
                </span>
                <StatusPill
                  spec={siteCollectionStatus(row.accepting_orders, accountsBySite.get(row.client_id) ?? [])}
                  size="xs"
                  className="shrink-0"
                />
              </div>
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1 tabular-nums">
                <span className="text-base font-semibold text-foreground wrap-anywhere">
                  {money(row.confirmed_amount_cents)}
                </span>
                <span className="text-xs text-muted-foreground">
                  确认 {count(row.confirmed_count)}
                  {totalSites > 1
                    ? ` · 占比 ${formatPercent(row.confirmed_amount_cents, totalAmount)}`
                    : ""}
                </span>
              </div>
              <div className={cn("flex min-h-5 flex-wrap items-center gap-x-2 text-xs text-muted-foreground", row.work_items > 0 && "pr-24")}>
                <span>{row.notifications_enabled ? "回调已开启" : "回调未开启"}</span>
                <span>待付 {count(row.pending_orders)}</span>
              </div>
            </div>
          )}
          renderMobileActions={(row) =>
            row.work_items > 0 ? (
              <Badge
                variant="outline"
                title={`查看 ${row.name} 的 ${row.work_items} 条待处理事项`}
                className="absolute right-3 bottom-2.5 min-h-6 max-w-24 gap-1.5 text-xs tabular-nums transition-colors hover:bg-muted"
                render={<Link to={`${siteBasePath(row.client_id)}/work-items`} />}
              >
                <span
                  aria-hidden="true"
                  className="size-1.5 rounded-full bg-warning-foreground"
                />
                待处理 {count(row.work_items)}
              </Badge>
            ) : null
          }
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
              "grid grid-cols-1 gap-2 sm:gap-4",
              isSingleCard
                ? "max-w-3xl"
                : rows.length === 2
                  ? "@2xl/main:grid-cols-2"
                  : "@2xl/main:grid-cols-2 @5xl/main:grid-cols-3",
            )}
          >
            {rows.map((row) => {
              const cid = row.api_client_id ?? row.client_id;

              const shareLabel = formatPercent(row.confirmed_amount_cents, totalAmount);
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
                        "flex flex-wrap items-start justify-between gap-x-2 gap-y-1 px-3 pt-3 pb-2 sm:gap-x-3 sm:px-5 sm:pt-5 sm:pb-3",
                        isSingleCard &&
                          "@2xl/main:w-1/2 @2xl/main:border-r @2xl/main:border-border/70 @2xl/main:pb-5",
                      )}
                    >
                      <div className="flex min-w-0 grow basis-28 flex-col gap-0.5">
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
                          truncate="middle"
                          label="站点标识"
                          className="min-h-5 w-fit max-w-full text-xs text-muted-foreground sm:min-h-6"
                        />
                        {isSingleCard && (
                          <span className="pt-2 text-xs text-muted-foreground">
                            {row.notifications_enabled ? "回调已开启" : "回调未开启"}
                          </span>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <StatusPill
                  spec={siteCollectionStatus(row.accepting_orders, accountsBySite.get(row.client_id) ?? [])}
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
                              基本信息
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onClick={() => void navigate(`${baseTo}/settings/checkout`)}
                            >
                              收银台外观
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onClick={() => void navigate(`${baseTo}/settings/integration`)}
                            >
                              接口接入
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>

                    {/* Metric block */}
                    <div
                      className={cn(
                        "flex flex-col gap-1.5 px-3 pb-3 sm:gap-3 sm:px-5 sm:pb-5",
                        isSingleCard && "@2xl/main:w-1/2 @2xl/main:justify-center @2xl/main:pt-5",
                      )}
                    >
                      <div className="@container/metric flex flex-wrap items-end justify-between gap-x-3 gap-y-2">
                        <div className="flex max-w-full flex-col gap-0.5">
                          <span className="sr-only text-xs text-muted-foreground sm:not-sr-only">确认收款</span>
                          <span className="text-xl leading-tight font-semibold sm:text-[min(1.5rem,14cqi)] tracking-tight text-foreground tabular-nums wrap-anywhere">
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

                      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
                        <span>确认 {count(row.confirmed_count)} · 待付 {count(row.pending_orders)}</span>
                        {totalSites > 1 && <span className="shrink-0 font-medium text-foreground">占比 {shareLabel}</span>}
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
