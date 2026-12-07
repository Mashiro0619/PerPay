import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router";
import { AlertCircleIcon, DownloadIcon, Trash2Icon } from "lucide-react";
import { cn } from "cn";
import { queryClient } from "@/api/client";
import {
  deleteHistoryArchive,
  downloadHistoryArchive,
  getArchivedOrder,
  getHistoryArchive,
  historyArchiveKey,
  historyArchivesKey,
  type ArchiveOrderSummary,
  type HistoryArchiveRecord,
} from "@/api/history-archives";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyText } from "@/components/copy-text";
import { DataTable, type ColumnDef } from "@/components/data-table";
import { DetailPageHeader, MetaRow, SectionBlock } from "@/components/detail-layout";
import { DetailSheet } from "@/components/detail-sheet";
import { Disclosure } from "@/components/disclosure";
import { ErrorState } from "@/components/error-state";
import { JsonDialog } from "@/components/json-dialog";
import { PageShell } from "@/components/page-header";
import { StatusPill } from "@/components/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { useAuth } from "@/context/auth";
import { triggerBlobDownload } from "@/lib/download";
import { count, dateTime, money, preciseDateTime, shortId, signedMoneyDelta } from "@/lib/format";
import { formatBytes, PAYMENT_STATUS_META } from "@/lib/labels";

function archivedPaymentMeta(status: ArchiveOrderSummary["payment_status"]) {
  if (status === "UNPAID") {
    return { label: "未付款", tone: "muted" as const };
  }
  return PAYMENT_STATUS_META[status] ?? { label: status, tone: "muted" as const };
}

/**
 * Clean human-oriented historical archive viewer:
 * displays archived orders and read-only snapshots without exposing a raw SQLite table browser.
 */
export function ArchiveDetailPage() {
  const { archiveId = "" } = useParams();
  const navigate = useNavigate();
  const { demoReadOnly, restoreHold } = useAuth();

  const [cursorState, setCursorState] = useState<{ owner: string; stack: string[] }>({
    owner: archiveId,
    stack: [],
  });
  const orderCursors = cursorState.owner === archiveId ? cursorState.stack : [];
  const setOrderCursors = (updater: string[] | ((prev: string[]) => string[])) => {
    setCursorState((prev) => {
      const base = prev.owner === archiveId ? prev.stack : [];
      const next = typeof updater === "function" ? updater(base) : updater;
      return { owner: archiveId, stack: next };
    });
  };
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [jsonRecord, setJsonRecord] = useState<HistoryArchiveRecord | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setSelectedOrderId(null);
    setJsonRecord(null);
    setDeleteOpen(false);
  }, [archiveId]);

  const ordersQuery = useQuery({
    queryKey: [...historyArchiveKey(archiveId), "orders", orderCursors.at(-1) ?? null],
    enabled: Boolean(archiveId),
    queryFn: ({ signal }) => getHistoryArchive(archiveId, orderCursors.at(-1) ?? null, signal),
  });

  const orderDetailQuery = useQuery({
    queryKey: [...historyArchiveKey(archiveId), "order", selectedOrderId],
    enabled: Boolean(archiveId && selectedOrderId),
    queryFn: ({ signal }) => getArchivedOrder(archiveId, selectedOrderId!, signal),
  });

  const archive = ordersQuery.data?.archive;

  const handleDownload = async () => {
    setDownloading(true);
    try {
      const controller = new AbortController();
      const blob = await downloadHistoryArchive(archiveId, controller.signal);
      triggerBlobDownload(blob, `perpay-archive-${archiveId.slice(0, 8)}.sqlite3`);
      toast.add({ title: "归档文件下载已开始", type: "success" });
    } catch (err) {
      toast.add({
        title: "下载失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setDownloading(false);
    }
  };

  const handleDelete = async () => {
    if (!archive) return;
    setDeleting(true);
    try {
      const controller = new AbortController();
      await deleteHistoryArchive(archive, controller.signal);
      await queryClient.invalidateQueries({ queryKey: historyArchivesKey });
      toast.add({ title: "归档已删除", type: "success" });
      void navigate("/system?tab=archives", { replace: true });
    } catch (err) {
      toast.add({
        title: "删除失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setDeleting(false);
    }
  };

  const orderCols = useMemo<ColumnDef<ArchiveOrderSummary>[]>(
    () => [
      {
        id: "order",
        header: "商品与商户单号",
        cell: (r) => (
          <div className="flex max-w-[340px] min-w-0 flex-col gap-0.5">
            <span className="truncate text-sm font-medium text-foreground">
              {r.product_name}
            </span>
            <span className="truncate text-xs text-muted-foreground">
              <span className="font-mono">{r.merchant_order_no}</span> · {r.site_name}
            </span>
          </div>
        ),
      },
      {
        id: "status",
        header: "状态",
        className: "w-[104px]",
        cell: (r) => <StatusPill spec={archivedPaymentMeta(r.payment_status)} size="xs" />,
      },
      {
        id: "amount",
        header: "应付 / 实收",
        align: "right",
        className: "w-[160px]",
        cell: (r) => (
          <span className="text-xs tabular-nums">
            <span className="font-semibold text-foreground">{money(r.payable_amount_cents)}</span>
            <span className="mx-1 text-muted-foreground">/</span>
            <span className="text-muted-foreground">{money(r.received_amount_cents)}</span>
          </span>
        ),
      },
      {
        id: "created_at",
        header: "创建时间",
        align: "right",
        className: "w-[144px]",
        cell: (r) => (
          <span className="text-xs text-muted-foreground tabular-nums">
            {dateTime(r.created_at)}
          </span>
        ),
      },
    ],
    [],
  );

  const archiveOrders = ordersQuery.data?.orders ?? [];
  const selectedOrderIndex = selectedOrderId
    ? archiveOrders.findIndex((o) => o.order_id === selectedOrderId)
    : -1;

  return (
    <PageShell width="xl">
      <DetailPageHeader
        backTo="/system?tab=archives"
        backLabel="返回历史归档"
        title={`历史归档 ${shortId(archiveId)}`}
        badge={
          archive ? (
            <StatusPill
              label={archive.status === "AVAILABLE" ? "可用" : "已删除"}
              tone={archive.status === "AVAILABLE" ? "success" : "muted"}
            />
          ) : undefined
        }
        subtitle={
          archive ? (
            <span className="text-xs tabular-nums">创建于 {preciseDateTime(archive.created_at)}</span>
          ) : undefined
        }
        actions={
          archive && archive.status === "AVAILABLE" ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={downloading}
                onClick={() => void handleDownload()}
              >
                {downloading ? (
                  <Spinner data-icon="inline-start" aria-hidden="true" />
                ) : (
                  <DownloadIcon data-icon="inline-start" aria-hidden="true" />
                )}
                下载文件
              </Button>
              {!demoReadOnly && !restoreHold && (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  onClick={() => setDeleteOpen(true)}
                >
                  <Trash2Icon data-icon="inline-start" aria-hidden="true" />
                  删除归档
                </Button>
              )}
            </>
          ) : undefined
        }
      />

      {ordersQuery.isPending && !archive && (
        <div className="grid grid-cols-2 gap-4 @4xl/main:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={`ask-${i}`} className="h-24 w-full rounded-lg" />
          ))}
        </div>
      )}

      {archive && archive.status !== "AVAILABLE" && (
        <Alert>
          <AlertCircleIcon aria-hidden="true" />
          <AlertTitle>归档文件已删除</AlertTitle>
          <AlertDescription>
            该历史归档的本地 SQLite 文件已被移除，仅保留元信息摘要，无法下载或浏览明细。
          </AlertDescription>
        </Alert>
      )}

      {archive && (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-4 @4xl/main:grid-cols-4">
            <Card className="bg-card shadow-xs">
              <CardHeader>
                <CardDescription>数据截止</CardDescription>
                <CardTitle className="text-lg font-semibold whitespace-nowrap tabular-nums sm:text-2xl">
                  {dateTime(archive.before).slice(0, 10)}
                </CardTitle>
              </CardHeader>
            </Card>
            <Card className="bg-card shadow-xs">
              <CardHeader>
                <CardDescription>归档订单</CardDescription>
                <CardTitle className="text-lg font-semibold whitespace-nowrap tabular-nums sm:text-2xl">
                  {count(archive.order_count)}
                </CardTitle>
              </CardHeader>
            </Card>
            <Card className="bg-card shadow-xs">
              <CardHeader>
                <CardDescription>归档流水</CardDescription>
                <CardTitle className="text-lg font-semibold whitespace-nowrap tabular-nums sm:text-2xl">
                  {count(archive.ledger_count)}
                </CardTitle>
              </CardHeader>
            </Card>
            <Card className="bg-card shadow-xs">
              <CardHeader>
                <CardDescription>文件大小</CardDescription>
                <CardTitle className="text-lg font-semibold whitespace-nowrap tabular-nums sm:text-2xl">
                  {formatBytes(archive.size_bytes)}
                </CardTitle>
              </CardHeader>
            </Card>
          </div>
          {archive.sha256 && (
            <Disclosure label="文件校验信息（SHA-256）">
              <div className="rounded-lg border bg-card px-4 py-2.5">
                <MetaRow
                  label="SHA-256"
                  value={<CopyText subtle value={archive.sha256} truncate />}
                />
              </div>
            </Disclosure>
          )}
        </div>
      )}

      <SectionBlock title="归档订单">
        {ordersQuery.error && (
          <ErrorState error={ordersQuery.error} onRetry={() => void ordersQuery.refetch()} />
        )}
        {(!ordersQuery.error || archiveOrders.length > 0) && (
          <DataTable
            tableLabel="归档订单列表"
            rows={archiveOrders}
            columns={orderCols}
            getRowId={(r) => r.order_id}
            loading={ordersQuery.isPending}
            activeRowId={selectedOrderId}
            onRowClick={(r) => setSelectedOrderId(r.order_id)}
            rowClassName="h-auto"
            cellClassName="h-auto py-2.5"
            emptyTitle="此归档不包含订单"
            emptyDescription="需要查阅完整流水记录时可下载归档文件到本地查看。"
            pagination={{
              hasPrev: orderCursors.length > 0,
              hasNext: Boolean(ordersQuery.data?.next_cursor),
              pageNumber: orderCursors.length + 1,
              loading: ordersQuery.isFetching,
              onFirst: () => setOrderCursors([]),
              onPrev: () => setOrderCursors((c) => c.slice(0, -1)),
              onNext: () => {
                const nc = ordersQuery.data?.next_cursor;
                if (nc) setOrderCursors((c) => [...c, nc]);
              },
            }}
            renderMobileCard={(r) => {
              const st = archivedPaymentMeta(r.payment_status);
              return (
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium">{r.product_name}</span>
                    <span className="shrink-0 text-sm font-semibold tabular-nums">
                      {money(r.payable_amount_cents)}
                    </span>
                  </div>
                  <span className="truncate text-xs text-muted-foreground">
                    <span className="font-mono">{r.merchant_order_no}</span> · {r.site_name}
                  </span>
                  <div className="flex items-center justify-between gap-2 pt-0.5 text-xs">
                    <StatusPill spec={st} size="xs" />
                    <span className="text-muted-foreground tabular-nums">
                      {dateTime(r.created_at)}
                    </span>
                  </div>
                </div>
              );
            }}
          />
        )}
      </SectionBlock>

      <DetailSheet
        open={selectedOrderId !== null}
        onOpenChange={(o) => !o && setSelectedOrderId(null)}
        scrollResetKey={selectedOrderId}
        title={orderDetailQuery.data?.order.product_name ?? shortId(selectedOrderId)}
        description="只读归档快照"
        hasPrev={selectedOrderIndex > 0}
        hasNext={selectedOrderIndex >= 0 && selectedOrderIndex < archiveOrders.length - 1}
        onPrev={() => {
          if (selectedOrderIndex > 0) {
            setSelectedOrderId(archiveOrders[selectedOrderIndex - 1]!.order_id);
          }
        }}
        onNext={() => {
          if (selectedOrderIndex >= 0 && selectedOrderIndex < archiveOrders.length - 1) {
            setSelectedOrderId(archiveOrders[selectedOrderIndex + 1]!.order_id);
          }
        }}
      >
        {orderDetailQuery.isPending ? (
          <Skeleton className="h-44 w-full rounded-xl" />
        ) : orderDetailQuery.error || !orderDetailQuery.data ? (
          <ErrorState
            error={orderDetailQuery.error}
            onRetry={() => void orderDetailQuery.refetch()}
          />
        ) : (
          <div className="flex flex-col gap-5">
            <div className="flex flex-col gap-1.5 border-b border-border/75 pb-4">
              <div className="flex items-center gap-2">
                <span className="text-2xl font-semibold tracking-tight tabular-nums">
                  {money(orderDetailQuery.data.order.payable_amount_cents)}
                </span>
                <StatusPill
                  spec={archivedPaymentMeta(orderDetailQuery.data.order.payment_status)}
                  size="xs"
                />
              </div>
            </div>

            <div className="rounded-lg border bg-card px-4 py-3">
              <MetaRow
                label="商户单号"
                value={
                  <CopyText
                    subtle
                    value={orderDetailQuery.data.order.merchant_order_no}
                    label="商户单号"
                  />
                }
              />
              <MetaRow
                label="系统订单号"
                value={
                  <CopyText
                    subtle
                    value={orderDetailQuery.data.order.order_id}
                    label="系统订单号"
                    truncate
                  />
                }
              />
              <MetaRow label="所属网站" value={orderDetailQuery.data.order.site_name} />
              <MetaRow
                label="实收金额"
                value={(() => {
                  const rec = orderDetailQuery.data.order.received_amount_cents;
                  const pay = orderDetailQuery.data.order.payable_amount_cents;
                  const differs = rec !== null && rec !== pay;
                  return (
                    <span className={cn(differs && "font-medium text-warning-foreground")}>
                      {money(rec)}
                      {differs ? `（${signedMoneyDelta(rec - pay)}）` : ""}
                    </span>
                  );
                })()}
                tabular
              />
              <MetaRow
                label="创建时间"
                value={preciseDateTime(orderDetailQuery.data.order.created_at)}
                tabular
              />
            </div>

            {orderDetailQuery.data.records.length > 0 && (
              <Disclosure
                variant="bordered"
                label={`关联原始记录（${orderDetailQuery.data.records.length}）`}
              >
                <div className="flex flex-col gap-1.5">
                  {orderDetailQuery.data.records.map((rec) => (
                    <Button
                      key={`${rec.table}:${rec.key}`}
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="h-auto justify-between rounded-lg border border-border/70 bg-card px-3 py-2 text-left font-normal"
                      onClick={() => setJsonRecord(rec)}
                    >
                      <span className="font-mono text-xs">{rec.table}</span>
                      <span className="truncate font-mono text-xs text-muted-foreground">
                        {shortId(rec.key)}
                      </span>
                    </Button>
                  ))}
                </div>
              </Disclosure>
            )}
          </div>
        )}
      </DetailSheet>

      <JsonDialog
        open={jsonRecord !== null}
        onOpenChange={(o) => !o && setJsonRecord(null)}
        title={jsonRecord ? `${jsonRecord.table} · ${shortId(jsonRecord.key)}` : "原始记录"}
        value={jsonRecord?.data}
      />

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="删除历史归档"
        description="确认永久删除该历史归档文件？建议删除前先下载本地副本。"
        confirmLabel="确认删除"
        destructive
        pending={deleting}
        onConfirm={handleDelete}
      />
    </PageShell>
  );
}
