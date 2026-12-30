import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

export const MOBILE_BREAKPOINT = 768;

export function useMediaQuery(query: string, fallback: boolean | (() => boolean) = false) {
  const media = useMemo(() => {
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      return window.matchMedia(query);
    }
  }, [query]);
  const subscribe = useCallback((notify: () => void) => {
    if (!media) {
      window.addEventListener("resize", notify);
      return () => window.removeEventListener("resize", notify);
    }
    media.addEventListener("change", notify);
    // Chromium can update a rem query without firing "change" when only the
    // browser font size changes. Watch one rem independently of page content.
    const unit = query.includes("rem") && document.getElementById("admin-rem");
    const observer = unit && typeof ResizeObserver !== "undefined" ? new ResizeObserver(notify) : null;
    if (unit) observer?.observe(unit);
    return () => {
      observer?.disconnect();
      media.removeEventListener("change", notify);
    };
  }, [media, query]);

  const matches = () => media?.matches ?? (typeof fallback === "function" ? fallback() : fallback);
  return useSyncExternalStore(subscribe, matches, () => false);
}

// Tailwind uses rem breakpoints. Pixel widths are only a fallback without matchMedia.
function useBelow(width: number) {
  return useMediaQuery(`(width < ${width / 16}rem)`, () => window.innerWidth < width);
}

export function useIsMobile() {
  return useBelow(MOBILE_BREAKPOINT);
}

export function useTableCards() {
  return useBelow(1024);
}

// Read the same container query as the layout, including rem and sidebar changes.
export function useWideLayout() {
  const container = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const element = container.current!;
    const update = () => setWide(getComputedStyle(element).getPropertyValue("--wide-layout").trim() === "wide");
    update();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", update);
      return () => window.removeEventListener("resize", update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(element);
    const unit = document.getElementById("admin-rem");
    if (unit) observer.observe(unit);
    return () => observer.disconnect();
  }, []);
  return [container, wide] as const;
}
