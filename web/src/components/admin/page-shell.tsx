import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, Check, Copy, RefreshCw } from "lucide-react";
import { Link, useBackNavigation, type ListReturn } from "@/navigation";
import { MobileHeaderBack } from "@/components/admin/mobile-chrome-context";
import { cn } from "@/lib/utils";
import { Button, buttonVariants } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export type PageWidth = "xl" | "lg" | "md" | "sm" | "flush";

const widthClass: Record<PageWidth, string> = {
  xl: "mx-auto flex w-full max-w-7xl min-w-0 flex-col gap-4 px-4 py-4 sm:gap-6 sm:py-6 lg:px-8",
  lg: "mx-auto flex w-full max-w-6xl min-w-0 flex-col gap-4 px-4 py-4 sm:gap-6 sm:py-6 lg:px-8",
  md: "mx-auto flex w-full max-w-4xl min-w-0 flex-col gap-4 px-4 py-4 sm:gap-6 sm:py-6 lg:px-8",
  sm: "mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-4 px-4 py-4 sm:gap-6 sm:py-6 lg:px-8",
  flush: "flex min-h-0 min-w-0 flex-1 flex-col",
};

export function PageShell({
  width = "xl",
  className,
  children,
  ...props
}: React.ComponentProps<"div"> & { width?: PageWidth }) {
  return (
    <div className={cn(widthClass[width], className)} {...props}>
      {children}
    </div>
  );
}

export function PageRefreshButton({
  busy = false,
  disabled = false,
  onClick,
  label = "刷新",
  className,
}: {
  busy?: boolean;
  disabled?: boolean;
  onClick: () => void;
  label?: string;
  className?: string;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      data-mobile-icon-button=""
      aria-busy={busy || undefined}
      disabled={disabled || busy}
      onClick={onClick}
      className={cn(
        "max-md:size-9 max-md:gap-0 max-md:px-0! max-md:[&_svg]:size-4",
        className,
      )}
    >
      <RefreshCw
        data-icon="inline-start"
        className={cn(busy && "animate-spin")}
      />
      <span className="sr-only md:not-sr-only">{label}</span>
    </Button>
  );
}

/** Real anchor back link that uses `navigate(-1)` on plain left-click when arriving from inside `/admin`. */
export function BackLink({
  back,
  className,
}: {
  back: ListReturn;
  className?: string;
}) {
  const goBack = useBackNavigation(back);
  return (
    <Link
      global={back.global ?? true}
      to={back.to}
      state={
        back.state && typeof back.state === "object"
          ? { ...(back.state as Record<string, unknown>), listReturnRestore: true }
          : { listReturnRestore: true }
      }
      onClick={(event) => {
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        ) {
          return;
        }
        event.preventDefault();
        goBack();
      }}
      className={cn(
        buttonVariants({ variant: "ghost", size: "xs" }),
        "-ml-2 text-muted-foreground hover:text-foreground",
        className,
      )}
    >
      <ArrowLeft data-icon="inline-start" />
      {back.label}
    </Link>
  );
}

export function PageHeader({
  title,
  description,
  keepDescriptionOnMobile = false,
  keepTitleOnMobile,
  badge,
  eyebrow,
  back,
  actions,
  hideActionsOnMobile = false,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  /** Keep stateful/record-specific summaries visible on phones; boilerplate intros hide below `md`. */
  keepDescriptionOnMobile?: boolean;
  /** Override whether `<h1>` stays visually rendered on mobile (`< md`); defaults to `false` on plain root pages whose title already lives in SiteHeader. */
  keepTitleOnMobile?: boolean;
  badge?: ReactNode;
  eyebrow?: ReactNode;
  back?: ListReturn;
  actions?: ReactNode;
  /** Hide the action container below `md` when those actions are promoted into the mobile top header. */
  hideActionsOnMobile?: boolean;
  className?: string;
}) {
  const showDescMobile = Boolean(description && keepDescriptionOnMobile);
  const showTitleMobile =
    keepTitleOnMobile ?? Boolean(eyebrow || badge || showDescMobile);
  const showActionsMobile = Boolean(actions && !hideActionsOnMobile);
  const collapseEntireHeaderOnMobile =
    !showTitleMobile && !showActionsMobile && !eyebrow && !badge && !showDescMobile;
  const compactMobileRow = !eyebrow && !showDescMobile;
  return (
    <>
      {back && <MobileHeaderBack back={back} />}
      <div
        className={cn(
          "flex min-w-0 flex-col gap-2 md:gap-3",
          collapseEntireHeaderOnMobile && "max-md:sr-only",
          className,
        )}
      >
        {back && (
          <div className="hidden items-center md:flex">
            <BackLink back={back} />
          </div>
        )}
        <div
          className={cn(
            "flex min-w-0 flex-wrap justify-between gap-x-3 gap-y-2.5 md:flex-nowrap md:items-start",
            compactMobileRow ? "items-center" : "items-start",
          )}
        >
          <div
            className={cn(
              "flex min-w-0 max-w-full flex-col gap-1",
              !showTitleMobile && !eyebrow && !badge && !showDescMobile && "max-md:sr-only",
            )}
          >
            {eyebrow && (
              <div className="break-all text-xs font-medium text-muted-foreground md:break-normal">
                {eyebrow}
              </div>
            )}
            <div className="flex min-w-0 flex-wrap items-center gap-2 md:gap-2.5">
              <h1
                className={cn(
                  "text-xl font-semibold tracking-tight text-foreground md:text-2xl",
                  !showTitleMobile && "max-md:sr-only",
                )}
              >
                {title}
              </h1>
              {badge}
            </div>
            {description && (
              <p
                className={cn(
                  "max-w-2xl text-pretty text-muted-foreground",
                  keepDescriptionOnMobile
                    ? "text-[0.8125rem] leading-5 md:text-sm"
                    : "hidden text-sm md:block",
                )}
              >
                {description}
              </p>
            )}
          </div>
          {actions && (
            <div
              data-page-header-actions=""
              className={cn(
                "flex max-w-full shrink-0 flex-wrap items-center gap-2",
                hideActionsOnMobile && "hidden md:flex",
              )}
            >
              {actions}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

export function DetailTwoColumn({
  main,
  rail,
  mobileRailFirst = false,
  className,
}: {
  main: ReactNode;
  rail: ReactNode;
  mobileRailFirst?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "grid min-w-0 grid-cols-1 items-start gap-5 sm:gap-6 lg:grid-cols-[minmax(0,1fr)_21rem] xl:grid-cols-[minmax(0,1fr)_22.5rem]",
        className,
      )}
    >
      <div className="flex min-w-0 flex-col gap-5 sm:gap-6">{main}</div>
      <aside
        className={cn(
          "flex min-w-0 flex-col gap-4 lg:sticky lg:top-16",
          mobileRailFirst && "order-first lg:order-none",
        )}
      >
        {rail}
      </aside>
    </div>
  );
}

export function SettingsSectionRow({
  title,
  description,
  children,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn(
        "grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-8",
        className,
      )}
    >
      <div className="flex min-w-0 flex-col gap-1 pt-0.5">
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
        {description && (
          <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>
        )}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

export function MetaRow({
  label,
  value,
  mono = false,
  multiline = false,
  copyValue,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  mono?: boolean;
  multiline?: boolean;
  copyValue?: string | null | undefined;
  className?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const plainValue = typeof value === "string" || typeof value === "number";
  const expandableMono =
    !multiline && !copyValue && mono && typeof value === "string" && value.length > 22;
  const copyLabel = `复制${String(label)}`;
  if (multiline) {
    return (
      <div
        className={cn(
          "flex min-w-0 flex-col gap-1 py-2.5 text-sm first:pt-0 last:pb-0",
          className,
        )}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="shrink-0 text-xs text-muted-foreground">{label}</span>
          {copyValue && !plainValue ? (
            <InlineCopyButton value={copyValue} label={copyLabel} />
          ) : null}
        </div>
        {copyValue && plainValue ? (
          <CopyableText
            value={copyValue}
            label={copyLabel}
            truncate={false}
            align="left"
            className={cn(
              "leading-relaxed text-foreground",
              mono ? "font-mono text-xs break-all" : "text-sm",
            )}
          >
            {value}
          </CopyableText>
        ) : (
          <div
            className={cn(
              "min-w-0 text-left leading-relaxed wrap-break-word text-foreground",
              mono ? "font-mono text-xs break-all" : "text-sm",
            )}
          >
            {value}
          </div>
        )}
      </div>
    );
  }
  return (
    <div
      className={cn(
        "flex min-w-0 justify-between gap-3 py-2 text-sm first:pt-0 last:pb-0",
        expanded ? "items-start" : "items-center",
        className,
      )}
    >
      <span className={cn("shrink-0 text-xs text-muted-foreground", expanded && "pt-0.5")}>
        {label}
      </span>
      <div
        className={cn(
          "flex min-w-0 flex-1 items-center justify-end gap-1.5 text-right text-foreground",
          mono ? "font-mono text-xs" : "text-sm",
        )}
      >
        {copyValue && plainValue ? (
          <CopyableText
            value={copyValue}
            label={copyLabel}
            truncate={mono}
            align="right"
          >
            {value}
          </CopyableText>
        ) : expandableMono ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-expanded={expanded}
            aria-label={expanded ? `收起${String(label)}` : `展开完整${String(label)}`}
            title={value}
            onClick={() => setExpanded((prev) => !prev)}
            className={cn(
              "h-auto min-h-0 max-w-full justify-end rounded px-1 py-0.5 text-right font-mono text-xs font-normal text-foreground hover:bg-muted/60 max-md:min-h-8",
              expanded ? "break-all whitespace-normal" : "truncate",
            )}
          >
            <span className={cn("min-w-0", expanded ? "break-all" : "truncate")}>
              {value}
            </span>
          </Button>
        ) : (
          <>
            <span
              className={cn("min-w-0", mono ? "truncate" : "wrap-break-word")}
              title={typeof value === "string" ? value : (copyValue ?? undefined)}
            >
              {value}
            </span>
            {copyValue ? <InlineCopyButton value={copyValue} label={copyLabel} /> : null}
          </>
        )}
      </div>
    </div>
  );
}

export function shouldIgnoreRowClick(event: React.MouseEvent): boolean {
  if (event.defaultPrevented || event.button !== 0) return true;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return true;
  const target = event.target as HTMLElement | null;
  if (
    target?.closest(
      'a, button, input, select, textarea, label, [role="button"], [role="checkbox"], [role="menuitem"], [data-slot="checkbox"]',
    )
  ) {
    return true;
  }
  const selection = typeof window !== "undefined" ? window.getSelection?.() : null;
  return Boolean(selection && selection.type === "Range" && selection.toString().length > 0);
}

function copiedToastTitle(label: string): string {
  const trimmed = label.trim();
  if (!trimmed || trimmed === "复制") return "已复制";
  return trimmed.startsWith("复制") ? `已${trimmed}` : `已复制${trimmed}`;
}

function hasActiveTextSelection(container: HTMLElement | null): boolean {
  if (typeof window === "undefined" || !container) return false;
  const selection = window.getSelection?.();
  if (!selection || selection.type !== "Range" || selection.toString().length === 0) {
    return false;
  }
  const { anchorNode, focusNode } = selection;
  return Boolean(
    (anchorNode && container.contains(anchorNode)) ||
      (focusNode && container.contains(focusNode)),
  );
}

export function CopyableText({
  value,
  children,
  label = "复制",
  truncate = true,
  align = "left",
  showValueInTooltip = false,
  className,
  textClassName,
}: {
  value: string;
  children?: ReactNode;
  label?: string;
  truncate?: boolean;
  align?: "left" | "right";
  showValueInTooltip?: boolean;
  className?: string;
  textClassName?: string;
}) {
  const [state, setState] = useState<"idle" | "success" | "error">("idle");
  const [copyTick, setCopyTick] = useState(0);
  const requestRef = useRef(0);
  const toastId = useId();
  const display = children ?? value;
  const displayStr =
    typeof display === "string" || typeof display === "number" ? String(display) : null;
  const showFullInTooltip =
    showValueInTooltip ||
    (truncate && value.length > 22) ||
    (displayStr !== null && displayStr !== value && displayStr !== `#${value}`);

  useLayoutEffect(() => {
    setState("idle");
    return () => {
      requestRef.current++;
    };
  }, [value]);

  useEffect(() => {
    if (state === "idle") return;
    const timer = window.setTimeout(
      () => setState("idle"),
      state === "error" ? 3000 : 1600,
    );
    return () => window.clearTimeout(timer);
  }, [state, copyTick]);

  const handleCopy = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (event.detail !== 0 && hasActiveTextSelection(event.currentTarget)) return;
    const current = ++requestRef.current;
    if (!navigator.clipboard?.writeText) {
      setState("error");
      setCopyTick((t) => t + 1);
      toast.add({
        id: toastId,
        title: "复制失败，请选中文本手动复制",
        type: "error",
        timeout: 4000,
      });
      return;
    }
    void navigator.clipboard
      .writeText(value)
      .then(() => {
        if (current !== requestRef.current) return;
        setState("success");
        setCopyTick((t) => t + 1);
        toast.add({
          id: toastId,
          title: copiedToastTitle(label),
          type: "success",
          timeout: 2200,
        });
      })
      .catch(() => {
        if (current !== requestRef.current) return;
        setState("error");
        setCopyTick((t) => t + 1);
        toast.add({
          id: toastId,
          title: "复制失败，请选中文本手动复制",
          type: "error",
          timeout: 4000,
        });
      });
  };

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            data-copy-text=""
            data-copy-state={state}
            title={showFullInTooltip ? `${value}（点击${label}）` : `点击${label}`}
            onClick={handleCopy}
            className={cn(
              "group/copy inline-flex h-auto min-h-6 max-md:min-h-8 min-w-0 max-w-[calc(100%+0.25rem)] shrink cursor-pointer select-text items-center gap-1 rounded-sm border-0 px-1 py-0.5 text-[length:inherit] leading-[inherit] font-normal tracking-[inherit] text-inherit transition-[color,background-color,box-shadow] hover:bg-muted/75 hover:text-foreground hover:underline hover:decoration-dashed hover:decoration-muted-foreground/60 hover:underline-offset-4 focus-visible:ring-inset active:scale-100! active:bg-muted",
              truncate ? "overflow-hidden whitespace-nowrap" : "whitespace-normal",
              align === "right"
                ? "-mr-1 justify-end text-right"
                : "-ml-1 justify-start text-left",
              state === "success" &&
                "bg-emerald-500/12 text-emerald-800 ring-1 ring-inset ring-emerald-500/25 hover:bg-emerald-500/15 hover:text-emerald-800 hover:no-underline dark:text-emerald-400 dark:hover:text-emerald-400",
              state === "error" &&
                "bg-destructive/10 text-danger-foreground ring-1 ring-inset ring-destructive/25 hover:bg-destructive/15 hover:text-danger-foreground hover:no-underline dark:text-red-300 dark:hover:text-red-300",
              className,
            )}
          />
        }
      >
        <span
          className={cn(
            "min-w-0",
            truncate ? "block truncate" : "whitespace-pre-wrap wrap-anywhere",
            textClassName,
          )}
        >
          {display}
        </span>
        {state === "success" ? (
          <Check className="size-3 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
        ) : (
          <Copy className="size-3 shrink-0 text-muted-foreground opacity-45 transition-opacity group-hover/copy:opacity-95 max-md:opacity-75" aria-hidden="true" />
        )}
        <span className="sr-only">，点击{label}</span>
      </TooltipTrigger>
      <TooltipContent>
        {state === "success" ? (
          "已复制"
        ) : state === "error" ? (
          "复制失败，请手动复制"
        ) : showFullInTooltip ? (
          <span className="flex max-w-xs flex-col gap-0.5 text-left">
            <span className="font-mono text-[11px] break-all">{value}</span>
            <span className="text-[11px] opacity-80">点击{label}</span>
          </span>
        ) : (
          `点击${label}`
        )}
      </TooltipContent>
    </Tooltip>
  );
}

export function InlineCopyButton({
  value,
  label = "复制",
  className,
}: {
  value: string;
  label?: string;
  className?: string;
}) {
  const [state, setState] = useState<"idle" | "success" | "error">("idle");
  const [copyTick, setCopyTick] = useState(0);
  const requestRef = useRef(0);
  const toastId = useId();

  useLayoutEffect(() => {
    setState("idle");
    return () => {
      requestRef.current++;
    };
  }, [value]);

  useEffect(() => {
    if (state === "idle") return;
    const timer = window.setTimeout(
      () => setState("idle"),
      state === "error" ? 3000 : 1600,
    );
    return () => window.clearTimeout(timer);
  }, [state, copyTick]);

  const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const current = ++requestRef.current;
    if (!navigator.clipboard?.writeText) {
      setState("error");
      setCopyTick((t) => t + 1);
      toast.add({
        id: toastId,
        title: "复制失败，请选中文本手动复制",
        type: "error",
        timeout: 4000,
      });
      return;
    }
    void navigator.clipboard
      .writeText(value)
      .then(() => {
        if (current !== requestRef.current) return;
        setState("success");
        setCopyTick((t) => t + 1);
        toast.add({
          id: toastId,
          title: copiedToastTitle(label),
          type: "success",
          timeout: 2200,
        });
      })
      .catch(() => {
        if (current !== requestRef.current) return;
        setState("error");
        setCopyTick((t) => t + 1);
        toast.add({
          id: toastId,
          title: "复制失败，请选中文本手动复制",
          type: "error",
          timeout: 4000,
        });
      });
  };

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            data-copy-state={state}
            className={cn("shrink-0 text-muted-foreground hover:text-foreground", className)}
            onClick={handleClick}
          />
        }
      >
        {state === "success" ? <Check className="text-emerald-700 dark:text-emerald-400" /> : <Copy />}
      </TooltipTrigger>
      <TooltipContent>
        {state === "success" ? "已复制" : state === "error" ? "复制失败，请手动复制" : label}
      </TooltipContent>
    </Tooltip>
  );
}
