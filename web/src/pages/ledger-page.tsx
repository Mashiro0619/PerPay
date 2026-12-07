import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { AlertTriangleIcon, ArrowUpRightIcon, RefreshCwIcon } from "lucide-react";
import { cn } from "cn";
import {
  api,
  refreshOperationalData,
  result,
  type AdminLedgerEntryState,
  type AdminLedgerSummary,
  type FinancialException,
  type LedgerConflict,
  type PaymentMatchDetail,
} from "@/api/client";
import { CopyText } from "@/components/copy-text";
import { DataTable, type ColumnDef } from "@/components/data-table";
import { DetailSheet } from "@/components/detail-sheet";
import { ErrorState } from "@/components/error-state";
import { FacetedFilter } from "@/components/faceted-filter";
import { PageShell } from "@/components/page-header";
import {
  PageToolbar,
  TOOLBAR_CONTROL_CLS,
  ToolbarDateRange,
  ToolbarResetButton,
  ToolbarSearch,
} from "@/components/page-toolbar";
import { StatusPill } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { useAuth } from "@/context/auth";
import { useWorkspace } from "@/context/workspace";
import { LedgerDetailView } from "@/features/ledger/ledger-detail-view";
import {
  ConflictDetailView,
  ExceptionDetailView,
  MatchDetailView,
} from "@/features/reconciliation/reconciliation-views";
import { useCursorPagination } from "@/hooks/use-cursor-pagination";
import { useScrollFade } from "@/hooks/use-scroll-fade";
import { compactDateTime, money, preciseDateTime, shortId } from "@/lib/format";
import {
  ALIPAY_ENV_LABEL,
  CONFLICT_STATUS_META,
  CONFLICT_TYPE_LABEL,
  EXCEPTION_TYPE_LABEL,
  formatRelativeAge,
  HEALTH_STATE_META,
  LEDGER_DIRECTION_LABEL,
  LEDGER_STATE_META,
  MANUAL_SCAN_UNAVAILABLE_LABEL,
  MATCH_EVIDENCE_LABEL,
  MATCH_STATUS_META,
  SCAN_KIND_LABEL,
} from "@/lib/labels";

export type LedgerHubTab = "entries" | "exceptions" | "conflicts" | "matches";

const DIRECTION_OPTIONS = [
  { value: "ALL", label: "全部方向" },
  { value: "CREDIT", label: "收入" },
  { value: "DEBIT", label: "支出" },
] as const;

const STATE_OPTIONS = [
  { value: "ALL", label: "全部状态" },
  { value: "ALLOCATED", label: "已入账" },
  { value: "UNALLOCATED", label: "未关联" },
  { value: "CANDIDATE", label: "待核对" },
  { value: "CONFLICT", label: "有冲突" },
  { value: "ISOLATED", label: "已隔离" },
  { value: "IGNORED", label: "已忽略" },
] as const;

const ASSOC_OPTIONS = [
  { value: "ALL", label: "全部关联" },
  { value: "MATCHED", label: "已关联订单" },
  { value: "UNMATCHED", label: "未关联订单" },
  { value: "MULTIPLE", label: "多次关联" },
] as const;

const CONFLICT_STATUS_OPTIONS = [
  { value: "ALL", label: "全部状态" },
  { value: "OPEN", label: "待处理" },
  { value: "RESOLVED", label: "已解决" },
  { value: "IGNORED", label: "已忽略" },
] as const;

const MATCH_STATUS_OPTIONS = [
  { value: "ALL", label: "全部状态" },
  { value: "SETTLED", label: "已关联" },
  { value: "REVERSED", label: "已撤销" },
] as const;

function resolveTab(raw: string | null, fallback: LedgerHubTab): LedgerHubTab {
  if (raw === "entries" || raw === "exceptions" || raw === "conflicts" || raw === "matches") {
    return raw;
  }
  return fallback;
}

function ledgerStateSpec(st: string) {
  return (
    LEDGER_STATE_META[st as AdminLedgerEntryState] ?? {
      label: st,
      tone: "muted" as const,
    }
  );
}

/**
 * Unified 流水对账 hub combining Alipay ledger entries, financial exceptions,
 * ledger conflicts, and payment matches under one 4-tab view (`/reconciliation` redirects to `?tab=exceptions`).
 */
export function LedgerPage({ defaultTab = "entries" }: { defaultTab?: LedgerHubTab }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const { demoReadOnly } = useAuth();
  const { accounts, status, siteName } = useWorkspace();

  const tab = resolveTab(searchParams.get("tab"), defaultTab);
  const q = searchParams.get("q") ?? "";

  const direction = (
    searchParams.get("direction") === "CREDIT" || searchParams.get("direction") === "DEBIT"
      ? searchParams.get("direction")
      : "ALL"
  ) as "ALL" | "CREDIT" | "DEBIT";
  const rawState = searchParams.get("state");
  const state = (
    rawState && rawState in LEDGER_STATE_META ? rawState : "ALL"
  ) as "ALL" | AdminLedgerEntryState;
  const rawAssoc = searchParams.get("assoc");
  const assoc = (
    rawAssoc === "MATCHED" || rawAssoc === "UNMATCHED" || rawAssoc === "MULTIPLE"
      ? rawAssoc
      : "ALL"
  ) as "ALL" | "MATCHED" | "UNMATCHED" | "MULTIPLE";
  const accountFilter = searchParams.get("account") ?? "ALL";
  const rawFrom = searchParams.get("from") ?? undefined;
  const rawTo = searchParams.get("to") ?? undefined;
  const occurredFrom = rawFrom ?? rawTo;
  const occurredTo = rawTo ?? rawFrom;
  const sortBy: "occurred_at" | "amount_cents" =
    searchParams.get("sort") === "amount_cents" ? "amount_cents" : "occurred_at";
  const sortOrder: "asc" | "desc" = searchParams.get("order") === "asc" ? "asc" : "desc";
  const rawCStatus = searchParams.get("cstatus");
  const conflictStatus = (
    rawCStatus === "ALL" || rawCStatus === "RESOLVED" || rawCStatus === "IGNORED"
      ? rawCStatus
      : "OPEN"
  ) as "OPEN" | "RESOLVED" | "IGNORED" | "ALL";
  const rawMStatus = searchParams.get("mstatus");
  const matchStatus = (
    rawMStatus === "SETTLED" || rawMStatus === "REVERSED" ? rawMStatus : "ALL"
  ) as "ALL" | "SETTLED" | "REVERSED";

  const ownerKey = [
    tab,
    q,
    direction,
    state,
    assoc,
    accountFilter,
    occurredFrom ?? "",
    occurredTo ?? "",
    sortBy,
    sortOrder,
    conflictStatus,
    matchStatus,
  ].join("|");
  const paging = useCursorPagination(ownerKey);
  const tabScrollRef = useScrollFade<HTMLDivElement>(tab);

  const [scanning, setScanning] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const lastMetaRef = useRef<{ id: string; title: string; description?: string } | null>(null);

  const patchParams = (updates: Record<string, string | undefined>) => {
    const next = new URLSearchParams(searchParams);
    for (const [k, v] of Object.entries(updates)) {
      if (
        !v ||
        v === "ALL" ||
        (k === "sort" && v === "occurred_at") ||
        (k === "order" && v === "desc") ||
        (k === "cstatus" && v === "OPEN")
      ) {
        next.delete(k);
      } else {
        next.set(k, v);
      }
    }
    paging.reset();
    setSearchParams(next, { replace: true });
  };

  useEffect(() => {
    setActiveId(null);
  }, [ownerKey]);

  const currentCursor = paging.cursor;

  const switchTab = (next: LedgerHubTab) => {
    if (next === tab) return;
    paging.reset();
    setActiveId(null);
    lastMetaRef.current = null;
    const params = new URLSearchParams(searchParams);
    params.delete("q");
    if (next === defaultTab) params.delete("tab");
    else params.set("tab", next);
    setSearchParams(params, { replace: true });
  };

  const entriesQuery = useQuery({
    queryKey: [
      "ledger-entries",
      q,
      direction,
      state,
      assoc,
      accountFilter,
      occurredFrom ?? null,
      occurredTo ?? null,
      sortBy,
      sortOrder,
      currentCursor ?? null,
    ],
    enabled: tab === "entries",
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      result(
        api.listAdministratorLedgerEntries({
          query: {
            ...(q.trim() ? { q: q.trim() } : {}),
            ...(direction !== "ALL" ? { direction } : {}),
            ...(state !== "ALL" ? { state } : {}),
            ...(assoc !== "ALL" ? { association_status: assoc } : {}),
            ...(accountFilter !== "ALL" ? { alipay_account_id: accountFilter } : {}),
            ...(occurredFrom && occurredTo
              ? { occurred_from: occurredFrom, occurred_to: occurredTo }
              : {}),
            sort_by: sortBy,
            sort_order: sortOrder,
            limit: 30,
            ...(currentCursor ? { cursor: currentCursor } : {}),
          },
          signal,
        }),
      ),
  });

  const exceptionsQuery = useQuery({
    queryKey: ["recon-exceptions", q, currentCursor ?? null],
    enabled: tab === "exceptions",
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      result(
        api.listOpenFinancialExceptions({
          query: {
            ...(q.trim() ? { q: q.trim() } : {}),
            sort_by: "created_at",
            sort_order: "desc",
            limit: 50,
            ...(currentCursor ? { cursor: currentCursor } : {}),
          },
          signal,
        }),
      ),
  });

  const conflictsQuery = useQuery({
    queryKey: ["recon-conflicts", conflictStatus, q, currentCursor ?? null],
    enabled: tab === "conflicts",
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      result(
        api.listLedgerConflicts({
          query: {
            status: conflictStatus,
            ...(q.trim() ? { q: q.trim() } : {}),
            sort_by: "created_at",
            sort_order: "desc",
            limit: 50,
            ...(currentCursor ? { cursor: currentCursor } : {}),
          },
          signal,
        }),
      ),
  });

  const matchesQuery = useQuery({
    queryKey: ["recon-matches", matchStatus, q, currentCursor ?? null],
    enabled: tab === "matches",
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      result(
        api.listPaymentMatches({
          query: {
            ...(matchStatus !== "ALL" ? { status: matchStatus } : {}),
            ...(q.trim() ? { q: q.trim() } : {}),
            sort_by: "created_at",
            sort_order: "desc",
            limit: 50,
            ...(currentCursor ? { cursor: currentCursor } : {}),
          },
          signal,
        }),
      ),
  });

  const openExceptions = status?.work_items?.financial_exceptions ?? 0;
  const openConflicts = status?.work_items?.ledger_conflicts ?? 0;
  const ledgerHealth = status?.ledger;
  const manualScan = ledgerHealth?.manual_scan;
  const scanRunning =
    scanning ||
    manualScan?.request?.state === "WAITING" ||
    manualScan?.request?.state === "RUNNING";
  const scanDisabled = scanRunning || (manualScan ? !manualScan.available : false);
  const scanUnavailableTip =
    manualScan && !manualScan.available && manualScan.unavailable_reason
      ? (MANUAL_SCAN_UNAVAILABLE_LABEL[manualScan.unavailable_reason] ??
        manualScan.unavailable_reason)
      : undefined;
  const isSandboxEnv = entriesQuery.data?.environment === "SANDBOX";
  const healthDegraded = Boolean(
    ledgerHealth && (ledgerHealth.state === "degraded" || ledgerHealth.state === "stopped"),
  );
  const healthMeta = ledgerHealth
    ? (HEALTH_STATE_META[ledgerHealth.state] ?? { label: ledgerHealth.state, tone: "muted" as const })
    : null;

  const handleScan = async () => {
    if (scanDisabled) return;
    setScanning(true);
    try {
      await result(
        api.requestLedgerScan({
          body:
            tab === "entries" && accountFilter !== "ALL"
              ? { alipay_account_id: accountFilter }
              : {},
        }),
      );
      toast.add({ title: "已提交即时查账请求", type: "success" });
      await refreshOperationalData();
    } catch (err) {
      toast.add({
        title: "查账提交失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setScanning(false);
    }
  };

  const handleSort = (key: string) => {
    if (key !== "occurred_at" && key !== "amount_cents") return;
    if (sortBy === key) patchParams({ order: sortOrder === "desc" ? "asc" : "desc" });
    else patchParams({ sort: key, order: "desc" });
  };

  const accountOptions = useMemo(
    () => [
      { value: "ALL", label: "全部账号" },
      ...accounts.map((a) => ({ value: a.id, label: a.name })),
    ],
    [accounts],
  );

  const entryCols = useMemo<ColumnDef<AdminLedgerSummary>[]>(
    () => [
      {
        id: "summary",
        header: "对方 / 外部流水号",
        cell: (row) => {
          const primary = row.other_account ?? row.memo ?? shortId(row.external_event_id);
          const hasLabel = Boolean(row.other_account || row.memo);
          return (
            <div className="flex max-w-[300px] min-w-0 flex-col gap-0.5">
              <span className="inline-flex min-w-0 items-center gap-1.5">
                {!row.content_consistent && (
                  <AlertTriangleIcon
                    className="size-3.5 shrink-0 text-danger-foreground"
                    aria-label="副本不一致"
                  />
                )}
                <span
                  title={primary}
                  className={cn(
                    "truncate text-sm font-medium text-foreground",
                    !hasLabel && "font-mono",
                  )}
                >
                  {primary}
                </span>
              </span>
              <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                <CopyText
                  subtle
                  truncate
                  value={row.external_event_id}
                  label="外部流水号"
                  className="max-w-[180px] text-xs text-muted-foreground"
                />
                {(row.alipay_account_name ?? row.alipay_account_id) && (
                  <>
                    <span
                      aria-hidden="true"
                      className="inline-block size-0.5 shrink-0 rounded-full bg-muted-foreground/55"
                    />
                    <span className="truncate">
                      {row.alipay_account_name ?? row.alipay_account_id}
                    </span>
                  </>
                )}
              </span>
            </div>
          );
        },
      },
      {
        id: "state",
        header: "状态",
        className: "w-[122px]",
        cell: (row) => {
          const st = row.states[0] ?? "UNALLOCATED";
          const extra = row.states.length > 1 ? row.states.length - 1 : 0;
          return (
            <span className="inline-flex items-center gap-1">
              <StatusPill spec={ledgerStateSpec(st)} size="xs" />
              {extra > 0 && (
                <Badge
                  variant="outline"
                  title={row.states.map((s) => ledgerStateSpec(s).label).join(" / ")}
                  className="h-4.5 px-1 text-[10.5px] tabular-nums"
                >
                  +{extra}
                </Badge>
              )}
            </span>
          );
        },
      },
      {
        id: "order",
        header: "关联订单",
        className: "w-[196px]",
        cell: (row) =>
          row.active_match ? (
            <CopyText
              subtle
              value={row.active_match.merchant_order_no}
              label="商户单号"
              className="max-w-[184px] text-xs text-foreground"
            />
          ) : row.reversed_match_count > 0 ? (
            <Badge variant="outline" className="text-xs">
              曾撤销
            </Badge>
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          ),
      },
      {
        id: "amount",
        header: "金额",
        align: "right",
        sortKey: "amount_cents",
        className: "w-[122px]",
        cell: (row) => (
          <div className="flex flex-col items-end">
            <span
              className={cn(
                "text-sm font-semibold tabular-nums",
                row.amount_cents === null && "text-danger-foreground",
              )}
            >
              {row.amount_cents === null
                ? "不一致"
                : `${row.direction === "DEBIT" ? "-" : ""}${money(row.amount_cents)}`}
            </span>
            {row.direction && (
              <span className="text-[11px] text-muted-foreground">
                {LEDGER_DIRECTION_LABEL[row.direction] ?? row.direction}
              </span>
            )}
          </div>
        ),
      },
      {
        id: "occurred_at",
        header: "入账时间",
        align: "right",
        sortKey: "occurred_at",
        className: "w-[120px]",
        cell: (row) => (
          <span
            title={preciseDateTime(row.occurred_at)}
            className="text-xs text-muted-foreground tabular-nums"
          >
            {compactDateTime(row.occurred_at)}
          </span>
        ),
      },
    ],
    [],
  );

  const exceptionCols = useMemo<ColumnDef<FinancialException>[]>(
    () => [
      {
        id: "type",
        header: "异常类型",
        className: "w-[190px]",
        cell: (r) => (
          <StatusPill
            label={EXCEPTION_TYPE_LABEL[r.exception_type] ?? r.exception_type}
            tone={r.status === "OPEN" ? "warning" : "success"}
            size="xs"
          />
        ),
      },
      {
        id: "order",
        header: "关联订单",
        className: "w-[210px]",
        cell: (r) => {
          const no = r.context?.order_summary?.merchant_order_no;
          if (!no && !r.order_id) return <span className="text-xs text-muted-foreground">—</span>;
          return (
            <CopyText
              subtle
              truncate={!no}
              value={no ?? r.order_id!}
              label={no ? "商户单号" : "订单 ID"}
              className="max-w-[200px] text-xs text-foreground"
            />
          );
        },
      },
      {
        id: "ledger",
        header: "关联流水",
        className: "w-[180px]",
        cell: (r) => {
          const full = r.context?.ledger_entry_summary?.external_event_id ?? r.ledger_entry_id;
          if (!full) return <span className="text-xs text-muted-foreground">—</span>;
          return (
            <CopyText
              subtle
              truncate
              value={full}
              label="流水号"
              className="max-w-[172px] text-xs text-muted-foreground"
            />
          );
        },
      },
      {
        id: "amount",
        header: "金额",
        align: "right",
        className: "w-[132px]",
        cell: (r) => {
          const lAmt = r.context?.ledger_entry_summary?.amount_cents ?? null;
          const oAmt = r.context?.order_summary?.payable_amount_cents ?? null;
          if (lAmt !== null && oAmt !== null && lAmt !== oAmt) {
            return (
              <div className="flex flex-col items-end tabular-nums">
                <span className="text-sm font-semibold text-foreground">{money(lAmt)}</span>
                <span className="text-[11px] text-warning-foreground">应付 {money(oAmt)}</span>
              </div>
            );
          }
          return (
            <span className="text-sm font-semibold tabular-nums">{money(lAmt ?? oAmt)}</span>
          );
        },
      },
      {
        id: "created_at",
        header: "发现时间",
        align: "right",
        className: "w-[120px]",
        cell: (r) => (
          <span
            title={preciseDateTime(r.created_at)}
            className="text-xs text-muted-foreground tabular-nums"
          >
            {compactDateTime(r.created_at)}
          </span>
        ),
      },
    ],
    [],
  );

  const conflictCols = useMemo<ColumnDef<LedgerConflict>[]>(
    () => [
      {
        id: "type",
        header: "冲突类型",
        className: "w-[200px]",
        cell: (r) => (
          <span className="block max-w-[190px] truncate font-medium text-foreground">
            {CONFLICT_TYPE_LABEL[r.conflict_type] ?? r.conflict_type}
          </span>
        ),
      },
      {
        id: "external",
        header: "外部流水号",
        className: "w-[220px]",
        cell: (r) => (
          <CopyText
            subtle
            truncate
            value={r.external_event_id ?? r.conflict_id}
            label={r.external_event_id ? "外部流水号" : "冲突 ID"}
            className="max-w-[210px] text-xs text-foreground"
          />
        ),
      },
      {
        id: "status",
        header: "状态",
        className: "w-[110px]",
        cell: (r) => {
          const m = CONFLICT_STATUS_META[r.status] ?? { label: r.status, tone: "muted" as const };
          return <StatusPill spec={m} size="xs" />;
        },
      },
      {
        id: "created_at",
        header: "记录时间",
        align: "right",
        className: "w-[120px]",
        cell: (r) => (
          <span
            title={preciseDateTime(r.created_at)}
            className="text-xs text-muted-foreground tabular-nums"
          >
            {compactDateTime(r.created_at)}
          </span>
        ),
      },
    ],
    [],
  );

  const matchCols = useMemo<ColumnDef<PaymentMatchDetail>[]>(
    () => [
      {
        id: "order",
        header: "商户单号",
        cell: (r) => {
          const name = r.order.site_name ?? siteName(r.order.api_client_id);
          return (
            <div className="flex max-w-[320px] min-w-0 flex-col gap-0.5">
              <CopyText
                subtle
                value={r.order.merchant_order_no}
                label="商户单号"
                className="w-fit max-w-full font-medium text-foreground"
              />
              <span className="truncate text-xs text-muted-foreground">
                {name} · {r.order.product_name}
              </span>
            </div>
          );
        },
      },
      {
        id: "status",
        header: "状态",
        className: "w-[100px]",
        cell: (r) => {
          const m = MATCH_STATUS_META[r.status] ?? { label: r.status, tone: "muted" as const };
          return <StatusPill spec={m} size="xs" />;
        },
      },
      {
        id: "evidence",
        header: "匹配方式",
        className: "w-[120px]",
        cell: (r) => (
          <span className="text-xs text-muted-foreground">
            {MATCH_EVIDENCE_LABEL[r.evidence_type] ?? r.evidence_type}
          </span>
        ),
      },
      {
        id: "amount",
        header: "入账金额",
        align: "right",
        className: "w-[116px]",
        cell: (r) => (
          <span className="text-sm font-semibold tabular-nums">
            {money(r.ledger_entry.amount_cents)}
          </span>
        ),
      },
      {
        id: "created_at",
        header: "关联时间",
        align: "right",
        className: "w-[120px]",
        cell: (r) => (
          <span
            title={preciseDateTime(r.created_at)}
            className="text-xs text-muted-foreground tabular-nums"
          >
            {compactDateTime(r.created_at)}
          </span>
        ),
      },
    ],
    [siteName],
  );

  const entryRows = entriesQuery.data?.data ?? [];
  const exceptionRows = exceptionsQuery.data?.data ?? [];
  const conflictRows = conflictsQuery.data?.data ?? [];
  const matchRows = matchesQuery.data?.data ?? [];

  const activeIds = useMemo(
    () =>
      tab === "entries"
        ? entryRows.map((r) => r.ledger_entry_id)
        : tab === "exceptions"
          ? exceptionRows.map((r) => r.exception_id)
          : tab === "conflicts"
            ? conflictRows.map((r) => r.conflict_id)
            : matchRows.map((r) => r.payment_match_id),
    [tab, entryRows, exceptionRows, conflictRows, matchRows],
  );
  const activeIndex = activeId ? activeIds.indexOf(activeId) : -1;
  const activeEntry =
    tab === "entries" && activeIndex >= 0 ? entryRows[activeIndex] : undefined;
  const activeException =
    tab === "exceptions" && activeIndex >= 0 ? exceptionRows[activeIndex] : undefined;
  const activeConflict =
    tab === "conflicts" && activeIndex >= 0 ? conflictRows[activeIndex] : undefined;
  const activeMatch =
    tab === "matches" && activeIndex >= 0 ? matchRows[activeIndex] : undefined;

  const encodedActiveId = activeId ? encodeURIComponent(activeId) : null;
  const activeFullPage =
    encodedActiveId && tab === "entries"
      ? `/ledger/${encodedActiveId}`
      : encodedActiveId && tab === "exceptions"
        ? `/reconciliation/exceptions/${encodedActiveId}`
        : encodedActiveId && tab === "conflicts"
          ? `/reconciliation/conflicts/${encodedActiveId}`
          : encodedActiveId && tab === "matches"
            ? `/reconciliation/matches/${encodedActiveId}`
            : undefined;

  const dirty =
    q !== "" ||
    (tab === "entries" &&
      (direction !== "ALL" ||
        state !== "ALL" ||
        assoc !== "ALL" ||
        accountFilter !== "ALL" ||
        Boolean(occurredFrom || occurredTo))) ||
    (tab === "conflicts" && conflictStatus !== "OPEN") ||
    (tab === "matches" && matchStatus !== "ALL");

  return (
    <PageShell width="xl">
      {/* Unified pill tabs paired with sync status & scan button (no duplicate h1) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs
          value={tab}
          onValueChange={(v) => switchTab(resolveTab(String(v), defaultTab))}
          className="max-w-full min-w-0"
        >
          <TabsList ref={tabScrollRef} className="admin-scroll-fade flex-nowrap overflow-x-auto">
            <TabsTrigger value="entries" className="shrink-0">
              支付宝流水
            </TabsTrigger>
            <TabsTrigger value="exceptions" className="shrink-0">
              账务异常
              {openExceptions > 0 && (
                <Badge
                  variant="outline"
                  className="ml-1.5 h-4 min-w-4 rounded-full bg-background px-1 text-xs font-medium text-foreground tabular-nums"
                >
                  {openExceptions > 99 ? "99+" : openExceptions}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="conflicts" className="shrink-0">
              账本冲突
              {openConflicts > 0 && (
                <Badge
                  variant="outline"
                  className="ml-1.5 h-4 min-w-4 rounded-full bg-background px-1 text-xs font-medium text-foreground tabular-nums"
                >
                  {openConflicts > 99 ? "99+" : openConflicts}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="matches" className="shrink-0">
              收款关联
            </TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="ml-auto flex shrink-0 items-center gap-2">
          {isSandboxEnv && tab === "entries" && (
            <Badge variant="outline" className="text-xs text-warning-foreground">
              {ALIPAY_ENV_LABEL.SANDBOX}
            </Badge>
          )}
          {ledgerHealth && healthDegraded && healthMeta ? (
            <Popover>
              <PopoverTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="h-auto rounded-full p-0 hover:bg-transparent"
                  />
                }
              >
                <StatusPill label={`同步${healthMeta.label}`} tone={healthMeta.tone} />
              </PopoverTrigger>
              <PopoverContent align="end" className="w-80 text-xs">
                <div className="flex flex-col gap-2">
                  <div className="font-medium text-foreground">流水同步诊断</div>
                  <div className="flex justify-between text-muted-foreground">
                    <span>最近成功</span>
                    <span className="font-mono tabular-nums">
                      {preciseDateTime(ledgerHealth.last_success_at)}
                    </span>
                  </div>
                  <div className="flex justify-between text-muted-foreground">
                    <span>连续失败</span>
                    <span className="font-mono tabular-nums">
                      {ledgerHealth.consecutive_failures} 次
                    </span>
                  </div>
                  {ledgerHealth.diagnostics?.next_retry_at && (
                    <div className="flex justify-between text-muted-foreground">
                      <span>下次重试</span>
                      <span className="font-mono tabular-nums">
                        {preciseDateTime(ledgerHealth.diagnostics.next_retry_at)}
                      </span>
                    </div>
                  )}
                  {ledgerHealth.diagnostics?.latest_failure && (
                    <div className="rounded-md bg-danger/50 p-2 text-danger-foreground">
                      <div className="font-medium wrap-anywhere">
                        {SCAN_KIND_LABEL[ledgerHealth.diagnostics.latest_failure.scan_kind] ??
                          ledgerHealth.diagnostics.latest_failure.scan_kind}{" "}
                        · {ledgerHealth.diagnostics.latest_failure.error_code}
                      </div>
                      <div className="mt-0.5 wrap-anywhere">
                        {ledgerHealth.diagnostics.latest_failure.reason}
                      </div>
                    </div>
                  )}
                </div>
              </PopoverContent>
            </Popover>
          ) : ledgerHealth ? (
            <span className="hidden text-xs text-muted-foreground tabular-nums sm:inline">
              同步于 {formatRelativeAge(ledgerHealth.last_success_age_milliseconds)}
            </span>
          ) : null}
          {!demoReadOnly && (
            <Button
              type="button"
              variant="outline"
              className={TOOLBAR_CONTROL_CLS}
              disabled={scanDisabled}
              title={scanUnavailableTip}
              onClick={() => void handleScan()}
            >
              {scanRunning ? (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              ) : (
                <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
              )}
              {scanRunning ? "查账中…" : "立即查账"}
            </Button>
          )}
        </div>
      </div>

      <PageToolbar
        end={
          tab === "exceptions" || tab === "conflicts" ? (
            <Button
              variant="ghost"
              size="sm"
              className={cn(
                TOOLBAR_CONTROL_CLS,
                "hidden px-2.5 text-xs text-muted-foreground hover:text-foreground sm:inline-flex",
              )}
              render={
                <Link
                  to={
                    tab === "exceptions"
                      ? "/work-items?type=FINANCIAL_EXCEPTION"
                      : "/work-items?type=LEDGER_CONFLICT"
                  }
                />
              }
              nativeButton={false}
            >
              在待处理中逐条核对
              <ArrowUpRightIcon data-icon="inline-end" aria-hidden="true" />
            </Button>
          ) : undefined
        }
      >
        <ToolbarSearch
          value={q}
          onChange={(v) => patchParams({ q: v || undefined })}
          placeholder={
            tab === "entries"
              ? "搜索流水号、对方账户或备注…"
              : tab === "exceptions"
                ? "搜索异常 ID、订单 ID 或类型…"
                : tab === "conflicts"
                  ? "搜索外部流水号、冲突 ID 或类型…"
                  : "搜索商户单号、流水号…"
          }
          ariaLabel="搜索流水与对账记录"
        />
        {tab === "entries" && (
          <>
            <FacetedFilter
              label="方向"
              value={direction}
              allValue="ALL"
              options={DIRECTION_OPTIONS}
              onChange={(v) => patchParams({ direction: v })}
            />
            <FacetedFilter
              label="状态"
              value={state}
              allValue="ALL"
              options={STATE_OPTIONS}
              onChange={(v) => patchParams({ state: v })}
            />
            <FacetedFilter
              label="关联"
              value={assoc}
              allValue="ALL"
              options={ASSOC_OPTIONS}
              onChange={(v) => patchParams({ assoc: v })}
            />
            <FacetedFilter
              label="收款账号"
              value={accountFilter}
              allValue="ALL"
              options={accountOptions}
              hideIfSingle
              onChange={(v) => patchParams({ account: v })}
            />
            <ToolbarDateRange
              from={occurredFrom}
              to={occurredTo}
              onChange={(f, t) => patchParams({ from: f, to: t })}
              label="入账日期"
            />
          </>
        )}
        {tab === "conflicts" && (
          <FacetedFilter
            label="状态"
            value={conflictStatus}
            allValue="ALL"
            options={CONFLICT_STATUS_OPTIONS}
            onChange={(v) => patchParams({ cstatus: v })}
          />
        )}
        {tab === "matches" && (
          <FacetedFilter
            label="状态"
            value={matchStatus}
            allValue="ALL"
            options={MATCH_STATUS_OPTIONS}
            onChange={(v) => patchParams({ mstatus: v })}
          />
        )}
        <ToolbarResetButton
          visible={dirty}
          onReset={() => {
            if (tab === "entries") {
              patchParams({
                q: undefined,
                direction: undefined,
                state: undefined,
                assoc: undefined,
                account: undefined,
                from: undefined,
                to: undefined,
              });
            } else if (tab === "conflicts") {
              patchParams({ q: undefined, cstatus: undefined });
            } else if (tab === "matches") {
              patchParams({ q: undefined, mstatus: undefined });
            } else {
              patchParams({ q: undefined });
            }
          }}
        />
      </PageToolbar>

      {tab === "entries" && (
        <>
          {entriesQuery.error && (
            <ErrorState error={entriesQuery.error} onRetry={() => void entriesQuery.refetch()} />
          )}
          {!(entriesQuery.error && entryRows.length === 0) && (
            <DataTable
              tableLabel="支付宝流水列表"
              rows={entryRows}
              columns={entryCols}
              getRowId={(r) => r.ledger_entry_id}
              loading={entriesQuery.isPending}
              activeRowId={activeId}
              onRowClick={(r) => setActiveId(r.ledger_entry_id)}
              rowClassName="h-auto"
              cellClassName="h-auto py-2.5"
              sortBy={sortBy}
              sortOrder={sortOrder}
              onSortChange={handleSort}
              emptyTitle={dirty ? "没有匹配的流水记录" : "暂无流水记录"}
              emptyDescription={
                dirty ? "尝试放宽方向、状态、日期或关键词筛选。" : "同步到新的支付宝账单后会展示在此处。"
              }
              pagination={{
                hasPrev: paging.hasPrev,
                hasNext: Boolean(entriesQuery.data?.page.next_cursor),
                pageNumber: paging.pageIndex,
                loading: entriesQuery.isFetching,
                onPrev: paging.goPrev,
                onNext: () => paging.goNext(entriesQuery.data?.page.next_cursor),
                onFirst: paging.reset,
              }}
              renderMobileCard={(row) => {
                const st = row.states[0] ?? "UNALLOCATED";
                const m = ledgerStateSpec(st);
                const hasLabel = Boolean(row.other_account || row.memo);
                return (
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {!row.content_consistent && (
                          <AlertTriangleIcon
                            className="size-3.5 shrink-0 text-danger-foreground"
                            aria-label="多副本内容存在差异"
                          />
                        )}
                        <span
                          className={cn(
                            "truncate text-sm font-medium",
                            !hasLabel && "font-mono",
                          )}
                        >
                          {row.other_account ?? row.memo ?? shortId(row.external_event_id)}
                        </span>
                      </div>
                      <span
                        className={cn(
                          "shrink-0 text-sm font-semibold tabular-nums",
                          row.amount_cents === null && "text-danger-foreground",
                        )}
                      >
                        {row.amount_cents === null
                          ? "不一致"
                          : `${row.direction === "DEBIT" ? "-" : ""}${money(row.amount_cents)}`}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="truncate font-mono">
                        {row.active_match?.merchant_order_no ?? shortId(row.external_event_id)}
                      </span>
                      {row.active_match === null && row.reversed_match_count > 0 ? (
                        <Badge variant="outline" className="shrink-0 text-[10px]">
                          曾撤销
                        </Badge>
                      ) : row.alipay_account_name ? (
                        <span className="max-w-[116px] shrink-0 truncate">
                          {row.alipay_account_name}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-0.5 text-xs text-muted-foreground">
                      <StatusPill
                        label={`${row.direction ? `${LEDGER_DIRECTION_LABEL[row.direction]} · ` : ""}${m.label}`}
                        tone={m.tone}
                        size="xs"
                      />
                      <span title={preciseDateTime(row.occurred_at)} className="tabular-nums">
                        {compactDateTime(row.occurred_at)}
                      </span>
                    </div>
                  </div>
                );
              }}
            />
          )}
        </>
      )}

      {tab === "exceptions" && (
        <>
          {exceptionsQuery.error && (
            <ErrorState
              error={exceptionsQuery.error}
              onRetry={() => void exceptionsQuery.refetch()}
            />
          )}
          {!(exceptionsQuery.error && exceptionRows.length === 0) && (
            <DataTable
              tableLabel="账务异常列表"
              rows={exceptionRows}
              columns={exceptionCols}
              getRowId={(r) => r.exception_id}
              loading={exceptionsQuery.isPending}
              activeRowId={activeId}
              onRowClick={(r) => setActiveId(r.exception_id)}
              rowClassName="h-auto"
              cellClassName="h-auto py-2.5"
              emptyTitle={q ? "没有匹配的账务异常" : "暂无待处理账务异常"}
              emptyDescription={
                q ? "尝试调整搜索关键词。" : "所有已同步流水均已完成自动核销或已处理。"
              }
              pagination={{
                hasPrev: paging.hasPrev,
                hasNext: Boolean(exceptionsQuery.data?.page.next_cursor),
                pageNumber: paging.pageIndex,
                loading: exceptionsQuery.isFetching,
                onPrev: paging.goPrev,
                onNext: () => paging.goNext(exceptionsQuery.data?.page.next_cursor),
                onFirst: paging.reset,
              }}
              renderMobileCard={(r) => {
                const lAmt = r.context?.ledger_entry_summary?.amount_cents ?? null;
                const oAmt = r.context?.order_summary?.payable_amount_cents ?? null;
                return (
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <StatusPill
                        label={EXCEPTION_TYPE_LABEL[r.exception_type] ?? r.exception_type}
                        tone={r.status === "OPEN" ? "warning" : "success"}
                        size="xs"
                      />
                      <span className="shrink-0 text-sm font-semibold tabular-nums">
                        {lAmt !== null && oAmt !== null && lAmt !== oAmt
                          ? `${money(lAmt)} / ${money(oAmt)}`
                          : money(lAmt ?? oAmt)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="truncate font-mono">
                        {r.context?.order_summary?.merchant_order_no ??
                          shortId(
                            r.context?.ledger_entry_summary?.external_event_id ??
                              r.ledger_entry_id ??
                              r.exception_id,
                          )}
                      </span>
                      <span title={preciseDateTime(r.created_at)} className="shrink-0 tabular-nums">
                        {compactDateTime(r.created_at)}
                      </span>
                    </div>
                  </div>
                );
              }}
            />
          )}
        </>
      )}

      {tab === "conflicts" && (
        <>
          {conflictsQuery.error && (
            <ErrorState
              error={conflictsQuery.error}
              onRetry={() => void conflictsQuery.refetch()}
            />
          )}
          {!(conflictsQuery.error && conflictRows.length === 0) && (
            <DataTable
              tableLabel="账本冲突列表"
              rows={conflictRows}
              columns={conflictCols}
              getRowId={(r) => r.conflict_id}
              loading={conflictsQuery.isPending}
              activeRowId={activeId}
              onRowClick={(r) => setActiveId(r.conflict_id)}
              emptyTitle={dirty ? "没有匹配的账本冲突" : "暂无账本冲突"}
              emptyDescription={
                dirty ? "尝试切换状态筛选或清空搜索关键词。" : "当前状态下没有重复或内容变动的流水记录。"
              }
              pagination={{
                hasPrev: paging.hasPrev,
                hasNext: Boolean(conflictsQuery.data?.page.next_cursor),
                pageNumber: paging.pageIndex,
                loading: conflictsQuery.isFetching,
                onPrev: paging.goPrev,
                onNext: () => paging.goNext(conflictsQuery.data?.page.next_cursor),
                onFirst: paging.reset,
              }}
              renderMobileCard={(r) => {
                const m = CONFLICT_STATUS_META[r.status] ?? {
                  label: r.status,
                  tone: "muted" as const,
                };
                return (
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium text-foreground">
                        {CONFLICT_TYPE_LABEL[r.conflict_type] ?? r.conflict_type}
                      </span>
                      <StatusPill spec={m} size="xs" />
                    </div>
                    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="truncate font-mono">
                        {shortId(r.external_event_id ?? r.conflict_id)}
                      </span>
                      <span title={preciseDateTime(r.created_at)} className="shrink-0 tabular-nums">
                        {compactDateTime(r.created_at)}
                      </span>
                    </div>
                  </div>
                );
              }}
            />
          )}
        </>
      )}

      {tab === "matches" && (
        <>
          {matchesQuery.error && (
            <ErrorState error={matchesQuery.error} onRetry={() => void matchesQuery.refetch()} />
          )}
          {!(matchesQuery.error && matchRows.length === 0) && (
            <DataTable
              tableLabel="收款关联列表"
              rows={matchRows}
              columns={matchCols}
              getRowId={(r) => r.payment_match_id}
              loading={matchesQuery.isPending}
              activeRowId={activeId}
              onRowClick={(r) => setActiveId(r.payment_match_id)}
              rowClassName="h-auto"
              cellClassName="h-auto py-2.5"
              emptyTitle={dirty ? "没有匹配的收款关联" : "暂无收款关联"}
              emptyDescription={
                dirty ? "尝试切换状态筛选或清空搜索关键词。" : "自动匹配或人工确认的收款记录将展示在此。"
              }
              pagination={{
                hasPrev: paging.hasPrev,
                hasNext: Boolean(matchesQuery.data?.page.next_cursor),
                pageNumber: paging.pageIndex,
                loading: matchesQuery.isFetching,
                onPrev: paging.goPrev,
                onNext: () => paging.goNext(matchesQuery.data?.page.next_cursor),
                onFirst: paging.reset,
              }}
              renderMobileCard={(r) => (
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-sm font-medium">
                      {r.order.merchant_order_no}
                    </span>
                    <span className="shrink-0 text-sm font-semibold tabular-nums">
                      {money(r.ledger_entry.amount_cents)}
                    </span>
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {r.order.product_name} · {r.order.site_name ?? siteName(r.order.api_client_id)}
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-0.5 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5">
                      <StatusPill
                        label={MATCH_STATUS_META[r.status]?.label ?? r.status}
                        tone={MATCH_STATUS_META[r.status]?.tone ?? "muted"}
                        size="xs"
                      />
                      <span>{MATCH_EVIDENCE_LABEL[r.evidence_type] ?? r.evidence_type}</span>
                    </span>
                    <span title={preciseDateTime(r.created_at)} className="shrink-0 tabular-nums">
                      {compactDateTime(r.created_at)}
                    </span>
                  </div>
                </div>
              )}
            />
          )}
        </>
      )}

      {(() => {
        const computedTitle =
          tab === "entries" && activeEntry
            ? (activeEntry.other_account ?? activeEntry.memo ?? shortId(activeEntry.external_event_id))
            : tab === "exceptions" && activeException
              ? (EXCEPTION_TYPE_LABEL[activeException.exception_type] ?? activeException.exception_type)
              : tab === "conflicts" && activeConflict
                ? (CONFLICT_TYPE_LABEL[activeConflict.conflict_type] ?? activeConflict.conflict_type)
                : tab === "matches" && activeMatch
                  ? activeMatch.order.merchant_order_no
                  : null;
        const computedDesc =
          tab === "entries" && activeEntry
            ? shortId(activeEntry.external_event_id)
            : tab === "exceptions" && activeException
              ? (activeException.context?.order_summary?.merchant_order_no ??
                shortId(
                  activeException.context?.ledger_entry_summary?.external_event_id ??
                    activeException.exception_id,
                ))
              : tab === "conflicts" && activeConflict
                ? shortId(activeConflict.external_event_id ?? activeConflict.conflict_id)
                : tab === "matches" && activeMatch
                  ? `${money(activeMatch.ledger_entry.amount_cents)} · ${MATCH_EVIDENCE_LABEL[activeMatch.evidence_type] ?? activeMatch.evidence_type}`
                  : undefined;
        if (activeId && computedTitle) {
          lastMetaRef.current = { id: activeId, title: computedTitle, description: computedDesc };
        }
        const cached = activeId && lastMetaRef.current?.id === activeId ? lastMetaRef.current : null;
        const fallbackTitle =
          tab === "entries"
            ? "流水详情"
            : tab === "exceptions"
              ? "账务异常"
              : tab === "conflicts"
                ? "账本冲突核对"
                : "收款关联";
        return (
          <DetailSheet
            open={activeId !== null}
            onOpenChange={(open) => !open && setActiveId(null)}
            scrollResetKey={activeId}
            wide={tab === "conflicts"}
            title={computedTitle ?? cached?.title ?? fallbackTitle}
            description={computedDesc ?? cached?.description ?? (activeId ? shortId(activeId) : undefined)}
            position={activeIndex >= 0 ? { current: activeIndex + 1, total: activeIds.length } : null}
            fullPageTo={activeFullPage}
            hasPrev={activeIndex > 0}
            hasNext={activeIndex >= 0 && activeIndex < activeIds.length - 1}
            onPrev={() => activeIndex > 0 && setActiveId(activeIds[activeIndex - 1]!)}
            onNext={() =>
              activeIndex >= 0 &&
              activeIndex < activeIds.length - 1 &&
              setActiveId(activeIds[activeIndex + 1]!)
            }
          >
            <div className="@container">
              {activeId && tab === "entries" && (
                <LedgerDetailView key={activeId} ledgerEntryId={activeId} mode="sheet" />
              )}
              {activeId && tab === "exceptions" && (
                <ExceptionDetailView
                  key={activeId}
                  exceptionId={activeId}
                  mode="sheet"
                  hideSheetHeading
                />
              )}
              {activeId && tab === "conflicts" && (
                <ConflictDetailView
                  key={activeId}
                  conflictId={activeId}
                  mode="sheet"
                  hideSheetHeading
                />
              )}
              {activeId && tab === "matches" && (
                <MatchDetailView key={activeId} paymentMatchId={activeId} mode="sheet" />
              )}
            </div>
          </DetailSheet>
        );
      })()}
    </PageShell>
  );
}
