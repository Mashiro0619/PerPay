import { useEffect, useState } from "react";
import { RotateCcw, Save } from "lucide-react";
import { prefersReducedMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Spinner } from "@/components/ui/spinner";

let activeDirtyBarCount = 0;

function syncDirtyBarAttribute() {
  if (typeof document === "undefined") return;
  if (activeDirtyBarCount > 0) {
    document.documentElement.dataset.dirtyBar = "true";
  } else {
    delete document.documentElement.dataset.dirtyBar;
  }
}

function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
}

/**
 * Registers a Ctrl+S / Cmd+S shortcut for form submission while enabled.
 * Automatically ignores presses when a confirmation AlertDialog is open.
 */
export function useFormSaveShortcut(enabled: boolean, onSave: () => void) {
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== "s") return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      event.preventDefault();
      onSave();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled, onSave]);
}

export function StickyDirtyBar({
  dirty,
  pending = false,
  disabled = false,
  formId,
  onSave,
  onReset,
  label = "有未保存的更改",
  saveLabel = "保存更改",
  pendingLabel = "正在保存…",
  resetLabel = "撤销",
  className,
}: {
  dirty: boolean;
  pending?: boolean;
  disabled?: boolean;
  formId?: string;
  onSave?: () => void;
  onReset?: () => void;
  label?: string;
  saveLabel?: string;
  pendingLabel?: string;
  resetLabel?: string;
  className?: string;
}) {
  const [rendered, setRendered] = useState(dirty);
  const [exiting, setExiting] = useState(false);

  useEffect(() => {
    if (dirty) {
      setRendered(true);
      setExiting(false);
      return;
    }
    if (!rendered) return;
    const isJsdom =
      typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent);
    if (isJsdom || prefersReducedMotion()) {
      setRendered(false);
      setExiting(false);
      return;
    }
    setExiting(true);
    const timer = window.setTimeout(() => {
      setRendered(false);
      setExiting(false);
    }, 170);
    return () => window.clearTimeout(timer);
  }, [dirty, rendered]);

  useEffect(() => {
    if (!rendered) return;
    activeDirtyBarCount += 1;
    syncDirtyBarAttribute();
    return () => {
      activeDirtyBarCount = Math.max(0, activeDirtyBarCount - 1);
      syncDirtyBarAttribute();
    };
  }, [rendered]);

  if (!rendered) return null;

  const shortcut = isApplePlatform() ? "⌘S" : "Ctrl S";
  const isExiting = exiting || !dirty;
  const saveDisabled = disabled || pending || isExiting;

  return (
    <div
      role="region"
      aria-label="未保存更改操作栏"
      inert={isExiting || undefined}
      data-sticky-dirty-bar
      data-state={isExiting ? "closed" : "open"}
      className={cn(
        "fixed inset-x-3 bottom-[calc(0.75rem+env(safe-area-inset-bottom)+var(--admin-mobile-nav-height,0px)+var(--admin-bottom-bar-height,0px))] z-30 flex items-center justify-between gap-2 rounded-xl border bg-popover/95 px-3 py-2 text-sm text-popover-foreground shadow-lg ring-1 ring-foreground/10 backdrop-blur supports-backdrop-filter:bg-popover/85",
        "md:sticky md:inset-x-auto md:bottom-4 md:mx-auto md:w-fit md:max-w-full md:gap-3 md:px-3.5",
        "transition-[opacity,translate,scale,transform] duration-(--motion-base) ease-(--motion-ease-enter)",
        exiting
          ? "pointer-events-none translate-y-2.5 scale-[0.98] opacity-0 duration-(--motion-fast) ease-(--motion-ease-exit)"
          : "starting:translate-y-2.5 starting:scale-[0.98] starting:opacity-0",
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden="true"
          className="size-2 shrink-0 rounded-full bg-amber-500 dark:bg-amber-400"
        />
        <span role="status" aria-live="polite" className="truncate text-xs font-medium md:text-sm">
          <span className="md:hidden">{label === "有未保存的更改" ? "未保存" : label}</span>
          <span className="hidden md:inline">{label}</span>
        </span>
        <Kbd className="hidden shrink-0 md:inline-flex">{shortcut}</Kbd>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {onReset && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={pending || disabled || isExiting}
            onClick={onReset}
            className="max-md:h-9 max-md:px-2.5"
          >
            <RotateCcw data-icon="inline-start" aria-hidden="true" />
            {resetLabel}
          </Button>
        )}
        <Button
          form={onSave ? undefined : formId}
          type={onSave ? "button" : "submit"}
          size="sm"
          disabled={saveDisabled}
          aria-busy={pending}
          onClick={onSave}
          className="max-md:h-9 max-md:px-3"
        >
          {pending ? (
            <Spinner aria-hidden="true" data-icon="inline-start" />
          ) : (
            <Save data-icon="inline-start" aria-hidden="true" />
          )}
          <span>{pending ? pendingLabel : saveLabel}</span>
        </Button>
      </div>
    </div>
  );
}
