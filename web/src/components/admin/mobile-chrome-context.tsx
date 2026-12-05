import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { ListReturn } from "@/navigation";
import { cn } from "@/lib/utils";

export interface MobileBackConfig {
  label: string;
  to?: string;
  state?: unknown;
  global?: boolean;
  fromKey?: string;
  canPop?: boolean;
  onBack?: () => void;
}

export interface MobileTitleOverride {
  title: string;
  badge?: ReactNode;
  badgeKey?: string | number | boolean;
  subtitle?: string;
}

interface MobileChromeActionsValue {
  setActionsHost: (node: HTMLDivElement | null) => void;
  setBottomHost: (node: HTMLDivElement | null) => void;
  setMoreOpen: (open: boolean) => void;
  registerBack: (id: string, config: MobileBackConfig | null) => void;
  registerTitle: (id: string, config: MobileTitleOverride | null) => void;
  registerBatch: (id: string, active: boolean) => void;
  registerBottomActionBar: (id: string, active: boolean) => void;
}

interface MobileChromeHostsValue {
  actionsHost: HTMLDivElement | null;
  bottomHost: HTMLDivElement | null;
}

interface MobileChromeContextValue extends MobileChromeActionsValue, MobileChromeHostsValue {
  moreOpen: boolean;
  back: MobileBackConfig | null;
  titleOverride: MobileTitleOverride | null;
  batchActive: boolean;
  hasBottomActionBar: boolean;
}

const MobileChromeActionsContext = createContext<MobileChromeActionsValue | null>(null);
const MobileChromeHostsContext = createContext<MobileChromeHostsValue | null>(null);
const MobileChromeContext = createContext<MobileChromeContextValue | null>(null);

function sameBackConfig(a: MobileBackConfig, b: MobileBackConfig): boolean {
  return (
    a.label === b.label &&
    a.to === b.to &&
    a.global === b.global &&
    a.fromKey === b.fromKey &&
    a.canPop === b.canPop &&
    Object.is(a.state, b.state) &&
    Object.is(a.onBack, b.onBack)
  );
}

export function MobileChromeProvider({ children }: { children: ReactNode }) {
  const [actionsHost, setActionsHost] = useState<HTMLDivElement | null>(null);
  const [bottomHost, setBottomHost] = useState<HTMLDivElement | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [backStack, setBackStack] = useState<Array<{ id: string; config: MobileBackConfig }>>([]);
  const [titleStack, setTitleStack] = useState<
    Array<{ id: string; config: MobileTitleOverride }>
  >([]);
  const [batchIds, setBatchIds] = useState<string[]>([]);
  const [bottomBarIds, setBottomBarIds] = useState<string[]>([]);

  const registerBack = useCallback((id: string, config: MobileBackConfig | null) => {
    setBackStack((prev) => {
      const existingIndex = prev.findIndex((item) => item.id === id);
      if (!config) {
        return existingIndex === -1 ? prev : prev.filter((item) => item.id !== id);
      }
      if (
        existingIndex === prev.length - 1 &&
        existingIndex !== -1 &&
        sameBackConfig(prev[existingIndex]!.config, config)
      ) {
        return prev;
      }
      if (existingIndex !== -1 && sameBackConfig(prev[existingIndex]!.config, config)) {
        return prev;
      }
      const filtered = existingIndex === -1 ? prev : prev.filter((item) => item.id !== id);
      return [...filtered, { id, config }];
    });
  }, []);

  const registerTitle = useCallback((id: string, config: MobileTitleOverride | null) => {
    setTitleStack((prev) => {
      const existingIndex = prev.findIndex((item) => item.id === id);
      if (!config) {
        return existingIndex === -1 ? prev : prev.filter((item) => item.id !== id);
      }
      const prevConfig = existingIndex !== -1 ? prev[existingIndex]!.config : null;
      if (
        prevConfig &&
        prevConfig.title === config.title &&
        prevConfig.subtitle === config.subtitle &&
        (config.badgeKey !== undefined
          ? prevConfig.badgeKey === config.badgeKey
          : Object.is(prevConfig.badge, config.badge))
      ) {
        return prev;
      }
      const filtered = existingIndex === -1 ? prev : prev.filter((item) => item.id !== id);
      return [...filtered, { id, config }];
    });
  }, []);

  const registerBatch = useCallback((id: string, active: boolean) => {
    setBatchIds((prev) => {
      const has = prev.includes(id);
      if (active && !has) return [...prev, id];
      if (!active && has) return prev.filter((x) => x !== id);
      return prev;
    });
  }, []);

  const registerBottomActionBar = useCallback((id: string, active: boolean) => {
    setBottomBarIds((prev) => {
      const has = prev.includes(id);
      if (active && !has) return [...prev, id];
      if (!active && has) return prev.filter((x) => x !== id);
      return prev;
    });
  }, []);

  const batchActive = batchIds.length > 0;
  const hasBottomActionBar = bottomBarIds.length > 0;

  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    if (batchActive) root.setAttribute("data-mobile-batch-bar", "true");
    else root.removeAttribute("data-mobile-batch-bar");
    return () => root.removeAttribute("data-mobile-batch-bar");
  }, [batchActive]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    if (hasBottomActionBar) root.setAttribute("data-mobile-action-bar", "true");
    else root.removeAttribute("data-mobile-action-bar");
    return () => root.removeAttribute("data-mobile-action-bar");
  }, [hasBottomActionBar]);

  const back = backStack.length > 0 ? backStack[backStack.length - 1]!.config : null;
  const titleOverride =
    titleStack.length > 0 ? titleStack[titleStack.length - 1]!.config : null;

  // Decoupled stable dispatch context so page-level registration components never trigger
  // re-renders across the outlet tree when chrome state changes.
  const actionsValue = useMemo<MobileChromeActionsValue>(
    () => ({
      setActionsHost,
      setBottomHost,
      setMoreOpen,
      registerBack,
      registerTitle,
      registerBatch,
      registerBottomActionBar,
    }),
    [registerBack, registerTitle, registerBatch, registerBottomActionBar],
  );

  const hostsValue = useMemo<MobileChromeHostsValue>(
    () => ({ actionsHost, bottomHost }),
    [actionsHost, bottomHost],
  );

  const value = useMemo<MobileChromeContextValue>(
    () => ({
      actionsHost,
      setActionsHost,
      bottomHost,
      setBottomHost,
      moreOpen,
      setMoreOpen,
      back,
      registerBack,
      titleOverride,
      registerTitle,
      batchActive,
      registerBatch,
      hasBottomActionBar,
      registerBottomActionBar,
    }),
    [
      actionsHost,
      bottomHost,
      moreOpen,
      back,
      registerBack,
      titleOverride,
      registerTitle,
      batchActive,
      registerBatch,
      hasBottomActionBar,
      registerBottomActionBar,
    ],
  );

  return (
    <MobileChromeActionsContext value={actionsValue}>
      <MobileChromeHostsContext value={hostsValue}>
        <MobileChromeContext value={value}>{children}</MobileChromeContext>
      </MobileChromeHostsContext>
    </MobileChromeActionsContext>
  );
}

export function useOptionalMobileChrome() {
  return useContext(MobileChromeContext);
}

/** Stable presence check that never re-renders the caller when mobile chrome state updates. */
export function useHasMobileChrome(): boolean {
  return useContext(MobileChromeActionsContext) !== null;
}

/** Portals compact icon buttons into the mobile (`< md`) top SiteHeader right cluster. */
export function MobileHeaderActions({ children }: { children: ReactNode }) {
  const hosts = useContext(MobileChromeHostsContext);
  if (!hosts?.actionsHost) return null;
  return createPortal(children, hosts.actionsHost);
}

/** Registers a native left `←` Back button in the mobile (`< md`) top SiteHeader. */
export function MobileHeaderBack({
  back,
  onBack,
  label,
}: {
  back?: ListReturn | MobileBackConfig | null;
  onBack?: () => void;
  label?: string;
}) {
  const actions = useContext(MobileChromeActionsContext);
  const id = useId();
  const effectiveLabel = label ?? back?.label;
  const to = back?.to;
  const state = back?.state;
  const global = back?.global;
  const fromKey = back?.fromKey;
  const canPop = back?.canPop;
  const customOnBack = onBack ?? (back && "onBack" in back ? back.onBack : undefined);

  const onBackRef = useRef(customOnBack);
  onBackRef.current = customOnBack;
  const stateRef = useRef(state);
  stateRef.current = state;
  const hasCustomOnBack = Boolean(customOnBack);

  const stableOnBack = useCallback(() => {
    onBackRef.current?.();
  }, []);

  useEffect(() => {
    if (!actions) return;
    if (!effectiveLabel || (!to && !hasCustomOnBack)) {
      actions.registerBack(id, null);
      return;
    }
    actions.registerBack(id, {
      label: effectiveLabel,
      to,
      state: stateRef.current,
      global,
      fromKey,
      canPop,
      onBack: hasCustomOnBack ? stableOnBack : undefined,
    });
  }, [actions, id, effectiveLabel, to, global, fromKey, canPop, hasCustomOnBack, stableOnBack]);

  useEffect(() => {
    if (!actions) return;
    return () => actions.registerBack(id, null);
  }, [actions, id]);

  return null;
}

/** Temporarily overrides the mobile (`< md`) top SiteHeader title (e.g. site name + status dot or "待办 1 / 20"). */
export function MobileHeaderTitle({
  title,
  badge,
  badgeKey,
  subtitle,
}: {
  title: string | null | undefined;
  badge?: ReactNode;
  badgeKey?: string | number | boolean;
  subtitle?: string;
}) {
  const actions = useContext(MobileChromeActionsContext);
  const id = useId();
  const badgeRef = useRef(badge);
  badgeRef.current = badge;
  const badgeDep = badgeKey !== undefined ? badgeKey : badge;

  useEffect(() => {
    if (!actions) return;
    if (!title) {
      actions.registerTitle(id, null);
      return;
    }
    actions.registerTitle(id, { title, badge: badgeRef.current, badgeKey, subtitle });
  }, [actions, id, title, badgeDep, badgeKey, subtitle]);

  useEffect(() => {
    if (!actions) return;
    return () => actions.registerTitle(id, null);
  }, [actions, id]);

  return null;
}

/** Notifies mobile shell when a list page enters multi-select batch mode so bottom nav swaps cleanly. */
export function useMobileBatchBarMode(active: boolean) {
  const actions = useContext(MobileChromeActionsContext);
  const id = useId();
  useEffect(() => {
    if (!actions) return;
    actions.registerBatch(id, active);
    return () => actions.registerBatch(id, false);
  }, [actions, id, active]);
}

/** Renders a thumb-zone fixed bottom action bar on mobile (`< md`) detail / drill-down pages. */
export function MobileBottomActionBar({
  children,
  className,
  "aria-label": ariaLabel = "页面主要操作",
}: {
  children: ReactNode;
  className?: string;
  "aria-label"?: string;
}) {
  const actions = useContext(MobileChromeActionsContext);
  const hosts = useContext(MobileChromeHostsContext);
  const id = useId();
  const hasChildren = children !== null && children !== undefined && children !== false;

  useEffect(() => {
    if (!actions) return;
    actions.registerBottomActionBar(id, hasChildren);
    return () => actions.registerBottomActionBar(id, false);
  }, [actions, id, hasChildren]);

  if (!hasChildren) return null;

  const bar = (
    <div
      role="region"
      aria-label={ariaLabel}
      data-mobile-bottom-action-bar=""
      className={cn(
        "fixed inset-x-0 bottom-0 z-30 border-t bg-background/95 px-4 pt-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))] shadow-[0_-4px_16px_rgb(0_0_0/0.08)] backdrop-blur supports-backdrop-filter:bg-background/88 md:hidden dark:shadow-[0_-6px_20px_rgb(0_0_0/0.35)]",
        className,
      )}
    >
      <div className="mx-auto flex w-full max-w-lg items-center gap-2 [&_[data-slot=button]]:min-h-10">
        {children}
      </div>
    </div>
  );

  return hosts?.bottomHost ? createPortal(bar, hosts.bottomHost) : bar;
}
