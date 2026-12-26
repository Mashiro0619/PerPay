import { useEffect, useMemo } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { DownloadIcon } from "lucide-react";
import { cn } from "cn";
import type { AdminOrderSummary, CheckoutStatus, PaymentStatus } from "@/api/client";
import { CopyText } from "@/components/copy-text";
import {
  cursorPagination,
  DataTable,
  type ColumnDef,
} from "@/components/data-table";
import { useListDetailSheet } from "@/components/detail-navigation";
import { DetailSheet } from "@/components/detail-sheet";
import { FacetedFilter, MultiFacetedFilter } from "@/components/faceted-filter";
import {
  buildAccountOptions,
  CsvExportDialog,
  useCsvExport,
  normalizeDateRange,
  parseParam,
  toggleSortParams,
  useSiteFilter,
} from "@/components/list-controls";
import { PageShell } from "@/components/page-header";
import {
  PageToolbar,
  TOOLBAR_CONTROL_CLS,
  ToolbarResetButton,
  ToolbarSearch,
} from "@/components/page-toolbar";
import { ToolbarDateRange } from "@/components/toolbar-date-range";
import { StatusDot, StatusPill } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useWorkspace } from "@/context/workspace";
import { MobileOrderSummary } from "@/features/orders/mobile-order-summary";
import { OrderAmount, orderAmount } from "@/features/orders/order-amount";
import { OrderDetailView } from "@/features/orders/order-detail-view";
import { useCursorPagination } from "@/hooks/use-cursor-pagination";
import { useListSearchParams } from "@/hooks/use-list-search-params";
import { useScrollFade } from "@/hooks/use-scroll-fade";
import {
  compactDateTime,
  count,
  money,
  preciseDateTime,
  shortId,
} from "@/lib/format";
import { ORDER_NOTIFICATION_META, orderPrimaryStatus } from "@/lib/labels";
import { scopedPath } from "@/lib/scope";
import { exportOrdersCsv, fetchOrders } from "@/lib/site-api";
import {
  apiSiteBodyScope,
  serializeMultiSiteParam,
} from "@/lib/site-filter";

type OrderTab = "all" | "unpaid" | "confirmed" | "disputed" | "expired" | "closed";

const ORDER_TABS: ReadonlyArray<{
  value: OrderTab;
  label: string;
  payment?: PaymentStatus;
  checkout?: CheckoutStatus;
}> = [
  { value: "all", label: "全部" },
  { value: "unpaid", label: "待付款", payment: "UNPAID", checkout: "OPEN" },
  { value: "confirmed", label: "已确认", payment: "CONFIRMED" },
  { value: "disputed", label: "有争议", payment: "DISPUTED" },
  { value: "expired", label: "已过期", payment: "UNPAID", checkout: "EXPIRED" },
  { value: "closed", label: "已关闭", payment: "UNPAID", checkout: "CLOSED" },
];

function parseOrderTab(raw: string | null, statusAlias?: string | null): OrderTab {
  if (
    raw === "unpaid" ||
    raw === "confirmed" ||
    raw === "disputed" ||
    raw === "expired" ||
    raw === "closed"
  ) {
    return raw;
  }
  if (!raw && statusAlias) {
    const normalized = statusAlias.trim().toUpperCase();
    if (normalized === "OPEN" || normalized === "UNPAID") return "unpaid";
    if (normalized === "CONFIRMED") return "confirmed";
    if (normalized === "DISPUTED") return "disputed";
    if (normalized === "EXPIRED") return "expired";
    if (normalized === "CLOSED") return "closed";
  }
  return "all";
}

const ORDER_SORT_KEYS = ["created_at", "payable_amount_cents", "received_amount_cents"] as const;

const ORDER_PARAM_DEFAULTS = {
  tab: "all",
  account: "ALL",
  sort: "created_at",
  dir: "desc",
} as const;

export function OrdersPage() {
  const {
    searchParams,
    searchRef,
    patchParams: patchSearchParams,
    cancelPendingSearch,
  } = useListSearchParams(ORDER_PARAM_DEFAULTS);
  const { siteId, accounts, status: sysStatus, siteName } = useWorkspace();

  const tab = parseOrderTab(searchParams.get("tab"), searchParams.get("status"));
  const q = searchParams.get("q") ?? "";
  const {
    values: siteFilters,
    queryParam: siteFilterParam,
    options: siteOptions,
  } = useSiteFilter(searchParams);
  const accountFilter = searchParams.get("account") ?? "ALL";
  const { from: createdFrom, to: createdTo } = normalizeDateRange(
    searchParams.get("from"),
    searchParams.get("to"),
  );

  const sortBy = parseParam(searchParams.get("sort"), ORDER_SORT_KEYS, "created_at");
  const sortOrder: "asc" | "desc" = searchParams.get("dir") === "asc" ? "asc" : "desc";
  const filterKey = `${siteId ?? "all"}|${tab}|${q}|${siteFilterParam ?? "ALL"}|${accountFilter}|${createdFrom ?? ""}|${createdTo ?? ""}|${sortBy}|${sortOrder}`;
  const paging = useCursorPagination(filterKey);
  const tabScrollRef = useScrollFade<HTMLDivElement>(tab);

  const csv = useCsvExport();
  const { setOpen: setExportOpen } = csv;

  const activeTabSpec = ORDER_TABS.find((t) => t.value === tab) ?? ORDER_TABS[0]!;
  const currentCursor = paging.cursor;
  const globalPendingOrders = !siteId ? (sysStatus?.reconciliation.unpaid_orders ?? 0) : 0;

  const patchParams = (updates: Record<string, string | undefined>) => {
    patchSearchParams(updates);
    paging.reset();
  };

  const resetFilters = () => {
    cancelPendingSearch();
    patchParams({
      q: undefined,
      site: undefined,
      account: undefined,
      from: undefined,
      to: undefined,
    });
  };

  const openExportDialog = () => {
    searchRef.current?.flush();
    csv.show(createdFrom, createdTo);
  };

  useEffect(() => {
    setExportOpen(false);
  }, [siteId, setExportOpen]);

  const query = useQuery({
    queryKey: [
      "orders",
      siteId ?? "all",
      tab,
      q,
      siteFilterParam ?? "ALL",
      accountFilter,
      createdFrom ?? null,
      createdTo ?? null,
      sortBy,
      sortOrder,
      currentCursor ?? null,
    ],
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      fetchOrders(
        siteId,
        {
          ...(q.trim() ? { q: q.trim() } : {}),
          ...(activeTabSpec.payment ? { payment_status: activeTabSpec.payment } : {}),
          ...(activeTabSpec.checkout ? { checkout_status: activeTabSpec.checkout } : {}),
          ...(!siteId && siteFilterParam ? { api_client_id: siteFilterParam } : {}),
          ...(accountFilter !== "ALL" ? { alipay_account_id: accountFilter } : {}),
          ...(createdFrom && createdTo
            ? { created_from: createdFrom, created_to: createdTo }
            : {}),
          sort_by: sortBy,
          sort_order: sortOrder,
          limit: 50,
          ...(currentCursor ? { cursor: currentCursor } : {}),
        },
        signal,
      ),
  });

  const rows = query.data?.data ?? [];
  const nextCursor = query.data?.page.next_cursor ?? null;

  const detail = useListDetailSheet({
    rows,
    getKey: (r) => r.order_id,
    disabled: query.isPlaceholderData,
    resetOn: siteId,
  });

  const pagePayableSubtotal = rows.reduce((sum, row) => sum + row.payable_amount_cents, 0);
  const pageReceivedSubtotal = rows.reduce((sum, row) => sum + (orderAmount(row).received ?? 0), 0);

  const columns = useMemo<ColumnDef<AdminOrderSummary>[]>(() => {
    const cols: ColumnDef<AdminOrderSummary>[] = [
      {
        id: "order",
        header: "商品与商户单号",
        hideable: false,
        cell: (row) => {
          const siteLabel = !siteId ? (row.site_name ?? siteName(row.api_client_id)) : null;
          return (
            <div className="flex w-0 min-w-full flex-col gap-0.5">
              <span
                title={row.product_name}
                className="truncate text-sm font-medium text-foreground"
              >
                {row.product_name}
              </span>
              <span className="flex min-w-0 items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground @max-[54rem]/main:flex-col @max-[54rem]/main:items-start">
                <CopyText
                  subtle
                  value={row.merchant_order_no}
                  label="复制商户单号"
                  className="max-w-full text-xs text-muted-foreground hover:text-foreground"
                />
                {siteLabel && (
                  <>
                    <span
                      aria-hidden="true"
                      className="inline-block size-0.5 shrink-0 rounded-full bg-muted-foreground/55 @max-[54rem]/main:hidden"
                    />
                    <span title={siteLabel} className="truncate text-xs max-w-full">
                      {siteLabel}
                    </span>
                  </>
                )}
              </span>
            </div>
          );
        },
      },
      {
        id: "status",
        header: "状态",
        className: "w-[120px]",
        cell: (row) => {
          const st = orderPrimaryStatus(row.payment.status, row.checkout.status);
          const pulse = row.payment.status === "UNPAID" && row.checkout.status === "OPEN";
          return (
            <span className="inline-flex items-center gap-1.5">
              <StatusPill spec={st} size="xs" pulse={pulse} />
              {row.refund_mark.marked && (
                <Badge variant="outline" className="h-5 px-1.5 text-xs">
                  已退
                </Badge>
              )}
            </span>
          );
        },
      },
      {
        id: "notify",
        header: "回调",
        className: "w-[96px] @max-[54rem]/main:w-[90px]",
        cell: (row) => {
          const s = row.notification_summary?.status;
          if (!s || s === "NO_EVENT" || s === "NOT_CONFIGURED") {
            return <span className="text-xs text-muted-foreground">—</span>;
          }
          const meta = ORDER_NOTIFICATION_META[s] ?? { label: s, tone: "muted" as const };
          return <StatusDot label={meta.label} tone={meta.tone} className="text-xs" />;
        },
      },
      {
        id: "payable",
        header: "金额（按应付）",
        align: "right",
        sortKey: "payable_amount_cents",
        className: "w-[156px] @max-[54rem]/main:w-[136px]",
        cell: (row) => <OrderAmount order={row} />,
      },
      {
        id: "created_at",
        header: "创建时间",
        align: "right",
        sortKey: "created_at",
        className: "w-[120px] @max-[54rem]/main:w-[110px]",
        cell: (row) => (
          <span
            title={preciseDateTime(row.created_at)}
            className="text-xs text-muted-foreground tabular-nums"
          >
            {compactDateTime(row.created_at)}
          </span>
        ),
      },
    ];
    return cols;
  }, [siteId, siteName]);

  const accountOptions = useMemo(() => buildAccountOptions(accounts), [accounts]);

  const handleSort = (key: string) => {
    const patch = toggleSortParams(key, ORDER_SORT_KEYS, sortBy, sortOrder);
    if (patch) patchParams(patch);
  };

  const dirty =
    q !== "" ||
    siteFilters.length > 0 ||
    accountFilter !== "ALL" ||
    Boolean(createdFrom || createdTo);

  return (
    <PageShell width="xl">
      {/* Status pill tabs paired with Export action (dashboard-01 toolbar row, no duplicate h1) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs
          value={tab}
          onValueChange={(next) => patchParams({ tab: parseOrderTab(String(next)), status: undefined })}
          className="max-w-full min-w-0 max-sm:w-full"
        >
          <TabsList ref={tabScrollRef} className="admin-scroll-fade sm:overflow-x-auto max-sm:grid max-sm:w-full max-sm:grid-cols-[repeat(2,minmax(max-content,1fr))] max-sm:@min-[17rem]/main:grid-cols-3">
            {ORDER_TABS.map((t) => (
              <TabsTrigger key={t.value} value={t.value} className="shrink-0 max-sm:gap-1 max-sm:px-1 max-sm:text-xs @max-[12rem]/main:gap-0.5 @max-[12rem]/main:px-0">
                <span>{t.label}</span>
                {t.value === "unpaid" && !dirty && globalPendingOrders > 0 && (
                  <Badge
                    variant="outline"
                    className="h-5 min-w-5 rounded-full bg-background px-1.5 text-xs text-foreground tabular-nums"
                  >
                    {globalPendingOrders > 99 ? "99+" : count(globalPendingOrders)}
                  </Badge>
                )}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <Button
          type="button"
          variant="outline"
          disabled={query.isPlaceholderData}
          className={`${TOOLBAR_CONTROL_CLS} ml-auto hidden shrink-0 sm:inline-flex`}
          onClick={openExportDialog}
        >
          <DownloadIcon data-icon="inline-start" aria-hidden="true" />
          导出 CSV
        </Button>
      </div>

      <PageToolbar>
        <div className="flex w-full min-w-0 items-center gap-2 sm:contents">
          <ToolbarSearch
            searchRef={searchRef}
            value={q}
            onChange={(v) => patchParams({ q: v || undefined })}
            placeholder="搜索商品名、商户单号…"
            ariaLabel="搜索订单"
            className="min-w-0 flex-1 sm:flex-none"
          />
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            className={cn(TOOLBAR_CONTROL_CLS, "w-9 shrink-0 sm:hidden")}
            aria-label="导出 CSV"
            disabled={query.isPlaceholderData}
            onClick={openExportDialog}
          >
            <DownloadIcon aria-hidden="true" />
          </Button>
        </div>
        {!siteId && (
          <MultiFacetedFilter
            label="网站"
            values={siteFilters}
            options={siteOptions}
            hideIfSingle
            onChange={(vals) => patchParams({ site: serializeMultiSiteParam(vals) })}
          />
        )}
        <FacetedFilter
          label="收款账号"
          value={accountFilter}
          allValue="ALL"
          options={accountOptions}
          hideIfSingle
          onChange={(v) => patchParams({ account: v })}
        />
        <ToolbarDateRange
          from={createdFrom}
          to={createdTo}
          onChange={(f, t) => patchParams({ from: f, to: t })}
          label="创建日期"
        />
        <ToolbarResetButton visible={dirty} onReset={resetFilters} />
      </PageToolbar>

      {query.isPlaceholderData && <p role="status" className="text-sm text-muted-foreground">正在筛选订单…</p>}

      <DataTable
        tableLabel="订单列表"
        className="@max-[54rem]/main:[&_table]:table-fixed"
        rows={query.isPlaceholderData ? [] : rows}
        columns={columns}
        getRowId={(r) => r.order_id}
        loading={query.isPending || query.isPlaceholderData}
        error={query.error}
        onRetry={() => void query.refetch()}
        activeRowId={detail.activeId}
        isRowClickable={() => !query.isPlaceholderData}
        onRowClick={(row) => {
          if (query.isPlaceholderData) return;
          cancelPendingSearch();
          detail.setActive(row.order_id);
        }}
        rowClassName="h-auto"
        cellClassName="h-auto py-2.5"
        sortBy={sortBy}
        sortOrder={sortOrder}
        onSortChange={handleSort}
        emptyTitle={
          dirty
            ? "没有符合条件的订单"
            : tab !== "all"
              ? `暂无${activeTabSpec.label}订单`
              : "暂无订单"
        }
        emptyDescription=""
        onResetFilters={dirty ? resetFilters : undefined}
        footerSummary={
          !query.isPlaceholderData && rows.length > 0
            ? `本页应付 ${money(pagePayableSubtotal)} · 已确认实收 ${money(pageReceivedSubtotal)}`
            : undefined
        }
        pagination={cursorPagination(paging, query.isPlaceholderData ? null : nextCursor, query.isFetching)}
        renderMobileCard={(row) => (
          <MobileOrderSummary
            order={row}
            site={siteId ? undefined : row.site_name ?? siteName(row.api_client_id)}
            showNotification
          />
        )}
      />

      <DetailSheet
        {...detail.sheetProps}
        title={detail.activeRow?.product_name ?? shortId(detail.active)}
        description={detail.activeRow?.merchant_order_no}
        fullPageTo={
          detail.active
            ? scopedPath(`/orders/${encodeURIComponent(detail.active)}`, siteId)
            : undefined
        }
      >
        {detail.active && (
          <OrderDetailView key={detail.active} orderId={detail.active} siteId={siteId} mode="sheet" />
        )}
      </DetailSheet>

      <CsvExportDialog
        dialog={csv}
        keepLabel
        title="导出订单 CSV"
        description="按当前筛选条件导出，日期以订单创建时间为准。"
        dateLabel="导出日期范围（北京时间）"
        filenamePrefix="orders"
        successMessage="订单 CSV 导出成功"
        disabled={query.isPlaceholderData}
        note={
          accountFilter !== "ALL"
            ? `收款账号「${accounts.find((account) => account.id === accountFilter)?.name ?? accountFilter}」`
            : undefined
        }
        onExport={(range) =>
          exportOrdersCsv(siteId, {
            created_from: range.from,
            created_to: range.to,
            ...(!siteId ? apiSiteBodyScope(siteFilters) : {}),
            ...(accountFilter !== "ALL" ? { alipay_account_id: accountFilter } : {}),
            ...(q.trim() ? { q: q.trim() } : {}),
            ...(activeTabSpec.payment ? { payment_status: activeTabSpec.payment } : {}),
            ...(activeTabSpec.checkout ? { checkout_status: activeTabSpec.checkout } : {}),
            sort_by: sortBy,
            sort_order: sortOrder,
          })
        }
      />
    </PageShell>
  );
}
