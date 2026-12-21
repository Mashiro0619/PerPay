import { useId, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, Navigate } from "react-router";
import {
  AlertTriangleIcon,
  ArrowUpRightIcon,
  JapaneseYenIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { cn } from "cn";
import {
  api,
  refreshOperationalData,
  result,
  type AdminLedgerEntryState,
  type AdminLedgerSummary,
  type PaymentMatchDetail,
} from "@/api/client";
import { CompactId, CopyText } from "@/components/copy-text";
import {
  DataTable,
  ErrorPaginationBar,
  type ColumnDef,
} from "@/components/data-table";
import { useDetailSelection } from "@/components/detail-navigation";
import { DetailSheet } from "@/components/detail-sheet";
import { ErrorState } from "@/components/error-state";
import { FacetedFilter } from "@/components/faceted-filter";
import { PageShell } from "@/components/page-header";
import {
  PageToolbar,
  TOOLBAR_CONTROL_CLS,
  ToolbarResetButton,
  ToolbarSearch,
  ToolbarSelect,
} from "@/components/page-toolbar";
import { ToolbarDateRange } from "@/components/toolbar-date-range";
import { StatusDot, StatusPill } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonBusyContent } from "@/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { scanAccounts } from "@/lib/admin-batch";
import { useAuth } from "@/context/auth";
import { useWorkspace } from "@/context/workspace";
import { LedgerDetailView } from "@/features/ledger/ledger-detail-view";
import { MatchDetailView } from "@/features/reconciliation/reconciliation-views";
import { useCursorPagination } from "@/hooks/use-cursor-pagination";
import { useListSearchParams } from "@/hooks/use-list-search-params";
import { useScrollFade } from "@/hooks/use-scroll-fade";
import { compactDateTime, money, preciseDateTime, shortId } from "@/lib/format";
import {
  ALIPAY_ENV_LABEL,
  formatRelativeAge,
  HEALTH_STATE_META,
  LEDGER_DIRECTION_LABEL,
  LEDGER_STATE_META,
  MANUAL_SCAN_UNAVAILABLE_LABEL,
  MATCH_EVIDENCE_LABEL,
  MATCH_STATUS_META,
  SCAN_KIND_LABEL,
} from "@/lib/labels";

export type LedgerHubTab = "entries" | "matches";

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

const MATCH_STATUS_OPTIONS = [
  { value: "ALL", label: "全部状态" },
  { value: "SETTLED", label: "已关联" },
  { value: "REVERSED", label: "已撤销" },
] as const;

const REVERSAL_OPTIONS = [
  { value: "ALL", label: "全部记录" },
  { value: "YES", label: "含撤销记录" },
] as const;

function parseCentsParam(raw: string | null): number | undefined {
  if (!raw || !/^\d+$/.test(raw)) return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 0 && n <= 999_999_999_999 ? n : undefined;
}

function centsToYuanInput(cents: number | undefined): string {
  if (cents === undefined) return "";
  return (cents / 100).toFixed(2).replace(/\.?0+$/, "");
}

function parseYuanToCents(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const match = /^(0|[1-9]\d{0,9})(?:\.(\d{1,2}))?$/.exec(trimmed);
  if (!match) {
    throw new Error("请输入有效金额（最多两位小数，例如 10 或 19.99）。");
  }
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents < 0 || cents > 999_999_999_999) {
    throw new Error("金额超出允许范围。");
  }
  return cents;
}

function AmountRangeFilter({
  minCents,
  maxCents,
  onApply,
}: {
  minCents?: number;
  maxCents?: number;
  onApply: (min: number | undefined, max: number | undefined) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [minText, setMinText] = useState("");
  const [maxText, setMaxText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const active = minCents !== undefined || maxCents !== undefined;

  const summaryLabel =
    minCents !== undefined && maxCents !== undefined
      ? `${money(minCents)}–${money(maxCents)}`
      : minCents !== undefined
        ? `≥ ${money(minCents)}`
        : maxCents !== undefined
          ? `≤ ${money(maxCents)}`
          : null;

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setMinText(centsToYuanInput(minCents));
          setMaxText(centsToYuanInput(maxCents));
          setError(null);
        }
        setOpen(next);
      }}
    >
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="outline"
            className={cn(
              TOOLBAR_CONTROL_CLS,
              "gap-1.5 border-dashed bg-background px-2.5 text-xs font-normal",
              active && "border-solid border-foreground/40 bg-accent/50",
            )}
          />
        }
      >
        <JapaneseYenIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
        <span>金额</span>
        {summaryLabel && (
          <Badge variant="secondary" className="h-4.5 rounded-sm px-1.5 font-mono text-[11px] tabular-nums">
            {summaryLabel}
          </Badge>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 max-w-[calc(100vw-1.5rem)] gap-3 p-3.5">
        <PopoverHeader>
          <PopoverTitle className="text-sm">按金额范围筛选</PopoverTitle>
          <PopoverDescription className="text-xs">单位为元，最多两位小数。留空不限。</PopoverDescription>
        </PopoverHeader>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            try {
              const min = parseYuanToCents(minText);
              const max = parseYuanToCents(maxText);
              if (min !== undefined && max !== undefined && min > max) {
                setError("最低金额不能大于最高金额。");
                return;
              }
              onApply(min, max);
              setOpen(false);
            } catch (err) {
              setError(err instanceof Error ? err.message : "金额格式无效。");
            }
          }}
        >
          <FieldGroup>
            <div className="grid grid-cols-2 gap-2.5">
              <Field data-invalid={Boolean(error) || undefined}>
                <FieldLabel htmlFor={`${id}-min`} className="text-xs">
                  最低（元）
                </FieldLabel>
                <Input
                  id={`${id}-min`}
                  inputMode="decimal"
                  placeholder="不限"
                  value={minText}
                  onChange={(e) => {
                    setMinText(e.target.value);
                    if (error) setError(null);
                  }}
                  className="h-8 font-mono text-xs tabular-nums"
                />
              </Field>
              <Field data-invalid={Boolean(error) || undefined}>
                <FieldLabel htmlFor={`${id}-max`} className="text-xs">
                  最高（元）
                </FieldLabel>
                <Input
                  id={`${id}-max`}
                  inputMode="decimal"
                  placeholder="不限"
                  value={maxText}
                  onChange={(e) => {
                    setMaxText(e.target.value);
                    if (error) setError(null);
                  }}
                  className="h-8 font-mono text-xs tabular-nums"
                />
              </Field>
            </div>
            {error && <FieldError>{error}</FieldError>}
          </FieldGroup>
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={!active && !minText && !maxText}
              onClick={() => {
                onApply(undefined, undefined);
                setOpen(false);
              }}
            >
              清空
            </Button>
            <div className="flex items-center gap-1.5">
              <Button type="button" variant="outline" size="xs" onClick={() => setOpen(false)}>
                取消
              </Button>
              <Button type="submit" size="xs">
                应用
              </Button>
            </div>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

function resolveTab(raw: string | null, fallback: LedgerHubTab): LedgerHubTab {
  if (raw === "entries" || raw === "matches") {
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

const LEDGER_PARAM_DEFAULTS = {
  direction: "ALL",
  state: "ALL",
  assoc: "ALL",
  rev: "ALL",
  account: "ALL",
  mstatus: "ALL",
  sort: "occurred_at",
  order: "desc",
} as const;

const SHORT_SCAN_UNAVAILABLE: Readonly<
  Record<string, { label: string; tone: "muted" | "warning" | "danger" }>
> = {
  in_progress: { label: "查账进行中", tone: "muted" },
  transitioning: { label: "查账启动中", tone: "muted" },
  demo_read_only: { label: "演示模式不可查账", tone: "muted" },
  not_configured: { label: "未配置收款账号", tone: "warning" },
  account_disabled: { label: "账号已停用", tone: "warning" },
  maintenance: { label: "维护中暂停查账", tone: "warning" },
  stopped: { label: "查账服务已停止", tone: "danger" },
  stopping: { label: "系统停止中", tone: "warning" },
  storage_unavailable: { label: "存储不可用", tone: "danger" },
  database_unavailable: { label: "数据库不可用", tone: "danger" },
  unavailable: { label: "后台暂不可查账", tone: "warning" },
};

/**
 * Pure ledger & payment-match query console (`支付宝流水` + `收款关联`).
 * Exceptions & conflicts live exclusively in `/work-items` to keep inbox vs ledger boundaries clear.
 */
export function LedgerPage({ defaultTab = "entries" }: { defaultTab?: LedgerHubTab }) {
  const {
    searchParams,
    searchRef,
    patchParams: patchSearchParams,
    updateParams,
    cancelPendingSearch,
  } = useListSearchParams(LEDGER_PARAM_DEFAULTS);
  const { demoReadOnly } = useAuth();
  const { accounts, status, siteName } = useWorkspace();

  const rawTabParam = searchParams.get("tab");
  const tab = resolveTab(rawTabParam, defaultTab);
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
  const hasReversals = searchParams.get("rev") === "YES";
  const minAmountCents = parseCentsParam(searchParams.get("min"));
  const maxAmountCents = parseCentsParam(searchParams.get("max"));
  const rawFrom = searchParams.get("from") ?? undefined;
  const rawTo = searchParams.get("to") ?? undefined;
  const occurredFrom = rawFrom ?? rawTo;
  const occurredTo = rawTo ?? rawFrom;
  const sortBy: "occurred_at" | "amount_cents" =
    searchParams.get("sort") === "amount_cents" ? "amount_cents" : "occurred_at";
  const sortOrder: "asc" | "desc" = searchParams.get("order") === "asc" ? "asc" : "desc";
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
    hasReversals ? "1" : "0",
    minAmountCents ?? "",
    maxAmountCents ?? "",
    occurredFrom ?? "",
    occurredTo ?? "",
    sortBy,
    sortOrder,
    matchStatus,
  ].join("|");
  const paging = useCursorPagination(ownerKey);
  const tabScrollRef = useScrollFade<HTMLDivElement>(tab);

  const [scanning, setScanning] = useState(false);
  const [activeId, setActiveId] = useDetailSelection();
  const lastMetaRef = useRef<{ id: string; title: string; description?: string } | null>(null);

  const patchParams = (updates: Record<string, string | undefined>) => {
    paging.reset();
    patchSearchParams(updates);
  };

  const currentCursor = paging.cursor;

  const switchTab = (next: LedgerHubTab) => {
    if (next === tab) return;
    cancelPendingSearch();
    paging.reset();
    lastMetaRef.current = null;
    updateParams((params) => {
      for (const key of [
        "q",
        "direction",
        "dir",
        "state",
        "assoc",
        "account",
        "rev",
        "reversals",
        "min",
        "max",
        "from",
        "to",
        "sort",
        "order",
        "mstatus",
      ]) {
        params.delete(key);
      }
      if (next === defaultTab) params.delete("tab");
      else params.set("tab", next);
    }, false);
  };

  const entriesQuery = useQuery({
    queryKey: [
      "ledger-entries",
      q,
      direction,
      state,
      assoc,
      accountFilter,
      hasReversals,
      minAmountCents ?? null,
      maxAmountCents ?? null,
      occurredFrom ?? null,
      occurredTo ?? null,
      sortBy,
      sortOrder,
      currentCursor ?? null,
    ],
    enabled: tab === "entries" && rawTabParam !== "exceptions" && rawTabParam !== "conflicts",
    queryFn: ({ signal }) =>
      result(
        api.listAdministratorLedgerEntries({
          query: {
            ...(q.trim() ? { q: q.trim() } : {}),
            ...(direction !== "ALL" ? { direction } : {}),
            ...(state !== "ALL" ? { state } : {}),
            ...(assoc !== "ALL" ? { association_status: assoc } : {}),
            ...(hasReversals ? { has_reversals: true } : {}),
            ...(minAmountCents !== undefined ? { min_amount_cents: minAmountCents } : {}),
            ...(maxAmountCents !== undefined ? { max_amount_cents: maxAmountCents } : {}),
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

  const matchesQuery = useQuery({
    queryKey: ["recon-matches", matchStatus, q, currentCursor ?? null],
    enabled: tab === "matches" && rawTabParam !== "exceptions" && rawTabParam !== "conflicts",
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
  const globalManualScan = ledgerHealth?.manual_scan;
  const globalHardReason =
    globalManualScan &&
    !globalManualScan.available &&
    (globalManualScan.unavailable_reason === "demo_read_only" ||
      globalManualScan.unavailable_reason === "database_unavailable")
      ? globalManualScan.unavailable_reason
      : null;
  const selectedAccount =
    tab === "entries" && accountFilter !== "ALL"
      ? accounts.find((a) => a.id === accountFilter)
      : undefined;
  const scannableAccounts = useMemo(
    () =>
      globalHardReason
        ? []
        : accounts.filter((a) => a.enabled && a.configured && a.manual_scan?.available),
    [accounts, globalHardReason],
  );
  const multiAccountScan =
    !selectedAccount &&
    !globalHardReason &&
    globalManualScan?.unavailable_reason === "not_configured" &&
    scannableAccounts.length > 0;
  const configuredActiveCount = useMemo(
    () => accounts.filter((a) => a.environment === "PRODUCTION" && a.enabled && a.configured).length,
    [accounts],
  );
  const manualScan = globalHardReason
    ? globalManualScan
    : selectedAccount?.manual_scan ?? globalManualScan;
  const scanRunning =
    scanning ||
    manualScan?.request?.state === "WAITING" ||
    manualScan?.request?.state === "RUNNING" ||
    (multiAccountScan &&
      scannableAccounts.some(
        (a) =>
          a.manual_scan?.request?.state === "WAITING" ||
          a.manual_scan?.request?.state === "RUNNING",
      ));
  const scanDisabled =
    scanRunning || (!multiAccountScan && (manualScan ? !manualScan.available : false));
  const scanUnavailableTip =
    !multiAccountScan && manualScan && !manualScan.available
      ? manualScan.unavailable_reason === "not_configured" && configuredActiveCount > 1
        ? "所有收款账号当前暂不可手动查账"
        : manualScan.unavailable_reason
          ? (MANUAL_SCAN_UNAVAILABLE_LABEL[manualScan.unavailable_reason] ??
            manualScan.unavailable_reason)
          : "刚完成同步，请稍候再试"
      : undefined;
  const syncAgeText = ledgerHealth
    ? ledgerHealth.last_success_age_milliseconds !== null
      ? `同步于 ${formatRelativeAge(ledgerHealth.last_success_age_milliseconds)}`
      : "尚未同步"
    : null;
  const scanStateHint = (() => {
    if (demoReadOnly || !ledgerHealth) return null;
    if (scanRunning) return { label: "正在查账", tone: "muted" as const };
    if (multiAccountScan || !manualScan || manualScan.available) return null;
    const reason = manualScan.unavailable_reason;
    if (reason === "not_configured" && configuredActiveCount > 1) {
      return { label: "后台暂不可查账", tone: "warning" as const };
    }
    if (reason && SHORT_SCAN_UNAVAILABLE[reason]) {
      return SHORT_SCAN_UNAVAILABLE[reason]!;
    }
    if (reason) {
      return { label: "后台暂不可查账", tone: "warning" as const };
    }
    return { label: "稍候可查", tone: "muted" as const };
  })();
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
      if (multiAccountScan) {
        await scanAccounts(scannableAccounts);
      } else {
        await result(
          api.requestLedgerScan({
            body:
              tab === "entries" && accountFilter !== "ALL"
                ? { alipay_account_id: accountFilter }
                : {},
          }),
        );
        toast.add({ title: "已提交查账请求", type: "success" });
        await refreshOperationalData();
      }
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
          const primary = row.other_account ?? row.memo ?? "未提供对方信息";
          const account = row.alipay_account_name ?? row.alipay_account_id;
          return (
            <div className="flex w-0 min-w-full flex-col gap-0.5">
              <span className="inline-flex min-w-0 items-center gap-1.5">
                {!row.content_consistent && (
                  <AlertTriangleIcon
                    className="size-3.5 shrink-0 text-danger-foreground"
                    aria-label="副本不一致"
                  />
                )}
                <span
                  title={primary}
                  className="truncate text-sm font-medium text-foreground"
                >
                  {primary}
                </span>
                {account && (
                  <span title={account} className="max-w-[48%] shrink-0 truncate text-xs text-muted-foreground">
                    {account}
                  </span>
                )}
              </span>
              <CopyText
                subtle
                truncate="middle"
                value={row.external_event_id}
                label="外部流水号"
                className="w-fit max-w-full text-xs text-muted-foreground"
              />
            </div>
          );
        },
      },
      {
        id: "state",
        header: "状态",
        className: "w-[100px]",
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
              truncate="middle"
              label="商户单号"
              className="max-w-[184px] text-xs text-foreground"
            />
          ) : row.reversed_match_count > 0 ? (
            <Badge variant="outline" className="text-xs">
              关联曾撤销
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

  const matchCols = useMemo<ColumnDef<PaymentMatchDetail>[]>(
    () => [
      {
        id: "order",
        header: "商户单号",
        cell: (r) => {
          const name = r.order.site_name ?? siteName(r.order.api_client_id);
          return (
            <div className="flex w-0 min-w-full flex-col gap-0.5">
              <CopyText
                subtle
                value={r.order.merchant_order_no}
                truncate="middle"
                label="商户单号"
                className="w-fit max-w-full font-medium text-foreground"
              />
              <span className="truncate text-xs text-muted-foreground">
                {name} · {r.order.product_name}
              </span>
              <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground @min-[56rem]/main:hidden">
                流水
                <CopyText subtle truncate="middle" value={r.ledger_entry.external_event_id} label="外部流水号" />
              </span>
            </div>
          );
        },
      },
      {
        id: "external_event_id",
        header: "外部流水号",
        className: "hidden w-[24%] @min-[56rem]/main:table-cell",
        cell: (r) => (
          <div className="w-0 min-w-full">
            <CopyText subtle truncate="middle" value={r.ledger_entry.external_event_id} label="外部流水号" />
          </div>
        ),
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
  const matchRows = matchesQuery.data?.data ?? [];

  const activeIds = useMemo(
    () =>
      tab === "entries"
        ? entryRows.map((r) => r.ledger_entry_id)
        : matchRows.map((r) => r.payment_match_id),
    [tab, entryRows, matchRows],
  );
  const activeIndex = activeId ? activeIds.indexOf(activeId) : -1;
  const activeEntry =
    tab === "entries" && activeIndex >= 0 ? entryRows[activeIndex] : undefined;
  const activeMatch =
    tab === "matches" && activeIndex >= 0 ? matchRows[activeIndex] : undefined;

  const encodedActiveId = activeId ? encodeURIComponent(activeId) : null;
  const activeFullPage =
    encodedActiveId && tab === "entries"
      ? `/ledger/${encodedActiveId}`
      : encodedActiveId && tab === "matches"
        ? `/reconciliation/matches/${encodedActiveId}`
        : undefined;

  const dirty =
    q !== "" ||
    (tab === "entries" &&
      (direction !== "ALL" ||
        state !== "ALL" ||
        assoc !== "ALL" ||
        hasReversals ||
        minAmountCents !== undefined ||
        maxAmountCents !== undefined ||
        accountFilter !== "ALL" ||
        Boolean(occurredFrom || occurredTo))) ||
    (tab === "matches" && matchStatus !== "ALL");

  if (rawTabParam === "exceptions") {
    return <Navigate to="/work-items?type=FINANCIAL_EXCEPTION" replace />;
  }
  if (rawTabParam === "conflicts") {
    return <Navigate to="/work-items?type=LEDGER_CONFLICT" replace />;
  }

  const actionableCount = openExceptions + openConflicts;
  const idleScanLabel =
    tab === "entries" && accountFilter !== "ALL" ? "查此账号" : "立即查账";

  return (
    <PageShell width="xl">
      {/* Pure ledger tabs paired with sync status & scan trigger */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs
          value={tab}
          onValueChange={(v) => switchTab(resolveTab(String(v), defaultTab))}
          className="max-w-full min-w-0 @max-[15rem]/main:w-full"
        >
          <TabsList ref={tabScrollRef} className="flex-wrap gap-y-0.5 @max-[15rem]/main:w-full @max-[15rem]/main:*:data-[slot=tabs-trigger]:grow @max-[15rem]/main:*:data-[slot=tabs-trigger]:px-1 @max-[15rem]/main:*:data-[slot=tabs-trigger]:text-xs">
            <TabsTrigger value="entries" className="shrink-0">
              支付宝流水
            </TabsTrigger>
            <TabsTrigger value="matches" className="shrink-0">
              收款关联
            </TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
          {isSandboxEnv && (
            <Badge
              variant="outline"
              className={cn(
                "text-xs text-warning-foreground transition-opacity duration-(--motion-fast)",
                tab !== "entries" && "pointer-events-none opacity-0",
              )}
              aria-hidden={tab !== "entries" || undefined}
            >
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
                    <div className="flex flex-col gap-1 rounded-md bg-danger/50 p-2.5 text-danger-foreground">
                      <div className="font-medium wrap-anywhere">
                        {SCAN_KIND_LABEL[ledgerHealth.diagnostics.latest_failure.scan_kind] ??
                          ledgerHealth.diagnostics.latest_failure.scan_kind}{" "}
                        · {ledgerHealth.diagnostics.latest_failure.error_code}
                      </div>
                      <div className="wrap-anywhere">
                        {ledgerHealth.diagnostics.latest_failure.reason}
                      </div>
                      <div className="mt-0.5 flex flex-col gap-0.5 border-t border-danger-foreground/20 pt-1 text-[11px] opacity-90 tabular-nums">
                        <span>
                          账单时段 {preciseDateTime(ledgerHealth.diagnostics.latest_failure.window_start)} –{" "}
                          {preciseDateTime(ledgerHealth.diagnostics.latest_failure.window_end)}
                        </span>
                        <span>
                          失败时间 {preciseDateTime(ledgerHealth.diagnostics.latest_failure.occurred_at)}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              </PopoverContent>
            </Popover>
          ) : syncAgeText ? (
            <span className="hidden text-xs text-muted-foreground tabular-nums sm:inline">
              {syncAgeText}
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
              <ButtonBusyContent pending={scanRunning} pendingLabel="查账中…">
                <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
                {idleScanLabel}
              </ButtonBusyContent>
            </Button>
          )}
        </div>
      </div>

      {syncAgeText && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground tabular-nums sm:hidden">
          <span>{syncAgeText}</span>
          {scanStateHint && (
            <>
              <span aria-hidden="true" className="text-muted-foreground/60">
                ·
              </span>
              <span
                className={cn(
                  scanStateHint.tone === "danger"
                    ? "text-danger-foreground"
                    : scanStateHint.tone === "warning"
                      ? "text-warning-foreground"
                      : "text-muted-foreground",
                )}
              >
                {scanStateHint.label}
              </span>
            </>
          )}
        </div>
      )}

      {actionableCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/80 bg-muted/30 px-3.5 py-2 text-xs">
          <span className="text-muted-foreground tabular-nums">
            {openExceptions > 0 && (
              <span className="font-medium text-foreground">{openExceptions} 项账务异常</span>
            )}
            {openExceptions > 0 && openConflicts > 0 && "、"}
            {openConflicts > 0 && (
              <span className="font-medium text-foreground">{openConflicts} 项账本冲突</span>
            )}
            {" "}待核对
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {openExceptions > 0 && (
              <Button
                variant="outline"
                size="xs"
                render={<Link to="/work-items?type=FINANCIAL_EXCEPTION" />}
                nativeButton={false}
              >
                处理异常
                <ArrowUpRightIcon data-icon="inline-end" aria-hidden="true" />
              </Button>
            )}
            {openConflicts > 0 && (
              <Button
                variant="outline"
                size="xs"
                render={<Link to="/work-items?type=LEDGER_CONFLICT" />}
                nativeButton={false}
              >
                处理冲突
                <ArrowUpRightIcon data-icon="inline-end" aria-hidden="true" />
              </Button>
            )}
          </div>
        </div>
      )}

      <PageToolbar>
        <ToolbarSearch
          searchRef={searchRef}
          value={q}
          onChange={(v) => patchParams({ q: v || undefined })}
          placeholder={
            tab === "entries"
              ? "搜索流水号、对方账户或备注…"
              : "搜索商户单号、流水号…"
          }
          ariaLabel="搜索流水与收款关联"
        />
        {tab === "entries" && (() => {
          const extraFilterCount =
            (direction !== "ALL" ? 1 : 0) +
            (assoc !== "ALL" ? 1 : 0) +
            (hasReversals ? 1 : 0) +
            (accountFilter !== "ALL" ? 1 : 0);
          return (
            <>
              <FacetedFilter
                label="状态"
                value={state}
                allValue="ALL"
                options={STATE_OPTIONS}
                onChange={(v) => patchParams({ state: v })}
              />
              <AmountRangeFilter
                minCents={minAmountCents}
                maxCents={maxAmountCents}
                onApply={(min, max) =>
                  patchParams({
                    min: min !== undefined ? String(min) : undefined,
                    max: max !== undefined ? String(max) : undefined,
                  })
                }
              />
              <ToolbarDateRange
                from={occurredFrom}
                to={occurredTo}
                onChange={(f, t) => patchParams({ from: f, to: t })}
                label="入账日期"
              />
              <Popover>
                <PopoverTrigger
                  render={
                    <Button
                      type="button"
                      variant="outline"
                      className={cn(
                        TOOLBAR_CONTROL_CLS,
                        "gap-1.5 border-dashed bg-background px-2.5 text-xs font-normal",
                        extraFilterCount > 0 && "border-solid border-foreground/40 bg-accent/50",
                      )}
                    />
                  }
                >
                  <SlidersHorizontalIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  <span>更多筛选</span>
                  {extraFilterCount > 0 && (
                    <Badge
                      variant="secondary"
                      className="h-4.5 min-w-4.5 rounded-sm px-1 font-mono text-[11px] tabular-nums"
                    >
                      {extraFilterCount}
                    </Badge>
                  )}
                </PopoverTrigger>
                <PopoverContent align="start" className="w-72 p-3.5">
                  <FieldGroup className="gap-3">
                    <Field>
                      <FieldLabel className="text-xs">收支方向</FieldLabel>
                      <ToolbarSelect
                        value={direction}
                        items={DIRECTION_OPTIONS}
                        ariaLabel="按收支方向筛选"
                        className="w-full"
                        onChange={(v) => patchParams({ direction: v })}
                      />
                    </Field>
                    <Field>
                      <FieldLabel className="text-xs">订单关联</FieldLabel>
                      <ToolbarSelect
                        value={assoc}
                        items={ASSOC_OPTIONS}
                        ariaLabel="按订单关联筛选"
                        className="w-full"
                        onChange={(v) => patchParams({ assoc: v })}
                      />
                    </Field>
                    <Field>
                      <FieldLabel className="text-xs">撤销记录</FieldLabel>
                      <ToolbarSelect
                        value={hasReversals ? "YES" : "ALL"}
                        items={REVERSAL_OPTIONS}
                        ariaLabel="按撤销记录筛选"
                        className="w-full"
                        onChange={(v) => patchParams({ rev: v })}
                      />
                    </Field>
                    {accountOptions.length > 2 && (
                      <Field>
                        <FieldLabel className="text-xs">收款账号</FieldLabel>
                        <ToolbarSelect
                          value={accountFilter}
                          items={accountOptions}
                          ariaLabel="按收款账号筛选"
                          className="w-full"
                          onChange={(v) => patchParams({ account: v })}
                        />
                      </Field>
                    )}
                  </FieldGroup>
                </PopoverContent>
              </Popover>
            </>
          );
        })()}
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
            cancelPendingSearch();
            if (tab === "entries") {
              patchParams({
                q: undefined,
                direction: undefined,
                state: undefined,
                assoc: undefined,
                rev: undefined,
                min: undefined,
                max: undefined,
                account: undefined,
                from: undefined,
                to: undefined,
              });
            } else {
              patchParams({ q: undefined, mstatus: undefined });
            }
          }}
        />
      </PageToolbar>

      {tab === "entries" && (
        <>
          {entriesQuery.error && (
            <ErrorState error={entriesQuery.error} onRetry={() => void entriesQuery.refetch()} />
          )}
          {entriesQuery.error && entryRows.length === 0 ? (
            <ErrorPaginationBar
              hasPrev={paging.hasPrev}
              pageNumber={paging.pageIndex}
              loading={entriesQuery.isFetching}
              onPrev={paging.goPrev}
              onFirst={paging.reset}
            />
          ) : (
            <DataTable
              tableLabel="支付宝流水列表"
              rows={entryRows}
              columns={entryCols}
              getRowId={(r) => r.ledger_entry_id}
              loading={entriesQuery.isPending}
              activeRowId={activeId}
              onRowClick={(r) => {
                cancelPendingSearch();
                setActiveId(r.ledger_entry_id);
              }}
              rowClassName="h-auto"
              cellClassName="h-auto py-2.5"
              sortBy={sortBy}
              sortOrder={sortOrder}
              onSortChange={handleSort}
              emptyTitle={dirty ? "没有匹配的流水记录" : "暂无流水记录"}
              emptyDescription={dirty ? "" : "可到「收款账号」检查查账状态。"}
              emptyAction={
                dirty ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      cancelPendingSearch();
                      patchParams({
                        q: undefined,
                        direction: undefined,
                        state: undefined,
                        assoc: undefined,
                        rev: undefined,
                        min: undefined,
                        max: undefined,
                        account: undefined,
                        from: undefined,
                        to: undefined,
                      });
                    }}
                  >
                    重置筛选
                  </Button>
                ) : undefined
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
                const account = row.alipay_account_name ?? row.alipay_account_id;
                return (
                  <div className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground tabular-nums">
                    <div className="flex items-baseline justify-between gap-2 text-sm font-medium text-foreground">
                      <span className="flex min-w-0 items-center gap-1.5">
                        {!row.content_consistent && (
                          <AlertTriangleIcon className="size-3.5 shrink-0 text-danger-foreground" aria-label="同一流水的记录不一致" />
                        )}
                        <span className="truncate">{row.other_account ?? row.memo ?? "未提供对方信息"}</span>
                      </span>
                      <span className={cn("shrink-0 font-semibold", row.amount_cents === null && "text-danger-foreground")}>
                        {row.amount_cents === null ? "不一致" : `${row.direction === "DEBIT" ? "-" : ""}${money(row.amount_cents)}`}
                      </span>
                    </div>
                    <div className="flex items-center gap-1">
                      <span className="shrink-0">流水</span>
                      <CompactId value={row.external_event_id} />
                    </div>
                    {row.active_match && (
                      <div className="flex items-center gap-1">
                        <span className="shrink-0">订单</span>
                        <CompactId value={row.active_match.merchant_order_no} />
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <StatusDot
                        label={`${row.direction ? `${LEDGER_DIRECTION_LABEL[row.direction]} · ` : ""}${m.label}`}
                        tone={m.tone}
                        className="text-xs"
                      />
                      {!row.active_match && row.reversed_match_count > 0 && <span>关联曾撤销</span>}
                      <span className="flex flex-auto items-center gap-2">
                        {account && <span title={account} className="w-12 grow truncate">{account}</span>}
                        <span title={preciseDateTime(row.occurred_at)} className="ml-auto shrink-0">
                          {compactDateTime(row.occurred_at)}
                        </span>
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
          {matchesQuery.error && matchRows.length === 0 ? (
            <ErrorPaginationBar
              hasPrev={paging.hasPrev}
              pageNumber={paging.pageIndex}
              loading={matchesQuery.isFetching}
              onPrev={paging.goPrev}
              onFirst={paging.reset}
            />
          ) : (
            <DataTable
              tableLabel="收款关联列表"
              rows={matchRows}
              columns={matchCols}
              getRowId={(r) => r.payment_match_id}
              loading={matchesQuery.isPending}
              activeRowId={activeId}
              onRowClick={(r) => {
                cancelPendingSearch();
                setActiveId(r.payment_match_id);
              }}
              rowClassName="h-auto"
              cellClassName="h-auto py-2.5"
              emptyTitle={dirty ? "没有匹配的收款关联" : "暂无收款关联"}
              emptyDescription={dirty ? "" : "订单自动匹配或人工确认后会生成收款关联。"}
              emptyAction={
                dirty ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      cancelPendingSearch();
                      patchParams({ q: undefined, mstatus: undefined });
                    }}
                  >
                    重置筛选
                  </Button>
                ) : undefined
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
                <div className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground tabular-nums">
                  <div className="flex items-baseline justify-between gap-2 text-foreground">
                    <CompactId value={r.order.merchant_order_no} className="font-medium" />
                    <span className="shrink-0 text-sm font-semibold">{money(r.ledger_entry.amount_cents)}</span>
                  </div>
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="max-w-[45%] shrink-0 truncate">{r.order.site_name ?? siteName(r.order.api_client_id)}</span>
                    <span className="truncate border-l pl-1.5">{r.order.product_name}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <StatusDot
                      label={MATCH_STATUS_META[r.status]?.label ?? r.status}
                      tone={MATCH_STATUS_META[r.status]?.tone ?? "muted"}
                      className="text-xs"
                    />
                    <span>{MATCH_EVIDENCE_LABEL[r.evidence_type] ?? r.evidence_type}</span>
                    <span title={preciseDateTime(r.created_at)} className="ml-auto shrink-0">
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
            ? (activeEntry.other_account ?? activeEntry.memo ?? "流水详情")
            : tab === "matches" && activeMatch
              ? activeMatch.order.merchant_order_no
              : null;
        const computedDesc =
          tab === "entries" && activeEntry
            ? activeEntry.external_event_id
            : tab === "matches" && activeMatch
              ? `${money(activeMatch.ledger_entry.amount_cents)} · ${MATCH_EVIDENCE_LABEL[activeMatch.evidence_type] ?? activeMatch.evidence_type}`
              : undefined;
        if (activeId && computedTitle) {
          lastMetaRef.current = { id: activeId, title: computedTitle, description: computedDesc };
        }
        const cached = activeId && lastMetaRef.current?.id === activeId ? lastMetaRef.current : null;
        const fallbackTitle = tab === "entries" ? "流水详情" : "收款关联";
        return (
          <DetailSheet
            open={activeId !== null}
            onOpenChange={(open) => !open && setActiveId(null)}
            scrollResetKey={activeId}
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
