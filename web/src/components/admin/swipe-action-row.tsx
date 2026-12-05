import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

interface SwipeGroupContextValue {
  openId: string | null;
  notifyOpen: (id: string, closeFn: () => void) => void;
  notifyClosed: (id: string) => void;
  closeAll: () => void;
}

const SwipeGroupContext = createContext<SwipeGroupContextValue | null>(null);

/** Coordinates a list of swipe-to-reveal rows so opening one smoothly closes any previous row. */
export function SwipeRowGroup({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const activeCloserRef = useRef<{ id: string; close: () => void } | null>(null);

  const closeAll = useCallback(() => {
    if (activeCloserRef.current) {
      activeCloserRef.current.close();
      activeCloserRef.current = null;
      setOpenId(null);
    }
  }, []);

  const notifyOpen = useCallback((id: string, closeFn: () => void) => {
    if (activeCloserRef.current && activeCloserRef.current.id !== id) {
      activeCloserRef.current.close();
    }
    activeCloserRef.current = { id, close: closeFn };
    setOpenId(id);
  }, []);

  const notifyClosed = useCallback((id: string) => {
    if (activeCloserRef.current?.id === id) {
      activeCloserRef.current = null;
      setOpenId(null);
    }
  }, []);

  // Auto-close any open swipe panel when the user scrolls vertically down the list.
  useEffect(() => {
    if (!openId || typeof window === "undefined") return;
    let startY = window.scrollY;
    const onScroll = () => {
      if (Math.abs(window.scrollY - startY) > 18) {
        startY = window.scrollY;
        closeAll();
      }
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [openId, closeAll]);

  const value = useMemo<SwipeGroupContextValue>(
    () => ({ openId, notifyOpen, notifyClosed, closeAll }),
    [openId, notifyOpen, notifyClosed, closeAll],
  );

  return (
    <SwipeGroupContext value={value}>
      <div className={className} data-swipe-row-group="">
        {children}
      </div>
    </SwipeGroupContext>
  );
}

const SwipeRowActionsContext = createContext<{ open: boolean; close: () => void }>({
  open: false,
  close: () => {},
});

/**
 * Pure CSS Scroll Snap swipe-to-reveal container (`modern-web-guidance: swipe-to-reveal`).
 * - Never intercepts `touchmove`/`pointermove` so native scroll momentum & vertical scroll chaining work smoothly.
 * - Never auto-commits an action on swipe; snaps open to reveal explicit focusable `<Button>` actions.
 * - Syncs `open` via `scrollsnapchange` (or `IntersectionObserver` fallback in Safari/Firefox).
 */
export function SwipeActionRow({
  children,
  actions,
  actionsLabel = "快捷操作",
  disabled = false,
  className,
  contentClassName,
  panelClassName,
  ...rest
}: {
  children: ReactNode;
  actions: ReactNode;
  actionsLabel?: string;
  disabled?: boolean;
  className?: string;
  contentClassName?: string;
  panelClassName?: string;
} & Omit<ComponentProps<"div">, "children">) {
  const id = useId();
  const group = useContext(SwipeGroupContext);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const openRef = useRef(false);

  const close = useCallback(() => {
    const el = scrollerRef.current;
    if (el && el.scrollLeft !== 0) {
      el.scrollTo({ left: 0, behavior: "auto" });
    }
    if (openRef.current) {
      openRef.current = false;
      setOpen(false);
      group?.notifyClosed(id);
    }
  }, [group, id]);

  const syncOpenState = useCallback(
    (nextOpen: boolean) => {
      if (openRef.current === nextOpen) return;
      openRef.current = nextOpen;
      setOpen(nextOpen);
      if (nextOpen) {
        group?.notifyOpen(id, close);
      } else {
        group?.notifyClosed(id);
      }
    },
    [group, id, close],
  );

  // Immediately reset if disabled (e.g. entering multi-select batch mode) or actions removed.
  useEffect(() => {
    if (disabled || !actions) {
      close();
    }
  }, [disabled, actions, close]);

  useEffect(() => {
    return () => {
      group?.notifyClosed(id);
    };
  }, [group, id]);

  useEffect(() => {
    if (disabled || !actions) return;
    const scroller = scrollerRef.current;
    const panel = panelRef.current;
    if (!scroller || !panel) return;

    if (typeof HTMLElement !== "undefined" && "onscrollsnapchange" in HTMLElement.prototype) {
      const onSnapChange = (event: Event) => {
        const snapTarget = (event as Event & { snapTargetInline?: Element | null })
          .snapTargetInline;
        syncOpenState(snapTarget === panel);
      };
      scroller.addEventListener("scrollsnapchange", onSnapChange);
      return () => scroller.removeEventListener("scrollsnapchange", onSnapChange);
    }

    if (typeof IntersectionObserver !== "undefined") {
      const observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.target === panel) {
              syncOpenState(entry.intersectionRatio >= 0.75);
            }
          }
        },
        { root: scroller, threshold: [0, 0.75, 1] },
      );
      observer.observe(panel);
      return () => observer.disconnect();
    }

    const onScroll = () => {
      syncOpenState(scroller.scrollLeft > Math.max(20, panel.offsetWidth * 0.5));
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, [disabled, actions, syncOpenState]);

  const ctxValue = useMemo(() => ({ open, close }), [open, close]);

  if (disabled || !actions) {
    return (
      <div className={cn("min-w-0", className)} {...rest}>
        {children}
      </div>
    );
  }

  return (
    <div
      ref={scrollerRef}
      data-swipe-row=""
      data-swipe-open={open ? "true" : "false"}
      className={cn("admin-swipe-row min-w-0", className)}
      onFocus={(event) => {
        rest.onFocus?.(event);
        const target = event.target as HTMLElement | null;
        if (
          open &&
          target &&
          !panelRef.current?.contains(target) &&
          typeof target.matches === "function" &&
          target.matches(":focus-visible")
        ) {
          close();
        }
      }}
      {...rest}
    >
      <div
        className={cn("admin-swipe-content min-w-0", contentClassName)}
        onClickCapture={(event) => {
          // If action strip is open, tapping the foreground card closes it instead of accidentally navigating.
          if (openRef.current) {
            event.preventDefault();
            event.stopPropagation();
            close();
          }
        }}
      >
        {children}
      </div>
      <SwipeRowActionsContext value={ctxValue}>
        <div
          ref={panelRef}
          role="group"
          aria-label={actionsLabel}
          aria-hidden={!open}
          data-swipe-panel=""
          className={cn("admin-swipe-panel", panelClassName)}
        >
          {actions}
        </div>
      </SwipeRowActionsContext>
    </div>
  );
}

/** Accessible action button rendered inside `SwipeActionRow`'s trailing revealed panel. */
export function SwipeActionButton({
  className,
  onClick,
  closeOnClick = true,
  tone = "neutral",
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, "variant" | "size"> & {
  closeOnClick?: boolean;
  tone?: "neutral" | "primary" | "warning" | "destructive";
}) {
  const { open, close } = useContext(SwipeRowActionsContext);
  return (
    <Button
      type="button"
      variant="ghost"
      tabIndex={open ? 0 : -1}
      className={cn(
        "h-full min-h-14 min-w-[4.5rem] shrink-0 flex-col gap-1 rounded-none border-0 px-3 text-[11px] font-medium active:scale-100! [&_svg]:size-4",
        tone === "primary" &&
          "bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground",
        tone === "warning" &&
          "bg-amber-600 text-white hover:bg-amber-600/90 hover:text-white dark:bg-amber-500 dark:text-zinc-950",
        tone === "destructive" &&
          "bg-destructive text-white hover:bg-destructive/90 hover:text-white",
        tone === "neutral" &&
          "bg-muted text-foreground hover:bg-muted/80",
        className,
      )}
      onClick={(event) => {
        event.stopPropagation();
        onClick?.(event);
        if (closeOnClick) close();
      }}
      {...props}
    >
      {children}
    </Button>
  );
}
