import { useEffect, useRef, useState } from "react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { shortId } from "@/lib/format";

/** Show as much of a monospaced identifier as fits without losing its distinguishing suffix. */
export function CompactId({ value, className }: { value: string; className?: string }) {
  return (
    <span title={value} className={cn("min-w-0 max-w-full truncate font-mono", className)}>
      {value.length <= 12 ? value : (
        <>
          <span className="inline-block max-w-[calc(100%-6ch)] truncate align-bottom">
            {value.slice(0, -6)}
          </span>{value.slice(-6)}
        </>
      )}
    </span>
  );
}

function hasSelectionInside(container: HTMLElement | null): boolean {
  if (!container || typeof window === "undefined") return false;
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.toString().length === 0) return false;
  return Boolean(
    (sel.anchorNode && container.contains(sel.anchorNode)) ||
      (sel.focusNode && container.contains(sel.focusNode)),
  );
}

/**
 * Click-to-copy value inspired by PerPay Checkout's quiet dotted-underline style.
 * Preserves native drag-selection; shows subtle checkmark pop on copy without icon clutter.
 */
export function CopyText({
  value,
  display,
  truncate = false,
  wrap = false,
  mono = true,
  label = "复制",
  subtle = false,
  className,
}: {
  value: string | null | undefined;
  display?: string;
  truncate?: boolean | "middle";
  /** Allow long values (e.g. API endpoint paths on mobile) to wrap cleanly instead of clipping. */
  wrap?: boolean;
  mono?: boolean;
  label?: string;
  /** Render as quiet click-to-copy inline text without a trailing copy icon. */
  subtle?: boolean;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const reqIdRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    reqIdRef.current += 1;
    setCopied(false);
  }, [value]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  if (!value) {
    return <span className="text-muted-foreground">—</span>;
  }

  const shown = display ?? (truncate === true ? shortId(value) : value);
  const text = truncate === "middle" && !wrap ? <CompactId value={shown} /> : shown;

  const performCopy = (event: React.MouseEvent, respectInlineSelection: boolean) => {
    // Only defer to drag-selection on pointer clicks targeting this inline text (never keyboard or icon button).
    if (
      respectInlineSelection &&
      event.detail !== 0 &&
      hasSelectionInside(event.currentTarget as HTMLElement)
    ) {
      return;
    }
    event.stopPropagation();
    if (!navigator.clipboard) {
      toast.add({ title: "无法访问剪贴板，请手动复制", type: "warning" });
      return;
    }
    const id = ++reqIdRef.current;
    void navigator.clipboard.writeText(value).then(
      () => {
        if (!mountedRef.current || reqIdRef.current !== id) return;
        setCopied(true);
        const target = label.replace(/^复制\s*/, "").trim();
        toast.add({
          title: target && label !== "复制" ? `已复制${target}` : "已复制到剪贴板",
          type: "success",
          timeout: 1500,
        });
      },
      () => {
        if (!mountedRef.current || reqIdRef.current !== id) return;
        toast.add({ title: "复制失败，请手动选中复制", type: "error" });
      },
    );
  };

  if (subtle) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="xs"
        onClick={(e) => performCopy(e, true)}
        title={`${value}（点击复制）`}
        aria-label={`${label} ${shown}`}
        data-copy-feedback={copied ? "" : undefined}
        className={cn(
          "admin-copy-inline group/copy inline-flex h-auto max-w-full min-w-0 shrink items-center gap-0 rounded-sm border-0 px-0 py-0 text-left font-normal text-inherit select-text hover:bg-transparent hover:text-foreground",
          mono && "font-mono text-xs tabular-nums",
          copied && "bg-success/85 text-success-foreground ring-2 ring-success/85",
          className,
        )}
      >
        <span className={cn("min-w-0", wrap ? "break-all whitespace-normal" : "truncate")}>
          {text}
        </span>
      </Button>
    );
  }

  return (
    <span
      className={cn(
        "group/copy inline-flex max-w-full min-w-0 items-center gap-1",
        mono && "font-mono text-xs tabular-nums",
        className,
      )}
    >
      <span
        title={value}
        onClick={(e) => e.stopPropagation()}
        className={cn("select-all", wrap ? "break-all whitespace-normal" : "truncate")}
      >
        {text}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={label === "复制" ? `复制 ${shown}` : label}
        onClick={(e) => performCopy(e, false)}
        className="size-6 shrink-0 text-muted-foreground hover:text-foreground"
      >
        {copied ? (
          <CheckIcon
            data-copy-feedback=""
            className="size-3 text-success-foreground"
            aria-hidden="true"
          />
        ) : (
          <CopyIcon className="size-3" aria-hidden="true" />
        )}
      </Button>
    </span>
  );
}
