import { ListLayout, ListToolbarPart } from "@/components/list-layout";
import { useWorkspace } from "@/workspace";
import { useQuery } from '@/lib/workspace-query';
import { SiteIdentity } from "@/components/site-identity";
import { RefreshButton } from "@/components/refresh-button";
import { CreatedDateFilter } from "@/components/created-date-filter";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { money } from "@/lib/format";
import { useListQuery, DELIVERY_SORT_FIELDS } from "@/lib/list-query";
import { ListQueryToolbar } from "@/components/list-query-toolbar";
import { ListActionsMenu } from "@/components/list-actions-menu";
import { ListColumnsProvider } from "@/components/list-columns";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { BusinessTable, type BusinessColumn } from "@/components/business-table";
import {
  ListDateTime,
  ListIdentity,
  ListMeta,
  ListSummary,
  ListSummaryField,
} from "@/components/list-primitives";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { RefreshCw, RotateCcw, Send, Settings2 } from "lucide-react";
import { useSearchParams } from "react-router";
import { Link } from "@/navigation";
import type { WebhookDeliveryStatus, WebhookDeliverySummary } from "@/api/client";
import { useCursor } from "@/lib/cursor";
import { notificationErrorName } from "@/lib/detail-summary";
import { label } from "@/lib/labels";
import { StatusBadge } from "@/components/business-status";
import { QueryView } from "@/components/request-state";
import { notificationStatus, notificationsQuery } from "@/api/workspace-queries";
import { CursorPagination } from "@/components/cursor-pagination";
import { OverlayRecordList } from "@/components/overlay-record-list";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Spinner } from "@/components/ui/spinner";
import {
  summaryBatchKind,
  summaryDeliveryState,
  useBatchNotificationActions,
  useQuickRetryDelivery,
  useSummaryRedelivery,
} from "@/components/detail/NotificationEvidence";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/admin-empty";
const statuses = [
  { value: "", label: "全部状态" },
  { value: "PENDING", label: "待发送" },
  { value: "LEASED", label: "发送中" },
  { value: "RETRY_WAIT", label: "等待重试" },
  { value: "ACKNOWLEDGED", label: "通知已确认" },
  { value: "DEAD_LETTER", label: "已停止重试" },
] as const;
export default function Notifications() {
  const [search, setSearch] = useSearchParams();
  const status = notificationStatus(search) ?? "";
  function changeStatus(value: string | null) {
    const normalized = value ?? "";
    if (normalized === status) return;
    const next = new URLSearchParams(search);
    if (normalized) next.set("status", normalized);
    else next.delete("status");
    next.delete("cursor");
    next.delete("page");
    setSearch(next, { replace: true });
  }
  const shortcuts = (
    <ToggleGroup
      variant="outline"
      value={[status || "ALL"]}
      onValueChange={(values) => changeStatus(values[0] === "ALL" ? null : values[0] ?? null)}
      aria-label="通知快捷筛选"
      className="max-w-full flex-wrap"
      data-notification-shortcuts
    >
      <ToggleGroupItem value="ALL">全部</ToggleGroupItem>
      <ToggleGroupItem value="RETRY_WAIT">等待重试</ToggleGroupItem>
      <ToggleGroupItem value="DEAD_LETTER">已停止重试</ToggleGroupItem>
    </ToggleGroup>
  );
  return (
    <DeliveryPage
      status={status || undefined}
      mobileLeading={shortcuts}
      filters={
        <Select
          items={statuses}
          value={status}
          onValueChange={changeStatus}
        >
          <SelectTrigger aria-label="通知状态筛选">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {statuses.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      }
    />
  );
}
function DeliveryPage({
  status,
  filters,
  mobileLeading,
}: {
  status: WebhookDeliveryStatus | undefined;
  filters: ReactNode;
  mobileLeading: ReactNode;
}) {
  const { clientId } = useWorkspace();
  const pagination = useCursor();
  const listQuery = useListQuery(
    DELIVERY_SORT_FIELDS,
    "created_at",
    "desc",
    true,
  );
  const deliveries = useQuery({
    ...notificationsQuery(clientId, listQuery, pagination.cursor, status),
    refetchInterval: query => {
      const items = query.state.data?.data ?? [];
      return items.some(item => item.status === "LEASED") ? 1_500 : false;
    },
  });
  const quickRetry = useQuickRetryDelivery();
  const summaryRedelivery = useSummaryRedelivery();
  const [selectedMap, setSelectedMap] = useState<Map<string, WebhookDeliverySummary>>(() => new Map());
  const batchActions = useBatchNotificationActions(() => setSelectedMap(new Map()));
  const pageItems = deliveries.data?.data ?? [];
  const selectableItems = useMemo(
    () => pageItems.filter((item) => summaryBatchKind(item) !== null),
    [pageItems],
  );
  const filterKey = JSON.stringify([
    clientId,
    status ?? "",
    pagination.pageKey,
    listQuery.query.q ?? "",
    listQuery.query.sortBy ?? "",
    listQuery.query.sortOrder ?? "",
    listQuery.query.createdFrom ?? "",
    listQuery.query.createdTo ?? "",
  ]);
  useEffect(() => {
    setSelectedMap(new Map());
  }, [filterKey]);
  useEffect(() => {
    if (!deliveries.data) return;
    const valid = new Map(selectableItems.map((item) => [item.delivery_id, item] as const));
    setSelectedMap((current) => {
      if (current.size === 0) return current;
      let changed = false;
      const next = new Map<string, WebhookDeliverySummary>();
      for (const [id, previous] of current) {
        const latest = valid.get(id);
        if (!latest) {
          changed = true;
          continue;
        }
        if (latest !== previous) changed = true;
        next.set(id, latest);
      }
      return changed ? next : current;
    });
  }, [deliveries.data, selectableItems]);

  const selectedItems = useMemo(() => [...selectedMap.values()], [selectedMap]);
  const selectedIds = useMemo(() => new Set(selectedMap.keys()), [selectedMap]);
  const retryTargets = useMemo(
    () => selectedItems.filter((item) => summaryBatchKind(item) === "retry"),
    [selectedItems],
  );
  const redeliverTargets = useMemo(
    () => selectedItems.filter((item) => summaryBatchKind(item) === "redeliver"),
    [selectedItems],
  );
  const selectedOnPage = selectableItems.filter((item) => selectedIds.has(item.delivery_id)).length;
  const allPageSelected = selectableItems.length > 0 && selectedOnPage === selectableItems.length;
  const somePageSelected = selectedOnPage > 0 && selectedOnPage < selectableItems.length;

  function toggleItem(item: WebhookDeliverySummary, checked: boolean) {
    if (summaryBatchKind(item) === null) return;
    setSelectedMap((current) => {
      const next = new Map(current);
      if (checked) next.set(item.delivery_id, item);
      else next.delete(item.delivery_id);
      return next;
    });
  }

  function toggleAllOnPage(checked: boolean) {
    setSelectedMap(() => {
      const next = new Map<string, WebhookDeliverySummary>();
      if (checked) {
        for (const item of selectableItems) {
          next.set(item.delivery_id, item);
        }
      }
      return next;
    });
  }

  function renderRowAction(delivery: WebhookDeliverySummary) {
    const state = summaryDeliveryState(delivery);
    const targetLabel = delivery.order_summary?.product_name ?? label(delivery.event.event_type);
    if (state.retryable) {
      const pending = quickRetry.isPending(delivery.delivery_id);
      return (
        <div data-row-action>
          <Button
            type="button"
            size="xs"
            variant="outline"
            aria-label={(pending ? "正在重试：" : "立即重试：") + targetLabel}
            disabled={pending}
            onClick={() => quickRetry.run(delivery.delivery_id, delivery.event.order_id)}
          >
            {pending && <Spinner aria-hidden="true" data-icon="inline-start" />}
            {pending ? "正在重试…" : "立即重试"}
          </Button>
        </div>
      );
    }
    if (state.resendable && delivery.status === "DEAD_LETTER") {
      const sent = summaryRedelivery.isSent(delivery.delivery_id);
      return (
        <div data-row-action>
          <Button
            type="button"
            size="xs"
            variant="outline"
            aria-label={"重新发送：" + targetLabel}
            disabled={sent}
            onClick={(event) => summaryRedelivery.open(delivery, event.currentTarget)}
          >
            重新发送
          </Button>
        </div>
      );
    }
    return null;
  }
  const columns: BusinessColumn<WebhookDeliverySummary>[] = [
    {
      id: "select",
      label: "选择",
      hideable: false,
      menuHidden: true,
      align: "center",
      layout: "select",
      summaryDefault: false,
      header: () => (
        <div className="flex items-center justify-center" data-row-action>
          <Checkbox
            aria-label="全选当前页可操作通知"
            checked={allPageSelected}
            indeterminate={somePageSelected}
            disabled={batchActions.busy || selectableItems.length === 0}
            onCheckedChange={(value) => toggleAllOnPage(Boolean(value))}
          />
        </div>
      ),
      cell: (delivery) => {
        const selectable = summaryBatchKind(delivery) !== null;
        const targetLabel = delivery.order_summary?.product_name ?? label(delivery.event.event_type);
        return (
          <div className="flex items-center justify-center" data-row-action>
            <Checkbox
              aria-label={"选择通知：" + targetLabel}
              checked={selectedIds.has(delivery.delivery_id)}
              disabled={batchActions.busy || !selectable}
              onCheckedChange={(value) => toggleItem(delivery, Boolean(value))}
            />
          </div>
        );
      },
    },
    {
      id: "identity",
      label: "商品 / 通知",
      hideable: false,
      layout: "identity",
      summaryDefault: true,
      cell: (delivery, context) => (
        <ListIdentity
          meta={
            <ListMeta>
              {delivery.order_summary && context.showInSummary("order") && <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1">
                <span>商户订单号：</span>
                <Link className="list-secondary-link list-code" title={delivery.order_summary.merchant_order_no} to={"/orders/" + delivery.event.order_id}>{delivery.order_summary.merchant_order_no}</Link>
              </span>}
              {delivery.order_summary && (
                <span className="whitespace-nowrap tabular-nums">
                  应付 {money(delivery.order_summary.payable_amount_cents)}
                </span>
              )}
              {!clientId && (
                <SiteIdentity
                  clientId={delivery.order_summary?.api_client_id}
                  name={delivery.order_summary?.site_name}
                />
              )}
            </ListMeta>
          }
          description={<>
            <ListMeta><span>通知类型：{label(delivery.event.event_type)}</span></ListMeta>
            {(context.showInSummary("created_at") || context.showInSummary("attempt_count")) && <ListMeta>
              {context.showInSummary("created_at") && <ListDateTime value={delivery.created_at} inline />}
              {context.showInSummary("attempt_count") && <span>已尝试 {delivery.attempt_count} 次</span>}
            </ListMeta>}
          </>}
        >
          <Link
            data-row-link
            className="list-primary-link"
            title={delivery.order_summary?.product_name ?? label(delivery.event.event_type)}
            to={"/notifications/" + delivery.delivery_id}
          >
            {delivery.order_summary?.product_name ?? label(delivery.event.event_type)}
          </Link>
        </ListIdentity>
      ),
    },
    {
      id: "order",
      label: "商户订单号",
      layout: "text",
      summaryDefault: true,
      defaultVisible: false,
      responsive: { minWidthRem: 75, basis: "container" },
      cell: (delivery) => (
        <Link
          className="list-secondary-link list-code"
          to={"/orders/" + delivery.event.order_id}
        >
          {delivery.order_summary?.merchant_order_no ?? "查看订单"}
        </Link>
      ),
    },
    {
      id: "status",
      label: "通知状态",
      align: "center",
      layout: "status",
      summaryDefault: true,
      cell: (delivery, context) => {
        const state = summaryDeliveryState(delivery);
        return (
          <div className="business-cell-stack flex flex-col items-start gap-1.5">
            <StatusBadge
              value={state.terminated ? "REVERSED" : delivery.status}
              label={state.terminated ? "已终止" : undefined}
            />
            {!state.isLatest && (
              <span className="text-xs text-muted-foreground">已有新发送</span>
            )}
            {context.isSummary && (state.terminated || delivery.last_error_code) && (
              <span className="text-xs text-muted-foreground">
                {state.terminated ? "原付款确认已撤销，已停止发送" : notificationErrorName(delivery.last_error_code!)}
              </span>
            )}
            {state.nextAttemptAt && context.showInSummary("next_attempt_at") && (
              <ListMeta>
                <span>下次 <ListDateTime value={state.nextAttemptAt} inline /></span>
              </ListMeta>
            )}
            {!context.isSummary && renderRowAction(delivery)}
          </div>
        );
      },
    },
    {
      id: "attempt_count",
      sortBy: "attempt_count",
      label: "尝试次数",
      align: "center",
      layout: "number",
      summaryDefault: true,
      responsive: { minWidthRem: 40, basis: "container" },
      cell: (delivery) => <span className="tabular-nums">{delivery.attempt_count}</span>,
    },
    {
      id: "created_at",
      sortBy: "created_at",
      label: "创建时间",
      align: "center",
      layout: "datetime",
      summaryDefault: true,
      responsive: { minWidthRem: 68, basis: "container" },
      cell: (delivery) => <ListDateTime value={delivery.created_at} />,
    },
    {
      id: "next_attempt_at",
      sortBy: "next_attempt_at",
      label: "下次发送",
      align: "center",
      layout: "datetime",
      summaryDefault: true,
      responsive: { minWidthRem: 56, basis: "container" },
      cell: (delivery) => <ListDateTime value={summaryDeliveryState(delivery).nextAttemptAt} />,
    },
  ];
  const identityIndex = columns.findIndex((column) => column.id === "identity");
  const identityColumn = columns[identityIndex]!;
  if (!clientId) columns.splice(identityIndex + 1, 0, { id: "site", label: "网站", layout: "text", summaryDefault: false,
    responsive: { minWidthRem: 48, basis: "container" },
    cell: delivery => <SiteIdentity clientId={delivery.order_summary?.api_client_id} name={delivery.order_summary?.site_name} /> });
  columns.splice(identityIndex + 1, 0,
    { id: "event_type", label: "通知类型", layout: "text", hideable: false, summaryDefault: true, cell: delivery => label(delivery.event.event_type) },
  );
  columns.push(
    { id: "payable_amount_cents", label: "应付金额", layout: "amount", defaultVisible: false, summaryDefault: true, cell: delivery => delivery.order_summary ? money(delivery.order_summary.payable_amount_cents) : "未记录" },
  );
  return (
    <ListColumnsProvider>
    <ListLayout
      className="w-full"
      data-business-list="notifications"
    >
      <ListToolbarPart>
      <ListQueryToolbar
        control={listQuery}
        label="通知关键词搜索"
        mobileLeading={mobileLeading}
        desktopFilters={filters}
        desktopFilterContent={<CreatedDateFilter control={listQuery} />}
        mobileFilterContent={draft => <CreatedDateFilter control={draft} />}
        mobileFilterSummary={listQuery.query.createdFrom || listQuery.query.createdTo ? ["创建日期：" + (listQuery.query.createdFrom ?? "不限") + " 至 " + (listQuery.query.createdTo ?? "不限")] : []}
        mobileFilterReset={{ created_from: null, created_to: null }}
        desktopActions={
          <>
            <Link
              to={clientId ? "/sites/" + encodeURIComponent(clientId) + "/settings/integration" : "/sites"}
              className={buttonVariants({ variant: "outline" })}
            >
              通知设置
            </Link>
            <RefreshButton disabled={deliveries.isFetching} onClick={() => {
                void deliveries.refetch();
              }} busy={deliveries.isFetching} />
          </>
        }
        filters={[
          {
            key: "status",
            label: "通知状态",
            value: status ?? "",
            options: statuses,
          },
        ]}
        mobileActions={
          <ListActionsMenu label="更多通知操作">
            {() => (
              <>
                <DropdownMenuItem
                  render={<Link to={clientId ? "/sites/" + encodeURIComponent(clientId) + "/settings/integration" : "/sites"} />}
                >
                  <Settings2 />
                  通知设置
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={deliveries.isFetching}
                  onClick={() => {
                    void deliveries.refetch();
                  }}
                >
                  <RefreshCw />
                  刷新
                </DropdownMenuItem>
              </>
            )}
          </ListActionsMenu>
        }
        sorts={[
          { value: "created_at", label: "创建时间" },
          { value: "attempt_count", label: "尝试次数" },
          { value: "next_attempt_at", label: "下次发送时间" },
        ]}
      />
      </ListToolbarPart>
      {selectedItems.length > 0 && (
        <div
          role="region"
          aria-label="已选通知操作"
          data-notifications-selection-bar
          className="work-items-selection-bar"
        >
          <span className="text-sm font-medium text-foreground">
            已选 {selectedItems.length} 条通知
            {retryTargets.length > 0 && redeliverTargets.length > 0
              ? `（等待重试 ${retryTargets.length} 条，已停止重试 ${redeliverTargets.length} 条）`
              : ""}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {retryTargets.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="default"
                disabled={batchActions.busy}
                onClick={(event) => batchActions.openBatchRetry(retryTargets, event.currentTarget)}
              >
                <RotateCcw aria-hidden="true" data-icon="inline-start" />
                批量立即重试（{retryTargets.length}）
              </Button>
            )}
            {redeliverTargets.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant={retryTargets.length > 0 ? "outline" : "default"}
                disabled={batchActions.busy}
                onClick={(event) => batchActions.openBatchRedeliver(redeliverTargets, event.currentTarget)}
              >
                <Send aria-hidden="true" data-icon="inline-start" />
                批量重新发送（{redeliverTargets.length}）
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={batchActions.busy}
              onClick={() => setSelectedMap(new Map())}
            >
              取消选择
            </Button>
          </div>
        </div>
      )}
      <OverlayRecordList
        items={(deliveries.data?.data ?? []).map((delivery) => "/notifications/" + delivery.delivery_id)}
        hasPrevious={pagination.canStepPrevious}
        hasNext={!!deliveries.data?.page.next_cursor}
        pending={deliveries.isPending || deliveries.isPlaceholderData}
        failed={!deliveries.isPending && deliveries.data === undefined && !!deliveries.error}
        pageKey={pagination.pageKey}
        onPreviousPage={pagination.replacePrevious}
        onNextPage={() => pagination.replaceNext(deliveries.data?.page.next_cursor)}
      >
      <QueryView query={deliveries}>
        {(page) => (
          <>
            <div className="min-w-0" aria-busy={deliveries.isFetching || deliveries.isPlaceholderData}>
              {page.data.length ? (
                <BusinessTable
                  id="notifications"
                  aria-label="通知列表"
                  items={page.data}
                  rowId={(item) => item.delivery_id}
                  control={listQuery}
                  columns={columns}
                  renderSummary={(delivery, context) => {
                    const state = summaryDeliveryState(delivery);
                    const selectable = summaryBatchKind(delivery) !== null;
                    const targetLabel = delivery.order_summary?.product_name ?? label(delivery.event.event_type);
                    return (
                    <ListSummary
                      layout="activity"
                      identity={
                        <div className="flex min-w-0 items-start gap-2.5">
                          <div className="pt-0.5" data-row-action>
                            <Checkbox
                              aria-label={"选择通知：" + targetLabel}
                              checked={selectedIds.has(delivery.delivery_id)}
                              disabled={batchActions.busy || !selectable}
                              onCheckedChange={(value) => toggleItem(delivery, Boolean(value))}
                            />
                          </div>
                          <div className="min-w-0 flex-1">{identityColumn.cell(delivery, context)}</div>
                        </div>
                      }
                      aside={<div data-summary-status><StatusBadge value={state.terminated ? "REVERSED" : delivery.status} label={state.terminated ? "已终止" : undefined} /></div>}
                      context={<div className="activity-summary-context">
                        {!clientId && <SiteIdentity clientId={delivery.order_summary?.api_client_id} name={delivery.order_summary?.site_name} />}
                        <span>通知类型：<span>{label(delivery.event.event_type)}</span></span>
                        {!state.isLatest && <span>已有新发送</span>}
                      </div>}
                      message={
                        state.terminated
                          ? "原付款确认已撤销，已停止发送"
                          : delivery.last_error_code
                            ? notificationErrorName(delivery.last_error_code)
                            : undefined
                      }
                      actions={renderRowAction(delivery)}
                      details={columns.filter((column) =>
                        column.id !== "select" &&
                        context.isColumnVisible(column.id) && !context.isSummaryPrimary(column.id),
                      ).map((column) => (
                        <ListSummaryField key={column.id} label={column.label}>
                          {column.id === "next_attempt_at" ? <ListDateTime value={state.nextAttemptAt} inline /> : column.cell(delivery, context)}
                        </ListSummaryField>
                      ))}
                    >
                      {columns.filter((column) =>
                        !["select", "identity", "status", "event_type"].includes(column.id) &&
                        (column.id !== "next_attempt_at" || !!state.nextAttemptAt) && context.isSummaryPrimary(column.id),
                      ).map((column) => (
                        <ListSummaryField
                          key={column.id}
                          label={column.id === "next_attempt_at" ? (delivery.status === "RETRY_WAIT" ? "下次重试" : "计划发送") : column.label}
                          visibleLabel
                          fullWidth={column.id === "order" || column.id === "created_at"}
                        >
                          {column.id === "next_attempt_at"
                            ? <ListDateTime value={state.nextAttemptAt} inline />
                            : column.id === "created_at"
                              ? <ListDateTime value={delivery.created_at} inline />
                              : column.cell(delivery, context)}
                        </ListSummaryField>
                      ))}
                    </ListSummary>
                    );
                  }}
                />
              ) : (
                <Empty kind="filtered">
                  <EmptyHeader>
                    <EmptyTitle role="heading" aria-level={2}>
                      暂无符合条件的通知
                    </EmptyTitle>
                  </EmptyHeader>
                </Empty>
              )}
            </div>
            <CursorPagination
              previousLabel={pagination.previousLabel}
              page={pagination.page}
              count={page.data.length}
              hasNext={!!page.page.next_cursor}
              pending={deliveries.isFetching || deliveries.isPlaceholderData}
              onPrevious={pagination.previous}
              onNext={() => pagination.next(page.page.next_cursor)}
            />
          </>
        )}
      </QueryView>
      </OverlayRecordList>
      {summaryRedelivery.dialog}
      {batchActions.dialogs}
    </ListLayout>
    </ListColumnsProvider>
  );
}
