import { useMemo, useState } from "react";
import { Check, PlusCircle, Search, SlidersHorizontal, X } from "lucide-react";
import { useInMobileFilterSheet } from "@/components/admin/mobile-filter-sheet";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";

export interface FacetedOption {
  value: string;
  label: string;
  hint?: string;
}

export function FacetedFilter({
  title,
  value,
  defaultValue = "",
  options,
  onChange,
  searchable = false,
}: {
  title: string;
  value: string;
  defaultValue?: string;
  options: readonly FacetedOption[];
  onChange: (next: string) => void;
  searchable?: boolean;
}) {
  const inSheet = useInMobileFilterSheet();
  const [open, setOpen] = useState(false);
  const [sheetSearch, setSheetSearch] = useState("");
  const [sheetExpanded, setSheetExpanded] = useState(false);
  const active = value !== defaultValue && Boolean(value);
  const selectedOption = options.find((opt) => opt.value === value);

  const filteredSheetOptions = useMemo(() => {
    if (!inSheet) return options;
    const needle = sheetSearch.trim().toLowerCase();
    if (!needle) return options;
    return options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(needle) ||
        (opt.hint?.toLowerCase().includes(needle) ?? false),
    );
  }, [inSheet, options, sheetSearch]);

  if (inSheet) {
    const showSearch = searchable || options.length > 8;
    const canCollapse = !sheetSearch && filteredSheetOptions.length > 10;
    const visibleOptions =
      canCollapse && !sheetExpanded
        ? filteredSheetOptions.slice(0, 10)
        : filteredSheetOptions;
    return (
      <div className="flex flex-col gap-2" data-inline-filter={title}>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            {title}
            {active && selectedOption ? ` · ${selectedOption.label}` : ""}
          </span>
          {active && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="h-7 px-2 text-xs text-muted-foreground"
              onClick={() => onChange(defaultValue)}
            >
              重置
            </Button>
          )}
        </div>
        {showSearch && (
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              value={sheetSearch}
              onChange={(e) => setSheetSearch(e.target.value)}
              placeholder={`搜索${title}…`}
              aria-label={`搜索${title}`}
              className="h-9 pl-8 text-base"
            />
          </div>
        )}
        <div className="flex flex-wrap gap-1.5">
          {visibleOptions.map((option) => {
            const isSelected = option.value === value;
            return (
              <Button
                key={option.value || "__all__"}
                type="button"
                variant={isSelected ? "secondary" : "outline"}
                size="sm"
                aria-pressed={isSelected}
                onClick={() =>
                  onChange(
                    isSelected && option.value !== defaultValue
                      ? defaultValue
                      : option.value,
                  )
                }
                className={cn(
                  "min-h-9 max-w-full rounded-full px-3 text-xs font-normal",
                  isSelected &&
                    "border-foreground/30 bg-foreground font-medium text-background hover:bg-foreground/90 hover:text-background",
                )}
              >
                <span className="truncate">{option.label}</span>
              </Button>
            );
          })}
          {visibleOptions.length === 0 && (
            <span className="py-1 text-xs text-muted-foreground">无匹配项</span>
          )}
        </div>
        {canCollapse && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="h-8 self-start px-2 text-xs text-muted-foreground"
            onClick={() => setSheetExpanded((v) => !v)}
          >
            {sheetExpanded ? "收起部分选项" : `展开全部（${filteredSheetOptions.length} 项）`}
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="inline-flex items-center">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={cn(
                "border-dashed font-normal",
                active && "rounded-r-none border-r-0 border-solid bg-muted/45",
              )}
            />
          }
        >
          <PlusCircle data-icon="inline-start" className="text-muted-foreground" />
          <span>{title}</span>
          {active && selectedOption && (
            <>
              <Separator orientation="vertical" className="mx-1 h-3.5 data-vertical:self-auto" />
              <Badge variant="secondary" className="rounded-md px-1.5 font-normal">
                {selectedOption.label}
              </Badge>
            </>
          )}
        </PopoverTrigger>
        <PopoverContent align="start" className="w-56 p-0">
          <Command>
            {(searchable || options.length > 7) && (
              <CommandInput placeholder={`搜索${title}…`} />
            )}
            <CommandList>
              <CommandEmpty>无匹配项</CommandEmpty>
              <CommandGroup>
                {options.map((option) => {
                  const isSelected = option.value === value;
                  return (
                    <CommandItem
                      key={option.value || "__all__"}
                      value={`${option.label} ${option.hint ?? ""}`}
                      onSelect={() => {
                        onChange(isSelected && option.value !== defaultValue ? defaultValue : option.value);
                        setOpen(false);
                      }}
                    >
                      <span
                        className={cn(
                          "flex size-4 shrink-0 items-center justify-center rounded-sm border border-primary/40",
                          isSelected
                            ? "border-primary bg-primary text-primary-foreground"
                            : "opacity-50 [&_svg]:invisible",
                        )}
                      >
                        <Check className="size-3" />
                      </span>
                      <span className="min-w-0 flex-1 truncate">{option.label}</span>
                      {option.hint && (
                        <span className="text-xs text-muted-foreground">{option.hint}</span>
                      )}
                    </CommandItem>
                  );
                })}
              </CommandGroup>
              {active && (
                <>
                  <CommandSeparator />
                  <CommandGroup>
                    <CommandItem
                      onSelect={() => {
                        onChange(defaultValue);
                        setOpen(false);
                      }}
                      className="justify-center text-center text-xs text-muted-foreground"
                    >
                      重置{title}筛选
                    </CommandItem>
                  </CommandGroup>
                </>
              )}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {active && (
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          aria-label={`清除${title}筛选`}
          className="w-7 rounded-l-none bg-muted/45 px-0 text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={() => onChange(defaultValue)}
        >
          <X className="size-3" />
        </Button>
      )}
    </div>
  );
}

export function AmountRangePopover({
  minCents,
  maxCents,
  onApply,
}: {
  minCents: string | null | undefined;
  maxCents: string | null | undefined;
  onApply: (next: { min_amount_cents: string | null; max_amount_cents: string | null }) => void;
}) {
  const inSheet = useInMobileFilterSheet();
  const [open, setOpen] = useState(false);
  const toYuan = (cents: string | null | undefined) => {
    if (!cents) return "";
    const num = Number(cents);
    return Number.isFinite(num) ? (num / 100).toFixed(num % 100 === 0 ? 0 : 2) : "";
  };
  const [minText, setMinText] = useState(() => toYuan(minCents));
  const [maxText, setMaxText] = useState(() => toYuan(maxCents));
  const [error, setError] = useState("");

  const hasFilter = Boolean(minCents || maxCents);

  function parseYuan(raw: string): number | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) return Number.NaN;
    return Math.round(Number(trimmed) * 100);
  }

  function submit() {
    const min = parseYuan(minText);
    const max = parseYuan(maxText);
    if (Number.isNaN(min) || Number.isNaN(max)) {
      setError("请输入有效金额（最多两位小数）");
      return;
    }
    if (min !== null && max !== null && min > max) {
      setError("最低金额不能大于最高金额");
      return;
    }
    setError("");
    onApply({
      min_amount_cents: min === null ? null : String(min),
      max_amount_cents: max === null ? null : String(max),
    });
    setOpen(false);
  }

  if (inSheet) {
    return (
      <div className="flex flex-col gap-2" data-inline-filter="金额区间">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">金额区间（元）</span>
          {(hasFilter || minText !== "" || maxText !== "") && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="h-7 px-2 text-xs text-muted-foreground"
              onClick={() => {
                setMinText("");
                setMaxText("");
                setError("");
                if (hasFilter) {
                  onApply({ min_amount_cents: null, max_amount_cents: null });
                }
              }}
            >
              清除
            </Button>
          )}
        </div>
        <div className="grid grid-cols-[1fr_auto_1fr_auto] items-center gap-2">
          <Input
            inputMode="decimal"
            placeholder="最低"
            aria-label="最低金额（元）"
            className="h-10 text-base"
            value={minText}
            onChange={(e) => {
              setMinText(e.target.value);
              if (error) setError("");
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") submit();
            }}
          />
          <span className="text-xs text-muted-foreground">~</span>
          <Input
            inputMode="decimal"
            placeholder="最高"
            aria-label="最高金额（元）"
            className="h-10 text-base"
            value={maxText}
            onChange={(e) => {
              setMaxText(e.target.value);
              if (error) setError("");
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") submit();
            }}
          />
          <Button type="button" variant="secondary" size="sm" className="h-10 px-3" onClick={submit}>
            应用
          </Button>
        </div>
        {error && <p className="text-xs text-destructive">{error}</p>}
      </div>
    );
  }

  return (
    <div className="inline-flex items-center">
      <Popover
        open={open}
        onOpenChange={(next) => {
          if (next) {
            setMinText(toYuan(minCents));
            setMaxText(toYuan(maxCents));
            setError("");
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
                hasFilter && "rounded-r-none border-r-0 border-solid bg-muted/45 font-medium",
              )}
            />
          }
        >
          <SlidersHorizontal data-icon="inline-start" className="text-muted-foreground" />
          <span className="tabular-nums">
            {hasFilter
              ? `金额 ¥${toYuan(minCents) || "0"} ~ ${toYuan(maxCents) ? `¥${toYuan(maxCents)}` : "不限"}`
              : "金额区间"}
          </span>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-64 p-3">
          <div className="flex flex-col gap-3">
            <div className="text-xs font-medium text-foreground">金额区间（元）</div>
            <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
              <Input
                inputMode="decimal"
                placeholder="最低"
                value={minText}
                onChange={(e) => {
                  setMinText(e.target.value);
                  if (error) setError("");
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") submit();
                }}
              />
              <span className="text-xs text-muted-foreground">~</span>
              <Input
                inputMode="decimal"
                placeholder="最高"
                value={maxText}
                onChange={(e) => {
                  setMaxText(e.target.value);
                  if (error) setError("");
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") submit();
                }}
              />
            </div>
            {error && <p className="text-xs text-destructive">{error}</p>}
            <div className="flex items-center justify-end gap-1.5">
              {(hasFilter || minText !== "" || maxText !== "") && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    setMinText("");
                    setMaxText("");
                    setError("");
                    if (hasFilter) {
                      onApply({ min_amount_cents: null, max_amount_cents: null });
                      setOpen(false);
                    }
                  }}
                >
                  清除
                </Button>
              )}
              <Button type="button" size="xs" onClick={submit}>
                确定
              </Button>
            </div>
          </div>
        </PopoverContent>
      </Popover>
      {hasFilter && (
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          aria-label="清除金额筛选"
          className="w-7 rounded-l-none bg-muted/45 px-0 text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={() => onApply({ min_amount_cents: null, max_amount_cents: null })}
        >
          <X className="size-3" />
        </Button>
      )}
    </div>
  );
}
