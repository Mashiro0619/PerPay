import { useEffect, useMemo, useRef, useState } from "react";
import { useIsFetching, useQueries, useQuery } from "@tanstack/react-query";
import { AlertTriangle, Check, ChevronDown, Copy, Link2, RefreshCw } from "lucide-react";
import { useParams } from "react-router";
import {
  api,
  result,
  type AdminLedgerDetail,
  type AdminLedgerSource,
  type PaymentMatchEnvelope,
} from "@/api/client";
import { dateTime, money } from "@/lib/format";
import { label } from "@/lib/labels";
import {
  isReconciliationDetailQuery,
  refreshReconciliationDetails,
} from "@/lib/record-refresh";
import { cn } from "@/lib/utils";
import { Link, useDetailBack, type ListReturn } from "@/navigation";
import { AccountHoverLink, SiteHoverLink } from "@/components/admin/entity-hover-cards";
import {
  BackLink,
  DetailTwoColumn,
  MetaRow,
  PageHeader,
  PageRefreshButton,
  PageShell,
} from "@/components/admin/page-shell";
import {
  MobileBottomActionBar,
  MobileHeaderActions,
  MobileHeaderBack,
} from "@/components/site-header";
import { toast } from "@/components/ui/toast";
import { StatusPill } from "@/components/admin/status-pill";
import { statusLabel } from "@/components/business-status";
import { useAssociateIncome, useReverseMatch } from "@/components/detail/FinancialActions";
import { ErrorNotice, QueryView } from "@/components/request-state";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Separator } from "@/components/ui/separator";

function isAssociable(source: AdminLedgerSource) {
  return (
    source.direction === "CREDIT" &&
    ["UNALLOCATED", "CANDIDATE", "CONFLICT"].includes(source.state)
  );
}

export default function LedgerDetail() {
  const { ledgerEntryId = "" } = useParams();
  const back = useDetailBack("/reconciliation", "返回支付宝流水");
  const query = useQuery({
    queryKey: ["administrator-ledger-detail", ledgerEntryId],
    queryFn: ({ signal }) =>
      result(api.getAdministratorLedgerEntry({ signal, path: { ledgerEntryId } })),
  });
  const fetching = useIsFetching({ predicate: isReconciliationDetailQuery }) > 0;

  const globalBack = { ...back, global: true as const };

  return (
    <PageShell width="lg">
      <MobileHeaderBack back={globalBack} />
      {!query.data && (
        <div className="hidden md:flex">
          <BackLink back={globalBack} />
        </div>
      )}
      <QueryView query={query}>
        {({ data }) => (
          <LedgerDetailWorkspace
            key={data.ledger_entry_id}
            entry={data}
            back={globalBack}
            refreshing={fetching || query.isFetching}
            onRefresh={() => {
              void refreshReconciliationDetails();
            }}
          />
        )}
      </QueryView>
    </PageShell>
  );
}

function LedgerDetailWorkspace({
  entry,
  back,
  refreshing,
  onRefresh,
}: {
  entry: AdminLedgerDetail;
  back: ListReturn;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const [resolvedConflictsOpen, setResolvedConflictsOpen] = useState(false);
  const [jsonCopied, setJsonCopied] = useState(false);
  const jsonCopyTimer = useRef<number | null>(null);
  const rawJson = useMemo(() => JSON.stringify(entry, null, 2), [entry]);
  useEffect(() => {
    return () => {
      if (jsonCopyTimer.current !== null) window.clearTimeout(jsonCopyTimer.current);
    };
  }, []);
  function copyRawJson() {
    if (!navigator.clipboard?.writeText) {
      toast.add({ title: "当前浏览器不支持自动复制", type: "error", timeout: 3000 });
      return;
    }
    void navigator.clipboard.writeText(rawJson).then(
      () => {
        setJsonCopied(true);
        toast.add({ title: "已复制流水快照 JSON", type: "success", timeout: 2400 });
        if (jsonCopyTimer.current !== null) window.clearTimeout(jsonCopyTimer.current);
        jsonCopyTimer.current = window.setTimeout(() => setJsonCopied(false), 1800);
      },
      () => {
        toast.add({ title: "复制失败，请手动选中复制", type: "error", timeout: 3000 });
      },
    );
  }
  const settledMatches = entry.matches.filter((m) => m.status === "SETTLED");
  const reversedMatches = entry.matches.filter((m) => m.status === "REVERSED");
  const openConflicts = entry.conflicts.filter((c) => c.status === "OPEN");
  const resolvedConflicts = entry.conflicts.filter((c) => c.status !== "OPEN");
  const associableSources =
    entry.active_match_count > 0 ? [] : entry.sources.filter(isAssociable);
  const firstAssociable = associableSources[0];

  const associateAmount =
    firstAssociable?.amount_cents ?? entry.amount_cents ?? null;
  const associateOccurredAt =
    firstAssociable?.occurred_at ?? entry.occurred_at ?? null;
  const associateTradeNo =
    firstAssociable?.provider_order_no ?? entry.provider_order_no ?? entry.external_event_id;
  const associate = useAssociateIncome({
    ledgerId: firstAssociable?.ledger_entry_id ?? entry.ledger_entry_id,
    ledgerLabel:
      associateAmount !== null && associateOccurredAt
        ? `${money(associateAmount)} · ${entry.other_account || dateTime(associateOccurredAt)}`
        : entry.external_event_id,
    ledgerSubtitle: associateOccurredAt
      ? `${dateTime(associateOccurredAt)} · ${associateTradeNo}`
      : associateTradeNo,
    ledgerAmountCents: associateAmount,
    resetKey: `${entry.updated_at}:${entry.active_match_count}`,
  });

  const matchQueries = useQueries({
    queries: settledMatches.map((m) => ({
      queryKey: ["match", m.payment_match_id],
      queryFn: ({ signal }: { signal: AbortSignal }): Promise<PaymentMatchEnvelope> =>
        result(
          api.getPaymentMatch({
            path: { paymentMatchId: m.payment_match_id },
            signal,
          }),
        ),
    })),
  });

  const singleSettledReverse = useReverseMatch(
    settledMatches.length === 1 ? matchQueries[0]?.data?.data : undefined,
    true,
  );
  const isCredit = entry.direction === "CREDIT";
  const isDebit = entry.direction === "DEBIT";
  const isDirectionDisputed = entry.direction === null;
  const heroTitle =
    entry.amount_cents !== null
      ? `${isCredit ? "+" : isDebit ? "-" : ""}${money(entry.amount_cents)}`
      : "金额存在争议";
  const primaryStateLabel = entry.states[0] ? label(entry.states[0]) : "不可关联";

  return (
    <div className="flex flex-col gap-6">
      <MobileHeaderActions>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="刷新"
          title="刷新"
          disabled={refreshing}
          onClick={onRefresh}
        >
          <RefreshCw aria-hidden="true" className={cn(refreshing && "animate-spin")} />
        </Button>
      </MobileHeaderActions>

      {(firstAssociable || (!firstAssociable && singleSettledReverse.action)) && (
        <MobileBottomActionBar aria-label="流水主要操作">
          {firstAssociable ? (
            <Button
              type="button"
              className="min-h-10 min-w-0 flex-1"
              disabled={associate.action.disabled}
              onClick={(e) => {
                if ("onSelect" in associate.action && associate.action.onSelect) {
                  associate.action.onSelect(e.currentTarget);
                }
              }}
            >
              <Link2 data-icon="inline-start" />
              人工关联订单
            </Button>
          ) : singleSettledReverse.action ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-10 min-w-0 flex-1 text-destructive hover:bg-destructive/10 hover:text-destructive"
              disabled={singleSettledReverse.action.disabled}
              onClick={(e) => singleSettledReverse.action?.onSelect?.(e.currentTarget)}
            >
              {singleSettledReverse.action.label}
            </Button>
          ) : null}
        </MobileBottomActionBar>
      )}

      <PageHeader
        back={back}
        eyebrow={
          <span className="font-mono text-xs text-muted-foreground">
            支付宝流水号 {entry.external_event_id}
          </span>
        }
        title={
          <span className="flex flex-wrap items-baseline gap-3">
            <span
              className={cn(
                "tabular-nums",
                isCredit && entry.amount_cents !== null
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-foreground",
              )}
            >
              {heroTitle}
            </span>
            <span className="text-base font-medium text-muted-foreground sm:text-lg">
              {entry.other_account ||
                entry.memo ||
                (isCredit ? "支付宝收入" : isDebit ? "支付宝支出" : "支付宝交易")}
            </span>
          </span>
        }
        badge={
          settledMatches.length > 0 ? (
            <StatusPill tone="success">已关联业务订单</StatusPill>
          ) : isDirectionDisputed ? (
            <StatusPill tone="danger">方向存在争议</StatusPill>
          ) : !entry.content_consistent ? (
            <StatusPill tone="danger">内容存在争议</StatusPill>
          ) : isCredit ? (
            firstAssociable ? (
              <StatusPill tone="warning">未关联订单</StatusPill>
            ) : (
              <StatusPill tone="neutral">{primaryStateLabel}</StatusPill>
            )
          ) : (
            <StatusPill tone="neutral">{statusLabel(entry.direction ?? "DEBIT")}</StatusPill>
          )
        }
        description={
          entry.occurred_at
            ? `${isCredit ? "入账时间" : "交易时间"}：${dateTime(entry.occurred_at)}`
            : "多次查账返回时间存在差异"
        }
        keepDescriptionOnMobile
        hideActionsOnMobile
        actions={
          <>
            {firstAssociable && (
              <Button
                type="button"
                size="sm"
                disabled={associate.action.disabled}
                onClick={(e) => {
                  if ("onSelect" in associate.action && associate.action.onSelect) {
                    associate.action.onSelect(e.currentTarget);
                  }
                }}
              >
                <Link2 data-icon="inline-start" />
                人工关联订单
              </Button>
            )}
            <PageRefreshButton busy={refreshing} onClick={onRefresh} />
          </>
        }
      />

      <DetailTwoColumn
        main={
          <>
            {(!entry.content_consistent ||
              openConflicts.length > 0 ||
              resolvedConflicts.length > 0) && (
              <div className="flex min-w-0 flex-col gap-3">
                {!entry.content_consistent && (
                  <Alert
                    variant={
                      openConflicts.length > 0 && settledMatches.length === 0
                        ? "destructive"
                        : "default"
                    }
                    className="rounded-xl px-4 py-3"
                  >
                    <AlertTriangle />
                    <AlertTitle>
                      {openConflicts.length === 0
                        ? "历史查账快照曾存在字段差异"
                        : settledMatches.length > 0
                          ? "账单快照存在差异（当前已有有效结算）"
                          : "账单内容在多次查账间存在不一致"}
                    </AlertTitle>
                    <AlertDescription>
                      {openConflicts.length === 0
                        ? "相关冲突均已处理，系统保留全部原始快照供审计复核。"
                        : settledMatches.length > 0
                          ? "请结合下方未决冲突与原始快照复核当前结算关联。"
                          : "系统已冻结自动分配并保留全部原始快照，请在下方核查各查账批次记录。"}
                    </AlertDescription>
                  </Alert>
                )}

                {openConflicts.length > 0 && (
                  <Alert className="rounded-xl px-4 py-3">
                    <AlertTriangle />
                    <AlertTitle>存在 {openConflicts.length} 条未决账本冲突</AlertTitle>
                    <AlertDescription className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                      <span className="min-w-0">请核对重复或异常流水字段。</span>
                      <div className="flex shrink-0 flex-wrap gap-1.5">
                        {openConflicts.map((c, idx) => (
                          <Link
                            key={c.conflict_id}
                            global
                            to={`/reconciliation/conflicts/${encodeURIComponent(c.conflict_id)}`}
                            className={buttonVariants({
                              variant: "outline",
                              size: "xs",
                              className: "max-md:min-h-9 max-md:px-3",
                            })}
                          >
                            {openConflicts.length > 1
                              ? `处理冲突 #${idx + 1} · ${label(c.conflict_type)} →`
                              : `处理冲突 · ${label(c.conflict_type)} →`}
                          </Link>
                        ))}
                      </div>
                    </AlertDescription>
                  </Alert>
                )}

                {resolvedConflicts.length > 0 && (
                  <Collapsible open={resolvedConflictsOpen} onOpenChange={setResolvedConflictsOpen}>
                    <CollapsibleTrigger
                      render={
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          className="-ml-2 text-muted-foreground hover:text-foreground max-md:min-h-9"
                        />
                      }
                    >
                      <ChevronDown
                        data-icon="inline-start"
                        aria-hidden="true"
                        className={cn(
                          "transition-transform duration-(--motion-fast) ease-(--motion-ease-move)",
                          resolvedConflictsOpen && "rotate-180",
                        )}
                      />
                      历史已处理冲突（{resolvedConflicts.length}）
                    </CollapsibleTrigger>
                    <CollapsibleContent>
                      <div className="mt-2 flex flex-col gap-2 rounded-xl border bg-muted/20 p-3">
                      {resolvedConflicts.map((c) => (
                        <div
                          key={c.conflict_id}
                          className="flex flex-wrap items-center justify-between gap-2 text-xs"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <StatusPill tone="neutral" dot={false}>
                              {statusLabel(c.status)}
                            </StatusPill>
                            <span className="font-medium text-foreground">
                              {label(c.conflict_type)}
                            </span>
                            <span className="text-muted-foreground tabular-nums">
                              {c.resolved_at
                                ? `处理于 ${dateTime(c.resolved_at)}`
                                : `发现于 ${dateTime(c.created_at)}`}
                            </span>
                          </div>
                          <Link
                            global
                            to={`/reconciliation/conflicts/${encodeURIComponent(c.conflict_id)}`}
                            className={buttonVariants({
                              variant: "ghost",
                              size: "xs",
                              className: "max-md:min-h-9 max-md:px-3",
                            })}
                          >
                            查看详情 →
                          </Link>
                        </div>
                      ))}
                      </div>
                    </CollapsibleContent>
                  </Collapsible>
                )}
              </div>
            )}

            {/* Settled & Historical Order Matches */}
            {isDebit && settledMatches.length === 0 && reversedMatches.length === 0 ? (
              <div className="rounded-xl border border-dashed bg-muted/20 px-4 py-3.5 text-sm text-muted-foreground">
                支出类流水不参与收款订单匹配，无需关联业务订单。
              </div>
            ) : (
            <Card>
              <CardHeader>
                <CardTitle>业务订单关联记录</CardTitle>
                <CardDescription>
                  该笔支付宝流水当前结算绑定的订单及历史解绑记录
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                {settledMatches.length === 0 && reversedMatches.length === 0 ? (
                  <div className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
                    {isDirectionDisputed
                      ? "该笔流水在多次查账中收支方向存在差异，请先核查下方原始快照与账本冲突。"
                      : isCredit
                        ? firstAssociable
                          ? "该笔收入尚未绑定任何业务订单。如系买家真实付款，可点击上方「人工关联订单」手动入账。"
                          : `该笔收入当前状态为「${primaryStateLabel}」，暂不可直接人工关联订单。`
                        : "支出类流水不参与收款订单匹配。"}
                  </div>
                ) : (
                  <>
                    {settledMatches.map((m, idx) => (
                      <LedgerMatchItem
                        key={m.payment_match_id}
                        summary={m}
                        detail={matchQueries[idx]?.data?.data}
                        detailError={matchQueries[idx]?.error}
                        onRetryDetail={() => void matchQueries[idx]?.refetch()}
                      />
                    ))}
                    {reversedMatches.length > 0 && (
                      <div className="flex flex-col gap-2 pt-2">
                        <div className="text-xs font-medium text-muted-foreground">
                          历史已撤销关联 ({reversedMatches.length})
                        </div>
                        {reversedMatches.map((m) => (
                          <LedgerMatchItem
                            key={m.payment_match_id}
                            summary={m}
                            reversed
                          />
                        ))}
                      </div>
                    )}
                  </>
                )}
              </CardContent>
            </Card>
            )}

            {/* Raw Ingestion Sources */}
            {entry.sources.length > 1 && (
              <Card>
                <CardHeader>
                  <CardTitle>查账原始快照 ({entry.sources.length})</CardTitle>
                </CardHeader>
                <CardContent className="flex flex-col gap-3">
                  {entry.sources.map((src, i) => (
                    <div key={src.ledger_entry_id} className="rounded-lg border p-3 text-xs">
                      <div className="mb-2 font-medium">
                        快照 #{i + 1} · {label(src.state)}
                      </div>
                      <div className="divide-y">
                        <MetaRow
                          label="方向"
                          value={src.direction ? statusLabel(src.direction) : "—"}
                        />
                        <MetaRow
                          label="金额"
                          value={src.amount_cents != null ? money(src.amount_cents) : "—"}
                        />
                        <MetaRow
                          label="交易时间"
                          value={src.occurred_at ? dateTime(src.occurred_at) : "—"}
                        />
                        <MetaRow label="交易对方" value={src.other_account || "未提供"} />
                        {src.provider_order_no && (
                          <MetaRow
                            label="支付宝订单号"
                            value={src.provider_order_no}
                            mono
                            copyValue={src.provider_order_no}
                          />
                        )}
                        {src.memo && (
                          <MetaRow label="支付宝备注" value={src.memo} multiline={src.memo.length > 14} />
                        )}
                        <MetaRow label="内部流水号" value={src.ledger_entry_id} mono copyValue={src.ledger_entry_id} />
                      </div>
                    </div>
                  ))}
                </CardContent>
              </Card>
            )}
          </>
        }
        rail={
          <>
            <Card size="sm">
              <CardHeader>
                <CardTitle>支付宝原始账单字段</CardTitle>
              </CardHeader>
              <CardContent className="divide-y">
                <MetaRow
                  label={isCredit ? "收款账号" : "所属账号"}
                  value={
                    <AccountHoverLink
                      accountId={entry.alipay_account_id}
                      name={entry.alipay_account_name}
                    />
                  }
                />
                <MetaRow label="交易对方" value={entry.other_account || "未提供"} />
                <MetaRow
                  label="支付宝备注"
                  value={entry.memo || "—"}
                  multiline={Boolean(entry.memo && entry.memo.length > 14)}
                />
                <MetaRow
                  label="支付宝流水号"
                  value={entry.external_event_id}
                  mono
                  copyValue={entry.external_event_id}
                />
                <MetaRow
                  label="支付宝订单号"
                  value={entry.provider_order_no || "—"}
                  mono
                  copyValue={entry.provider_order_no}
                />
                {entry.merchant_order_no && (
                  <MetaRow
                    label="支付宝商户单号"
                    value={entry.merchant_order_no}
                    mono
                    copyValue={entry.merchant_order_no}
                  />
                )}
                <MetaRow
                  label="内部流水编号"
                  value={entry.ledger_entry_id}
                  mono
                  copyValue={entry.ledger_entry_id}
                />
              </CardContent>
            </Card>

            <Card size="sm" className="py-1">
              <CardContent className="px-3 py-0">
                <Accordion>
                  <AccordionItem value="raw" className="border-none">
                    <AccordionTrigger className="py-2.5 text-xs text-muted-foreground hover:no-underline">
                      底层流水快照 JSON
                    </AccordionTrigger>
                    <AccordionContent>
                      <div className="overflow-hidden rounded-lg border bg-muted/40">
                        <div className="flex items-center justify-between gap-2 border-b bg-muted/60 px-2.5 py-1.5">
                          <span className="font-mono text-[11px] text-muted-foreground">JSON</span>
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            className="h-6 px-2 text-[11px] max-md:min-h-8"
                            onClick={copyRawJson}
                          >
                            {jsonCopied ? (
                              <Check data-icon="inline-start" className="text-emerald-600 dark:text-emerald-400" />
                            ) : (
                              <Copy data-icon="inline-start" />
                            )}
                            {jsonCopied ? "已复制" : "复制 JSON"}
                          </Button>
                        </div>
                        <pre
                          tabIndex={0}
                          aria-label="底层流水快照 JSON"
                          className="max-h-64 overflow-auto p-2.5 font-mono text-[11px] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
                        >
                          {rawJson}
                        </pre>
                      </div>
                    </AccordionContent>
                  </AccordionItem>
                </Accordion>
              </CardContent>
            </Card>
          </>
        }
      />

      {associate.dialog}
      {singleSettledReverse.dialog}
    </div>
  );
}

function LedgerMatchItem({
  summary,
  detail,
  detailError,
  onRetryDetail,
  reversed = false,
}: {
  summary: AdminLedgerDetail["matches"][number];
  detail?: PaymentMatchEnvelope["data"];
  detailError?: Error | null | undefined;
  onRetryDetail?: (() => void) | undefined;
  reversed?: boolean;
}) {
  const reverse = useReverseMatch(reversed ? undefined : detail, true);

  return (
    <div
      className={cn(
        "rounded-xl border p-4",
        reversed ? "bg-muted/20 opacity-80" : "bg-card",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
        <div className="flex items-center gap-2">
          <StatusPill tone={reversed ? "neutral" : "success"}>
            {reversed ? "已撤销关联" : "当前有效结算"}
          </StatusPill>
          <Link
            global
            to={`/orders/${encodeURIComponent(summary.order_id)}`}
            className="text-sm font-semibold hover:underline"
          >
            {summary.product_name}
          </Link>
        </div>

        <div className="flex items-center gap-2">
          <Link
            global
            to={`/orders/${encodeURIComponent(summary.order_id)}`}
            className={buttonVariants({
              variant: "ghost",
              size: "xs",
              className: "max-md:min-h-9 max-md:px-2.5",
            })}
          >
            打开订单 →
          </Link>
          {reverse.action && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="text-destructive hover:bg-destructive/10 hover:text-destructive max-md:min-h-9 max-md:px-2.5"
              disabled={reverse.action.disabled}
              onClick={(e) => reverse.action?.onSelect?.(e.currentTarget)}
            >
              {reverse.action.label}
            </Button>
          )}
        </div>
      </div>

      {detailError && (
        <div className="mb-3">
          <ErrorNotice error={detailError} retry={onRetryDetail} />
        </div>
      )}

      <Separator className="mb-3" />

      <div className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
        <div className="divide-y pb-2 sm:pb-0">
          <MetaRow
            label="商户订单号"
            value={summary.merchant_order_no}
            mono
            copyValue={summary.merchant_order_no}
          />
          <MetaRow
            label="关联方式"
            value={statusLabel(summary.evidence_type)}
          />
        </div>
        <div className="divide-y border-t pt-2 sm:border-t-0 sm:pt-0">
          {summary.api_client_id && (
            <MetaRow
              label="所属网站"
              value={
                <SiteHoverLink
                  clientId={summary.api_client_id}
                  name={summary.site_name}
                />
              }
            />
          )}
          <MetaRow label="关联建立时间" value={dateTime(summary.created_at)} />
          {reversed && summary.resolved_at && (
            <MetaRow label="撤销时间" value={dateTime(summary.resolved_at)} />
          )}
        </div>
      </div>
      {reverse.dialog}
    </div>
  );
}
