import { createContext, useCallback, useContext, useLayoutEffect, useRef, type ComponentProps } from "react";
import { Link, matchRoutes, parsePath, useLocation, useNavigate } from "react-router";
import { extractSiteScope, stripSiteScope } from "@/lib/scope";

// Keep the list URL, filters and mounted page. History only stores record keys and
// links. Each new record adds one entry, so an existing one is a history jump.
type DetailState<T = string> = {
  detailSelection?: T;
  relatedDetails?: string[];
};

export function useDetailSelection<T = string>() {
  const { pathname, search, hash, state } = useLocation();
  const navigate = useNavigate();
  const active = (state as DetailState<T> | null)?.detailSelection ?? null;

  function select(next: T | null) {
    if (next === null) {
      if (active !== null) void navigate(-1);
      return;
    }
    void navigate({ pathname, search, hash }, {
      preventScrollReset: true,
      replace: active !== null,
      state: { ...state, detailSelection: next, relatedDetails: [] },
    });
  }

  return [active, select] as const;
}

/** Keep navigation in the current result set and remember the open row during a refetch. */
export function useListDetailSheet<T, K = string>({
  rows,
  getKey,
  toId = String,
  disabled = false,
  resetOn,
}: {
  rows: readonly T[];
  getKey: (row: T) => K;
  toId?: (key: K) => string;
  disabled?: boolean;
  resetOn?: string | null;
}) {
  const [active, setActive] = useDetailSelection<K>();
  const activeId = active === null ? null : toId(active);
  const activeIndex = disabled || activeId === null
    ? -1
    : rows.findIndex((row) => toId(getKey(row)) === activeId);
  const match = rows[activeIndex];
  const last = useRef<{ owner: typeof resetOn; id: string; row: T } | null>(null);
  const clearCache = useCallback(() => {
    last.current = null;
  }, []);

  useLayoutEffect(() => {
    if (match && activeId !== null) last.current = { owner: resetOn, id: activeId, row: match };
    else if (last.current?.owner !== resetOn) clearCache();
  }, [match, activeId, resetOn, clearCache]);

  const cached = last.current;
  const previous = activeIndex > 0 ? rows[activeIndex - 1] : undefined;
  const next = activeIndex >= 0 ? rows[activeIndex + 1] : undefined;
  return {
    active,
    activeId,
    activeIndex,
    activeRow: match ?? (cached && cached.id === activeId && cached.owner === resetOn ? cached.row : null),
    setActive,
    clearCache,
    sheetProps: {
      open: active !== null,
      onOpenChange: (open: boolean) => {
        if (!open) setActive(null);
      },
      scrollResetKey: activeId,
      position: activeIndex < 0 ? null : { current: activeIndex + 1, total: rows.length },
      hasPrev: previous !== undefined,
      hasNext: next !== undefined,
      onPrev: () => previous !== undefined && setActive(getKey(previous)),
      onNext: () => next !== undefined && setActive(getKey(next)),
    },
  };
}

const routes = [
  { path: "/orders/:id", kind: "order", title: "订单详情" },
  { path: "/notifications/:id", kind: "delivery", title: "通知详情" },
  { path: "/ledger/:id", kind: "ledger", title: "流水详情" },
  { path: "/reconciliation/ledger/:id", kind: "evidence", title: "流水详情" },
  { path: "/reconciliation/matches/:id", kind: "match", title: "匹配详情" },
  { path: "/reconciliation/candidates/:id", kind: "candidate", title: "自动匹配候选项" },
  { path: "/reconciliation/exceptions/:id", kind: "exception", title: "账务异常" },
  { path: "/reconciliation/conflicts/:id", kind: "conflict", title: "账本冲突" },
  { path: "/audit/:source/:id", kind: "audit", title: "审计详情" },
] as const;

export function resolveDetail(to: string) {
  const { pathname, search } = parsePath(to);
  if (!pathname) return null;
  const siteId = extractSiteScope(pathname);
  const match = matchRoutes([...routes], stripSiteScope(pathname))?.[0];
  if (!match?.params.id) return null;
  const { kind, title } = match.route;
  if (siteId && (kind === "ledger" || kind === "conflict" || kind === "audit")) return null;
  const { id, source } = match.params;
  if (kind === "audit" && source !== "core" && source !== "activity") return null;
  const orderId = new URLSearchParams(search).get("order_id") ?? undefined;
  return { kind, title, id, siteId, orderId, source, to };
}

export type RelatedDetail = NonNullable<ReturnType<typeof resolveDetail>>;
// A comparison column keeps its own depth so its labels and layout stay put
// when a link opens a new column. The list selection / desktop inspector is 0.
export const DetailLinks = createContext<{ root?: string; depth: number } | null>(null);

export function useRelatedDetails() {
  const { state } = useLocation();
  return (state as DetailState | null)?.relatedDetails ?? [];
}

type DetailLinkProps = ComponentProps<typeof Link> & {
  returnLabel?: string;
  hideOnReturn?: boolean;
};

// Keep a real href for copying, opening a tab and standalone detail pages.
export function DetailLink({ to, onClick, children, returnLabel, hideOnReturn, ...props }: DetailLinkProps) {
  const drawer = useContext(DetailLinks);
  const { pathname, search, hash, state } = useLocation();
  const navigate = useNavigate();
  const trail = useRelatedDetails();
  // Full paths keep different sites and order-specific evidence separate.
  const index = drawer && typeof to === "string" ? [drawer.root, ...trail].indexOf(to) : -1;
  const returning = drawer && index >= 0 && index < drawer.depth;
  if (returning && hideOnReturn) return null;

  return (
    <Link
      {...props}
      to={to}
      onClick={(event) => {
        onClick?.(event);
        if (
          !drawer || event.defaultPrevented || event.button !== 0 ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
          (props.target && props.target !== "_self") || typeof to !== "string" || !resolveDetail(to)
        ) return;
        event.preventDefault();
        if (index !== -1) {
          if (index < trail.length) void navigate(index - trail.length);
          return;
        }
        void navigate({ pathname, search, hash }, {
          state: { ...state, relatedDetails: [...trail, to] },
          preventScrollReset: true,
        });
      }}
    >
      {returning && returnLabel ? returnLabel : children}
    </Link>
  );
}
