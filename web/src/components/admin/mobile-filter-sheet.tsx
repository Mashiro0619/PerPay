import { createContext, useContext, useState, type ReactNode } from "react";
import { SlidersHorizontal, X } from "lucide-react";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/admin-dialog";

const MobileFilterSheetContext = createContext(false);

/** True when a filter primitive is rendered inside `MobileFilterSheet` (`< 768px`) and should expand inline without nested Popovers. */
export function useInMobileFilterSheet(): boolean {
  return useContext(MobileFilterSheetContext);
}

/** Unified mobile breakpoint (`< 768px`, matching `md:` and `MobileBottomNav`). */
export function useCompactViewport(): boolean {
  return useIsMobile();
}

export interface MobileSortOption {
  value: string;
  label: string;
}

/**
 * Renders inline filter pills on `md+` screens and collapses them into a single
 * swipe-dismissable bottom drawer with inline native sections (zero nested popovers) on `< 768px`.
 */
export function MobileFilterSheet({
  activeCount,
  onReset,
  title = "筛选条件",
  description = "调整筛选后列表会即时更新。",
  resultCountLabel,
  sort,
  children,
}: {
  activeCount: number;
  onReset?: () => void;
  title?: string;
  description?: string;
  resultCountLabel?: string;
  sort?: {
    label?: string;
    value: string;
    options: readonly MobileSortOption[];
    onChange: (value: string) => void;
  };
  children: ReactNode;
}) {
  const compact = useIsMobile();
  const [open, setOpen] = useState(false);

  if (!compact) {
    return <>{children}</>;
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-mobile-filter-trigger
        aria-label={activeCount > 0 ? `${title}（已选 ${activeCount} 项）` : title}
        className={cn(
          "h-10 shrink-0 gap-1.5 px-3 font-normal",
          activeCount > 0 && "border-foreground/25 bg-muted/45 font-medium",
        )}
        onClick={() => setOpen(true)}
      >
        <SlidersHorizontal data-icon="inline-start" className="text-muted-foreground" />
        <span>筛选</span>
        {activeCount > 0 && (
          <Badge
            variant="secondary"
            className="h-4.5 min-w-4.5 rounded-full px-1 text-[10px] font-semibold tabular-nums"
          >
            {activeCount}
          </Badge>
        )}
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent kind="compact">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-4 pb-2">
            {sort && sort.options.length > 0 && (
              <div className="flex flex-col gap-2" data-mobile-sort-section="">
                <div className="text-xs font-medium text-muted-foreground">
                  {sort.label ?? "排序方式"}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {sort.options.map((opt) => {
                    const selected = opt.value === sort.value;
                    return (
                      <Button
                        key={opt.value}
                        type="button"
                        variant={selected ? "secondary" : "outline"}
                        size="sm"
                        aria-pressed={selected}
                        onClick={() => sort.onChange(opt.value)}
                        className={cn(
                          "min-h-9 rounded-full px-3 text-xs font-normal",
                          selected &&
                            "border-foreground/30 bg-foreground text-background font-medium hover:bg-foreground/90 hover:text-background",
                        )}
                      >
                        {opt.label}
                      </Button>
                    );
                  })}
                </div>
              </div>
            )}
            <MobileFilterSheetContext value={true}>
              <div
                data-mobile-filter-pills=""
                className="flex flex-col gap-4 divide-y divide-border/50 [&>*:not(:first-child)]:pt-4"
              >
                {children}
              </div>
            </MobileFilterSheetContext>
          </DialogBody>
          <DialogFooter
            className={cn(
              onReset && activeCount > 0
                ? "grid grid-cols-2 gap-2"
                : "flex-row items-center",
            )}
          >
            {onReset && activeCount > 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-10 w-full text-muted-foreground hover:text-foreground"
                onClick={() => {
                  onReset();
                  setOpen(false);
                }}
              >
                <X data-icon="inline-start" />
                重置全部
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              className="min-h-10 w-full"
              onClick={() => setOpen(false)}
            >
              {resultCountLabel ? `查看结果（${resultCountLabel}）` : "查看结果"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
