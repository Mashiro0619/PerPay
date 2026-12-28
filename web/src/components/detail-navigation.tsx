import { createContext, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, type ComponentProps } from "react";
import { Link, matchRoutes, parsePath, useLocation, useNavigate } from "react-router";
import { detailRoutes, splitSiteScope } from "@/lib/scope";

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

  // A filtered-out record must not leave the page or discard unrelated history state.
  function forget() {
    const { detailSelection, relatedDetails, ...rest } = state ?? {};
    void navigate({ pathname, search, hash }, {
      preventScrollReset: true,
      replace: true,
      state: Object.keys(rest).length ? rest : null,
    });
  }

  return [active, select, forget] as const;
}

/** Keep navigation in the current result set and remember the open row during a refetch. */
export function useListDetailSheet<T, K = string>({
  rows,
  getKey,
  toId = String,
  disabled = false,
  resetOn,
  dismissMissing = false,
}: {
  rows: readonly T[];
  getKey: (row: T) => K;
  toId?: (key: K) => string;
  disabled?: boolean;
  resetOn?: string | null;
  dismissMissing?: boolean;
}) {
  const [active, setActive, forget] = useDetailSelection<K>();
  const getRowId = (row: T) => toId(getKey(row));
  const activeId = active === null ? null : toId(active);
  const activeIndex = disabled || activeId === null
    ? -1
    : rows.findIndex((row) => getRowId(row) === activeId);
  const match = rows[activeIndex];
  const last = useRef<{ owner: typeof resetOn; id: string; row: T } | null>(null);

  useLayoutEffect(() => {
    if (match && activeId !== null) last.current = { owner: resetOn, id: activeId, row: match };
    else if (last.current?.owner !== resetOn) last.current = null;
  }, [match, activeId, resetOn]);

  const closeMissing = useEffectEvent(() => {
    last.current = null;
    forget();
  });
  useEffect(() => {
    if (dismissMissing && !disabled && activeId !== null && activeIndex < 0) closeMissing();
  }, [dismissMissing, disabled, activeId, activeIndex]);

  const cached = last.current;
  const previous = activeIndex > 0 ? rows[activeIndex - 1] : undefined;
  const next = activeIndex >= 0 ? rows[activeIndex + 1] : undefined;
  return {
    active,
    activeId,
    activeRow: match ?? (cached && cached.id === activeId && cached.owner === resetOn ? cached.row : null),
    setActive,
    getRowId,
    selectRow: (row: T) => setActive(getKey(row)),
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

export function resolveDetail(to: string) {
  const { pathname, search } = parsePath(to);
  if (!pathname) return null;
  const { siteId, sub } = splitSiteScope(pathname);
  const match = matchRoutes(detailRoutes, sub)?.[0];
  if (!match || (siteId && match.route.scope === "global")) return null;
  const { kind, title, parameter } = match.route;
  const { source } = match.params;
  const id = match.params[parameter];
  if (!id) return null;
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
