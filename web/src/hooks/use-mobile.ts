import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

export const MOBILE_BREAKPOINT = 768;

export function useMediaQuery(query: string, fallback: boolean | (() => boolean) = false) {
  const media = useMemo(() => {
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      return window.matchMedia(query);
    }
  }, [query]);
  const subscribe = useCallback((notify: () => void) => {
    const source = media ?? window;
    const event = media ? "change" : "resize";
    source.addEventListener(event, notify);
    // Chromium can update a rem query without firing "change" when only the
    // browser font size changes. Watch the independent font probe as well.
    const unit = query.includes("rem") && document.getElementById("admin-rem");
    const observer = unit && typeof ResizeObserver !== "undefined" ? new ResizeObserver(notify) : null;
    if (unit) observer?.observe(unit);
    return () => {
      observer?.disconnect();
      source.removeEventListener(event, notify);
    };
  }, [media, query]);

  const matches = () => media?.matches ?? (typeof fallback === "function" ? fallback() : fallback);
  return useSyncExternalStore(subscribe, matches, () => false);
}

function useBelow(width: number) {
  const rem = width / 16;
  return useMediaQuery(`(width < ${rem}rem)`, () => {
    const initial = document.getElementById("admin-rem")?.getBoundingClientRect().width || 16;
    return window.innerWidth < rem * initial;
  });
}

export function useIsMobile() {
  return useBelow(MOBILE_BREAKPOINT);
}

export function useTableCards() {
  return useBelow(1024);
}

// Read the same container query as the layout, including rem and sidebar changes.
// Lists can defer mounting either layout until the first container measurement.
export function useWideLayout<T extends false | null = false>(initial?: T) {
  const container = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState<boolean | T>(initial === undefined ? false : initial);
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
