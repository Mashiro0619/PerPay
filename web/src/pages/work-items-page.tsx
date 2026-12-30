import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { shortcutBlocked, useWindowShortcut } from "@/hooks/use-window-shortcut";
import { RestoreButton, useWorkRows, WorkItemQueue } from "@/features/work-items/work-item-queue";
import { Link, useNavigate } from "react-router";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  EyeIcon,
  EyeOffIcon,
  InboxIcon,
  MoreHorizontalIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { cn } from "cn";
import {
  type AdminWorkItem,
  type AdminWorkItemTypeFilter,
} from "@/api/client";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { cursorPagination, ErrorPaginationBar } from "@/components/data-table";
import { useSiteFilter } from "@/components/list-controls";
import { DetailLinks, useDetailSelection, useRelatedDetails } from "@/components/detail-navigation";
import { DetailSheet } from "@/components/detail-sheet";
import { ErrorState } from "@/components/error-state";
import { MultiFacetedFilter } from "@/components/faceted-filter";
import { PageShell } from "@/components/page-header";
import {
  PageToolbar,
  TOOLBAR_CONTROL_CLS,
  ToolbarResetButton,
  ToolbarSearch,
  ToolbarSelect,
} from "@/components/page-toolbar";
import { SelectionBar } from "@/components/selection-bar";
import { CompactId } from "@/components/copy-text";
import { StatusPill } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useReminderActions } from "@/features/work-items/use-reminder-actions";
import { useAuth } from "@/context/auth";
import { useWorkspace } from "@/context/workspace";
import { NotificationDetailView } from "@/features/notifications/notification-detail-view";
import {
  ConflictDetailView,
  ExceptionDetailView,
} from "@/features/reconciliation/reconciliation-views";
import { useSitePage } from "@/components/record-list";
import { useListSearchParams } from "@/hooks/use-list-search-params";
import { useWideLayout } from "@/hooks/use-mobile";
import { useScrollFade } from "@/hooks/use-scroll-fade";
import { count, preciseDateTime } from "@/lib/format";
import { WORK_ITEM_TYPE_LABEL } from "@/lib/labels";
import { workItemDetailPath } from "@/lib/scope";
import { fetchWorkItems } from "@/lib/site-api";
import { serializeMultiSiteParam } from "@/lib/site-filter";

type WorkItemSortKey = "priority" | "actionable_at" | "created_at";

const TYPE_TABS = [
  { value: "ALL", label: "全部", countKey: "total" },
  { value: "FINANCIAL_EXCEPTION", label: "账务异常", countKey: "financial_exceptions" },
  { value: "LEDGER_CONFLICT", label: "账本冲突", countKey: "ledger_conflicts" },
  { value: "NOTIFICATION_FAILURE", label: "需关注的通知", countKey: "notification_failures" },
] as const satisfies ReadonlyArray<{ value: AdminWorkItemTypeFilter; label: string; countKey: string }>;
const SITE_TYPE_TABS = TYPE_TABS.filter((tab) => tab.value !== "LEDGER_CONFLICT");
const NO_ROWS: readonly AdminWorkItem[] = [];

const SORT_ITEMS: ReadonlyArray<{ value: WorkItemSortKey; label: string }> = [
  { value: "priority", label: "按优先级" },
  { value: "actionable_at", label: "按触发时间" },
  { value: "created_at", label: "按创建时间" },
];

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (
    target.closest(
      "input, textarea, select, [contenteditable='true'], [role='dialog'], [role='alertdialog'], [role='combobox'], [role='listbox'], [role='menu'], [data-slot='select-trigger']",
    )
  ) {
    return true;
  }
  return shortcutBlocked("all");
}

const WORK_ITEM_PARAM_DEFAULTS = {
  type: "ALL",
  visibility: "ACTIVE",
  sort: "priority",
} as const;

export function WorkItemsPage() {
  const navigate = useNavigate();
  const {
    searchParams,
    searchRef,
    flushSearch,
    patchParams: patchSearchParams,
    cancelPendingSearch,
  } = useListSearchParams(WORK_ITEM_PARAM_DEFAULTS);
  const { demoReadOnly } = useAuth();
  const { siteId, siteName, workItemsSummary, status } = useWorkspace();

  const visibility = searchParams.get("visibility") === "IGNORED" ? "IGNORED" : "ACTIVE";
  const ignoring = visibility === "ACTIVE";
  const { values: siteFilters, queryParam: siteFilterParam, options: siteOptions } = useSiteFilter(searchParams);
  const q = searchParams.get("q") ?? "";
  const keyword = q.trim();
  const sortBy = SORT_ITEMS.find(item => item.value === searchParams.get("sort"))?.value ?? "priority";
  const isSiteScoped = Boolean(siteId) || siteFilters.length > 0;
  const visibleTypeTabs = isSiteScoped ? SITE_TYPE_TABS : TYPE_TABS;
  const activeTab = visibleTypeTabs.find((tab) => tab.value === searchParams.get("type")) ?? TYPE_TABS[0];
  const typeFilter = activeTab.value;
  const counts = ignoring && !isSiteScoped ? workItemsSummary : null;

  const { paging, query } = useSitePage("work-items", siteId, {
    visibility,
    type: typeFilter,
    ...(keyword ? { q: keyword } : {}),
    ...(!siteId && siteFilterParam ? { api_client_id: siteFilterParam } : {}),
    sort_by: !ignoring && sortBy === "priority" ? "ignored_at" : sortBy,
    sort_order: "desc",
    limit: 50,
  }, fetchWorkItems);
  const tabScrollRef = useScrollFade<HTMLDivElement>(typeFilter);
  const { owner } = paging;
  const [splitKey, setSplitKey] = useState<string | null>(null);
  const [mobileSheetKey, setMobileSheetKey] = useDetailSelection();
  const relatedOpen = useRelatedDetails().length > 0;
  const position = useRef({ owner, split: 0, sheet: 0 });

  const [toolbar, isDesktopSplit] = useWideLayout();
  // Preserve the rail across layout changes, but never across an empty result.
  const railScroll = useRef(0);
  const restoreRail = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    node.scrollTop = railScroll.current;
    return () => { railScroll.current = node.scrollTop; };
  }, []);
  const queueRailRef = useRef<HTMLDivElement | null>(null);
  const inspectorBodyRef = useRef<HTMLDivElement | null>(null);
  const shouldScrollActiveRef = useRef(false);

  const patchParams = (updates: Record<string, string | undefined>) => {
    patchSearchParams(updates);
    paging.reset();
    position.current = { owner, split: 0, sheet: 0 };
    clearSelection();
  };

  const changeSites = (sites: string[]) =>
    patchParams({
      site: serializeMultiSiteParam(sites),
      type: sites.length > 0 && typeFilter === "LEDGER_CONFLICT" ? "ALL" : typeFilter,
    });

  const sortOptions = useMemo(
    () =>
      SORT_ITEMS.map((item) =>
        item.value === "priority" && !ignoring
          ? { value: item.value, label: "按忽略时间" }
          : item,
      ),
    [ignoring],
  );

  const rows = query.data?.data ?? NO_ROWS;
  const nextCursor = query.data?.page.next_cursor ?? null;
  const isPlaceholder = query.isPlaceholderData;
  const queue = useWorkRows(rows, ignoring, demoReadOnly, siteId, siteName);

  const {
    busyKey, locked, selected, selectedRows, selectableRows, canSelect, allSelected, someSelected,
    ignoreAllOpen, clearSelection, toggleAll, toggleOne, handleIgnore, handleRestore, handleRestoreSelected,
    confirmFilter, dismissConfirmation,
  } = useReminderActions({
    queue, page: JSON.stringify(paging.queryKey), siteId, siteFilters, typeFilter, keyword, ignoring,
    demoReadOnly, isPlaceholder, search: searchParams.toString(),
  });
  const busy = busyKey !== null;

  // The sheet owns the current item until its history entry is closed. Resolve
  // it once so a newly mounted inspector cannot replace it with the first row.
  const currentKey = mobileSheetKey ?? splitKey;
  const found = currentKey ? queue.findIndex(entry => entry.key === currentKey) : -1;
  const lastIndex = mobileSheetKey ? position.current.sheet : position.current.split;
  const fallback = currentKey && position.current.owner === owner ? lastIndex : 0;
  const activeIndex = found >= 0 ? found : Math.min(fallback, rows.length - 1);
  const active = queue[activeIndex];
  const resolvedKey = active?.key ?? null;
  const mobile = mobileSheetKey ? active ?? null : null;
  const split = isDesktopSplit && !mobileSheetKey ? active : null;
  const ready = !isPlaceholder && !query.isPending;

  useEffect(() => {
    if (position.current.owner !== owner) position.current = { owner, split: 0, sheet: 0 };
    if (!resolvedKey) railScroll.current = 0;
    if (!ready || relatedOpen) return;
    if (!resolvedKey) {
      setSplitKey(null);
      if (mobileSheetKey) setMobileSheetKey(null);
    } else if (isDesktopSplit) {
      position.current.split = activeIndex;
      if (mobileSheetKey || currentKey !== resolvedKey) {
        shouldScrollActiveRef.current = currentKey !== null;
        setSplitKey(resolvedKey);
        if (mobileSheetKey) setMobileSheetKey(null);
      }
    } else if (mobileSheetKey) {
      position.current.sheet = activeIndex;
      if (mobileSheetKey !== resolvedKey) setMobileSheetKey(resolvedKey);
    }
  }, [owner, ready, relatedOpen, isDesktopSplit, mobileSheetKey, currentKey, resolvedKey, activeIndex]);

  function selectAt(index: number, source: "row" | "step" = "step") {
    const entry = queue[index];
    if (isPlaceholder || !entry) return;
    if (source === "row") cancelPendingSearch();
    if (isDesktopSplit && (!mobileSheetKey || source === "row")) {
      if (source === "step") shouldScrollActiveRef.current = true;
      position.current.split = index;
      setSplitKey(entry.key);
    } else {
      position.current.sheet = index;
      setMobileSheetKey(entry.key);
    }
  }

  // Reset right inspector scroll & scroll active row into view on keyboard step or auto-advance.
  useEffect(() => {
    if (!isDesktopSplit || mobileSheetKey) return;
    if (inspectorBodyRef.current) inspectorBodyRef.current.scrollTop = 0;
    if (!splitKey || !shouldScrollActiveRef.current) return;
    shouldScrollActiveRef.current = false;
    const btn = queueRailRef.current?.querySelector<HTMLButtonElement>('button[aria-current="true"]');
    if (!btn) return;
    const scroller = btn.closest<HTMLElement>(".overflow-y-auto");
    if (scroller) {
      const br = btn.getBoundingClientRect();
      const sr = scroller.getBoundingClientRect();
      if (br.top < sr.top) {
        scroller.scrollTop += br.top - sr.top;
      } else if (br.bottom > sr.bottom) {
        scroller.scrollTop += br.bottom - sr.bottom;
      }
    }
    if (queueRailRef.current && queueRailRef.current.contains(document.activeElement)) {
      btn.focus({ preventScroll: true });
    }
  }, [splitKey, isDesktopSplit, mobileSheetKey]);

  const detailItem = mobile?.row ?? split?.row;
  const detailPath = detailItem && !isPlaceholder ? workItemDetailPath(detailItem, siteId) : undefined;

  const toggleReminder = ignoring ? handleIgnore : handleRestore;

  useWindowShortcut(!isPlaceholder && !relatedOpen, (event) => {
    if (!split || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const key = event.key.toLowerCase();
    if (!["j", "k", "i", "o", "x", "arrowdown", "arrowup"].includes(key) || isEditableElement(event.target)) return;
    const inInspector = event.target instanceof Node && inspectorBodyRef.current?.contains(event.target);
    if (key === "j" || (event.key === "ArrowDown" && !inInspector)) {
      if (activeIndex >= rows.length - 1) return;
      event.preventDefault();
      selectAt(activeIndex + 1);
    } else if (key === "k" || (event.key === "ArrowUp" && !inInspector)) {
      if (activeIndex <= 0) return;
      event.preventDefault();
      selectAt(activeIndex - 1);
    } else if (key === "x" && split.enabled) {
      event.preventDefault();
      toggleOne(split.key);
    } else if (key === "i" && !demoReadOnly && !split.row.ended) {
      event.preventDefault();
      void toggleReminder(split.row);
    } else if (key === "o") {
      event.preventDefault();
      void navigate(workItemDetailPath(split.row, siteId), { state: { from: "work-items" } });
    }
  });

  function renderDetailContent({ type, resource_id: id }: AdminWorkItem) {
    const props = { mode: "sheet" as const, hideReminderAction: true };
    if (type === "FINANCIAL_EXCEPTION") {
      return <ExceptionDetailView key={id} exceptionId={id} siteId={siteId} {...props} />;
    }
    if (type === "LEDGER_CONFLICT") {
      return <ConflictDetailView key={id} conflictId={id} {...props} />;
    }
    return <NotificationDetailView key={id} deliveryId={id} siteId={siteId} {...props} />;
  }

  const ignoreAllScopeParts = [
    siteId
      ? `网站「${siteName(siteId)}」`
      : siteFilters.length === 1
        ? `网站「${siteName(siteFilters[0])}」`
        : siteFilters.length > 1
          ? `网站「${siteName(siteFilters[0])}」等 ${siteFilters.length} 个网站`
          : "全部网站",
    `分类「${activeTab.label}」`,
    ...(keyword ? [`关键词「${keyword}」`] : []),
  ];
  const ignoreAllEstimate = keyword ? null : counts?.[activeTab.countKey] ?? null;

  const dirty = (!siteId && siteFilters.length > 0) || q !== "";
  const showSiteFilter = !siteId && (siteOptions.length > 1 || siteFilters.length > 0);
  const mobileMenuCount = (!siteId ? siteFilters.length : 0) + (sortBy !== "priority" ? 1 : 0);
  const pagination = cursorPagination(paging, isPlaceholder ? null : nextCursor, query.isFetching, () => {
    clearSelection();
    if (isDesktopSplit || !rows.length) setSplitKey(null);
  });
  const { hasPrev, hasNext } = pagination;
  const ActionIcon = busy ? Spinner : ignoring ? EyeOffIcon : EyeIcon;

  const pageControls = (hasPrev || hasNext) && (
    <div className={cn(
      "flex items-center justify-between text-xs text-muted-foreground",
      isDesktopSplit ? "border-t border-border/70 px-3 py-2" : "px-1 pt-1",
    )}>
      <span className="tabular-nums">第 {paging.pageIndex} 页</span>
      <div className={isDesktopSplit ? "flex items-center gap-1" : "flex items-center gap-1.5"}>
        <Button
          type="button"
          variant={isDesktopSplit ? "ghost" : "outline"}
          size={isDesktopSplit ? "icon-xs" : "sm"}
          aria-label={isDesktopSplit ? "上一页" : undefined}
          disabled={!hasPrev || query.isFetching}
          onClick={pagination.onPrev}
        >
          <ChevronLeftIcon data-icon={isDesktopSplit ? undefined : "inline-start"} aria-hidden="true" />
          {!isDesktopSplit && "上一页"}
        </Button>
        <Button
          type="button"
          variant={isDesktopSplit ? "ghost" : "outline"}
          size={isDesktopSplit ? "icon-xs" : "sm"}
          aria-label={isDesktopSplit ? "下一页" : undefined}
          disabled={!hasNext || query.isFetching}
          onClick={pagination.onNext}
        >
          {!isDesktopSplit && "下一页"}
          <ChevronRightIcon data-icon={isDesktopSplit ? undefined : "inline-end"} aria-hidden="true" />
        </Button>
      </div>
    </div>
  );

  const pageSelection = (
    <Checkbox
      checked={allSelected}
      indeterminate={someSelected}
      disabled={busy || query.isPending || isPlaceholder || !rows.length}
      onCheckedChange={toggleAll}
      aria-label="全选当前页"
    />
  );

  const reminders = (
    <WorkItemQueue
      queue={queue}
      loading={query.isPending}
      selected={selected}
      activeKey={resolvedKey}
      busyKey={busyKey}
      locked={locked}
      isDesktopSplit={isDesktopSplit}
      isPlaceholder={isPlaceholder}
      canSelect={canSelect}
      ignoring={ignoring}
      actions={{ selectAt, toggleOne, restore: handleRestore }}
    />
  );

  return (
    <PageShell width="xl">
      {/* Type pill tabs paired with visibility toggle & ignore-all action */}
      <div ref={toolbar} className="flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center md:justify-between @4xl/main:[--wide-layout:wide]">
        <Tabs
          value={typeFilter}
          onValueChange={(next) => patchParams({ type: String(next) })}
          className="max-w-full min-w-0"
        >
          <TabsList
            ref={tabScrollRef}
            className={cn(
              "admin-scroll-fade sm:flex-nowrap sm:overflow-x-auto **:data-[slot=badge]:h-5 **:data-[slot=badge]:min-w-5 **:data-[slot=badge]:rounded-full **:data-[slot=badge]:px-1.5",
              visibleTypeTabs.length === 3
                ? "max-sm:flex max-sm:w-full max-sm:flex-wrap"
                : "max-sm:grid max-sm:w-full max-sm:grid-cols-1 max-sm:@min-[17rem]/main:grid-cols-2",
            )}
          >
            {visibleTypeTabs.map((t) => {
              const badgeCount = counts?.[t.countKey] ?? null;
              return (
                <TabsTrigger
                  key={t.value}
                  value={t.value}
                  className={cn(
                    "shrink-0 gap-1 px-1.5 text-xs sm:gap-1.5 sm:px-3 sm:text-sm",
                    visibleTypeTabs.length === 3 && "max-sm:flex-auto",
                  )}
                >
                  <span>{t.label}</span>
                  {badgeCount !== null && badgeCount > 0 && (
                    <Badge
                      variant="outline"
                      className="bg-background text-xs text-foreground tabular-nums"
                    >
                      {badgeCount > 99 ? "99+" : count(badgeCount)}
                    </Badge>
                  )}
                </TabsTrigger>
              );
            })}
          </TabsList>
        </Tabs>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 md:ml-auto md:justify-end">
          <ToggleGroup
            value={[visibility]}
            onValueChange={(vals) => {
              const next = vals[0];
              if (next === "ACTIVE" || next === "IGNORED") {
                patchParams({ visibility: next });
              }
            }}
            variant="outline"
            size="sm"
            spacing={0}
            aria-label="切换待处理与已忽略"
          >
            <ToggleGroupItem value="ACTIVE" className="h-8 px-3 @max-[15rem]/main:px-1! @max-[15rem]/main:text-xs">
              待处理
            </ToggleGroupItem>
            <ToggleGroupItem value="IGNORED" className="h-8 px-3 @max-[15rem]/main:px-1! @max-[15rem]/main:text-xs">
              已忽略
            </ToggleGroupItem>
          </ToggleGroup>
          {!demoReadOnly && (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    className={cn(TOOLBAR_CONTROL_CLS, "ml-auto shrink-0")}
                    disabled={locked || !ignoring || !rows.length}
                    aria-label="待处理批量操作"
                  />
                }
              >
                <MoreHorizontalIcon aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuGroup>
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() => confirmFilter(flushSearch())}
                  >
                    <EyeOffIcon aria-hidden="true" />
                    忽略当前筛选的全部提醒
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>

      <PageToolbar>
        <div className="flex w-full min-w-0 items-center gap-2 sm:contents">
          <ToolbarSearch
            searchRef={searchRef}
            value={q}
            onChange={(v) => patchParams({ q: v || undefined })}
            placeholder="搜索单号、流水或错误…"
            ariaLabel="搜索待处理事项"
            className="min-w-0 flex-1 sm:flex-none"
          />
          <Popover>
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  variant="outline"
                  size={mobileMenuCount > 0 ? "default" : "icon-sm"}
                  aria-label={showSiteFilter ? "筛选与排序" : "排序方式"}
                  className={cn(
                    TOOLBAR_CONTROL_CLS,
                    "shrink-0 bg-background sm:hidden",
                    mobileMenuCount > 0
                      ? "gap-1.5 border-foreground/40 bg-accent/50 px-2.5 text-xs font-normal"
                      : "w-9",
                  )}
                />
              }
            >
              <SlidersHorizontalIcon className="size-4 text-muted-foreground" aria-hidden="true" />
              {mobileMenuCount > 0 && (
                <Badge
                  variant="secondary"
                  className="h-4.5 min-w-4.5 rounded-sm px-1 font-mono text-[11px] tabular-nums"
                >
                  {mobileMenuCount}
                </Badge>
              )}
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72 p-3.5">
              <FieldGroup className="gap-3">
                {showSiteFilter && (
                  <Field>
                    <FieldLabel className="text-xs">网站</FieldLabel>
                    <MultiFacetedFilter
                      variant="field"
                      label="网站"
                      placeholder="全部网站"
                      ariaLabel="按网站筛选"
                      values={siteFilters}
                      options={siteOptions}
                      onChange={changeSites}
                    />
                  </Field>
                )}
                <Field>
                  <FieldLabel className="text-xs">排序方式</FieldLabel>
                  <ToolbarSelect
                    value={sortBy}
                    onChange={(v) => patchParams({ sort: v })}
                    items={sortOptions}
                    ariaLabel="排序方式"
                    className="w-full"
                  />
                </Field>
              </FieldGroup>
            </PopoverContent>
          </Popover>
        </div>
        {!siteId && (
          <div className="hidden sm:contents">
            <MultiFacetedFilter
              label="网站"
              values={siteFilters}
              options={siteOptions}
              hideIfSingle
              onChange={changeSites}
            />
          </div>
        )}
        <ToolbarResetButton
          visible={dirty}
          onReset={() => {
            cancelPendingSearch();
            patchParams({ site: undefined, q: undefined });
          }}
        />
        <div className="hidden sm:contents">
          <ToolbarSelect
            value={sortBy}
            onChange={(v) => patchParams({ sort: v })}
            items={sortOptions}
            ariaLabel="排序方式"
            align="end"
            className="ml-auto"
          />
        </div>
      </PageToolbar>

      {isPlaceholder && <p role="status" className="text-sm text-muted-foreground">正在筛选，暂时显示上次结果。</p>}
      {rows.length > 0 && !isPlaceholder && (
        !ignoring ? (
          <p className="text-xs text-muted-foreground">已结束的提醒无法恢复。</p>
        ) : typeFilter === "NOTIFICATION_FAILURE" && (
          <p className="text-xs text-muted-foreground">仅显示最近一次投递失败或等待重试的通知。</p>
        )
      )}
      {query.error && (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      )}

      {query.error && rows.length === 0 ? (
        <ErrorPaginationBar {...pagination} />
      ) : (
        <>
          {!query.isPending && rows.length === 0 ? (
            <div className="flex min-h-[320px] flex-col items-center justify-center gap-2 rounded-lg border bg-card px-6 py-16 text-center">
              <span className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                <InboxIcon className="size-5" aria-hidden="true" />
              </span>
              <h2 className="mt-1 text-sm font-semibold text-foreground">
                {hasPrev
                  ? "当前页已无记录"
                  : dirty || typeFilter !== "ALL"
                    ? ignoring
                      ? "没有匹配的待处理事项"
                      : "没有匹配的已忽略事项"
                    : ignoring
                      ? "暂无待处理提醒"
                      : "暂无已忽略的提醒"}
              </h2>
              {ignoring && !hasPrev && !dirty && typeFilter === "ALL" && (
                <>
                  <p className="text-xs text-muted-foreground">已忽略的提醒可能仍需处理。</p>
                  {!siteId && status?.ledger.last_success_at && (
                    <p className="text-xs text-muted-foreground">最近成功同步 {preciseDateTime(status.ledger.last_success_at)}</p>
                  )}
                  <div className="flex flex-wrap justify-center gap-2">
                    <Button type="button" variant="outline" size="sm" onClick={() => patchParams({ visibility: "IGNORED" })}>
                      查看已忽略
                    </Button>
                    <Button variant="outline" size="sm" render={<Link to="/accounts" />}>查看收款账号</Button>
                  </div>
                </>
              )}
              {hasPrev ? (
                <div className="mt-2 flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={pagination.onPrev}
                  >
                    <ChevronLeftIcon data-icon="inline-start" aria-hidden="true" />
                    返回上一页
                  </Button>
                  {paging.pageIndex > 2 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={pagination.onFirst}
                    >
                      回到第一页
                    </Button>
                  )}
                </div>
              ) : dirty || typeFilter !== "ALL" ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  onClick={() => {
                    cancelPendingSearch();
                    patchParams({ type: undefined, site: undefined, q: undefined });
                  }}
                >
                  重置筛选
                </Button>
              ) : null}
            </div>
          ) : isDesktopSplit ? (
            <div key="split" className="relative grid min-h-[460px] grid-cols-[336px_minmax(0,1fr)] overflow-hidden rounded-lg border bg-card @5xl/main:grid-cols-[372px_minmax(0,1fr)]">
              {query.isFetching && !query.isPending && (
                <div
                  aria-hidden="true"
                  className="admin-progress-line pointer-events-none absolute inset-x-0 top-0 z-10 h-[2px]"
                />
              )}

              {/* Left queue rail */}
              <div
                ref={queueRailRef}
                className="flex min-w-0 flex-col border-r border-border/75 bg-muted/15"
              >
                <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3 text-xs text-muted-foreground">
                  {canSelect ? (
                    <label className="inline-flex cursor-pointer items-center gap-2 select-none">
                      {pageSelection}
                      <span className="tabular-nums">
                        {selectedRows.length > 0
                          ? `已选 ${selectedRows.length} 项`
                          : `当前 ${rows.length} 条`}
                      </span>
                    </label>
                  ) : (
                    <span className="tabular-nums">当前 {rows.length} 条</span>
                  )}
                </div>

                <div ref={restoreRail} className="work-items-scroll max-h-[calc(100dvh-16rem)] min-h-[420px] flex-1 divide-y divide-border/70 overflow-y-auto">
                  {reminders}
                </div>
                {pageControls}
              </div>

              {/* Right live inspector pane (`@container` enables side-by-side Order ⇄ Ledger cards!) */}
              <div className="@container flex min-w-0 flex-col bg-card">
                {split ? (
                  <>
                    <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/70 px-4">
                      <div className="flex min-w-0 items-center gap-2">
                        <StatusPill
                          label={WORK_ITEM_TYPE_LABEL[split.row.type] ?? split.row.type}
                          tone={split.summary.tone}
                          size="xs"
                        />
                        <CompactId value={split.refText} className="text-xs text-muted-foreground" />
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {activeIndex >= 0 && (
                          <span className="mr-1 text-xs text-muted-foreground tabular-nums">
                            {activeIndex + 1} / {rows.length}
                          </span>
                        )}
                        {[
                          { label: "上一条", key: "K", Icon: ChevronUpIcon, index: activeIndex - 1 },
                          { label: "下一条", key: "J", Icon: ChevronDownIcon, index: activeIndex + 1 },
                        ].map(({ label, key, Icon, index }) => (
                          <Tooltip key={key}>
                            <TooltipTrigger
                              render={
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-xs"
                                  aria-label={label}
                                  disabled={isPlaceholder || !rows[index]}
                                  onClick={() => selectAt(index)}
                                />
                              }
                            >
                              <Icon aria-hidden="true" />
                            </TooltipTrigger>
                            <TooltipContent className="inline-flex items-center gap-1.5">
                              <span>{label}</span>
                              <Kbd>{key}</Kbd>
                            </TooltipContent>
                          </Tooltip>
                        ))}
                        {!demoReadOnly && ignoring && !split.row.ended && (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  disabled={locked}
                                  onClick={() => void handleIgnore(split.row)}
                                  className="text-muted-foreground hover:text-foreground"
                                />
                              }
                            >
                              {busyKey === split.key ? (
                                <Spinner data-icon="inline-start" aria-hidden="true" />
                              ) : (
                                <EyeOffIcon data-icon="inline-start" aria-hidden="true" />
                              )}
                              忽略提醒
                            </TooltipTrigger>
                            <TooltipContent className="inline-flex items-center gap-1.5">
                              <span>忽略提醒并切下一条</span>
                              <Kbd>I</Kbd>
                            </TooltipContent>
                          </Tooltip>
                        )}
                        {!demoReadOnly && !ignoring && !split.row.ended && (
                    <RestoreButton locked={locked} pending={busyKey === split.key} onRestore={() => void handleRestore(split.row)} />
                  )}
                        {!isPlaceholder && (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <Button
                                  variant="ghost"
                                  size="icon-xs"
                                  aria-label="在独立页面打开"
                                  className="text-muted-foreground hover:text-foreground"
                                  render={
                                    <Link
                                      to={workItemDetailPath(split.row, siteId)}
                                      state={{ from: "work-items" }}
                                    />
                                  }
                                  nativeButton={false}
                                />
                              }
                            >
                              <ArrowUpRightIcon aria-hidden="true" />
                            </TooltipTrigger>
                            <TooltipContent className="inline-flex items-center gap-1.5">
                              <span>在独立页面打开</span>
                              <Kbd>O</Kbd>
                            </TooltipContent>
                          </Tooltip>
                        )}
                      </div>
                    </div>
                    <div
                      ref={inspectorBodyRef}
                      className="work-items-scroll max-h-[calc(100dvh-16rem)] flex-1 overflow-y-auto p-5"
                    >
                      {isPlaceholder ? (
                        <div className="flex flex-1 items-center justify-center py-12 text-muted-foreground">
                          <Spinner aria-hidden="true" />
                        </div>
                      ) : (
                        <DetailLinks.Provider value={{ root: detailPath, depth: 0 }}>
                          {renderDetailContent(split.row)}
                        </DetailLinks.Provider>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="flex flex-1 flex-col items-center justify-center p-8 text-center text-muted-foreground">
                    {(query.isPending || isPlaceholder) && <Spinner aria-hidden="true" />}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div key="stack" className="flex flex-col divide-y overflow-hidden rounded-lg border bg-card">
              {!query.isPending && canSelect && rows.length > 0 && (
                <div className="flex items-center justify-between gap-2 bg-muted/30 px-2.5 text-xs text-muted-foreground">
                  <label className="inline-flex cursor-pointer items-center gap-2 py-2 select-none">
                    {pageSelection}
                    <span className="tabular-nums">全选当前页（{selectableRows.length}）</span>
                  </label>
                  {selectedRows.length > 0 && (
                    <span className="font-medium text-foreground tabular-nums">
                      已选 {selectedRows.length} 项
                    </span>
                  )}
                </div>
              )}
              {reminders}
              {pageControls}
            </div>
          )}
        </>
      )}

      <SelectionBar
        count={canSelect && !isPlaceholder ? selectedRows.length : 0}
        onClear={clearSelection}
        disabled={locked}
      >
        <Button
          type="button"
          size="sm"
          disabled={locked || selectedRows.length === 0}
          onClick={() => void (ignoring ? handleIgnore("selected") : handleRestoreSelected())}
        >
          <ActionIcon data-icon="inline-start" aria-hidden="true" />
          {ignoring ? "忽略已选" : "恢复已选"}
        </Button>
      </SelectionBar>

      <ConfirmDialog
        open={ignoreAllOpen}
        onOpenChange={open => { if (!open) dismissConfirmation(); }}
        title="忽略当前筛选的全部提醒"
        description={`${ignoreAllScopeParts.join(" · ")}${ignoreAllEstimate !== null ? `（共约 ${count(ignoreAllEstimate)} 条）` : `（本页 ${rows.length} 条${hasNext ? "，其他页也会忽略" : ""}）`}。只隐藏提醒，不改变订单、流水或异常状态，也不会停止重试。未结束的提醒可在「已忽略」中恢复。`}
        confirmLabel="确认全部忽略"
        destructive
        pending={busyKey === "batch-all"}
        onConfirm={() => handleIgnore("all")}
      />

      {/* Mobile item or a related record opened from the desktop inspector */}
      <DetailSheet
        open={mobile !== null && !isPlaceholder}
        onOpenChange={(open) => !open && setMobileSheetKey(null)}
        activeTriggerKey={isDesktopSplit ? resolvedKey : null}
        scrollResetKey={mobileSheetKey}
        title={mobile?.row.type === "LEDGER_CONFLICT" ? "账本冲突" : active?.summary.title ?? "待处理"}
        description={mobile && mobile.row.type !== "LEDGER_CONFLICT" ? mobile.refText : undefined}
        position={
          mobile ? { current: activeIndex + 1, total: rows.length } : null
        }
        fullPageTo={detailPath}
        fullPageState={{ from: "work-items" }}
        hasPrev={!!mobile && !isPlaceholder && activeIndex > 0}
        hasNext={!!mobile && !isPlaceholder && activeIndex < rows.length - 1}
        onPrev={() => selectAt(activeIndex - 1)}
        onNext={() => mobile && selectAt(activeIndex + 1)}
        footer={
          !demoReadOnly && mobile && !mobile.row.ended ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={locked}
              onClick={() => void toggleReminder(mobile.row)}
            >
              <ActionIcon data-icon="inline-start" aria-hidden="true" />
              {ignoring ? "忽略提醒" : "恢复提醒"}
            </Button>
          ) : undefined
        }
      >
        {mobile && !isPlaceholder && renderDetailContent(mobile.row)}
      </DetailSheet>
    </PageShell>
  );
}
