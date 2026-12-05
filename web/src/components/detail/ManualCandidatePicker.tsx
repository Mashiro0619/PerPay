import { useId, useState } from "react";
import {
  ChevronRight,
  Clock,
  SearchX,
  Sparkles,
} from "lucide-react";
import { result, type ManualSettlementRecommendation } from "@/api/client";
import { dateTime, money } from "@/lib/format";
import { normalizeKeyword } from "@/lib/list-query";
import { cn } from "@/lib/utils";
import { useQuery } from "@/lib/workspace-query";
import { useWorkspaceApi } from "@/workspace";
import { TableSearchBar } from "@/components/admin/search-bar";
import { StatusPill } from "@/components/admin/status-pill";
import { CursorPagination } from "@/components/cursor-pagination";
import { ErrorNotice } from "@/components/request-state";
import { ShortId } from "@/components/short-id";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

interface Choice {
  id: string;
  title: string;
  subtitle: string;
  checkoutStatus?: "OPEN" | "CLOSED" | "EXPIRED";
  amount: number;
  occurredAt: string;
  memo?: string | null;
  accountName?: string | null;
  primaryIdentifier: readonly [label: string, value: string];
  secondaryIdentifier?: readonly [label: string, value: string];
  website?: string;
  websiteId?: string;
  recommendation: ManualSettlementRecommendation | null;
}

export type CandidateSelectionMeta = {
  subtitle: string;
  amountCents: number;
};

function formatTimeDistance(ms: number, overlap: boolean): string | null {
  if (!Number.isFinite(ms) || ms < 0) return null;
  const sec = Math.round(ms / 1000);
  if (sec === 0) return overlap ? null : "几乎同时";
  if (sec < 60) return `相差 ${sec} 秒`;
  const min = Math.round(sec / 60);
  if (min < 60) return `相差 ${min} 分钟`;
  const hrs = min / 60;
  if (hrs < 48) return `相差 ${hrs >= 10 ? Math.round(hrs) : hrs.toFixed(1)} 小时`;
  return `相差 ${Math.round(hrs / 24)} 天`;
}

const CHECKOUT_STATUS_META = {
  OPEN: { label: "收款中", tone: "warning" as const },
  CLOSED: { label: "已关闭", tone: "neutral" as const },
  EXPIRED: { label: "已过期", tone: "neutral" as const },
};

export function ManualCandidatePicker({
  kind,
  contextId,
  referenceAmountCents = null,
  disabled,
  onSelect,
}: {
  kind: "orders" | "ledger-entries";
  contextId: string;
  referenceAmountCents?: number | null;
  disabled: boolean;
  onSelect: (id: string, title: string, meta: CandidateSelectionMeta) => void;
}) {
  const api = useWorkspaceApi();
  const noun = kind === "orders" ? "订单" : "收入流水";
  const candidateNoun = kind === "orders" ? "订单" : "流水";
  const [draft, setDraft] = useState("");
  const [q, setQ] = useState("");
  const [view, setView] = useState<"recommended" | "all">(
    contextId ? "recommended" : "all",
  );
  const [trail, setTrail] = useState<Array<string | null>>([null]);
  const [error, setError] = useState("");
  const errorId = useId();
  const cursor = trail.at(-1);

  const query = useQuery({
    queryKey: ["manual-candidates", kind, contextId, view, q, cursor],
    enabled: !disabled,
    retry: false,
    staleTime: 0,
    queryFn: async ({
      signal,
    }): Promise<{ choices: Choice[]; next: string | null }> => {
      const base = { q, view, limit: 10, ...(cursor ? { cursor } : {}) };
      if (kind === "orders") {
        const response = await result(
          api.listManualSettlementOrders({
            signal,
            query: {
              ...base,
              ...(contextId ? { ledger_entry_id: contextId } : {}),
            },
          }),
        );
        return {
          next: response.page.next_cursor,
          choices: response.data.map(({ order, recommendation }): Choice => ({
            id: order.order_id,
            title: order.product_name,
            subtitle: `${money(order.payable_amount_cents)} · #${order.merchant_order_no}`,
            checkoutStatus: order.checkout_status,
            amount: order.payable_amount_cents,
            occurredAt: order.created_at,
            primaryIdentifier: ["商户单号", order.merchant_order_no],
            website: order.site_name ?? "名称不可用",
            websiteId: order.api_client_id,
            recommendation,
          })),
        };
      }
      const response = await result(
        api.listManualSettlementLedgerEntries({
          signal,
          query: { ...base, order_id: contextId },
        }),
      );
      return {
        next: response.page.next_cursor,
        choices: response.data.map(
          ({ ledger_entry: entry, recommendation }): Choice => {
            const payer = entry.other_account || "未提供交易对方";
            const primary: readonly [string, string] = entry.provider_order_no
              ? ["支付宝单号", entry.provider_order_no]
              : ["流水号", entry.external_event_id];
            const secondary: readonly [string, string] | undefined = entry.provider_order_no
              ? ["流水号", entry.external_event_id]
              : entry.merchant_order_no
                ? ["商户单号", entry.merchant_order_no]
                : undefined;
            return {
              id: entry.ledger_entry_id,
              title: `${money(entry.amount_cents)} · ${payer}`,
              subtitle: `${dateTime(entry.occurred_at)} · ${entry.provider_order_no ?? entry.external_event_id}`,
              amount: entry.amount_cents,
              occurredAt: entry.occurred_at,
              memo: entry.memo,
              accountName: entry.alipay_account_name,
              primaryIdentifier: primary,
              ...(secondary ? { secondaryIdentifier: secondary } : {}),
              recommendation,
            };
          },
        ),
      };
    },
  });

  function applySearch(rawValue: string) {
    if (disabled) return;
    try {
      const normalized = normalizeKeyword(rawValue);
      setError("");
      setDraft(normalized);
      setQ(normalized);
      setTrail([null]);
      const nextView = normalized ? "all" : view;
      setView(nextView);
      if (normalized === q && nextView === view && trail.length === 1) {
        void query.refetch();
      }
    } catch {
      setError("关键词最多 100 个字符。");
    }
  }

  function clearSearch() {
    setError("");
    setDraft("");
    setQ("");
    setTrail([null]);
  }

  const loading = query.isPending || query.isFetching;
  const choices = query.data?.choices ?? [];

  return (
    <section className="flex min-w-0 flex-col gap-3" aria-label={"选择" + noun}>
      {/* Unified compact toolbar: Segmented toggle + TableSearchBar */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        {contextId && (
          <ToggleGroup
            aria-label="候选记录范围"
            value={[view]}
            variant="outline"
            size="sm"
            spacing={0}
            className="shrink-0"
            onValueChange={(values) => {
              if (disabled || !values[0]) return;
              const next = values[0] as "recommended" | "all";
              setView(next);
              if (next === "recommended" && q) {
                setDraft("");
                setQ("");
              }
              setTrail([null]);
            }}
          >
            <ToggleGroupItem value="recommended" disabled={disabled} className="gap-1">
              <Sparkles className="size-3" aria-hidden="true" />
              智能推荐
            </ToggleGroupItem>
            <ToggleGroupItem value="all" disabled={disabled}>
              全部可关联
            </ToggleGroupItem>
          </ToggleGroup>
        )}

        <TableSearchBar
          value={draft}
          committedValue={q}
          placeholder={
            kind === "orders"
              ? "搜索商品名、商户单号或金额…"
              : "搜索支付宝单号、付款人或金额…"
          }
          className="min-w-0 flex-1 sm:w-auto sm:max-w-none"
          onChange={(next) => {
            setDraft(next);
            if (error) setError("");
          }}
          onSubmit={applySearch}
          onClear={clearSearch}
        />
      </div>

      {error && <FieldError id={errorId}>{error}</FieldError>}

      <ErrorNotice error={query.error} retry={() => void query.refetch()} />

      {loading ? (
        <div
          className="flex flex-col gap-2"
          aria-busy="true"
          aria-label={"正在查找可关联" + noun}
        >
          <Skeleton className="h-[5.25rem] w-full rounded-xl" />
          <Skeleton className="h-[5.25rem] w-full rounded-xl" />
          <Skeleton className="h-[5.25rem] w-full rounded-xl" />
        </div>
      ) : !query.isError && query.data ? (
        choices.length > 0 ? (
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span>
                {view === "recommended" && contextId
                  ? `按同金额优先推荐，点击任意${candidateNoun}进入核对`
                  : kind === "orders" && !contextId
                    ? "点击任意订单继续选择流水"
                    : `点击任意${candidateNoun}进入核对`}
              </span>
              <span className="tabular-nums">本页 {choices.length} 条</span>
            </div>

            <div className="flex min-w-0 flex-col gap-2" data-manual-candidate-list>
              {choices.map((choice) => {
                const duplicateSite =
                  Boolean(choice.websiteId) &&
                  (choice.website === "名称不可用" ||
                    choices.some(
                      (other) =>
                        other.website === choice.website &&
                        other.websiteId !== choice.websiteId,
                    ));
                const amountDiff =
                  referenceAmountCents !== null
                    ? choice.amount - referenceAmountCents
                    : null;
                const exactAmount =
                  Boolean(choice.recommendation?.amount_match) ||
                  (amountDiff !== null && amountDiff === 0);
                const distanceLabel = choice.recommendation
                  ? formatTimeDistance(
                      choice.recommendation.time_distance_milliseconds,
                      Boolean(choice.recommendation.time_window_overlap),
                    )
                  : null;
                const checkoutMeta = choice.checkoutStatus
                  ? CHECKOUT_STATUS_META[choice.checkoutStatus]
                  : null;
                const headingText =
                  kind === "orders"
                    ? choice.title
                    : choice.title.split(" · ").slice(1).join(" · ") || choice.title;

                return (
                  <Button
                    key={choice.id}
                    type="button"
                    variant="ghost"
                    disabled={disabled}
                    aria-label={
                      `选择${noun}：${choice.title}` +
                      (choice.website ? ` · ${choice.website}` : "")
                    }
                    onClick={() =>
                      onSelect(choice.id, choice.title, {
                        subtitle: choice.subtitle,
                        amountCents: choice.amount,
                      })
                    }
                    className={cn(
                      "group/candidate flex h-auto w-full min-w-0 flex-col items-stretch justify-start gap-2 rounded-xl border border-border bg-card px-3.5 py-3 text-left font-normal whitespace-normal transition-colors hover:border-foreground/25 hover:bg-muted/35 dark:hover:bg-muted/30",
                      choice.recommendation?.amount_match &&
                        choice.recommendation.time_window_overlap &&
                        "border-emerald-500/35 bg-emerald-500/[0.03]",
                    )}
                  >
                    {/* Top row: Primary name + badges | Amount */}
                    <div className="flex min-w-0 items-start justify-between gap-3">
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                        <span
                          className="min-w-0 truncate text-sm font-semibold text-foreground"
                          title={headingText}
                        >
                          {headingText}
                        </span>
                        {checkoutMeta && (
                          <StatusPill tone={checkoutMeta.tone}>
                            {checkoutMeta.label}
                          </StatusPill>
                        )}
                        {choice.recommendation?.amount_match && (
                          <StatusPill
                            tone={
                              choice.recommendation.time_window_overlap
                                ? "success"
                                : "warning"
                            }
                          >
                            {choice.recommendation.time_window_overlap
                              ? "同金额 · 时窗匹配"
                              : "同金额 · 跨时窗"}
                          </StatusPill>
                        )}
                      </div>

                      <div className="flex shrink-0 flex-col items-end">
                        <span
                          className={cn(
                            "text-sm font-semibold tracking-tight tabular-nums sm:text-[15px]",
                            exactAmount
                              ? "text-emerald-700 dark:text-emerald-400"
                              : "text-foreground",
                          )}
                        >
                          {money(choice.amount)}
                        </span>
                        {amountDiff !== null && amountDiff !== 0 && (
                          <span className="text-[10px] font-medium text-amber-700 tabular-nums dark:text-amber-400">
                            {amountDiff > 0 ? "+" : "-"}
                            {money(Math.abs(amountDiff))}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Middle row: Timestamp, site/account, memo, time distance */}
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                      <span className="inline-flex shrink-0 items-center gap-1 tabular-nums">
                        <Clock className="size-3 shrink-0" aria-hidden="true" />
                        {dateTime(choice.occurredAt)}
                      </span>
                      {distanceLabel && (
                        <span className="shrink-0 tabular-nums">· {distanceLabel}</span>
                      )}
                      {choice.website && (
                        <span className="max-w-44 truncate" title={choice.websiteId}>
                          · {choice.website}
                          {duplicateSite && choice.websiteId && (
                            <>
                              {" "}
                              (<ShortId value={choice.websiteId} />)
                            </>
                          )}
                        </span>
                      )}
                      {choice.accountName && (
                        <span className="max-w-36 truncate">· {choice.accountName}</span>
                      )}
                      {choice.memo && (
                        <span
                          className="min-w-0 truncate text-foreground/75"
                          title={choice.memo}
                        >
                          · 备注：{choice.memo}
                        </span>
                      )}
                    </div>

                    {/* Bottom row: Compact monospace identifiers + trailing action cue */}
                    <div className="flex min-w-0 items-center justify-between gap-2 pt-0.5">
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 overflow-hidden">
                        <Badge
                          variant="secondary"
                          className="h-5 max-w-full min-w-0 rounded-md px-1.5 font-mono text-[10px] font-normal text-muted-foreground"
                          title={`${choice.primaryIdentifier[0]}：${choice.primaryIdentifier[1]}`}
                        >
                          <span className="truncate">
                            {choice.primaryIdentifier[0]} {choice.primaryIdentifier[1]}
                          </span>
                        </Badge>
                        {choice.secondaryIdentifier && (
                          <Badge
                            variant="outline"
                            className="hidden h-5 max-w-48 min-w-0 rounded-md px-1.5 font-mono text-[10px] font-normal text-muted-foreground sm:inline-flex"
                            title={`${choice.secondaryIdentifier[0]}：${choice.secondaryIdentifier[1]}`}
                          >
                            <span className="truncate">
                              {choice.secondaryIdentifier[1]}
                            </span>
                          </Badge>
                        )}
                      </div>

                      <span className="inline-flex shrink-0 items-center gap-0.5 text-xs font-medium text-muted-foreground transition-colors group-hover/candidate:text-foreground">
                        选择
                        <ChevronRight className="size-3.5" aria-hidden="true" />
                      </span>
                    </div>
                  </Button>
                );
              })}
            </div>

            <div className="pt-1 empty:hidden">
              <CursorPagination
                page={trail.length}
                count={choices.length}
                hasNext={Boolean(query.data.next)}
                pending={disabled || query.isFetching}
                onPrevious={() =>
                  setTrail((current) =>
                    current.length > 1 ? current.slice(0, -1) : current,
                  )
                }
                onNext={() => {
                  if (query.data?.next) {
                    setTrail((current) => [...current, query.data!.next]);
                  }
                }}
              />
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center gap-3 rounded-xl border bg-muted/20 px-5 py-9 text-center">
            <div
              aria-hidden="true"
              className="flex size-10 items-center justify-center rounded-xl border bg-background text-muted-foreground"
            >
              {view === "recommended" && contextId ? (
                <Sparkles className="size-4.5" />
              ) : (
                <SearchX className="size-4.5" />
              )}
            </div>
            <div className="flex max-w-xs flex-col gap-1">
              <p className="text-sm font-medium text-foreground">
                {view === "recommended" && contextId
                  ? `暂无同金额推荐${candidateNoun}`
                  : `没有找到可关联的${noun}`}
              </p>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {view === "recommended" && contextId
                  ? "智能推荐仅筛选应付金额完全一致的未关联记录；如存在尾数偏差或迟付，可切换到全部列表检索。"
                  : "请尝试更换关键词；已完成关联或不可核销的记录不会出现在此列表中。"}
              </p>
            </div>
            {view === "recommended" && contextId ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setView("all");
                  setTrail([null]);
                }}
              >
                切换到「全部可关联」
              </Button>
            ) : q ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={clearSearch}
              >
                清空搜索条件
              </Button>
            ) : null}
          </div>
        )
      ) : null}
    </section>
  );
}
