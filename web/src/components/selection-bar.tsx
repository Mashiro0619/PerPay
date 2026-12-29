import { useLayoutEffect, useRef, type ReactNode } from "react";
import { isFieldTarget, shortcutBlocked, useWindowShortcut } from "@/hooks/use-window-shortcut";
import { createPortal } from "react-dom";
import { XIcon } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { useBarPresence } from "@/hooks/use-bar-presence";

/**
 * Viewport-fixed floating batch selection bar so selected-row actions remain
 * reachable after scrolling long desktop tables or mobile card lists.
 * Press `Escape` (when no modal/popover/input is active) to clear selection.
 */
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
  const lastCountRef = useRef(count);
  useLayoutEffect(() => {
    if (count > 0) lastCountRef.current = count;
  }, [count]);
  const rendered = useBarPresence("selectionBar", active);

  useWindowShortcut(active && !disabled, (event) => {
    if (event.key !== "Escape" || event.metaKey || event.ctrlKey || event.altKey) return;
    if (isFieldTarget(event.target) || shortcutBlocked("all")) return;
    event.preventDefault();
    onClear();
  });

  if (!rendered) return null;

  const shownCount = active ? count : lastCountRef.current;

  return createPortal(
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(0.75rem+var(--admin-mobile-nav-height)+env(safe-area-inset-bottom))] z-40 flex justify-center px-3 sm:px-4 md:bottom-[calc(1rem+env(safe-area-inset-bottom))] md:pl-[calc(1rem+var(--admin-sidebar-offset))]">
      <div
        role="region"
        aria-label="批量操作栏"
        aria-hidden={!active || undefined}
        data-slot="selection-bar"
        data-state={active ? "open" : "closed"}
        className={cn(
          "admin-surface-elevated admin-float-enter flex w-full max-w-xl flex-wrap items-center justify-between gap-2 rounded-xl bg-popover px-3.5 py-2.5 text-popover-foreground ring-1 ring-border sm:flex-nowrap sm:gap-3 sm:px-4",
          active
            ? "pointer-events-auto opacity-100 translate-y-0"
            : "pointer-events-none opacity-0 translate-y-2.5",
        )}
      >
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <span className="truncate font-medium tabular-nums">已选 {shownCount} 项</span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={disabled || !active}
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
