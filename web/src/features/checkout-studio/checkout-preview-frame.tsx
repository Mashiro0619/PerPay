import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { cn } from "cn";
import {
  siteDisplayToPublic,
  type SiteCheckoutDisplay,
} from "../../../../src/shared/checkout-display";
import type { ResolvedCheckoutLocale } from "../../../../src/shared/checkout-i18n";
import { CheckoutApp } from "../../checkout/CheckoutApp";
import {
  buildStudioPreview,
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
const MOBILE_SCREEN = { width: 390, height: 844 };

const IS_JSDOM =
  typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent);

function clampEvenScale(rawRatio: number): number {
  const clamped = Math.max(0.2, Math.min(1, rawRatio));
  const percent = Math.floor((clamped * 100) / 2) * 2;
  return Math.max(20, Math.min(100, percent));
}

/**
 * Hosts the real CheckoutApp 1:1 preview inside a same-origin authenticated iframe
 * (`/admin/checkout-preview`) with 60fps postMessage draft sync, CSP-safe Auto-Fit
 * 1280px desktop viewport scaling, click-to-select, and double-click inline editing.
 */
export function CheckoutPreviewFrame({
  display,
  fallbackBrandName,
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
  fallbackBrandName?: string;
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
  const [ready, setReady] = useState<{ frame: Window } | null>(null);
  const [fitScale, setFitScale] = useState<number>(72);

  const payload = useMemo<CheckoutStudioPreviewPayload>(
    () => {
      const publicDisplay = siteDisplayToPublic(display);
      const resolvedName = publicDisplay.name?.trim()
        ? publicDisplay.name
        : fallbackBrandName?.trim() || publicDisplay.name;
      return {
        display: resolvedName === publicDisplay.name
          ? publicDisplay
          : { ...publicDisplay, name: resolvedName },
        orderState,
        theme,
        locale,
        sample,
        logoPngBase64: display.checkout_logo_png_base64,
        assetUrls,
        activeTarget,
        interactiveHotspots,
      };
    },
    [display, fallbackBrandName, orderState, theme, locale, sample, assetUrls, activeTarget, interactiveHotspots],
  );

  const effectiveScale = zoomMode === "100" ? 100 : fitScale;
  const reportScale = useEffectEvent(() => onScaleChange?.(effectiveScale));
  useEffect(() => reportScale(), [effectiveScale]);

  useEffect(() => {
    if (IS_JSDOM) return;
    const stage = stageRef.current;
    if (!stage) return;

    const measure = () => {
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const target = fullscreen && viewport === "mobile" ? MOBILE_SCREEN : VIRTUAL_FRAME_SIZE[viewport];
      const padX = fullscreen ? 0 : rect.width < 460 ? 12 : 24;
      const padY = fullscreen ? 0 : rect.width < 460 ? 16 : 24;
      const availW = Math.max(160, rect.width - padX);
      const availH = Math.max(180, rect.height - padY);
      const ratio = Math.min(availW / target.width, availH / target.height, 1);
      setFitScale(clampEvenScale(ratio));
    };

    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [viewport, fullscreen]);

  const receive = useEffectEvent((event: MessageEvent<unknown>) => {
    if (event.origin !== window.location.origin) return;
    const frame = iframeRef.current?.contentWindow;
    if (!frame || event.source !== frame) return;
    const msg = event.data as CheckoutStudioIframeToParentMessage | null;
    if (!msg || typeof msg !== "object") return;
    switch (msg.type) {
      // A reload can reuse the same WindowProxy. Each ready event starts a fresh subscription.
      case "perpay:studio-ready": setReady({ frame }); break;
      case "perpay:studio-select": onSelectTarget?.(msg.target); break;
      case "perpay:studio-edit": onEditTarget?.(msg.target); break;
      case "perpay:studio-shortcut": onShortcut?.(msg.shortcut); break;
    }
  });

  useLayoutEffect(() => {
    if (IS_JSDOM) return;
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, []);

  useEffect(() => {
    if (!ready || ready.frame !== iframeRef.current?.contentWindow) return;
    const message: CheckoutStudioParentToIframeMessage = { type: "perpay:studio-update", payload };
    ready.frame.postMessage(message, window.location.origin);
  }, [ready, payload]);

  if (IS_JSDOM) {
    const inlineInitial = buildStudioPreview(
      payload,
      Date.now(),
      "/api/public/v1/checkouts/preview/qr.svg",
      payload.logoPngBase64 ? `data:image/png;base64,${payload.logoPngBase64}` : null,
    );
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

  return (
    <div
      ref={stageRef}
      role="region"
      aria-label="收银台实时效果预览"
      className={cn(
        "checkout-studio-viewport-wrap flex size-full min-h-0 items-start justify-start overflow-auto",
        !fullscreen && (zoomMode === "fit" ? "p-1.5 sm:p-3" : "p-2 sm:p-4"),
      )}
      data-fullscreen={fullscreen || undefined}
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
            !fullscreen && (viewport === "mobile"
              ? "rounded-[2.75rem] border-[8px] border-foreground/85 shadow-2xl"
              : "rounded-2xl border border-border/90 shadow-xl ring-1 ring-foreground/5"),
          )}
        >
          {!fullscreen && viewport === "mobile" && (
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
          />
        </div>
      </div>
    </div>
  );
}
