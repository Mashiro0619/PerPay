import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation, useNavigate, useParams } from "react-router";
import { DownloadIcon, RefreshCwIcon, SlidersHorizontalIcon, XIcon } from "lucide-react";
import { cn } from "cn";
import {
  AUDIT_ACTIVITY_ONLY_CATEGORIES,
  auditEventsQuery,
  auditMetadataKey,
  auditMetadataQuery,
  isAuditActivityIncluded,
  readAuditFilters,
} from "@/api/audit";
import { api, csvResult, queryClient } from "@/api/client";
import { CompactId, CopyText } from "@/components/copy-text";
import {
  ColumnToggleButton,
  DataTable,
  ErrorPaginationBar,
  useHiddenColumns,
  type ColumnDef,
} from "@/components/data-table";
import { MobileBackLink } from "@/components/detail-layout";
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
  ToolbarSelect,
} from "@/components/page-toolbar";
import { ToolbarDateRange } from "@/components/toolbar-date-range";
import { StatusPill } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonBusyContent } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { AuditDetailView } from "@/features/audit/audit-detail-view";
import { useCursorPagination } from "@/hooks/use-cursor-pagination";
import { useListSearchParams } from "@/hooks/use-list-search-params";
import { triggerBlobDownload } from "@/lib/download";
import { compactDateTime, preciseDateTime, shortId } from "@/lib/format";
import {
  ACTOR_TYPE_LABEL,
  HEALTH_STATE_META,
  auditActionLabel,
} from "@/lib/labels";
import { formatAuditClient } from "@/lib/session-device";
import { parseMultiSiteParam, serializeMultiSiteParam } from "@/lib/site-filter";
import {
  AUDIT_ACTOR_TYPES,
  AUDIT_CATEGORIES,
  AUDIT_CATEGORY_LABELS,
  AUDIT_UNASSOCIATED_SITE,
  type AuditCategory,
  type AuditEventItem,
  type AuditSource,
} from "../../../src/shared/audit";
import { createdDatePreset } from "../../../src/shared/created-dates";

const OUTCOME_OPTIONS = [
  { value: "ALL", label: "全部结果" },
  { value: "SUCCESS", label: "成功" },
  { value: "FAILURE", label: "失败" },
] as const;

const ACTOR_OPTIONS = [
  { value: "ALL", label: "全部主体" },
  ...AUDIT_ACTOR_TYPES.map((a) => ({ value: a, label: ACTOR_TYPE_LABEL[a] ?? a })),
];

function methodBadgeTone(method: string): string {
  switch (method.toUpperCase()) {
    case "POST":
      return "text-foreground border-border bg-secondary/70";
    case "PUT":
    case "PATCH":
      return "text-warning-foreground border-warning-foreground/25 bg-warning/50";
    case "DELETE":
      return "text-danger-foreground border-danger-foreground/25 bg-danger/50";
    default:
      return "text-muted-foreground border-border bg-muted/45";
  }
}

function httpStatusTone(status: number): string {
  if (status >= 500) return "text-danger-foreground font-medium";
  if (status >= 400) return "text-warning-foreground font-medium";
  return "text-muted-foreground";
}

function daysBetweenInclusive(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.floor(Math.abs(b - a) / 86_400_000) + 1;
}

const AUDIT_PARAM_DEFAULTS = {
  category: "ALL",
  actor_type: "ALL",
  outcome: "ALL",
  action: "ALL",
} as const;

function AuditRequest({ item }: { item: AuditEventItem }) {
  if (!item.route && !item.http_method && item.http_status == null) return null;
  return (
    <span className="flex min-w-0 items-center gap-1.5 font-mono text-xs">
      {item.http_method && (
        <span className={cn("shrink-0 rounded border px-1 font-semibold", methodBadgeTone(item.http_method))}>
          {item.http_method}
        </span>
      )}
      {item.route && (
        <span title={item.route} dir="rtl" className="min-w-0 truncate text-left text-foreground/85">
          <bdi dir="ltr">{item.route}</bdi>
        </span>
      )}
      {item.http_status != null && (
        <span className={cn("shrink-0 tabular-nums", httpStatusTone(item.http_status))}>{item.http_status}</span>
      )}
    </span>
  );
}

/**
 * Unified audit log console: every row combines the business event with its linked
 * HTTP method, route, status, IP, and client in a single consistent table. Routine
 * read-only HTTP requests and background jobs stay hidden by default and can be
 * toggled on-demand inside "更多筛选".
 */
export function AuditPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const locationRef = useRef(location);
  locationRef.current = location;

  const {
    searchParams,
    searchRef,
    patchParams: patchSearchParams,
    updateParams,
    cancelPendingSearch,
  } = useListSearchParams(AUDIT_PARAM_DEFAULTS);
  const rawQ = searchParams.get("q") ?? "";
  const includeActivity = isAuditActivityIncluded(searchParams);

  // Normalize half-bound date ranges so `?created_from=YYYY-MM-DD` never hits backend 422.
  const filters = useMemo(() => {
    const parsed = readAuditFilters(searchParams);
    const normalizedFrom = parsed.created_from ?? parsed.created_to;
    const normalizedTo = parsed.created_to ?? parsed.created_from;
    return {
      ...parsed,
      ...(normalizedFrom && normalizedTo
        ? { created_from: normalizedFrom, created_to: normalizedTo }
        : {}),
    };
  }, [searchParams]);

  const filterKey = JSON.stringify(filters);
  const paging = useCursorPagination(filterKey);

  const [active, setActive] = useDetailSelection<{ source: AuditSource; event_id: string }>();
  const lastRowRef = useRef<AuditEventItem | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportRange, setExportRange] = useState(() => createdDatePreset(30));
  const [exporting, setExporting] = useState(false);

  const currentCursor = paging.cursor;
  const metaQuery = useQuery(auditMetadataQuery());
  const listQuery = useQuery(auditEventsQuery(filters, currentCursor));

  const setParam = (updates: Record<string, string | undefined>) => {
    paging.reset();
    patchSearchParams(updates);
  };

  const toggleIncludeActivity = (enabled: boolean) => {
    paging.reset();
    updateParams((next) => {
      next.delete("source");
      next.delete("view");
      if (enabled) {
        next.set("include_activity", "1");
      } else {
        next.delete("include_activity");
        const cat = next.get("category") as AuditCategory | null;
        if (cat && AUDIT_ACTIVITY_ONLY_CATEGORIES.has(cat)) {
          next.delete("category");
          next.delete("action");
        } else {
          const selectedAction = next.get("action");
          if (selectedAction) {
            const allActions = metaQuery.data?.data.actions ?? [];
            const matchesCore = allActions.some(
              (item) =>
                item.action === selectedAction && !AUDIT_ACTIVITY_ONLY_CATEGORIES.has(item.category),
            );
            if (!matchesCore) next.delete("action");
          }
        }
      }
    });
  };

  const rows: readonly AuditEventItem[] = listQuery.data?.data ?? [];
  const nextCursor = listQuery.data?.page.next_cursor ?? null;
  const retention = metaQuery.data?.data.retention;
  const isTransitioning = listQuery.isPlaceholderData;

  const activeIndex =
    !isTransitioning && active
      ? rows.findIndex((r) => r.source === active.source && r.event_id === active.event_id)
      : -1;
  const matchedRow = activeIndex >= 0 ? rows[activeIndex]! : null;
  if (matchedRow) lastRowRef.current = matchedRow;
  const activeRow =
    matchedRow ??
    (active &&
    lastRowRef.current?.source === active.source &&
    lastRowRef.current?.event_id === active.event_id
      ? lastRowRef.current
      : null);

  useEffect(() => {
    if (!active || listQuery.isPending || isTransitioning || listQuery.isError) return;
    const inCurrentRows = rows.some(
      (r) => r.source === active.source && r.event_id === active.event_id,
    );
    if (inCurrentRows) return;
    lastRowRef.current = null;
    const loc = locationRef.current;
    const nextState: Record<string, unknown> = {
      ...((loc.state as Record<string, unknown> | null) ?? {}),
    };
    delete nextState.detailSelection;
    delete nextState.relatedDetails;
    void navigate(
      { pathname: loc.pathname, search: loc.search, hash: loc.hash },
      {
        preventScrollReset: true,
        replace: true,
        state: Object.keys(nextState).length > 0 ? nextState : null,
      },
    );
  }, [active, rows, listQuery.isPending, isTransitioning, listQuery.isError, navigate]);

  const categoryOptions = useMemo(() => {
    const allowed = includeActivity
      ? AUDIT_CATEGORIES
      : AUDIT_CATEGORIES.filter((c) => !AUDIT_ACTIVITY_ONLY_CATEGORIES.has(c));
    return [
      { value: "ALL", label: "全部分类" },
      ...allowed.map((c) => ({ value: c, label: AUDIT_CATEGORY_LABELS[c] })),
    ];
  }, [includeActivity]);

  const actionOptions = useMemo(() => {
    const list = metaQuery.data?.data.actions ?? [];
    const filtered = list.filter((item) => {
      if (filters.category && item.category !== filters.category) return false;
      if (!includeActivity && AUDIT_ACTIVITY_ONLY_CATEGORIES.has(item.category)) {
        return false;
      }
      return true;
    });
    const seen = new Set<string>();
    const opts: Array<{ value: string; label: string }> = [{ value: "ALL", label: "全部动作" }];
    for (const item of filtered) {
      if (seen.has(item.action)) continue;
      seen.add(item.action);
      const label = auditActionLabel(item.action);
      opts.push({
        value: item.action,
        label: label !== item.action ? label : item.action,
      });
    }
    if (filters.action && !seen.has(filters.action)) {
      opts.push({ value: filters.action, label: auditActionLabel(filters.action) });
    }
    return opts;
  }, [metaQuery.data, filters.category, filters.action, includeActivity]);

  const rawSiteParam = searchParams.get("site_id");
  const siteFilters = useMemo(() => parseMultiSiteParam(rawSiteParam), [rawSiteParam]);
  const metaSites = metaQuery.data?.data.sites ?? [];
  const siteOptions = useMemo(() => {
    const opts: Array<{ value: string; label: string }> = [
      { value: AUDIT_UNASSOCIATED_SITE, label: "无关联网站" },
      ...metaSites.map((s) => ({
        value: s.site_id,
        label: s.deleted
          ? `${s.site_name ?? s.site_id}（已删除）`
          : (s.site_name ?? s.site_id),
      })),
    ];
    const seen = new Set(opts.map((o) => o.value));
    for (const id of siteFilters) {
      if (!seen.has(id)) {
        seen.add(id);
        opts.push({ value: id, label: id });
      }
    }
    return opts;
  }, [metaSites, siteFilters]);

  const capture = metaQuery.data?.data.capture;
  const captureDegraded = Boolean(capture && capture.state !== "healthy");
  const captureMeta = capture
    ? (HEALTH_STATE_META[capture.state] ?? { label: capture.state, tone: "muted" as const })
    : null;

  const exportDays = daysBetweenInclusive(exportRange.from, exportRange.to);
  const exportTooLong = exportDays > 366;

  const handleExport = async () => {
    if (exportTooLong) {
      toast.add({ title: "单次导出最多支持 366 天", type: "warning" });
      return;
    }
    setExporting(true);
    try {
      const blob = await csvResult(
        api.exportAuditEvents({
          body: {
            ...filters,
            created_from: exportRange.from,
            created_to: exportRange.to,
          },
          parseAs: "text",
        }),
      );
      triggerBlobDownload(blob, `audit_${exportRange.from}_${exportRange.to}.csv`);
      toast.add({ title: "审计日志 CSV 导出成功", type: "success" });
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

  const columns = useMemo<ColumnDef<AuditEventItem>[]>(
    () => [
      {
        id: "occurred_at",
        header: "时间",
        className: "w-[88px] px-2 pl-3.5",
        cell: (r) => (
          <span
            title={preciseDateTime(r.occurred_at)}
            className="text-xs text-muted-foreground tabular-nums"
          >
            {compactDateTime(r.occurred_at)}
          </span>
        ),
      },
      {
        id: "actor",
        header: "主体",
        className: "w-[72px] px-2",
        cell: (r) => (
          <span className="block truncate text-xs text-foreground/85">
            {ACTOR_TYPE_LABEL[r.actor_type] ?? r.actor_type}
          </span>
        ),
      },
      {
        id: "event",
        header: "事件",
        hideable: false,
        className: "min-w-[156px] px-2",
        cell: (r) => {
          const label = auditActionLabel(r.action);
          const targetSite = r.site_name;
          const targetId = !targetSite && r.source_type !== "HTTP" ? r.subject_id : null;
          const tooltip = [
            label,
            targetSite ?? targetId,
            label !== r.action ? `(${r.action})` : null,
          ]
            .filter(Boolean)
            .join(" ");
          return (
            <div className="flex w-0 min-w-full items-center gap-2">
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5" title={tooltip}>
                <span className={cn("truncate text-sm font-medium", label === r.action && "font-mono text-xs")}>
                  {label}
                </span>
                {targetSite && <span className="truncate text-xs text-muted-foreground">{targetSite}</span>}
                {targetId && <CompactId value={targetId} className="text-xs text-muted-foreground" />}
              </span>
              {r.is_aggregate && r.event_count > 1 && (
                <Badge
                  variant="outline"
                  className="h-4.5 shrink-0 px-1.5 font-mono text-[11px] tabular-nums"
                >
                  ×{r.event_count}
                </Badge>
              )}
            </div>
          );
        },
      },
      {
        id: "outcome",
        header: "结果",
        align: "right",
        className: "w-[66px] px-2",
        cell: (r) => (
          <span
            className={cn(
              "text-xs",
              r.outcome === "SUCCESS"
                ? "text-success-foreground"
                : "font-medium text-danger-foreground",
            )}
          >
            {r.outcome === "SUCCESS" ? "成功" : "失败"}
          </span>
        ),
      },
      {
        id: "request",
        header: "请求",
        className: "w-[38%] px-2",
        cell: (r) => (
          <div className="w-0 min-w-full">
            <AuditRequest item={r} />
          </div>
        ),
      },
      {
        id: "ip",
        defaultHidden: true,
        header: "IP",
        className: "w-[104px] px-2",
        cell: (r) =>
          r.source_address ? (
            <CopyText
              subtle
              value={r.source_address}
              label="来源 IP"
              className="max-w-[92px] text-xs text-muted-foreground"
            />
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          ),
      },
      {
        id: "client",
        defaultHidden: true,
        header: "客户端",
        className: "w-[116px] max-w-[128px] @min-[66rem]/main:max-w-[152px] px-2",
        cell: (r) => {
          const client = formatAuditClient(r.user_agent);
          return client ? (
            <span
              title={r.user_agent ?? undefined}
              className="block max-w-[112px] truncate text-xs text-muted-foreground @min-[66rem]/main:max-w-[136px]"
            >
              {client}
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          );
        },
      },
      {
        id: "category",
        header: "分类",
        defaultHidden: true,
        className: "w-[88px] px-2",
        cell: (r) => (
          <span className="text-xs text-muted-foreground">
            {AUDIT_CATEGORY_LABELS[r.category] ?? r.category}
          </span>
        ),
      },
      {
        id: "site",
        header: "网站",
        defaultHidden: true,
        className: "w-[112px] px-2",
        cell: (r) =>
          r.site_name ? (
            <span className="block max-w-[100px] truncate text-xs text-muted-foreground">
              {r.site_name}
            </span>
          ) : r.site_id ? (
            <CompactId value={r.site_id} className="block max-w-[100px] text-xs text-muted-foreground" />
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          ),
      },
    ],
    [],
  );

  const { hidden: hiddenColumns, toggle: toggleColumn } = useHiddenColumns(columns);

  const hasFilters = Boolean(
    includeActivity ||
      filters.category ||
      filters.action ||
      filters.outcome ||
      filters.actor_type ||
      filters.site_id ||
      filters.source_address ||
      filters.created_from ||
      filters.created_to ||
      filters.q,
  );
  const extraFilterCount =
    (filters.action ? 1 : 0) +
    (filters.outcome ? 1 : 0) +
    (filters.site_id ? 1 : 0) +
    (includeActivity ? 1 : 0);

  const resetAllFilters = () => {
    cancelPendingSearch();
    paging.reset();
    updateParams((next) => {
      for (const key of [...next.keys()]) next.delete(key);
    });
  };

  const activeTitle = activeRow ? auditActionLabel(activeRow.action) : shortId(active?.event_id);
  const activeDesc = activeRow
    ? activeTitle === activeRow.action
      ? preciseDateTime(activeRow.occurred_at)
      : `${preciseDateTime(activeRow.occurred_at)} · ${activeRow.action}`
    : undefined;

  return (
    <PageShell width="xl">
      <PageToolbar
        end={
          <>
            {capture && captureDegraded && captureMeta && (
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
                  <StatusPill label={`采集${captureMeta.label}`} tone={captureMeta.tone} />
                </PopoverTrigger>
                <PopoverContent align="end" className="w-76 text-xs">
                  <div className="flex flex-col gap-1.5">
                    <div className="font-medium text-foreground">审计采集诊断</div>
                    <div className="flex justify-between text-muted-foreground">
                      <span>缓冲事件</span>
                      <span className="font-mono tabular-nums">{capture.buffered_events}</span>
                    </div>
                    <div className="flex justify-between text-muted-foreground">
                      <span>丢弃事件</span>
                      <span className="font-mono tabular-nums">{capture.dropped_events}</span>
                    </div>
                    <div className="flex justify-between text-muted-foreground">
                      <span>写入失败</span>
                      <span className="font-mono tabular-nums">{capture.write_failures}</span>
                    </div>
                    {capture.last_error_code && (
                      <div className="flex justify-between gap-2 text-muted-foreground">
                        <span className="shrink-0">最近错误</span>
                        <span className="truncate font-mono text-danger-foreground">
                          {capture.last_error_code}
                        </span>
                      </div>
                    )}
                    {capture.last_dropped_at && (
                      <div className="flex justify-between text-muted-foreground">
                        <span>最近丢弃</span>
                        <span className="font-mono tabular-nums">
                          {preciseDateTime(capture.last_dropped_at)}
                        </span>
                      </div>
                    )}
                    {capture.last_flush_at && (
                      <div className="flex justify-between text-muted-foreground">
                        <span>最近写入</span>
                        <span className="font-mono tabular-nums">
                          {preciseDateTime(capture.last_flush_at)}
                        </span>
                      </div>
                    )}
                  </div>
                </PopoverContent>
              </Popover>
            )}
            <ColumnToggleButton columns={columns} hiddenIds={hiddenColumns} onToggle={toggleColumn} />
            <Button
              type="button"
              variant="outline"
              className={TOOLBAR_CONTROL_CLS}
              aria-label="刷新"
              title="刷新"
              disabled={listQuery.isFetching}
              onClick={() => {
                paging.reset();
                void Promise.all([
                  queryClient.invalidateQueries({ queryKey: ["audit-events"] }),
                  queryClient.invalidateQueries({ queryKey: auditMetadataKey }),
                ]);
              }}
            >
              <RefreshCwIcon
                data-icon="inline-start"
                aria-hidden="true"
                className={listQuery.isFetching ? "animate-spin" : undefined}
              />
              <span className="lg:max-xl:hidden">刷新</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              className={TOOLBAR_CONTROL_CLS}
              onClick={() => {
                searchRef.current?.flush();
                if (filters.created_from) {
                  setExportRange({
                    from: filters.created_from,
                    to: filters.created_to ?? filters.created_from,
                  });
                } else {
                  setExportRange(createdDatePreset(30));
                }
                setExportOpen(true);
              }}
            >
              <DownloadIcon data-icon="inline-start" aria-hidden="true" />
              导出 CSV
            </Button>
          </>
        }
      >
        <ToolbarSearch
          searchRef={searchRef}
          value={rawQ}
          onChange={(v) => setParam({ q: v || undefined })}
          placeholder="搜索事件、路由或 IP…"
          ariaLabel="搜索审计日志"
          className="w-full md:w-44 lg:w-48 xl:w-56"
        />
        <FacetedFilter
          label="分类"
          value={filters.category ?? "ALL"}
          allValue="ALL"
          options={categoryOptions}
          onChange={(v) => setParam({ category: v, action: undefined })}
        />
        <FacetedFilter
          label="主体"
          value={filters.actor_type ?? "ALL"}
          allValue="ALL"
          options={ACTOR_OPTIONS}
          onChange={(v) => setParam({ actor_type: v })}
        />
        <ToolbarDateRange
          from={filters.created_from}
          to={filters.created_to}
          onChange={(f, t) => setParam({ created_from: f, created_to: t })}
          label="日期范围"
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
          <PopoverContent align="start" className="w-80 p-3.5">
            <FieldGroup className="gap-3">
              <Field>
                <FieldLabel className="text-xs">执行结果</FieldLabel>
                <ToolbarSelect
                  value={filters.outcome ?? "ALL"}
                  items={OUTCOME_OPTIONS}
                  ariaLabel="按执行结果筛选"
                  className="w-full"
                  onChange={(v) => setParam({ outcome: v })}
                />
              </Field>
              {(metaSites.length > 0 || siteFilters.length > 0) && (
                <Field>
                  <FieldLabel className="text-xs">关联网站</FieldLabel>
                  <MultiFacetedFilter
                    variant="field"
                    label="关联网站"
                    placeholder="全部网站"
                    ariaLabel="按关联网站筛选"
                    values={siteFilters}
                    options={siteOptions}
                    onChange={(vals) => setParam({ site_id: serializeMultiSiteParam(vals) })}
                  />
                </Field>
              )}
              {actionOptions.length > 1 && (
                <Field>
                  <FieldLabel className="text-xs">具体动作</FieldLabel>
                  <ToolbarSelect
                    value={filters.action ?? "ALL"}
                    items={actionOptions}
                    ariaLabel="按具体动作筛选"
                    className="w-full"
                    onChange={(v) => setParam({ action: v })}
                  />
                </Field>
              )}
              <Separator />
              <div className="flex items-center justify-between gap-3">
                <label
                  htmlFor="audit-include-activity"
                  className="cursor-pointer text-xs font-medium text-foreground"
                >
                  包含接口请求与后台任务
                </label>
                <Switch
                  id="audit-include-activity"
                  size="sm"
                  checked={includeActivity}
                  onCheckedChange={toggleIncludeActivity}
                />
              </div>
            </FieldGroup>
          </PopoverContent>
        </Popover>
        {includeActivity && (
          <Button
            type="button"
            variant="outline"
            onClick={() => toggleIncludeActivity(false)}
            className={cn(
              TOOLBAR_CONTROL_CLS,
              "gap-1.5 bg-background px-2.5 text-xs font-normal",
            )}
          >
            <span>接口请求与后台任务</span>
            <XIcon className="size-3 text-muted-foreground" aria-hidden="true" />
          </Button>
        )}
        {filters.source_address && (
          <Button
            type="button"
            variant="outline"
            onClick={() => setParam({ source_address: undefined })}
            className={cn(
              TOOLBAR_CONTROL_CLS,
              "gap-1.5 bg-background px-2.5 font-mono text-xs font-normal",
            )}
          >
            <span>IP {filters.source_address}</span>
            <XIcon className="size-3 text-muted-foreground" aria-hidden="true" />
          </Button>
        )}
        <ToolbarResetButton visible={hasFilters} onReset={resetAllFilters} />
      </PageToolbar>

      {isTransitioning && (
        <p role="status" className="text-sm text-muted-foreground">
          正在查找审计日志…
        </p>
      )}
      {listQuery.error && (
        <ErrorState error={listQuery.error} onRetry={() => void listQuery.refetch()} />
      )}

      {listQuery.error && rows.length === 0 ? (
        <ErrorPaginationBar
          hasPrev={paging.hasPrev}
          pageNumber={paging.pageIndex}
          loading={listQuery.isFetching}
          onPrev={paging.goPrev}
          onFirst={paging.reset}
        />
      ) : (
        <DataTable
          tableLabel="审计日志列表"
          rows={rows}
          className={cn(isTransitioning && "opacity-60")}
          columns={columns}
          hiddenColumnIds={hiddenColumns}
          getRowId={(r) => `${r.source}:${r.event_id}`}
          loading={listQuery.isPending}
          activeRowId={active ? `${active.source}:${active.event_id}` : null}
          isRowClickable={() => !isTransitioning}
          onRowClick={(r) => {
            if (isTransitioning) return;
            cancelPendingSearch();
            setActive({ source: r.source, event_id: r.event_id });
          }}
          footerSummary={includeActivity && `接口请求与后台任务保留 ${retention?.activity_days ?? 30} 天，核心审计长期保留`}
          emptyTitle={hasFilters ? "没有匹配的审计事件" : "暂无审计事件"}
          emptyDescription=""
          emptyAction={
            hasFilters ? (
              <Button type="button" variant="outline" size="sm" onClick={resetAllFilters}>
                重置筛选
              </Button>
            ) : undefined
          }
          pagination={{
            hasPrev: paging.hasPrev,
            hasNext: !isTransitioning && Boolean(nextCursor),
            pageNumber: paging.pageIndex,
            loading: listQuery.isFetching,
            onPrev: paging.goPrev,
            onNext: () => paging.goNext(nextCursor),
            onFirst: paging.reset,
          }}
          renderMobileCard={(r) => {
            const label = auditActionLabel(r.action);
            const targetSite = r.site_name;
            const targetId = !targetSite && r.source_type !== "HTTP" ? r.subject_id : null;
            const client = formatAuditClient(r.user_agent);
            return (
              <div className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
                <div className="flex items-baseline justify-between gap-2">
                  <span title={r.action} className={cn(
                    "min-w-0 truncate text-sm font-medium text-foreground",
                    label === r.action && "font-mono text-xs",
                  )}>
                    {label}
                  </span>
                  {r.is_aggregate && r.event_count > 1 && (
                    <Badge variant="outline" className="mr-auto h-4.5 shrink-0 px-1.5 tabular-nums">
                      ×{r.event_count}
                    </Badge>
                  )}
                  <span title={preciseDateTime(r.occurred_at)} className="shrink-0 tabular-nums">
                    {compactDateTime(r.occurred_at)}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="shrink-0">{ACTOR_TYPE_LABEL[r.actor_type] ?? r.actor_type}</span>
                  {targetSite && <span title={targetSite} className="truncate border-l pl-2">{targetSite}</span>}
                  {targetId && <CompactId value={targetId} />}
                  <span className={cn(
                    "ml-auto shrink-0",
                    r.outcome === "SUCCESS" ? "text-success-foreground" : "font-medium text-danger-foreground",
                  )}>
                    {r.outcome === "SUCCESS" ? "成功" : "失败"}
                  </span>
                </div>
                <AuditRequest item={r} />
                {(r.source_address || client) && (
                  <span className="truncate">{[r.source_address, client].filter(Boolean).join(" · ")}</span>
                )}
              </div>
            );
          }}
        />
      )}

      <DetailSheet
        open={active !== null}
        onOpenChange={(o) => !o && setActive(null)}
        title={activeTitle}
        description={activeDesc}
        position={
          !isTransitioning && activeIndex >= 0
            ? { current: activeIndex + 1, total: rows.length }
            : null
        }
        fullPageTo={
          active ? `/audit/${active.source}/${encodeURIComponent(active.event_id)}` : undefined
        }
        scrollResetKey={active ? `${active.source}:${active.event_id}` : null}
        hasPrev={!isTransitioning && activeIndex > 0}
        hasNext={!isTransitioning && activeIndex >= 0 && activeIndex < rows.length - 1}
        onPrev={() => {
          if (!isTransitioning && activeIndex > 0) {
            const p = rows[activeIndex - 1]!;
            setActive({ source: p.source, event_id: p.event_id });
          }
        }}
        onNext={() => {
          if (!isTransitioning && activeIndex >= 0 && activeIndex < rows.length - 1) {
            const n = rows[activeIndex + 1]!;
            setActive({ source: n.source, event_id: n.event_id });
          }
        }}
      >
        {active && (
          <AuditDetailView
            key={`${active.source}:${active.event_id}`}
            source={active.source}
            eventId={active.event_id}
            mode="sheet"
          />
        )}
      </DetailSheet>

      <Dialog open={exportOpen} onOpenChange={(o) => !exporting && setExportOpen(o)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>导出审计日志 CSV</DialogTitle>
            <DialogDescription>
              按当前筛选条件导出，最多 10,000 条，日期跨度不超过 366 天。
            </DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel>日期范围（北京时间）</FieldLabel>
            <ToolbarDateRange
              from={exportRange.from}
              to={exportRange.to}
              allowClear={false}
              className="w-full"
              onChange={(f, t) => {
                if (f && t) setExportRange({ from: f, to: t });
              }}
            />
            {exportTooLong && (
              <FieldDescription className="text-destructive">
                已选 {exportDays} 天，请缩短至 366 天以内。
              </FieldDescription>
            )}
            {retention && includeActivity && (
              <FieldDescription>
                接口请求与后台任务仅保留最近 {retention.activity_days} 天。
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
              disabled={exporting || exportTooLong || isTransitioning}
              onClick={() => void handleExport()}
            >
              <ButtonBusyContent pending={exporting}>
                <DownloadIcon data-icon="inline-start" aria-hidden="true" />
                下载 CSV
              </ButtonBusyContent>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}

export function AuditDetailPage() {
  const { source = "core", eventId = "" } = useParams();
  const isKnownSource = source === "core" || source === "activity";
  const validSource: AuditSource = source === "activity" ? "activity" : "core";
  return (
    <PageShell width="md">
      <MobileBackLink to="/audit" label="返回审计日志" />
      {isKnownSource && eventId ? (
        <AuditDetailView
          key={`${validSource}:${eventId}`}
          source={validSource}
          eventId={eventId}
          mode="page"
        />
      ) : (
        <ErrorState error={new Error("无效的审计日志链接")} title="未找到审计事件" />
      )}
    </PageShell>
  );
}
