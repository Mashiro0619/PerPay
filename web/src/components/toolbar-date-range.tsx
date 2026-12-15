import { useEffect, useMemo, useState } from "react";
import { CalendarIcon, XIcon } from "lucide-react";
import { zhCN } from "date-fns/locale";
import type { DateRange } from "react-day-picker";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { TOOLBAR_HEIGHT_CLS } from "@/components/page-toolbar";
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
  const [twoMonths, setTwoMonths] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(min-width: 720px)").matches : false,
  );
  const [draft, setDraft] = useState<DateRange | undefined>(() =>
    from ? { from: isoToLocalDate(from), to: isoToLocalDate(to ?? from) } : undefined,
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(min-width: 720px)");
    const update = () => setTwoMonths(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (open) {
      setDraft(from ? { from: isoToLocalDate(from), to: isoToLocalDate(to ?? from) } : undefined);
    }
  }, [open, from, to]);

  const effectiveTo = to ?? from;
  const hasValue = Boolean(from);
  const display = hasValue
    ? from === effectiveTo
      ? from
      : `${from} 至 ${effectiveTo}`
    : label;

  const todayIso = open ? beijingDate() : "";
  const todayMax = useMemo(() => (todayIso ? isoToLocalDate(todayIso) : undefined), [todayIso]);
  const defaultMonth = useMemo(() => {
    const anchor = isoToLocalDate(from) ?? todayMax;
    if (!anchor) return undefined;
    if (
      twoMonths &&
      todayMax &&
      anchor.getFullYear() === todayMax.getFullYear() &&
      anchor.getMonth() === todayMax.getMonth()
    ) {
      return new Date(todayMax.getFullYear(), todayMax.getMonth() - 1, 1);
    }
    return new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  }, [from, todayMax, twoMonths]);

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
                hasValue && allowClear ? "rounded-l-lg! rounded-r-none!" : "rounded-lg!",
                !hasValue && "border-dashed text-muted-foreground",
                className,
              )}
            />
          }
        >
          <CalendarIcon data-icon="inline-start" aria-hidden="true" />
          <span className="truncate">{display}</span>
        </PopoverTrigger>
        <PopoverContent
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
                    const r = preset.range();
                    onChange(r.from, r.to);
                    setOpen(false);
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
              {draft?.from
                ? [localDateToIso(draft.from), localDateToIso(draft.to)].filter(Boolean).join(" 至 ")
                : "北京时间（UTC+8）"}
            </span>
            <div className="flex items-center gap-1.5">
              {allowClear && hasValue && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    setDraft(undefined);
                    onChange(undefined, undefined);
                    setOpen(false);
                  }}
                >
                  清除
                </Button>
              )}
              <Button
                type="button"
                size="xs"
                disabled={!draft?.from}
                onClick={() => {
                  const f = localDateToIso(draft?.from);
                  const t = localDateToIso(draft?.to ?? draft?.from);
                  if (f && t) {
                    onChange(f <= t ? f : t, f <= t ? t : f);
                    setOpen(false);
                  }
                }}
              >
                应用
              </Button>
            </div>
          </div>
        </PopoverContent>
      </Popover>
      {hasValue && allowClear && (
        <Button
          type="button"
          variant="outline"
          aria-label={`清除${label}`}
          onClick={() => {
            setDraft(undefined);
            onChange(undefined, undefined);
          }}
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
