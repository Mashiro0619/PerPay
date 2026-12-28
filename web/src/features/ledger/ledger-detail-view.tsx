import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { DetailLink } from "@/components/detail-navigation";
import { AlertTriangleIcon, ChevronRightIcon, Link2Icon } from "lucide-react";
import { cn } from "cn";
import { api, result, type AdminLedgerDetail } from "@/api/client";
import { MAX_RECEIVED_AMOUNT_CENTS } from "../../../../src/shared/order-amount";
import { CopyText } from "@/components/copy-text";
import { MetaRow, MobileBackLink, SectionBlock } from "@/components/detail-layout";
import { Disclosure } from "@/components/disclosure";
import { ErrorState } from "@/components/error-state";
import { JsonDialog } from "@/components/json-dialog";
import { ManualSettlementDialog } from "@/components/manual-settlement-dialog";
import { RawJsonMenu } from "@/components/raw-json-menu";
import { StatusDot, StatusPill } from "@/components/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useAuth } from "@/context/auth";
import { money, preciseDateTime, shortId } from "@/lib/format";
import {
  CONFLICT_STATUS_META,
  CONFLICT_TYPE_LABEL,
  LEDGER_DIRECTION_LABEL,
  ledgerStateSpec,
  MATCH_EVIDENCE_LABEL,
  MATCH_STATUS_META,
  type LabelSpec,
} from "@/lib/labels";

type LedgerDetailProps = {
  ledgerEntryId: string;
  mode?: "sheet" | "page";
  backTo?: string;
};

export function LedgerDetailView(props: LedgerDetailProps) {
  const { ledgerEntryId, mode = "page", backTo } = props;
  const detailQuery = useQuery({
    queryKey: ["ledger-detail", ledgerEntryId],
    placeholderData: mode === "sheet" ? keepPreviousData : undefined,
    queryFn: ({ signal }) =>
      result(api.getAdministratorLedgerEntry({ path: { ledgerEntryId }, signal })),
  });

  if (detailQuery.isPending) {
    if (mode === "page") {
      return (
        <div className="flex flex-col gap-6">
          {backTo && <MobileBackLink to={backTo} label="返回流水对账" />}
          <Skeleton className="h-24 w-full rounded-xl" />
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_336px]">
            <Skeleton className="h-44 w-full rounded-xl" />
            <Skeleton className="h-60 w-full rounded-xl" />
          </div>
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-40 w-full rounded-xl" />
      </div>
    );
  }

  if (detailQuery.error || !detailQuery.data?.data) {
    return (
      <div className="flex flex-col gap-4">
        {mode === "page" && backTo && <MobileBackLink to={backTo} label="返回流水对账" />}
        <ErrorState
          error={detailQuery.error ?? new Error("找不到该流水记录。")}
          onRetry={() => void detailQuery.refetch()}
        />
      </div>
    );
  }

  // A placeholder can be inspected, but its dialogs must not follow the new record.
  const placeholder = detailQuery.isPlaceholderData;
  return (
    <LedgerRecord
      key={`${ledgerEntryId}:${placeholder}`}
      {...props}
      entry={detailQuery.data.data}
      placeholder={placeholder}
    />
  );
}

function LinkOrder({ ledger }: { ledger: AdminLedgerDetail["sources"][number] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        <Link2Icon data-icon="inline-start" aria-hidden="true" />
        人工关联订单
      </Button>
      <ManualSettlementDialog open={open} onOpenChange={setOpen} source={{ ledger }} />
    </>
  );
}

function LedgerRecord({
  ledgerEntryId, mode = "page", backTo, entry, placeholder,
}: LedgerDetailProps & { entry: AdminLedgerDetail; placeholder: boolean }) {
  const { demoReadOnly } = useAuth();
  const [jsonTarget, setJsonTarget] = useState<{ title: string; value: unknown } | null>(null);
  const source = entry.sources.find((item) => item.ledger_entry_id === ledgerEntryId);
  const canManualLink = !placeholder && entry.manual_settlement_allowed && !demoReadOnly;
  const sourcesDisagree = new Set(entry.sources.map((item) => item.semantic_fingerprint)).size > 1;
  const pendingConflict = entry.conflicts.some((item) => item.status === "OPEN");
  // Resolved incoming variants remain in the group history. Show the retained ledger record.
  const facts = source && !sourcesDisagree && !pendingConflict ? source : entry;
  const overAmountLimit = facts.direction === "CREDIT" && facts.amount_cents !== null &&
    facts.amount_cents > MAX_RECEIVED_AMOUNT_CENTS;

  const amountDisplay =
    facts.amount_cents !== null
      ? `${facts.direction === "DEBIT" ? "-" : ""}${money(facts.amount_cents)}`
      : "金额不一致";

  const showProviderOrderNo =
    Boolean(facts.provider_order_no) && facts.provider_order_no !== facts.external_event_id;
  const showMerchantOrderNo =
    Boolean(facts.merchant_order_no) &&
    facts.merchant_order_no !== facts.external_event_id &&
    facts.merchant_order_no !== facts.provider_order_no;

  const amountValues = new Set(entry.sources.map((s) => s.amount_cents ?? null));
  const timeValues = new Set(entry.sources.map((s) => s.occurred_at ?? null));
  const stateValues = new Set(entry.sources.map((s) => s.state));
  const amountDiffersAcrossSources = amountValues.size > 1;
  const timeDiffersAcrossSources = timeValues.size > 1;
  const stateDiffersAcrossSources = stateValues.size > 1;

  const firstSettledMatch = entry.matches.find((m) => m.status === "SETTLED") ?? entry.matches[0];

  const actionControls = (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {source && canManualLink && <LinkOrder ledger={source} />}
      {firstSettledMatch && (
        <Button
          variant="outline"
          size="sm"
          render={<DetailLink hideOnReturn to={`/orders/${encodeURIComponent(firstSettledMatch.order_id)}`} />}
          nativeButton={false}
        >
          查看关联订单
          <ChevronRightIcon data-icon="inline-end" aria-hidden="true" />
        </Button>
      )}
      <RawJsonMenu
        onInspectJson={() => setJsonTarget({ title: "流水原始数据", value: entry })}
      />
    </div>
  );

  const inconsistencyAlert = !entry.content_consistent && (sourcesDisagree || pendingConflict) && (
    <Alert variant="destructive">
      <AlertTriangleIcon aria-hidden="true" />
      <AlertTitle>同一流水的记录不一致</AlertTitle>
      <AlertDescription>
        {pendingConflict
          ? "请在下方「相关账本冲突」中核对差异。"
          : "请对照支付宝原始账单核实各来源的记录。"}
      </AlertDescription>
    </Alert>
  );

  const factsCard = (
    <div className="flex flex-col gap-3 rounded-lg border bg-card p-4 sm:p-5">
      {overAmountLimit && (
        <Alert variant="warning">
          <AlertDescription>
            这笔流水超过订单实收上限 {money(MAX_RECEIVED_AMOUNT_CENTS)}，无法人工关联。
          </AlertDescription>
        </Alert>
      )}
      <div className="flex flex-col">
        <MetaRow
          label="收款账号"
          value={facts.alipay_account_name ?? facts.alipay_account_id ?? "—"}
        />
        {facts.other_account && <MetaRow label="对方账户" value={facts.other_account} wrap />}
        {facts.memo && <MetaRow label="账单备注" value={facts.memo} multiline />}
        {facts.occurred_at && (
          <MetaRow label="入账时间" value={preciseDateTime(facts.occurred_at)} tabular />
        )}
      </div>
      <Separator className="bg-border/70" />
      <div className="flex flex-col">
        <MetaRow
          label="外部流水号"
          value={<CopyText subtle value={entry.external_event_id} label="外部流水号" wrap />}
        />
        {showProviderOrderNo && (
          <MetaRow
            label="支付宝业务号"
            value={<CopyText subtle value={facts.provider_order_no} label="支付宝业务号" wrap />}
          />
        )}
        {showMerchantOrderNo && (
          <MetaRow
            label="商户订单号"
            value={<CopyText subtle value={facts.merchant_order_no} label="商户订单号" wrap />}
          />
        )}
      </div>
      <Disclosure label="技术信息">
        <div className="flex flex-col">
          <MetaRow label="入库时间" value={preciseDateTime(source?.created_at ?? entry.created_at)} tabular />
          <MetaRow
            label="记录 ID"
            value={<CopyText subtle value={source?.ledger_entry_id ?? entry.ledger_entry_id} label="记录 ID" truncate />}
          />
        </div>
      </Disclosure>
    </div>
  );

  const matchesSection = (
    <SectionBlock
      title="订单关联"
      description={
        entry.matches.length > 0 ? (
          <span className="tabular-nums">
            {`有效 ${entry.active_match_count}${entry.reversed_match_count > 0 ? ` · 已撤销 ${entry.reversed_match_count}` : ""}`}
          </span>
        ) : undefined
      }
    >
      {entry.matches.length === 0 ? (
        <div className="rounded-lg border border-dashed px-4 py-6 text-center text-xs text-muted-foreground">
          尚未关联任何订单。
        </div>
      ) : (
        <div className="divide-y divide-border/70 overflow-hidden rounded-lg border bg-card">
          {entry.matches.map((m) => (
            <div
              key={m.payment_match_id}
              className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-3 text-sm"
            >
              <div className="flex min-w-[12rem] flex-1 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <StatusPill
                    label={MATCH_STATUS_META[m.status]?.label ?? m.status}
                    tone={MATCH_STATUS_META[m.status]?.tone ?? "muted"}
                    size="xs"
                  />
                  <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">
                    {MATCH_EVIDENCE_LABEL[m.evidence_type] ?? m.evidence_type}
                  </span>
                  <span className="min-w-0 truncate font-mono text-xs font-medium text-foreground">
                    {m.merchant_order_no}
                  </span>
                </div>
                <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                  <span className="shrink-0 whitespace-nowrap">
                    {m.site_name ?? m.api_client_id}
                  </span>
                  <span
                    aria-hidden="true"
                    className="inline-block size-0.5 shrink-0 rounded-full bg-muted-foreground/55"
                  />
                  <span className="min-w-0 truncate" title={m.product_name}>
                    {m.product_name}
                  </span>
                </div>
              </div>
              <div className="ml-auto flex shrink-0 items-center gap-1">
                <Button
                  variant="ghost"
                  size="xs"
                  render={<DetailLink returnLabel="返回订单" to={`/orders/${encodeURIComponent(m.order_id)}`} />}
                  nativeButton={false}
                >
                  订单
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  render={
                    <DetailLink
                      returnLabel="返回匹配"
                      to={`/reconciliation/matches/${encodeURIComponent(m.payment_match_id)}`}
                    />
                  }
                  nativeButton={false}
                >
                  匹配
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </SectionBlock>
  );

  const conflictsSection = entry.conflicts.length > 0 && (
    <SectionBlock title="相关账本冲突">
      <div className="divide-y divide-border/70 overflow-hidden rounded-lg border bg-card">
        {entry.conflicts.map((c) => {
          const isWaitingRescan = c.conflict_type === "RAW_PAGE_VARIANT" && c.status === "OPEN";
          const cMeta: LabelSpec = isWaitingRescan
            ? { label: "等待补查", tone: "neutral" }
            : (CONFLICT_STATUS_META[c.status] ?? {
                label: c.status,
                tone: "muted",
              });
          return (
            <div
              key={c.conflict_id}
              className="flex items-center justify-between gap-2 px-4 py-3 text-sm"
            >
              <div className="flex min-w-0 items-center gap-2">
                <StatusPill spec={cMeta} size="xs" />
                <span className="truncate text-sm">
                  {CONFLICT_TYPE_LABEL[c.conflict_type] ?? c.conflict_type}
                </span>
              </div>
              <Button
                variant="outline"
                size="xs"
                render={
                  <DetailLink returnLabel="返回冲突" to={`/reconciliation/conflicts/${encodeURIComponent(c.conflict_id)}`} />
                }
                nativeButton={false}
              >
                {c.status === "OPEN" && !isWaitingRescan ? "去核对" : "查看详情"}
              </Button>
            </div>
          );
        })}
      </div>
    </SectionBlock>
  );

  // Only show multi-source duplicate table when there are actually multiple pulled copies
  const sourcesSection = entry.sources.length > 1 && (
    <SectionBlock
      title={`流水来源 · ${entry.sources.length}`}
      description={
        sourcesDisagree ? "内容有差异" : "内容一致"
      }
    >
      <div className="@container/sources overflow-hidden rounded-lg border bg-card">
        <Table containerLabel="流水来源副本" className="@max-[33rem]/sources:block @max-[33rem]/sources:[&_td]:p-0 @max-[33rem]/sources:[&_td]:whitespace-normal">
          <TableHeader className="bg-muted @max-[33rem]/sources:sr-only">
            <TableRow className="hover:bg-transparent">
              <TableHead className="pl-4 text-xs">来源应用</TableHead>
              <TableHead className="text-xs">状态</TableHead>
              <TableHead className="text-right text-xs">金额</TableHead>
              <TableHead className="text-xs">入账时间</TableHead>
              <TableHead className="pr-4 text-right text-xs">明细</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="@max-[33rem]/sources:block">
            {entry.sources.map((src) => {
              const spec = ledgerStateSpec(src.state);
              const accountHint =
                src.environment === "SANDBOX" ? "沙箱" : src.alipay_account_name;
              return (
                <TableRow key={src.ledger_entry_id} className="h-11 @max-[33rem]/sources:grid @max-[33rem]/sources:h-auto @max-[33rem]/sources:grid-cols-[minmax(0,1fr)_auto] @max-[33rem]/sources:items-center @max-[33rem]/sources:gap-x-2 @max-[33rem]/sources:gap-y-1.5 @max-[33rem]/sources:p-3">
                  <TableCell className="pl-4 text-xs wrap-anywhere">
                    <div className="flex flex-col">
                      <span className="font-mono text-foreground">{src.app_id}</span>
                      {accountHint && (
                        <span className="text-[11px] text-muted-foreground">{accountHint}</span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className={cn(stateDiffersAcrossSources && "bg-warning/35")}>
                    <StatusDot label={spec.label} tone={spec.tone} className="text-xs" />
                  </TableCell>
                  <TableCell
                    className={cn(
                      "text-right text-xs tabular-nums",
                      amountDiffersAcrossSources && "bg-warning/45 font-medium text-foreground",
                    )}
                  >
                    {money(src.amount_cents ?? null)}
                  </TableCell>
                  <TableCell
                    className={cn(
                      "text-xs text-muted-foreground tabular-nums @max-[33rem]/sources:col-span-full",
                      timeDiffersAcrossSources && "bg-warning/45 text-foreground",
                    )}
                  >
                    {preciseDateTime(src.occurred_at ?? null)}
                  </TableCell>
                  <TableCell className="pr-4 text-right @max-[33rem]/sources:col-start-2 @max-[33rem]/sources:row-start-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() =>
                        setJsonTarget({
                          title: `来源记录 ${shortId(src.ledger_entry_id)}`,
                          value: src,
                        })
                      }
                    >
                      原始数据
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </SectionBlock>
  );

  return (
    <>
      {mode === "page" ? (
        <div className="flex flex-col gap-6">
          <header className="flex flex-col gap-3 border-b border-border/75 pb-5">
            {backTo && <MobileBackLink to={backTo} label="返回流水对账" />}
            <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
              <div className="flex min-w-0 flex-col gap-1.5">
                <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                  <span>支付宝流水</span>
                  {entry.environment === "SANDBOX" && (
                    <Badge variant="outline" className="h-4 px-1.5 text-[10px]">
                      沙箱
                    </Badge>
                  )}
                  {facts.direction && (
                    <>
                      <span
                        aria-hidden="true"
                        className="inline-block size-0.5 shrink-0 rounded-full bg-muted-foreground/55"
                      />
                      <span>{LEDGER_DIRECTION_LABEL[facts.direction] ?? facts.direction}</span>
                    </>
                  )}
                  {facts.occurred_at && (
                    <>
                      <span
                        aria-hidden="true"
                        className="inline-block size-0.5 shrink-0 rounded-full bg-muted-foreground/55"
                      />
                      <span>{preciseDateTime(facts.occurred_at)}</span>
                    </>
                  )}
                </p>
                <div className="flex flex-wrap items-center gap-2.5">
                  <h1 className="text-3xl leading-none font-semibold tracking-[-0.03em] text-foreground tabular-nums md:text-[34px]">
                    {amountDisplay}
                  </h1>
                  {entry.states.map((st) => (
                    <StatusPill key={st} spec={ledgerStateSpec(st)} />
                  ))}
                  {entry.source_record_count > 1 && (
                    <Badge variant="secondary" className="tabular-nums">
                      {entry.source_record_count} 份副本
                    </Badge>
                  )}
                </div>
                {(facts.other_account || facts.memo) && (
                  <p className="text-sm text-muted-foreground wrap-anywhere">
                    {facts.other_account ?? facts.memo}
                  </p>
                )}
              </div>
              {actionControls}
            </div>
          </header>

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_336px] xl:gap-8">
            <div className="flex min-w-0 flex-col gap-6">
              {inconsistencyAlert}
              {matchesSection}
              {conflictsSection}
              {sourcesSection}
            </div>
            <aside className="order-first min-w-0 self-start xl:sticky xl:top-[calc(var(--header-height)+1rem)] xl:order-none">
              {factsCard}
            </aside>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/75 pb-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-2xl font-semibold tracking-[-0.03em] text-foreground tabular-nums">
                {amountDisplay}
              </span>
              {entry.states.map((st) => (
                <StatusPill key={st} spec={ledgerStateSpec(st)} size="xs" />
              ))}
            </div>
            {actionControls}
          </div>
          {inconsistencyAlert}
          {factsCard}
          {matchesSection}
          {conflictsSection}
          {sourcesSection}
        </div>
      )}

      <JsonDialog
        open={jsonTarget !== null}
        onOpenChange={(open) => !open && setJsonTarget(null)}
        title={jsonTarget?.title ?? "原始数据"}
        value={jsonTarget?.value}
      />
    </>
  );
}
