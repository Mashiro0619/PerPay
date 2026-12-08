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
