import { lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { isFieldTarget, shortcutBlocked, useWindowShortcut } from "@/hooks/use-window-shortcut";
import { Link, useNavigate } from "react-router";
import { ArrowUpRightIcon, ChevronDownIcon, ChevronLeftIcon, ChevronUpIcon, CornerUpLeftIcon, XIcon } from "lucide-react";
import { cn } from "cn";
import { DetailLinks, resolveDetail, useRelatedDetails } from "@/components/detail-navigation";
import { Skeleton } from "@/components/ui/skeleton";
import { Button, buttonVariants } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
} from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const RelatedDetailView = lazy(() => import("@/components/related-detail-view"));

interface Pane {
  title: string;
  description?: string;
  parentTitle?: string;
  fullPageTo?: string;
  fullPageState?: unknown;
  headerBadge?: ReactNode;
  position?: { readonly current: number; readonly total: number } | null;
  onPrev?: () => void;
  onNext?: () => void;
  hasPrev?: boolean;
  hasNext?: boolean;
  scrollResetKey?: string | number | null;
  children: ReactNode;
  footer?: ReactNode;
}

interface DetailSheetProps extends Pane {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenChangeComplete?: (open: boolean) => void;
  wide?: boolean;
  privateSurface?: boolean;
  activeTriggerKey?: string | null;
}

// One dialog owns focus and the backdrop. The start of the trail may also be
// a link from the desktop work-item inspector, with no list drawer underneath.
export function DetailSheet({
  open,
  onOpenChange,
  onOpenChangeComplete,
  wide,
  privateSurface,
  activeTriggerKey,
  ...root
}: DetailSheetProps) {
  const navigate = useNavigate();
  // Focusing a toolbar trigger on open shows its tooltip and takes the first Escape.
  const popupRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const trail = useRelatedDetails();
  const panes: Array<Pane & { key: string }> = open ? [{ ...root, key: "list" }] : [];
  for (const to of trail) {
    const record = resolveDetail(to);
    if (!record) break;
    const parentTitle = panes.at(-1)?.title;
    panes.push({
      key: `${panes.length}:${to}`,
      title: record.title,
      fullPageTo: to,
      description: `来自${parentTitle ?? root.title}`,
      parentTitle,
      children: (
        <Suspense fallback={<Skeleton className="h-32 w-full" />}>
          <RelatedDetailView detail={record} />
        </Suspense>
      ),
    });
  }

  const visible = panes.length > 0;
  // A responsive list can replace the opening button while the sheet is open.
  const [trigger, setTrigger] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (visible) setTrigger(document.activeElement?.getAttribute("data-detail-trigger") ?? null);
  }, [visible]);

  useWindowShortcut(visible, (event) => {
    const key = event.key.toLowerCase();
    if (key !== "j" && key !== "k" && key !== "o") return;
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || isFieldTarget(event.target)) return;
    const current = panes.at(-1);
    if (!current) return;
    const { onPrev, onNext, hasPrev, hasNext, fullPageTo, fullPageState } = current;
    const panels = document.querySelectorAll('[data-slot="sheet-content"]');
    if (shortcutBlocked("detail") || panels[panels.length - 1] !== popupRef.current) return;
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
  });

  return (
    <Sheet
      open={visible}
      onOpenChange={(next, details) => {
        if (!next && trail.length) {
          if (panes.length > 1) details.cancel();
          void navigate(-1);
          return;
        }
        onOpenChange(next);
      }}
      onOpenChangeComplete={onOpenChangeComplete}
    >
      <SheetContent
        ref={popupRef}
        initialFocus={popupRef}
        finalFocus={trigger
          ? () => document.querySelector<HTMLElement>(`[data-detail-trigger="${CSS.escape(activeTriggerKey ?? trigger)}"]`)
          : undefined}
        side="right"
        showCloseButton={false}
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        data-private-surface={privateSurface ? "" : undefined}
        className={cn(
          "detail-stack flex-row-reverse gap-0 overflow-hidden max-w-full bg-transparent p-0 shadow-none data-[side=right]:border-l-0 data-[side=right]:w-fit data-[side=right]:sm:max-w-none",
          wide && "detail-stack-wide",
        )}
      >
        <SheetStack>
          {panes.map((view, index, stack) => (
            <DetailLinks.Provider
              key={view.key}
              value={{ root: root.fullPageTo, depth: open ? index : index + 1 }}
            >
              <DetailPane
                view={view}
                onReturn={index < stack.length - 1 ? () => void navigate(index + 1 - stack.length) : undefined}
                onBack={index === stack.length - 1 && index > 0 ? () => void navigate(-1) : undefined}
                titleId={titleId}
                descriptionId={descriptionId}
              />
            </DetailLinks.Provider>
          ))}
        </SheetStack>
      </SheetContent>
    </Sheet>
  );
}

// The portal keeps this stack mounted for the exit animation. A suspended
// replacement must not overwrite the last record the user actually saw.
function SheetStack({ children }: { children: ReactNode[] }) {
  const committed = useRef<ReactNode[]>([]);
  useLayoutEffect(() => {
    if (children.length) committed.current = children;
  }, [children]);
  return children.length ? children : committed.current;
}

function DetailPane({ view, onReturn, onBack, titleId, descriptionId }: {
  view: Pane;
  onReturn?: () => void;
  onBack?: () => void;
  titleId: string;
  descriptionId: string;
}) {
  const active = !onReturn;
  const showMobileBack = Boolean(active && onBack && view.parentTitle);
  const { onPrev, onNext, hasPrev, hasNext } = view;
  const bodyRef = useRef<HTMLDivElement>(null);
  const prevBtnRef = useRef<HTMLButtonElement>(null);
  const nextBtnRef = useRef<HTMLButtonElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const lastFocus = useRef<HTMLElement | null>(null);
  const resetToken = view.scrollResetKey ?? view.fullPageTo ?? view.title;

  useLayoutEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
    lastFocus.current = null;
  }, [resetToken]);

  // Removing a focused control makes the dialog reclaim focus on the next
  // frame. Restore the source link after that, without scrolling its column.
  useEffect(() => {
    if (!active) return;
    const target = lastFocus.current;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const focused = document.activeElement;
        if (focused !== document.body && focused !== bodyRef.current?.closest('[role="dialog"]')) return;
        const next = target?.isConnected ? target : closeBtnRef.current;
        next?.focus({ preventScroll: true });
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [active]);

  // Preserve keyboard focus if stepping onto a boundary disables the active nav button.
  useEffect(() => {
    if (!active) return;
    const focused = document.activeElement;
    if (focused === prevBtnRef.current && !hasPrev) {
      (hasNext ? nextBtnRef.current : closeBtnRef.current)?.focus();
    } else if (focused === nextBtnRef.current && !hasNext) {
      (hasPrev ? prevBtnRef.current : closeBtnRef.current)?.focus();
    }
  }, [active, hasPrev, hasNext]);

  return (
    <section
      data-detail-pane=""
      data-active={active ? "" : undefined}
      aria-label={view.title}
      className="flex h-full min-w-0 flex-col border-l bg-popover text-popover-foreground"
    >
      <SheetHeader className="flex shrink-0 flex-row items-start justify-between gap-3 max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:items-center max-sm:gap-y-1 border-b bg-popover px-4 py-3.5 sm:px-5">
        <div className="flex min-w-0 flex-1 flex-col gap-1 max-sm:contents">
          <div className="flex min-w-0 items-center gap-2">
            <h2 id={active ? titleId : undefined} className="truncate text-base max-sm:line-clamp-2 max-sm:whitespace-normal max-sm:wrap-anywhere max-sm:text-balance font-semibold tracking-tight">
              {view.title}
            </h2>
            {view.headerBadge}
          </div>
          {showMobileBack && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="-ml-1.5 max-w-full justify-start self-start text-muted-foreground hover:text-foreground max-sm:col-span-full max-sm:row-start-2 max-sm:justify-self-start lg:hidden"
              onClick={onBack}
            >
              <ChevronLeftIcon data-icon="inline-start" aria-hidden="true" />
              <span className="min-w-0 truncate">返回{view.parentTitle}</span>
            </Button>
          )}
          <p
            id={active ? descriptionId : undefined}
            className={
              view.description
                ? showMobileBack
                  ? "max-lg:sr-only lg:truncate lg:text-xs lg:text-muted-foreground"
                  : "min-w-0 break-all text-xs text-balance text-muted-foreground max-sm:col-span-full max-sm:row-start-2 sm:line-clamp-2"
                : "sr-only"
            }
          >
            {view.description ?? view.title}
          </p>
        </div>
        {onReturn ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0"
            aria-label={`回到此栏，${view.title}`}
            onClick={onReturn}
          >
            <CornerUpLeftIcon data-icon="inline-start" aria-hidden="true" />
            回到此栏
          </Button>
        ) : (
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
                      aria-label="在独立页面打开"
                      className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
                    />
                  }
                >
                  <ArrowUpRightIcon aria-hidden="true" />
                </TooltipTrigger>
                <TooltipContent className="inline-flex items-center gap-1.5">
                  <span>在独立页面打开</span>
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
        )}
      </SheetHeader>

      <div
        ref={bodyRef}
        tabIndex={active ? undefined : 0}
        aria-label={active ? undefined : view.title}
        onFocusCapture={(event) => {
          if (active && event.currentTarget.contains(event.target)) lastFocus.current = event.target;
        }}
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-4 pt-4 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:px-5 sm:pt-5 sm:pb-[calc(1.25rem+env(safe-area-inset-bottom))]"
      >
        {/* Only the current record accepts actions. Keep the comparison scroller interactive. */}
        <div inert={!active}>{view.children}</div>
      </div>

      {view.footer && (
        <div inert={!active} className="flex shrink-0 items-center justify-end gap-2 border-t bg-muted/50 px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:px-5">
          {view.footer}
        </div>
      )}
    </section>
  );
}
