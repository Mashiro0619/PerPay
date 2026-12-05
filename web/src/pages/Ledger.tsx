import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronRight,
  Link2,
  RefreshCw,
  X,
} from "lucide-react";
import { useSearchParams } from "react-router";
import { api, result, type AdminLedgerSummary } from "@/api/client";
import { useOptionalSystemStatus } from "@/features/system-status";
import { accountChoiceLabel, alipayAccountsQuery } from "@/lib/alipay-accounts";
import { useCursor } from "@/lib/cursor";
import { dateTime, money, resourceIdPattern } from "@/lib/format";
import { label } from "@/lib/labels";
import {
  DEFAULT_LEDGER_DIRECTION,
  LEDGER_DATE_FIELDS,
  LEDGER_SORT_FIELDS,
  LEDGER_STATES,
  readLedgerFilters,
} from "@/lib/ledger-filters";
import { retainListData } from "@/lib/list-placeholder";
import { useListQuery } from "@/lib/list-query";
import { useListReturnRestoration } from "@/lib/list-return";
import { cn } from "@/lib/utils";
import { Link, useNavigate } from "@/navigation";
import { DateRangeFilter } from "@/components/admin/date-range-filter";
import { AccountHoverLink, SiteHoverLink } from "@/components/admin/entity-hover-cards";
import { AmountRangePopover, FacetedFilter } from "@/components/admin/faceted-filter";
import { MobileHeaderActions } from "@/components/admin/mobile-chrome-context";
import { ActiveFilterChipsStrip, type ActiveFilterChip } from "@/components/admin/mobile-filter-controls";
import { MobileFilterSheet } from "@/components/admin/mobile-filter-sheet";
import { SwipeActionButton, SwipeActionRow, SwipeRowGroup } from "@/components/admin/swipe-action-row";
import { CopyableText, shouldIgnoreRowClick } from "@/components/admin/page-shell";
import { TableSearchBar } from "@/components/admin/search-bar";
import { StatusPill } from "@/components/admin/status-pill";
import { CursorPagination } from "@/components/cursor-pagination";
import { AccountLedgerFreshness } from "@/components/ledger-freshness";
import { ErrorNotice } from "@/components/request-state";
import { FinancialDialog } from "@/pages/FinancialDialog";
import { useSuccessToast } from "@/components/Feedback";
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

const LEDGER_VIEWS = [
  { id: "CREDIT", label: "全部收入", direction: "CREDIT", association: "" },
  { id: "UNMATCHED_CREDIT", label: "未关联收入", direction: "CREDIT", association: "UNMATCHED" },
  { id: "MATCHED_CREDIT", label: "已关联收入", direction: "CREDIT", association: "MATCHED" },
  { id: "DEBIT", label: "支出流水 (-)", direction: "DEBIT", association: "" },
  { id: "ALL", label: "全部流水", direction: "ALL", association: "" },
] as const;

const STATE_OPTIONS = [
  { value: "", label: "全部处理状态" },
  ...LEDGER_STATES.map((value) => ({ value, label: label(value) })),
];

const DEBIT_STATE_OPTIONS = [
  { value: "", label: "全部处理状态" },
  { value: "UNALLOCATED", label: label("UNALLOCATED") },
  { value: "CONFLICT", label: label("CONFLICT") },
  { value: "ISOLATED", label: label("ISOLATED") },
  { value: "IGNORED", label: label("IGNORED") },
];

const ASSOCIABLE_STATES = new Set(["UNALLOCATED", "CANDIDATE", "CONFLICT"]);

function isEntryAssociable(entry: AdminLedgerSummary): boolean {
  return (
    entry.direction === "CREDIT" &&
    !entry.active_match &&
    entry.active_match_count === 0 &&
    entry.content_consistent &&
    entry.amount_cents !== null &&
    entry.states.some((s) => ASSOCIABLE_STATES.has(s))
  );
}

export default function Ledger() {
  return <LedgerList />;
}

export function LedgerList({
  onManual,
}: {
  onManual?: (trigger: HTMLButtonElement | null) => void;
}) {
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  const successToast = useSuccessToast();
  const direction = search.get("direction") || DEFAULT_LEDGER_DIRECTION;
  const association = search.get("association_status") ?? "";
  const control = useListQuery(
    LEDGER_SORT_FIELDS,
    "occurred_at",
    "desc",
    LEDGER_DATE_FIELDS,
  );
  const pagination = useCursor();
  const system = useOptionalSystemStatus();
  const accountsQuery = useQuery(alipayAccountsQuery);

  const [quickAssociateEntry, setQuickAssociateEntry] =
    useState<AdminLedgerSummary | null>(null);
  const [keywordDraft, setKeywordDraft] = useState(control.query.q);
  useEffect(() => {
    setKeywordDraft(control.query.q);
  }, [control.query.q]);

  let filters: ReturnType<typeof readLedgerFilters> | undefined;
  let filterError: Error | undefined;
  try {
    filters = readLedgerFilters(search);
  } catch (err) {
    filterError =
      err instanceof Error ? err : new Error("流水筛选条件无效。", { cause: err });
  }

  const query = useQuery({
    ...retainListData(
      [
        "administrator-ledger",
        filters?.direction,
        filters?.state,
        filters?.association_status,
        filters?.alipay_account_id,
        filters?.has_reversals,
        filters?.associated_from,
        filters?.associated_to,
        filters?.min_amount_cents,
        filters?.max_amount_cents,
      ],
      control.query,
    ),
    queryKey: [
      "administrator-ledger",
      filters,
      pagination.cursor,
      filterError?.message,
    ],
    enabled: !filterError,
    queryFn: ({ signal }) =>
      result(
        api.listAdministratorLedgerEntries({
          signal,
          query: {
            ...filters,
            limit: 20,
            ...(pagination.cursor ? { cursor: pagination.cursor } : {}),
          },
        }),
      ),
  });

  const { recordAttrs, rememberBeforeLeave, clearRecent } = useListReturnRestoration({
    ready: Boolean(query.data) && !query.isPlaceholderData,
  });

  const activeView = useMemo(() => {
    const found = LEDGER_VIEWS.find(
      (v) => v.direction === direction && v.association === association,
    );
    return found?.id ?? "CUSTOM";
  }, [direction, association]);

  const lookupController = useRef<AbortController | null>(null);
  const directLookup = useMutation({
    mutationFn: async (term: string) => {
      lookupController.current?.abort();
      const ctrl = new AbortController();
      lookupController.current = ctrl;
      const res = await result(
        api.getAdministratorLedgerEntry({ path: { ledgerEntryId: term }, signal: ctrl.signal }),
      );
      return res.data.ledger_entry_id;
    },
    onSuccess: (foundId) => {
      void navigate(
        `/reconciliation/transactions/${encodeURIComponent(foundId)}`,
        { global: true },
      );
    },
    onError: (err, term) => {
      if ((err as { name?: string })?.name === "AbortError") return;
      control.setKeyword(term);
    },
  });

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

  const hasReversalsParam = search.get("has_reversals");
  const associatedFrom = search.get("associated_from");
  const associatedTo = search.get("associated_to");

  const hasFilters = Boolean(
    control.query.q ||
      search.get("alipay_account_id") ||
      control.query.createdFrom ||
      control.query.createdTo ||
      search.get("state") ||
      search.has("min_amount_cents") ||
      search.has("max_amount_cents") ||
      hasReversalsParam !== null ||
      associatedFrom ||
      associatedTo ||
      activeView === "CUSTOM",
  );

  const visibleStateOptions =
    direction === "DEBIT" ? DEBIT_STATE_OPTIONS : STATE_OPTIONS;

  function refresh() {
    if (!filterError) void query.refetch();
    if (system) void system.status.refetch();
  }

  function handleViewChange(viewId: string) {
    const view = LEDGER_VIEWS.find((v) => v.id === viewId);
    if (!view) return;
    const currentState = search.get("state");
    const incompatibleState =
      (view.direction === "DEBIT" &&
        currentState &&
        ["CANDIDATE", "ALLOCATED"].includes(currentState)) ||
      (view.association === "MATCHED" &&
        currentState &&
        ["UNALLOCATED", "CANDIDATE", "ISOLATED", "IGNORED"].includes(currentState)) ||
      (view.association === "UNMATCHED" && currentState === "ALLOCATED");
    control.update({
      direction: view.direction === DEFAULT_LEDGER_DIRECTION ? null : view.direction,
      association_status: view.association || null,
      ...(incompatibleState ? { state: null } : {}),
    });
  }

  function toggleSort(field: "occurred_at" | "amount_cents") {
    const nextOrder =
      control.query.sortBy === field && control.query.sortOrder === "desc"
        ? "asc"
        : "desc";
    control.setSort(field, nextOrder);
  }

  function SortIndicator({ field }: { field: "occurred_at" | "amount_cents" }) {
    if (control.query.sortBy !== field) {
      return <ArrowUpDown className="size-3.5 text-muted-foreground/60" />;
    }
    return control.query.sortOrder === "asc" ? (
      <ArrowUp className="size-3.5 text-foreground" />
    ) : (
      <ArrowDown className="size-3.5 text-foreground" />
    );
  }

  const rows = query.data?.data ?? [];
  const currentSortValue = `${control.query.sortBy}:${control.query.sortOrder}`;
  const isDefaultSort = currentSortValue === "occurred_at:desc";
  const sortOptions = [
    { value: "occurred_at:desc", label: "最新入账" },
    { value: "occurred_at:asc", label: "最早入账" },
    { value: "amount_cents:desc", label: "金额从高到低" },
    { value: "amount_cents:asc", label: "金额从低到高" },
  ] as const;

  const toYuanChip = (cents: string | null) => {
    if (!cents) return "";
    const n = Number(cents);
    return Number.isFinite(n) ? (n / 100).toFixed(n % 100 === 0 ? 0 : 2) : "";
  };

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
  if (control.query.createdFrom || control.query.createdTo) {
    activeChips.push({
      key: "date",
      label: `入账：${control.query.createdFrom ?? "不限"} ~ ${control.query.createdTo ?? "不限"}`,
      onRemove: () => control.update({ occurred_from: null, occurred_to: null }),
    });
  }
  if (search.has("min_amount_cents") || search.has("max_amount_cents")) {
    const min = toYuanChip(search.get("min_amount_cents")) || "0";
    const max = toYuanChip(search.get("max_amount_cents"));
    activeChips.push({
      key: "amount",
      label: `金额：¥${min} ~ ${max ? `¥${max}` : "不限"}`,
      onRemove: () => control.update({ min_amount_cents: null, max_amount_cents: null }),
    });
  }
  const accountParam = search.get("alipay_account_id");
  if (accountParam) {
    const accLabel = accountOptions.find((o) => o.value === accountParam)?.label ?? accountParam;
    activeChips.push({
      key: "account",
      label: `账号：${accLabel}`,
      onRemove: () => control.update({ alipay_account_id: null }),
    });
  }
  const stateParam = search.get("state");
  if (stateParam) {
    const stateLabel = visibleStateOptions.find((o) => o.value === stateParam)?.label ?? stateParam;
    activeChips.push({
      key: "state",
      label: `状态：${stateLabel}`,
      onRemove: () => control.update({ state: null }),
    });
  }
  if (hasReversalsParam !== null) {
    activeChips.push({
      key: "reversals",
      label: hasReversalsParam === "true" ? "含撤销关联" : "不含撤销记录",
      onRemove: () => control.update({ has_reversals: null }),
    });
  }
  if (associatedFrom || associatedTo) {
    activeChips.push({
      key: "associated",
      label: `关联日期：${associatedFrom ?? "不限"} ~ ${associatedTo ?? "不限"}`,
      onRemove: () => control.update({ associated_from: null, associated_to: null }),
    });
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <MobileHeaderActions>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="刷新流水"
          title="刷新流水"
          disabled={query.isFetching}
          onClick={() => {
            clearRecent();
            refresh();
          }}
        >
          <RefreshCw
            aria-hidden="true"
            className={cn(query.isFetching && "animate-spin")}
          />
        </Button>
      </MobileHeaderActions>
      {/* View Tabs + Inline Scan Freshness & Refresh */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <Tabs value={activeView} onValueChange={handleViewChange} className="mobile-tabs-scroll">
          <TabsList className="flex-wrap">
            {LEDGER_VIEWS.map((view) => (
              <TabsTrigger key={view.id} value={view.id}>
                {view.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <AccountLedgerFreshness accountId={filters?.alipay_account_id} />
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="hidden md:inline-flex"
            disabled={query.isFetching}
            onClick={() => {
              clearRecent();
              refresh();
            }}
          >
            <RefreshCw
              data-icon="inline-start"
              className={cn(query.isFetching && "animate-spin")}
            />
            刷新列表
          </Button>
          {onManual && (
            <Button
              type="button"
              size="xs"
              onClick={(e) => onManual(e.currentTarget)}
            >
              <Link2 data-icon="inline-start" />
              人工关联收款
            </Button>
          )}
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="flex items-center gap-2 md:flex-wrap">
        <TableSearchBar
          value={keywordDraft}
          committedValue={control.query.q}
          placeholder="搜索支付宝单号、对方账号、备注…"
          className="min-w-0 flex-1 md:flex-none"
          onChange={setKeywordDraft}
          onSubmit={(raw) => {
            const trimmed = raw.trim();
            if (resourceIdPattern.test(trimmed)) {
              directLookup.mutate(trimmed);
              return;
            }
            control.setKeyword(trimmed);
          }}
          onClear={() => {
            setKeywordDraft("");
            control.setKeyword("");
          }}
        />

        <MobileFilterSheet
          title="筛选支付宝流水"
          activeCount={
            Number(Boolean(control.query.createdFrom || control.query.createdTo)) +
            Number(Boolean(search.has("min_amount_cents") || search.has("max_amount_cents"))) +
            Number(Boolean(search.get("alipay_account_id"))) +
            Number(Boolean(search.get("state"))) +
            Number(hasReversalsParam !== null) +
            Number(Boolean(associatedFrom || associatedTo)) +
            Number(!isDefaultSort)
          }
          sort={{
            value: currentSortValue,
            options: sortOptions,
            onChange: (val) => {
              const [field, order] = val.split(":");
              if (field === "occurred_at" && order === "desc") {
                control.update({ sort_by: null, sort_order: null });
              } else {
                control.update({ sort_by: field ?? null, sort_order: order ?? null });
              }
            },
          }}
          onReset={() => {
            control.update({
              occurred_from: null,
              occurred_to: null,
              min_amount_cents: null,
              max_amount_cents: null,
              alipay_account_id: null,
              state: null,
              has_reversals: null,
              associated_from: null,
              associated_to: null,
              sort_by: null,
              sort_order: null,
            });
          }}
        >
          <DateRangeFilter
            label="入账日期"
            from={control.query.createdFrom}
            to={control.query.createdTo}
            onChange={({ from, to }) =>
              control.update({ occurred_from: from, occurred_to: to })
            }
          />

          <AmountRangePopover
            minCents={search.get("min_amount_cents")}
            maxCents={search.get("max_amount_cents")}
            onApply={(vals) => control.update(vals)}
          />

          {accountOptions.length > 1 && (
            <FacetedFilter
              title="收款账号"
              value={search.get("alipay_account_id") ?? ""}
              options={accountOptions}
              searchable
              onChange={(val) => control.update({ alipay_account_id: val || null })}
            />
          )}

          <FacetedFilter
            title="处理状态"
            value={search.get("state") ?? ""}
            options={visibleStateOptions}
            onChange={(val) => control.update({ state: val || null })}
          />
        </MobileFilterSheet>

        {hasReversalsParam !== null && (
          <Badge variant="secondary" className="hidden gap-1 pr-1 font-normal md:inline-flex">
            <span>{hasReversalsParam === "true" ? "含撤销关联记录" : "不含撤销记录"}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="清除撤销记录筛选"
              className="size-5"
              onClick={() => control.update({ has_reversals: null })}
            >
              <X className="size-3" />
            </Button>
          </Badge>
        )}

        {(associatedFrom || associatedTo) && (
          <Badge variant="secondary" className="hidden gap-1 pr-1 font-normal tabular-nums md:inline-flex">
            <span>
              关联日期：{associatedFrom ?? "不限"} ~ {associatedTo ?? "不限"}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="清除关联日期筛选"
              className="size-5"
              onClick={() => control.update({ associated_from: null, associated_to: null })}
            >
              <X className="size-3" />
            </Button>
          </Badge>
        )}

        {hasFilters && (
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
            重置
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

      {filterError ? (
        <ErrorNotice error={filterError} />
      ) : (
        <ErrorNotice error={query.error} retry={() => void query.refetch()} />
      )}

      {/* Bank-Statement Clarity Table */}
      {!filterError && !(query.isError && rows.length === 0) && (
      <div className="relative overflow-hidden rounded-xl border bg-card shadow-[0_1px_2px_0_oklch(0_0_0/4%)] dark:shadow-none">
        {query.isFetching && !query.isPending && (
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
                  {hasFilters ? "没有符合当前筛选的支付宝流水" : "暂无支付宝账单流水"}
                </EmptyTitle>
                <EmptyDescription>
                  {hasFilters
                    ? "调整入账日期、金额范围或收支分类后再试。"
                    : "支付宝收款账号成功开启开放平台自动查账后，收支记录将实时同步到这里。"}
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
                    清空全部筛选
                  </Button>
                </EmptyContent>
              )}
            </Empty>
          </div>
        ) : (
          <>
            <SwipeRowGroup
              className={cn(
                "divide-y transition-opacity duration-(--motion-base) md:hidden",
                query.isPlaceholderData && "opacity-60",
              )}
            >
              <div data-mobile-ledger className="divide-y">
                {rows.map((entry) => {
                  const detailHref = `/reconciliation/transactions/${encodeURIComponent(entry.ledger_entry_id)}`;
                  const isCredit = entry.direction === "CREDIT";
                  const isDebit = entry.direction === "DEBIT";
                  const canQuickLink = isEntryAssociable(entry);
                  const entryTitle =
                    entry.other_account ||
                    entry.memo ||
                    (isCredit ? "支付宝收款" : isDebit ? "支付宝支出" : "方向有争议");
                  return (
                    <SwipeActionRow
                      key={entry.ledger_entry_id}
                      disabled={!canQuickLink}
                      actionsLabel={`${entryTitle} 快捷操作`}
                      actions={
                        canQuickLink ? (
                          <>
                            <SwipeActionButton
                              tone="primary"
                              aria-label={`关联订单：${entryTitle}`}
                              onClick={() => setQuickAssociateEntry(entry)}
                            >
                              <Link2 aria-hidden="true" />
                              关联订单
                            </SwipeActionButton>
                            <SwipeActionButton
                              tone="neutral"
                              aria-label={`查看详情：${entryTitle}`}
                              onClick={() => {
                                rememberBeforeLeave(entry.ledger_entry_id, undefined, entryTitle);
                                void navigate(detailHref, { global: true });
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
                        {...recordAttrs(entry.ledger_entry_id)}
                        className="flex cursor-pointer flex-col gap-2 bg-card px-4 py-3.5 transition-colors active:bg-muted/50"
                        onClick={(event) => {
                          if (shouldIgnoreRowClick(event)) return;
                          rememberBeforeLeave(entry.ledger_entry_id, undefined, entryTitle);
                          void navigate(detailHref, { global: true });
                        }}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <Link
                              global
                              to={detailHref}
                              onClick={() =>
                                rememberBeforeLeave(entry.ledger_entry_id, undefined, entryTitle)
                              }
                              className="block truncate text-sm font-medium text-foreground"
                            >
                              {entryTitle}
                            </Link>
                            <div className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
                              {entry.external_event_id}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1 text-right tabular-nums">
                            {entry.amount_cents !== null ? (
                              <span
                                className={cn(
                                  "text-sm font-semibold",
                                  isCredit
                                    ? "text-emerald-700 dark:text-emerald-400"
                                    : "text-foreground",
                                )}
                              >
                                {isCredit ? "+" : isDebit ? "-" : ""}
                                {money(entry.amount_cents)}
                              </span>
                            ) : !entry.content_consistent ? (
                              <span className="text-xs font-medium text-destructive dark:text-red-300">
                                金额有争议
                              </span>
                            ) : (
                              <StatusPill tone="danger">金额有争议</StatusPill>
                            )}
                            <ChevronRight
                              className="size-4 text-muted-foreground/45"
                              aria-hidden="true"
                            />
                          </div>
                        </div>
                        {entry.memo && entry.other_account && (
                          <div className="truncate text-xs text-muted-foreground">
                            备注：{entry.memo}
                          </div>
                        )}
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            {entry.active_match ? (
                              <>
                                <StatusPill tone="success">已关联</StatusPill>
                                <span className="max-w-36 truncate text-foreground">
                                  {entry.active_match.product_name ??
                                    entry.active_match.merchant_order_no}
                                </span>
                              </>
                            ) : !entry.content_consistent ? (
                              <StatusPill tone="danger">
                                {entry.direction === null ? "方向有争议" : "内容有争议"}
                              </StatusPill>
                            ) : isDebit ? (
                              <span className="text-xs text-muted-foreground">无需关联</span>
                            ) : canQuickLink ? (
                              <>
                                <StatusPill tone="warning">未关联</StatusPill>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className="h-8 px-2.5 text-xs"
                                  onClick={() => setQuickAssociateEntry(entry)}
                                >
                                  <Link2 data-icon="inline-start" />
                                  关联订单
                                </Button>
                              </>
                            ) : (
                              <StatusPill tone="neutral">
                                {entry.states[0] ? label(entry.states[0]) : "—"}
                              </StatusPill>
                            )}
                          </div>
                          {entry.occurred_at && (
                            <span className="shrink-0 tabular-nums">
                              {dateTime(entry.occurred_at).slice(5)}
                            </span>
                          )}
                        </div>
                      </div>
                    </SwipeActionRow>
                  );
                })}
              </div>
            </SwipeRowGroup>
            <div className={cn("hidden transition-opacity duration-(--motion-base) md:block", query.isPlaceholderData && "opacity-60")}>
              <Table className="table-fixed">
            <TableHeader>
              <TableRow className="bg-muted/25 hover:bg-muted/25">
                <TableHead className="w-auto pl-4">交易对方 / 支付宝流水号</TableHead>
                <TableHead className="w-28 pr-4 text-right sm:pr-3">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="-mr-2 font-medium text-muted-foreground hover:text-foreground"
                    onClick={() => toggleSort("amount_cents")}
                  >
                    收支金额
                    <SortIndicator field="amount_cents" />
                  </Button>
                </TableHead>
                <TableHead className="hidden w-56 sm:table-cell sm:pl-3 lg:w-64">对账关联订单</TableHead>
                <TableHead className="hidden w-36 xl:table-cell">收款账号</TableHead>
                <TableHead className="hidden w-28 text-right md:table-cell">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="-mr-2 font-medium text-muted-foreground hover:text-foreground"
                    onClick={() => toggleSort("occurred_at")}
                  >
                    交易时间
                    <SortIndicator field="occurred_at" />
                  </Button>
                </TableHead>
                <TableHead className="hidden w-10 pr-4 sm:table-cell" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((entry) => {
                const detailHref = `/reconciliation/transactions/${encodeURIComponent(entry.ledger_entry_id)}`;
                const isCredit = entry.direction === "CREDIT";
                const isDebit = entry.direction === "DEBIT";
                const canQuickLink = isEntryAssociable(entry);

                return (
                  <TableRow
                    key={entry.ledger_entry_id}
                    {...recordAttrs(entry.ledger_entry_id)}
                    className="group cursor-pointer"
                    onClick={(event) => {
                      if (shouldIgnoreRowClick(event)) return;
                      rememberBeforeLeave(
                        entry.ledger_entry_id,
                        undefined,
                        entry.other_account || entry.memo || entry.external_event_id,
                      );
                      void navigate(detailHref, { global: true });
                    }}
                  >
                    <TableCell className="min-w-0 overflow-hidden pl-4">
                      <Link
                        global
                        to={detailHref}
                        onClick={() =>
                          rememberBeforeLeave(
                            entry.ledger_entry_id,
                            undefined,
                            entry.other_account || entry.memo || entry.external_event_id,
                          )
                        }
                        className="flex min-h-6 items-center truncate font-medium text-foreground group-hover:underline"
                      >
                        <span className="truncate">
                          {entry.other_account ||
                            entry.memo ||
                            (isCredit ? "支付宝收款" : isDebit ? "支付宝支出" : "方向有争议")}
                        </span>
                      </Link>
                      <div className="flex min-w-0 items-center font-mono text-xs text-muted-foreground">
                        <CopyableText
                          value={entry.external_event_id}
                          label="复制支付宝流水号"
                        >
                          {entry.external_event_id}
                        </CopyableText>
                      </div>
                      {entry.memo && entry.other_account && (
                        <div className="truncate text-xs text-muted-foreground">
                          备注：{entry.memo}
                        </div>
                      )}
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 sm:hidden">
                        {entry.active_match ? (
                          <StatusPill tone="success">已关联</StatusPill>
                        ) : !entry.content_consistent ? (
                          <StatusPill tone="danger">
                            {entry.direction === null ? "方向有争议" : "内容有争议"}
                          </StatusPill>
                        ) : isDebit ? (
                          <span className="text-xs text-muted-foreground">无需关联</span>
                        ) : canQuickLink ? (
                          <>
                            <StatusPill tone="warning">未关联</StatusPill>
                            <Button
                              type="button"
                              variant="outline"
                              size="xs"
                              onClick={() => setQuickAssociateEntry(entry)}
                            >
                              <Link2 data-icon="inline-start" />
                              关联
                            </Button>
                          </>
                        ) : (
                          <StatusPill tone="neutral">
                            {entry.states[0] ? label(entry.states[0]) : "—"}
                          </StatusPill>
                        )}
                        {entry.occurred_at && (
                          <span className="text-[11px] text-muted-foreground tabular-nums">
                            {dateTime(entry.occurred_at).slice(5)}
                          </span>
                        )}
                      </div>
                    </TableCell>

                    <TableCell className="pr-4 text-right whitespace-nowrap tabular-nums sm:pr-3">
                      {entry.amount_cents !== null ? (
                        <span
                          className={cn(
                            "font-semibold",
                            isCredit
                              ? "text-emerald-700 dark:text-emerald-400"
                              : "text-foreground",
                          )}
                        >
                          {isCredit ? "+" : isDebit ? "-" : ""}
                          {money(entry.amount_cents)}
                        </span>
                      ) : !entry.content_consistent ? (
                        <span className="text-xs font-medium text-destructive dark:text-red-300">
                          金额有争议
                        </span>
                      ) : (
                        <StatusPill tone="danger">金额有争议</StatusPill>
                      )}
                    </TableCell>

                    <TableCell className="hidden min-w-0 overflow-hidden sm:table-cell sm:pl-3">
                      {entry.active_match ? (
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <StatusPill tone="success">已关联</StatusPill>
                            <Link
                              global
                              to={`/orders/${encodeURIComponent(entry.active_match.order_id)}`}
                              className="min-w-0 flex-1 truncate text-sm font-medium hover:underline"
                            >
                              {entry.active_match.product_name ??
                                entry.active_match.merchant_order_no}
                            </Link>
                          </div>
                          {entry.active_match.api_client_id && (
                            <div className="truncate text-xs text-muted-foreground">
                              <SiteHoverLink
                                clientId={entry.active_match.api_client_id}
                                name={entry.active_match.site_name}
                                className="text-muted-foreground hover:text-foreground hover:underline"
                              />
                            </div>
                          )}
                        </div>
                      ) : !entry.content_consistent ? (
                        <StatusPill tone="danger">
                          {entry.direction === null ? "方向有争议" : "内容有争议"}
                        </StatusPill>
                      ) : isDebit ? (
                        <span className="text-xs text-muted-foreground">无需关联</span>
                      ) : canQuickLink ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StatusPill tone="warning">未关联</StatusPill>
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            onClick={() => setQuickAssociateEntry(entry)}
                          >
                            <Link2 data-icon="inline-start" />
                            关联订单
                          </Button>
                        </div>
                      ) : (
                        <StatusPill tone="neutral">
                          {entry.states[0] ? label(entry.states[0]) : "—"}
                        </StatusPill>
                      )}
                    </TableCell>

                    <TableCell className="hidden min-w-0 truncate text-sm xl:table-cell">
                      <AccountHoverLink
                        accountId={entry.alipay_account_id}
                        name={entry.alipay_account_name}
                      />
                    </TableCell>

                    <TableCell className="hidden text-right text-xs text-muted-foreground tabular-nums md:table-cell">
                      {entry.occurred_at ? dateTime(entry.occurred_at).slice(5) : "—"}
                    </TableCell>

                    <TableCell className="hidden pr-4 text-right sm:table-cell">
                      <Link
                        global
                        to={detailHref}
                        aria-label={`查看流水 ${entry.external_event_id}`}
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

      {quickAssociateEntry && (
        <FinancialDialog
          initialLedgerId={quickAssociateEntry.ledger_entry_id}
          lockContext
          ledgerLabel={
            quickAssociateEntry.amount_cents !== null && quickAssociateEntry.occurred_at
              ? `${money(quickAssociateEntry.amount_cents)} · ${quickAssociateEntry.other_account || dateTime(quickAssociateEntry.occurred_at)}`
              : quickAssociateEntry.external_event_id
          }
          ledgerSubtitle={
            quickAssociateEntry.occurred_at
              ? `${dateTime(quickAssociateEntry.occurred_at)} · ${quickAssociateEntry.provider_order_no || quickAssociateEntry.external_event_id}`
              : undefined
          }
          ledgerAmountCents={quickAssociateEntry.amount_cents}
          onClose={() => setQuickAssociateEntry(null)}
          onSuccess={() => {
            setQuickAssociateEntry(null);
            successToast("收款关联已保存");
            void query.refetch();
          }}
        />
      )}
    </div>
  );
}
