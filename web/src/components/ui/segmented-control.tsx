import type { ReactNode } from "react";
import { Toggle as TogglePrimitive } from "@base-ui/react/toggle";
import { ToggleGroup as ToggleGroupPrimitive } from "@base-ui/react/toggle-group";
import { cn } from "cn";

export interface SegmentedOption<T extends string> {
  readonly value: T;
  readonly label: ReactNode;
  readonly ariaLabel?: string;
  readonly badge?: number;
  readonly disabled?: boolean;
}

/**
 * Accessible segmented switch built on Base UI `ToggleGroup` (roving arrow-key focus,
 * single-select guard, and elevated active thumb across light and dark themes).
 */
export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  ariaLabel,
  size = "sm",
  fullWidth = false,
  disabled = false,
  className,
}: {
  value: T;
  onChange: (next: T) => void;
  options: readonly SegmentedOption<T>[];
  ariaLabel?: string;
  size?: "xs" | "sm" | "md";
  fullWidth?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <ToggleGroupPrimitive
      multiple={false}
      value={[value]}
      disabled={disabled}
      aria-label={ariaLabel}
      data-slot="segmented-control"
      onValueChange={(next) => {
        const picked = next[0];
        if (typeof picked === "string" && picked !== value) {
          onChange(picked as T);
        }
      }}
      className={cn(
        "inline-flex items-center rounded-lg bg-muted p-[3px] text-muted-foreground",
        fullWidth && "flex w-full",
        size === "xs" && "h-7",
        size === "sm" && "h-9 md:h-8",
        size === "md" && "h-9",
        className,
      )}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        const isDisabled = disabled || opt.disabled;
        return (
          <TogglePrimitive
            key={opt.value}
            value={opt.value}
            aria-label={opt.ariaLabel}
            disabled={isDisabled}
            className={cn(
              "inline-flex h-full cursor-pointer items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap transition-colors outline-none select-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45",
              fullWidth && "min-w-0 flex-1 overflow-hidden",
              size === "xs" && "px-2 text-xs",
              size === "sm" && "px-2.5 text-xs",
              size === "md" && "px-3 text-sm",
              active
                ? "bg-background text-foreground shadow-xs ring-1 ring-border/70 dark:bg-input/60 dark:shadow-none dark:ring-border"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {typeof opt.label === "string" ? (
              <span className={cn(fullWidth && "truncate")}>{opt.label}</span>
            ) : (
              opt.label
            )}
            {opt.badge !== undefined && opt.badge > 0 && (
              <span
                className={cn(
                  "inline-flex h-4 min-w-4 items-center justify-center rounded-full border border-border bg-background px-1 text-[11px] font-medium text-foreground tabular-nums",
                  !active && "text-muted-foreground",
                )}
              >
                {opt.badge > 99 ? "99+" : opt.badge}
              </span>
            )}
          </TogglePrimitive>
        );
      })}
    </ToggleGroupPrimitive>
  );
}
