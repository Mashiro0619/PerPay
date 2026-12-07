import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CalendarIcon, RotateCcwIcon, SearchIcon, XIcon } from "lucide-react";
import { zhCN } from "date-fns/locale";
import type { DateRange } from "react-day-picker";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Kbd } from "@/components/ui/kbd";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { beijingDate, createdDatePreset } from "../../../src/shared/created-dates";

/**
 * Pixel-exact toolbar control height (without radius override — safe for joined `ToggleGroupItem`).
 * Desktop (>= 768px): 32px (`h-8`), Mobile (< 768px): 36px (`h-9`).
 */
export const TOOLBAR_HEIGHT_CLS = "h-9! md:h-8!";

/**
 * Pixel-exact standalone toolbar control class:
 * Desktop (>= 768px): 32px (`h-8`), Mobile (< 768px): 36px (`h-9`), radius: 10px (`rounded-lg`).
 * `!` variants override Base UI attribute selectors (`data-[size=default]:h-10`) on SelectTrigger.
 */
export const TOOLBAR_CONTROL_CLS = "h-9! rounded-lg! md:h-8!";

export function PageToolbar({
  children,
  end,
  className,
}: {
  children: ReactNode;
  end?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center md:justify-between",
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        {children}
      </div>
      {end && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">{end}</div>
      )}
    </div>
  );
}

export function ToolbarSearch({
  value,
  onChange,
  placeholder = "搜索…",
  ariaLabel = "搜索",
  enableSlashShortcut = true,
  className,
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  enableSlashShortcut?: boolean;
  className?: string;
}) {
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    setDraft(value);
  }, [value]);

  useEffect(() => {
    if (draft === value) return;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      onChangeRef.current(draft);
    }, 260);
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [draft, value]);

  // Press `/` outside inputs/overlays to jump directly into the primary list search box.
  useEffect(() => {
    if (!enableSlashShortcut) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "/" ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.isComposing
      ) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (
        document.querySelector(
          '[data-slot="dialog-content"], [data-slot="alert-dialog-content"], [data-slot="sheet-content"], [data-slot="popover-content"], [data-slot="dropdown-menu-content"], [data-slot="select-content"]',
        )
      ) {
        return;
      }
      const input = inputRef.current;
      if (!input || input.offsetParent === null) return;
      const first = document.querySelector<HTMLInputElement>("main [data-toolbar-search]");
      if (first && first !== input) return;
      event.preventDefault();
      input.focus();
      input.select();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enableSlashShortcut]);

  return (
    <InputGroup
      className={cn(
        TOOLBAR_CONTROL_CLS,
        "w-full min-w-0 bg-background sm:w-56 xl:w-64",
        className,
      )}
    >
      <InputGroupAddon align="inline-start">
        <SearchIcon className="text-muted-foreground" aria-hidden="true" />
      </InputGroupAddon>
      <InputGroupInput
        ref={inputRef}
        data-toolbar-search=""
        value={draft}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing && draft !== value) {
            if (timerRef.current !== null) {
              window.clearTimeout(timerRef.current);
              timerRef.current = null;
            }
            onChangeRef.current(draft);
          } else if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (draft) {
              if (timerRef.current !== null) {
                window.clearTimeout(timerRef.current);
                timerRef.current = null;
              }
              setDraft("");
              if (value) onChangeRef.current("");
            } else {
              inputRef.current?.blur();
            }
          }
        }}
        placeholder={placeholder}
        aria-label={ariaLabel}
        className="h-full pr-1.5 text-base md:text-sm"
      />
      {draft ? (
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-xs"
            aria-label="清空搜索"
            onClick={() => {
              if (timerRef.current !== null) {
                window.clearTimeout(timerRef.current);
                timerRef.current = null;
              }
              setDraft("");
              onChange("");
              inputRef.current?.focus();
            }}
          >
            <XIcon aria-hidden="true" />
          </InputGroupButton>
        </InputGroupAddon>
      ) : (
        enableSlashShortcut &&
        !focused && (
          <InputGroupAddon align="inline-end" className="hidden shrink-0 pl-1 md:flex">
            <Kbd aria-hidden="true" className="h-4.5 min-w-4.5 px-1 text-[10px]">
              /
            </Kbd>
          </InputGroupAddon>
        )
      )}
    </InputGroup>
  );
}

export interface SelectOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
}

export function ToolbarSelect<T extends string>({
  value,
  onChange,
  items,
  ariaLabel,
  className,
  contentClassName,
}: {
  value: T;
  onChange: (value: T) => void;
  items: readonly SelectOption<T>[];
  ariaLabel: string;
  className?: string;
  contentClassName?: string;
}) {
  const selectItems = useMemo(
    () => items.map((item) => ({ value: item.value as string, label: item.label })),
    [items],
  );
  return (
    <Select
      items={selectItems}
      value={value}
      onValueChange={(next) => {
        if (typeof next === "string") onChange(next as T);
      }}
    >
      <SelectTrigger
        aria-label={ariaLabel}
        className={cn(TOOLBAR_CONTROL_CLS, "bg-background px-2.5 text-sm", className)}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="start" alignItemWithTrigger={false} className={cn("min-w-36", contentClassName)}>
        <SelectGroup>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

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
        <PopoverContent align="start" className="w-auto p-3">
          <div className="flex flex-col gap-3">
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
              selected={draft}
              onSelect={setDraft}
              disabled={todayMax ? { after: todayMax } : undefined}
              numberOfMonths={twoMonths ? 2 : 1}
              className="mx-auto"
            />
            <div className="flex items-center justify-between gap-2 border-t border-border/75 pt-2.5">
              <span className="text-xs text-muted-foreground">北京时间（UTC+8）</span>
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

export function ToolbarResetButton({
  visible,
  onReset,
}: {
  visible: boolean;
  onReset: () => void;
}) {
  if (!visible) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      onClick={onReset}
      className={cn(TOOLBAR_CONTROL_CLS, "px-2.5 text-muted-foreground hover:text-foreground")}
    >
      <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
      重置
    </Button>
  );
}
