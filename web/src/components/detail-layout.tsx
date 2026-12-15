import type { ReactNode } from "react";
import { Link } from "react-router";
import { ArrowLeftIcon } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";

/** Mobile-only back button (desktop >= sm uses SiteHeader breadcrumb links). */
export function MobileBackLink({
  to,
  label = "返回",
  className,
}: {
  to: string;
  label?: string;
  className?: string;
}) {
  return (
    <div className={cn("sm:hidden", className)}>
      <Button
        variant="ghost"
        size="xs"
        className="-ml-2 text-muted-foreground hover:text-foreground"
        render={<Link to={to} />}
        nativeButton={false}
      >
        <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
        {label}
      </Button>
    </div>
  );
}

export function DetailPageHeader({
  backTo,
  backLabel = "返回",
  title,
  subtitle,
  badge,
  actions,
}: {
  backTo: string;
  backLabel?: string;
  title: string;
  subtitle?: ReactNode;
  badge?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      {/* On >= sm, SiteHeader renders clickable parent breadcrumb links; keep back button on compact screens. */}
      <MobileBackLink to={backTo} label={backLabel} />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <h1 className="min-w-0 text-xl leading-snug font-semibold tracking-tight text-foreground md:text-2xl">
              {title}
            </h1>
            {badge}
          </div>
          {subtitle && (
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              {subtitle}
            </div>
          )}
        </div>
        {actions && (
          <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>
        )}
      </div>
    </div>
  );
}

/**
 * Flat architectural section without heavy card-inside-card chrome.
 * Uses hairline spacing and crisp typography so content breathes.
 */
export function SectionBlock({
  title,
  description,
  action,
  children,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("flex min-w-0 flex-col gap-3", className)}>
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="text-sm font-semibold tracking-tight text-foreground">{title}</h2>
          {description && (
            <p className="text-xs leading-relaxed text-muted-foreground wrap-anywhere">
              {description}
            </p>
          )}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      {children}
    </section>
  );
}

/**
 * Sidebar-aware 2-column settings row using `@container/main` so narrow viewports
 * stack cleanly instead of crushing form fields beside an open sidebar.
 */
export function SettingsSectionRow({
  title,
  description,
  action,
  children,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn(
        "grid grid-cols-1 gap-4 border-b border-border/75 py-6 first:pt-1 last:border-b-0 @3xl/main:grid-cols-[260px_minmax(0,1fr)] @3xl/main:gap-10 @4xl/main:grid-cols-[280px_minmax(0,1fr)]",
        className,
      )}
    >
      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-semibold tracking-tight text-foreground">{title}</h2>
        {description && (
          <p className="text-xs leading-relaxed text-pretty text-muted-foreground">
            {description}
          </p>
        )}
        {action && <div className="pt-2">{action}</div>}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

const STEP_STATE_SR = {
  done: "已完成",
  active: "进行中",
  error: "异常",
  idle: "未开始",
  skipped: "不适用",
};

/** Accessible multi-step hairline lifecycle bar (e.g. 下单 → 收款 → 通知). */
export function StepProgressBar({
  steps,
  ariaLabel = "订单进度",
  className,
}: {
  steps: ReadonlyArray<{
    readonly label: string;
    readonly meta?: string;
    readonly state: keyof typeof STEP_STATE_SR;
  }>;
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <ol aria-label={ariaLabel} className={cn("grid auto-cols-fr grid-flow-col gap-1.5", className)}>
      {steps.map((s, idx) => {
        const align =
          idx === 0
            ? "items-start text-left"
            : idx === steps.length - 1
              ? "items-end text-right"
              : "items-center text-center";
        return (
          <li
            key={idx}
            aria-current={s.state === "active" || s.state === "error" ? "step" : undefined}
            className={cn("flex min-w-0 flex-col gap-1.5", align)}
          >
            <span
              aria-hidden="true"
              className={cn(
                "h-1.5 w-full rounded-full transition-colors",
                s.state === "done" && "bg-foreground",
                s.state === "active" && "bg-warning-foreground",
                s.state === "error" && "bg-danger-foreground",
                (s.state === "idle" || s.state === "skipped") && "bg-border",
              )}
            />
            <span
              className={cn(
                "max-w-full flex-1 text-xs text-balance",
                s.state === "done" && "font-medium text-foreground",
                s.state === "active" && "font-medium text-warning-foreground",
                s.state === "error" && "font-medium text-danger-foreground",
                (s.state === "idle" || s.state === "skipped") && "text-muted-foreground",
              )}
            >
              {s.label}
              <span className="sr-only">（{STEP_STATE_SR[s.state]}）</span>
            </span>
            {s.meta && (
              <span className="max-w-full truncate text-[11px] text-muted-foreground tabular-nums">
                {s.meta}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** Approximate column width so CJK prose wraps into stacked left-aligned blocks cleanly. */
function visualTextWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    width += /[\u2e80-\u9fff\uff00-\uffef]/u.test(ch) ? 2 : 1;
  }
  return width;
}

/**
 * Compact receipt-style key-value row. Automatically stacks long wrapped prose
 * left-aligned beneath the label so multi-line remarks stay easy to scan.
 */
export function MetaRow({
  label,
  value,
  mono = false,
  tabular = false,
  wrap = false,
  multiline = false,
  labelClassName,
  className,
}: {
  label: string;
  value: ReactNode;
  mono?: boolean;
  tabular?: boolean;
  wrap?: boolean;
  multiline?: boolean;
  labelClassName?: string;
  className?: string;
}) {
  const isPlainText = typeof value === "string" || typeof value === "number";
  const shouldStack =
    multiline ||
    (wrap &&
      !tabular &&
      !mono &&
      typeof value === "string" &&
      (visualTextWidth(value) > 36 || value.includes("\n")));

  if (shouldStack) {
    return (
      <div className={cn("flex min-w-0 flex-col gap-1.5 py-2 text-sm", className)}>
        <span className={cn("text-xs text-muted-foreground", labelClassName)}>{label}</span>
        <div
          className={cn(
            "min-w-0 rounded-md bg-muted/45 px-3 py-2 text-left text-xs leading-relaxed text-foreground wrap-anywhere whitespace-pre-wrap",
            tabular && "tabular-nums",
            mono && "font-mono tabular-nums",
          )}
        >
          {value ?? <span className="text-muted-foreground">—</span>}
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "flex min-w-0 justify-between gap-4 py-1.5 text-sm",
        wrap ? "items-start" : "items-center",
        className,
      )}
    >
      <span className={cn("shrink-0 text-muted-foreground", labelClassName)}>{label}</span>
      <span
        title={!wrap && typeof value === "string" ? value : undefined}
        className={cn(
          "min-w-0 text-right text-foreground",
          wrap
            ? "wrap-anywhere"
            : isPlainText
              ? "truncate"
              : "inline-flex max-w-full items-center justify-end",
          tabular && "tabular-nums",
          mono && "font-mono text-xs tabular-nums",
        )}
      >
        {value ?? <span className="text-muted-foreground">—</span>}
      </span>
    </div>
  );
}

/** Extract scheme+host origin from an HTTP(S) URL without exposing path or query parameters. */
export function safeUrlOrigin(url?: string | null): string | null {
  const value = url?.trim();
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if ((parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.host) {
      return `${parsed.protocol}//${parsed.host}`;
    }
    return null;
  } catch {
    return null;
  }
}
