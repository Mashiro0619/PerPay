import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useParams, useSearchParams } from "react-router";
import { DownloadIcon, SlidersHorizontalIcon, XIcon } from "lucide-react";
import { cn } from "cn";
import {
  auditEventsQuery,
  auditMetadataQuery,
  readAuditFilters,
} from "@/api/audit";
import { api, csvResult } from "@/api/client";
import { CopyText } from "@/components/copy-text";
import { DataTable, type ColumnDef } from "@/components/data-table";
import { MobileBackLink } from "@/components/detail-layout";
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
  ToolbarSelect,
} from "@/components/page-toolbar";
import { StatusPill } from "@/components/status-badge";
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
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { AuditDetailView } from "@/features/audit/audit-detail-view";
import { useCursorPagination } from "@/hooks/use-cursor-pagination";
import { useScrollFade } from "@/hooks/use-scroll-fade";
import { triggerBlobDownload } from "@/lib/download";
import { compactDateTime, preciseDateTime, shortId } from "@/lib/format";
import {
  ACTOR_TYPE_LABEL,
  AUDIT_SOURCE_LABEL,
  HEALTH_STATE_META,
  auditActionLabel,
} from "@/lib/labels";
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

type AuditSourceTab = "admin" | "core" | "activity";

const ACTIVITY_ONLY_CATEGORIES = new Set<AuditCategory>(["requests", "background"]);
const ACTIVITY_SUPPORTED_CATEGORIES = new Set<AuditCategory>([
  "maintenance",
  "requests",
  "background",
  "other",
]);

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

/**
 * Audit log console: defaults to tamper-evident `核心审计` so operators immediately
 * see meaningful admin/financial events instead of HTTP polling noise, with one-click
 * pill tabs to inspect `全部记录` or `接口与后台`.
 */
export function AuditPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const explicitSource = searchParams.get("source");
  const explicitActor = searchParams.get("actor_type");
  const isAllView = searchParams.get("view") === "all";
  const activeTab: AuditSourceTab =
    explicitSource === "activity"
      ? "activity"
      : explicitSource === "core" || isAllView || (explicitActor && explicitActor !== "ADMIN")
        ? "core"
        : "admin";

  // Normalize half-bound date ranges so `?created_from=YYYY-MM-DD` never hits backend 422.
  const filters = useMemo(() => {
    const parsed = readAuditFilters(searchParams);
    const normalizedFrom = parsed.created_from ?? parsed.created_to;
    const normalizedTo = parsed.created_to ?? parsed.created_from;
    const source: AuditSource = activeTab === "activity" ? "activity" : "core";
    return {
      ...parsed,
      source,
      ...(activeTab === "admin" ? { actor_type: "ADMIN" as const } : {}),
      ...(normalizedFrom && normalizedTo
        ? { created_from: normalizedFrom, created_to: normalizedTo }
        : {}),
    };
  }, [searchParams, activeTab]);

  const filterKey = JSON.stringify(filters);
  const paging = useCursorPagination(filterKey);
  const tabScrollRef = useScrollFade<HTMLDivElement>(activeTab);

  const [active, setActive] = useState<{ source: AuditSource; event_id: string } | null>(null);
  const lastRowRef = useRef<AuditEventItem | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportRange, setExportRange] = useState(() => createdDatePreset(30));
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    setActive(null);
  }, [filterKey]);

  const currentCursor = paging.cursor;
  const metaQuery = useQuery(auditMetadataQuery());
  const listQuery = useQuery(auditEventsQuery(filters, currentCursor));

  const setParam = (updates: Record<string, string | undefined>) => {
    const next = new URLSearchParams(searchParams);
    for (const [k, v] of Object.entries(updates)) {
      if (v === undefined || v === "" || v === "ALL") next.delete(k);
      else next.set(k, v);
    }
    paging.reset();
    setSearchParams(next, { replace: true });
  };

  const switchSourceTab = (nextTab: AuditSourceTab) => {
    const next = new URLSearchParams(searchParams);
    next.delete("source");
    next.delete("view");
    next.delete("action");
    if (nextTab === "admin") {
      next.delete("actor_type");
    } else if (nextTab === "core") {
      next.set("source", "core");
    } else {
      next.set("source", "activity");
    }
    // Drop incompatible category filter so switching tabs never lands on a guaranteed-empty table.
    const cat = next.get("category") as AuditCategory | null;
    if (cat) {
      if ((nextTab === "admin" || nextTab === "core") && ACTIVITY_ONLY_CATEGORIES.has(cat)) {
        next.delete("category");
      }
      if (nextTab === "activity" && !ACTIVITY_SUPPORTED_CATEGORIES.has(cat)) {
        next.delete("category");
      }
    }
    paging.reset();
    setSearchParams(next, { replace: true });
  };

  const rows: readonly AuditEventItem[] = listQuery.data?.data ?? [];
  const nextCursor = listQuery.data?.page.next_cursor ?? null;
  const retention = metaQuery.data?.data.retention;

  const activeIndex = active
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

  const categoryOptions = useMemo(() => {
    const allowed = AUDIT_CATEGORIES.filter((c) => {
      if (activeTab === "admin" || activeTab === "core") return !ACTIVITY_ONLY_CATEGORIES.has(c);
      return ACTIVITY_SUPPORTED_CATEGORIES.has(c);
    });
    return [
      { value: "ALL", label: "全部分类" },
      ...allowed.map((c) => ({ value: c, label: AUDIT_CATEGORY_LABELS[c] })),
    ];
  }, [activeTab]);

  // Build searchable Chinese action filter directly from `/audit-events/meta` actions catalog.
  const actionOptions = useMemo(() => {
    const list = metaQuery.data?.data.actions ?? [];
    const filtered = list.filter((item) => {
      if (filters.category && item.category !== filters.category) return false;
      if ((activeTab === "admin" || activeTab === "core") && ACTIVITY_ONLY_CATEGORIES.has(item.category)) {
        return false;
      }
      if (activeTab === "activity" && !ACTIVITY_SUPPORTED_CATEGORIES.has(item.category)) {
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
  }, [metaQuery.data, filters.category, filters.action, activeTab]);

  const metaSites = metaQuery.data?.data.sites ?? [];
  const siteOptions = useMemo(
    () => [
      { value: "ALL", label: "全部网站" },
      { value: AUDIT_UNASSOCIATED_SITE, label: "无关联网站" },
      ...metaSites.map((s) => ({
        value: s.site_id,
        label: s.deleted
          ? `${s.site_name ?? s.site_id}（已删除）`
          : (s.site_name ?? s.site_id),
      })),
    ],
    [metaSites],
  );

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
        id: "action",
        header: "动作",
        cell: (r) => {
          const label = auditActionLabel(r.action);
          const isHttp = r.source_type === "HTTP" && r.http_method && r.route;
          return (
            <div className="flex max-w-[420px] min-w-0 flex-col gap-0.5">
              <span className="inline-flex min-w-0 items-center gap-2">
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    r.outcome === "SUCCESS" ? "bg-success-foreground" : "bg-danger-foreground",
                  )}
                />
                <span className="sr-only">{r.outcome === "SUCCESS" ? "成功：" : "失败："}</span>
                {isHttp ? (
                  <>
                    <span
                      className={cn(
                        "shrink-0 rounded border px-1 py-0 font-mono text-[10.5px] leading-4 font-semibold",
                        methodBadgeTone(r.http_method!),
                      )}
                    >
                      {r.http_method}
                    </span>
                    <span
                      title={r.route ?? undefined}
                      className="min-w-0 truncate font-mono text-xs font-medium text-foreground"
                    >
                      {r.route}
                    </span>
                    {r.http_status && (
                      <span
                        className={cn(
                          "shrink-0 font-mono text-xs tabular-nums",
                          httpStatusTone(r.http_status),
                        )}
                      >
                        {r.http_status}
                      </span>
                    )}
                  </>
                ) : (
                  <span
                    title={label !== r.action ? `${label} (${r.action})` : r.action}
                    className={cn(
                      "min-w-0 truncate text-sm font-medium text-foreground",
                      label === r.action && "font-mono text-xs",
                    )}
                  >
                    {label}
                  </span>
                )}
                {r.source === "activity" && !isHttp && (
                  <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                    {AUDIT_SOURCE_LABEL[r.source_type] ?? "活动"}
                  </span>
                )}
                {r.is_aggregate && r.event_count > 1 && (
                  <Badge variant="outline" className="h-4.5 shrink-0 px-1.5 text-xs tabular-nums">
                    ×{r.event_count}
                  </Badge>
                )}
              </span>
              {!isHttp && r.subject_id && (
                <span className="truncate pl-3.5 font-mono text-[11.5px] text-muted-foreground">
                  {shortId(r.subject_id)}
                </span>
              )}
            </div>
          );
        },
      },
      {
        id: "category",
        header: "分类",
        className: "w-[104px]",
        cell: (r) => (
          <span className="text-xs text-muted-foreground">
            {AUDIT_CATEGORY_LABELS[r.category] ?? r.category}
          </span>
        ),
      },
      {
        id: "actor",
        header: "主体",
        className: "w-[88px]",
        cell: (r) => (
          <span className="block truncate text-xs text-foreground/85">
            {ACTOR_TYPE_LABEL[r.actor_type] ?? r.actor_type}
          </span>
        ),
      },
      {
        id: "outcome",
        header: "结果",
        className: "w-[68px]",
        cell: (r) => (
          <span
            className={cn(
              "text-xs",
              r.outcome === "SUCCESS" ? "text-muted-foreground" : "font-medium text-danger-foreground",
            )}
          >
            {r.outcome === "SUCCESS" ? "成功" : "失败"}
          </span>
        ),
      },
      {
        id: "site",
        header: "网站",
        className: "w-[130px]",
        cell: (r) => (
          <span className="block truncate text-xs text-muted-foreground">
            {r.site_name ?? (r.site_id ? shortId(r.site_id) : "—")}
          </span>
        ),
      },
      {
        id: "ip",
        header: "来源 IP",
        className: "hidden w-[124px] xl:table-cell",
        cell: (r) =>
          r.source_address ? (
            <CopyText
              subtle
              value={r.source_address}
              label="来源 IP"
              className="max-w-full text-xs text-muted-foreground"
            />
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          ),
      },
      {
        id: "occurred_at",
        header: "发生时间",
        align: "right",
        className: "w-[120px]",
        cell: (r) => (
          <span
            title={preciseDateTime(r.occurred_at)}
            className="text-xs text-muted-foreground tabular-nums"
          >
            {compactDateTime(r.occurred_at)}
          </span>
        ),
      },
    ],
    [activeTab],
  );

  const hasFilters = Boolean(
    filters.category ||
      filters.action ||
      filters.outcome ||
      (activeTab !== "admin" && filters.actor_type) ||
      filters.site_id ||
      filters.source_address ||
      filters.created_from ||
      filters.created_to ||
      filters.q,
  );
  const extraFilterCount =
    (filters.action ? 1 : 0) +
    (filters.outcome ? 1 : 0) +
    (activeTab !== "admin" && filters.actor_type ? 1 : 0) +
    (filters.site_id ? 1 : 0);

  const resetAllFilters = () => {
    const next = new URLSearchParams();
    if (activeTab === "core") next.set("source", "core");
    else if (activeTab === "activity") next.set("source", "activity");
    paging.reset();
    setSearchParams(next, { replace: true });
  };

  const activeTitle = activeRow ? auditActionLabel(activeRow.action) : shortId(active?.event_id);
  const activeDesc = activeRow
    ? activeTitle === activeRow.action
      ? preciseDateTime(activeRow.occurred_at)
      : `${preciseDateTime(activeRow.occurred_at)} · ${activeRow.action}`
    : undefined;

  return (
    <PageShell width="xl">
      {/* Source pill tabs paired with Export */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs
          value={activeTab}
          onValueChange={(v) => switchSourceTab(v as AuditSourceTab)}
          className="max-w-full min-w-0"
        >
          <TabsList ref={tabScrollRef} className="admin-scroll-fade flex-nowrap overflow-x-auto">
            <TabsTrigger value="admin" className="shrink-0">
              管理操作
            </TabsTrigger>
            <TabsTrigger value="core" className="shrink-0">
              全部审计
            </TabsTrigger>
            <TabsTrigger value="activity" className="shrink-0">
              接口请求
            </TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">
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
          <Button
            type="button"
            variant="outline"
            className={TOOLBAR_CONTROL_CLS}
            onClick={() => {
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
        </div>
      </div>

      <PageToolbar>
        <ToolbarSearch
          value={filters.q ?? ""}
          onChange={(v) => setParam({ q: v || undefined })}
          placeholder="搜索路径、对象 ID 或 IP…"
          ariaLabel="搜索审计日志"
        />
        <FacetedFilter
          label="分类"
          value={filters.category ?? "ALL"}
          allValue="ALL"
          options={categoryOptions}
          onChange={(v) => setParam({ category: v, action: undefined })}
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
          <PopoverContent align="start" className="w-72 p-3.5">
            <FieldGroup className="gap-3">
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
              {activeTab !== "admin" && (
                <Field>
                  <FieldLabel className="text-xs">操作主体</FieldLabel>
                  <ToolbarSelect
                    value={filters.actor_type ?? "ALL"}
                    items={ACTOR_OPTIONS}
                    ariaLabel="按操作主体筛选"
                    className="w-full"
                    onChange={(v) => setParam({ actor_type: v })}
                  />
                </Field>
              )}
              {(metaSites.length > 0 || filters.site_id) && (
                <Field>
                  <FieldLabel className="text-xs">关联网站</FieldLabel>
                  <ToolbarSelect
                    value={filters.site_id ?? "ALL"}
                    items={siteOptions}
                    ariaLabel="按关联网站筛选"
                    className="w-full"
                    onChange={(v) => setParam({ site_id: v })}
                  />
                </Field>
              )}
            </FieldGroup>
          </PopoverContent>
        </Popover>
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

      {listQuery.error && (
        <ErrorState error={listQuery.error} onRetry={() => void listQuery.refetch()} />
      )}

      {!(listQuery.error && rows.length === 0) && (
        <DataTable
          tableLabel="审计日志列表"
          rows={rows}
          columns={columns}
          getRowId={(r) => `${r.source}:${r.event_id}`}
          loading={listQuery.isPending}
          activeRowId={active ? `${active.source}:${active.event_id}` : null}
          onRowClick={(r) => setActive({ source: r.source, event_id: r.event_id })}
          rowClassName="h-auto"
          cellClassName="h-auto py-2.5"
          footerSummary={
            activeTab === "activity"
              ? retention
                ? `接口请求记录保留最近 ${retention.activity_days} 天`
                : undefined
              : "审计记录长期保留"
          }
          emptyTitle={hasFilters ? "没有匹配的审计事件" : "暂无审计事件"}
          emptyDescription={
            hasFilters
              ? "当前筛选条件下没有匹配的审计事件。"
              : activeTab === "admin"
                ? "管理员登录、配置修改、密钥操作与人工确认等记录会展示在此。"
                : activeTab === "core"
                  ? "所有永久审计事件会展示在此。"
                  : "系统活动与接口访问记录会展示在此。"
          }
          emptyAction={
            hasFilters ? (
              <Button type="button" variant="outline" size="sm" onClick={resetAllFilters}>
                重置筛选
              </Button>
            ) : undefined
          }
          pagination={{
            hasPrev: paging.hasPrev,
            hasNext: Boolean(nextCursor),
            pageNumber: paging.pageIndex,
            loading: listQuery.isFetching,
            onPrev: paging.goPrev,
            onNext: () => paging.goNext(nextCursor),
            onFirst: paging.reset,
          }}
          renderMobileCard={(r) => {
            const label = auditActionLabel(r.action);
            const isHttp = r.source_type === "HTTP" && r.http_method && r.route;
            return (
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        r.outcome === "SUCCESS" ? "bg-success-foreground" : "bg-danger-foreground",
                      )}
                    />
                    <span className="sr-only">{r.outcome === "SUCCESS" ? "成功：" : "失败："}</span>
                    {isHttp ? (
                      <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-xs">
                        <span
                          className={cn(
                            "shrink-0 rounded border px-1 leading-4 font-semibold",
                            methodBadgeTone(r.http_method!),
                          )}
                        >
                          {r.http_method}
                        </span>
                        <span className="truncate font-medium text-foreground">{r.route}</span>
                      </span>
                    ) : (
                      <span
                        title={r.action}
                        className={cn(
                          "min-w-0 truncate text-sm font-medium text-foreground",
                          label === r.action && "font-mono text-xs",
                        )}
                      >
                        {label}
                      </span>
                    )}
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {isHttp && r.http_status && (
                      <span
                        className={cn("font-mono text-xs tabular-nums", httpStatusTone(r.http_status))}
                      >
                        {r.http_status}
                      </span>
                    )}
                    {r.is_aggregate && r.event_count > 1 && (
                      <Badge variant="outline" className="h-4.5 px-1.5 text-xs tabular-nums">
                        ×{r.event_count}
                      </Badge>
                    )}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 pl-3 text-xs text-muted-foreground">
                  <span className="truncate">
                    {AUDIT_CATEGORY_LABELS[r.category] ?? r.category} ·{" "}
                    {ACTOR_TYPE_LABEL[r.actor_type] ?? r.actor_type}
                    {r.site_name ? ` · ${r.site_name}` : ""}
                    {r.source_address ? ` · ${r.source_address}` : ""}
                  </span>
                  <span
                    title={preciseDateTime(r.occurred_at)}
                    className="shrink-0 tabular-nums"
                  >
                    {compactDateTime(r.occurred_at)}
                  </span>
                </div>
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
        position={activeIndex >= 0 ? { current: activeIndex + 1, total: rows.length } : null}
        fullPageTo={
          active ? `/audit/${active.source}/${encodeURIComponent(active.event_id)}` : undefined
        }
        scrollResetKey={active ? `${active.source}:${active.event_id}` : null}
        hasPrev={activeIndex > 0}
        hasNext={activeIndex >= 0 && activeIndex < rows.length - 1}
        onPrev={() => {
          if (activeIndex > 0) {
            const p = rows[activeIndex - 1]!;
            setActive({ source: p.source, event_id: p.event_id });
          }
        }}
        onNext={() => {
          if (activeIndex >= 0 && activeIndex < rows.length - 1) {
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
            onSelectEvent={(next) => setActive(next)}
          />
        )}
      </DetailSheet>

      <Dialog open={exportOpen} onOpenChange={(o) => !exporting && setExportOpen(o)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>导出审计日志 CSV</DialogTitle>
            <DialogDescription>
              将继承当前标签页与筛选条件。单次最多导出 10,000 条、时间跨度不超过 366 天。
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
                当前选择了 {exportDays} 天，单次导出最多支持 366 天。
              </FieldDescription>
            )}
            {retention && activeTab !== "core" && (
              <FieldDescription>
                提示：接口请求日志仅保留最近 {retention.activity_days} 天；关键操作记录长期保留。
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
              disabled={exporting || exportTooLong}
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
