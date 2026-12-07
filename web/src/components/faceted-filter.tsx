import { useEffect, useRef, useState } from "react";
import { CheckIcon, PlusCircleIcon, XIcon } from "lucide-react";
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
import { TOOLBAR_HEIGHT_CLS } from "./page-toolbar";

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

  useEffect(() => {
    if (!open || searchable) return;
    const frame = window.requestAnimationFrame(() => {
      cmdRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, searchable]);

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
        <PopoverContent align="start" className="w-56 p-0">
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
