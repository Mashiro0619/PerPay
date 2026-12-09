import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { AlertTriangleIcon, ArrowUpRightIcon, Link2Icon } from "lucide-react";
import { cn } from "cn";
import { api, result, type AdminLedgerDetail } from "@/api/client";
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
  LEDGER_STATE_META,
  MATCH_EVIDENCE_LABEL,
  MATCH_STATUS_META,
  type LabelSpec,
} from "@/lib/labels";

function ledgerStateSpec(state: string): LabelSpec {
  return (
    (LEDGER_STATE_META as Record<string, LabelSpec | undefined>)[state] ?? {
      label: state,
      tone: "muted",
    }
  );
}

export function LedgerDetailView({
  ledgerEntryId,
  mode = "page",
  backTo,
}: {
  ledgerEntryId: string;
  mode?: "sheet" | "page";
  backTo?: string;
}) {
  const { demoReadOnly } = useAuth();
  const [manualOpen, setManualOpen] = useState(false);
  const [jsonTarget, setJsonTarget] = useState<{ title: string; value: unknown } | null>(null);

  useEffect(() => {
    setManualOpen(false);
    setJsonTarget(null);
  }, [ledgerEntryId]);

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

  const entry: AdminLedgerDetail = detailQuery.data.data;
  const staleEntry = detailQuery.isPlaceholderData || entry.ledger_entry_id !== ledgerEntryId;
  const primaryState = entry.states[0] ?? "UNALLOCATED";
  const canManualLink =
    !staleEntry &&
    entry.direction === "CREDIT" &&
    entry.content_consistent &&
    entry.active_match_count === 0 &&
    !entry.has_conflicts &&
    (primaryState === "UNALLOCATED" || primaryState === "CANDIDATE");

  const amountDisplay =
    entry.amount_cents !== null
      ? `${entry.direction === "DEBIT" ? "-" : ""}${money(entry.amount_cents)}`
      : "金额不一致";

  const showProviderOrderNo =
    Boolean(entry.provider_order_no) && entry.provider_order_no !== entry.external_event_id;
  const showMerchantOrderNo =
    Boolean(entry.merchant_order_no) &&
    entry.merchant_order_no !== entry.external_event_id &&
    entry.merchant_order_no !== entry.provider_order_no;

  const amountValues = new Set(entry.sources.map((s) => s.amount_cents ?? null));
  const timeValues = new Set(entry.sources.map((s) => s.occurred_at ?? null));
  const stateValues = new Set(entry.sources.map((s) => s.state));
  const amountDiffersAcrossSources = amountValues.size > 1;
  const timeDiffersAcrossSources = timeValues.size > 1;
  const stateDiffersAcrossSources = stateValues.size > 1;

  const firstSettledMatch = entry.matches.find((m) => m.status === "SETTLED") ?? entry.matches[0];

  const actionControls = (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      {canManualLink && !demoReadOnly && (
        <Button size="sm" onClick={() => setManualOpen(true)}>
          <Link2Icon data-icon="inline-start" aria-hidden="true" />
          人工关联订单
        </Button>
      )}
      {firstSettledMatch && (
        <Button
          variant="outline"
          size="sm"
          render={<Link to={`/orders/${encodeURIComponent(firstSettledMatch.order_id)}`} />}
          nativeButton={false}
        >
          查看关联订单
          <ArrowUpRightIcon data-icon="inline-end" aria-hidden="true" />
        </Button>
      )}
      <RawJsonMenu
        onInspectJson={() => setJsonTarget({ title: "流水原始数据", value: entry })}
      />
    </div>
  );

  const inconsistencyAlert = !entry.content_consistent && (
    <Alert variant="destructive">
      <AlertTriangleIcon aria-hidden="true" />
      <AlertTitle>多份拉取副本内容不一致</AlertTitle>
      <AlertDescription>
        同一外部流水号在不同批次中返回了不一致的字段，请前往账本冲突核对。
      </AlertDescription>
    </Alert>
  );

  const factsCard = (
    <div className="flex flex-col gap-3 rounded-lg border bg-card p-4 sm:p-5">
      <div className="flex flex-col">
        <MetaRow
          label="收款账号"
          value={entry.alipay_account_name ?? entry.alipay_account_id ?? "—"}
        />
        {entry.other_account && <MetaRow label="对方账户" value={entry.other_account} wrap />}
        {entry.memo && <MetaRow label="账单备注" value={entry.memo} multiline />}
        {entry.occurred_at && (
          <MetaRow label="入账时间" value={preciseDateTime(entry.occurred_at)} tabular />
        )}
      </div>
      <Separator className="bg-border/70" />
      <div className="flex flex-col">
        <MetaRow
          label="外部流水号"
          value={<CopyText subtle value={entry.external_event_id} label="外部流水号" truncate />}
        />
        {showProviderOrderNo && (
          <MetaRow
            label="支付宝业务号"
            value={<CopyText subtle value={entry.provider_order_no} label="支付宝业务号" truncate />}
          />
        )}
        {showMerchantOrderNo && (
          <MetaRow
            label="商户订单号"
            value={<CopyText subtle value={entry.merchant_order_no} label="商户订单号" truncate />}
          />
        )}
      </div>
      <Disclosure label="技术信息">
        <div className="flex flex-col">
          <MetaRow label="入库时间" value={preciseDateTime(entry.created_at)} tabular />
          <MetaRow
            label="记录 ID"
            value={<CopyText subtle value={entry.ledger_entry_id} label="记录 ID" truncate />}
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
              className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm"
            >
              <div className="flex min-w-0 flex-col gap-0.5">
                <div className="flex items-center gap-2">
                  <StatusPill
                    label={MATCH_STATUS_META[m.status]?.label ?? m.status}
                    tone={MATCH_STATUS_META[m.status]?.tone ?? "muted"}
                    size="xs"
                  />
                  <span className="truncate font-mono text-xs font-medium text-foreground">
                    {m.merchant_order_no}
                  </span>
                </div>
                <span className="truncate text-xs text-muted-foreground">
                  {m.site_name ?? m.api_client_id} · {m.product_name} ·{" "}
                  {MATCH_EVIDENCE_LABEL[m.evidence_type] ?? m.evidence_type}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  variant="ghost"
                  size="xs"
                  render={<Link to={`/orders/${encodeURIComponent(m.order_id)}`} />}
                  nativeButton={false}
                >
                  订单
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  render={
                    <Link to={`/reconciliation/matches/${encodeURIComponent(m.payment_match_id)}`} />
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
          const cMeta = CONFLICT_STATUS_META[c.status] ?? {
            label: c.status,
            tone: "muted" as const,
          };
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
                  <Link to={`/reconciliation/conflicts/${encodeURIComponent(c.conflict_id)}`} />
                }
                nativeButton={false}
              >
                去核对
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
      title={`来源副本 · ${entry.sources.length}`}
      description={
        entry.content_consistent ? "全部副本内容一致" : "检测到字段差异"
      }
    >
      <div className="overflow-hidden rounded-lg border bg-card">
        <Table containerLabel="流水来源副本">
          <TableHeader className="bg-muted">
            <TableRow className="hover:bg-transparent">
              <TableHead className="pl-4 text-xs">来源应用</TableHead>
              <TableHead className="text-xs">状态</TableHead>
              <TableHead className="text-right text-xs">金额</TableHead>
              <TableHead className="text-xs">入账时间</TableHead>
              <TableHead className="pr-4 text-right text-xs">明细</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {entry.sources.map((src) => {
              const spec = ledgerStateSpec(src.state);
              const accountHint =
                src.environment === "SANDBOX" ? "沙箱" : entry.alipay_account_name ?? null;
              return (
                <TableRow key={src.ledger_entry_id} className="h-11">
                  <TableCell className="pl-4 text-xs">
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
                      "text-xs text-muted-foreground tabular-nums",
                      timeDiffersAcrossSources && "bg-warning/45 text-foreground",
                    )}
                  >
                    {preciseDateTime(src.occurred_at ?? null)}
                  </TableCell>
                  <TableCell className="pr-4 text-right">
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() =>
                        setJsonTarget({
                          title: `来源副本 ${shortId(src.ledger_entry_id)}`,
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
                  {entry.direction && (
                    <>
                      <span
                        aria-hidden="true"
                        className="inline-block size-0.5 shrink-0 rounded-full bg-muted-foreground/55"
                      />
                      <span>{LEDGER_DIRECTION_LABEL[entry.direction] ?? entry.direction}</span>
                    </>
                  )}
                  {entry.occurred_at && (
                    <>
                      <span
                        aria-hidden="true"
                        className="inline-block size-0.5 shrink-0 rounded-full bg-muted-foreground/55"
                      />
                      <span>{preciseDateTime(entry.occurred_at)}</span>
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
                {(entry.other_account || entry.memo) && (
                  <p className="text-sm text-muted-foreground wrap-anywhere">
                    {entry.other_account ?? entry.memo}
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
          <div className="flex flex-col gap-3 border-b border-border/75 pb-4">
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

      <ManualSettlementDialog
        open={manualOpen && !staleEntry}
        onOpenChange={setManualOpen}
        ledgerEntryId={entry.ledger_entry_id}
        contextHint={`流水 ${shortId(entry.external_event_id)}（${money(entry.amount_cents)}）`}
      />

      <JsonDialog
        open={jsonTarget !== null}
        onOpenChange={(open) => !open && setJsonTarget(null)}
        title={jsonTarget?.title ?? "原始数据"}
        value={jsonTarget?.value}
      />
    </>
  );
}
