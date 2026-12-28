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
    // Chromium can update a rem query without firing "change" when only the
    // browser font size changes. Watch one rem independently of page content.
    const unit = query.includes("rem") && document.getElementById("admin-rem");
    const observer = unit && typeof ResizeObserver !== "undefined" ? new ResizeObserver(notify) : null;
    if (unit) observer?.observe(unit);
    return () => {
      observer?.disconnect();
      media?.removeEventListener("change", notify);
    };
  }, [media, query]);

  return useSyncExternalStore(subscribe, () => media?.matches ?? fallback, () => false);
}

export function useIsMobile(): boolean {
  const fallback =
    typeof window !== "undefined" &&
    typeof window.matchMedia !== "function" &&
    window.innerWidth < MOBILE_BREAKPOINT;
  // Match Tailwind's md breakpoint even with a non-default browser font size.
  return useMediaQuery("(width < 48rem)", fallback);
}
