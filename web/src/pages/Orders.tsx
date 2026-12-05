import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronRight,
  RefreshCw,
  X,
} from "lucide-react";
import { useSearchParams } from "react-router";
import { api as globalApi, result } from "@/api/client";
import { orderFilters, ordersQuery } from "@/api/workspace-queries";
import { accountChoiceLabel, alipayAccountsQuery } from "@/lib/alipay-accounts";
import { siteChoiceLabel } from "@/lib/site-choice-label";
import { useCursor } from "@/lib/cursor";
import { dateTime, money, resourceIdPattern } from "@/lib/format";
import {
  normalizeKeyword,
  ORDER_SORT_FIELDS,
  useListQuery,
} from "@/lib/list-query";
import { useListReturnRestoration } from "@/lib/list-return";
import { cn } from "@/lib/utils";
import { useQuery } from "@/lib/workspace-query";
import { Link, useNavigate } from "@/navigation";
import { useWorkspace, useWorkspaceApi } from "@/workspace";
import { MobileHeaderActions } from "@/components/site-header";
import { DateRangeFilter } from "@/components/admin/date-range-filter";
import { AccountHoverLink, SiteHoverLink } from "@/components/admin/entity-hover-cards";
import { FacetedFilter } from "@/components/admin/faceted-filter";
import { ActiveFilterChipsStrip, type ActiveFilterChip } from "@/components/admin/mobile-filter-controls";
import { MobileFilterSheet, useCompactViewport } from "@/components/admin/mobile-filter-sheet";
import {
  CopyableText,
  PageHeader,
  PageRefreshButton,
  PageShell,
  shouldIgnoreRowClick,
} from "@/components/admin/page-shell";
import { TableSearchBar } from "@/components/admin/search-bar";
import { OrderStatusPill } from "@/components/admin/status-pill";
import { CursorPagination } from "@/components/cursor-pagination";
import { OrderExport } from "@/components/order-export";
import { ErrorNotice } from "@/components/request-state";
import { TestPaymentButton } from "@/components/test-payment-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

const STATUS_TABS = [
  { id: "ALL", label: "全部订单", payment: null, checkout: null },
  { id: "OPEN_UNPAID", label: "待付款", payment: "UNPAID", checkout: "OPEN" },
  { id: "CONFIRMED", label: "已确认收款", payment: "CONFIRMED", checkout: null },
  { id: "DISPUTED", label: "人工核对", payment: "DISPUTED", checkout: null },
  { id: "CLOSED", label: "已关闭", payment: "UNPAID", checkout: "CLOSED" },
  { id: "EXPIRED", label: "超时未付", payment: "UNPAID", checkout: "EXPIRED" },
] as const;

const CHECKOUT_OPTIONS = [
  { value: "", label: "全部收银台状态" },
  { value: "OPEN", label: "有效期内" },
  { value: "CLOSED", label: "已关闭" },
  { value: "EXPIRED", label: "已超时过期" },
] as const;

export default function Orders() {
  const { clientId: workspaceClientId } = useWorkspace();
  const compactViewport = useCompactViewport();
  const api = useWorkspaceApi();
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  const pagination = useCursor();
  const control = useListQuery(ORDER_SORT_FIELDS, "created_at", "desc", true);

  const accountsQuery = useQuery({
    ...alipayAccountsQuery,
    enabled: !workspaceClientId,
  });
  const sitesQuery = useQuery({
    queryKey: ["sites", "filter-options"],
    enabled: !workspaceClientId,
    staleTime: 60_000,
    queryFn: ({ signal }) =>
      result(globalApi.listSites({ query: { limit: 100 }, signal })),
  });

  const filters = orderFilters(search);
  const filterSiteId = !workspaceClientId
    ? search.get("site")?.trim() || undefined
    : undefined;
  const alipayAccountId = !workspaceClientId
    ? search.get("alipay_account_id")?.trim() || undefined
    : undefined;
  const query = useQuery(
    ordersQuery(
      workspaceClientId,
      control,
      pagination.cursor,
      filters.payment,
      filters.checkout,
      alipayAccountId,
      filterSiteId,
    ),
  );

  const [keywordDraft, setKeywordDraft] = useState(control.query.q);
  const [keywordError, setKeywordError] = useState<string | null>(null);
  useEffect(() => {
    setKeywordDraft(control.query.q);
    setKeywordError(null);
  }, [control.query.q]);

  const activeTabDef = useMemo(() => {
    const p = filters.payment || null;
    const c = filters.checkout || null;
    return STATUS_TABS.find((t) => t.payment === p && t.checkout === c) ?? null;
  }, [filters.payment, filters.checkout]);
  const activeTab = activeTabDef?.id ?? "CUSTOM";
  const checkoutOwnedByTab = Boolean(activeTabDef?.checkout);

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

  const accountOptions = useMemo(
    () => [
      { value: "", label: "全部收款账号" },
      ...(accountsQuery.data?.data.map((acc) => ({
        value: acc.id,
        label: accountChoiceLabel(acc, accountsQuery.data.data),
      })) ?? []),
    ],
    [accountsQuery.data],
  );

  const lookupController = useRef<AbortController | null>(null);
  const directLookup = useMutation({
    mutationFn: async (term: string) => {
      lookupController.current?.abort();
      const ctrl = new AbortController();
      lookupController.current = ctrl;
      if (resourceIdPattern.test(term)) {
        const res = await result(
          api.getAdministratorOrder({ path: { orderId: term }, signal: ctrl.signal }),
        );
        return res.data.order_id;
      }
      return null;
    },
    onSuccess: (foundId, term) => {
      if (foundId) {
        void navigate(`/orders/${encodeURIComponent(foundId)}`);
      } else {
        control.setKeyword(term);
      }
    },
    onError: (err, term) => {
      if ((err as { name?: string })?.name === "AbortError") return;
      control.setKeyword(term);
    },
  });

  function handleSearchSubmit(raw: string) {
    let cleaned: string;
    try {
      cleaned = normalizeKeyword(raw);
      setKeywordError(null);
    } catch (err) {
      setKeywordError(err instanceof Error ? err.message : "搜索关键词无效");
      return;
    }
    if (resourceIdPattern.test(cleaned)) {
      directLookup.mutate(cleaned);
      return;
    }
    control.setKeyword(cleaned);
  }

  function handleTabChange(tabId: string) {
    const target = STATUS_TABS.find((t) => t.id === tabId);
    if (!target) return;
    control.update({
      payment: target.payment,
      checkout: target.checkout,
    });
  }

  const hasAnyFilter = Boolean(
    control.query.q ||
      filters.payment ||
      filters.checkout ||
      filterSiteId ||
      alipayAccountId ||
      control.query.createdFrom ||
      control.query.createdTo,
  );

  const rows = query.data?.data ?? [];

  function toggleSort(field: "created_at" | "payable_amount_cents") {
    const nextOrder =
      control.query.sortBy === field && control.query.sortOrder === "desc"
        ? "asc"
        : "desc";
    control.setSort(field, nextOrder);
  }

  const { recordAttrs, rememberBeforeLeave, clearRecent } = useListReturnRestoration({
    ready: Boolean(query.data) && !query.isPlaceholderData,
  });

  const currentSortValue = `${control.query.sortBy}:${control.query.sortOrder}`;
  const isDefaultSort = currentSortValue === "created_at:desc";
  const sortOptions = [
    { value: "created_at:desc", label: "最新创建" },
    { value: "created_at:asc", label: "最早创建" },
    { value: "payable_amount_cents:desc", label: "金额从高到低" },
    { value: "payable_amount_cents:asc", label: "金额从低到高" },
  ] as const;

  const activeChips: ActiveFilterChip[] = [];
  if (!isDefaultSort) {
    const sortLabel = sortOptions.find((o) => o.value === currentSortValue)?.label;
    if (sortLabel) {
      activeChips.push({
        key: "sort",
        label: `排序：${sortLabel}`,
        onRemove: () => control.update({ sort_by: null, sort_order: null }),
      });
    }
  }
  if (!workspaceClientId && filterSiteId) {
    const label = siteOptions.find((o) => o.value === filterSiteId)?.label ?? filterSiteId;
    activeChips.push({
      key: "site",
      label: `网站：${label}`,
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
  if (filters.checkout && !checkoutOwnedByTab) {
    const label = CHECKOUT_OPTIONS.find((o) => o.value === filters.checkout)?.label ?? filters.checkout;
    activeChips.push({
      key: "checkout",
      label: `收银台：${label}`,
      onRemove: () =>
        control.update({
          checkout: null,
          ...(filters.payment === "UNPAID" ? { payment: null } : {}),
        }),
    });
  }
  if (!workspaceClientId && alipayAccountId) {
    const label = accountOptions.find((o) => o.value === alipayAccountId)?.label ?? alipayAccountId;
    activeChips.push({
      key: "account",
      label: `账号：${label}`,
      onRemove: () => control.update({ alipay_account_id: null }),
    });
  }

  function SortIndicator({ field }: { field: "created_at" | "payable_amount_cents" }) {
    if (control.query.sortBy !== field) {
      return <ArrowUpDown className="size-3.5 text-muted-foreground/60" />;
    }
    return control.query.sortOrder === "asc" ? (
      <ArrowUp className="size-3.5 text-foreground" />
    ) : (
      <ArrowDown className="size-3.5 text-foreground" />
    );
  }

  return (
    <PageShell width="xl">
      <MobileHeaderActions>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="刷新"
          title="刷新"
          disabled={query.isFetching}
          onClick={() => {
            clearRecent();
            void query.refetch();
          }}
        >
          <RefreshCw
            aria-hidden="true"
            className={query.isFetching ? "animate-spin" : undefined}
          />
        </Button>
        {!workspaceClientId && (
          <TestPaymentButton
            variant="ghost"
            size="icon"
            iconOnly
            aria-label="发起测试收款"
            title="发起测试收款"
          >
            发起测试收款
          </TestPaymentButton>
        )}
      </MobileHeaderActions>
      {!workspaceClientId && (
        <PageHeader
          title="交易订单"
          description="检索全部业务订单、核查支付宝入账匹配凭证或导出对账报表。"
          hideActionsOnMobile
          actions={
            <>
              <OrderExport
                query={control.apiQuery}
                payment={filters.payment}
                checkout={filters.checkout}
                clientId={workspaceClientId ?? filterSiteId ?? null}
                accountId={alipayAccountId}
              />
              <PageRefreshButton
                busy={query.isFetching}
                onClick={() => {
                  clearRecent();
                  void query.refetch();
                }}
              />
              <TestPaymentButton size="sm" variant="default">
                发起测试收款
              </TestPaymentButton>
            </>
          }
        />
      )}

      {/* Row 1: Status Tabs (+ Site Export/Refresh when inside Site Workspace) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={activeTab} onValueChange={handleTabChange} className="mobile-tabs-scroll">
          <TabsList className="flex-wrap">
            {STATUS_TABS.map((tab) => (
              <TabsTrigger key={tab.id} value={tab.id}>
                {tab.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>

        {workspaceClientId && !compactViewport && (
          <div data-page-header-actions="" className="flex items-center gap-2">
            <OrderExport
              query={control.apiQuery}
              payment={filters.payment}
              checkout={filters.checkout}
              clientId={workspaceClientId}
              accountId={alipayAccountId}
            />
            <PageRefreshButton
              busy={query.isFetching}
              onClick={() => void query.refetch()}
            />
          </div>
        )}
      </div>

      {/* Row 2: Unified Search + Filter Sheet (mobile < md) / Inline Faceted Pills (md+) */}
      <div className="flex items-center gap-2 md:flex-wrap">
        <TableSearchBar
          value={keywordDraft}
          committedValue={control.query.q}
          placeholder={compactViewport ? "搜索商品名或单号…" : "搜索商品名、单号或 UUID…"}
          className="min-w-0 flex-1 md:flex-none"
          onChange={(val) => {
            setKeywordDraft(val);
            if (keywordError) setKeywordError(null);
          }}
          onSubmit={handleSearchSubmit}
          onClear={() => {
            setKeywordDraft("");
            setKeywordError(null);
            control.setKeyword("");
          }}
        />

        <MobileFilterSheet
          title="筛选交易订单"
          activeCount={
            Number(Boolean(filterSiteId)) +
            Number(Boolean(control.query.createdFrom || control.query.createdTo)) +
            Number(Boolean(filters.checkout && !checkoutOwnedByTab)) +
            Number(Boolean(!workspaceClientId && alipayAccountId)) +
            Number(!isDefaultSort)
          }
          sort={{
            value: currentSortValue,
            options: sortOptions,
            onChange: (val) => {
              const [field, order] = val.split(":");
              if (field === "created_at" && order === "desc") {
                control.update({ sort_by: null, sort_order: null });
              } else {
                control.update({ sort_by: field ?? null, sort_order: order ?? null });
              }
            },
          }}
          onReset={() => {
            control.update({
              site: null,
              created_from: null,
              created_to: null,
              ...(checkoutOwnedByTab ? {} : { checkout: null }),
              alipay_account_id: null,
              sort_by: null,
              sort_order: null,
            });
          }}
        >
          {!workspaceClientId && siteOptions.length > 2 && (
            <FacetedFilter
              title="商户网站"
              value={filterSiteId ?? ""}
              options={siteOptions}
              searchable
              onChange={(val) => control.update({ site: val || null })}
            />
          )}

          <DateRangeFilter
            label="创建日期"
            from={control.query.createdFrom}
            to={control.query.createdTo}
            onChange={({ from, to }) =>
              control.update({ created_from: from, created_to: to })
            }
          />

          <FacetedFilter
            title="收银台"
            value={filters.checkout ?? ""}
            options={CHECKOUT_OPTIONS}
            onChange={(val) =>
              control.update({
                checkout: val || null,
                ...(!val && filters.payment === "UNPAID" ? { payment: null } : {}),
              })
            }
          />

          {!workspaceClientId && accountOptions.length > 1 && (
            <FacetedFilter
              title="收款账号"
              value={alipayAccountId ?? ""}
              options={accountOptions}
              searchable
              onChange={(val) => control.update({ alipay_account_id: val || null })}
            />
          )}
        </MobileFilterSheet>

        {compactViewport && (
          <div className="flex shrink-0 items-center">
            <OrderExport
              iconOnlyOnMobile
              query={control.apiQuery}
              payment={filters.payment}
              checkout={filters.checkout}
              clientId={workspaceClientId ?? filterSiteId ?? null}
              accountId={alipayAccountId}
            />
          </div>
        )}

        {hasAnyFilter && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="hidden text-muted-foreground hover:text-foreground md:inline-flex"
            onClick={() => {
              setKeywordDraft("");
              setSearch(new URLSearchParams(), { replace: true });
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
          setSearch(new URLSearchParams(), { replace: true });
        }}
      />

      {keywordError && (
        <p role="alert" className="-mt-2 text-xs text-destructive">
          {keywordError}
        </p>
      )}

      <ErrorNotice error={query.error} retry={() => void query.refetch()} />

      {/* High-Signal 6-Column Data Table */}
      {!(query.isError && rows.length === 0) && (
      <div className="relative overflow-hidden rounded-xl border bg-card shadow-[0_1px_2px_0_oklch(0_0_0/4%)] dark:shadow-none">
        {query.isFetching && !query.isPending && (
          <div aria-hidden="true" className="admin-progress-line absolute inset-x-0 top-0 z-10" />
        )}
        {query.isPending ? (
          <div className="flex flex-col gap-3 p-6">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        ) : rows.length === 0 ? (
          <div className="py-12">
            <Empty>
              <EmptyHeader>
                <EmptyTitle>
                  {hasAnyFilter ? "没有符合当前筛选条件的订单" : "暂无交易订单"}
                </EmptyTitle>
                <EmptyDescription>
                  {hasAnyFilter
                    ? "可以调整状态页签、日期区间或清空关键词重试。"
                    : "业务网站调用 API 或发起测试收款后，订单会实时记录在这里。"}
                </EmptyDescription>
              </EmptyHeader>
              {hasAnyFilter && (
                <EmptyContent>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setKeywordDraft("");
                      setSearch(new URLSearchParams(), { replace: true });
                    }}
                  >
                    清空全部筛选
                  </Button>
                </EmptyContent>
              )}
            </Empty>
          </div>
        ) : (
          <>
            <div className={cn("divide-y transition-opacity duration-(--motion-base) md:hidden", query.isPlaceholderData && "opacity-60")} data-mobile-orders>
              {rows.map((order) => {
                const detailHref = `/orders/${encodeURIComponent(order.order_id)}`;
                const offsetCents =
                  order.payable_amount_cents - order.requested_amount_cents;
                return (
                  <Link
                    key={order.order_id}
                    to={detailHref}
                    {...recordAttrs(order.order_id)}
                    onClick={() => rememberBeforeLeave(order.order_id, undefined, order.product_name)}
                    className="flex flex-col gap-2 px-4 py-3.5 transition-colors active:bg-muted/50"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="line-clamp-2 text-sm font-medium text-foreground">
                          {order.product_name}
                        </div>
                        <div className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
                          {order.merchant_order_no}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-start gap-1.5 text-right tabular-nums">
                        <div>
                          <div className="text-sm font-semibold text-foreground">
                            {money(order.payable_amount_cents)}
                          </div>
                          {offsetCents !== 0 && (
                            <Badge
                              variant="secondary"
                              className="mt-0.5 h-4 rounded px-1 py-0 text-[10px] font-normal"
                            >
                              {offsetCents > 0 ? `+${money(offsetCents)}` : money(offsetCents)}
                            </Badge>
                          )}
                        </div>
                        <ChevronRight className="mt-0.5 size-4 text-muted-foreground/45" aria-hidden="true" />
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                      <OrderStatusPill
                        paymentStatus={order.payment.status}
                        checkoutStatus={order.checkout.status}
                        refundMarked={order.refund_mark.marked}
                      />
                      <span className="truncate tabular-nums">
                        {!workspaceClientId && (order.site_name ?? order.api_client_id)
                          ? `${order.site_name ?? order.api_client_id} · `
                          : ""}
                        {dateTime(order.created_at).slice(5)}
                      </span>
                    </div>
                  </Link>
                );
              })}
            </div>
            <div className={cn("hidden transition-opacity duration-(--motion-base) md:block", query.isPlaceholderData && "opacity-60")}>
              <Table className="table-fixed">
            <TableHeader>
              <TableRow className="bg-muted/25 hover:bg-muted/25">
                <TableHead className="w-auto pl-4">订单 / 商品</TableHead>
                <TableHead
                  aria-sort={
                    control.query.sortBy === "payable_amount_cents"
                      ? control.query.sortOrder === "asc"
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                  className="w-28 pr-4 text-right sm:w-32 sm:pr-3 xl:w-44"
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="-mr-2 font-medium text-muted-foreground hover:text-foreground"
                    onClick={() => toggleSort("payable_amount_cents")}
                  >
                    应付金额
                    <SortIndicator field="payable_amount_cents" />
                  </Button>
                </TableHead>
                <TableHead className="hidden w-32 sm:table-cell sm:pl-3 xl:w-36">状态</TableHead>
                <TableHead className="hidden w-40 xl:table-cell">
                  {workspaceClientId ? "收款渠道" : "网站与收款渠道"}
                </TableHead>
                <TableHead
                  aria-sort={
                    control.query.sortBy === "created_at"
                      ? control.query.sortOrder === "asc"
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                  className="hidden w-32 text-right md:table-cell xl:w-36"
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="-mr-2 font-medium text-muted-foreground hover:text-foreground"
                    onClick={() => toggleSort("created_at")}
                  >
                    创建时间
                    <SortIndicator field="created_at" />
                  </Button>
                </TableHead>
                <TableHead className="hidden w-10 pr-4 sm:table-cell" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((order) => {
                const detailHref = `/orders/${encodeURIComponent(order.order_id)}`;
                const offsetCents =
                  order.payable_amount_cents - order.requested_amount_cents;
                return (
                  <TableRow
                    key={order.order_id}
                    {...recordAttrs(order.order_id)}
                    className="group cursor-pointer"
                    onClick={(event) => {
                      if (shouldIgnoreRowClick(event)) return;
                      rememberBeforeLeave(order.order_id, undefined, order.product_name);
                      void navigate(detailHref);
                    }}
                  >
                    <TableCell className="min-w-0 overflow-hidden pl-4">
                      <Link
                        to={detailHref}
                        title={order.product_name}
                        onClick={() => rememberBeforeLeave(order.order_id, undefined, order.product_name)}
                        className="flex min-h-6 items-center truncate font-medium text-foreground group-hover:underline"
                      >
                        <span className="truncate">{order.product_name}</span>
                      </Link>
                      <div className="flex min-w-0 items-center gap-1 font-mono text-xs text-muted-foreground">
                        {!workspaceClientId && (
                          <>
                            <span
                              title={order.site_name ?? order.api_client_id}
                              className="max-w-22 shrink-0 truncate font-sans xl:hidden"
                            >
                              {order.site_name ?? order.api_client_id}
                            </span>
                            <span aria-hidden="true" className="shrink-0 font-sans text-muted-foreground/50 xl:hidden">
                              ·
                            </span>
                          </>
                        )}
                        <CopyableText
                          value={order.merchant_order_no}
                          label="复制商户订单号"
                        >
                          {order.merchant_order_no}
                        </CopyableText>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 sm:hidden">
                        <OrderStatusPill
                          paymentStatus={order.payment.status}
                          checkoutStatus={order.checkout.status}
                          refundMarked={order.refund_mark.marked}
                        />
                        <span className="text-[11px] text-muted-foreground tabular-nums">
                          {dateTime(order.created_at).slice(5)}
                        </span>
                      </div>
                    </TableCell>

                    <TableCell className="pr-4 text-right whitespace-nowrap tabular-nums sm:pr-3">
                      <div className="font-semibold text-foreground">
                        {money(order.payable_amount_cents)}
                      </div>
                      {offsetCents !== 0 && (
                        <div className="mt-0.5 flex items-center justify-end gap-1 text-[11px] text-muted-foreground">
                          <span className="hidden sm:inline">
                            原价 {money(order.requested_amount_cents)}
                          </span>
                          <Badge
                            variant="secondary"
                            className="h-4 shrink-0 rounded px-1 py-0 text-[10px] font-normal"
                          >
                            {offsetCents > 0 ? `+${money(offsetCents)}` : money(offsetCents)}
                          </Badge>
                        </div>
                      )}
                    </TableCell>

                    <TableCell className="hidden whitespace-normal sm:table-cell sm:pl-3">
                      <OrderStatusPill
                        paymentStatus={order.payment.status}
                        checkoutStatus={order.checkout.status}
                        refundMarked={order.refund_mark.marked}
                      />
                    </TableCell>

                    <TableCell className="hidden min-w-0 overflow-hidden xl:table-cell">
                      {!workspaceClientId && (
                        <div className="truncate text-sm">
                          <SiteHoverLink
                            clientId={order.api_client_id}
                            name={order.site_name}
                            className="font-medium text-foreground hover:underline"
                          />
                        </div>
                      )}
                      <div className="truncate text-xs text-muted-foreground">
                        <AccountHoverLink
                          accountId={order.alipay_account_id}
                          name={order.alipay_account_name}
                          className="text-muted-foreground hover:text-foreground hover:underline"
                        />
                      </div>
                    </TableCell>

                    <TableCell className="hidden text-right text-xs text-muted-foreground tabular-nums md:table-cell">
                      <div>{dateTime(order.created_at).slice(5)}</div>
                      {order.payment.status === "CONFIRMED" && order.payment_confirmed_at && (
                        <div className="truncate text-[11px] text-emerald-700 dark:text-emerald-400">
                          确认 {dateTime(order.payment_confirmed_at).slice(5)}
                        </div>
                      )}
                    </TableCell>

                    <TableCell className="hidden pr-4 text-right sm:table-cell">
                      <Link
                        to={detailHref}
                        aria-label={`查看订单 ${order.product_name}`}
                        className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      >
                        <ChevronRight className="size-4 transition-transform group-hover:translate-x-0.5" />
                      </Link>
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
    </PageShell>
  );
}
