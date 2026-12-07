import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";

/**
 * Viewport-fixed floating batch selection bar so selected-row actions remain
 * reachable after scrolling long desktop tables or mobile card lists.
 * Press `Escape` (when no modal/popover/input is active) to clear selection.
 */
let activeSelectionBarCount = 0;

export function SelectionBar({
  count,
  onClear,
  disabled = false,
  children,
}: {
  count: number;
  onClear: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  const active = count > 0;
  const onClearRef = useRef(onClear);
  onClearRef.current = onClear;

  useEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    activeSelectionBarCount += 1;
    root.dataset.selectionBar = "true";
    return () => {
      activeSelectionBarCount = Math.max(0, activeSelectionBarCount - 1);
      if (activeSelectionBarCount === 0) {
        delete root.dataset.selectionBar;
      }
    };
  }, [active]);

  useEffect(() => {
    if (!active || disabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) {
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
          '[data-slot="dialog-content"], [data-slot="alert-dialog-content"], [data-slot="sheet-content"], [data-slot="popover-content"], [data-slot="dropdown-menu-content"], [data-slot="select-content"], [data-slot="context-menu-content"]',
        )
      ) {
        return;
      }
      event.preventDefault();
      onClearRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, disabled]);

  if (count <= 0 || typeof document === "undefined") return null;

  return createPortal(
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(0.75rem+var(--admin-mobile-nav-height)+env(safe-area-inset-bottom))] z-40 flex justify-center px-3 transition-[padding] duration-200 ease-linear sm:px-4 md:bottom-[calc(1rem+env(safe-area-inset-bottom))] md:pl-[calc(1rem+var(--admin-sidebar-offset))]">
      <div
        role="region"
        aria-label="批量操作栏"
        data-slot="selection-bar"
        className="admin-panel-enter admin-surface-elevated admin-float-enter pointer-events-auto flex w-full max-w-xl flex-wrap items-center justify-between gap-2 rounded-xl bg-popover px-3.5 py-2.5 text-popover-foreground ring-1 ring-border sm:flex-nowrap sm:gap-3 sm:px-4"
      >
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <span className="truncate font-medium tabular-nums">已选 {count} 项</span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={disabled}
            onClick={onClear}
            className="text-muted-foreground hover:text-foreground"
          >
            <XIcon data-icon="inline-start" aria-hidden="true" />
            清空
            <Kbd className="ml-0.5 hidden sm:inline-flex">Esc</Kbd>
          </Button>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:gap-2">
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
}
