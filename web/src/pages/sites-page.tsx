import { memo, useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router";
import {
  GlobeIcon,
  LayoutGridIcon,
  ListIcon,
  MoreHorizontalIcon,
  PlusIcon,
} from "lucide-react";
import { cn } from "cn";
import { api, isAccessLostError, result, type AlipayAccount, type ListSiteOverviewResponse } from "@/api/client";
import { CopyText } from "@/components/copy-text";
import { cursorPagination, DataTable, PageButtons, type ColumnDef } from "@/components/data-table";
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
import { useWorkspace } from "@/context/workspace";
import { usePagedList } from "@/hooks/use-cursor-pagination";
import { useListSearchParams } from "@/hooks/use-list-search-params";
import { useIsMobile } from "@/hooks/use-mobile";
import { count, formatPercent, money } from "@/lib/format";
import { siteBasePath } from "@/lib/scope";
import { indexAccountsBySite, siteCollectionStatus } from "@/lib/site-collection";

type SiteOverviewRow = ListSiteOverviewResponse["data"][number];

const RANGE_OPTIONS = [
  { value: "7", label: "近 7 天" },
  { value: "30", label: "近 30 天" },
  { value: "90", label: "近 90 天" },
] as const;

const SORT_ITEMS = [
  { value: "amount", label: "按收款金额" },
  { value: "work_items", label: "按待处理数" },
  { value: "client_id", label: "按站点标识" },
] as const;

const STATUS_TABS = [
  { value: "all", label: "全部" },
  { value: "accepting", label: "未暂停" },
  { value: "paused", label: "已暂停" },
] as const;

const SITE_SETTING_LINKS = [
  { path: "settings", label: "基本信息" },
  { path: "settings/checkout", label: "收银台外观" },
  { path: "settings/integration", label: "接口接入" },
] as const;

type RangeDays = (typeof RANGE_OPTIONS)[number]["value"];
type StatusFilter = (typeof STATUS_TABS)[number]["value"];

const DEFAULT_PARAMS = { range: "30", status: "all", sort: "amount", view: "grid" } as const;
const EMPTY_ROWS: readonly SiteOverviewRow[] = [];

function pickOption<T extends string>(
  raw: unknown,
  options: readonly { readonly value: T }[],
): T | undefined {
  return options.find((opt) => opt.value === raw)?.value;
}

function describeSiteRow(
  row: SiteOverviewRow,
  accounts: readonly AlipayAccount[],
  totalAmountCents: number,
  showShare: boolean,
) {
  return {
    row,
    baseTo: siteBasePath(row.client_id),
    publicId: row.api_client_id ?? row.client_id,
    statusSpec: siteCollectionStatus(row.accepting_orders, accounts),
    amount: money(row.confirmed_amount_cents),
    share: showShare ? formatPercent(row.confirmed_amount_cents, totalAmountCents) : null,
    confirmed: count(row.confirmed_count),
    pending: count(row.pending_orders),
    notify: row.notifications_enabled ? "已开启" : "未开启",
  };
}

type SiteRowView = ReturnType<typeof describeSiteRow>;

function SiteIdCopy({ value, className }: { value: string; className?: string }) {
  return (
    <CopyText
      subtle
      value={value}
      truncate="middle"
      label="站点标识"
      className={cn("w-fit text-xs text-muted-foreground", className)}
    />
  );
}

function WorkItemsBadge({ item, compact, className }: {
  item: SiteRowView;
  compact?: boolean;
  className?: string;
}) {
  const { name, work_items } = item.row;
  if (work_items <= 0) {
    return compact ? <span className="text-xs text-muted-foreground tabular-nums">0</span> : null;
  }
  const label = count(work_items);
  return (
    <Badge
      variant="outline"
      title={compact ? undefined : `查看 ${name} 的 ${work_items} 条待处理事项`}
      className={cn("gap-1.5 text-xs tabular-nums hover:bg-muted", className)}
      render={
        <Link
          to={`${item.baseTo}/work-items`}
          onClick={compact ? (e) => e.stopPropagation() : undefined}
        />
      }
    >
      <span aria-hidden="true" className="size-1.5 rounded-full bg-warning-foreground" />
      {compact ? label : `待处理 ${label}`}
    </Badge>
  );
}

function buildSiteColumns(range: RangeDays): ColumnDef<SiteRowView>[] {
  return [
    {
      id: "site",
      header: "网站",
      className: "min-w-[160px]",
      cell: (item) => (
        <div className="flex w-0 min-w-full flex-col gap-0.5">
          <span className="truncate font-medium text-foreground">{item.row.name}</span>
          <SiteIdCopy value={item.publicId} />
        </div>
      ),
    },
    {
      id: "status",
      header: "状态",
      className: "w-[124px]",
      cell: (item) => <StatusPill spec={item.statusSpec} size="xs" />,
    },
    {
      id: "notify",
      header: "回调",
      className: "w-20",
      cell: (item) => (
        <span
          className={cn(
            "text-xs",
            item.row.notifications_enabled ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {item.notify}
        </span>
      ),
    },
    {
      id: "amount",
      header: `近 ${range} 天确认收款`,
      align: "right",
      className: "w-[176px]",
      cell: (item) => (
        <div className="flex items-baseline justify-end gap-2 tabular-nums">
          <span className="font-medium text-foreground">{item.amount}</span>
          {item.share && (
            <span className="w-8 text-xs text-muted-foreground">{item.share}</span>
          )}
        </div>
      ),
    },
    {
      id: "orders",
      header: "确认 / 待付",
      align: "right",
      className: "w-[96px]",
      cell: (item) => (
        <span className="text-xs text-muted-foreground tabular-nums">
          {item.confirmed} / {item.pending}
        </span>
      ),
    },
    {
      id: "work_items",
      header: "待处理",
      align: "right",
      className: "w-[76px]",
      cell: (item) => <WorkItemsBadge item={item} compact />,
    },
    {
      id: "actions",
      header: "",
      align: "right",
      className: "w-[72px]",
      cell: (item) => (
        <div className="inline-flex items-center justify-end" onClick={(e) => e.stopPropagation()}>
          <Button
            variant="ghost"
            size="xs"
            className="text-muted-foreground hover:text-foreground"
            render={<Link to={`${item.baseTo}/settings`} />}
            nativeButton={false}
          >
            设置
          </Button>
        </div>
      ),
    },
  ];
}

const SiteGridCard = memo(function SiteGridCard(item: SiteRowView & {
  single: boolean;
  onOpen: (to: string) => void;
}) {
  const { single, onOpen } = item;
  return (
    <Card
      onClick={(e) => {
        if (e.target instanceof Element && e.target.closest('a,button,[role="menuitem"]')) return;
        onOpen(item.baseTo);
      }}
      className="admin-card-interactive group/site flex cursor-pointer flex-col gap-0 overflow-hidden py-0 shadow-xs"
    >
      <div
        className={cn(
          "flex flex-col",
          single && "@2xl/main:flex-row @2xl/main:items-stretch",
        )}
      >
        <div
          className={cn(
            "flex flex-wrap items-start justify-between gap-x-2 gap-y-1 px-3 pt-3 pb-2 sm:gap-x-3 sm:px-5 sm:pt-5 sm:pb-3",
            single &&
              "@2xl/main:w-1/2 @2xl/main:border-r @2xl/main:border-border/70 @2xl/main:pb-5",
          )}
        >
          <div className="flex min-w-0 grow basis-28 flex-col gap-0.5">
            <h2
              title={item.row.name}
              className="min-w-0 truncate text-base font-semibold tracking-tight text-foreground"
            >
              <Link
                to={item.baseTo}
                className="inline-flex min-h-6 max-w-full items-center truncate rounded-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="truncate">{item.row.name}</span>
              </Link>
            </h2>
            <SiteIdCopy value={item.publicId} className="min-h-5 max-w-full sm:min-h-6" />
            {single && (
              <span className="pt-2 text-xs text-muted-foreground">回调{item.notify}</span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <StatusPill spec={item.statusSpec} size="xs" className="shrink-0" />
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="text-muted-foreground hover:text-foreground"
                    aria-label={`${item.row.name} 配置菜单`}
                  />
                }
              >
                <MoreHorizontalIcon aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-36">
                {SITE_SETTING_LINKS.map((link) => (
                  <DropdownMenuItem
                    key={link.path}
                    onClick={() => onOpen(`${item.baseTo}/${link.path}`)}
                  >
                    {link.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        <div
          className={cn(
            "flex flex-col gap-1.5 px-3 pb-3 sm:gap-3 sm:px-5 sm:pb-5",
            single && "@2xl/main:w-1/2 @2xl/main:justify-center @2xl/main:pt-5",
          )}
        >
          <div className="@container/metric flex flex-wrap items-end justify-between gap-x-3 gap-y-2">
            <div className="flex max-w-full flex-col gap-0.5">
              <span className="sr-only text-xs text-muted-foreground sm:not-sr-only">
                确认收款
              </span>
              <span className="text-xl leading-tight font-semibold sm:text-[min(1.5rem,14cqi)] tracking-tight text-foreground tabular-nums wrap-anywhere">
                {item.amount}
              </span>
            </div>
            <WorkItemsBadge item={item} className="shrink-0 transition-colors" />
          </div>

          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
            <span>
              确认 {item.confirmed} · 待付 {item.pending}
            </span>
            {item.share && (
              <span className="shrink-0 font-medium text-foreground">占比 {item.share}</span>
            )}
          </div>
        </div>
      </div>
    </Card>
  );
});

export function SitesPage() {
  const navigate = useNavigate();
  const { demoReadOnly, session } = useAuth();
  const { accounts } = useWorkspace();
  const isMobile = useIsMobile();
  const { searchParams, searchRef, patchParams, cancelPendingSearch } =
    useListSearchParams(DEFAULT_PARAMS);

  const range = pickOption(searchParams.get("range"), RANGE_OPTIONS) ?? DEFAULT_PARAMS.range;
  const statusTab = pickOption(searchParams.get("status"), STATUS_TABS) ?? DEFAULT_PARAMS.status;
  const sortBy = pickOption(searchParams.get("sort"), SORT_ITEMS) ?? DEFAULT_PARAMS.sort;
  const viewMode = searchParams.get("view") === "list" ? "list" : "grid";
  const q = searchParams.get("q") ?? "";
  const trimmedQ = q.trim();
  const rangeNum = Number(range) as 7 | 30 | 90;

  const paging = usePagedList(["sites-overview-page"], {
    range: rangeNum,
    sort_by: sortBy,
    limit: 50,
    ...(statusTab !== "all" ? { accepting_orders: statusTab === "accepting" } : {}),
    ...(trimmedQ ? { q: trimmedQ } : {}),
  });
  const query = useQuery({
    queryKey: paging.queryKey,
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => result(api.listSiteOverview({ query: paging.params, signal })),
  });

  const accessible = Boolean(session) && !isAccessLostError(query.error);
  const currentPage = accessible && !query.isPlaceholderData ? query.data : undefined;
  // Counts cover the whole catalog. Keep them across filters and page loads, never across a denial.
  const [cachedCounts, setCachedCounts] = useState<{
    total: number;
    accepting: number | undefined;
  } | null>(null);
  if (!accessible && cachedCounts) {
    setCachedCounts(null);
  } else if (
    currentPage?.total_sites !== undefined &&
    (cachedCounts?.total !== currentPage.total_sites ||
      cachedCounts.accepting !== currentPage.total_accepting_sites)
  ) {
    setCachedCounts({ total: currentPage.total_sites, accepting: currentPage.total_accepting_sites });
  }
  const displayCounts = accessible ? cachedCounts : null;
  const countsStale = Boolean(query.error && displayCounts);

  const rows = currentPage?.data ?? EMPTY_ROWS;
  const accountsBySite = useMemo(() => indexAccountsBySite(accounts), [accounts]);
  const pageAmount = rows.reduce((sum, row) => sum + row.confirmed_amount_cents, 0);
  const totalAmount = currentPage?.total_confirmed_amount_cents ?? pageAmount;
  const totalConfirmedCount = rows.reduce((sum, row) => sum + row.confirmed_count, 0);
  const totalWorkItems = rows.reduce((sum, row) => sum + row.work_items, 0);
  const totalSites = displayCounts?.total ?? rows.length;
  const nextCursor = currentPage?.page.next_cursor ?? null;
  const { hasPrev } = paging;
  const isRefetching = query.isFetching && !query.isPending;
  const dirty = q !== "" || sortBy !== "amount" || statusTab !== "all";
  const noSites = totalSites === 0 && !q && statusTab === "all";
  // A row sum represents the entire catalog only when no sites are filtered or paged out.
  const showSiteSummary = !hasPrev && !nextCursor && statusTab === "all" && !trimmedQ &&
    rows.length === totalSites && rows.length > 1 && totalAmount > 0;

  const tabCounts: Record<StatusFilter, number | undefined> = {
    all: displayCounts?.total,
    accepting: displayCounts?.accepting,
    paused:
      displayCounts && displayCounts.accepting !== undefined
        ? Math.max(0, displayCounts.total - displayCounts.accepting)
        : undefined,
  };
  const pagination =
    hasPrev || Boolean(nextCursor)
      ? {
          ...cursorPagination(paging, nextCursor, query.isFetching),
          countLabel: `${rows.length} 个网站`,
        }
      : undefined;

  const siteItems = useMemo(
    () =>
      rows.map((row) =>
        describeSiteRow(row, accountsBySite.get(row.client_id) ?? [], totalAmount, totalSites > 1),
      ),
    [rows, accountsBySite, totalAmount, totalSites],
  );
  const listColumns = useMemo(() => buildSiteColumns(range), [range]);

  const patchFilter = (updates: Record<string, string | undefined>) => {
    patchParams(updates);
    paging.reset();
  };
  const setRange = (next: RangeDays) => patchFilter({ range: next });
  const resetFilters = () => {
    cancelPendingSearch();
    patchFilter({ q: undefined, sort: undefined, status: undefined });
  };
  const isSingleCard = rows.length === 1;

  return (
    <PageShell width="xl">
      {/* Status pill tabs paired with range ToggleGroup & create action (no duplicate h1) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex max-w-full min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          <Tabs
            value={statusTab}
            onValueChange={(v) => {
              const next = pickOption(v, STATUS_TABS);
              if (next) patchFilter({ status: next });
            }}
            className="max-w-full min-w-0"
          >
            <TabsList
              className="flex-wrap gap-y-0.5 @max-[20rem]/main:*:data-[slot=tabs-trigger]:grow @max-[20rem]/main:*:data-[slot=tabs-trigger]:gap-1 @max-[20rem]/main:*:data-[slot=tabs-trigger]:px-1.5 @max-[20rem]/main:*:data-[slot=tabs-trigger]:text-xs"
            >
              {STATUS_TABS.map((tab) => {
                const tabCount = tabCounts[tab.value];
                return (
                  <TabsTrigger key={tab.value} value={tab.value} className="shrink-0">
                    {tab.label}
                    {tabCount !== undefined && tabCount > 0 && (
                      <Badge
                        variant="outline"
                        title={countsStale ? "刷新失败，暂显示上次计数" : undefined}
                        className={cn(
                          "h-4 min-w-4 rounded-full px-1 text-[11px] font-medium tabular-nums @min-[20rem]/main:ml-1.5",
                          statusTab === tab.value
                            ? "bg-background text-foreground"
                            : "border-transparent bg-muted text-muted-foreground",
                          countsStale && "opacity-65",
                        )}
                      >
                        {count(tabCount)}
                      </Badge>
                    )}
                  </TabsTrigger>
                );
              })}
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
            onChange={setRange}
          />
          <ToggleGroup
            value={[range]}
            onValueChange={(vals) => {
              const next = pickOption(vals[0], RANGE_OPTIONS);
              if (next) setRange(next);
            }}
            variant="outline"
            size="sm"
            spacing={0}
            aria-label="统计周期"
            className="max-w-full @max-[14rem]/main:hidden"
          >
            {RANGE_OPTIONS.map((opt) => (
              <ToggleGroupItem
                key={opt.value}
                value={opt.value}
                className="h-8 min-w-0 px-2 max-[18rem]:flex-1 max-[18rem]:px-1! text-xs sm:px-2.5 sm:text-sm"
              >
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
          searchRef={searchRef}
          onChange={(v) => patchFilter({ q: v })}
          placeholder={isMobile ? "搜索网站" : "搜索网站名称或站点标识…"}
          ariaLabel="搜索业务网站"
          className="min-w-[110px] flex-1 sm:min-w-0 sm:flex-none"
        />
        <ToolbarResetButton visible={dirty} onReset={resetFilters} />
        <div className="flex min-w-0 flex-wrap items-center gap-2 sm:ml-auto">
          <ToolbarSelect
            value={sortBy}
            onChange={(v) => patchFilter({ sort: v })}
            items={SORT_ITEMS}
            ariaLabel="排序方式"
          />
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="sm:hidden"
            aria-label={viewMode === "grid" ? "切换为列表视图" : "切换为卡片视图"}
            onClick={() => patchParams({ view: viewMode === "grid" ? "list" : "grid" })}
          >
            {viewMode === "grid" ? (
              <ListIcon aria-hidden="true" />
            ) : (
              <LayoutGridIcon aria-hidden="true" />
            )}
          </Button>
          <ToggleGroup
            value={[viewMode]}
            onValueChange={(vals) => {
              if (vals[0] === "grid" || vals[0] === "list") patchParams({ view: vals[0] });
            }}
            variant="outline"
            size="sm"
            spacing={0}
            aria-label="切换视图"
            className="hidden sm:inline-flex"
          >
            <ToggleGroupItem value="grid" aria-label="卡片视图" className="size-8 px-0">
              <LayoutGridIcon className="size-3.5" aria-hidden="true" />
            </ToggleGroupItem>
            <ToggleGroupItem value="list" aria-label="列表视图" className="size-8 px-0">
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
      ) : query.error && rows.length === 0 ? null : rows.length > 0 && viewMode === "list" ? (
        <DataTable
          rows={siteItems}
          columns={listColumns}
          getRowId={(item) => item.row.client_id}
          tableLabel="业务网站列表"
          fetching={isRefetching}
          onRowClick={(item) => void navigate(item.baseTo)}
          pagination={pagination}
          footerSummary={
            !showSiteSummary && <span className="tabular-nums">本页合计 {money(pageAmount)}</span>
          }
          renderMobileCard={(item) => (
            <div className="flex flex-col gap-1">
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <span className="min-w-0 grow basis-28 truncate font-medium text-foreground">
                  {item.row.name}
                </span>
                <StatusPill spec={item.statusSpec} size="xs" className="shrink-0" />
              </div>
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1 tabular-nums">
                <span className="text-base font-semibold text-foreground wrap-anywhere">
                  {item.amount}
                </span>
                <span className="text-xs text-muted-foreground">
                  确认 {item.confirmed}
                  {item.share ? ` · 占比 ${item.share}` : ""}
                </span>
              </div>
              <div
                className={cn(
                  "flex min-h-5 flex-wrap items-center gap-x-2 text-xs text-muted-foreground",
                  item.row.work_items > 0 && "pr-24",
                )}
              >
                <span>回调{item.notify}</span>
                <span>待付 {item.pending}</span>
              </div>
            </div>
          )}
          renderMobileActions={(item) => (
            <WorkItemsBadge
              item={item}
              className="absolute right-3 bottom-2.5 min-h-6 max-w-24 transition-colors"
            />
          )}
        />
      ) : (
        <div className="relative flex flex-col gap-4">
          {isRefetching && (
            <div
              aria-hidden="true"
              className="admin-progress-line pointer-events-none absolute inset-x-0 -top-2 z-10 h-[2px]"
            />
          )}
          {rows.length === 0 ? (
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
                    <Button type="button" size="sm" variant="outline" onClick={resetFilters}>
                      重置筛选
                    </Button>
                  </EmptyContent>
                ) : null}
              </Empty>
            </Card>
          ) : (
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
              {siteItems.map((item) => (
                <SiteGridCard
                  key={item.row.client_id}
                  {...item}
                  single={isSingleCard}
                  onOpen={navigate}
                />
              ))}
            </div>
          )}
          {pagination && (
            <div className="flex items-center justify-between px-1 text-xs text-muted-foreground">
              <span className="tabular-nums">
                第 {pagination.pageNumber} 页 ·{" "}
                {rows.length ? `当前 ${rows.length} 个网站` : "当前筛选 0 个网站"}
              </span>
              <PageButtons page={pagination} compact />
            </div>
          )}
        </div>
      )}
    </PageShell>
  );
}
