import { memo, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { EyeIcon } from "lucide-react";
import { cn } from "cn";
import { beijingDate } from "../../../../src/shared/created-dates";
import type { AdminWorkItem } from "@/api/client";
import { CompactId } from "@/components/copy-text";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { compactDateTime, money, preciseDateTime } from "@/lib/format";
import {
  CONFLICT_TYPE_LABEL,
  EXCEPTION_TYPE_LABEL,
  webhookErrorLabel,
  webhookEventLabel,
} from "@/lib/labels";

const TONE_DOT_CLS: Record<"danger" | "warning" | "muted", string> = {
  danger: "bg-danger-foreground",
  warning: "bg-warning-foreground",
  muted: "bg-muted-foreground/60",
};

export function itemKey(item: Pick<AdminWorkItem, "type" | "resource_id">): string {
  return `${item.type}:${item.resource_id}`;
}

function itemSummary(item: AdminWorkItem): {
  title: string;
  tone: "danger" | "warning" | "muted";
  diag?: string;
} {
  if (item.type === "FINANCIAL_EXCEPTION") {
    return {
      title: EXCEPTION_TYPE_LABEL[item.exception_type] ?? item.exception_type,
      tone: item.ended ? "muted" : "warning",
    };
  }
  if (item.type === "LEDGER_CONFLICT") {
    return {
      title: CONFLICT_TYPE_LABEL[item.conflict_type] ?? item.conflict_type,
      tone: item.ended ? "muted" : "danger",
    };
  }
  const retrying = item.status === "RETRY_WAIT";
  const diagParts = [
    item.last_error_code ? webhookErrorLabel(item.last_error_code) : null,
    item.attempt_count > 0 ? `${item.attempt_count} 次` : null,
    retrying && !item.ended && item.next_attempt_at ? `下次重试 ${compactDateTime(item.next_attempt_at)}` : null,
  ].filter(Boolean);
  return {
    title: `${item.ended ? "通知已结束" : retrying ? "通知待重试" : "通知失败"} · ${webhookEventLabel(item.event_type)}`,
    tone: item.ended ? "muted" : retrying ? "warning" : "danger",
    diag: diagParts.length > 0 ? diagParts.join(" · ") : undefined,
  };
}

function itemRefText(item: AdminWorkItem): string {
  if (item.order_summary?.merchant_order_no) return item.order_summary.merchant_order_no;
  if (item.type === "LEDGER_CONFLICT" && item.external_event_id) {
    return item.external_event_id;
  }
  return item.resource_id;
}

function itemScopeCaption(
  item: AdminWorkItem,
  siteId: string | null,
  siteName: (id?: string | null) => string,
): string | null {
  if (siteId) return null;
  if (item.order_summary?.site_name) return item.order_summary.site_name;
  if (item.order_summary?.api_client_id) return siteName(item.order_summary.api_client_id);
  if (item.type === "LEDGER_CONFLICT" || item.type === "FINANCIAL_EXCEPTION") return "全局账本";
  return "未关联网站";
}

export function useWorkRows(
  rows: readonly AdminWorkItem[], ignoring: boolean, demoReadOnly: boolean,
  siteId: string | null, siteName: (id?: string | null) => string,
) {
  const today = beijingDate();
  return useMemo(() => rows.map(row => {
    const key = itemKey(row);
    const enabled = !demoReadOnly && (ignoring || !row.ended);
    const time = ignoring ? row.actionable_at : row.ignored_at;
    return {
      row,
      key,
      enabled,
      summary: itemSummary(row),
      refText: itemRefText(row),
      scopeLabel: itemScopeCaption(row, siteId, siteName),
      timestamp: preciseDateTime(time),
      timeLabel: compactDateTime(time),
    };
  }), [rows, ignoring, siteId, siteName, demoReadOnly, today]);
}

type Entry = ReturnType<typeof useWorkRows>[number];
type RowActions = {
  selectAt: (index: number, source: "row") => void;
  toggleOne: (key: string) => void;
  restore: (row: AdminWorkItem) => void;
};

export function RestoreButton({ pending, locked, onRestore }: {
  pending: boolean;
  locked: boolean;
  onRestore: () => void;
}) {
  const Icon = pending ? Spinner : EyeIcon;
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      disabled={locked}
      onClick={onRestore}
    >
      <Icon data-icon="inline-start" aria-hidden="true" />
      恢复提醒
    </Button>
  );
}

type RowOptions = {
  isDesktopSplit: boolean;
  isPlaceholder: boolean;
  canSelect: boolean;
  locked: boolean;
  ignoring: boolean;
};

export function WorkItemQueue({
  queue, loading, selected, activeKey, busyKey, actions, ...options
}: RowOptions & {
  queue: readonly Entry[];
  loading: boolean;
  selected: ReadonlySet<string>;
  activeKey: string | null;
  busyKey: string | null;
  actions: RowActions;
}) {
  // Event handlers must see the last committed page, including its current
  // site and selection. A speculative render must not retarget a click.
  const committed = useRef(actions);
  useLayoutEffect(() => { committed.current = actions; });
  if (loading) {
    return Array.from({ length: options.isDesktopSplit ? 7 : 4 }, (_, index) => (
      <div key={index} className={cn("flex flex-col gap-2", options.isDesktopSplit ? "px-3.5 py-3" : "p-3")}>
        <Skeleton className={options.isDesktopSplit ? "h-4 w-40" : "h-4 w-36"} />
        <Skeleton className={options.isDesktopSplit ? "h-3 w-52" : "h-3.5 w-48"} />
      </div>
    ));
  }
  return queue.map((entry, index) => (
    <WorkItemRow
      key={entry.key}
      {...options}
      entry={entry}
      index={index}
      checked={entry.enabled && selected.has(entry.key)}
      current={options.isDesktopSplit && activeKey === entry.key}
      pending={busyKey === entry.key}
      actions={committed}
    />
  ));
}

const WorkItemRow = memo(function WorkItemRow({
  entry, index, checked, current, pending, actions, isDesktopSplit, isPlaceholder, canSelect, locked, ignoring,
}: RowOptions & {
  entry: Entry;
  index: number;
  checked: boolean;
  current: boolean;
  pending: boolean;
  actions: RefObject<RowActions>;
}) {
  const { row, key, summary, refText, scopeLabel, enabled, timestamp, timeLabel } = entry;
  const amount = row.order_summary?.payable_amount_cents;
  const title = (
    <span className={isDesktopSplit
      ? "inline-flex min-w-0 items-center gap-1.5 text-sm font-medium text-foreground"
      : "col-start-1 row-start-1 flex min-w-0 grow basis-[7rem] items-center gap-1.5 text-sm font-medium text-foreground"
    }>
      <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", TONE_DOT_CLS[summary.tone])} />
      <span className={isDesktopSplit ? "truncate" : "wrap-anywhere"}>{summary.title}</span>
    </span>
  );
  const caption = [summary.diag, scopeLabel].filter(Boolean).join(" · ");
  const content = (
    <>
      {canSelect && (
        <div className={isDesktopSplit
          ? "flex shrink-0 items-start pt-2.5 pr-2 pl-3"
          : "flex w-9 shrink-0 items-start justify-center pt-3.5"
        }>
          <Checkbox
            checked={checked}
            disabled={locked || !enabled}
            onCheckedChange={() => enabled && actions.current.toggleOne(key)}
            aria-label={`选择 ${summary.title} ${refText}`}
          />
        </div>
      )}
      <Button
        type="button"
        variant="ghost"
        disabled={isPlaceholder}
        data-detail-trigger={key}
        aria-current={current ? "true" : undefined}
        onClick={() => actions.current.selectAt(index, "row")}
        className={cn(
          isDesktopSplit
            ? "flex h-auto min-w-0 flex-1 flex-col items-stretch justify-start gap-0.5 rounded-none border-0 py-2.5 pr-3 text-left font-normal whitespace-normal hover:bg-transparent focus-visible:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            : "grid h-auto min-w-0 flex-1 grid-cols-1 items-center gap-x-2 gap-y-1 rounded-none border-0 py-3 pr-3 text-left text-xs font-normal whitespace-normal text-muted-foreground tabular-nums hover:bg-muted/35 active:bg-muted/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring @min-[36rem]/main:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_auto] @min-[36rem]/main:gap-x-5",
          canSelect ? "pl-0" : "pl-3",
        )}
      >
        {isDesktopSplit ? (
          <>
            <span className="flex items-center justify-between gap-2">
              {title}
              {amount != null ? (
                <span className="shrink-0 text-xs font-semibold text-foreground tabular-nums">
                  应付 {money(amount)}
                </span>
              ) : row.ended ? (
                <Badge variant="outline" className="h-4 px-1 text-[10px]">已结束</Badge>
              ) : null}
            </span>
            <span className="flex items-center justify-between gap-2 pl-3 text-xs text-muted-foreground tabular-nums">
              <CompactId value={refText} className="text-[11.5px]" />
              <span title={timestamp} className="shrink-0 text-[11px]">{timeLabel}</span>
            </span>
            {caption && <span className="truncate pl-3 text-[11px] text-muted-foreground">{caption}</span>}
          </>
        ) : (
          <>
            <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 @min-[36rem]/main:contents">
              {title}
              {amount != null && (
                <span className="col-start-3 row-start-1 ml-auto max-w-full text-right">
                  应付 <span className="text-sm font-semibold whitespace-nowrap text-foreground">{money(amount)}</span>
                </span>
              )}
            </span>
            <span className="col-span-full row-start-2 flex min-w-0 items-center justify-between gap-2 @min-[36rem]/main:contents">
              <CompactId value={refText} className="col-start-1 row-start-2" />
              <span
                title={timestamp}
                className="col-start-3 row-start-2 shrink-0 text-right text-[11px] @min-[36rem]/main:text-xs"
              >
                {!ignoring && "忽略于 "}{timeLabel}
              </span>
            </span>
            {(scopeLabel || summary.diag || row.ended) && (
              <span className="col-span-full flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 @min-[36rem]/main:col-span-1 @min-[36rem]/main:col-start-2 @min-[36rem]/main:row-span-2 @min-[36rem]/main:row-start-1 @min-[36rem]/main:flex-col @min-[36rem]/main:items-start">
                {scopeLabel && <span title={scopeLabel} className="max-w-full truncate">{scopeLabel}</span>}
                {summary.diag && <span className="wrap-anywhere">{summary.diag}</span>}
                {row.ended && <Badge variant="outline" className="text-xs">已结束</Badge>}
              </span>
            )}
          </>
        )}
      </Button>
    </>
  );

  if (isDesktopSplit) {
    return (
      <div
        className={cn(
          "flex items-stretch border-l-2 border-l-transparent transition-colors",
          current ? "border-l-foreground bg-card dark:bg-muted/45" : "hover:bg-muted/40",
        )}
      >
        {content}
      </div>
    );
  }
  return (
    <div
      className={cn("flex flex-col transition-colors", checked && "bg-muted/50", isPlaceholder && "opacity-60")}
    >
      <div className="flex items-stretch">{content}</div>
      {!isPlaceholder && !ignoring && enabled && (
        <div className="flex justify-end border-t border-border/70 px-3.5 py-2">
          <RestoreButton locked={locked} pending={pending} onRestore={() => actions.current.restore(row)} />
        </div>
      )}
    </div>
  );
});
