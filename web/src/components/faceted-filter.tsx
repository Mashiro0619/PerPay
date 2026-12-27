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

interface FilterProps<T extends string> {
  label: string;
  options: readonly FacetOption<T>[];
  hideIfSingle?: boolean;
  className?: string;
}

interface MultipleProps<T extends string> extends FilterProps<T> {
  values: readonly T[];
  onChange: (next: T[]) => void;
  variant?: "pill" | "field";
  placeholder?: string;
  ariaLabel?: string;
}

export function FacetedFilter<T extends string>({
  value,
  allValue,
  options,
  onChange,
  ...props
}: FilterProps<T> & {
  value: T;
  allValue: T;
  onChange: (next: T) => void;
}) {
  return (
    <Filter
      {...props}
      multiple={false}
      options={options.filter((option) => option.value !== allValue)}
      values={value === allValue ? [] : [value]}
      onChange={([next]) => onChange(next ?? allValue)}
    />
  );
}

export function MultiFacetedFilter<T extends string>(props: MultipleProps<T>) {
  return <Filter {...props} multiple />;
}

function Filter<T extends string>({
  label,
  values,
  options,
  onChange,
  multiple,
  variant = "pill",
  placeholder,
  ariaLabel,
  hideIfSingle,
  className,
}: MultipleProps<T> & { multiple: boolean }) {
  const [open, setOpen] = useState(false);
  const cmdRef = useRef<HTMLDivElement | null>(null);
  const isActive = values.length > 0;
  if (hideIfSingle && !isActive && options.length <= 1) return null;

  const first = values[0];
  const matches = (option: FacetOption<T>) => option.value === first;
  const firstLabel = isActive
    ? (multiple ? options.findLast(matches) : options.find(matches))?.label ?? first
    : undefined;
  const extraCount = values.length - 1;
  const searchable = options.length > (multiple ? 5 : 6);

  function toggle(target: T, checked: boolean) {
    if (!multiple) {
      onChange(checked ? [] : [target]);
      setOpen(false);
      return;
    }
    onChange(checked ? values.filter((value) => value !== target) : [...values, target]);
  }

  const popoverBody = (
    <PopoverContent
      align="start"
      sideOffset={multiple ? 6 : undefined}
      initialFocus={searchable ? undefined : cmdRef}
      className={multiple
        ? cn("gap-0 overflow-hidden rounded-xl p-0", variant === "field" ? "w-(--anchor-width) min-w-60" : "w-64")
        : "w-56 p-0"
      }
    >
      <Command
        ref={cmdRef}
        tabIndex={searchable ? undefined : -1}
        className={multiple ? "rounded-none! bg-transparent p-0" : undefined}
      >
        {searchable && (
          <CommandInput variant={multiple ? "flush" : "default"} placeholder={`搜索${label}…`} />
        )}
        <CommandList className={multiple ? "admin-vscroll-fade max-h-64 pb-1" : "max-h-60"}>
          <CommandEmpty className={multiple ? "py-5 text-xs text-muted-foreground" : undefined}>
            无匹配项
          </CommandEmpty>
          <FilterOptions options={options} values={values} multiple={multiple} onToggle={toggle} />
        </CommandList>
      </Command>
      {multiple && isActive && (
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
              <span className={cn("truncate text-foreground", multiple ? "max-w-[116px]" : "max-w-[120px]")}>
                {firstLabel}
              </span>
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

// Construct the option list only while the popover content is mounted.
function FilterOptions<T extends string>({
  options,
  values,
  multiple,
  onToggle,
}: {
  options: readonly FacetOption<T>[];
  values: readonly T[];
  multiple: boolean;
  onToggle: (value: T, checked: boolean) => void;
}) {
  const selectedValues = useMemo(() => new Set(values), [values]);
  return (
    <CommandGroup className={multiple ? "p-1" : undefined}>
      {options.map(({ value, label }) => {
        const selected = selectedValues.has(value);
        return (
          <CommandItem
            key={value}
            value={`${label} ${value}`}
            onSelect={() => onToggle(value, selected)}
            className={multiple ? "gap-2 rounded-lg px-2 py-1.5 text-[13px] max-md:px-2" : undefined}
          >
            {multiple && (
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
            )}
            <span className={cn("min-w-0 flex-1 truncate", multiple && selected && "font-medium")}>
              {label}
            </span>
            {!multiple && selected && (
              <CheckIcon className="ml-auto size-4 shrink-0" aria-hidden="true" />
            )}
          </CommandItem>
        );
      })}
    </CommandGroup>
  );
}
