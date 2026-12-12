import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { RefreshCwIcon, SendIcon } from "lucide-react";
import { cn } from "cn";
import {
  refreshOperationalData,
  type WebhookDeliveryStatus,
  type WebhookDeliverySummary,
} from "@/api/client";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyText } from "@/components/copy-text";
import { DataTable, type ColumnDef } from "@/components/data-table";
import { DetailSheet } from "@/components/detail-sheet";
import { ErrorState } from "@/components/error-state";
import { MultiFacetedFilter } from "@/components/faceted-filter";
import { PageShell } from "@/components/page-header";
import {
  PageToolbar,
  ToolbarResetButton,
  ToolbarSearch,
} from "@/components/page-toolbar";
import { ToolbarDateRange } from "@/components/toolbar-date-range";
import { SelectionBar } from "@/components/selection-bar";
import { StatusPill } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { useAuth } from "@/context/auth";
import { useWorkspace } from "@/context/workspace";
import { NotificationDetailView } from "@/features/notifications/notification-detail-view";
import { useCursorPagination } from "@/hooks/use-cursor-pagination";
import { useScrollFade } from "@/hooks/use-scroll-fade";
import { compactDateTime, count, preciseDateTime, shortId } from "@/lib/format";
import { useOperationKey } from "@/lib/idempotency";
import {
  WEBHOOK_FORMAT_LABEL,
  WEBHOOK_STATUS_META,
  webhookErrorLabel,
  webhookEventLabel,
} from "@/lib/labels";
import { scopedPath } from "@/lib/scope";
import {
  batchRedeliverWebhooks,
  batchRetryWebhooks,
  fetchWebhookDeliveries,
} from "@/lib/site-api";
import {
  apiSiteQueryParam,
  parseMultiSiteParam,
  serializeMultiSiteParam,
} from "@/lib/site-filter";

const STATUS_TABS: ReadonlyArray<{ value: "ALL" | WebhookDeliveryStatus; label: string }> = [
  { value: "ALL", label: "全部" },
  { value: "DEAD_LETTER", label: "投递失败" },
  { value: "RETRY_WAIT", label: "等待重试" },
  { value: "PENDING", label: "待发送" },
  { value: "LEASED", label: "发送中" },
  { value: "ACKNOWLEDGED", label: "已送达" },
];

type NotifyStatusTab = "ALL" | WebhookDeliveryStatus;
type NotifySortKey = "created_at" | "attempt_count" | "next_attempt_at";

function parseNotifyStatus(raw: string | null): NotifyStatusTab {
  if (
    raw === "DEAD_LETTER" ||
    raw === "RETRY_WAIT" ||
    raw === "PENDING" ||
    raw === "LEASED" ||
    raw === "ACKNOWLEDGED"
  ) {
    return raw;
  }
  return "ALL";
}

function parseNotifySort(raw: string | null): NotifySortKey {
  return raw === "attempt_count" || raw === "next_attempt_at" ? raw : "created_at";
}

function isRetryableRow(row: WebhookDeliverySummary): boolean {
  return row.is_latest && !row.redelivery_blocked_reason && row.status === "RETRY_WAIT";
}

function isBatchRedeliverableRow(row: WebhookDeliverySummary): boolean {
  return !row.redelivery_blocked_reason && row.status === "DEAD_LETTER";
}

function renderHttpResultCell(row: WebhookDeliverySummary) {
  const http = row.last_http_status;
  const errCode = row.last_error_code;
  if (!http && !errCode) return <span className="text-xs text-muted-foreground">—</span>;
  const isHttpError = http !== null && http !== undefined && http >= 400;
  const isAckMismatch = http !== null && http !== undefined && http < 400 && Boolean(errCode);
  return (
    <div className="flex max-w-[190px] min-w-0 flex-col gap-0.5">
      {http !== null && http !== undefined && (
        <span
          className={cn(
            "font-mono text-xs tabular-nums",
            isHttpError
              ? "font-medium text-danger-foreground"
              : isAckMismatch
                ? "font-medium text-warning-foreground"
                : "text-muted-foreground",
          )}
        >
          HTTP {http}
        </span>
      )}
      {errCode && (
        <span
          title={errCode}
          className={cn(
            "truncate text-xs",
            row.status === "RETRY_WAIT" ? "text-warning-foreground" : "text-danger-foreground",
          )}
        >
          {webhookErrorLabel(errCode)}
        </span>
      )}
    </div>
  );
}

export function NotificationsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { demoReadOnly } = useAuth();
  const { siteId, sites, status: sysStatus, siteName } = useWorkspace();
  const getOpKey = useOperationKey();

  const q = searchParams.get("q") ?? "";
  const status = parseNotifyStatus(searchParams.get("status"));
  const rawSiteParam = !siteId ? searchParams.get("site") : null;
  const siteFilters = useMemo(() => parseMultiSiteParam(rawSiteParam), [rawSiteParam]);
  const siteFilterParam = apiSiteQueryParam(siteFilters);
  const rawFrom = searchParams.get("from") ?? undefined;
  const rawTo = searchParams.get("to") ?? undefined;
  const createdFrom = rawFrom ?? rawTo;
  const createdTo = rawTo ?? rawFrom;
  const sortBy = parseNotifySort(searchParams.get("sort"));
  const sortOrder: "asc" | "desc" = searchParams.get("dir") === "asc" ? "asc" : "desc";

  const cursorOwner = `${siteId ?? "all"}|${q}|${status}|${siteFilterParam ?? "ALL"}|${createdFrom ?? ""}|${createdTo ?? ""}|${sortBy}|${sortOrder}`;
  const paging = useCursorPagination(cursorOwner);
  const tabScrollRef = useScrollFade<HTMLDivElement>(status);

  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [batchAction, setBatchAction] = useState<"retry" | "resend" | null>(null);
  const batchBusy = batchAction !== null;
  const [batchRedeliverOpen, setBatchRedeliverOpen] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const lastRowRef = useRef<WebhookDeliverySummary | null>(null);
  const settledStatusRef = useRef(status);

  const currentCursor = paging.cursor;
  const globalDeadLetters = !siteId ? (sysStatus?.webhook.dead_letters ?? 0) : 0;
  const globalQueued = !siteId ? (sysStatus?.webhook.queued_deliveries ?? 0) : 0;
  const globalLeased = !siteId ? (sysStatus?.webhook.leased_deliveries ?? 0) : 0;
  const globalRetryWait = !siteId ? (sysStatus?.webhook.retry_wait_deliveries ?? 0) : 0;

  const patchParams = (updates: Record<string, string | undefined>) => {
    const next = new URLSearchParams(searchParams);
    for (const [key, val] of Object.entries(updates)) {
      if (
        !val ||
        val === "ALL" ||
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
    setSelected(new Set());
  };

  useEffect(() => {
    setActiveId(null);
    setSelected(new Set());
    setBatchRedeliverOpen(false);
  }, [cursorOwner]);

  useEffect(() => {
    lastRowRef.current = null;
  }, [siteId]);

  const query = useQuery({
    queryKey: [
      "notifications",
      siteId ?? "all",
      q,
      status,
      siteFilterParam ?? "ALL",
      createdFrom ?? null,
      createdTo ?? null,
      sortBy,
      sortOrder,
      currentCursor ?? null,
    ],
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      fetchWebhookDeliveries(
        siteId,
        {
          ...(q.trim() ? { q: q.trim() } : {}),
          ...(status !== "ALL" ? { status } : {}),
          ...(!siteId && siteFilterParam ? { api_client_id: siteFilterParam } : {}),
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
  if (!query.isPlaceholderData) {
    settledStatusRef.current = status;
  }
  const effectiveStatus = query.isPlaceholderData ? settledStatusRef.current : status;

  // Prune selection IDs that left the current page after refetch or detail action.
  useEffect(() => {
    if (selected.size === 0) return;
    const present = new Set(rows.map((r) => r.delivery_id));
    let stale = false;
    for (const id of selected) {
      if (!present.has(id)) {
        stale = true;
        break;
      }
    }
    if (stale) {
      setSelected(new Set([...selected].filter((id) => present.has(id))));
    }
  }, [rows, selected]);

  const activeIndex = activeId ? rows.findIndex((r) => r.delivery_id === activeId) : -1;
  const matchedRow = activeIndex >= 0 ? rows[activeIndex]! : null;
  if (matchedRow) lastRowRef.current = matchedRow;
  const activeRow =
    matchedRow ?? (lastRowRef.current?.delivery_id === activeId ? lastRowRef.current : null);

  const selectedRows = useMemo(
    () => rows.filter((r) => selected.has(r.delivery_id)),
    [rows, selected],
  );
  const retryableIds = useMemo(
    () => selectedRows.filter(isRetryableRow).map((r) => r.delivery_id),
    [selectedRows],
  );
  const redeliverableIds = useMemo(
    () => selectedRows.filter(isBatchRedeliverableRow).map((r) => r.delivery_id),
    [selectedRows],
  );

  const handleBatchRetry = async () => {
    if (query.isPlaceholderData || retryableIds.length === 0) return;
    setBatchAction("retry");
    try {
      const res = await batchRetryWebhooks(siteId, retryableIds);
      toast.add({
        title: `已提交 ${res.data.accepted_count} 条重试`,
        description:
          res.data.skipped_count > 0 ? `跳过 ${res.data.skipped_count} 条不可重试记录` : undefined,
        type: "success",
      });
      setSelected(new Set());
      await refreshOperationalData();
    } catch (err) {
      toast.add({
        title: "批量重试失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setBatchAction(null);
    }
  };

  const handleBatchRedeliver = async (reason: string) => {
    if (query.isPlaceholderData || redeliverableIds.length === 0) return;
    const sortedIds = [...redeliverableIds].sort();
    setBatchAction("resend");
    try {
      const opId = getOpKey({ siteId: siteId ?? null, ids: sortedIds, reason });
      const res = await batchRedeliverWebhooks(siteId, {
        operation_id: opId,
        reason,
        delivery_ids: sortedIds,
      });
      toast.add({
        title: `已补发 ${res.data.created_count} 条通知`,
        description: res.data.skipped_count > 0 ? `跳过 ${res.data.skipped_count} 条` : undefined,
        type: "success",
      });
      setBatchRedeliverOpen(false);
      setSelected(new Set());
      getOpKey.reset();
      await refreshOperationalData();
    } catch (err) {
      toast.add({
        title: "批量补发失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setBatchAction(null);
    }
  };

  const handleSort = (key: string) => {
    if (key !== "created_at" && key !== "attempt_count" && key !== "next_attempt_at") return;
    if (sortBy === key) patchParams({ dir: sortOrder === "desc" ? "asc" : "desc" });
    else patchParams({ sort: key, dir: "desc" });
  };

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

  const columns = useMemo<ColumnDef<WebhookDeliverySummary>[]>(() => {
    const cols: ColumnDef<WebhookDeliverySummary>[] = [
      {
        id: "order",
        header: "单号与事件",
        cell: (row) => {
          const orderNo = row.order_summary?.merchant_order_no ?? shortId(row.event.order_id);
          const showNonDefaultFormat = row.target.format !== "NATIVE_JSON_V1";
          const formatLabel = showNonDefaultFormat
            ? (WEBHOOK_FORMAT_LABEL[row.target.format] ?? row.target.format)
            : null;
          const siteLabel = !siteId
            ? (row.order_summary?.site_name ?? siteName(row.order_summary?.api_client_id))
            : null;
          return (
            <div className="flex max-w-[360px] min-w-0 flex-col gap-0.5">
              <div className="flex min-w-0 items-center gap-1.5">
                <CopyText
                  subtle
                  value={row.order_summary?.merchant_order_no ?? row.event.order_id}
                  display={orderNo}
                  label="复制商户单号"
                  className="w-fit max-w-full font-medium text-foreground"
                />
                {!row.is_latest && (
                  <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10.5px] text-muted-foreground">
                    旧批次
                  </span>
                )}
                {row.requested_by_type === "ADMIN" && (
                  <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10.5px] text-muted-foreground">
                    补发
                  </span>
                )}
                {row.redelivery_blocked_reason === "payment_confirmation_revoked" && (
                  <span
                    className="shrink-0 rounded bg-warning/25 px-1.5 py-0.5 text-[10.5px] text-warning-foreground"
                    title="原收款确认已撤销，已禁止重试或补发"
                  >
                    确认已撤销
                  </span>
                )}
              </div>
              <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                <span className="truncate">{webhookEventLabel(row.event.event_type)}</span>
                {formatLabel && (
                  <>
                    <span
                      aria-hidden="true"
                      className="inline-block size-0.5 shrink-0 rounded-full bg-muted-foreground/55"
                    />
                    <span className="shrink-0">{formatLabel}</span>
                  </>
                )}
                {siteLabel && (
                  <>
                    <span
                      aria-hidden="true"
                      className="inline-block size-0.5 shrink-0 rounded-full bg-muted-foreground/55"
                    />
                    <span className="truncate">{siteLabel}</span>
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
        className: "w-[112px]",
        cell: (row) => {
          const m = WEBHOOK_STATUS_META[row.status] ?? {
            label: row.status,
            tone: "muted" as const,
          };
          return (
            <StatusPill
              spec={m}
              size="xs"
              pulse={row.status === "PENDING" || row.status === "LEASED"}
            />
          );
        },
      },
      {
        id: "result",
        header: "响应 / 错误",
        className: "w-[196px]",
        cell: (row) => renderHttpResultCell(row),
      },
      {
        id: "attempts",
        header: "尝试",
        align: "right",
        sortKey: "attempt_count",
        className: "w-[74px]",
        cell: (row) => (
          <span className="text-xs text-muted-foreground tabular-nums">
            {row.attempt_count} 次
          </span>
        ),
      },
      ...(effectiveStatus === "RETRY_WAIT" || effectiveStatus === "PENDING"
        ? [
            {
              id: "next_attempt_at",
              header: "下次重试",
              align: "right" as const,
              sortKey: "next_attempt_at",
              className: "w-[120px]",
              cell: (row: WebhookDeliverySummary) => (
                <span
                  title={preciseDateTime(row.next_attempt_at)}
                  className="text-xs text-muted-foreground tabular-nums"
                >
                  {compactDateTime(row.next_attempt_at)}
                </span>
              ),
            },
          ]
        : []),
      {
        id: "created_at",
        header: "创建时间",
        align: "right",
        sortKey: "created_at",
        className: "w-[120px]",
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
  }, [siteId, siteName, effectiveStatus]);

  const dirty =
    q !== "" || (!siteId && siteFilters.length > 0) || Boolean(createdFrom || createdTo);
  const filtered = dirty || status !== "ALL";

  return (
    <PageShell width="xl">
      <Tabs
        value={status}
        onValueChange={(v) => patchParams({ status: String(v) })}
        className="max-w-full min-w-0"
      >
        <TabsList ref={tabScrollRef} className="admin-scroll-fade flex-nowrap overflow-x-auto">
          {STATUS_TABS.map((t) => {
            const badgeCount =
              t.value === "DEAD_LETTER"
                ? globalDeadLetters
                : t.value === "RETRY_WAIT"
                  ? globalRetryWait
                  : t.value === "PENDING"
                    ? globalQueued
                    : t.value === "LEASED"
                      ? globalLeased
                      : 0;
            return (
              <TabsTrigger key={t.value} value={t.value} className="shrink-0">
                <span>{t.label}</span>
                {badgeCount > 0 && (
                  <Badge
                    variant="outline"
                    title={
                      t.value === "DEAD_LETTER"
                        ? "当前最新批次失败条数（列表可能包含历史补发前的旧批次）"
                        : undefined
                    }
                    className={cn(
                      "h-5 min-w-5 rounded-full bg-background px-1.5 text-xs text-foreground tabular-nums transition-opacity duration-(--motion-fast)",
                      dirty && "opacity-45",
                    )}
                  >
                    {badgeCount > 99 ? "99+" : count(badgeCount)}
                  </Badge>
                )}
              </TabsTrigger>
            );
          })}
        </TabsList>
      </Tabs>

      <PageToolbar>
        <ToolbarSearch
          value={q}
          onChange={(v) => patchParams({ q: v || undefined })}
          placeholder="搜索单号、回调 URL 或错误码…"
          ariaLabel="搜索回调通知"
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
              from: undefined,
              to: undefined,
            })
          }
        />
      </PageToolbar>

      {query.error && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}

      {!(query.error && rows.length === 0) && (
        <DataTable
          tableLabel="回调通知列表"
          rows={rows}
          columns={columns}
          getRowId={(r) => r.delivery_id}
          loading={query.isPending}
          selectedIds={!demoReadOnly ? selected : undefined}
          onSelectionChange={
            !demoReadOnly
              ? (next) => {
                  if (!query.isPlaceholderData) setSelected(next);
                }
              : undefined
          }
          isRowSelectable={() => !query.isPlaceholderData}
          activeRowId={activeId}
          onRowClick={(r) => {
            if (!query.isPlaceholderData) setActiveId(r.delivery_id);
          }}
          rowClassName="h-auto"
          cellClassName="h-auto py-2.5"
          sortBy={sortBy}
          sortOrder={sortOrder}
          onSortChange={handleSort}
          emptyTitle={filtered ? "没有匹配的回调通知" : "暂无回调通知"}
          emptyDescription={
            filtered
              ? "当前筛选条件下没有匹配的回调通知。"
              : "订单状态变化并配置了回调地址后，投递记录会显示在此。"
          }
          emptyAction={
            filtered ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  patchParams({
                    status: undefined,
                    q: undefined,
                    site: undefined,
                    from: undefined,
                    to: undefined,
                  })
                }
              >
                重置筛选
              </Button>
            ) : undefined
          }
          pagination={{
            hasPrev: paging.hasPrev,
            hasNext: Boolean(nextCursor),
            pageNumber: paging.pageIndex,
            loading: query.isFetching,
            onPrev: () => {
              setSelected(new Set());
              paging.goPrev();
            },
            onNext: () => {
              if (!nextCursor) return;
              setSelected(new Set());
              paging.goNext(nextCursor);
            },
            onFirst: () => {
              setSelected(new Set());
              paging.reset();
            },
          }}
          renderMobileCard={(row) => {
            const m = WEBHOOK_STATUS_META[row.status] ?? {
              label: row.status,
              tone: "muted" as const,
            };
            const formatLabel =
              row.target.format !== "NATIVE_JSON_V1"
                ? (WEBHOOK_FORMAT_LABEL[row.target.format] ?? row.target.format)
                : null;
            const errText = row.last_error_code ? webhookErrorLabel(row.last_error_code) : null;
            return (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-mono text-sm font-medium">
                      {row.order_summary?.merchant_order_no ?? shortId(row.event.order_id)}
                    </span>
                    {!row.is_latest && (
                      <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                        旧批次
                      </span>
                    )}
                    {row.redelivery_blocked_reason === "payment_confirmation_revoked" && (
                      <span
                        className="shrink-0 rounded bg-warning/25 px-1.5 py-0.5 text-[10px] text-warning-foreground"
                        title="原收款确认已撤销，已禁止重试或补发"
                      >
                        确认已撤销
                      </span>
                    )}
                  </div>
                  <StatusPill
                    spec={m}
                    size="xs"
                    pulse={row.status === "PENDING" || row.status === "LEASED"}
                  />
                </div>
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="truncate tabular-nums">
                    {webhookEventLabel(row.event.event_type)}
                    {formatLabel ? ` · ${formatLabel}` : ""} · {row.attempt_count} 次
                  </span>
                  {!siteId && (
                    <span className="max-w-[110px] shrink-0 truncate">
                      {row.order_summary?.site_name ?? siteName(row.order_summary?.api_client_id)}
                    </span>
                  )}
                </div>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex min-w-0 items-center gap-1.5 truncate">
                    {row.last_http_status !== null && row.last_http_status !== undefined && (
                      <span
                        className={cn(
                          "shrink-0 font-mono tabular-nums",
                          row.last_http_status >= 400
                            ? "text-danger-foreground"
                            : errText
                              ? "text-warning-foreground"
                              : "text-muted-foreground",
                        )}
                      >
                        HTTP {row.last_http_status}
                      </span>
                    )}
                    {errText && (
                      <span
                        className={cn(
                          "truncate",
                          row.status === "RETRY_WAIT"
                            ? "text-warning-foreground"
                            : "text-danger-foreground",
                        )}
                      >
                        {errText}
                      </span>
                    )}
                  </span>
                  <span
                    title={preciseDateTime(row.created_at)}
                    className="ml-auto shrink-0 text-muted-foreground tabular-nums"
                  >
                    {compactDateTime(row.created_at)}
                  </span>
                </div>
              </div>
            );
          }}
        />
      )}

      {!demoReadOnly && (
        <SelectionBar
          count={query.isPlaceholderData ? 0 : selected.size}
          disabled={batchBusy || query.isPlaceholderData}
          onClear={() => setSelected(new Set())}
        >
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={batchBusy || query.isPlaceholderData || retryableIds.length === 0}
            title={
              retryableIds.length === 0
                ? "仅未禁用的「等待重试」最新批次支持立即重试（已撤销的确认收款通知不可重试）"
                : undefined
            }
            className="tabular-nums"
            onClick={() => void handleBatchRetry()}
          >
            {batchAction === "retry" ? (
              <Spinner data-icon="inline-start" aria-hidden="true" />
            ) : (
              <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
            )}
            {retryableIds.length > 0 && retryableIds.length < selectedRows.length
              ? `立即重试 (${retryableIds.length})`
              : "立即重试"}
          </Button>
          <Button
            type="button"
            size="sm"
            className="tabular-nums"
            disabled={batchBusy || query.isPlaceholderData || redeliverableIds.length === 0}
            title={
              redeliverableIds.length === 0
                ? "批量补发仅支持未禁用的「投递失败」记录（已送达记录请在详情页单条补发）"
                : undefined
            }
            onClick={() => setBatchRedeliverOpen(true)}
          >
            <SendIcon data-icon="inline-start" aria-hidden="true" />
            {redeliverableIds.length > 0 && redeliverableIds.length < selectedRows.length
              ? `新建补发 (${redeliverableIds.length})`
              : "新建补发"}
          </Button>
        </SelectionBar>
      )}

      <ConfirmDialog
        open={batchRedeliverOpen && !query.isPlaceholderData}
        onOpenChange={setBatchRedeliverOpen}
        title={`批量新建补发（${redeliverableIds.length} 条）`}
        description={
          redeliverableIds.length === 0
            ? "所选记录已无符合补发条件的投递失败项，请关闭后重新选择。"
            : "系统将为每条可补发的投递失败记录创建新的投递批次，已被撤销确认的订单将自动跳过。"
        }
        confirmLabel="确认补发"
        confirmDisabled={redeliverableIds.length === 0}
        pending={batchAction === "resend"}
        reasonLabel="补发原因"
        reasonRequired
        onConfirm={handleBatchRedeliver}
      />

      <DetailSheet
        open={activeId !== null}
        onOpenChange={(open) => !open && setActiveId(null)}
        title={activeRow?.order_summary?.merchant_order_no ?? shortId(activeId)}
        description={activeRow ? webhookEventLabel(activeRow.event.event_type) : undefined}
        position={activeIndex >= 0 ? { current: activeIndex + 1, total: rows.length } : null}
        fullPageTo={
          activeId ? scopedPath(`/notifications/${encodeURIComponent(activeId)}`, siteId) : undefined
        }
        scrollResetKey={activeId}
        hasPrev={activeIndex > 0}
        hasNext={activeIndex >= 0 && activeIndex < rows.length - 1}
        onPrev={() => activeIndex > 0 && setActiveId(rows[activeIndex - 1]!.delivery_id)}
        onNext={() =>
          activeIndex >= 0 &&
          activeIndex < rows.length - 1 &&
          setActiveId(rows[activeIndex + 1]!.delivery_id)
        }
      >
        {activeId && (
          <NotificationDetailView
            key={activeId}
            deliveryId={activeId}
            siteId={siteId}
            mode="sheet"
            onSelectId={setActiveId}
          />
        )}
      </DetailSheet>
    </PageShell>
  );
}
