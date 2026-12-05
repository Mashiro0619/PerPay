import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  ChevronRight,
  Download,
  Globe,
  MoreHorizontal,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import { useSearchParams } from "react-router";
import type { AuditEventItem } from "../../../src/shared/audit";
import {
  AUDIT_FILTER_KEYS,
  auditEventQuery,
  auditEventsQuery,
  auditListKey,
  auditMetadataQuery,
  readAuditFilters,
} from "@/api/audit";
import { apiErrorMessage } from "@/lib/api-errors";
import {
  AUDIT_VIEWS,
  auditActionLabel,
  auditCaptureLabel,
  auditClientLabel,
  auditContextUnavailable,
  auditDuration,
  auditSubjectLabel,
  auditViewValues,
  selectedAuditView,
} from "@/lib/audit";
import { useCursor } from "@/lib/cursor";
import { dateTime } from "@/lib/format";
import { useListQuery } from "@/lib/list-query";
import { useListReturnRestoration } from "@/lib/list-return";
import { cn } from "@/lib/utils";
import { Link, useNavigate } from "@/navigation";
import { DateRangeFilter } from "@/components/admin/date-range-filter";
import { FacetedFilter } from "@/components/admin/faceted-filter";
import { MobileHeaderActions } from "@/components/admin/mobile-chrome-context";
import {
  ActiveFilterChipsStrip,
  type ActiveFilterChip,
} from "@/components/admin/mobile-filter-controls";
import {
  MobileFilterSheet,
  useInMobileFilterSheet,
} from "@/components/admin/mobile-filter-sheet";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TableSearchBar } from "@/components/admin/search-bar";
import {
  MetaRow,
  PageHeader,
  PageRefreshButton,
  PageShell,
} from "@/components/admin/page-shell";
import { StatusPill } from "@/components/admin/status-pill";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import { AuditExportButton, useAuditExport } from "@/components/audit-export";
import {
  AuditActor,
  AuditCaptureNotice,
  AuditChanges,
} from "@/components/audit-record";
import { CursorPagination } from "@/components/cursor-pagination";
import { ErrorNotice } from "@/components/request-state";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

const timeSort = ["occurred_at"] as const;
const rowId = (event: AuditEventItem) => `${event.source}:${event.event_id}`;

const OUTCOME_OPTIONS = [
  { value: "", label: "全部执行结果" },
  { value: "SUCCESS", label: "成功" },
  { value: "FAILURE", label: "失败 / 拒绝" },
] as const;

export default function Audit() {
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const filters = readAuditFilters(search);
  const view = selectedAuditView(filters);
  const pagination = useCursor();
  const baseControl = useListQuery(timeSort, "occurred_at", "desc", true);

  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [keywordDraft, setKeywordDraft] = useState(baseControl.query.q);
  const [ipDraft, setIpDraft] = useState(filters.source_address ?? "");
  const [ipOpen, setIpOpen] = useState(false);

  useEffect(() => {
    setKeywordDraft(baseControl.query.q);
  }, [baseControl.query.q]);

  useEffect(() => {
    setIpDraft(filters.source_address ?? "");
  }, [filters.source_address]);

  const update = (values: Record<string, string | null>) => {
    const changes = { ...values };
    if (typeof changes.source_address === "string") {
      changes.source_address = changes.source_address.trim() || null;
    }
    const next = new URLSearchParams(search);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    if (
      ("source" in changes || "category" in changes) &&
      !next.has("source") &&
      !next.has("category")
    ) {
      changes.view = "all";
      next.set("view", "all");
    }
    const nextFilters = readAuditFilters(next);
    if (JSON.stringify(nextFilters) !== JSON.stringify(filters)) {
      void queryClient.invalidateQueries({
        queryKey: auditListKey(nextFilters),
        refetchType: "none",
      });
    }
    baseControl.update({ ...changes, sort_by: null, sort_order: null });
    setExpandedKey(null);
  };

  const metadata = useQuery(auditMetadataQuery());
  const events = useQuery(auditEventsQuery(filters, pagination.cursor));
  const exporting = useAuditExport(filters);

  const siteOptions = useMemo(
    () => [
      { value: "", label: "全部网站" },
      ...(metadata.data?.data.sites.map((s) => ({
        value: s.site_id,
        label: s.site_name || s.site_id,
        ...(s.deleted ? { hint: "已删除" } : {}),
      })) ?? []),
    ],
    [metadata.data],
  );

  const capture = metadata.data?.data.capture;
  const captureDanger =
    Boolean(metadata.error) || (capture != null && capture.state !== "healthy");
  const captureWarning =
    !captureDanger &&
    capture != null &&
    (capture.dropped_events > 0 ||
      capture.spool_gap_count > 0 ||
      capture.write_failures > 0 ||
      capture.spool_failures > 0);
  const captureLabel = metadata.error
    ? "采集状态暂不可用"
    : auditCaptureLabel(capture);

  const statusHref =
    "/audit/status" +
    (events.data
      ? "?snapshot_at=" + encodeURIComponent(events.data.page.snapshot_at)
      : "");

  function refresh() {
    void queryClient.invalidateQueries({
      queryKey: auditListKey(filters),
      refetchType: "none",
    });
    if (pagination.cursor) update({});
    else void events.refetch();
    void metadata.refetch();
  }

  const refreshing = events.isFetching || metadata.isFetching;
  const rows = events.data?.data ?? [];
  const hasFilters = Boolean(
    baseControl.query.q ||
      filters.outcome ||
      filters.site_id ||
      filters.source_address ||
      filters.action ||
      filters.actor_type ||
      baseControl.query.createdFrom ||
      baseControl.query.createdTo,
  );

  function clearFiltersKeepView() {
    setKeywordDraft("");
    setIpDraft("");
    update({
      ...Object.fromEntries(AUDIT_FILTER_KEYS.map((k) => [k, null])),
      ...auditViewValues(view?.id ?? "all"),
    });
  }

  const { recordAttrs, rememberBeforeLeave, clearRecent } = useListReturnRestoration<{
    expandedKey?: string | null;
  }>({
    ready: Boolean(events.data) && !events.isPlaceholderData,
    onRestoreUiState: (state) => {
      if (typeof state.expandedKey === "string" && state.expandedKey) {
        setExpandedKey(state.expandedKey);
      }
    },
  });

  const activeChips: ActiveFilterChip[] = [];
  if (baseControl.query.createdFrom || baseControl.query.createdTo) {
    activeChips.push({
      key: "date",
      label: `日期：${baseControl.query.createdFrom ?? "不限"} ~ ${baseControl.query.createdTo ?? "不限"}`,
      onRemove: () => update({ created_from: null, created_to: null }),
    });
  }
  if (filters.outcome) {
    const oLabel = OUTCOME_OPTIONS.find((o) => o.value === filters.outcome)?.label ?? filters.outcome;
    activeChips.push({
      key: "outcome",
      label: `结果：${oLabel}`,
      onRemove: () => update({ outcome: null }),
    });
  }
  if (filters.site_id) {
    const sLabel = siteOptions.find((o) => o.value === filters.site_id)?.label ?? filters.site_id;
    activeChips.push({
      key: "site",
      label: `网站：${sLabel}`,
      onRemove: () => update({ site_id: null }),
    });
  }
  if (filters.source_address) {
    activeChips.push({
      key: "ip",
      label: `IP：${filters.source_address}`,
      onRemove: () => {
        setIpDraft("");
        update({ source_address: null });
      },
    });
  }

  return (
    <PageShell width="xl" data-audit-page>
      <MobileHeaderActions>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="刷新审计日志"
          title="刷新"
          disabled={refreshing}
          onClick={() => {
            clearRecent();
            refresh();
          }}
        >
          <RefreshCw aria-hidden="true" className={cn(refreshing && "animate-spin")} />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="更多审计操作"
              />
            }
          >
            <MoreHorizontal aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuItem
              onClick={() => {
                rememberBeforeLeave(undefined, { expandedKey });
                void navigate(statusHref, { global: true });
              }}
            >
              {captureDanger ? (
                <ShieldAlert className="size-4 text-destructive" />
              ) : captureWarning ? (
                <AlertTriangle className="size-4 text-amber-600 dark:text-amber-400" />
              ) : (
                <ShieldCheck className="size-4 text-emerald-600 dark:text-emerald-400" />
              )}
              采集状态：{captureLabel}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={exporting.pending}
              onClick={() => {
                void exporting.download();
              }}
            >
              <Download className="size-4" />
              导出 CSV
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </MobileHeaderActions>
      <PageHeader
        title="安全审计日志"
        description="不可篡改地记录管理员登录、账务人工干预、密钥轮换与配置变更；点击任意行可在原地展开完整请求上下文。"
        hideActionsOnMobile
        actions={
          <>
            <Link
              global
              to={statusHref}
              onClick={() => rememberBeforeLeave(undefined, { expandedKey })}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              {captureDanger ? (
                <ShieldAlert data-icon="inline-start" className="text-destructive" />
              ) : captureWarning ? (
                <AlertTriangle data-icon="inline-start" className="text-amber-600 dark:text-amber-400" />
              ) : (
                <ShieldCheck data-icon="inline-start" className="text-emerald-600 dark:text-emerald-400" />
              )}
              {captureLabel}
            </Link>
            <AuditExportButton state={exporting} />
            <PageRefreshButton
              busy={refreshing}
              onClick={() => {
                clearRecent();
                refresh();
              }}
            />
          </>
        }
      />

      {metadata.data && (
        <AuditCaptureNotice
          capture={metadata.data.data.capture}
          compact
          statusTo={statusHref}
        />
      )}
      <ErrorNotice
        error={metadata.error}
        retry={() => void metadata.refetch()}
        retainedData={Boolean(metadata.data)}
      />
      <ErrorNotice error={exporting.error} />

      {/* Audit View Tabs */}
      <Tabs
        value={view?.id ?? "CUSTOM"}
        onValueChange={(value) => {
          const next = AUDIT_VIEWS.find((item) => item.id === value);
          if (next && next.id !== view?.id) update(auditViewValues(next.id));
        }}
        className="mobile-tabs-scroll"
      >
        <TabsList className="flex-wrap">
          {AUDIT_VIEWS.map((item) => (
            <TabsTrigger key={item.id} value={item.id}>
              {item.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {/* Compact Filter Strip */}
      <div className="flex items-center gap-2 sm:flex-wrap">
        <TableSearchBar
          value={keywordDraft}
          committedValue={baseControl.query.q}
          placeholder="搜索操作名称、对象或编号…"
          className="min-w-0 flex-1 sm:flex-none"
          onChange={setKeywordDraft}
          onSubmit={(raw) => update({ q: raw.trim() || null })}
          onClear={() => {
            setKeywordDraft("");
            update({ q: null });
          }}
        />

        <MobileFilterSheet
          title="筛选审计日志"
          activeCount={
            Number(Boolean(baseControl.query.createdFrom || baseControl.query.createdTo)) +
            Number(Boolean(filters.outcome)) +
            Number(Boolean(filters.site_id)) +
            Number(Boolean(filters.source_address))
          }
          onReset={() => {
            setIpDraft("");
            update({
              created_from: null,
              created_to: null,
              outcome: null,
              site_id: null,
              source_address: null,
            });
          }}
        >
          <DateRangeFilter
            label="发生日期"
            from={baseControl.query.createdFrom}
            to={baseControl.query.createdTo}
            onChange={({ from, to }) =>
              update({ created_from: from, created_to: to })
            }
          />

          <FacetedFilter
            title="结果"
            value={filters.outcome ?? ""}
            options={OUTCOME_OPTIONS}
            onChange={(val) => update({ outcome: val || null })}
          />

          {siteOptions.length > 1 && (
            <FacetedFilter
              title="网站"
              value={filters.site_id ?? ""}
              options={siteOptions}
              searchable
              onChange={(val) => update({ site_id: val || null })}
            />
          )}

          <AuditIpFilter
            value={filters.source_address ?? ""}
            draft={ipDraft}
            open={ipOpen}
            onOpenChange={setIpOpen}
            onDraftChange={setIpDraft}
            onApply={(next) => update({ source_address: next })}
          />
        </MobileFilterSheet>

        {hasFilters && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="hidden text-muted-foreground hover:text-foreground md:inline-flex"
            onClick={clearFiltersKeepView}
          >
            清空筛选
            <X data-icon="inline-end" />
          </Button>
        )}
      </div>

      <ActiveFilterChipsStrip chips={activeChips} onReset={clearFiltersKeepView} />

      <ErrorNotice error={events.error} retry={() => void events.refetch()} />

      {/* Vercel Logs Style Inline Expandable Audit Stream */}
      {!(events.isError && rows.length === 0) && (
      <div className="relative overflow-hidden rounded-xl border bg-card shadow-[0_1px_2px_0_oklch(0_0_0/4%)] dark:shadow-none">
        {events.isFetching && !events.isPending && (
          <div aria-hidden="true" className="admin-progress-line absolute inset-x-0 top-0 z-10" />
        )}
        {events.isPending ? (
          <div className="flex flex-col gap-3 p-6">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : rows.length === 0 ? (
          <div className="py-12">
            <Empty>
              <EmptyHeader>
                <EmptyTitle>
                  {hasFilters ? "暂无符合条件的审计日志" : "暂无审计日志"}
                </EmptyTitle>
                <EmptyDescription>
                  活动访问日志保留最近 30 天，核心安全与账务审计记录长期保留。
                </EmptyDescription>
              </EmptyHeader>
              {hasFilters && (
                <EmptyContent>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={clearFiltersKeepView}
                  >
                    清空筛选
                  </Button>
                </EmptyContent>
              )}
            </Empty>
          </div>
        ) : (
          <div
            className={cn(
              "min-w-0 transition-opacity duration-(--motion-base)",
              events.isPlaceholderData && "opacity-60",
            )}
            role="region"
            aria-label="审计日志流"
          >
            <div className="hidden min-w-0 items-center gap-x-3 border-b bg-muted/25 px-4 py-2.5 text-xs font-medium text-muted-foreground md:grid md:grid-cols-[1.75rem_7.25rem_minmax(0,1fr)_7.5rem_6.5rem] xl:grid-cols-[1.75rem_7.25rem_minmax(0,1fr)_7.5rem_12rem_6.5rem]">
              <span aria-hidden="true" />
              <span>时间</span>
              <span>审计事件</span>
              <span>执行者</span>
              <span className="hidden xl:block">来源 IP / 客户端</span>
              <span className="text-right">结果</span>
            </div>

            <div className="min-w-0 divide-y">
              {rows.map((event) => {
                const key = rowId(event);
                const panelId = `audit-panel-${event.source}-${event.event_id}`;
                const expanded = expandedKey === key;
                return (
                  <div key={key} {...recordAttrs(key)} className="min-w-0">
                    <div
                      onClick={() => {
                        const selection = window.getSelection?.();
                        if (selection && selection.type === "Range" && selection.toString().length > 0) {
                          return;
                        }
                        setExpandedKey(expanded ? null : key);
                      }}
                      className={cn(
                        "flex min-w-0 cursor-pointer items-center justify-between gap-3 px-4 py-3 text-sm transition-colors hover:bg-muted/35 active:bg-muted/50 md:grid md:grid-cols-[1.75rem_7.25rem_minmax(0,1fr)_7.5rem_6.5rem] md:gap-x-3 md:py-2.5 xl:grid-cols-[1.75rem_7.25rem_minmax(0,1fr)_7.5rem_12rem_6.5rem]",
                        expanded && "bg-muted/45 hover:bg-muted/45",
                      )}
                    >
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-expanded={expanded}
                        aria-controls={panelId}
                        aria-label={expanded ? "收起日志详情" : "展开日志详情"}
                        className="hidden text-muted-foreground md:inline-flex"
                        onClick={(e) => {
                          e.stopPropagation();
                          setExpandedKey(expanded ? null : key);
                        }}
                      >
                        <ChevronRight
                          className={cn(
                            "size-4 transition-transform duration-(--motion-fast) ease-(--motion-ease-move)",
                            expanded && "rotate-90 text-foreground",
                          )}
                        />
                      </Button>

                      <span className="hidden text-xs whitespace-nowrap text-muted-foreground tabular-nums md:block">
                        {dateTime(event.occurred_at).slice(5)}
                      </span>

                      <div className="min-w-0 flex-1 overflow-hidden">
                        <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
                          <span
                            className="min-w-0 truncate font-medium text-foreground"
                            title={auditActionLabel(event.action)}
                          >
                            {auditActionLabel(event.action)}
                          </span>
                          {event.is_aggregate && (
                            <Badge variant="secondary" className="shrink-0 tabular-nums">
                              ×{event.event_count}
                            </Badge>
                          )}
                          {(event.site_name || event.site_id) && (
                            <span className="hidden truncate text-xs text-muted-foreground lg:inline">
                              · {event.site_name || event.site_id}
                            </span>
                          )}
                        </div>
                        {(event.http_method || event.route) && (
                          <div
                            className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground"
                            title={`${event.http_method ?? ""} ${event.route ?? ""}`.trim()}
                          >
                            {event.http_method ? `${event.http_method} ` : ""}
                            {event.route ?? ""}
                          </div>
                        )}
                        <div className="mt-1 flex min-w-0 items-center gap-1.5 truncate text-[11px] text-muted-foreground tabular-nums md:hidden">
                          <span className="shrink-0">{dateTime(event.occurred_at).slice(5)}</span>
                          <span aria-hidden="true">·</span>
                          <span className="truncate">
                            {event.site_name || event.site_id || auditSubjectLabel(event.subject_type)}
                          </span>
                        </div>
                      </div>

                      <div className="hidden min-w-0 truncate text-sm md:block">
                        <AuditActor event={event} />
                      </div>

                      <div className="hidden min-w-0 truncate text-xs text-muted-foreground xl:block">
                        {(() => {
                          const sourceText = event.source_address ?? auditContextUnavailable(event);
                          const clientText = auditClientLabel(event);
                          if (!event.source_address && !event.user_agent) {
                            return <span>{sourceText}</span>;
                          }
                          if (sourceText === clientText) {
                            return <span className={event.source_address ? "font-mono" : undefined}>{sourceText}</span>;
                          }
                          return (
                            <>
                              <span className={event.source_address ? "font-mono" : undefined}>{sourceText}</span>
                              <span
                                aria-hidden="true"
                                className="mx-1.5 inline-block size-0.5 rounded-full bg-muted-foreground/60 align-middle"
                              />
                              <span>{clientText}</span>
                            </>
                          );
                        })()}
                      </div>

                      <div className="flex shrink-0 items-center justify-end gap-1.5 text-right whitespace-nowrap">
                        <StatusPill
                          tone={event.outcome === "SUCCESS" ? "success" : "danger"}
                        >
                          {event.outcome === "SUCCESS" ? "成功" : "失败"}
                          {event.http_status ? ` · ${event.http_status}` : ""}
                        </StatusPill>
                        <ChevronRight
                          aria-hidden="true"
                          className={cn(
                            "size-4 text-muted-foreground/55 transition-transform duration-(--motion-fast) md:hidden",
                            expanded && "rotate-90 text-foreground",
                          )}
                        />
                      </div>
                    </div>

                    <Collapsible open={expanded}>
                      <CollapsibleContent id={panelId} className="min-w-0 bg-muted/20">
                        <InlineAuditDetailDrawer
                          source={event.source}
                          eventId={event.event_id}
                          onOpenDetail={() =>
                            rememberBeforeLeave(
                              key,
                              { expandedKey: key },
                              auditActionLabel(event.action),
                            )
                          }
                        />
                      </CollapsibleContent>
                    </Collapsible>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {rows.length > 0 && (
          <div className="border-t bg-muted/15 px-4 py-2.5 empty:hidden">
            <CursorPagination
              previousLabel={pagination.previousLabel}
              page={pagination.page}
              count={rows.length}
              hasNext={Boolean(events.data?.page.next_cursor)}
              pending={events.isFetching}
              onPrevious={pagination.previous}
              onNext={() => pagination.next(events.data?.page.next_cursor)}
            />
          </div>
        )}
      </div>
      )}
    </PageShell>
  );
}

function AuditIpFilter({
  value,
  draft,
  open,
  onOpenChange,
  onDraftChange,
  onApply,
}: {
  value: string;
  draft: string;
  open: boolean;
  onOpenChange: (next: boolean) => void;
  onDraftChange: (next: string) => void;
  onApply: (next: string | null) => void;
}) {
  const inSheet = useInMobileFilterSheet();
  if (inSheet) {
    return (
      <div className="flex flex-col gap-2" data-inline-filter="来源 IP">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">来源 IP（精确匹配）</span>
          {(value || draft) && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="h-7 px-2 text-xs text-muted-foreground"
              onClick={() => {
                onDraftChange("");
                if (value) onApply(null);
              }}
            >
              清除
            </Button>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Input
            value={draft}
            onChange={(e) => onDraftChange(e.target.value)}
            placeholder="例如 203.0.113.10"
            aria-label="按来源 IP 精确筛选"
            className="h-10 flex-1 font-mono text-base"
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                onApply(draft.trim() || null);
              }
            }}
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="h-10 shrink-0 px-3"
            onClick={() => onApply(draft.trim() || null)}
          >
            应用
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="inline-flex items-center">
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={cn(
                "border-dashed font-normal",
                value && "rounded-r-none border-r-0 border-solid bg-muted/45 font-medium",
              )}
            />
          }
        >
          <Globe data-icon="inline-start" className="text-muted-foreground" />
          <span className="font-mono text-xs">{value ? `IP: ${value}` : "来源 IP"}</span>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-64 p-3">
          <form
            className="flex flex-col gap-2.5"
            onSubmit={(e) => {
              e.preventDefault();
              onApply(draft.trim() || null);
              onOpenChange(false);
            }}
          >
            <div className="text-xs font-medium">按来源 IP 精确筛选</div>
            <Input
              value={draft}
              onChange={(e) => onDraftChange(e.target.value)}
              placeholder="例如 203.0.113.10"
              className="font-mono text-base md:text-xs"
            />
            <div className="flex justify-end gap-1.5">
              {value && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    onDraftChange("");
                    onApply(null);
                    onOpenChange(false);
                  }}
                >
                  清除
                </Button>
              )}
              <Button type="submit" size="xs">
                应用
              </Button>
            </div>
          </form>
        </PopoverContent>
      </Popover>
      {value && (
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          aria-label="清除来源 IP 筛选"
          className="w-7 rounded-l-none bg-muted/45 px-0 text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={() => {
            onDraftChange("");
            onApply(null);
          }}
        >
          <X className="size-3" />
        </Button>
      )}
    </div>
  );
}

function InlineAuditDetailDrawer({
  source,
  eventId,
  onOpenDetail,
}: {
  source: "core" | "activity";
  eventId: string;
  onOpenDetail?: () => void;
}) {
  const detailQuery = useQuery(auditEventQuery(source, eventId));
  const detail = detailQuery.data?.data;

  if (detailQuery.isPending) {
    return (
      <div className="flex flex-col gap-2 px-4 py-4 md:px-6 lg:px-10">
        <Skeleton className="h-5 w-1/3" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  if (detailQuery.error || !detail) {
    return (
      <div className="px-4 py-4 md:px-6 lg:px-10">
        <ErrorNotice
          error={detailQuery.error}
          retry={() => void detailQuery.refetch()}
        />
      </div>
    );
  }

  const failReason =
    detail.outcome === "FAILURE"
      ? typeof detail.details.reason === "string" && detail.details.reason
        ? detail.details.reason
        : typeof detail.details.error_code === "string"
          ? apiErrorMessage(detail.details.error_code, null, detail.http_status ?? 500)
          : null
      : null;

  const isHttp =
    detail.source_type === "HTTP" ||
    Boolean(detail.http_method || detail.route || detail.http_status !== null);
  const avgDurationMs =
    detail.is_aggregate && detail.duration_ms !== null && detail.event_count > 0
      ? detail.duration_ms / detail.event_count
      : null;

  return (
    <div className="flex min-w-0 max-w-full flex-col gap-4 border-t border-border/60 px-4 py-4 sm:px-6 lg:px-10">
      {failReason && (
        <div className="rounded-lg border border-destructive/25 bg-destructive/8 px-3.5 py-2 text-xs wrap-anywhere text-destructive">
          失败原因：{failReason}
        </div>
      )}

      <div className="grid min-w-0 grid-cols-1 gap-x-8 lg:grid-cols-2 lg:gap-y-3 xl:grid-cols-3">
        <div className="min-w-0 divide-y pb-2 lg:pb-0">
          <MetaRow
            label="日志编号"
            value={detail.event_id}
            mono
            copyValue={detail.event_id}
          />
          <MetaRow
            label="操作对象"
            value={auditSubjectLabel(detail.subject_type)}
          />
          <MetaRow
            label="日志类型"
            value={
              detail.is_aggregate
                ? `${detail.source === "core" ? "核心审计" : "活动记录"} · 合并 ${detail.event_count.toLocaleString("zh-CN")} 次`
                : detail.source === "core"
                  ? "核心不可变审计"
                  : "近期活动记录"
            }
          />
        </div>

        <div className="min-w-0 divide-y border-t py-2 max-lg:empty:hidden lg:border-t-0 lg:py-0">
          {(detail.http_method || detail.route) && (
            <MetaRow
              label="HTTP 接口"
              value={`${detail.http_method ?? ""} ${detail.route ?? ""}`.trim()}
              mono
            />
          )}
          {detail.is_aggregate ? (
            <>
              <MetaRow
                label="合并时段"
                value={`${dateTime(detail.first_occurred_at).slice(5)} ~ ${dateTime(detail.last_occurred_at).slice(5)}`}
              />
              {detail.duration_ms !== null && (
                <MetaRow
                  label="累计 / 平均耗时"
                  value={`${auditDuration(detail.duration_ms)} / ${auditDuration(avgDurationMs)}`}
                />
              )}
            </>
          ) : (
            (detail.http_status !== null || detail.duration_ms !== null) && (
              <MetaRow
                label={isHttp ? "HTTP 状态 / 耗时" : "执行耗时"}
                value={
                  [
                    detail.http_status !== null ? `HTTP ${detail.http_status}` : null,
                    detail.duration_ms !== null
                      ? auditDuration(detail.duration_ms)
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")
                }
              />
            )
          )}
          {(isHttp || detail.source_address) && (
            <MetaRow
              label="来源 IP"
              value={detail.source_address ?? auditContextUnavailable(detail)}
              mono
              copyValue={detail.source_address}
            />
          )}
        </div>

        <div className="min-w-0 divide-y border-t pt-2 max-lg:empty:hidden lg:pt-2 xl:border-t-0 xl:pt-0">
          {detail.request_id && (
            <MetaRow
              label="请求编号"
              value={detail.request_id}
              mono
              copyValue={detail.request_id}
            />
          )}
          {(detail.source === "core" || detail.event_hash) && (
            <MetaRow
              label="事件哈希"
              value={detail.event_hash ? detail.event_hash.slice(0, 16) + "…" : "—"}
              mono
              copyValue={detail.event_hash}
            />
          )}
          <div className="flex items-center justify-end pt-2">
            <Link
              global
              to={`/audit/${detail.source}/${encodeURIComponent(detail.event_id)}`}
              onClick={onOpenDetail}
              className={buttonVariants({
                variant: "ghost",
                size: "sm",
                className: "h-9 px-2.5 text-xs text-muted-foreground hover:text-foreground md:h-7",
              })}
            >
              <Activity className="size-3.5" />
              独立审计单据页 →
            </Link>
          </div>
        </div>
      </div>

      {detail.user_agent && (
        <div className="min-w-0 overflow-hidden rounded-lg bg-background px-3 py-2 font-mono text-[11px] leading-relaxed wrap-break-word whitespace-normal text-muted-foreground">
          UA: {detail.user_agent}
        </div>
      )}

      {detail.changes.length > 0 && (
        <div className="rounded-lg border bg-background p-3">
          <AuditChanges changes={detail.changes} category={detail.category} />
        </div>
      )}
    </div>
  );
}
