import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  type ReactNode,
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
  setDraft: (id: string, entry: DraftEntry | null) => void;
  allowNextNavigation: () => void;
}

const NOOP_CONTEXT: DraftContextValue = {
  setDraft: () => undefined,
  allowNextNavigation: () => undefined,
};

const DraftContext = createContext<DraftContextValue>(NOOP_CONTEXT);

/**
 * Coordinates React Router SPA navigation blocking whenever any mounted form
 * has registered unsaved changes (automatically wired through `<DirtyBar />`).
 */
export function DraftProvider({ children }: { children: ReactNode }) {
  const draftsRef = useRef<Map<string, DraftEntry>>(new Map());
  const bypassRef = useRef(false);
  const pending = useRef<{ draft: DraftEntry; pathname: string } | null>(null);

  const setDraft = useCallback((id: string, entry: DraftEntry | null) => {
    if (entry) {
      draftsRef.current.set(id, entry);
    } else {
      draftsRef.current.delete(id);
    }
  }, []);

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
    if (currentLocation.pathname === nextLocation.pathname) {
      return false;
    }
    if (draftsRef.current.size === 0) {
      return false;
    }
    for (const entry of draftsRef.current.values()) {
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
    () => ({ setDraft, allowNextNavigation, blockedNavigation }),
    [setDraft, allowNextNavigation, blockedNavigation],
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

/**
 * Registers dirty form state with `<DraftProvider />` so SPA route transitions
 * prompt before discarding unsaved edits. Safe no-op outside a DraftProvider.
 */
export function useRegisterDraft(
  dirty: boolean,
  options?: DraftEntry,
) {
  const id = useId();
  const { setDraft } = useContext(DraftContext);
  const allowRef = useRef(options?.allowPathname);
  allowRef.current = options?.allowPathname;
  const message = options?.message;
  const customLeavePrompt = options?.customLeavePrompt;

  useEffect(() => {
    if (!dirty) {
      setDraft(id, null);
      return;
    }
    setDraft(id, {
      message,
      customLeavePrompt,
      allowPathname: (nextPathname) => allowRef.current?.(nextPathname) ?? false,
    });
    return () => setDraft(id, null);
  }, [dirty, id, message, customLeavePrompt, setDraft]);
}

/** Allows programmatic post-delete or confirmed tab-switch navigations to bypass the blocker once. */
export function useDraftNavigation() {
  const { allowNextNavigation, blockedNavigation } = useContext(DraftContext);
  return { allowNextNavigation, blockedNavigation };
}
