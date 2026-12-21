import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { CheckIcon, RefreshCwIcon, SendIcon } from "lucide-react";
import { cn } from "cn";
import {
  refreshOperationalData,
  type WebhookDeliveryStatus,
  type WebhookDeliverySummary,
} from "@/api/client";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CompactId, CopyText } from "@/components/copy-text";
import {
  DataTable,
  ErrorPaginationBar,
  type ColumnDef,
} from "@/components/data-table";
import { useDetailSelection } from "@/components/detail-navigation";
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
import { StatusDot, StatusPill } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { useAuth } from "@/context/auth";
import { useWorkspace } from "@/context/workspace";
import { NotificationDetailView } from "@/features/notifications/notification-detail-view";
import { useCursorPagination } from "@/hooks/use-cursor-pagination";
import { useListSearchParams } from "@/hooks/use-list-search-params";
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
import { batchRedeliveryFeedback, canRedeliverWebhook } from "@/lib/webhook-actions";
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
  return canRedeliverWebhook(row, row.status, true);
}

function canBatchProcess(row: WebhookDeliverySummary): boolean {
  return isRetryableRow(row) || isBatchRedeliverableRow(row);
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
      {errCode && !(http && errCode === "http_status_not_ack") && (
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

const NOTIFY_PARAM_DEFAULTS = {
  status: "ALL",
  sort: "created_at",
  dir: "desc",
} as const;

export function NotificationsPage() {
  const {
    searchParams,
    searchRef,
    patchParams: patchSearchParams,
    cancelPendingSearch,
  } = useListSearchParams(NOTIFY_PARAM_DEFAULTS);
  const { demoReadOnly } = useAuth();
  const { siteId, sites, status: sysStatus, siteName } = useWorkspace();
  const getOpKey = useOperationKey();

  const q = searchParams.get("q") ?? "";
  const status = parseNotifyStatus(searchParams.get("status"));
  const latestOnly = searchParams.get("latest") === "1";
  const rawSiteParam = !siteId ? searchParams.get("site") : null;
  const siteFilters = useMemo(() => parseMultiSiteParam(rawSiteParam), [rawSiteParam]);
  const siteFilterParam = apiSiteQueryParam(siteFilters);
  const rawFrom = searchParams.get("from") ?? undefined;
  const rawTo = searchParams.get("to") ?? undefined;
  const createdFrom = rawFrom ?? rawTo;
  const createdTo = rawTo ?? rawFrom;
  const sortBy = parseNotifySort(searchParams.get("sort"));
  const sortOrder: "asc" | "desc" = searchParams.get("dir") === "asc" ? "asc" : "desc";

  const cursorOwner = `${siteId ?? "all"}|${q}|${status}|${latestOnly}|${siteFilterParam ?? "ALL"}|${createdFrom ?? ""}|${createdTo ?? ""}|${sortBy}|${sortOrder}`;
  const paging = useCursorPagination(cursorOwner);
  const tabScrollRef = useScrollFade<HTMLDivElement>(status);

  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [batchAction, setBatchAction] = useState<"retry" | "resend" | null>(null);
  const batchBusy = batchAction !== null;
  const [batchRedeliverOpen, setBatchRedeliverOpen] = useState(false);
  const [activeId, setActiveId] = useDetailSelection();
  const lastRowRef = useRef<WebhookDeliverySummary | null>(null);
  const settledStatusRef = useRef(status);

  const currentCursor = paging.cursor;
  const globalQueue = !siteId && sysStatus?.webhook;

  const patchParams = (updates: Record<string, string | undefined>) => {
    patchSearchParams(updates);
    paging.reset();
    setSelected(new Set());
  };

  useEffect(() => {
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
      latestOnly,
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
          ...(latestOnly ? { latest_only: true } : {}),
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

  // A refetch can make a previously selected delivery ineligible.
  useEffect(() => {
    if (query.isPlaceholderData || selected.size === 0) return;
    const eligible = rows.filter((r) => selected.has(r.delivery_id) && canBatchProcess(r));
    if (eligible.length !== selected.size) setSelected(new Set(eligible.map((r) => r.delivery_id)));
  }, [rows, selected, query.isPlaceholderData]);

  const activeIndex = activeId ? rows.findIndex((r) => r.delivery_id === activeId) : -1;
  const matchedRow = activeIndex >= 0 ? rows[activeIndex]! : null;
  if (matchedRow) lastRowRef.current = matchedRow;
  const activeRow =
    matchedRow ?? (lastRowRef.current?.delivery_id === activeId ? lastRowRef.current : null);

  const selectedRows = useMemo(
    () => rows.filter((r) => selected.has(r.delivery_id) && canBatchProcess(r)),
    [rows, selected],
  );
  const retryableIds = useMemo(
    () => selectedRows.filter(isRetryableRow).map((r) => r.delivery_id),
    [selectedRows],
  );
  const redeliverableRows = useMemo(
    () => selectedRows.filter(isBatchRedeliverableRow),
    [selectedRows],
  );
  const redeliverableIds = redeliverableRows.map((row) => row.delivery_id);

  const handleBatchRetry = async () => {
    if (query.isPlaceholderData || retryableIds.length === 0) return;
    setBatchAction("retry");
    try {
      const res = await batchRetryWebhooks(siteId, retryableIds);
      toast.add({
        title: res.data.accepted_count ? `已提交 ${res.data.accepted_count} 条重试` : "未能重试通知",
        description:
          res.data.skipped_count > 0 ? `跳过 ${res.data.skipped_count} 条不可重试记录` : undefined,
        type: res.data.skipped_count ? "warning" : "success",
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
      toast.add(batchRedeliveryFeedback(res.data));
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
          const orderNo = row.order_summary?.merchant_order_no ?? row.event.order_id;
          const showNonDefaultFormat = row.target.format !== "NATIVE_JSON_V2";
          const formatLabel = showNonDefaultFormat
            ? (WEBHOOK_FORMAT_LABEL[row.target.format] ?? row.target.format)
            : null;
          const siteLabel = !siteId
            ? (row.order_summary?.site_name ?? siteName(row.order_summary?.api_client_id))
            : null;
          return (
            <div className="flex w-0 min-w-full flex-col gap-0.5">
              <div className="flex min-w-0 items-center">
                <CopyText
                  subtle
                  value={orderNo}
                  truncate="middle"
                  label="复制商户单号"
                  className="w-fit max-w-full font-medium text-foreground"
                />
              </div>
              <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
                <span className="truncate">{webhookEventLabel(row.event.event_type)}</span>
                {row.requested_by_type === "ADMIN" && (
                  <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10.5px] leading-none text-muted-foreground">
                    补发
                  </span>
                )}
                {!row.is_latest && (
                  <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10.5px] leading-none text-muted-foreground">
                    旧批次
                  </span>
                )}
                {row.redelivery_blocked_reason === "payment_confirmation_revoked" && (
                  <span
                    className="shrink-0 rounded bg-warning/25 px-1.5 py-0.5 text-[10.5px] leading-none text-warning-foreground"
                    title="原收款确认已撤销，已禁止重试或补发"
                  >
                    收款确认已撤销
                  </span>
                )}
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
                  <span title={siteLabel} className="max-w-full truncate border-l pl-1.5">{siteLabel}</span>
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
        cell: (row) => (
          <>
            {renderHttpResultCell(row)}
            {effectiveStatus === "ALL" && row.status === "RETRY_WAIT" && row.next_attempt_at && (
              <span title={preciseDateTime(row.next_attempt_at)} className="text-xs text-muted-foreground tabular-nums">
                下次重试 {compactDateTime(row.next_attempt_at)}
              </span>
            )}
          </>
        ),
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
    latestOnly || q !== "" || (!siteId && siteFilters.length > 0) || Boolean(createdFrom || createdTo);
  const filtered = dirty || status !== "ALL";

  return (
    <PageShell width="xl">
      <Tabs
        value={status}
        onValueChange={(v) => patchParams({ status: String(v) })}
        className="max-w-full min-w-0"
      >
        <TabsList ref={tabScrollRef} className="admin-scroll-fade sm:overflow-x-auto max-sm:grid max-sm:w-full max-sm:grid-cols-2 max-sm:@min-[15rem]/main:grid-cols-3">
          {STATUS_TABS.map((t) => (
            <TabsTrigger key={t.value} value={t.value} className="shrink-0 max-sm:px-1 max-sm:text-xs">
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {globalQueue && !dirty && status === "ALL" && (
        <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
          <span><span className="hidden sm:inline">全部网站 · </span>最新批次失败 {count(globalQueue.dead_letters)}</span>
          {globalQueue.retry_wait_deliveries != null && <span>等待重试 {count(globalQueue.retry_wait_deliveries)}</span>}
          {globalQueue.queued_deliveries != null && <span>待发送 {count(globalQueue.queued_deliveries)}</span>}
          {globalQueue.leased_deliveries != null && <span>发送中 {count(globalQueue.leased_deliveries)}</span>}
        </p>
      )}
      {status === "DEAD_LETTER" && !query.isPlaceholderData && !query.error && rows.some((row) => !row.is_latest) && (
        <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground tabular-nums">
          <span>本页失败 {count(rows.length)} 条</span>
          {!demoReadOnly && <span>可批量补发 {count(rows.filter(isBatchRedeliverableRow).length)} 条</span>}
          <span>旧批次 {count(rows.filter((row) => !row.is_latest).length)} 条</span>
        </p>
      )}

      <PageToolbar>
        <ToolbarSearch
          searchRef={searchRef}
          value={q}
          onChange={(v) => patchParams({ q: v || undefined })}
          placeholder="搜索单号、回调地址或错误码…"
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
        <Button
          type="button"
          variant={latestOnly ? "secondary" : "outline"}
          size="sm"
          className="h-8"
          aria-pressed={latestOnly}
          onClick={() => patchParams({ latest: latestOnly ? undefined : "1" })}
        >
          {latestOnly && <CheckIcon data-icon="inline-start" aria-hidden="true" />}
          仅看最新批次
        </Button>
        <ToolbarResetButton
          visible={dirty}
          onReset={() => {
            cancelPendingSearch();
            patchParams({
              latest: undefined,
              q: undefined,
              site: undefined,
              from: undefined,
              to: undefined,
            });
          }}
        />
      </PageToolbar>

      {query.isPlaceholderData && <p role="status" className="text-sm text-muted-foreground">正在筛选，暂时显示上次结果。</p>}
      {query.error && (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      )}

      {query.error && rows.length === 0 ? (
        <ErrorPaginationBar
          hasPrev={paging.hasPrev}
          pageNumber={paging.pageIndex}
          loading={query.isFetching}
          onPrev={() => {
            setSelected(new Set());
            paging.goPrev();
          }}
          onFirst={() => {
            setSelected(new Set());
            paging.reset();
          }}
        />
      ) : (
        <DataTable
          tableLabel="回调通知列表"
          rows={rows}
          className={cn(query.isPlaceholderData && "opacity-60")}
          columns={columns}
          getRowId={(r) => r.delivery_id}
          loading={query.isPending}
          selectedIds={!demoReadOnly && rows.some(canBatchProcess) ? selected : undefined}
          onSelectionChange={
            !demoReadOnly
              ? (next) => {
                  if (!query.isPlaceholderData) setSelected(next);
                }
              : undefined
          }
          isRowSelectable={(row) => !query.isPlaceholderData && canBatchProcess(row)}
          rowSelectionLabel={(row) =>
            `选择 ${row.order_summary?.merchant_order_no ?? shortId(row.event.order_id)}，${webhookEventLabel(row.event.event_type)}，${preciseDateTime(row.created_at)}`
          }
          activeRowId={activeId}
          isRowClickable={() => !query.isPlaceholderData}
          onRowClick={(r) => {
            if (query.isPlaceholderData) return;
            cancelPendingSearch();
            setActiveId(r.delivery_id);
          }}
          rowClassName="h-auto"
          cellClassName="h-auto py-2.5"
          sortBy={sortBy}
          sortOrder={sortOrder}
          onSortChange={handleSort}
          emptyTitle={filtered ? "没有匹配的回调通知" : "暂无回调通知"}
          emptyDescription={filtered ? "" : "请检查网站是否已启用通知，以及下单时是否传入回调地址。"}
          emptyAction={
            filtered ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  cancelPendingSearch();
                  patchParams({
                    latest: undefined,
                    status: undefined,
                    q: undefined,
                    site: undefined,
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
            hasNext: !query.isPlaceholderData && Boolean(nextCursor),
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
              row.target.format !== "NATIVE_JSON_V2"
                ? (WEBHOOK_FORMAT_LABEL[row.target.format] ?? row.target.format)
                : null;
            const http = row.last_http_status;
            const error = row.last_error_code && !(http && row.last_error_code === "http_status_not_ack")
              ? webhookErrorLabel(row.last_error_code)
              : null;
            const site = !siteId && (row.order_summary?.site_name ?? siteName(row.order_summary?.api_client_id));
            return (
              <div className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground tabular-nums">
                <div className="flex min-w-0 items-center justify-between gap-2">
                  <CompactId
                    value={row.order_summary?.merchant_order_no ?? row.event.order_id}
                    className="font-medium text-foreground"
                  />
                  <StatusDot
                    {...m}
                    className="shrink-0 text-xs"
                    pulse={row.status === "PENDING" || row.status === "LEASED"}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                  <span className="font-medium text-foreground">{webhookEventLabel(row.event.event_type)}</span>
                  {row.requested_by_type === "ADMIN" && <span>补发</span>}
                  {!row.is_latest && <span className="rounded bg-muted px-1">旧批次</span>}
                  {row.redelivery_blocked_reason === "payment_confirmation_revoked" && (
                    <span className="text-warning-foreground">收款确认已撤销</span>
                  )}
                  {formatLabel && <span>{formatLabel}</span>}
                  {site && <span title={site} className="min-w-0 truncate border-l pl-1.5">{site}</span>}
                </div>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span>尝试 {row.attempt_count} 次</span>
                  {http != null && (
                    <span className={cn("font-mono", http >= 400 ? "text-danger-foreground" : error && "text-warning-foreground")}>
                      HTTP {http}
                    </span>
                  )}
                  <span title={preciseDateTime(row.created_at)} className="ml-auto">
                    {compactDateTime(row.created_at)}
                  </span>
                </div>
                {error && (
                  <span className={cn("wrap-anywhere", row.status === "RETRY_WAIT" ? "text-warning-foreground" : "text-danger-foreground")}>
                    {error}
                  </span>
                )}
                {row.status === "RETRY_WAIT" && row.next_attempt_at && (
                  <span title={preciseDateTime(row.next_attempt_at)}>下次重试 {preciseDateTime(row.next_attempt_at)}</span>
                )}
              </div>
            );
          }}
        />
      )}

      {!demoReadOnly && (
        <SelectionBar
          count={query.isPlaceholderData ? 0 : selectedRows.length}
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
                ? "请选择最新且等待重试的批次。已撤销的收款通知不能重试。"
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
                ? "请选择可补发的失败通知。已送达的通知请在详情中单独补发。"
                : undefined
            }
            onClick={() => setBatchRedeliverOpen(true)}
          >
            <SendIcon data-icon="inline-start" aria-hidden="true" />
            {redeliverableIds.length > 0 && redeliverableIds.length < selectedRows.length
              ? `补发通知 (${redeliverableIds.length})`
              : "补发通知"}
          </Button>
        </SelectionBar>
      )}

      <ConfirmDialog
        open={batchRedeliverOpen && !query.isPlaceholderData}
        onOpenChange={setBatchRedeliverOpen}
        title={`批量补发通知（${redeliverableIds.length} 条）`}
        description={
          redeliverableIds.length === 0
            ? "所选通知均无法补发，请重新选择。"
            : "每条失败通知将新建一个批次。已撤销的收款通知会跳过，请确认商户不会重复处理。"
        }
        summary={batchRedeliverOpen && redeliverableRows.length > 0 && (
          <ul className="divide-y">
            {redeliverableRows.map((row) => (
              <li key={row.delivery_id} className="py-1.5 first:pt-0 last:pb-0">
                {row.order_summary?.site_name ?? siteName(row.order_summary?.api_client_id)}
                {" · "}{webhookEventLabel(row.event.event_type)}
                <div className="font-mono text-xs">{row.order_summary?.merchant_order_no ?? row.event.order_id}</div>
              </li>
            ))}
          </ul>
        )}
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
        title={activeRow ? webhookEventLabel(activeRow.event.event_type) : "通知详情"}
        description={activeRow?.order_summary?.merchant_order_no ?? shortId(activeId)}
        position={
          !query.isPlaceholderData && activeIndex >= 0
            ? { current: activeIndex + 1, total: rows.length }
            : null
        }
        fullPageTo={
          activeId ? scopedPath(`/notifications/${encodeURIComponent(activeId)}`, siteId) : undefined
        }
        scrollResetKey={activeId}
        hasPrev={!query.isPlaceholderData && activeIndex > 0}
        hasNext={!query.isPlaceholderData && activeIndex >= 0 && activeIndex < rows.length - 1}
        onPrev={() =>
          !query.isPlaceholderData &&
          activeIndex > 0 &&
          setActiveId(rows[activeIndex - 1]!.delivery_id)
        }
        onNext={() =>
          !query.isPlaceholderData &&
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
          />
        )}
      </DetailSheet>
    </PageShell>
  );
}
