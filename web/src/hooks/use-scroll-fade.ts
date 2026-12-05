import { useEffect, type RefObject } from "react";

/**
 * Fallback scrollability hint observer (`modern-web-guidance: scrollability-affordance-hints`)
 * for browsers that do not yet support `animation-timeline: scroll(self inline)`.
 * Sets `data-more-start` / `data-more-end` dynamically instead of permanently fading fitting tabs.
 */
export function useHorizontalScrollFade(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof window === "undefined") return;
    if (
      typeof CSS !== "undefined" &&
      typeof CSS.supports === "function" &&
      CSS.supports("animation-timeline", "scroll(self inline)")
    ) {
      return;
    }

    const update = () => {
      const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
      if (maxScroll <= 2) {
        el.removeAttribute("data-more-start");
        el.removeAttribute("data-more-end");
        return;
      }
      if (el.scrollLeft > 2) el.setAttribute("data-more-start", "true");
      else el.removeAttribute("data-more-start");
      if (el.scrollLeft < maxScroll - 2) el.setAttribute("data-more-end", "true");
      else el.removeAttribute("data-more-end");
    };

    update();
    el.addEventListener("scroll", update, { passive: true });
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(update);
      resizeObserver.observe(el);
    }
    return () => {
      el.removeEventListener("scroll", update);
      resizeObserver?.disconnect();
    };
  }, [ref]);
}
