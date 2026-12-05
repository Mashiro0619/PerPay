import { workspaceScope, workspaceHref } from "./lib/workspace-scope";
import {
  actualPageAddress,
  isGlobalNavigationPage,
  navigationSelection,
  switchWorkspaceHref,
  withNavigationSelection,
} from "./lib/navigation-selection";
import {
  canNavigateBackInApp,
  inferRecordIdsFromPath,
  markReturningToAddress,
  saveListReturnSnapshot,
  useListReturnRestoration,
  type ListReturnSnapshot,
} from "./lib/list-return";
import { isMobileDrillDownRoute } from "./lib/mobile-routes";
import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useRef,
  type Ref,
} from "react";
import {
  Link as RouterLink,
  NavLink as RouterNavLink,
  parsePath,
  resolvePath,
  useLocation,
  useNavigate as useRouterNavigate,
  type LinkProps,
  type NavLinkProps,
  type NavigateFunction,
  type NavigateOptions,
  type To,
} from "react-router";

import { isSameOriginUrl } from "./lib/origin";
import { useReducedMotion } from "./lib/motion";
import { hasPrivateSurfaceOpen, isPrivateRoute } from "./lib/private-routes";
import {
  OverlayRecordListScopeContext,
  useOptionalOverlayNavigation,
  type OverlayRecordListScope,
} from "./lib/overlay-context";
import { parseOverlayTarget, withOverlayTarget } from "./lib/overlay-navigation";

export { isPrivateRoute };

export const NavigationContext = createContext<(() => void) | null>(null);
export const useNavigationMenu = () => useContext(NavigationContext);

function useRouteMotion() {
  const { pathname } = useLocation();
  const reduced = useReducedMotion();
  return !reduced && !isPrivateRoute(pathname) && typeof document.startViewTransition === "function";
}

function destinationAllowsMotion(destination: To, currentPathname: string) {
  if (hasPrivateSurfaceOpen()) return false;
  const resolved = resolvePath(destination, currentPathname);
  if (isPrivateRoute(resolved.pathname)) return false;
  if (resolved.search) {
    const params = new URLSearchParams(resolved.search);
    if (params.has("api_client_id")) return false;
    const overlayTarget = parseOverlayTarget(resolved.search);
    if (overlayTarget && isPrivateRoute(overlayTarget.pathname)) return false;
  }
  return true;
}

function selectionOnlyNavigation(destination: To, location: ReturnType<typeof useLocation>) {
  const target = typeof destination === "string" ? parsePath(destination) : destination;
  const next = { pathname: target.pathname || location.pathname, search: target.search ?? "" };
  return (
    location.search !== next.search &&
    location.hash === (target.hash ?? "") &&
    actualPageAddress(location) === actualPageAddress(next)
  );
}

type NavigationOptions = { global?: boolean; preserveSelectedSite?: boolean };

function navigationFeedback(to: To) {
  const path = typeof to === "string" ? to : to.pathname;
  let internal = !path || !/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(path);
  if (!internal && typeof window !== "undefined") {
    internal = isSameOriginUrl(path!, window.location.href);
  }
  return { "data-internal-link": internal ? "" : undefined };
}

function detailDestination(to: To, location: ReturnType<typeof useLocation>) {
  const parts = typeof to === "string" ? parsePath(to) : to;
  return !parts.pathname && parseOverlayTarget(location)
    ? parseOverlayTarget({ ...parts, pathname: location.pathname })
    : parseOverlayTarget(to);
}

function isPlainLeftClick(
  event: React.MouseEvent<HTMLAnchorElement>,
  props: Pick<LinkProps, "reloadDocument" | "download" | "target">,
) {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !props.reloadDocument &&
    !props.download &&
    (!props.target || props.target === "_self")
  );
}

function isExternalHref(to: To): boolean {
  const path = typeof to === "string" ? to : to.pathname;
  return Boolean(path && /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(path));
}

export function Link({
  viewTransition = true,
  global = false,
  preserveSelectedSite = true,
  ref: forwardedRef,
  ...props
}: LinkProps & NavigationOptions & { ref?: Ref<HTMLAnchorElement> }) {
  const overlay = useOptionalOverlayNavigation();
  const recordList = useContext(OverlayRecordListScopeContext);
  const enabled = useRouteMotion();
  const location = useLocation();
  const navigate = useRouterNavigate();
  const to = withNavigationSelection(
    global ? props.to : workspaceHref(workspaceScope(location.pathname), props.to),
    location,
    preserveSelectedSite,
  );
  const detailTarget = detailDestination(to, location);
  const href = overlay && detailTarget ? withOverlayTarget(overlay.background, detailTarget) : to;
  const motion =
    viewTransition &&
    enabled &&
    destinationAllowsMotion(to, location.pathname) &&
    !selectionOnlyNavigation(to, location);
  const record =
    detailTarget && overlay?.record?.pathname === detailTarget.pathname
      ? overlay.record.open
        ? "open"
        : "recent"
      : undefined;
  const isRowLink =
    "data-row-link" in props && props["data-row-link"] !== false && props["data-row-link"] !== undefined;
  const targetPathname = isRowLink && detailTarget ? detailTarget.pathname : null;
  const registered = useRef<{
    list: OverlayRecordListScope;
    pathname: string;
    element: HTMLAnchorElement;
  } | null>(null);
  const bindRef = useCallback(
    (node: HTMLAnchorElement | null) => {
      if (registered.current) {
        registered.current.list.registerRowElement(
          registered.current.pathname,
          null,
          registered.current.element,
        );
        registered.current = null;
      }
      if (node && recordList && targetPathname) {
        recordList.registerRowElement(targetPathname, node);
        registered.current = { list: recordList, pathname: targetPathname, element: node };
      }
      if (typeof forwardedRef === "function") forwardedRef(node);
      else if (forwardedRef) forwardedRef.current = node;
    },
    [forwardedRef, recordList, targetPathname],
  );
  return createElement(RouterLink, {
    ...props,
    ref: isRowLink && recordList ? bindRef : forwardedRef,
    ...navigationFeedback(to),
    ...(record ? { "data-record-state": record } : null),
    to: href,
    state: props.state !== undefined ? props.state : detailNavigationState(to, location, false),
    viewTransition: motion,
    onClick(event) {
      props.onClick?.(event);
      if (!isPlainLeftClick(event, props) || isExternalHref(to)) return;
      if (overlay && detailTarget) {
        event.preventDefault();
        overlay.open(detailTarget, {
          trigger: event.currentTarget,
          ...(isRowLink && recordList ? { listId: recordList.listId } : {}),
          ...(props.replace !== undefined ? { replace: props.replace } : {}),
          state:
            props.state !== undefined ? props.state : detailNavigationState(to, location, true),
        });
        return;
      }
      if (props.state !== undefined) {
        // Still capture scroll + inferred recordId when callers pass custom state (e.g. ArchivedOrders).
        captureIfDrillDown(to, location);
        return;
      }
      const nextState = detailNavigationState(to, location, true);
      if (!nextState) return;
      event.preventDefault();
      void navigate(to, {
        state: nextState,
        replace: props.replace,
        relative: props.relative,
        preventScrollReset: props.preventScrollReset,
        viewTransition: motion,
      });
    },
  });
}

export function NavLink({
  viewTransition = true,
  preserveSelectedSite = true,
  ...props
}: NavLinkProps & Pick<NavigationOptions, "preserveSelectedSite"> & { ref?: Ref<HTMLAnchorElement> }) {
  const enabled = useRouteMotion();
  const location = useLocation();
  const to = withNavigationSelection(props.to, location, preserveSelectedSite);
  return createElement(RouterNavLink, {
    ...props,
    ...navigationFeedback(to),
    to,
    viewTransition:
      viewTransition &&
      enabled &&
      destinationAllowsMotion(to, location.pathname) &&
      !selectionOnlyNavigation(to, location),
  });
}

type WorkspaceNavigateFunction = {
  (to: To, options?: NavigateOptions & NavigationOptions): ReturnType<NavigateFunction>;
  (delta: number): ReturnType<NavigateFunction>;
};

export function useNavigate(): WorkspaceNavigateFunction {
  const overlay = useOptionalOverlayNavigation();
  const navigate = useRouterNavigate();
  const location = useLocation();
  const enabled = useRouteMotion();
  return useCallback(
    ((destination: To | number, options?: NavigateOptions & NavigationOptions) => {
      if (typeof destination === "number") return navigate(destination);
      const { global = false, preserveSelectedSite = true, ...routerOptions } = options ?? {};
      const to = withNavigationSelection(
        global ? destination : workspaceHref(workspaceScope(location.pathname), destination),
        location,
        preserveSelectedSite,
      );
      const detailTarget = detailDestination(to, location);
      if (overlay && detailTarget) {
        overlay.open(detailTarget, {
          ...(routerOptions.replace !== undefined ? { replace: routerOptions.replace } : {}),
          state:
            routerOptions.state !== undefined
              ? routerOptions.state
              : detailNavigationState(to, location, true),
        });
        return;
      }
      if (routerOptions.state !== undefined) {
        captureIfDrillDown(to, location);
      }
      const nextState =
        routerOptions.state !== undefined
          ? routerOptions.state
          : detailNavigationState(to, location, true);
      return navigate(to, {
        ...routerOptions,
        state: nextState,
        viewTransition:
          routerOptions.viewTransition !== false &&
          enabled &&
          destinationAllowsMotion(to, location.pathname) &&
          !selectionOnlyNavigation(to, location),
      });
    }) as WorkspaceNavigateFunction,
    [navigate, enabled, location, overlay],
  );
}

function localPath(path: string) {
  const scope = workspaceScope(path);
  return scope.clientId ? path.slice(scope.base.length) || "/" : path;
}

function isTransactionList(pathname: string, search: string) {
  return (
    pathname === "/ledger" ||
    (pathname === "/reconciliation" &&
      !["conflicts", "exceptions"].includes(new URLSearchParams(search).get("tab") ?? ""))
  );
}

/** Human-readable back label matching workspace scope (global vs single-site). */
export function formatBackLabel(pathname: string): string | null {
  const scope = workspaceScope(pathname);
  const local = scope.clientId ? pathname.slice(scope.base.length) || "/" : pathname;
  const parts = local.split("/").filter(Boolean);

  if (scope.clientId) {
    if (local === "/") return "返回网站概览";
    if (local === "/orders") return "返回本站订单";
    if (parts[0] === "orders" && parts[1]) return "返回订单详情";
    if (local === "/work-items") return "返回本站待办";
    if (local === "/notifications") return "返回本站回调";
    if (parts[0] === "notifications" && parts[1]) return "返回回调详情";
    if (parts[0] === "reconciliation" && parts[2]) return "返回对账详情";
    if (parts[0] === "settings") return "返回网站设置";
    return "返回网站工作区";
  }

  if (local === "/") return "返回概览";
  if (local === "/orders") return "返回交易订单";
  if (parts[0] === "orders" && parts[1]) return "返回订单详情";
  if (local === "/notifications") return "返回回调通知监控";
  if (parts[0] === "notifications" && parts[1]) return "返回回调详情";
  if (local === "/work-items") return "返回待办收件箱";
  if (local === "/reconciliation" || local === "/ledger") return "返回支付宝流水";
  if (
    (parts[0] === "reconciliation" && (parts[1] === "transactions" || parts[1] === "ledger") && parts[2]) ||
    (parts[0] === "ledger" && parts[1])
  ) {
    return "返回流水详情";
  }
  if (parts[0] === "reconciliation" && parts[2]) return "返回异常详情";
  if (local === "/audit") return "返回审计日志";
  if (parts[0] === "audit" && parts[1]) return "返回审计详情";
  if (local === "/sites") return "返回商户网站";
  if (local === "/settings/accounts") return "返回收款渠道";
  if (parts[0] === "settings" && parts[1] === "accounts" && parts[2]) return "返回渠道详情";
  if (local === "/settings/archives") return "返回历史归档";
  if (parts[0] === "settings" && parts[1] === "archives" && parts[2]) return "返回归档详情";
  if (local === "/settings/backup") return "返回备份设置";
  if (local === "/settings/security") return "返回安全设置";
  if (parts[0] === "settings") return "返回系统设置";
  if (local === "/system") return "返回服务与自检";
  return null;
}

function shouldTrackDrillDown(sourcePathname: string, destPathname: string, destSearch: string): boolean {
  if (!destPathname || destPathname === sourcePathname) return false;
  if (isMobileDrillDownRoute(destPathname, destSearch)) return true;
  // Entering a single-site workspace from /sites or global pages also preserves the source list scroll & card highlight.
  const sourceScope = workspaceScope(sourcePathname);
  const destScope = workspaceScope(destPathname);
  if (!sourceScope.clientId && destScope.clientId) return true;
  return false;
}

const RESTORE_ONLY_STATE = Object.freeze({ listReturnRestore: true });

export type ListReturn = {
  to: string;
  label: string;
  state?: unknown;
  global?: boolean;
  fromKey?: string;
  canPop?: boolean;
};

function readListReturn(value: unknown): ListReturn | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Partial<ListReturn>;
  if (typeof item.to !== "string" || !item.to.startsWith("/")) return null;
  const pathname = item.to.split(/[?#]/)[0]!;
  const label =
    typeof item.label === "string" && item.label.length > 0
      ? item.label
      : formatBackLabel(pathname);
  if (!label) return null;
  return {
    to: item.to,
    label,
    state: item.state,
    global: true,
    fromKey: typeof item.fromKey === "string" ? item.fromKey : undefined,
  };
}

function captureIfDrillDown(destination: To, location: ReturnType<typeof useLocation>): ListReturnSnapshot | undefined {
  const parts = typeof destination === "string" ? parsePath(destination) : destination;
  if (!parts.pathname && parts.hash) return undefined;
  const resolved = resolvePath(destination, location.pathname);
  if (!shouldTrackDrillDown(location.pathname, resolved.pathname, resolved.search)) {
    return undefined;
  }
  const { recordId, altRecordIds } = inferRecordIdsFromPath(location.pathname, resolved.pathname);
  return saveListReturnSnapshot(location, { recordId, altRecordIds });
}

function detailNavigationState(
  destination: To,
  location: ReturnType<typeof useLocation>,
  capturePosition = false,
) {
  const parts = typeof destination === "string" ? parsePath(destination) : destination;
  if (!parts.pathname && parts.hash) return location.state;
  const resolved = resolvePath(destination, location.pathname);
  if (!shouldTrackDrillDown(location.pathname, resolved.pathname, resolved.search)) {
    return undefined;
  }
  const label = formatBackLabel(location.pathname);
  if (!label) return undefined;

  const snapshot = capturePosition ? captureIfDrillDown(destination, location) : undefined;
  const sourceState =
    location.state && typeof location.state === "object"
      ? (location.state as { pagination?: unknown })
      : null;

  const listReturn: ListReturn = {
    to: location.pathname + location.search,
    label,
    global: true,
    fromKey: location.key,
    state: {
      ...(sourceState?.pagination !== undefined ? { pagination: sourceState.pagination } : null),
      listReturnRestore: true,
      ...(snapshot ? { listReturnSnapshot: snapshot } : null),
    },
  };
  return { listReturn };
}

/** Legacy alias preserved for Ledger; backed by the unified cross-platform restoration engine. */
export function useLedgerListPosition(ready: boolean) {
  return useListReturnRestoration({ ready });
}

/**
 * Resolves the back button target for any detail or secondary subpage.
 * - Prefers step-by-step history pop (`canPop: true` -> `navigate(-1)`) when arriving from inside `/admin`.
 * - Falls back safely to the scoped parent list URL on deep links or reloads without leaving `/admin`.
 */
export function useDetailBack(to: string, label: string, options?: { global?: boolean }): ListReturn {
  const location = useLocation();
  const scope = workspaceScope(location.pathname);
  const saved = readListReturn(
    location.state && typeof location.state === "object"
      ? (location.state as { listReturn?: unknown }).listReturn
      : null,
  );
  if (saved) {
    const target = parsePath(saved.to);
    const targetPath = target.pathname ?? "/";
    let resolvedTo = saved.to;
    if (
      (targetPath === "/audit" || isTransactionList(targetPath, target.search ?? "")) &&
      isGlobalNavigationPage(location.pathname)
    ) {
      resolvedTo =
        switchWorkspaceHref(
          { ...target, pathname: targetPath },
          navigationSelection(location).clientId,
        ) ?? saved.to;
    }
    const canPop = canNavigateBackInApp(location.key, saved.fromKey);
    return {
      ...saved,
      to: resolvedTo,
      global: true,
      canPop,
    };
  }

  const fallbackGlobal = options?.global ?? false;
  const fallbackTo = fallbackGlobal ? to : (workspaceHref(scope, to) as string);
  const fallbackLabel =
    !fallbackGlobal && scope.clientId && localPath(to).startsWith("/reconciliation")
      ? "返回本站待办"
      : !fallbackGlobal && scope.clientId && localPath(to) === "/orders"
        ? "返回本站订单"
        : label;

  return {
    to: fallbackTo,
    label: fallbackLabel,
    global: true,
    canPop: false,
    state: RESTORE_ONLY_STATE,
  };
}

/** Trigger back navigation matching a resolved `ListReturn` (pops real history when safe, else navigates with restore intent). */
export function useBackNavigation(back: ListReturn | null | undefined) {
  const navigate = useRouterNavigate();
  const location = useLocation();
  return useCallback(() => {
    if (!back) return;
    const parsed = parsePath(back.to);
    const addr = actualPageAddress({
      pathname: parsed.pathname || "/",
      search: parsed.search ?? "",
    });
    markReturningToAddress(addr);
    if (back.canPop || (back.fromKey && canNavigateBackInApp(location.key, back.fromKey))) {
      if (canNavigateBackInApp(location.key, back.fromKey)) {
        void navigate(-1);
        return;
      }
    }
    const mergedState =
      back.state && typeof back.state === "object"
        ? { ...(back.state as Record<string, unknown>), listReturnRestore: true }
        : RESTORE_ONLY_STATE;
    void navigate(back.to, {
      state: mergedState,
      viewTransition: false,
    });
  }, [back, location.key, navigate]);
}
