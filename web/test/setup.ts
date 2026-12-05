import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";

import { queryClient } from "../src/api/client";
import { matchesTestMedia } from "./media-query";
import { alipayAccount } from "./fixtures";

configure({ asyncUtilTimeout: 5000 });

class TestResizeObserver {
  constructor(private callback: ResizeObserverCallback) {}
  observe(target: Element) {
    const chart = target.classList.contains("recharts-responsive-container");
    const rect = chart
      ? DOMRect.fromRect({ width: 640, height: 250 })
      : target.getBoundingClientRect();
    this.callback(
      [
        {
          target,
          contentRect: rect,
          borderBoxSize: [{ inlineSize: rect.width, blockSize: rect.height }],
          contentBoxSize: [{ inlineSize: rect.width, blockSize: rect.height }],
          devicePixelContentBoxSize: [],
        },
      ],
      this as unknown as ResizeObserver,
    );
  }
  unobserve() {}
  disconnect() {}
}
Object.defineProperty(globalThis, "ResizeObserver", {
  configurable: true,
  writable: true,
  value: TestResizeObserver,
});
Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
  configurable: true,
  value() {},
});
if (typeof Element.prototype.getAnimations !== "function") {
  Object.defineProperty(Element.prototype, "getAnimations", {
    configurable: true,
    value() {
      return [];
    },
  });
}

beforeEach(() => {
  sessionStorage.removeItem("perpay:sidebar-sites");
  vi.stubGlobal("scrollTo", vi.fn());
  // Default to a desktop media environment; mobile tests override width and media queries.
  vi.stubGlobal(
    "matchMedia",
    vi.fn((media: string) => ({
      media,
      get matches() { return matchesTestMedia(media, window.innerWidth, false); },
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
  document.querySelector('meta[name="perpay-system-name"]')?.remove();
  queryClient.clear();
  // Unrelated page tests use the already loaded default account catalog. Tests
  // exercising account reads clear or replace this fixture explicitly.
  queryClient.setQueryData(["alipay-accounts"], { data: [structuredClone(alipayAccount)] });
  queryClient.setDefaultOptions({
    queries: { retry: false, staleTime: Infinity },
    mutations: { retry: false, gcTime: 0 },
  });
  document.cookie = "perpay_csrf=; Max-Age=0; Path=/";
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  document.querySelector('meta[name="perpay-initialized"]')?.remove();
  document.querySelector('meta[name="perpay-setup-token-required"]')?.remove();
  document.querySelector('meta[name="perpay-system-name"]')?.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
