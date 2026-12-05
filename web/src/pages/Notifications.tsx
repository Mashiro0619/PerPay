import { useEffect, useMemo, useState } from "react";
import {
  ChevronRight,
  Info,
  RefreshCw,
  RotateCcw,
  Send,
  X,
} from "lucide-react";
import { useSearchParams } from "react-router";
import { api, result, type WebhookDeliverySummary } from "@/api/client";
import {
  notificationsQuery,
  notificationStatus,
} from "@/api/workspace-queries";
import { useOptionalSystemStatus } from "@/features/system-status";
import { useCursor } from "@/lib/cursor";
import { notificationErrorName } from "@/lib/detail-summary";
import { dateTime, money, preciseDateTime } from "@/lib/format";
import { label } from "@/lib/labels";
import { DELIVERY_SORT_FIELDS, useListQuery } from "@/lib/list-query";
import { useListReturnRestoration } from "@/lib/list-return";
import { siteChoiceLabel } from "@/lib/site-choice-label";
import { cn } from "@/lib/utils";
import { useQuery } from "@/lib/workspace-query";
import { Link, useNavigate } from "@/navigation";
import { useWorkspace } from "@/workspace";
import { DateRangeFilter } from "@/components/admin/date-range-filter";
import { SiteHoverLink } from "@/components/admin/entity-hover-cards";
import { FacetedFilter } from "@/components/admin/faceted-filter";
import {
  MobileHeaderActions,
  useMobileBatchBarMode,
} from "@/components/admin/mobile-chrome-context";
import {
  ActiveFilterChipsStrip,
  type ActiveFilterChip,
} from "@/components/admin/mobile-filter-controls";
import { MobileFilterSheet, useCompactViewport } from "@/components/admin/mobile-filter-sheet";
import {
  SwipeActionButton,
  SwipeActionRow,
  SwipeRowGroup,
} from "@/components/admin/swipe-action-row";
import {
  CopyableText,
  PageHeader,
  PageRefreshButton,
  PageShell,
  shouldIgnoreRowClick,
} from "@/components/admin/page-shell";
import { TableSearchBar } from "@/components/admin/search-bar";
import { DeliveryStatusPill } from "@/components/admin/status-pill";
import { CursorPagination } from "@/components/cursor-pagination";
import {
  summaryBatchKind,
  summaryDeliveryState,
  useBatchNotificationActions,
  useQuickRetryDelivery,
  useSummaryRedelivery,
} from "@/components/detail/NotificationEvidence";
import { ErrorNotice } from "@/components/request-state";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

const WEBHOOK_TABS = [
  { id: "ALL", label: "全部投递", status: "" },
  { id: "PENDING", label: "待发送", status: "PENDING" },
  { id: "RETRY_WAIT", label: "等待重试", status: "RETRY_WAIT" },
  { id: "DEAD_LETTER", label: "死信失败", status: "DEAD_LETTER" },
  { id: "LEASED", label: "投递中", status: "LEASED" },
  { id: "ACKNOWLEDGED", label: "已送达", status: "ACKNOWLEDGED" },
] as const;

function WebhookEventBadge({ eventType }: { eventType: string }) {
  const normalized = eventType.toLowerCase();
  const isDisputed = normalized.includes("dispute") || normalized.includes("revok");
  const isConfirmed = normalized.includes("confirm");
  return (
    <Badge
      variant="outline"
      className={cn(
        "h-4 shrink-0 px-1.5 py-0 text-[10px] font-medium whitespace-nowrap",
        isDisputed
          ? "border-destructive/30 bg-destructive/10 text-red-800 dark:border-destructive/40 dark:bg-destructive/15 dark:text-red-300"
          : isConfirmed
            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:border-emerald-400/30 dark:bg-emerald-400/12 dark:text-emerald-300"
            : "border-border bg-secondary text-secondary-foreground",
      )}
    >
      {label(eventType)}
    </Badge>
  );
}

function formatEndpointPreview(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const suffix = parsed.pathname === "/" ? "" : parsed.pathname;
    return `${parsed.host}${suffix}`;
  } catch {
    return rawUrl;
  }
}

function HttpStatusBadge({ status, acknowledged }: { status: number; acknowledged: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex h-4 shrink-0 items-center rounded border px-1 font-mono text-[10px] font-medium tabular-nums whitespace-nowrap",
        acknowledged
          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:border-emerald-400/30 dark:bg-emerald-400/12 dark:text-emerald-300"
          : "border-destructive/30 bg-destructive/10 text-red-800 dark:border-destructive/40 dark:bg-destructive/15 dark:text-red-300",
      )}
    >
      HTTP {status}
    </span>
  );
}

export default function Notifications() {
  const { clientId, site } = useWorkspace();
  const compactViewport = useCompactViewport();
  const sharedStatus = useOptionalSystemStatus();
  const siteNotificationsDisabled = Boolean(
    clientId && site?.data?.data.configuration.notifications_enabled === false,
  );
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  const status = notificationStatus(search);
  const filterSiteId = !clientId ? search.get("site")?.trim() || undefined : undefined;
  const pagination = useCursor();
  const control = useListQuery(DELIVERY_SORT_FIELDS, "created_at", "desc", true);

  const sitesQuery = useQuery({
    queryKey: ["sites", "filter-options"],
    enabled: !clientId,
    staleTime: 60_000,
    queryFn: ({ signal }) => result(api.listSites({ query: { limit: 100 }, signal })),
  });
  const siteOptions = useMemo(() => {
    const items = sitesQuery.data?.data ?? [];
    return [
      { value: "", label: "全部网站" },
      ...items.map((entry) => ({
        value: entry.client_id,
        label: siteChoiceLabel(entry, items),
        hint: entry.configuration.accepting_orders ? undefined : "已暂停",
      })),
    ];
  }, [sitesQuery.data?.data]);

  const [keywordDraft, setKeywordDraft] = useState(control.query.q);
  useEffect(() => {
    setKeywordDraft(control.query.q);
  }, [control.query.q]);

  const query = useQuery({
    ...notificationsQuery(clientId, control, pagination.cursor, status, filterSiteId),
    refetchInterval: (q) => {
      const items = q.state.data?.data ?? [];
      return items.some((item) => item.status === "LEASED") ? 1_500 : false;
    },
  });

  const quickRetry = useQuickRetryDelivery();
  const summaryRedelivery = useSummaryRedelivery();
  const [selectedMap, setSelectedMap] = useState<
    Map<string, WebhookDeliverySummary>
  >(() => new Map());
  const batchActions = useBatchNotificationActions(() => setSelectedMap(new Map()));

  const rows = query.data?.data ?? [];
  const hasLeasedRows = rows.some((item) => item.status === "LEASED");
  const selectableRows = useMemo(
    () => rows.filter((item) => summaryBatchKind(item) !== null),
    [rows],
  );
  const selectedItems = useMemo(
    () => Array.from(selectedMap.values()),
    [selectedMap],
  );
  const selectedRetryable = useMemo(
    () => selectedItems.filter((i) => summaryBatchKind(i) === "retry"),
    [selectedItems],
  );
  const selectedResendable = useMemo(
    () => selectedItems.filter((i) => summaryBatchKind(i) === "redeliver"),
    [selectedItems],
  );

  useEffect(() => {
    setSelectedMap(new Map());
  }, [clientId, filterSiteId, status, pagination.pageKey, control.query.q, control.query.createdFrom, control.query.createdTo]);

  useEffect(() => {
    setSelectedMap((prev) => {
      if (prev.size === 0) return prev;
      const selectableById = new Map(selectableRows.map((row) => [row.delivery_id, row]));
      let changed = false;
      const next = new Map<string, WebhookDeliverySummary>();
      for (const [id, existing] of prev) {
        const fresh = selectableById.get(id);
        if (!fresh) {
          changed = true;
        } else {
          if (fresh !== existing) changed = true;
          next.set(id, fresh);
        }
      }
      return changed ? next : prev;
    });
  }, [selectableRows]);

  function handleTabChange(tabId: string) {
    const found = WEBHOOK_TABS.find((t) => t.id === tabId);
    if (!found) return;
    const next = new URLSearchParams(search);
    if (found.status) next.set("status", found.status);
    else next.delete("status");
    next.delete("cursor");
    next.delete("page");
    setSearch(next, { replace: true });
  }

  const activeTab =
    WEBHOOK_TABS.find((t) => t.status === (status ?? ""))?.id ?? "CUSTOM";
  const allSelectableChecked =
    selectableRows.length > 0 &&
    selectableRows.every((r) => selectedMap.has(r.delivery_id));
  const someSelected = selectedMap.size > 0;
  const headerIndeterminate =
    someSelected && (!allSelectableChecked || selectableRows.length < rows.length);
  const headerChecked =
    allSelectableChecked && selectableRows.length === rows.length;

  const hasFacetFilters = Boolean(
    filterSiteId || control.query.q || control.query.createdFrom || control.query.createdTo,
  );
  const hasFilters = Boolean(status || hasFacetFilters);
  const webhookCounts =
    !clientId && !hasFacetFilters && !sharedStatus?.checking && !sharedStatus?.unavailable
      ? sharedStatus?.status.data?.data.webhook
      : undefined;
  const tabBadgeCount = (tabId: string): number => {
    if (!webhookCounts) return 0;
    if (tabId === "DEAD_LETTER") return webhookCounts.dead_letters ?? 0;
    if (tabId === "PENDING") return webhookCounts.pending_deliveries ?? 0;
    return 0;
  };
  const showFloatingBatchBar = selectedItems.length > 0;
  useMobileBatchBarMode(showFloatingBatchBar);
  const { recordAttrs, rememberBeforeLeave, clearRecent } = useListReturnRestoration({
    ready: Boolean(query.data) && !query.isPlaceholderData,
  });

  const activeChips: ActiveFilterChip[] = [];
  if (!clientId && filterSiteId) {
    const sLabel = siteOptions.find((o) => o.value === filterSiteId)?.label ?? filterSiteId;
    activeChips.push({
      key: "site",
      label: `网站：${sLabel}`,
      onRemove: () => control.update({ site: null }),
    });
  }
  if (control.query.createdFrom || control.query.createdTo) {
    activeChips.push({
      key: "date",
      label: `日期：${control.query.createdFrom ?? "不限"} ~ ${control.query.createdTo ?? "不限"}`,
      onRemove: () => control.update({ created_from: null, created_to: null }),
    });
  }

  return (
    <PageShell width="xl" className={cn(showFloatingBatchBar && "pb-24 md:pb-20")}>
      <MobileHeaderActions>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="刷新回调记录"
          title="刷新"
          disabled={query.isFetching}
          onClick={() => {
            clearRecent();
            void query.refetch();
          }}
        >
          <RefreshCw
            aria-hidden="true"
            className={cn(query.isFetching && "animate-spin")}
          />
        </Button>
      </MobileHeaderActions>
      {!clientId && (
        <PageHeader
          title="回调通知监控"
          description="实时追踪向商户网站推送的 Webhook 事件投递状态、HTTP 状态码、回调地址与重试队列。"
          hideActionsOnMobile
          actions={
            <PageRefreshButton
              busy={query.isFetching}
              onClick={() => {
                clearRecent();
                void query.refetch();
              }}
            />
          }
        />
      )}

      {siteNotificationsDisabled && clientId && (
        <Alert>
          <Info aria-hidden="true" />
          <AlertTitle>本站当前已关闭异步回调通知</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>新订单确认收款后不会自动推送 Webhook（仍可通过同步跳转或接口查单）；下方仅保留历史投递记录。</span>
            <Link
              global
              to={`/sites/${encodeURIComponent(clientId)}/settings/integration`}
              className={buttonVariants({ variant: "outline", size: "xs" })}
            >
              前往接口设置
            </Link>
          </AlertDescription>
        </Alert>
      )}

      {/* Status Tabs & Site Refresh */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={activeTab} onValueChange={handleTabChange} className="mobile-tabs-scroll">
          <TabsList className="flex-wrap">
            {WEBHOOK_TABS.map((tab) => {
              const badge = tabBadgeCount(tab.id);
              return (
                <TabsTrigger key={tab.id} value={tab.id} className="gap-1.5">
                  <span>{tab.label}</span>
                  {badge > 0 && (
                    <span
                      className={cn(
                        "rounded-full px-1.5 py-0 text-[11px] font-medium tabular-nums",
                        tab.id === "DEAD_LETTER"
                          ? "bg-danger text-danger-foreground"
                          : "bg-foreground/10 text-foreground/85",
                      )}
                    >
                      {badge > 99 ? "99+" : badge}
                    </span>
                  )}
                </TabsTrigger>
              );
            })}
          </TabsList>
        </Tabs>

        {clientId && !compactViewport && (
          <div className="flex items-center gap-2">
            <PageRefreshButton
              busy={query.isFetching}
              onClick={() => void query.refetch()}
            />
          </div>
        )}
      </div>

      {/* Search + Site & Date Range */}
      <div className="flex items-center gap-2 md:flex-wrap">
        <TableSearchBar
          value={keywordDraft}
          committedValue={control.query.q}
          placeholder={
            compactViewport
              ? "搜索单号或商品名…"
              : "搜索商户单号、商品名或回调地址…"
          }
          className="min-w-0 flex-1 md:flex-none"
          onChange={setKeywordDraft}
          onSubmit={(raw) => control.setKeyword(raw.trim())}
          onClear={() => {
            setKeywordDraft("");
            control.setKeyword("");
          }}
        />

        <MobileFilterSheet
          title="筛选回调通知"
          activeCount={
            Number(Boolean(filterSiteId)) +
            Number(Boolean(control.query.createdFrom || control.query.createdTo))
          }
          onReset={() =>
            control.update({ site: null, created_from: null, created_to: null })
          }
        >
          {!clientId && siteOptions.length > 2 && (
            <FacetedFilter
              title="商户网站"
              value={filterSiteId ?? ""}
              options={siteOptions}
              searchable
              onChange={(val) => control.update({ site: val || null })}
            />
          )}
          <DateRangeFilter
            label="触发日期"
            from={control.query.createdFrom}
            to={control.query.createdTo}
            onChange={({ from, to }) =>
              control.update({ created_from: from, created_to: to })
            }
          />
        </MobileFilterSheet>

        {hasFacetFilters && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="hidden text-muted-foreground hover:text-foreground md:inline-flex"
            onClick={() => {
              setKeywordDraft("");
              control.update({ q: null, site: null, created_from: null, created_to: null });
            }}
          >
            清空筛选
            <X data-icon="inline-end" />
          </Button>
        )}
      </div>

      <ActiveFilterChipsStrip
        chips={activeChips}
        onReset={() => {
          setKeywordDraft("");
          control.update({ q: null, site: null, created_from: null, created_to: null });
        }}
      />

      <ErrorNotice error={query.error} retry={() => void query.refetch()} />

      {/* Webhook Delivery Table */}
      {!(query.isError && rows.length === 0) && (
      <div className="relative overflow-hidden rounded-xl border bg-card shadow-[0_1px_2px_0_oklch(0_0_0/4%)] dark:shadow-none">
        {query.isFetching && !query.isPending && (query.isPlaceholderData || !hasLeasedRows) && (
          <div aria-hidden="true" className="admin-progress-line absolute inset-x-0 top-0 z-10" />
        )}
        {query.isPending ? (
          <div className="flex flex-col gap-3 p-6">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        ) : rows.length === 0 ? (
          <div className="py-12">
            <Empty>
              <EmptyHeader>
                <EmptyTitle>
                  {hasFilters
                    ? "没有符合筛选条件的回调记录"
                    : siteNotificationsDisabled
                      ? "暂无历史回调记录"
                      : "暂无付款回调通知"}
                </EmptyTitle>
                <EmptyDescription>
                  {hasFilters
                    ? "可切换上方投递状态或清空筛选重试。"
                    : siteNotificationsDisabled
                      ? "本站已关闭异步回调通知，历史也未产生过投递记录。"
                      : "当开启回调通知的网站有订单确认收款时，投递详情会显示在这里。"}
                </EmptyDescription>
              </EmptyHeader>
              {hasFilters && (
                <EmptyContent>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setKeywordDraft("");
                      setSearch(new URLSearchParams(), { replace: true });
                    }}
                  >
                    清空筛选
                  </Button>
                </EmptyContent>
              )}
            </Empty>
          </div>
        ) : (
          <>
            <div
              className={cn(
                "divide-y transition-opacity duration-(--motion-base) md:hidden",
                query.isPlaceholderData && "opacity-60",
              )}
              data-mobile-notifications
            >
              {selectableRows.length > 0 && (
                <div className="flex items-center justify-between gap-2 bg-muted/25 px-4 py-2 text-xs text-muted-foreground">
                  <label className="inline-flex cursor-pointer items-center gap-2">
                    <Checkbox
                      aria-label={`全选本页可操作通知（共 ${selectableRows.length} 条）`}
                      checked={allSelectableChecked}
                      indeterminate={someSelected && !allSelectableChecked}
                      onCheckedChange={() => {
                        if (allSelectableChecked) {
                          setSelectedMap(new Map());
                        } else {
                          setSelectedMap(
                            new Map(selectableRows.map((r) => [r.delivery_id, r])),
                          );
                        }
                      }}
                    />
                    <span>
                      {someSelected
                        ? `已选 ${selectedItems.length} / ${selectableRows.length} 条可操作`
                        : `全选本页可操作 (${selectableRows.length})`}
                    </span>
                  </label>
                  {someSelected && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="h-7 px-2 text-xs text-muted-foreground"
                      onClick={() => setSelectedMap(new Map())}
                    >
                      取消
                    </Button>
                  )}
                </div>
              )}
              <SwipeRowGroup className="divide-y">
              {rows.map((item) => {
                const detailHref = `/notifications/${encodeURIComponent(item.delivery_id)}`;
                const state = summaryDeliveryState(item);
                const canSelect = summaryBatchKind(item) !== null;
                const retryBusy = quickRetry.isPending(item.delivery_id);
                const checked = selectedMap.has(item.delivery_id);
                const hasInlineAction =
                  state.retryable || (state.resendable && item.status === "DEAD_LETTER");
                const itemTitle =
                  item.order_summary?.product_name ?? label(item.event.event_type);
                const redelivered = summaryRedelivery.isSent(item.delivery_id);
                return (
                  <SwipeActionRow
                    key={item.delivery_id}
                    disabled={showFloatingBatchBar || !hasInlineAction}
                    actionsLabel={`${itemTitle} 快捷操作`}
                    actions={
                      hasInlineAction ? (
                        <>
                          {state.retryable && (
                            <SwipeActionButton
                              tone="primary"
                              disabled={retryBusy}
                              aria-label={`立即重试：${itemTitle}`}
                              onClick={() => quickRetry.run(item.delivery_id, item.event.order_id)}
                            >
                              <Send aria-hidden="true" />
                              立即重试
                            </SwipeActionButton>
                          )}
                          {state.resendable && item.status === "DEAD_LETTER" && (
                            <SwipeActionButton
                              tone="warning"
                              disabled={redelivered}
                              aria-label={`重发死信：${itemTitle}`}
                              onClick={(e) => summaryRedelivery.open(item, e.currentTarget)}
                            >
                              <RotateCcw aria-hidden="true" />
                              {redelivered ? "已重发" : "重发"}
                            </SwipeActionButton>
                          )}
                          <SwipeActionButton
                            tone="neutral"
                            aria-label={`查看详情：${itemTitle}`}
                            onClick={() => {
                              rememberBeforeLeave(item.delivery_id, undefined, itemTitle);
                              void navigate(detailHref);
                            }}
                          >
                            <ChevronRight aria-hidden="true" />
                            详情
                          </SwipeActionButton>
                        </>
                      ) : null
                    }
                  >
                  <div
                    {...recordAttrs(item.delivery_id)}
                    className={cn(
                      "flex cursor-pointer flex-col gap-1.5 bg-card px-4 py-3 transition-colors active:bg-muted/50",
                      checked && "bg-muted/60",
                      !state.isLatest && "opacity-80",
                    )}
                    onClick={(event) => {
                      if (shouldIgnoreRowClick(event)) return;
                      rememberBeforeLeave(item.delivery_id, undefined, itemTitle);
                      void navigate(detailHref);
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                        {selectableRows.length > 0 && (
                          <Checkbox
                            aria-label={
                              canSelect
                                ? `选择回调通知 ${item.order_summary?.merchant_order_no ?? item.delivery_id}`
                                : "当前状态不支持批量操作"
                            }
                            checked={checked}
                            disabled={!canSelect}
                            className={cn(!canSelect && "opacity-20")}
                            onCheckedChange={(nextChecked) => {
                              if (!canSelect) return;
                              setSelectedMap((prev) => {
                                const next = new Map(prev);
                                if (nextChecked) next.set(item.delivery_id, item);
                                else next.delete(item.delivery_id);
                                return next;
                              });
                            }}
                          />
                        )}
                        <DeliveryStatusPill
                          status={item.status}
                          confirmationRevoked={state.confirmationRevoked}
                        />
                        <WebhookEventBadge eventType={item.event.event_type} />
                        {!state.isLatest && (
                          <Badge variant="secondary" className="h-4 px-1.5 py-0 text-[10px] font-normal">
                            已重发
                          </Badge>
                        )}
                      </div>
                      <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                        {preciseDateTime(item.created_at).slice(5)}
                      </span>
                    </div>

                    <div className="flex min-w-0 items-baseline justify-between gap-2">
                      <Link
                        to={detailHref}
                        onClick={() => rememberBeforeLeave(item.delivery_id, undefined, itemTitle)}
                        className="line-clamp-1 min-w-0 text-sm font-medium text-foreground"
                      >
                        {item.order_summary?.product_name ?? label(item.event.event_type)}
                      </Link>
                      {item.order_summary && (
                        <span className="shrink-0 text-xs font-medium text-foreground tabular-nums">
                          {money(item.order_summary.payable_amount_cents)}
                        </span>
                      )}
                    </div>

                    <div className="flex min-w-0 items-center justify-between gap-2 text-xs text-muted-foreground">
                      {item.order_summary ? (
                        <CopyableText
                          value={item.order_summary.merchant_order_no}
                          label="复制商户订单号"
                          truncate={false}
                          className="min-h-6 py-0 font-mono text-[11px] text-muted-foreground"
                        >
                          #{item.order_summary.merchant_order_no}
                        </CopyableText>
                      ) : (
                        <span className="min-w-0 truncate font-mono text-[11px]">{item.event.order_id}</span>
                      )}
                      <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] tabular-nums">
                        {typeof item.last_http_status === "number" && (
                          <HttpStatusBadge
                            status={item.last_http_status}
                            acknowledged={item.status === "ACKNOWLEDGED"}
                          />
                        )}
                        <span>
                          {item.attempt_count} 次 · {label(item.target.format)}
                        </span>
                      </span>
                    </div>

                    <div
                      title={item.target.target_url}
                      className="truncate text-[11px] text-muted-foreground"
                    >
                      {!clientId && item.order_summary?.site_name
                        ? `${item.order_summary.site_name} · `
                        : ""}
                      <span className="font-mono">
                        {formatEndpointPreview(item.target.target_url)}
                      </span>
                      {item.next_attempt_at && ` · 下次 ${dateTime(item.next_attempt_at).slice(5)}`}
                    </div>

                    {((item.last_error_code && item.status !== "ACKNOWLEDGED" && !state.confirmationRevoked) ||
                      hasInlineAction) && (
                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        <span className="min-w-0 truncate text-xs text-destructive">
                          {item.last_error_code &&
                          item.status !== "ACKNOWLEDGED" &&
                          !state.confirmationRevoked
                            ? notificationErrorName(item.last_error_code)
                            : ""}
                        </span>
                        {hasInlineAction && (
                          <div className="flex shrink-0 items-center gap-1.5">
                            {state.retryable && (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-8 px-2.5 text-xs"
                                disabled={retryBusy}
                                onClick={() => quickRetry.run(item.delivery_id, item.event.order_id)}
                              >
                                {retryBusy && <Spinner data-icon="inline-start" />}
                                立即重试
                              </Button>
                            )}
                            {state.resendable && item.status === "DEAD_LETTER" && (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-8 px-2.5 text-xs"
                                disabled={summaryRedelivery.isSent(item.delivery_id)}
                                onClick={(e) => summaryRedelivery.open(item, e.currentTarget)}
                              >
                                {summaryRedelivery.isSent(item.delivery_id) ? "已重发" : "重新发送"}
                              </Button>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  </SwipeActionRow>
                );
              })}
              </SwipeRowGroup>
            </div>
            <div className={cn("hidden transition-opacity duration-(--motion-base) md:block", query.isPlaceholderData && "opacity-60")}>
              <Table className="table-fixed">
            <TableHeader>
              <TableRow className="bg-muted/25 hover:bg-muted/25">
                <TableHead className="w-10 pl-4">
                  <Checkbox
                    aria-label={
                      selectableRows.length > 0
                        ? `全选本页可操作通知（共 ${selectableRows.length} 条）`
                        : "本页无可批量操作的通知"
                    }
                    title={
                      selectableRows.length > 0
                        ? `全选本页可操作通知（${selectableRows.length} / ${rows.length} 条）`
                        : "当前列表无可批量操作的记录"
                    }
                    disabled={selectableRows.length === 0}
                    checked={headerChecked}
                    indeterminate={headerIndeterminate}
                    onCheckedChange={() => {
                      if (allSelectableChecked) {
                        setSelectedMap(new Map());
                      } else {
                        setSelectedMap(
                          new Map(selectableRows.map((r) => [r.delivery_id, r])),
                        );
                      }
                    }}
                  />
                </TableHead>
                <TableHead className="w-44 xl:w-56">状态 / 协议</TableHead>
                <TableHead className="w-auto">事件与关联订单</TableHead>
                <TableHead className={cn("hidden xl:table-cell", clientId ? "w-52" : "w-52")}>
                  {clientId ? "回调地址" : "目标网站与地址"}
                </TableHead>
                <TableHead className="hidden w-32 text-right md:table-cell xl:w-36">尝试与时间</TableHead>
                <TableHead className="w-24 pr-4 text-right xl:w-28">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((item) => {
                const detailHref = `/notifications/${encodeURIComponent(item.delivery_id)}`;
                const state = summaryDeliveryState(item);
                const canSelect = summaryBatchKind(item) !== null;
                const retryBusy = quickRetry.isPending(item.delivery_id);
                const endpointPreview = formatEndpointPreview(item.target.target_url);

                return (
                  <TableRow
                    key={item.delivery_id}
                    {...recordAttrs(item.delivery_id)}
                    data-state={selectedMap.has(item.delivery_id) ? "selected" : undefined}
                    className={cn("group cursor-pointer", !state.isLatest && "opacity-85")}
                    onClick={(event) => {
                      if (shouldIgnoreRowClick(event)) return;
                      rememberBeforeLeave(
                        item.delivery_id,
                        undefined,
                        item.order_summary?.product_name ?? label(item.event.event_type),
                      );
                      void navigate(detailHref);
                    }}
                  >
                    <TableCell className="pl-4">
                      <Checkbox
                        aria-label={
                          canSelect
                            ? `选择回调通知 ${item.order_summary?.merchant_order_no ?? item.delivery_id}`
                            : "当前状态不支持批量操作"
                        }
                        title={
                          canSelect
                            ? undefined
                            : "仅等待重试或未重发死信支持批量操作"
                        }
                        disabled={!canSelect}
                        className={cn(!canSelect && "opacity-20")}
                        checked={selectedMap.has(item.delivery_id)}
                        onCheckedChange={(checked) => {
                          if (!canSelect) return;
                          setSelectedMap((prev) => {
                            const next = new Map(prev);
                            if (checked) next.set(item.delivery_id, item);
                            else next.delete(item.delivery_id);
                            return next;
                          });
                        }}
                      />
                    </TableCell>

                    <TableCell className="min-w-0 overflow-hidden">
                      <div className="flex flex-nowrap items-center gap-1.5 overflow-hidden">
                        <DeliveryStatusPill
                          status={item.status}
                          confirmationRevoked={state.confirmationRevoked}
                        />
                        {typeof item.last_http_status === "number" && (
                          <HttpStatusBadge
                            status={item.last_http_status}
                            acknowledged={item.status === "ACKNOWLEDGED"}
                          />
                        )}
                        {!state.isLatest && (
                          <Badge variant="secondary" className="h-4 shrink-0 px-1.5 py-0 text-[10px] font-normal">
                            已重发
                          </Badge>
                        )}
                        <Badge variant="outline" className="hidden h-4 shrink-0 px-1.5 py-0 font-mono text-[10px] xl:inline-flex">
                          {label(item.target.format)}
                        </Badge>
                      </div>
                      {item.last_error_code && item.status !== "ACKNOWLEDGED" && !state.confirmationRevoked && (
                        <div
                          title={notificationErrorName(item.last_error_code)}
                          className="mt-0.5 truncate text-xs text-muted-foreground"
                        >
                          {notificationErrorName(item.last_error_code)}
                        </div>
                      )}
                    </TableCell>

                    <TableCell className="min-w-0 overflow-hidden">
                      <div className="flex min-h-6 min-w-0 items-center gap-1.5">
                        <WebhookEventBadge eventType={item.event.event_type} />
                        <Link
                          to={detailHref}
                          title={item.order_summary?.product_name ?? label(item.event.event_type)}
                          className="min-w-0 truncate font-medium text-foreground group-hover:underline"
                        >
                          {item.order_summary?.product_name ?? label(item.event.event_type)}
                        </Link>
                      </div>
                      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                        {!clientId && item.order_summary?.site_name && (
                          <span className="max-w-32 shrink-0 truncate xl:hidden">
                            {item.order_summary.site_name} ·
                          </span>
                        )}
                        {item.order_summary ? (
                          <>
                            <CopyableText
                              value={item.order_summary.merchant_order_no}
                              label="复制商户订单号"
                              className="font-mono"
                            >
                              #{item.order_summary.merchant_order_no}
                            </CopyableText>
                            <span className="shrink-0 tabular-nums">
                              {money(item.order_summary.payable_amount_cents)}
                            </span>
                          </>
                        ) : (
                          <span className="min-w-0 truncate font-mono">{item.event.order_id}</span>
                        )}
                      </div>
                    </TableCell>

                    <TableCell className="hidden min-w-0 overflow-hidden xl:table-cell">
                      {!clientId && item.order_summary?.api_client_id && (
                        <div className="truncate text-sm">
                          <SiteHoverLink
                            clientId={item.order_summary.api_client_id}
                            name={item.order_summary.site_name}
                            className="font-medium text-foreground hover:underline"
                          />
                        </div>
                      )}
                      <div
                        title={item.target.target_url}
                        className="truncate font-mono text-[11px] text-muted-foreground"
                      >
                        {endpointPreview}
                      </div>
                    </TableCell>

                    <TableCell className="hidden text-right text-xs text-muted-foreground tabular-nums md:table-cell">
                      <div className="font-medium text-foreground">
                        已尝试 {item.attempt_count} 次
                      </div>
                      <div title={preciseDateTime(item.created_at)}>
                        {preciseDateTime(item.created_at).slice(5)}
                      </div>
                      {item.next_attempt_at && (
                        <div className="text-[11px] text-amber-700 dark:text-amber-300">
                          下次 {dateTime(item.next_attempt_at).slice(5)}
                        </div>
                      )}
                    </TableCell>

                    <TableCell className="pr-4 text-right">
                      <div className="inline-flex items-center gap-1">
                        {state.retryable && (
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            disabled={retryBusy}
                            onClick={() => quickRetry.run(item.delivery_id, item.event.order_id)}
                          >
                            {retryBusy && <Spinner data-icon="inline-start" />}
                            重试
                          </Button>
                        )}
                        {state.resendable && item.status === "DEAD_LETTER" && (
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            disabled={summaryRedelivery.isSent(item.delivery_id)}
                            onClick={(e) =>
                              summaryRedelivery.open(item, e.currentTarget)
                            }
                          >
                            {summaryRedelivery.isSent(item.delivery_id) ? "已重发" : "重发"}
                          </Button>
                        )}
                        <Link
                          to={detailHref}
                          aria-label="查看回调详情"
                          className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        >
                          <ChevronRight className="size-4 transition-transform group-hover:translate-x-0.5" />
                        </Link>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
            </div>
          </>
        )}

        {rows.length > 0 && (
          <div className="border-t bg-muted/15 px-4 py-2.5 empty:hidden">
            <CursorPagination
              previousLabel={pagination.previousLabel}
              page={pagination.page}
              count={rows.length}
              hasNext={Boolean(query.data?.page.next_cursor)}
              pending={query.isFetching}
              onPrevious={pagination.previous}
              onNext={() => pagination.next(query.data?.page.next_cursor)}
            />
          </div>
        )}
      </div>
      )}

      {showFloatingBatchBar && (
        <div
          role="region"
          aria-label="批量通知操作"
          data-batch-action-bar=""
          className="fixed inset-x-0 bottom-0 z-30 flex items-center justify-between gap-2 border-t bg-background/95 px-4 pt-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))] shadow-[0_-4px_16px_rgb(0_0_0/0.12)] backdrop-blur supports-backdrop-filter:bg-background/90 md:inset-x-3 md:bottom-5 md:mx-auto md:max-w-xl md:rounded-2xl md:border md:px-3.5 md:py-2.5 md:shadow-xl md:ring-1 md:ring-foreground/10"
        >
          <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground tabular-nums">
            <span className="shrink-0">已选 {selectedItems.length}</span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="h-9 px-2 text-muted-foreground hover:text-foreground md:h-7"
              onClick={() => setSelectedMap(new Map())}
            >
              取消
            </Button>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {selectedRetryable.length > 0 && (
              <Button
                type="button"
                size="sm"
                className="h-9 px-3 text-xs md:h-8"
                disabled={batchActions.busy}
                onClick={(e) =>
                  batchActions.openBatchRetry(selectedRetryable, e.currentTarget)
                }
              >
                <Send data-icon="inline-start" />
                <span className="md:hidden">重试 ({selectedRetryable.length})</span>
                <span className="hidden md:inline">
                  批量立即重试 ({selectedRetryable.length})
                </span>
              </Button>
            )}
            {selectedResendable.length > 0 && (
              <Button
                type="button"
                variant={selectedRetryable.length > 0 ? "outline" : "default"}
                size="sm"
                className="h-9 px-3 text-xs md:h-8"
                disabled={batchActions.busy}
                onClick={(e) =>
                  batchActions.openBatchRedeliver(selectedResendable, e.currentTarget)
                }
              >
                <RotateCcw data-icon="inline-start" />
                <span className="md:hidden">重发 ({selectedResendable.length})</span>
                <span className="hidden md:inline">
                  批量重发死信 ({selectedResendable.length})
                </span>
              </Button>
            )}
          </div>
        </div>
      )}

      {summaryRedelivery.dialog}
      {batchActions.dialogs}
    </PageShell>
  );
}
