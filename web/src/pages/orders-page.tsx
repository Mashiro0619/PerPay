import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { DownloadIcon } from "lucide-react";
import { cn } from "cn";
import type { AdminOrderSummary, CheckoutStatus, PaymentStatus } from "@/api/client";
import { CopyText } from "@/components/copy-text";
import { DataTable, type ColumnDef } from "@/components/data-table";
import { useDetailSelection } from "@/components/detail-navigation";
import { DetailSheet } from "@/components/detail-sheet";
import { ErrorState } from "@/components/error-state";
import { FacetedFilter, MultiFacetedFilter } from "@/components/faceted-filter";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { useWorkspace } from "@/context/workspace";
import { OrderAmount, orderAmount } from "@/features/orders/order-amount";
import { OrderDetailView } from "@/features/orders/order-detail-view";
import { useCursorPagination } from "@/hooks/use-cursor-pagination";
import { useScrollFade } from "@/hooks/use-scroll-fade";
import { triggerBlobDownload } from "@/lib/download";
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
  apiSiteQueryParam,
  parseMultiSiteParam,
  serializeMultiSiteParam,
} from "@/lib/site-filter";
import { createdDatePreset } from "../../../src/shared/created-dates";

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

function parseOrderTab(raw: string | null): OrderTab {
  if (
    raw === "unpaid" ||
    raw === "confirmed" ||
    raw === "disputed" ||
    raw === "expired" ||
    raw === "closed"
  ) {
    return raw;
  }
  return "all";
}

type OrderSortKey = "created_at" | "payable_amount_cents" | "received_amount_cents";

function parseOrderSort(raw: string | null): OrderSortKey {
  return raw === "payable_amount_cents" || raw === "received_amount_cents" ? raw : "created_at";
}

function daysBetweenInclusive(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.floor(Math.abs(b - a) / 86_400_000) + 1;
}

export function OrdersPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { siteId, sites, accounts, status: sysStatus, siteName } = useWorkspace();

  const tab = parseOrderTab(searchParams.get("tab"));
  const q = searchParams.get("q") ?? "";
  const rawSiteParam = !siteId ? searchParams.get("site") : null;
  const siteFilters = useMemo(() => parseMultiSiteParam(rawSiteParam), [rawSiteParam]);
  const siteFilterParam = apiSiteQueryParam(siteFilters);
  const accountFilter = searchParams.get("account") ?? "ALL";
  const rawFrom = searchParams.get("from") ?? undefined;
  const rawTo = searchParams.get("to") ?? undefined;
  const createdFrom = rawFrom ?? rawTo;
  const createdTo = rawTo ?? rawFrom;

  const sortBy = parseOrderSort(searchParams.get("sort"));
  const sortOrder: "asc" | "desc" = searchParams.get("dir") === "asc" ? "asc" : "desc";
  const filterKey = `${siteId ?? "all"}|${tab}|${q}|${siteFilterParam ?? "ALL"}|${accountFilter}|${createdFrom ?? ""}|${createdTo ?? ""}|${sortBy}|${sortOrder}`;
  const paging = useCursorPagination(filterKey);
  const tabScrollRef = useScrollFade<HTMLDivElement>(tab);

  const [activeOrderId, setActiveOrderId] = useDetailSelection();
  const lastOrderRef = useRef<AdminOrderSummary | null>(null);

  const [exportOpen, setExportOpen] = useState(false);
  const [exportRange, setExportRange] = useState(() => createdDatePreset(30));
  const [exporting, setExporting] = useState(false);

  const activeTabSpec = ORDER_TABS.find((t) => t.value === tab) ?? ORDER_TABS[0]!;
  const currentCursor = paging.cursor;
  const globalPendingOrders = !siteId ? (sysStatus?.reconciliation.unpaid_orders ?? 0) : 0;

  const patchParams = (updates: Record<string, string | undefined>) => {
    const next = new URLSearchParams(searchParams);
    for (const [key, val] of Object.entries(updates)) {
      if (
        !val ||
        val === "ALL" ||
        (key === "tab" && val === "all") ||
        (key === "sort" && val === "created_at") ||
        (key === "dir" && val === "desc")
      ) {
        next.delete(key);
      } else {
        next.set(key, val);
      }
    }
    setSearchParams(next, { replace: true });
    paging.reset();
  };

  useEffect(() => {
    lastOrderRef.current = null;
    setExportOpen(false);
  }, [siteId]);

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

  const activeIndex = activeOrderId ? rows.findIndex((r) => r.order_id === activeOrderId) : -1;
  const matchedOrder = activeIndex >= 0 ? rows[activeIndex]! : null;
  if (matchedOrder) lastOrderRef.current = matchedOrder;
  const activeOrder =
    matchedOrder ?? (lastOrderRef.current?.order_id === activeOrderId ? lastOrderRef.current : null);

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
            <div className="flex max-w-[360px] min-w-0 flex-col gap-0.5 xl:max-w-[420px] @max-[54rem]/main:grid @max-[54rem]/main:grid-cols-[minmax(0,1fr)_fit-content(42%)] @max-[54rem]/main:gap-x-2">
              <span
                title={row.product_name}
                className="truncate text-sm font-medium text-foreground"
              >
                {row.product_name}
              </span>
              <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground @max-[54rem]/main:contents">
                <CopyText
                  subtle
                  value={row.merchant_order_no}
                  label="复制商户单号"
                  className="max-w-[230px] text-xs text-muted-foreground hover:text-foreground @max-[54rem]/main:col-span-2 @max-[54rem]/main:row-start-2 @max-[54rem]/main:justify-start"
                />
                {siteLabel && (
                  <>
                    <span
                      aria-hidden="true"
                      className="inline-block size-0.5 shrink-0 rounded-full bg-muted-foreground/55 @max-[54rem]/main:hidden"
                    />
                    <span title={siteLabel} className="truncate text-xs @max-[54rem]/main:col-start-2 @max-[54rem]/main:row-start-1 @max-[54rem]/main:self-center">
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

  const siteOptions = useMemo(() => {
    const opts = sites.map((s) => ({ value: s.client_id, label: s.configuration.name }));
    const seen = new Set(opts.map((o) => o.value));
    for (const id of siteFilters) {
      if (!seen.has(id)) {
        seen.add(id);
        opts.push({ value: id, label: siteName(id) });
      }
    }
    return opts;
  }, [sites, siteFilters, siteName]);

  const accountOptions = useMemo(
    () => [
      { value: "ALL", label: "全部账号" },
      ...accounts.map((a) => ({ value: a.id, label: a.name })),
    ],
    [accounts],
  );

  const handleSort = (key: string) => {
    if (key !== "created_at" && key !== "payable_amount_cents" && key !== "received_amount_cents") {
      return;
    }
    if (sortBy === key) {
      patchParams({ dir: sortOrder === "desc" ? "asc" : "desc" });
    } else {
      patchParams({ sort: key, dir: "desc" });
    }
  };

  const exportDays = daysBetweenInclusive(exportRange.from, exportRange.to);
  const exportRangeTooLong = exportDays > 366;

  const handleExport = async () => {
    if (exportRangeTooLong) {
      toast.add({ title: "单次导出最多支持 366 天", type: "warning" });
      return;
    }
    setExporting(true);
    try {
      const blob = await exportOrdersCsv(siteId, {
        created_from: exportRange.from,
        created_to: exportRange.to,
        ...(!siteId ? apiSiteBodyScope(siteFilters) : {}),
        ...(accountFilter !== "ALL" ? { alipay_account_id: accountFilter } : {}),
        ...(q.trim() ? { q: q.trim() } : {}),
        ...(activeTabSpec.payment ? { payment_status: activeTabSpec.payment } : {}),
        ...(activeTabSpec.checkout ? { checkout_status: activeTabSpec.checkout } : {}),
        sort_by: sortBy,
        sort_order: sortOrder,
      });
      triggerBlobDownload(blob, `orders_${exportRange.from}_${exportRange.to}.csv`);
      toast.add({ title: "订单 CSV 导出成功", type: "success" });
      setExportOpen(false);
    } catch (err) {
      toast.add({
        title: "导出失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setExporting(false);
    }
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
          onValueChange={(next) => patchParams({ tab: parseOrderTab(String(next)) })}
          className="max-w-full min-w-0 max-sm:w-full"
        >
          <TabsList ref={tabScrollRef} className="admin-scroll-fade flex-nowrap overflow-x-auto max-sm:grid max-sm:w-full max-sm:grid-cols-3">
            {ORDER_TABS.map((t) => (
              <TabsTrigger key={t.value} value={t.value} className="shrink-0 max-sm:gap-1 max-sm:px-1 max-sm:text-xs">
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
          onClick={() => {
            if (createdFrom) {
              setExportRange({ from: createdFrom, to: createdTo ?? createdFrom });
            } else {
              setExportRange(createdDatePreset(30));
            }
            setExportOpen(true);
          }}
        >
          <DownloadIcon data-icon="inline-start" aria-hidden="true" />
          导出 CSV
        </Button>
      </div>

      <PageToolbar>
        <ToolbarSearch
          value={q}
          onChange={(v) => patchParams({ q: v || undefined })}
          placeholder="搜索商品名、商户单号…"
          ariaLabel="搜索订单"
        />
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
        <ToolbarResetButton
          visible={dirty}
          onReset={() =>
            patchParams({
              q: undefined,
              site: undefined,
              account: undefined,
              from: undefined,
              to: undefined,
            })
          }
        />
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          className={cn(TOOLBAR_CONTROL_CLS, "ml-auto w-9 shrink-0 sm:hidden")}
          aria-label="导出 CSV"
          disabled={query.isPlaceholderData}
          onClick={() => {
            if (createdFrom) {
              setExportRange({ from: createdFrom, to: createdTo ?? createdFrom });
            } else {
              setExportRange(createdDatePreset(30));
            }
            setExportOpen(true);
          }}
        >
          <DownloadIcon aria-hidden="true" />
        </Button>
      </PageToolbar>

      {query.isPlaceholderData && <p role="status" className="text-sm text-muted-foreground">正在筛选订单…</p>}
      {query.error && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}

      {!(query.error && rows.length === 0) && (
        <DataTable
          tableLabel="订单列表"
          className="@max-[54rem]/main:[&_table]:table-fixed"
          rows={query.isPlaceholderData ? [] : rows}
          columns={columns}
          getRowId={(r) => r.order_id}
          loading={query.isPending || query.isPlaceholderData}
          activeRowId={activeOrderId}
          onRowClick={(row) => {
            if (!query.isPlaceholderData) setActiveOrderId(row.order_id);
          }}
          rowClassName="h-auto"
          cellClassName="h-auto py-2.5"
          sortBy={sortBy}
          sortOrder={sortOrder}
          onSortChange={handleSort}
          emptyTitle={dirty || tab !== "all" ? "没有符合条件的订单" : "暂无订单"}
          emptyDescription=""
          emptyAction={
            dirty || tab !== "all" ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  patchParams({
                    tab: undefined,
                    q: undefined,
                    site: undefined,
                    account: undefined,
                    from: undefined,
                    to: undefined,
                  })
                }
              >
                重置筛选
              </Button>
            ) : undefined
          }
          footerSummary={
            !query.isPlaceholderData && rows.length > 0
              ? `本页应付 ${money(pagePayableSubtotal)} · 已确认实收 ${money(pageReceivedSubtotal)}`
              : undefined
          }
          pagination={{
            hasPrev: !query.isPlaceholderData && paging.hasPrev,
            hasNext: !query.isPlaceholderData && Boolean(nextCursor),
            pageNumber: paging.pageIndex,
            loading: query.isFetching,
            onPrev: paging.goPrev,
            onNext: () => paging.goNext(nextCursor),
            onFirst: paging.reset,
          }}
          renderMobileCard={(row) => {
            const st = orderPrimaryStatus(row.payment.status, row.checkout.status);
            const pulse = row.payment.status === "UNPAID" && row.checkout.status === "OPEN";
            const notifyStatus = row.notification_summary?.status;
            const notifyMeta =
              notifyStatus && notifyStatus !== "NO_EVENT" && notifyStatus !== "NOT_CONFIGURED"
                ? (ORDER_NOTIFICATION_META[notifyStatus] ?? {
                    label: notifyStatus,
                    tone: "muted" as const,
                  })
                : null;
            return (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-start justify-between gap-2">
                  <span className="truncate text-sm font-medium text-foreground">
                    {row.product_name}
                  </span>
                  <OrderAmount order={row} />
                </div>
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="truncate font-mono">{row.merchant_order_no}</span>
                  {!siteId && (
                    <span className="max-w-[116px] shrink-0 truncate">
                      {row.site_name ?? siteName(row.api_client_id)}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-xs">
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    <StatusPill spec={st} size="xs" pulse={pulse} />
                    {row.refund_mark.marked && (
                      <Badge variant="outline" className="h-5 px-1.5 text-xs">
                        已退
                      </Badge>
                    )}
                    {notifyMeta && (
                      <StatusDot
                        label={notifyMeta.label}
                        tone={notifyMeta.tone}
                        className="ml-0.5 text-xs text-muted-foreground"
                      />
                    )}
                  </span>
                  <span
                    title={preciseDateTime(row.created_at)}
                    className="text-xs text-muted-foreground tabular-nums"
                  >
                    {compactDateTime(row.created_at)}
                  </span>
                </div>
              </div>
            );
          }}
        />
      )}

      <DetailSheet
        open={activeOrderId !== null}
        onOpenChange={(open) => !open && setActiveOrderId(null)}
        title={activeOrder?.product_name ?? shortId(activeOrderId)}
        description={activeOrder?.merchant_order_no}
        position={
          activeIndex >= 0 ? { current: activeIndex + 1, total: rows.length } : null
        }
        fullPageTo={
          activeOrderId
            ? scopedPath(`/orders/${encodeURIComponent(activeOrderId)}`, siteId)
            : undefined
        }
        scrollResetKey={activeOrderId}
        hasPrev={activeIndex > 0}
        hasNext={activeIndex >= 0 && activeIndex < rows.length - 1}
        onPrev={() => activeIndex > 0 && setActiveOrderId(rows[activeIndex - 1]!.order_id)}
        onNext={() =>
          activeIndex >= 0 &&
          activeIndex < rows.length - 1 &&
          setActiveOrderId(rows[activeIndex + 1]!.order_id)
        }
      >
        {activeOrderId && (
          <OrderDetailView key={activeOrderId} orderId={activeOrderId} siteId={siteId} mode="sheet" />
        )}
      </DetailSheet>

      <Dialog open={exportOpen} onOpenChange={(open) => !exporting && setExportOpen(open)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>导出订单 CSV</DialogTitle>
            <DialogDescription>
              按当前筛选条件导出，日期以订单创建时间为准。
            </DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel>导出日期范围（北京时间）</FieldLabel>
            <ToolbarDateRange
              from={exportRange.from}
              to={exportRange.to}
              allowClear={false}
              className="w-full"
              onChange={(f, t) => {
                if (f && t) setExportRange({ from: f, to: t });
              }}
            />
            {exportRangeTooLong && (
              <FieldDescription className="text-destructive">
                已选 {exportDays} 天，请缩短至 366 天以内。
              </FieldDescription>
            )}
            {accountFilter !== "ALL" && (
              <FieldDescription>
                收款账号「{accounts.find((account) => account.id === accountFilter)?.name ?? accountFilter}」
              </FieldDescription>
            )}
          </Field>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={exporting}
              onClick={() => setExportOpen(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              disabled={exporting || exportRangeTooLong || query.isPlaceholderData}
              onClick={() => void handleExport()}
            >
              {exporting ? (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              ) : (
                <DownloadIcon data-icon="inline-start" aria-hidden="true" />
              )}
              下载 CSV
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
