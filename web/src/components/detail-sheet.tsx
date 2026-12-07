import { useEffect, useRef, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { ArrowUpRightIcon, ChevronDownIcon, ChevronUpIcon, XIcon } from "lucide-react";
import { cn } from "cn";
import { Button, buttonVariants } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/**
 * Right-side slide-over detail drawer paired with a direct full-page URL (`↗`).
 * Keeps list scroll position intact while offering instant step-through (`J`/`K`),
 * automatic body scroll reset on record change, and full-width mobile ergonomics.
 */
export function DetailSheet({
  open,
  onOpenChange,
  onOpenChangeComplete,
  scrollResetKey,
  title,
  description,
  fullPageTo,
  fullPageState,
  headerBadge,
  position,
  onPrev,
  onNext,
  hasPrev,
  hasNext,
  wide = false,
  privateSurface = false,
  children,
  footer,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenChangeComplete?: (open: boolean) => void;
  scrollResetKey?: string | number | null;
  title: string;
  description?: string;
  fullPageTo?: string;
  fullPageState?: unknown;
  headerBadge?: ReactNode;
  position?: { readonly current: number; readonly total: number } | null;
  onPrev?: () => void;
  onNext?: () => void;
  hasPrev?: boolean;
  hasNext?: boolean;
  wide?: boolean;
  privateSurface?: boolean;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const navigate = useNavigate();
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const prevBtnRef = useRef<HTMLButtonElement | null>(null);
  const nextBtnRef = useRef<HTMLButtonElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const resetToken = scrollResetKey ?? fullPageTo ?? title;

  // Retain last open content while closing so slide-out animations never flash empty placeholders ("—"),
  // then drop the snapshot once closed so closed children are not retained in memory.
  const liveView = {
    title,
    description,
    headerBadge,
    position,
    fullPageTo,
    fullPageState,
    children,
    footer,
  };
  const snapshotRef = useRef<typeof liveView | null>(null);
  if (open) {
    snapshotRef.current = liveView;
  }
  const view = open ? liveView : (snapshotRef.current ?? liveView);

  useEffect(() => {
    if (open && bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
  }, [open, resetToken]);

  // Preserve keyboard focus if stepping onto a boundary disables the active nav button.
  useEffect(() => {
    if (!open) return;
    const active = document.activeElement;
    if (active === prevBtnRef.current && !hasPrev) {
      (hasNext ? nextBtnRef.current : closeBtnRef.current)?.focus();
    } else if (active === nextBtnRef.current && !hasNext) {
      (hasPrev ? prevBtnRef.current : closeBtnRef.current)?.focus();
    }
  }, [open, hasPrev, hasNext]);

  useEffect(() => {
    if (!open || (!onPrev && !onNext && !fullPageTo)) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.isComposing) {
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
          '[data-slot="dialog-content"], [data-slot="alert-dialog-content"], [data-slot="dropdown-menu-content"], [data-slot="select-content"], [data-slot="popover-content"], [data-slot="context-menu-content"]',
        ) ||
        document.querySelectorAll('[data-slot="sheet-content"]').length > 1
      ) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "k" && hasPrev && onPrev) {
        event.preventDefault();
        onPrev();
      } else if (key === "j" && hasNext && onNext) {
        event.preventDefault();
        onNext();
      } else if (key === "o" && fullPageTo) {
        event.preventDefault();
        void navigate(fullPageTo, fullPageState !== undefined ? { state: fullPageState } : undefined);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, hasPrev, hasNext, onPrev, onNext, fullPageTo, fullPageState, navigate]);

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen) snapshotRef.current = null;
        onOpenChangeComplete?.(nextOpen);
      }}
    >
      <SheetContent
        side="right"
        showCloseButton={false}
        data-private-surface={privateSurface ? "" : undefined}
        className={cn(
          "flex h-full flex-col gap-0 overflow-hidden bg-popover p-0 text-popover-foreground data-[side=right]:w-full",
          wide
            ? "data-[side=right]:sm:max-w-2xl"
            : "data-[side=right]:sm:max-w-[540px]",
        )}
      >
        <SheetHeader className="flex shrink-0 flex-row items-start justify-between gap-3 border-b bg-popover px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex min-w-0 items-center gap-2">
              <SheetTitle className="truncate text-base font-semibold tracking-tight">
                {view.title}
              </SheetTitle>
              {view.headerBadge}
            </div>
            <SheetDescription className={view.description ? "truncate text-xs" : "sr-only"}>
              {view.description ?? view.title}
            </SheetDescription>
          </div>
          <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
            {view.position && view.position.total > 0 && view.position.current > 0 && (
              <span
                aria-label={`第 ${view.position.current} 条，共 ${view.position.total} 条`}
                className="mr-1 hidden text-xs text-muted-foreground tabular-nums sm:inline"
              >
                {view.position.current} / {view.position.total}
              </span>
            )}
            {(onPrev || onNext) && (
              <>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        ref={prevBtnRef}
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        disabled={!hasPrev}
                        onClick={onPrev}
                        aria-label="上一条"
                      />
                    }
                  >
                    <ChevronUpIcon aria-hidden="true" />
                  </TooltipTrigger>
                  <TooltipContent className="inline-flex items-center gap-1.5">
                    <span>上一条</span>
                    <Kbd>K</Kbd>
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        ref={nextBtnRef}
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        disabled={!hasNext}
                        onClick={onNext}
                        aria-label="下一条"
                      />
                    }
                  >
                    <ChevronDownIcon aria-hidden="true" />
                  </TooltipTrigger>
                  <TooltipContent className="inline-flex items-center gap-1.5">
                    <span>下一条</span>
                    <Kbd>J</Kbd>
                  </TooltipContent>
                </Tooltip>
              </>
            )}
            {view.fullPageTo && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Link
                      to={view.fullPageTo}
                      state={view.fullPageState}
                      aria-label="在新页面展开完整详情"
                      className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
                    />
                  }
                >
                  <ArrowUpRightIcon aria-hidden="true" />
                </TooltipTrigger>
                <TooltipContent className="inline-flex items-center gap-1.5">
                  <span>打开完整页</span>
                  <Kbd>O</Kbd>
                </TooltipContent>
              </Tooltip>
            )}
            <SheetClose
              render={
                <Button
                  ref={closeBtnRef}
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="关闭抽屉"
                />
              }
            >
              <XIcon aria-hidden="true" />
            </SheetClose>
          </div>
        </SheetHeader>

        <div
          ref={bodyRef}
          className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-4 pt-4 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:px-5 sm:pt-5 sm:pb-[calc(1.25rem+env(safe-area-inset-bottom))]"
        >
          {view.children}
        </div>

        {view.footer && (
          <div className="flex shrink-0 items-center justify-end gap-2 border-t bg-muted/50 px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:px-5">
            {view.footer}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
