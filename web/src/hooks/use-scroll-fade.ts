import { useEffect, useRef } from "react";

/**
 * Progressive fallback for `.admin-scroll-fade` horizontal tab/pill rails when
 * CSS scroll-driven animations (`animation-timeline: scroll()`) are unavailable,
 * plus smooth reveal of the currently selected tab into the horizontal scrollport.
 */
export function useScrollFade<T extends HTMLElement = HTMLDivElement>(activeValue?: string) {
  const ref = useRef<T | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof window === "undefined") return;
    const supportsScrollTimeline =
      typeof CSS !== "undefined" &&
      typeof CSS.supports === "function" &&
      CSS.supports("animation-timeline", "scroll()");
    if (supportsScrollTimeline) return;

    const first = el.firstElementChild;
    const last = el.lastElementChild;
    if (!first || !last || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.target === first) {
            el.classList.toggle("is-fade-start", entry.intersectionRatio < 1);
          }
          if (entry.target === last) {
            el.classList.toggle("is-fade-end", entry.intersectionRatio < 1);
          }
        }
      },
      { root: el, threshold: 1, rootMargin: "1px" },
    );
    observer.observe(first);
    observer.observe(last);
    return () => {
      observer.disconnect();
      el.classList.remove("is-fade-start", "is-fade-end");
    };
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el || !activeValue) return;
    const active = el.querySelector<HTMLElement>(
      '[aria-selected="true"], [data-active], [aria-pressed="true"]',
    );
    if (!active) return;
    // Scroll only inside the horizontal tab container without jumping the page.
    const elRect = el.getBoundingClientRect();
    const itemRect = active.getBoundingClientRect();
    if (el.scrollWidth <= el.clientWidth + 1) return;
    const pad = 24;
    if (itemRect.left < elRect.left + pad) {
      el.scrollLeft -= elRect.left + pad - itemRect.left;
    } else if (itemRect.right > elRect.right - pad) {
      el.scrollLeft += itemRect.right - (elRect.right - pad);
    }
  }, [activeValue]);

  return ref;
}
