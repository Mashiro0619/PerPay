import { useState, type ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";
import { cn } from "cn";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";

// Let the panel mount its content and keep it alive through the close animation.
function DeferredContent({ render }: { render: () => ReactNode }) {
  return render();
}

export function Disclosure({
  label,
  hint,
  defaultOpen = false,
  variant = "quiet",
  children,
  className,
}: {
  label: ReactNode;
  hint?: ReactNode;
  defaultOpen?: boolean;
  variant?: "quiet" | "bordered";
  children: ReactNode | (() => ReactNode);
  className?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className={cn(
        variant === "bordered" && "overflow-hidden rounded-lg border bg-card",
        className,
      )}
    >
      <CollapsibleTrigger
        className={cn(
          "group/disc flex w-full cursor-pointer flex-wrap items-center justify-between gap-x-3 gap-y-1 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-nowrap",
          variant === "quiet"
            ? "rounded-md py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
            : "rounded-lg px-4 py-3 text-sm font-medium text-foreground hover:bg-muted/40 data-panel-open:rounded-b-none",
        )}
      >
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <ChevronRightIcon
            aria-hidden="true"
            className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-(--motion-fast) group-data-[panel-open]/disc:rotate-90"
          />
          <span className="min-w-0 sm:truncate">{label}</span>
        </span>
        {hint && (
          <span className="min-w-0 max-w-full pl-5 text-xs font-normal text-muted-foreground tabular-nums sm:pl-0">
            {hint}
          </span>
        )}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div
          className={cn(
            variant === "quiet"
              ? "pt-2 pb-1"
              : "border-t px-4 py-3.5",
          )}
        >
          {typeof children === "function" ? <DeferredContent render={children} /> : children}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
