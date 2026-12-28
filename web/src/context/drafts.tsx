import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import { useBlocker } from "react-router";
import { ConfirmDialog } from "@/components/confirm-dialog";

interface DraftEntry {
  customLeavePrompt?: boolean;
  message?: string;
  allowPathname?: (nextPathname: string) => boolean;
}

interface DraftContextValue {
  blockedNavigation?: { pathname: string; proceed: () => void; reset: () => void };
  drafts?: Set<RefObject<DraftEntry>>;
  allowNextNavigation: () => void;
}

const NOOP_CONTEXT: DraftContextValue = {
  allowNextNavigation: () => undefined,
};

const DraftContext = createContext<DraftContextValue>(NOOP_CONTEXT);

/**
 * Coordinates React Router SPA navigation blocking whenever any mounted form
 * has registered unsaved changes (automatically wired through `<DirtyBar />`).
 */
export function DraftProvider({ children }: { children: ReactNode }) {
  const drafts = useMemo(() => new Set<RefObject<DraftEntry>>(), []);
  const bypassRef = useRef(false);
  const pending = useRef<{ draft: DraftEntry; pathname: string } | null>(null);

  const allowNextNavigation = useCallback(() => {
    bypassRef.current = true;
    queueMicrotask(() => {
      bypassRef.current = false;
    });
  }, []);

  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    if (bypassRef.current) {
      bypassRef.current = false;
      return false;
    }
    if (currentLocation.pathname === nextLocation.pathname) return false;
    for (const { current: entry } of drafts) {
      if (!entry.allowPathname?.(nextLocation.pathname)) {
        pending.current = { draft: entry, pathname: nextLocation.pathname };
        return true;
      }
    }
    return false;
  });

  // Keep the app-relative destination supplied to useBlocker (without the router basename).
  const blocked = blocker.state === "blocked" ? pending.current : null;
  const activeMessage = blocked?.draft.message;
  const blockedNavigation = useMemo(() => {
    if (blocker.state !== "blocked" || !blocked?.draft.customLeavePrompt) return undefined;
    return { pathname: blocked.pathname, proceed: blocker.proceed, reset: blocker.reset };
  }, [blocker, blocked]);

  const value = useMemo<DraftContextValue>(
    () => ({ drafts, allowNextNavigation, blockedNavigation }),
    [drafts, allowNextNavigation, blockedNavigation],
  );

  return (
    <DraftContext.Provider value={value}>
      {children}
      <ConfirmDialog
        open={blocker.state === "blocked" && !blockedNavigation}
        onOpenChange={(open) => {
          if (!open && blocker.state === "blocked") {
            blocker.reset();
          }
        }}
        title="放弃未保存的更改？"
        description={
          activeMessage
            ? `${activeMessage}，离开当前页面后这些修改将会丢失。`
            : "当前页面存在尚未保存的修改，离开后这些修改将会丢失。"
        }
        confirmLabel="放弃并离开"
        cancelLabel="留在当前页"
        destructive
        onConfirm={() => {
          if (blocker.state === "blocked") {
            blocker.proceed();
          }
        }}
      />
    </DraftContext.Provider>
  );
}

/** Only active forms need to block reloads. SPA navigation uses each form's own rules. */
export function useRegisterDraft(dirty: boolean, options: DraftEntry & { saving?: boolean } = {}) {
  const { drafts } = useContext(DraftContext);
  const entry = useRef(options);
  useLayoutEffect(() => {
    entry.current = options;
  });

  const active = dirty || Boolean(options.saving);
  useEffect(() => {
    if (!active) return;
    if (dirty) drafts?.add(entry);
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      drafts?.delete(entry);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [active, dirty, drafts]);
}

/** Allows programmatic post-delete or confirmed tab-switch navigations to bypass the blocker once. */
export function useDraftNavigation() {
  const { allowNextNavigation, blockedNavigation } = useContext(DraftContext);
  return { allowNextNavigation, blockedNavigation };
}
