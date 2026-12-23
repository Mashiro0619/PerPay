import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { buildCheckoutCustomThemeCss } from "../../../src/shared/checkout-theme-color";
import { renderQrCodeSvg } from "../../../src/shared/qr-svg";
import type { CheckoutInitial, CheckoutViewOrder } from "../../../src/shared/checkout-view";
import { CheckoutApp } from "./CheckoutApp";
import {
  CHECKOUT_STUDIO_SAMPLE_ORDERS,
  type CheckoutStudioParentToIframeMessage,
  type CheckoutStudioPreviewPayload,
  type CheckoutStudioTarget,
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

function buildPreviewOrder(payload: CheckoutStudioPreviewPayload, now: number): CheckoutViewOrder {
  const { sample, orderState, display } = payload;
  const isUnpaid = orderState === "UNPAID";
  const isConfirmed = orderState === "CONFIRMED";
  const isDisputed = orderState === "DISPUTED";
  const isClosed = orderState === "CLOSED";
  const isExpired = orderState === "EXPIRED";

  return {
    display,
    merchant_order_no: sample.merchantOrderNo,
    requested_amount_cents: sample.requestedAmountCents,
    currency: "CNY",
    product_name: sample.productName,
    return_url: sample.hasReturnUrl ? "https://merchant.example/return" : null,
    payment_instructions: isUnpaid
      ? {
          payable_amount_cents: sample.payableAmountCents,
          currency: "CNY",
          fixed_amount_code: false,
        }
      : null,
    checkout: {
      status: isClosed ? "CLOSED" : isExpired ? "EXPIRED" : "OPEN",
      expires_at: new Date(now + (isExpired ? -60_000 : 298_000)).toISOString(),
      closed_at: isClosed ? new Date(now - 30_000).toISOString() : null,
    },
    payment: {
      status: isConfirmed ? "CONFIRMED" : isDisputed ? "DISPUTED" : "UNPAID",
      basis: isConfirmed ? "INFERRED" : "NONE",
      received_amount_cents: isConfirmed || isDisputed ? sample.payableAmountCents : null,
    },
    refund: { status: "NONE" },
  };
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
    window.addEventListener("message", onMessage);
    window.parent?.postMessage({ type: "perpay:studio-ready" }, window.location.origin);
    return () => {
      window.removeEventListener("message", onMessage);
    };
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

  // Manage Blob URLs cleanly with deferred replacement revocation to avoid racing in-flight <img> decodes during 60fps drags.
  const activeBlobUrlsRef = useRef<Set<string>>(new Set());
  const revokeTimersRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    const active = activeBlobUrlsRef.current;
    const timers = revokeTimersRef.current;
    return () => {
      for (const id of timers) window.clearTimeout(id);
      timers.clear();
      for (const url of active) URL.revokeObjectURL(url);
      active.clear();
    };
  }, []);

  const scheduleRevoke = (url: string | null) => {
    if (!url) return;
    const timer = window.setTimeout(() => {
      revokeTimersRef.current.delete(timer);
      if (activeBlobUrlsRef.current.delete(url)) {
        URL.revokeObjectURL(url);
      }
    }, 600);
    revokeTimersRef.current.add(timer);
  };

  const logoPngBase64 = payload?.logoPngBase64 ?? null;
  const [logoBlobUrl, setLogoBlobUrl] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (!hasPayload) return;
    const next = base64ToPngBlobUrl(logoPngBase64);
    if (next) activeBlobUrlsRef.current.add(next);
    setLogoBlobUrl(next);
    return () => {
      scheduleRevoke(next);
    };
  }, [hasPayload, logoPngBase64]);

  const qrDotStyle = payload?.display.qr_dot_style ?? "square";
  const qrCenterBadge = payload?.display.qr_center_badge ?? "none";
  const qrFgColor = payload?.display.qr_fg_color ?? null;
  const [qrBlobUrl, setQrBlobUrl] = useState<string>("");
  useLayoutEffect(() => {
    if (!hasPayload) return;
    const svg = renderQrCodeSvg(PREVIEW_QR_PAYLOAD, {
      dotStyle: qrDotStyle,
      centerBadge: qrCenterBadge,
      fgColor: qrFgColor,
    });
    const next = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    activeBlobUrlsRef.current.add(next);
    setQrBlobUrl(next);
    return () => {
      scheduleRevoke(next);
    };
  }, [hasPayload, qrDotStyle, qrCenterBadge, qrFgColor]);

  const liveInitial = useMemo<CheckoutInitial | null>(() => {
    if (!payload) return null;
    const now = baseTime.current;
    return {
      ...initial,
      previewMode: true,
      resolvedLocale: payload.locale,
      systemName: payload.display.name,
      helpUrl: payload.display.help_url,
      showProductName: payload.display.show_product_name,
      serverTime: now,
      apiUrl: "",
      qrUrl: qrBlobUrl,
      qrAvailable: payload.orderState === "UNPAID" && Boolean(qrBlobUrl),
      alipayLaunchAvailable: payload.orderState === "UNPAID",
      initialError: null,
      previewAssetUrls: {
        logo: logoBlobUrl,
        banner: payload.assetUrls.banner,
        background: payload.assetUrls.background,
        support_qr: payload.assetUrls.support_qr,
      },
      checkout: buildPreviewOrder(payload, now),
    };
  }, [initial, payload, qrBlobUrl, logoBlobUrl]);

  const interactiveRef = useRef(payload?.interactiveHotspots ?? true);
  interactiveRef.current = payload?.interactiveHotspots ?? true;

  // Document-level capture listeners guarantee click/double-click hotspot selection works
  // reliably across nested buttons, disabled preview controls, and scaled iframes.
  useEffect(() => {
    const resolveTarget = (event: Event): CheckoutStudioTarget | null => {
      if (!interactiveRef.current) return null;
      const el = event.target instanceof Element ? event.target : null;
      const hit = el?.closest?.("[data-studio-target]") as HTMLElement | null;
      const target = hit?.dataset.studioTarget as CheckoutStudioTarget | undefined;
      return target ?? null;
    };

    const onDocClick = (event: MouseEvent) => {
      const target = resolveTarget(event);
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      window.parent?.postMessage(
        { type: "perpay:studio-select", target },
        window.location.origin,
      );
    };

    const onDocDblClick = (event: MouseEvent) => {
      const target = resolveTarget(event);
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      window.parent?.postMessage(
        { type: "perpay:studio-edit", target },
        window.location.origin,
      );
    };

    const onDocKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.isComposing) return;
      const key = event.key.toLowerCase();
      if (key === "z") {
        event.preventDefault();
        window.parent?.postMessage(
          { type: "perpay:studio-shortcut", shortcut: event.shiftKey ? "redo" : "undo" },
          window.location.origin,
        );
      } else if (key === "y" && !event.shiftKey) {
        event.preventDefault();
        window.parent?.postMessage(
          { type: "perpay:studio-shortcut", shortcut: "redo" },
          window.location.origin,
        );
      } else if (key === "s" && !event.shiftKey) {
        event.preventDefault();
        window.parent?.postMessage(
          { type: "perpay:studio-shortcut", shortcut: "save" },
          window.location.origin,
        );
      }
    };

    document.addEventListener("click", onDocClick, true);
    document.addEventListener("dblclick", onDocDblClick, true);
    window.addEventListener("keydown", onDocKeyDown);
    return () => {
      document.removeEventListener("click", onDocClick, true);
      document.removeEventListener("dblclick", onDocDblClick, true);
      window.removeEventListener("keydown", onDocKeyDown);
    };
  }, []);

  const handleStudioSelect = (target: CheckoutStudioTarget) => {
    window.parent?.postMessage(
      { type: "perpay:studio-select", target },
      window.location.origin,
    );
  };

  const handleStudioEdit = (target: CheckoutStudioTarget) => {
    window.parent?.postMessage(
      { type: "perpay:studio-edit", target },
      window.location.origin,
    );
  };

  if (!payload || !liveInitial || (payload.orderState === "UNPAID" && !qrBlobUrl)) {
    return null;
  }

  return (
    <CheckoutApp
      initial={liveInitial}
      previewActiveTarget={payload.activeTarget ?? null}
      previewInteractive={payload.interactiveHotspots ?? true}
      onPreviewSelect={handleStudioSelect}
      onPreviewEdit={handleStudioEdit}
    />
  );
}
