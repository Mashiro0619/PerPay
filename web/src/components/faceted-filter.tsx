import { useMemo, useRef, useState } from "react";
import { CheckIcon, ChevronDownIcon, PlusCircleIcon, XIcon } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { TOOLBAR_CONTROL_CLS, TOOLBAR_HEIGHT_CLS } from "./page-toolbar";

export interface FacetOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
}

/**
 * Calm single-select faceted filter pill:
 * - Inactive: dashed outline trigger (`+ 网站`).
 * - Active: split chip (`网站 | 示例网站 A` + joined `×` clear button).
 * - Automatically enables instant search when there are more than 6 options.
 */
export function FacetedFilter<T extends string>({
  label,
  value,
  allValue,
  options,
  onChange,
  hideIfSingle = false,
  className,
}: {
  label: string;
  value: T;
  allValue: T;
  options: readonly FacetOption<T>[];
  onChange: (next: T) => void;
  hideIfSingle?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const cmdRef = useRef<HTMLDivElement | null>(null);
  const selectable = options.filter((o) => o.value !== allValue);
  const isActive = value !== allValue;
  const activeLabel = selectable.find((o) => o.value === value)?.label ?? (isActive ? value : undefined);
  const searchable = selectable.length > 6;

  if (hideIfSingle && !isActive && selectable.length <= 1) return null;

  return (
    <div className={cn("inline-flex shrink-0 items-center", className)}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={cn(
                TOOLBAR_HEIGHT_CLS,
                "gap-1.5 rounded-lg! px-2.5 text-xs font-medium",
                isActive
                  ? "rounded-r-none! border-r-0 border-border bg-secondary text-foreground hover:bg-secondary/80"
                  : "border-dashed text-muted-foreground hover:border-foreground/30 hover:text-foreground",
              )}
            />
          }
        >
          {!isActive && <PlusCircleIcon className="size-3.5" aria-hidden="true" />}
          <span className="sr-only">筛选</span>
          <span>{label}</span>
          {isActive && activeLabel && (
            <>
              <span aria-hidden="true" className="h-3.5 w-px bg-border" />
              <span className="max-w-[120px] truncate text-foreground">{activeLabel}</span>
            </>
          )}
        </PopoverTrigger>
        <PopoverContent
          align="start"
          initialFocus={searchable ? undefined : cmdRef}
          className="w-56 p-0"
        >
          <Command ref={cmdRef} tabIndex={searchable ? undefined : -1}>
            {searchable && <CommandInput placeholder={`搜索${label}…`} />}
            <CommandList className="max-h-60">
              <CommandEmpty>无匹配项</CommandEmpty>
              <CommandGroup>
                {selectable.map((opt) => {
                  const selected = opt.value === value;
                  return (
                    <CommandItem
                      key={opt.value}
                      value={`${opt.label} ${opt.value}`}
                      onSelect={() => {
                        onChange(selected ? allValue : opt.value);
                        setOpen(false);
                      }}
                    >
                      <span className="min-w-0 flex-1 truncate">{opt.label}</span>
                      {selected && <CheckIcon className="ml-auto size-4 shrink-0" aria-hidden="true" />}
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {isActive && (
        <Button
          type="button"
          variant="outline"
          size="icon-xs"
          aria-label={`清除${label}筛选`}
          onClick={() => onChange(allValue)}
          className={cn(
            TOOLBAR_HEIGHT_CLS,
            "w-7 rounded-lg! rounded-l-none! border-border bg-secondary text-muted-foreground hover:bg-secondary/80 hover:text-foreground",
          )}
        >
          <XIcon className="size-3" aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}

/**
 * Searchable multi-select faceted filter:
 * - `variant="pill"` (toolbar): dashed `+ 网站` -> active split chip (`网站 | 示例网站 A +2` + `×`).
 * - `variant="field"` (inside filter popovers): full-width select-like trigger with count badge.
 * Keeps the popover open while toggling items so multiple sites can be selected in one pass.
 */
export function MultiFacetedFilter<T extends string>({
  label,
  values,
  options,
  onChange,
  variant = "pill",
  placeholder,
  ariaLabel,
  hideIfSingle = false,
  className,
}: {
  label: string;
  values: readonly T[];
  options: readonly FacetOption<T>[];
  onChange: (next: T[]) => void;
  variant?: "pill" | "field";
  placeholder?: string;
  ariaLabel?: string;
  hideIfSingle?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const cmdRef = useRef<HTMLDivElement | null>(null);
  const selectedSet = useMemo(() => new Set<string>(values), [values]);
  const optionMap = useMemo(
    () => new Map<string, string>(options.map((o) => [o.value, o.label])),
    [options],
  );
  const isActive = values.length > 0;
  const firstLabel = isActive ? (optionMap.get(values[0]!) ?? values[0]!) : undefined;
  const extraCount = values.length > 1 ? values.length - 1 : 0;
  const searchable = options.length > 5;

  if (hideIfSingle && !isActive && options.length <= 1) return null;

  const toggleValue = (target: T) => {
    if (selectedSet.has(target)) {
      onChange(values.filter((v) => v !== target));
    } else {
      onChange([...values, target]);
    }
  };

  const popoverBody = (
    <PopoverContent
      align="start"
      sideOffset={6}
      initialFocus={searchable ? undefined : cmdRef}
      className={cn(
        "gap-0 overflow-hidden rounded-xl p-0",
        variant === "field" ? "w-(--anchor-width) min-w-60" : "w-64",
      )}
    >
      <Command
        ref={cmdRef}
        tabIndex={searchable ? undefined : -1}
        className="rounded-none! bg-transparent p-0"
      >
        {searchable && <CommandInput variant="flush" placeholder={`搜索${label}…`} />}
        <CommandList className="admin-vscroll-fade max-h-64 pb-1">
          <CommandEmpty className="py-5 text-xs text-muted-foreground">无匹配项</CommandEmpty>
          <CommandGroup className="p-1">
            {options.map((opt) => {
              const selected = selectedSet.has(opt.value);
              return (
                <CommandItem
                  key={opt.value}
                  value={`${opt.label} ${opt.value}`}
                  onSelect={() => toggleValue(opt.value)}
                  className="gap-2 rounded-lg px-2 py-1.5 text-[13px] max-md:px-2"
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "flex size-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors",
                      selected
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-input bg-background/60",
                    )}
                  >
                    {selected && <CheckIcon className="size-3 stroke-[2.5]" />}
                  </span>
                  <span className={cn("min-w-0 flex-1 truncate", selected && "font-medium")}>
                    {opt.label}
                  </span>
                </CommandItem>
              );
            })}
          </CommandGroup>
        </CommandList>
      </Command>
      {isActive && (
        <div className="flex items-center justify-between gap-2 border-t border-border/70 bg-muted/20 px-2.5 py-1.5">
          <span className="text-[11px] text-muted-foreground tabular-nums">
            已选 {values.length} 项
          </span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => onChange([])}
          >
            清空
          </Button>
        </div>
      )}
    </PopoverContent>
  );

  if (variant === "field") {
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant="outline"
              aria-label={ariaLabel ?? `按${label}筛选`}
              className={cn(
                TOOLBAR_CONTROL_CLS,
                "w-full justify-between gap-2 bg-background px-2.5 text-sm font-normal hover:bg-background/80",
                className,
              )}
            />
          }
        >
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            {isActive && firstLabel ? (
              <>
                <span className="min-w-0 truncate text-foreground">{firstLabel}</span>
                {extraCount > 0 && (
                  <span className="shrink-0 rounded bg-foreground/[0.08] px-1.5 py-0.5 font-mono text-[11px] leading-none font-medium text-foreground tabular-nums">
                    +{extraCount}
                  </span>
                )}
              </>
            ) : (
              <span className="truncate text-muted-foreground">
                {placeholder ?? `全部${label}`}
              </span>
            )}
          </span>
          <ChevronDownIcon
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform duration-(--motion-fast)",
              open && "rotate-180",
            )}
            aria-hidden="true"
          />
        </PopoverTrigger>
        {popoverBody}
      </Popover>
    );
  }

  return (
    <div className={cn("inline-flex shrink-0 items-center", className)}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={ariaLabel}
              className={cn(
                TOOLBAR_HEIGHT_CLS,
                "gap-1.5 rounded-lg! px-2.5 text-xs font-medium",
                isActive
                  ? "rounded-r-none! border-r-0 border-border bg-secondary text-foreground hover:bg-secondary/80"
                  : "border-dashed text-muted-foreground hover:border-foreground/30 hover:text-foreground",
              )}
            />
          }
        >
          {!isActive && <PlusCircleIcon className="size-3.5" aria-hidden="true" />}
          <span className="sr-only">筛选</span>
          <span>{label}</span>
          {isActive && firstLabel && (
            <>
              <span aria-hidden="true" className="h-3.5 w-px bg-border" />
              <span className="max-w-[116px] truncate text-foreground">{firstLabel}</span>
              {extraCount > 0 && (
                <span className="shrink-0 rounded bg-foreground/[0.08] px-1 py-0.5 font-mono text-[10.5px] leading-none font-medium text-foreground tabular-nums">
                  +{extraCount}
                </span>
              )}
            </>
          )}
        </PopoverTrigger>
        {popoverBody}
      </Popover>
      {isActive && (
        <Button
          type="button"
          variant="outline"
          size="icon-xs"
          aria-label={`清除${label}筛选`}
          onClick={() => onChange([])}
          className={cn(
            TOOLBAR_HEIGHT_CLS,
            "w-7 rounded-lg! rounded-l-none! border-border bg-secondary text-muted-foreground hover:bg-secondary/80 hover:text-foreground",
          )}
        >
          <XIcon className="size-3" aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}
