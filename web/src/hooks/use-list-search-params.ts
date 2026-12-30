import { useLayoutEffect, useRef } from "react";
import { useLocation, useSearchParams } from "react-router";
import type { ToolbarSearchHandle } from "@/components/page-toolbar";

/**
 * Shared list URL-param hook:
 * - Preserves `location.state` (detail drawer selection) on filter/search updates.
 * - Omits empty values and configured key defaults (never treating free-text `q="ALL"` as a sentinel).
 * - Coordinates with `ToolbarSearch` so row clicks or resets cancel uncommitted search text cleanly.
 */
export function useListSearchParams(defaultValues?: Readonly<Record<string, string>>) {
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const searchRef = useRef<ToolbarSearchHandle | null>(null);

  const path = useRef("");
  const latest = useRef(searchParams);

  useLayoutEffect(() => {
    latest.current = searchParams;
  }, [searchParams, location.pathname]);

  const updateParams = (
    updater: (next: URLSearchParams) => void,
    preserveState = true,
  ) => {
    if (path.current !== window.location.pathname) return;
    // Router setters in the same render all see the same snapshot.
    const next = new URLSearchParams(latest.current);
    updater(next);
    latest.current = next;
    setSearchParams(next, {
      replace: true,
      preventScrollReset: true,
      ...(preserveState ? { state: location.state } : {}),
    });
  };

  const patchParams = (updates: Record<string, string | undefined>) => {
    updateParams((next) => {
      for (const [key, val] of Object.entries(updates)) {
        if (val === undefined || val === "" || defaultValues?.[key] === val) {
          next.delete(key);
        } else {
          next.set(key, val);
        }
      }
    });
  };

  function flushSearch() {
    searchRef.current?.flush();
    return latest.current.toString();
  }

  const cancelPendingSearch = () => {
    searchRef.current?.cancel();
  };

  // The router keeps the list mounted across sites, even when both URLs have the same q.
  useLayoutEffect(() => {
    path.current = window.location.pathname;
    cancelPendingSearch();
  }, [location.pathname]);

  return {
    searchParams,
    searchRef,
    patchParams,
    updateParams,
    flushSearch,
    cancelPendingSearch,
  };
}
