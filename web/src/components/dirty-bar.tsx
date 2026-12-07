import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { RotateCcwIcon, SaveIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Spinner } from "@/components/ui/spinner";
import { useRegisterDraft } from "@/context/drafts";
import { shortcutLabel } from "@/lib/format";

let activeDirtyBarCount = 0;

/**
 * Viewport-fixed floating save bar portaled to `document.body` so ancestor animations
 * never trap `position: fixed`. Uses `data-dirty-bar` on `:root` (zero inline `style`)
 * to lift Base UI toasts cleanly above it. Supports `Ctrl/Cmd+S` save & `beforeunload` warning.
 */
export function DirtyBar({
  dirty,
  saving = false,
  disabled = false,
  message = "有未保存的更改",
  saveLabel = "保存更改",
  allowPathname,
  onSave,
  onReset,
}: {
  dirty: boolean;
  saving?: boolean;
  disabled?: boolean;
  message?: string;
  saveLabel?: string;
  allowPathname?: (nextPathname: string) => boolean;
  onSave: () => void;
  onReset: () => void;
}) {
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  useRegisterDraft(dirty, { message, allowPathname });

  useEffect(() => {
    if (!dirty) return;
    const root = document.documentElement;
    activeDirtyBarCount += 1;
    root.dataset.dirtyBar = "true";
    return () => {
      activeDirtyBarCount = Math.max(0, activeDirtyBarCount - 1);
      if (activeDirtyBarCount === 0) {
        delete root.dataset.dirtyBar;
      }
    };
  }, [dirty]);

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  useEffect(() => {
    if (!dirty || saving || disabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        !event.isComposing &&
        event.key.toLowerCase() === "s"
      ) {
        // Skip if a modal dialog or slide-over sheet is currently capturing focus.
        if (
          document.querySelector(
            '[data-slot="dialog-content"], [data-slot="alert-dialog-content"], [data-slot="sheet-content"]',
          )
        ) {
          return;
        }
        event.preventDefault();
        onSaveRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dirty, saving, disabled]);

  if (!dirty || typeof document === "undefined") return null;

  const shortcut = shortcutLabel("S");

  return createPortal(
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(0.75rem+var(--admin-mobile-nav-height)+var(--admin-bottom-bar-height)+env(safe-area-inset-bottom))] z-40 flex justify-center px-3 transition-[padding,bottom] duration-200 ease-linear sm:px-4 md:bottom-[calc(1rem+var(--admin-bottom-bar-height)+env(safe-area-inset-bottom))] md:pl-[calc(1rem+var(--admin-sidebar-offset))]">
      <div
        role="region"
        aria-label="未保存更改操作栏"
        data-slot="dirty-bar"
        className="admin-panel-enter admin-surface-elevated admin-float-enter pointer-events-auto flex w-full max-w-xl items-center justify-between gap-2.5 rounded-xl bg-popover px-3.5 py-2.5 text-popover-foreground ring-1 ring-border sm:gap-3 sm:px-4"
      >
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <span
            aria-hidden="true"
            className="size-2 shrink-0 rounded-full bg-warning-foreground"
          />
          <span className="truncate font-medium sm:hidden">未保存更改</span>
          <span className="hidden truncate font-medium sm:inline">{message}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={saving}
            onClick={onReset}
          >
            <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
            放弃
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={saving || disabled}
            onClick={onSave}
          >
            {saving ? (
              <Spinner data-icon="inline-start" aria-hidden="true" />
            ) : (
              <SaveIcon data-icon="inline-start" aria-hidden="true" />
            )}
            <span>{saveLabel}</span>
            <Kbd className="ml-1 hidden border border-primary-foreground/25 bg-primary-foreground/15 text-[10px] text-primary-foreground sm:inline-flex">
              {shortcut}
            </Kbd>
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
