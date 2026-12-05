import { useEffect, useMemo, useState } from "react";
import { CalendarIcon, X } from "lucide-react";
import { zhCN } from "date-fns/locale";
import type { DateRange } from "react-day-picker";
import {
  beijingDate,
  createdDatePreset,
  createdDateRange,
} from "../../../../src/shared/created-dates";
import { useInMobileFilterSheet } from "@/components/admin/mobile-filter-sheet";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";

function parseYmd(value: string | null | undefined): Date | undefined {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const [y, m, d] = value.split("-").map(Number);
  if (!y || !m || !d) return undefined;
  return new Date(y, m - 1, d, 12, 0, 0);
}

function formatYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const PRESETS = [
  { id: "all", label: "全部时间" },
  { id: "today", label: "今天" },
  { id: "yesterday", label: "昨天" },
  { id: "7", label: "近 7 天" },
  { id: "30", label: "近 30 天" },
] as const;

function useWideCalendar(): boolean {
  const [wide, setWide] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(min-width: 1200px)").matches
      : true,
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia("(min-width: 1200px)");
    const onChange = () => setWide(mql.matches);
    onChange();
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);
  return wide;
}

export function DateRangeFilter({
  from,
  to,
  onChange,
  label = "日期",
  className,
}: {
  from: string | null | undefined;
  to: string | null | undefined;
  onChange: (next: { from: string | null; to: string | null }) => void;
  label?: string;
  className?: string;
}) {
  const inSheet = useInMobileFilterSheet();
  const [open, setOpen] = useState(false);
  const [customExpanded, setCustomExpanded] = useState(false);
  const [customError, setCustomError] = useState("");
  const todayStr = beijingDate();
  const todayDate = useMemo(() => parseYmd(todayStr) ?? new Date(), [todayStr]);

  const activePreset = useMemo(() => {
    if (!from && !to) return "all";
    for (const key of ["today", "yesterday", "7", "30"] as const) {
      const range = createdDatePreset(
        key === "7" ? 7 : key === "30" ? 30 : 1,
        key === "yesterday",
      );
      if (from === range.from && to === range.to) return key;
    }
    return "custom";
  }, [from, to]);

  const [draft, setDraft] = useState<DateRange | undefined>(() => ({
    from: parseYmd(from),
    to: parseYmd(to),
  }));

  const displayText = useMemo(() => {
    if (activePreset === "all") return label;
    const presetItem = PRESETS.find((item) => item.id === activePreset);
    if (presetItem) return `${label} · ${presetItem.label}`;
    if (from && to) return from === to ? from : `${from} ~ ${to}`;
    if (from) return `${from} 起`;
    if (to) return `至 ${to}`;
    return label;
  }, [activePreset, from, to, label]);

  function applyPreset(id: (typeof PRESETS)[number]["id"]) {
    if (id === "all") {
      onChange({ from: null, to: null });
      setDraft(undefined);
      setOpen(false);
      return;
    }
    const range = createdDatePreset(
      id === "7" ? 7 : id === "30" ? 30 : 1,
      id === "yesterday",
    );
    onChange({ from: range.from, to: range.to });
    setDraft({ from: parseYmd(range.from), to: parseYmd(range.to) });
    setOpen(false);
  }

  function applyCustom() {
    if (!draft?.from) {
      onChange({ from: null, to: null });
      setOpen(false);
      return;
    }
    const start = formatYmd(draft.from);
    const end = formatYmd(draft.to ?? draft.from);
    try {
      createdDateRange(start, end);
      onChange({ from: start, to: end });
      setOpen(false);
    } catch {
      // Keep popover open if invalid
    }
  }

  const hasValue = Boolean(from || to);
  const showCustomDates = customExpanded || activePreset === "custom";
  const wideCalendar = useWideCalendar();
  const defaultMonth = useMemo(() => {
    const anchor = draft?.from ?? todayDate;
    if (
      wideCalendar &&
      anchor.getFullYear() === todayDate.getFullYear() &&
      anchor.getMonth() === todayDate.getMonth()
    ) {
      return new Date(todayDate.getFullYear(), todayDate.getMonth() - 1, 1, 12, 0, 0);
    }
    return anchor;
  }, [draft?.from, todayDate, wideCalendar]);
  const zhNavLabels = useMemo(
    () => ({
      labelPrevious: () => "上个月",
      labelNext: () => "下个月",
    }),
    [],
  );

  if (inSheet) {
    const applyNativeDate = (nextFrom: string | null, nextTo: string | null) => {
      const s = nextFrom?.trim() || null;
      const e = nextTo?.trim() || null;
      if (!s && !e) {
        setCustomError("");
        onChange({ from: null, to: null });
        return;
      }
      const resolvedStart = s ?? e!;
      const resolvedEnd = e ?? s!;
      if (resolvedStart > resolvedEnd) {
        setCustomError("开始日期不能晚于结束日期");
        return;
      }
      try {
        createdDateRange(resolvedStart, resolvedEnd);
        setCustomError("");
        onChange({ from: resolvedStart, to: resolvedEnd });
      } catch {
        setCustomError("日期范围无效（需为北京时间且不超过今天）");
      }
    };

    return (
      <div className={cn("flex flex-col gap-2", className)} data-inline-filter={label}>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            {label}（北京时间）
          </span>
          {hasValue && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="h-7 px-2 text-xs text-muted-foreground"
              onClick={() => {
                setCustomExpanded(false);
                setCustomError("");
                applyPreset("all");
              }}
            >
              重置
            </Button>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {PRESETS.map((preset) => {
            const selected = !customExpanded && activePreset === preset.id;
            return (
              <Button
                key={preset.id}
                type="button"
                variant={selected ? "secondary" : "outline"}
                size="sm"
                aria-pressed={selected}
                onClick={() => {
                  setCustomExpanded(false);
                  setCustomError("");
                  applyPreset(preset.id);
                }}
                className={cn(
                  "min-h-9 rounded-full px-3 text-xs font-normal",
                  selected &&
                    "border-foreground/30 bg-foreground font-medium text-background hover:bg-foreground/90 hover:text-background",
                )}
              >
                {preset.label}
              </Button>
            );
          })}
          <Button
            type="button"
            variant={showCustomDates ? "secondary" : "outline"}
            size="sm"
            aria-pressed={showCustomDates}
            onClick={() => setCustomExpanded((v) => !v)}
            className={cn(
              "min-h-9 rounded-full px-3 text-xs font-normal",
              showCustomDates &&
                "border-foreground/30 bg-foreground font-medium text-background hover:bg-foreground/90 hover:text-background",
            )}
          >
            自定义
          </Button>
        </div>
        {showCustomDates && (
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 pt-1">
            <Input
              type="date"
              max={todayStr}
              aria-label={`${label}开始日期`}
              value={from ?? ""}
              onChange={(e) => applyNativeDate(e.target.value, to ?? null)}
              className="h-10 text-base tabular-nums"
            />
            <span className="text-xs text-muted-foreground">~</span>
            <Input
              type="date"
              max={todayStr}
              min={from ?? undefined}
              aria-label={`${label}结束日期`}
              value={to ?? ""}
              onChange={(e) => applyNativeDate(from ?? null, e.target.value)}
              className="h-10 text-base tabular-nums"
            />
          </div>
        )}
        {customError && <p className="text-xs text-destructive">{customError}</p>}
      </div>
    );
  }

  return (
    <div className={cn("inline-flex items-center", className)}>
      <Popover
        open={open}
        onOpenChange={(next) => {
          if (next) {
            setDraft({ from: parseYmd(from), to: parseYmd(to) });
          }
          setOpen(next);
        }}
      >
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={cn(
                "border-dashed font-normal",
                hasValue && "rounded-r-none border-r-0 border-solid bg-muted/45 font-medium",
              )}
            />
          }
        >
          <CalendarIcon data-icon="inline-start" className="text-muted-foreground" />
          <span className="tabular-nums">{displayText}</span>
        </PopoverTrigger>
        <PopoverContent
          align={wideCalendar ? "start" : "center"}
          className="w-auto max-w-[calc(100vw-1.5rem)] overflow-x-auto p-0"
        >
          <div className={cn("flex flex-col", wideCalendar && "flex-row")}>
            <div
              className={cn(
                "flex flex-row flex-wrap justify-center gap-1 border-b p-2",
                wideCalendar && "w-32 shrink-0 flex-col flex-nowrap justify-start border-r border-b-0",
              )}
            >
              {PRESETS.map((preset) => (
                <Button
                  key={preset.id}
                  type="button"
                  variant={activePreset === preset.id ? "secondary" : "ghost"}
                  size="sm"
                  className={cn("font-normal", wideCalendar ? "justify-start" : "px-2.5")}
                  onClick={() => applyPreset(preset.id)}
                >
                  {preset.label}
                </Button>
              ))}
            </div>
            <div className="flex min-w-0 flex-col items-stretch">
              <Calendar
                mode="range"
                locale={zhCN}
                labels={zhNavLabels}
                defaultMonth={defaultMonth}
                endMonth={todayDate}
                selected={draft}
                onSelect={setDraft}
                numberOfMonths={wideCalendar ? 2 : 1}
                disabled={{ after: todayDate }}
                className={cn(!wideCalendar && "mx-auto")}
              />
              <Separator />
              <div className="flex items-center justify-between gap-2 px-3 py-2">
                <span className="text-xs text-muted-foreground tabular-nums">
                  {draft?.from
                    ? `${formatYmd(draft.from)} ~ ${formatYmd(draft.to ?? draft.from)}`
                    : "点击选择起止日期（北京时间）"}
                </span>
                <div className="flex items-center gap-1.5">
                  {hasValue && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => applyPreset("all")}
                    >
                      重置
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="xs"
                    disabled={!draft?.from}
                    onClick={applyCustom}
                  >
                    应用
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </PopoverContent>
      </Popover>
      {hasValue && (
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          aria-label={`清除${label}筛选`}
          className="w-7 rounded-l-none bg-muted/45 px-0 text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={() => onChange({ from: null, to: null })}
        >
          <X className="size-3" />
        </Button>
      )}
    </div>
  );
}

export function SingleDatePicker({
  value,
  onChange,
  placeholder = "选择日期",
  maxDateStr,
  disabled = false,
  id,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  maxDateStr?: string;
  disabled?: boolean;
  id?: string;
}) {
  const [open, setOpen] = useState(false);
  const maxDate = useMemo(
    () => parseYmd(maxDateStr ?? beijingDate()) ?? new Date(),
    [maxDateStr],
  );
  const selected = useMemo(() => parseYmd(value), [value]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            id={id}
            type="button"
            variant="outline"
            disabled={disabled}
            className={cn(
              "w-full max-w-xs justify-start font-normal tabular-nums",
              !value && "text-muted-foreground",
            )}
          />
        }
      >
        <CalendarIcon data-icon="inline-start" className="text-muted-foreground" />
        {value || placeholder}
      </PopoverTrigger>
      <PopoverContent align="center" className="w-auto max-w-[calc(100vw-1.5rem)] p-0">
        <Calendar
          mode="single"
          locale={zhCN}
          labels={{
            labelPrevious: () => "上个月",
            labelNext: () => "下个月",
          }}
          selected={selected}
          defaultMonth={selected ?? maxDate}
          endMonth={maxDate}
          disabled={{ after: maxDate }}
          className="mx-auto"
          onSelect={(day) => {
            if (day) {
              onChange(formatYmd(day));
              setOpen(false);
            }
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
