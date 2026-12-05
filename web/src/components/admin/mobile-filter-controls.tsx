import { useRef } from "react";
import { X } from "lucide-react";
import { useHorizontalScrollFade } from "@/hooks/use-scroll-fade";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

export interface ActiveFilterChip {
  key: string;
  label: string;
  onRemove: () => void;
}

/**
 * Horizontal removable chip strip shown on mobile (`< md`) below the search bar
 * so active filters remain transparent and one-tap clearable after closing `MobileFilterSheet`.
 */
export function ActiveFilterChipsStrip({
  chips,
  onReset,
  className,
}: {
  chips: readonly ActiveFilterChip[];
  onReset?: () => void;
  className?: string;
}) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  useHorizontalScrollFade(scrollerRef);

  if (chips.length === 0) return null;

  return (
    <div
      ref={scrollerRef}
      data-active-filter-chips=""
      aria-label="当前生效的筛选条件"
      className={cn(
        "mobile-tabs-scroll flex items-center gap-1.5 pb-0.5 md:hidden",
        className,
      )}
    >
      {chips.map((chip) => (
        <Button
          key={chip.key}
          type="button"
          variant="secondary"
          size="sm"
          onClick={chip.onRemove}
          aria-label={`移除筛选：${chip.label}`}
          className="h-8 shrink-0 gap-1 rounded-full border border-foreground/15 bg-muted/65 pr-2 pl-2.5 text-xs font-normal text-foreground hover:bg-muted"
        >
          <span className="max-w-48 truncate">{chip.label}</span>
          <X className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        </Button>
      ))}
      {onReset && chips.length >= 2 && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onReset}
          className="h-8 shrink-0 px-2 text-xs text-muted-foreground hover:text-foreground"
        >
          清空
        </Button>
      )}
    </div>
  );
}
