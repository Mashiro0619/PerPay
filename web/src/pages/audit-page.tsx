import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "react-router";
import { DownloadIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { cn } from "cn";
import {
  AUDIT_ACTIVITY_ONLY_CATEGORIES,
  AUDIT_FILTER_KEYS,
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
  useHiddenColumns,
  type ColumnDef,
} from "@/components/data-table";
import { MobileBackLink } from "@/components/detail-layout";
import { useListDetailSheet } from "@/components/detail-navigation";
import { DetailSheet } from "@/components/detail-sheet";
import { ErrorState } from "@/components/error-state";
import { FacetedFilter, MultiFacetedFilter } from "@/components/faceted-filter";
import {
  CsvExportDialog,
  useCsvExport,
  normalizeDateRange,
  ToolbarFilterPopover,
  withSelectedOptions,
} from "@/components/list-controls";
import { PageShell } from "@/components/page-header";
import {
  PageToolbar,
  TOOLBAR_CONTROL_CLS,
  ToolbarResetButton,
  ToolbarSearch,
  ToolbarSelect,
} from "@/components/page-toolbar";
import { recordTable } from "@/components/record-list";
import { ToolbarDateRange } from "@/components/toolbar-date-range";
import { StatusPill } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { AuditDetailView } from "@/features/audit/audit-detail-view";
import { useCursorPagination } from "@/hooks/use-cursor-pagination";
import { useListSearchParams } from "@/hooks/use-list-search-params";
import { compactDateTime, preciseDateTime, shortId } from "@/lib/format";
import { ACTOR_TYPE_LABEL, auditActionLabel, auditCategoryLabel } from "@/lib/audit-labels";
import { HEALTH_STATE_META } from "@/lib/labels";
import { formatAuditClient } from "@/lib/session-device";
import { parseMultiSiteParam, serializeMultiSiteParam } from "@/lib/site-filter";
import {
  AUDIT_ACTOR_TYPES,
  AUDIT_CATEGORIES,
  AUDIT_UNASSOCIATED_SITE,
  type AuditCategory,
  type AuditEventItem,
  type AuditSource,
} from "../../../src/shared/audit";

const OUTCOME_OPTIONS = [
  { value: "ALL", label: "全部结果" },
  { value: "SUCCESS", label: "成功" },
  { value: "FAILURE", label: "失败" },
] as const;

const ACTOR_OPTIONS = [
  { value: "ALL", label: "全部主体" },
  ...AUDIT_ACTOR_TYPES.map((a) => ({ value: a, label: ACTOR_TYPE_LABEL[a] ?? a })),
];

const ALL_CATEGORIES = [
  { value: "ALL" as const, label: "全部分类" },
  ...AUDIT_CATEGORIES.map((value) => ({ value, label: auditCategoryLabel(value) })),
];
const CORE_CATEGORIES = ALL_CATEGORIES.filter(
  ({ value }) => value === "ALL" || !AUDIT_ACTIVITY_ONLY_CATEGORIES.has(value),
);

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

const AUDIT_PARAM_DEFAULTS = {
  category: "ALL",
  actor_type: "ALL",
  outcome: "ALL",
  action: "ALL",
} as const;

function FilterChip({
  label,
  onClear,
  className,
}: {
  label: string;
  onClear: () => void;
  className?: string;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      onClick={onClear}
      className={cn(
        TOOLBAR_CONTROL_CLS,
        "gap-1.5 bg-background px-2.5 text-xs font-normal",
        className,
      )}
    >
      <span>{label}</span>
      <XIcon className="size-3 text-muted-foreground" aria-hidden="true" />
    </Button>
  );
}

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

const EMPTY_CELL = <span className="text-xs text-muted-foreground">—</span>;

function describeAuditRow(item: AuditEventItem) {
  const label = auditActionLabel(item.action);
  const targetSite = item.site_name;
  const targetId = !targetSite && item.source_type !== "HTTP" ? item.subject_id : null;
  return { label, rawAction: label === item.action, targetSite, targetId };
}

function renderTime(occurredAt: string, className: string) {
  return (
    <span title={preciseDateTime(occurredAt)} className={`${className} tabular-nums`}>
      {compactDateTime(occurredAt)}
    </span>
  );
}

function renderOutcome(outcome: AuditEventItem["outcome"], className: string) {
  const ok = outcome === "SUCCESS";
  return (
    <span
      className={cn(
        className,
        ok ? "text-success-foreground" : "font-medium text-danger-foreground",
      )}
    >
      {ok ? "成功" : "失败"}
    </span>
  );
}

function renderAggregateBadge(item: AuditEventItem, className: string) {
  if (!(item.is_aggregate && item.event_count > 1)) return null;
  return (
    <Badge variant="outline" className={cn("h-4.5 shrink-0 px-1.5 tabular-nums", className)}>
      ×{item.event_count}
    </Badge>
  );
}

const AUDIT_COLUMNS: readonly ColumnDef<AuditEventItem>[] = [
  {
    id: "occurred_at",
    header: "时间",
    className: "w-[88px] px-2 pl-3.5",
    cell: (r) => renderTime(r.occurred_at, "text-xs text-muted-foreground"),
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
      const { label, rawAction, targetSite, targetId } = describeAuditRow(r);
      const tooltip = [
        label,
        targetSite ?? targetId,
        rawAction ? null : `(${r.action})`,
      ]
        .filter(Boolean)
        .join(" ");
      return (
        <div className="flex w-0 min-w-full items-center gap-2">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5" title={tooltip}>
            <span className={cn("truncate text-sm font-medium", rawAction && "font-mono text-xs")}>
              {label}
            </span>
            {targetSite && <span className="truncate text-xs text-muted-foreground">{targetSite}</span>}
            {targetId && <CompactId value={targetId} className="text-xs text-muted-foreground" />}
          </span>
          {renderAggregateBadge(r, "font-mono text-[11px]")}
        </div>
      );
    },
  },
  {
    id: "outcome",
    header: "结果",
    align: "right",
    className: "w-[66px] px-2",
    cell: (r) => renderOutcome(r.outcome, "text-xs"),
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
        EMPTY_CELL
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
        EMPTY_CELL
      );
    },
  },
  {
    id: "category",
    header: "分类",
    defaultHidden: true,
    className: "w-[88px] px-2",
    cell: (r) => (
      <span className="text-xs text-muted-foreground">{auditCategoryLabel(r.category)}</span>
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
        EMPTY_CELL
      ),
  },
];

function renderAuditMobileCard(item: AuditEventItem) {
  const { label, rawAction, targetSite, targetId } = describeAuditRow(item);
  const client = formatAuditClient(item.user_agent);
  return (
    <div className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
      <div className="flex items-baseline justify-between gap-2">
        <span
          title={item.action}
          className={cn(
            "min-w-0 truncate text-sm font-medium text-foreground",
            rawAction && "font-mono text-xs",
          )}
        >
          {label}
        </span>
        {renderAggregateBadge(item, "mr-auto")}
        {renderTime(item.occurred_at, "shrink-0")}
      </div>
      <div className="flex items-center gap-2">
        <span className="shrink-0">{ACTOR_TYPE_LABEL[item.actor_type] ?? item.actor_type}</span>
        {targetSite && <span title={targetSite} className="truncate border-l pl-2">{targetSite}</span>}
        {targetId && <CompactId value={targetId} />}
        {renderOutcome(item.outcome, "ml-auto shrink-0")}
      </div>
      <AuditRequest item={item} />
      {(item.source_address || client) && (
        <span className="truncate">{[item.source_address, client].filter(Boolean).join(" · ")}</span>
      )}
    </div>
  );
}

/**
 * Unified audit log console: every row combines the business event with its linked
 * HTTP method, route, status, IP, and client in a single consistent table. Routine
 * read-only HTTP requests and background jobs stay hidden by default and can be
 * toggled on-demand inside "更多筛选".
 */
export function AuditPage() {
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
    const { from, to } = normalizeDateRange(parsed.created_from, parsed.created_to);
    return {
      ...parsed,
      ...(from && to ? { created_from: from, created_to: to } : {}),
    };
  }, [searchParams]);

  const paging = useCursorPagination(JSON.stringify(filters));
  const csv = useCsvExport();

  const metaQuery = useQuery(auditMetadataQuery());
  const meta = metaQuery.data?.data;
  const listQuery = useQuery(auditEventsQuery(filters, paging.cursor));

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
        return;
      }
      next.delete("include_activity");
      const category = next.get("category") as AuditCategory | null;
      const action = next.get("action");
      if (category && AUDIT_ACTIVITY_ONLY_CATEGORIES.has(category)) {
        next.delete("category");
        next.delete("action");
      } else if (action && !meta?.actions?.some(
        (item) => item.action === action && !AUDIT_ACTIVITY_ONLY_CATEGORIES.has(item.category),
      )) {
        next.delete("action");
      }
    });
  };

  const rows: readonly AuditEventItem[] = listQuery.data?.data ?? [];
  const retention = meta?.retention;
  const isTransitioning = listQuery.isPlaceholderData;

  const detail = useListDetailSheet({
    rows,
    getKey: (r) => ({ source: r.source, event_id: r.event_id }),
    toId: (k) => `${k.source}:${k.event_id}`,
    disabled: isTransitioning,
    dismissMissing: listQuery.isSuccess,
  });

  const actionOptions = useMemo(() => {
    const actions = new Set<string>();
    for (const item of meta?.actions ?? []) {
      if (filters.category && item.category !== filters.category) continue;
      if (!includeActivity && AUDIT_ACTIVITY_ONLY_CATEGORIES.has(item.category)) continue;
      actions.add(item.action);
    }
    return withSelectedOptions(
      [
        { value: "ALL", label: "全部动作" },
        ...Array.from(actions, (value) => ({ value, label: auditActionLabel(value) })),
      ],
      filters.action ? [filters.action] : [],
      auditActionLabel,
    );
  }, [meta?.actions, filters.category, filters.action, includeActivity]);

  const rawSiteParam = searchParams.get("site_id");
  const siteFilters = useMemo(() => parseMultiSiteParam(rawSiteParam), [rawSiteParam]);
  const metaSites = meta?.sites;
  const siteOptions = useMemo(
    () =>
      withSelectedOptions(
        [
          { value: AUDIT_UNASSOCIATED_SITE, label: "无关联网站" },
          ...(metaSites ?? []).map((s) => ({
            value: s.site_id,
            label: s.deleted
              ? `${s.site_name ?? s.site_id}（已删除）`
              : (s.site_name ?? s.site_id),
          })),
        ],
        siteFilters,
      ),
    [metaSites, siteFilters],
  );

  const capture = meta?.capture;
  const captureMeta = capture && capture.state !== "healthy"
    ? (HEALTH_STATE_META[capture.state] ?? { label: capture.state, tone: "muted" as const })
    : null;

  const { hidden: hiddenColumns, toggle: toggleColumn } = useHiddenColumns(AUDIT_COLUMNS);
  const hasFilters = includeActivity || AUDIT_FILTER_KEYS.some((key) => key !== "source" && filters[key]);
  const extraFilterCount = [filters.action, filters.outcome, filters.site_id, includeActivity]
    .filter(Boolean).length;

  const resetAllFilters = () => {
    cancelPendingSearch();
    paging.reset();
    updateParams((next) => {
      for (const key of [...next.keys()]) next.delete(key);
    });
  };

  const activeTitle = detail.activeRow
    ? auditActionLabel(detail.activeRow.action)
    : shortId(detail.active?.event_id);
  const activeDesc = detail.activeRow
    ? activeTitle === detail.activeRow.action
      ? preciseDateTime(detail.activeRow.occurred_at)
      : `${preciseDateTime(detail.activeRow.occurred_at)} · ${detail.activeRow.action}`
    : undefined;

  return (
    <PageShell width="xl">
      <PageToolbar
        end={
          <>
            {capture && captureMeta && (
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
                    {[
                      ["缓冲事件", capture.buffered_events],
                      ["丢弃事件", capture.dropped_events],
                      ["写入失败", capture.write_failures],
                    ].map(([label, value]) => (
                      <div key={label} className="flex justify-between text-muted-foreground">
                        <span>{label}</span>
                        <span className="font-mono tabular-nums">{value}</span>
                      </div>
                    ))}
                    {capture.last_error_code && (
                      <div className="flex justify-between gap-2 text-muted-foreground">
                        <span className="shrink-0">最近错误</span>
                        <span className="truncate font-mono text-danger-foreground">
                          {capture.last_error_code}
                        </span>
                      </div>
                    )}
                    {[
                      ["最近丢弃", capture.last_dropped_at],
                      ["最近写入", capture.last_flush_at],
                    ].map(([label, time]) => time && (
                      <div key={label} className="flex justify-between text-muted-foreground">
                        <span>{label}</span>
                        <span className="font-mono tabular-nums">{preciseDateTime(time)}</span>
                      </div>
                    ))}
                  </div>
                </PopoverContent>
              </Popover>
            )}
            <ColumnToggleButton columns={AUDIT_COLUMNS} hiddenIds={hiddenColumns} onToggle={toggleColumn} />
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
                csv.show(filters.created_from, filters.created_to);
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
          options={includeActivity ? ALL_CATEGORIES : CORE_CATEGORIES}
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
        <ToolbarFilterPopover
          badge={extraFilterCount > 0 ? extraFilterCount : undefined}
          contentClassName="w-80 p-3.5"
        >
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
            {(Boolean(metaSites?.length) || siteFilters.length > 0) && (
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
        </ToolbarFilterPopover>
        {includeActivity && (
          <FilterChip label="接口请求与后台任务" onClear={() => toggleIncludeActivity(false)} />
        )}
        {filters.source_address && (
          <FilterChip
            label={`IP ${filters.source_address}`}
            className="font-mono"
            onClear={() => setParam({ source_address: undefined })}
          />
        )}
        <ToolbarResetButton visible={hasFilters} onReset={resetAllFilters} />
      </PageToolbar>

      {isTransitioning && (
        <p role="status" className="text-sm text-muted-foreground">
          正在查找审计日志…
        </p>
      )}

      <DataTable
        tableLabel="审计日志列表"
        {...recordTable(listQuery, paging, detail, cancelPendingSearch)}
        className={cn(isTransitioning && "opacity-60")}
        columns={AUDIT_COLUMNS}
        hiddenColumnIds={hiddenColumns}
        footerSummary={includeActivity && `接口请求与后台任务保留 ${retention?.activity_days ?? 30} 天，核心审计长期保留`}
        emptyTitle={hasFilters ? "没有匹配的审计事件" : "暂无审计事件"}
        emptyDescription=""
        onResetFilters={hasFilters ? resetAllFilters : undefined}
        renderMobileCard={renderAuditMobileCard}
      />

      <DetailSheet
        {...detail.sheetProps}
        title={activeTitle}
        description={activeDesc}
        fullPageTo={
          detail.active
            ? `/audit/${detail.active.source}/${encodeURIComponent(detail.active.event_id)}`
            : undefined
        }
      >
        {detail.active && (
          <AuditDetailView
            key={`${detail.active.source}:${detail.active.event_id}`}
            source={detail.active.source}
            eventId={detail.active.event_id}
            mode="sheet"
          />
        )}
      </DetailSheet>

      <CsvExportDialog
        dialog={csv}
        title="导出审计日志 CSV"
        description="按当前筛选条件导出，最多 10,000 条，日期跨度不超过 366 天。"
        filenamePrefix="audit"
        successMessage="审计日志 CSV 导出成功"
        disabled={isTransitioning}
        note={
          retention && includeActivity
            ? `接口请求与后台任务仅保留最近 ${retention.activity_days} 天。`
            : undefined
        }
        onExport={(range) =>
          csvResult(
            api.exportAuditEvents({
              body: {
                ...filters,
                created_from: range.from,
                created_to: range.to,
              },
              parseAs: "text",
            }),
          )
        }
      />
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
