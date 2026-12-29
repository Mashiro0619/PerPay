import { useEffect, useMemo, useState } from "react";
import { CalendarIcon, XIcon } from "lucide-react";
import { zhCN } from "date-fns/locale";
import type { DateRange } from "react-day-picker";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverPanel, PopoverPortal, PopoverTrigger } from "@/components/ui/popover";
import { TOOLBAR_HEIGHT_CLS } from "@/components/page-toolbar";
import { useMediaQuery } from "@/hooks/use-mobile";
import { beijingDate, createdDatePreset } from "../../../src/shared/created-dates";

function isoToLocalDate(iso: string | undefined): Date | undefined {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return undefined;
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return undefined;
  return new Date(y, m - 1, d);
}

function localDateToIso(date: Date | undefined): string | undefined {
  if (!date || Number.isNaN(date.getTime())) return undefined;
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const DATE_RANGE_PRESETS = [
  { label: "今天", range: () => createdDatePreset(1) },
  { label: "昨天", range: () => createdDatePreset(1, true) },
  { label: "近 7 天", range: () => createdDatePreset(7) },
  { label: "近 30 天", range: () => createdDatePreset(30) },
  { label: "近 90 天", range: () => createdDatePreset(90) },
] as const;

export function ToolbarDateRange({
  from,
  to,
  onChange,
  label = "日期范围",
  allowClear = true,
  className,
}: {
  from?: string;
  to?: string;
  onChange: (from: string | undefined, to: string | undefined) => void;
  label?: string;
  allowClear?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const effectiveTo = to ?? from;
  const canClear = allowClear && Boolean(from);
  const display = from && from !== effectiveTo ? `${from} 至 ${effectiveTo}` : from || label;
  function commit(from: string | undefined, to: string | undefined) {
    onChange(from, to);
    setOpen(false);
  }

  return (
    <div className="inline-flex max-w-full items-center">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant="outline"
              className={cn(
                TOOLBAR_HEIGHT_CLS,
                "max-w-full justify-start gap-1.5 bg-background px-2.5 font-normal tabular-nums",
                canClear ? "rounded-l-lg! rounded-r-none!" : "rounded-lg!",
                !from && "border-dashed text-muted-foreground",
                className,
              )}
            />
          }
        >
          <CalendarIcon data-icon="inline-start" aria-hidden="true" />
          <span className="truncate">{display}</span>
        </PopoverTrigger>
        <PopoverPortal>
          <DateRangePanel from={from} to={to} open={open} canClear={canClear} commit={commit} />
        </PopoverPortal>
      </Popover>
      {canClear && (
        <Button
          type="button"
          variant="outline"
          aria-label={`清除${label}`}
          onClick={() => commit(undefined, undefined)}
          className={cn(
            TOOLBAR_HEIGHT_CLS,
            "-ml-px w-8 shrink-0 rounded-l-none! rounded-r-lg! bg-background px-0 text-muted-foreground hover:text-foreground",
          )}
        >
          <XIcon className="size-3.5" aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}

function DateRangePanel({ from, to, open, canClear, commit }: {
  from: string | undefined;
  to: string | undefined;
  open: boolean;
  canClear: boolean;
  commit: (from: string | undefined, to: string | undefined) => void;
}) {
  const twoMonths = useMediaQuery("(min-width: 720px)");
  const initialRange = useMemo(
    () => from ? { from: isoToLocalDate(from), to: isoToLocalDate(to ?? from) } : undefined,
    [from, to],
  );
  const [draft, setDraft] = useState<DateRange | undefined>(initialRange);

  useEffect(() => {
    if (open) setDraft(initialRange);
  }, [open, initialRange]);

  const todayIso = open ? beijingDate() : "";
  const todayMax = useMemo(() => isoToLocalDate(todayIso), [todayIso]);
  const defaultMonth = useMemo(() => {
    const anchor = initialRange?.from ?? todayMax;
    if (!anchor) return undefined;
    const showPrevious = twoMonths && todayMax &&
      anchor.getFullYear() === todayMax.getFullYear() && anchor.getMonth() === todayMax.getMonth();
    return new Date(anchor.getFullYear(), anchor.getMonth() - (showPrevious ? 1 : 0), 1);
  }, [initialRange, todayMax, twoMonths]);

  const start = localDateToIso(draft?.from);
  const end = localDateToIso(draft?.to);

  function clear() {
    setDraft(undefined);
    commit(undefined, undefined);
  }

  function apply() {
    const last = draft?.to ? end : start;
    if (!start || !last) return;
    if (start <= last) commit(start, last);
    else commit(last, start);
  }

  return (
    <PopoverPanel
      align={twoMonths ? "start" : "center"}
      className="w-auto max-w-[calc(100vw-1.5rem)] overflow-hidden p-0"
    >
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain p-3">
        <div className="flex flex-wrap gap-1.5">
          {DATE_RANGE_PRESETS.map((preset) => (
            <Button
              key={preset.label}
              type="button"
              variant="secondary"
              size="xs"
              onClick={() => {
                const range = preset.range();
                commit(range.from, range.to);
              }}
            >
              {preset.label}
            </Button>
          ))}
        </div>
        <Calendar
          mode="range"
          locale={zhCN}
          defaultMonth={defaultMonth}
          endMonth={todayMax}
          selected={draft}
          onSelect={setDraft}
          disabled={todayMax ? { after: todayMax } : undefined}
          numberOfMonths={twoMonths ? 2 : 1}
          className="mx-auto"
        />
      </div>
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border/75 px-3 py-2.5">
        <span className="text-xs text-muted-foreground">
          {start ? [start, end].filter(Boolean).join(" 至 ") : "北京时间（UTC+8）"}
        </span>
        <div className="flex items-center gap-1.5">
          {canClear && (
            <Button type="button" variant="ghost" size="xs" onClick={clear}>
              清除
            </Button>
          )}
          <Button type="button" size="xs" disabled={!draft?.from} onClick={apply}>
            应用
          </Button>
        </div>
      </div>
    </PopoverPanel>
  );
}
