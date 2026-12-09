import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "cn";
import {
  siteDisplayToPublic,
  type SiteCheckoutDisplay,
} from "../../../../src/shared/checkout-display";
import type { ResolvedCheckoutLocale } from "../../../../src/shared/checkout-i18n";
import type { CheckoutInitial } from "../../../../src/shared/checkout-view";
import { CheckoutApp } from "../../checkout/CheckoutApp";
import {
  type CheckoutStudioIframeToParentMessage,
  type CheckoutStudioParentToIframeMessage,
  type CheckoutStudioPreviewPayload,
  type CheckoutStudioPreviewState,
  type CheckoutStudioSampleOrder,
  type CheckoutStudioTarget,
} from "../../checkout/studio-preview-protocol";

export type StudioViewportMode = "desktop" | "tablet" | "mobile";

const IS_JSDOM =
  typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent);

function buildInlineInitial(
  payload: CheckoutStudioPreviewPayload,
): CheckoutInitial {
  const now = Date.now();
  const { sample, orderState, display, locale, assetUrls } = payload;
  const isUnpaid = orderState === "UNPAID";
  const isConfirmed = orderState === "CONFIRMED";
  const isDisputed = orderState === "DISPUTED";
  const isClosed = orderState === "CLOSED";
  const isExpired = orderState === "EXPIRED";

  return {
    previewMode: true,
    resolvedLocale: locale,
    systemName: display.name,
    helpUrl: display.help_url,
    showProductName: display.show_product_name,
    serverTime: now,
    apiUrl: "",
    qrUrl: "/api/public/v1/checkouts/preview/qr.svg",
    qrAvailable: isUnpaid,
    alipayLaunchAvailable: isUnpaid,
    initialError: null,
    previewAssetUrls: {
      logo: payload.logoPngBase64 ? `data:image/png;base64,${payload.logoPngBase64}` : null,
      banner: assetUrls.banner,
      background: assetUrls.background,
      support_qr: assetUrls.support_qr,
    },
    checkout: {
      display,
      merchant_order_no: sample.merchantOrderNo,
      requested_amount_cents: sample.requestedAmountCents,
      currency: "CNY",
      product_name: sample.productName,
      return_url: sample.hasReturnUrl ? "https://merchant.example/return" : null,
      payment_instructions: isUnpaid
        ? { payable_amount_cents: sample.payableAmountCents, currency: "CNY" }
        : null,
      checkout: {
        status: isClosed ? "CLOSED" : isExpired ? "EXPIRED" : "OPEN",
        expires_at: new Date(now + (isExpired ? -60_000 : 298_000)).toISOString(),
        closed_at: isClosed ? new Date(now - 30_000).toISOString() : null,
      },
      payment: {
        status: isConfirmed ? "CONFIRMED" : isDisputed ? "DISPUTED" : "UNPAID",
        basis: isConfirmed ? "INFERRED" : "NONE",
        received_amount_cents:
          isConfirmed || isDisputed ? sample.payableAmountCents : null,
      },
      refund: { status: "NONE" },
    },
  };
}

/**
 * Hosts the real CheckoutApp 1:1 preview inside a same-origin authenticated iframe
 * (`/admin/checkout-preview`) with 60fps postMessage draft sync and click-to-edit hotspots.
 * Falls back to inline real CheckoutApp rendering in jsdom for Vitest unit tests.
 */
export function CheckoutPreviewFrame({
  display,
  orderState,
  viewport,
  theme,
  locale,
  sample,
  assetUrls,
  activeTarget = null,
  interactiveHotspots = true,
  fullscreen = false,
  onSelectTarget,
}: {
  display: SiteCheckoutDisplay;
  orderState: CheckoutStudioPreviewState;
  viewport: StudioViewportMode;
  theme: "light" | "dark";
  locale: ResolvedCheckoutLocale;
  sample: CheckoutStudioSampleOrder;
  assetUrls: {
    readonly banner: string | null;
    readonly background: string | null;
    readonly support_qr: string | null;
  };
  activeTarget?: CheckoutStudioTarget | null;
  interactiveHotspots?: boolean;
  fullscreen?: boolean;
  onSelectTarget?: (target: CheckoutStudioTarget) => void;
}) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [iframeReady, setIframeReady] = useState(false);

  const payload = useMemo<CheckoutStudioPreviewPayload>(
    () => ({
      display: siteDisplayToPublic(display),
      orderState,
      theme,
      locale,
      sample,
      logoPngBase64: display.checkout_logo_png_base64,
      assetUrls,
      activeTarget,
      interactiveHotspots,
    }),
    [display, orderState, theme, locale, sample, assetUrls, activeTarget, interactiveHotspots],
  );

  const payloadRef = useRef(payload);
  payloadRef.current = payload;
  const onSelectRef = useRef(onSelectTarget);
  onSelectRef.current = onSelectTarget;

  useEffect(() => {
    if (IS_JSDOM) return;
    const handleMessage = (event: MessageEvent<unknown>) => {
      if (event.origin !== window.location.origin) return;
      if (event.source !== iframeRef.current?.contentWindow) return;
      const msg = event.data as CheckoutStudioIframeToParentMessage | null;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "perpay:studio-ready") {
        setIframeReady(true);
        const updateMsg: CheckoutStudioParentToIframeMessage = {
          type: "perpay:studio-update",
          payload: payloadRef.current,
        };
        iframeRef.current?.contentWindow?.postMessage(updateMsg, window.location.origin);
      } else if (msg.type === "perpay:studio-select") {
        onSelectRef.current?.(msg.target);
      }
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, []);

  useEffect(() => {
    if (IS_JSDOM || !iframeReady) return;
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    const msg: CheckoutStudioParentToIframeMessage = {
      type: "perpay:studio-update",
      payload,
    };
    win.postMessage(msg, window.location.origin);
  }, [iframeReady, payload]);

  if (IS_JSDOM) {
    const inlineInitial = buildInlineInitial(payload);
    return (
      <div
        role="region"
        aria-label="收银台实时效果预览"
        className={cn(
          "checkout-studio-frame-shell mx-auto w-full overflow-hidden rounded-xl border border-border bg-background shadow-sm",
          viewport === "mobile" ? "max-w-[375px]" : viewport === "tablet" ? "max-w-[768px]" : "max-w-full",
        )}
        data-preview-viewport={viewport}
        data-preview-theme={theme}
        data-preview-state={orderState}
      >
        <CheckoutApp
          initial={inlineInitial}
          previewActiveTarget={activeTarget}
          previewInteractive={interactiveHotspots}
          onPreviewSelect={onSelectTarget}
        />
      </div>
    );
  }

  return (
    <div
      role="region"
      aria-label="收银台实时效果预览"
      className={cn(
        "checkout-studio-viewport-wrap flex size-full min-h-0 items-center justify-center",
        fullscreen
          ? "overflow-hidden p-0"
          : viewport === "desktop"
            ? "overflow-hidden p-2"
            : "overflow-auto p-3",
      )}
      data-preview-viewport={viewport}
      data-preview-theme={theme}
      data-preview-state={orderState}
    >
      <div
        className={cn(
          "checkout-studio-device relative flex flex-col overflow-hidden bg-background transition-[width,max-width,height,border-radius] duration-200",
          fullscreen
            ? "size-full rounded-none border-0 shadow-none"
            : viewport === "mobile"
              ? "checkout-studio-phone h-[740px] max-h-full w-[375px] max-w-full shrink-0 rounded-[2.25rem] border-[6px] border-foreground/85 shadow-2xl"
              : viewport === "tablet"
                ? "h-full w-full max-w-[768px] rounded-2xl border border-border shadow-lg"
                : "h-full w-full rounded-xl border border-border shadow-md",
        )}
      >
        {viewport === "mobile" && !fullscreen && (
          <div
            className="flex h-5 shrink-0 items-center justify-center bg-foreground/85"
            aria-hidden="true"
          >
            <span className="h-1.5 w-16 rounded-full bg-background/25" />
          </div>
        )}
        <iframe
          ref={iframeRef}
          src="/admin/checkout-preview"
          title="收银台 1:1 实时预览"
          data-checkout-preview-iframe
          className="block size-full flex-1 border-0 bg-background"
          onLoad={() => {
            // Also push an initial update on load in case studio-ready fired early
            const win = iframeRef.current?.contentWindow;
            if (win) {
              setIframeReady(true);
              const msg: CheckoutStudioParentToIframeMessage = {
                type: "perpay:studio-update",
                payload: payloadRef.current,
              };
              win.postMessage(msg, window.location.origin);
            }
          }}
        />
      </div>
    </div>
  );
}
