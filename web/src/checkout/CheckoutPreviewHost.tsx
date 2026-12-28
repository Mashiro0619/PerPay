import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { buildCheckoutCustomThemeCss } from "../../../src/shared/checkout-theme-color";
import { renderQrCodeSvg } from "../../../src/shared/qr-svg";
import type { CheckoutInitial } from "../../../src/shared/checkout-view";
import { CheckoutApp } from "./CheckoutApp";
import {
  buildStudioPreview,
  CHECKOUT_STUDIO_SAMPLE_ORDERS,
  type CheckoutStudioParentToIframeMessage,
  type CheckoutStudioPreviewPayload,
  type CheckoutStudioIframeToParentMessage,
} from "./studio-preview-protocol";

const PREVIEW_QR_PAYLOAD = "https://qr.alipay.com/perpay-checkout-studio-preview";

function base64ToPngBlobUrl(base64: string | null): string | null {
  if (!base64) return null;
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
  } catch {
    return null;
  }
}

// Give in-flight image decodes 600ms after replacement. On unmount all pending
// URLs, including the last one retired by the layout cleanup, can go at once.
function usePreviewUrl(create: () => string | null) {
  const [url, setUrl] = useState<string | null>(null);
  const [retired] = useState(() => new Map<string, number>());

  useLayoutEffect(() => {
    const next = create();
    setUrl(next);
    if (!next) return;
    return () => {
      retired.set(next, window.setTimeout(() => {
        retired.delete(next);
        URL.revokeObjectURL(next);
      }, 600));
    };
  }, [create, retired]);

  useEffect(() => () => {
    for (const [url, timer] of retired) {
      window.clearTimeout(timer);
      URL.revokeObjectURL(url);
    }
    retired.clear();
  }, [retired]);

  return url;
}

function isEmbeddedPreview(): boolean {
  return typeof window !== "undefined" && window.parent !== window;
}

function createDefaultPreviewPayload(
  initial: CheckoutInitial,
): CheckoutStudioPreviewPayload {
  return {
    display: initial.checkout?.display ?? {
      name: initial.systemName ?? "PerPay",
      help_url: null,
      show_product_name: true,
    },
    orderState: "UNPAID",
    theme: "light",
    locale: initial.resolvedLocale ?? "zh-CN",
    sample: CHECKOUT_STUDIO_SAMPLE_ORDERS[0]!,
    logoPngBase64: null,
    assetUrls: {
      banner: null,
      background: null,
      support_qr: null,
    },
    activeTarget: null,
    interactiveHotspots: true,
  };
}

function notifyStudio(message: CheckoutStudioIframeToParentMessage) {
  window.parent.postMessage(message, window.location.origin);
}

function handleShortcut(event: KeyboardEvent) {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.isComposing) return;
  const key = event.key.toLowerCase();
  const shortcut = key === "z" ? (event.shiftKey ? "redo" : "undo")
    : key === "y" && !event.shiftKey ? "redo"
    : key === "s" && !event.shiftKey ? "save" : null;
  if (!shortcut) return;
  event.preventDefault();
  notifyStudio({ type: "perpay:studio-shortcut", shortcut });
}

export function CheckoutPreviewHost({ initial }: { readonly initial: CheckoutInitial }) {
  const baseTime = useRef(initial.serverTime || Date.now());
  const [payload, setPayload] = useState<CheckoutStudioPreviewPayload | null>(() =>
    isEmbeddedPreview() ? null : createDefaultPreviewPayload(initial),
  );

  useEffect(() => {
    const onMessage = (event: MessageEvent<unknown>) => {
      if (event.origin !== window.location.origin) return;
      if (event.source !== window.parent) return;
      const data = event.data as CheckoutStudioParentToIframeMessage | null;
      if (!data || typeof data !== "object" || data.type !== "perpay:studio-update") return;
      if (!data.payload || typeof data.payload !== "object") return;
      setPayload(data.payload);
    };
    const events = new AbortController();
    window.addEventListener("message", onMessage, events);
    window.addEventListener("keydown", handleShortcut, events);
    notifyStudio({ type: "perpay:studio-ready" });
    return () => events.abort();
  }, []);

  const hasPayload = payload !== null;
  const theme = payload?.theme ?? null;
  const brandColor = payload?.display.brand_color ?? null;
  const brandSecondaryColor = payload?.display.brand_secondary_color ?? null;
  const bgColorLight = payload?.display.bg_color_light ?? null;
  const bgColorDark = payload?.display.bg_color_dark ?? null;
  const bgBlur = payload?.display.bg_blur ?? null;
  const bgOverlay = payload?.display.bg_overlay ?? null;
  const customCss = payload?.display.custom_css ?? null;

  // Sync light/dark theme class, color-scheme meta (for CSS light-dark() evaluation),
  // and CSP-nonce custom CSS variables in real time.
  useLayoutEffect(() => {
    if (!theme) return;
    const isDark = theme === "dark";
    document.documentElement.classList.toggle("dark", isDark);
    document.documentElement.dataset.theme = theme;
    document
      .querySelector('meta[name="color-scheme"]')
      ?.setAttribute("content", theme);
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", isDark ? "#0a0a0a" : "#ffffff");
    const styleEl = document.getElementById("perpay-custom-theme");
    if (styleEl) {
      styleEl.textContent = buildCheckoutCustomThemeCss({
        brandColor,
        brandSecondaryColor,
        bgColorLight,
        bgColorDark,
        bgBlur,
        bgOverlay,
        customCss,
      });
    }
  }, [
    theme,
    brandColor,
    brandSecondaryColor,
    bgColorLight,
    bgColorDark,
    bgBlur,
    bgOverlay,
    customCss,
  ]);

  const logo = payload?.logoPngBase64 ?? null;
  const logoBlobUrl = usePreviewUrl(useCallback(() => base64ToPngBlobUrl(logo), [logo]));

  const dotStyle = payload?.display.qr_dot_style ?? "square";
  const centerBadge = payload?.display.qr_center_badge ?? "none";
  const fgColor = payload?.display.qr_fg_color ?? null;
  const qrBlobUrl = usePreviewUrl(useCallback(() => {
    if (!hasPayload) return null;
    const svg = renderQrCodeSvg(PREVIEW_QR_PAYLOAD, { dotStyle, centerBadge, fgColor });
    return URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  }, [hasPayload, dotStyle, centerBadge, fgColor]));

  const liveInitial = useMemo<CheckoutInitial | null>(() => {
    if (!payload) return null;
    return {
      ...initial,
      ...buildStudioPreview(payload, baseTime.current, qrBlobUrl ?? "", logoBlobUrl),
    };
  }, [initial, payload, qrBlobUrl, logoBlobUrl]);

  if (!payload || !liveInitial || (payload.orderState === "UNPAID" && !qrBlobUrl)) {
    return null;
  }

  return (
    <CheckoutApp
      initial={liveInitial}
      previewActiveTarget={payload.activeTarget ?? null}
      previewInteractive={payload.interactiveHotspots ?? true}
      onPreviewSelect={target => notifyStudio({ type: "perpay:studio-select", target })}
      onPreviewEdit={target => notifyStudio({ type: "perpay:studio-edit", target })}
    />
  );
}
