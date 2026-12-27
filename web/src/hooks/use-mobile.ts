import { useCallback, useMemo, useSyncExternalStore } from "react";

export const MOBILE_BREAKPOINT = 768;

export function useMediaQuery(query: string, fallback = false) {
  const media = useMemo(() => {
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      return window.matchMedia(query);
    }
  }, [query]);
  const subscribe = useCallback((notify: () => void) => {
    media?.addEventListener("change", notify);
    return () => media?.removeEventListener("change", notify);
  }, [media]);

  return useSyncExternalStore(subscribe, () => media?.matches ?? fallback, () => false);
}

export function useIsMobile(): boolean {
  const fallback =
    typeof window !== "undefined" &&
    typeof window.matchMedia !== "function" &&
    window.innerWidth < MOBILE_BREAKPOINT;
  return useMediaQuery(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`, fallback);
}
