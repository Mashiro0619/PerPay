import { cn } from "cn";
import type { LabelSpec, StatusTone } from "@/lib/labels";

const DOT_TONE: Record<StatusTone, string> = {
  success: "bg-success-foreground",
  warning: "bg-warning-foreground",
  danger: "bg-danger-foreground",
  neutral: "bg-foreground/65",
  muted: "bg-muted-foreground/55",
};

const TEXT_TONE: Record<StatusTone, string> = {
  success: "text-foreground",
  warning: "text-foreground",
  danger: "text-danger-foreground",
  neutral: "text-foreground",
  muted: "text-muted-foreground",
};

const PILL_TONE: Record<StatusTone, string> = {
  success: "border-border bg-background text-foreground",
  warning: "border-border bg-background text-foreground",
  danger: "border-danger-foreground/30 bg-background text-danger-foreground",
  neutral: "border-border bg-background text-foreground",
  muted: "border-border bg-background text-muted-foreground",
};

/**
 * Quiet inline dot + label indicator for dense lists and headers.
 * Uses subtle CSS breathing pulse ONLY for live / in-flight states.
 */
export function StatusDot({
  label,
  tone = "muted",
  className,
  pulse = false,
}: {
  label: string;
  tone?: StatusTone;
  className?: string;
  pulse?: boolean;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-sm whitespace-nowrap",
        TEXT_TONE[tone],
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          DOT_TONE[tone],
          pulse && "admin-status-pulse",
        )}
      />
      <span>{label}</span>
    </span>
  );
}

/**
 * Calm monochrome outline status badge matching shadcn/ui dashboard-01.
 * Opaque background ensures deterministic WCAG contrast across light and dark modes.
 */
export function StatusPill({
  spec,
  label,
  tone,
  pulse = false,
  size = "sm",
  className,
}: {
  spec?: LabelSpec;
  label?: string;
  tone?: StatusTone;
  pulse?: boolean;
  size?: "xs" | "sm";
  className?: string;
}) {
  const resolvedLabel = label ?? spec?.label ?? "—";
  const resolvedTone = tone ?? spec?.tone ?? "muted";

  return (
    <span
      data-slot="status-pill"
      data-tone={resolvedTone}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-full border font-medium whitespace-nowrap tabular-nums",
        size === "xs" ? "h-5 px-2 text-xs leading-none" : "h-6 px-2.5 text-xs leading-none",
        PILL_TONE[resolvedTone],
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          DOT_TONE[resolvedTone],
          pulse && "admin-status-pulse",
        )}
      />
      <span>{resolvedLabel}</span>
    </span>
  );
}
