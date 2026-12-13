import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { RotateCcwIcon, SaveIcon } from "lucide-react";
import { cn } from "cn";
import { Button, ButtonBusyContent } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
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
  headless = false,
  customLeavePrompt,
  message = "有未保存的更改",
  saveLabel = "保存更改",
  allowPathname,
  onSave,
  onBlockedSave,
  onReset,
}: {
  dirty: boolean;
  saving?: boolean;
  disabled?: boolean;
  headless?: boolean;
  customLeavePrompt?: boolean;
  message?: string;
  saveLabel?: string;
  allowPathname?: (nextPathname: string) => boolean;
  onSave: () => void;
  onBlockedSave?: () => void;
  onReset: () => void;
}) {
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const onBlockedSaveRef = useRef(onBlockedSave);
  onBlockedSaveRef.current = onBlockedSave;
  useRegisterDraft(dirty, { message, allowPathname, customLeavePrompt });

  const [rendered, setRendered] = useState(dirty);
  if (dirty && !rendered) {
    setRendered(true);
  }
  useEffect(() => {
    if (dirty || !rendered) return;
    const timer = window.setTimeout(() => setRendered(false), 160);
    return () => window.clearTimeout(timer);
  }, [dirty, rendered]);

  useEffect(() => {
    if (!dirty || headless) return;
    const root = document.documentElement;
    activeDirtyBarCount += 1;
    root.dataset.dirtyBar = "true";
    return () => {
      activeDirtyBarCount = Math.max(0, activeDirtyBarCount - 1);
      if (activeDirtyBarCount === 0) {
        delete root.dataset.dirtyBar;
      }
    };
  }, [dirty, headless]);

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
    if (!dirty || saving) return;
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
        if (disabled) {
          onBlockedSaveRef.current?.();
          return;
        }
        onSaveRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dirty, saving, disabled]);

  if (headless || !rendered || typeof document === "undefined") return null;

  const shortcut = shortcutLabel("S");

  return createPortal(
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(0.75rem+var(--admin-mobile-nav-height)+var(--admin-bottom-bar-height)+env(safe-area-inset-bottom))] z-40 flex justify-center px-3 sm:px-4 md:bottom-[calc(1rem+var(--admin-bottom-bar-height)+env(safe-area-inset-bottom))] md:pl-[calc(1rem+var(--admin-sidebar-offset))]">
      <div
        role="region"
        aria-label="未保存更改操作栏"
        aria-hidden={!dirty || undefined}
        data-slot="dirty-bar"
        data-state={dirty ? "open" : "closed"}
        className={cn(
          "admin-surface-elevated admin-float-enter flex w-full max-w-xl items-center justify-between gap-2.5 rounded-xl bg-popover px-3.5 py-2.5 text-popover-foreground ring-1 ring-border sm:gap-3 sm:px-4",
          dirty
            ? "pointer-events-auto opacity-100 translate-y-0"
            : "pointer-events-none opacity-0 translate-y-2.5",
        )}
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
            disabled={saving || !dirty}
            onClick={onReset}
          >
            <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
            放弃
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={saving || disabled || !dirty}
            onClick={onSave}
          >
            <ButtonBusyContent pending={saving}>
              <SaveIcon data-icon="inline-start" aria-hidden="true" />
              <span>{saveLabel}</span>
              <Kbd className="ml-1 hidden border border-primary-foreground/25 bg-primary-foreground/15 text-[10px] text-primary-foreground sm:inline-flex">
                {shortcut}
              </Kbd>
            </ButtonBusyContent>
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
