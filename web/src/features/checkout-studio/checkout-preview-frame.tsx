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
export type StudioZoomMode = "fit" | "100";

const VIRTUAL_FRAME_SIZE: Readonly<
  Record<StudioViewportMode, { readonly width: number; readonly height: number }>
> = {
  desktop: { width: 1280, height: 860 },
  tablet: { width: 820, height: 920 },
  // 390x844 inner iframe + 8px bezel on each side (16px) + 24px top notch
  mobile: { width: 406, height: 884 },
};

const IS_JSDOM =
  typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent);

function clampEvenScale(rawRatio: number): number {
  const clamped = Math.max(0.2, Math.min(1, rawRatio));
  const percent = Math.floor((clamped * 100) / 2) * 2;
  return Math.max(20, Math.min(100, percent));
}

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
 * (`/admin/checkout-preview`) with 60fps postMessage draft sync, CSP-safe Auto-Fit
 * 1280px desktop viewport scaling, click-to-select, and double-click inline editing.
 */
export function CheckoutPreviewFrame({
  display,
  orderState,
  viewport,
  zoomMode = "fit",
  theme,
  locale,
  sample,
  assetUrls,
  activeTarget = null,
  interactiveHotspots = true,
  fullscreen = false,
  onScaleChange,
  onSelectTarget,
  onEditTarget,
  onShortcut,
}: {
  display: SiteCheckoutDisplay;
  orderState: CheckoutStudioPreviewState;
  viewport: StudioViewportMode;
  zoomMode?: StudioZoomMode;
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
  onScaleChange?: (scalePercent: number) => void;
  onSelectTarget?: (target: CheckoutStudioTarget) => void;
  onEditTarget?: (target: CheckoutStudioTarget) => void;
  onShortcut?: (shortcut: "undo" | "redo" | "save") => void;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [iframeReady, setIframeReady] = useState(false);
  const [fitScale, setFitScale] = useState<number>(72);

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
  const onEditRef = useRef(onEditTarget);
  onEditRef.current = onEditTarget;
  const onScaleRef = useRef(onScaleChange);
  onScaleRef.current = onScaleChange;
  const onShortcutRef = useRef(onShortcut);
  onShortcutRef.current = onShortcut;

  useEffect(() => {
    setIframeReady(false);
  }, [fullscreen]);

  useEffect(() => {
    if (IS_JSDOM || fullscreen) return;
    const stage = stageRef.current;
    if (!stage) return;

    const measure = () => {
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const target = VIRTUAL_FRAME_SIZE[viewport];
      const padX = rect.width < 460 ? 12 : 24;
      const padY = rect.width < 460 ? 16 : 24;
      const availW = Math.max(160, rect.width - padX);
      const availH = Math.max(180, rect.height - padY);
      const ratio = Math.min(availW / target.width, availH / target.height, 1);
      const next = clampEvenScale(ratio);
      setFitScale(next);
      onScaleRef.current?.(zoomMode === "100" ? 100 : next);
    };

    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [viewport, zoomMode, fullscreen]);

  useEffect(() => {
    onScaleRef.current?.(fullscreen || zoomMode === "100" ? 100 : fitScale);
  }, [fullscreen, zoomMode, fitScale]);

  useEffect(() => {
    if (IS_JSDOM) return;
    const handleMessage = (event: MessageEvent<unknown>) => {
      if (event.origin !== window.location.origin) return;
      const frameWin = iframeRef.current?.contentWindow;
      if (!frameWin || event.source !== frameWin) return;
      const msg = event.data as CheckoutStudioIframeToParentMessage | null;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "perpay:studio-ready") {
        setIframeReady(true);
        const updateMsg: CheckoutStudioParentToIframeMessage = {
          type: "perpay:studio-update",
          payload: payloadRef.current,
        };
        frameWin.postMessage(updateMsg, window.location.origin);
      } else if (msg.type === "perpay:studio-select") {
        onSelectRef.current?.(msg.target);
      } else if (msg.type === "perpay:studio-edit") {
        onEditRef.current?.(msg.target);
      } else if (msg.type === "perpay:studio-shortcut") {
        onShortcutRef.current?.(msg.shortcut);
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
          viewport === "mobile"
            ? "max-w-[390px]"
            : viewport === "tablet"
              ? "max-w-[820px]"
              : "max-w-full",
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
          onPreviewEdit={onEditTarget}
        />
      </div>
    );
  }

  const useAutoFit = !fullscreen && zoomMode === "fit";
  const effectiveScale = fullscreen || zoomMode === "100" ? 100 : fitScale;

  if (fullscreen) {
    return (
      <div
        role="region"
        aria-label="收银台实时效果预览"
        className="flex size-full min-h-0 items-center justify-center overflow-hidden bg-background"
        data-preview-viewport={viewport}
        data-preview-theme={theme}
        data-preview-state={orderState}
      >
        <iframe
          ref={iframeRef}
          src="/admin/checkout-preview"
          title="收银台 1:1 实时预览"
          data-checkout-preview-iframe
          className="block size-full border-0 bg-background"
          onLoad={() => {
            const win = iframeRef.current?.contentWindow;
            if (win) {
              setIframeReady(true);
              win.postMessage(
                { type: "perpay:studio-update", payload: payloadRef.current },
                window.location.origin,
              );
            }
          }}
        />
      </div>
    );
  }

  return (
    <div
      ref={stageRef}
      role="region"
      aria-label="收银台实时效果预览"
      className={cn(
        "checkout-studio-viewport-wrap flex size-full min-h-0 items-start justify-start overflow-auto",
        useAutoFit ? "p-1.5 sm:p-3" : "p-2 sm:p-4",
      )}
      data-preview-viewport={viewport}
      data-preview-theme={theme}
      data-preview-state={orderState}
    >
      <div
        className="studio-canvas-scaler m-auto"
        data-viewport={viewport}
        data-studio-scale={String(effectiveScale)}
      >
        <div
          className={cn(
            "studio-canvas-frame relative flex flex-col overflow-hidden bg-background",
            viewport === "mobile"
              ? "rounded-[2.75rem] border-[8px] border-foreground/85 shadow-2xl"
              : "rounded-2xl border border-border/90 shadow-xl ring-1 ring-foreground/5",
          )}
        >
          {viewport === "mobile" && (
            <div
              className="flex h-6 shrink-0 items-center justify-center bg-foreground/85"
              aria-hidden="true"
            >
              <span className="h-1.5 w-20 rounded-full bg-background/25" />
            </div>
          )}
          <iframe
            ref={iframeRef}
            src="/admin/checkout-preview"
            title="收银台 1:1 实时预览"
            data-checkout-preview-iframe
            className="block size-full flex-1 border-0 bg-background"
            onLoad={() => {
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
    </div>
  );
}
