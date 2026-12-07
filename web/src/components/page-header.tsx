import type { ReactNode } from "react";
import { cn } from "cn";

export type PageWidth = "flush" | "xl" | "lg" | "md" | "sm";

const WIDTH_CLS: Record<PageWidth, string> = {
  flush: "w-full",
  xl: "w-full",
  lg: "w-full",
  md: "mx-auto w-full max-w-5xl",
  sm: "mx-auto w-full max-w-3xl",
};

/** Intentional width container giving editorial pages comfortable line length without boxing. */
export function PageShell({
  width = "xl",
  children,
  className,
}: {
  width?: PageWidth;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      data-page-width={width}
      className={cn("admin-panel-enter flex flex-col gap-4 md:gap-5", WIDTH_CLS[width], className)}
    >
      {children}
    </div>
  );
}

/** Calm borderless page header with confident hierarchy and compact mobile rhythm. */
export function PageHeader({
  title,
  description,
  eyebrow,
  badge,
  actions,
  keepDescriptionOnMobile = false,
  className,
}: {
  title: string;
  description?: string;
  eyebrow?: ReactNode;
  badge?: ReactNode;
  actions?: ReactNode;
  keepDescriptionOnMobile?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-row flex-wrap items-end justify-between gap-x-4 gap-y-2.5",
        className,
      )}
    >
      <div className="flex min-w-0 flex-col gap-1">
        {eyebrow && (
          <div className="text-xs font-medium text-muted-foreground">{eyebrow}</div>
        )}
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <h1 className="text-xl leading-snug font-semibold tracking-tight text-foreground md:text-2xl">
            {title}
          </h1>
          {badge}
        </div>
        {description && (
          <p
            className={cn(
              "text-sm text-muted-foreground",
              !keepDescriptionOnMobile && "hidden md:block",
            )}
          >
            {description}
          </p>
        )}
      </div>
      {actions && (
        <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">{actions}</div>
      )}
    </div>
  );
}
