import { checkoutHelpUrl } from "../../shared/checkout-help.ts";
import { isCheckoutLogoVersion } from "../../shared/checkout-logo.ts";
import {
  DEFAULT_CHECKOUT_QR_CENTER_BADGE,
  DEFAULT_CHECKOUT_QR_DOT_STYLE,
  DEFAULT_CHECKOUT_THEME_MODE,
  isCheckoutThemeMode,
} from "../../shared/checkout-display.ts";
import { buildCheckoutCustomThemeCss } from "../../shared/checkout-theme-color.ts";
import { alipayQrLaunchUrl } from "../../shared/collection-code.ts";
import {
  getCheckoutMessages,
  parseAcceptLanguage,
  resolveCheckoutLocale,
} from "../../shared/checkout-i18n.ts";
import type { PublicCheckoutProjection } from "../../orders/model.ts";
import { WEB_ASSET_URLS } from "./assets.ts";
import { checkoutFrontend } from "./checkout-frontend.ts";
import {
  initialCheckoutState,
  merchantReturnUrl,
  type CheckoutInitial,
} from "../../shared/checkout-view.ts";

export type CheckoutPageErrorStatus = 404 | 429 | 503;

export interface CheckoutPageInitialError {
  readonly status: CheckoutPageErrorStatus;
  readonly code: string;
  readonly message: string;
  readonly retryAfterSeconds: number | null;
}

export interface CheckoutPageInput {
  readonly serverTime?: number;
  readonly demoMode?: boolean;
  readonly acceptLanguage?: string | null;
  readonly systemName?: string;
  readonly helpUrl?: string | null;
  readonly notFoundDetail?: string | null;
  readonly checkoutToken: string;
  readonly internalReturnUrl?: string;
  readonly checkout: PublicCheckoutProjection | null;
  readonly qrImageUrl: string | null;
  readonly initialError: CheckoutPageInitialError | null;
  readonly showProductName?: boolean;
  readonly cspNonce?: string;
}

export type CheckoutVisualState =
  | "UNPAID"
  | "CONFIRMED"
  | "DISPUTED"
  | "CLOSED"
  | "EXPIRED"
  | "NOT_FOUND"
  | "RATE_LIMITED"
  | "UNAVAILABLE";

export function checkoutApiPath(checkoutToken: string): string {
  if (checkoutToken.length === 0 || checkoutToken.length > 512) {
    throw new TypeError("checkout token length is invalid");
  }
  return `/api/public/v1/checkouts/${encodeURIComponent(checkoutToken)}`;
}

export function checkoutQrPath(
  checkoutToken: string,
  options?: { readonly dotStyle?: string; readonly centerBadge?: string; readonly fgColor?: string | null },
): string {
  const base = `${checkoutApiPath(checkoutToken)}/qr.svg`;
  return appendQrStyleQuery(base, options?.dotStyle, options?.centerBadge, options?.fgColor);
}

export function checkoutLogoPath(checkoutToken: string): string {
  return `${checkoutApiPath(checkoutToken)}/logo.png`;
}

export function checkoutAssetBasePath(checkoutToken: string): string {
  return `${checkoutApiPath(checkoutToken)}/assets`;
}

export function isCheckoutFrontendReady(): boolean {
  return checkoutFrontend !== null;
}

export function renderCheckoutPage(input: CheckoutPageInput): string {
  validateInput(input);
  if (!checkoutFrontend)
    throw new Error("公开收银台尚未构建，请运行 npm run build:checkout");
  const missing = input.checkout === null && input.initialError?.status === 404;
  const order = input.checkout;
  const showProductName =
    input.showProductName === false
      ? false
      : (order?.display?.show_product_name ?? true);
  const showMerchantOrderNo = order?.display?.show_merchant_order_no ?? true;
  const orderDisplay = order?.display
    ? { ...order.display, show_product_name: showProductName }
    : undefined;
  const resolvedLocale = orderDisplay
    ? resolveCheckoutLocale(orderDisplay.locale, input.acceptLanguage)
    : parseAcceptLanguage(input.acceptLanguage);
  const messages = getCheckoutMessages(resolvedLocale);
  const resolvedQrUrl = missing
    ? ""
    : input.qrImageUrl !== null
      ? appendQrStyleQuery(
          input.qrImageUrl,
          orderDisplay?.qr_dot_style,
          orderDisplay?.qr_center_badge,
          orderDisplay?.qr_fg_color,
        )
      : checkoutQrPath(input.checkoutToken, {
          ...(orderDisplay?.qr_dot_style ? { dotStyle: orderDisplay.qr_dot_style } : {}),
          ...(orderDisplay?.qr_center_badge ? { centerBadge: orderDisplay.qr_center_badge } : {}),
          ...(orderDisplay?.qr_fg_color ? { fgColor: orderDisplay.qr_fg_color } : {}),
        });
  const initial: CheckoutInitial = {
    resolvedLocale,
    systemName: input.systemName ?? "PerPay",
    helpUrl: checkoutHelpUrl(input.helpUrl),
    ...(input.notFoundDetail !== undefined ? { notFoundDetail: input.notFoundDetail } : {}),
    serverTime: input.serverTime ?? Date.now(),
    demoMode: input.demoMode ?? false,
    showProductName,
    apiUrl: missing ? "" : checkoutApiPath(input.checkoutToken),
    ...(input.internalReturnUrl ? { internalReturnUrl: input.internalReturnUrl } : {}),
    qrUrl: resolvedQrUrl,
    ...(missing
      ? {}
      : {
          logoBaseUrl: checkoutLogoPath(input.checkoutToken),
          assetBaseUrl: checkoutAssetBasePath(input.checkoutToken),
        }),
    qrAvailable: input.qrImageUrl !== null,
    alipayLaunchAvailable: order?.paymentInstructions
      ? alipayQrLaunchUrl(order.paymentInstructions.collectionCodePayload) !== null
      : false,
    initialError: input.initialError,
    checkout: order
      ? {
          ...(orderDisplay ? { display: orderDisplay } : {}),
          merchant_order_no: showMerchantOrderNo ? order.merchantOrderNo : "",
          requested_amount_cents: order.requestedAmountCents,
          currency: order.currency,
          product_name: showProductName ? order.productName : "",
          return_url: merchantReturnUrl(order.returnUrl, input.internalReturnUrl),
          payment_instructions: order.paymentInstructions
            ? {
                payable_amount_cents:
                  order.paymentInstructions.payableAmountCents,
                currency: order.paymentInstructions.currency,
                fixed_amount_code: order.paymentInstructions.fixedAmountCode,
              }
            : null,
          checkout: {
            status: order.checkout.status,
            expires_at: new Date(order.checkout.expiresAt).toISOString(),
            closed_at:
              order.checkout.closedAt === null
                ? null
                : new Date(order.checkout.closedAt).toISOString(),
          },
          payment: {
            status: order.payment.status,
            basis: order.payment.basis,
            received_amount_cents: order.payment.receivedAmountCents,
          },
          refund: { status: order.refund.status },
        }
      : null,
  };
  const initialVisualState = initialCheckoutState(initial);
  const titleSystemName = orderDisplay?.name ?? initial.systemName ?? "PerPay";
  const titleSubject =
    initialVisualState !== "UNAVAILABLE" && order && showMerchantOrderNo
      ? order.merchantOrderNo
      : messages.states[initialVisualState].heading;
  const title =
    initialVisualState === "CONFIRMED"
      ? messages.confirmedTabTitle(titleSystemName)
      : messages.pageTitle(titleSubject, titleSystemName);
  const nonceAttr = input.cspNonce ? ' nonce="' + escapeHtml(input.cspNonce) + '"' : "";
  const themeTag = input.cspNonce
    ? '<script' + nonceAttr + '>' + checkoutFrontend.themeInline + '</script>'
    : '<script src="' + checkoutFrontend.theme + '"></script>';
  const logoVersion =
    typeof orderDisplay?.logo_version === "string" &&
    isCheckoutLogoVersion(orderDisplay.logo_version)
      ? orderDisplay.logo_version
      : null;
  const faviconTag =
    !missing && initial.logoBaseUrl && logoVersion
      ? '<link rel="icon" type="image/png" href="' +
        escapeHtml(`${initial.logoBaseUrl}?v=${logoVersion}`) +
        '">'
      : '<link rel="icon" type="image/svg+xml" href="' +
        escapeHtml(WEB_ASSET_URLS.defaultFavicon) +
        '">';
  const qrPreloadTag =
    initialVisualState === "UNPAID" && initial.qrAvailable && initial.qrUrl
      ? '<link rel="preload" as="image" href="' + escapeHtml(initial.qrUrl) + '" fetchpriority="high">'
      : "";
  const showThemeToggle = orderDisplay?.show_theme_toggle ?? false;
  const themeMode = isCheckoutThemeMode(orderDisplay?.theme_mode)
    ? orderDisplay.theme_mode
    : DEFAULT_CHECKOUT_THEME_MODE;
  const htmlThemeAttrs =
    themeMode === "dark"
      ? ' class="dark" data-theme="dark"'
      : themeMode === "light"
        ? ' data-theme="light"'
        : "";
  const colorSchemeContent = themeMode === "system" ? "light dark" : themeMode;
  const themeColorContent = themeMode === "dark" ? "#0a0a0a" : "#ffffff";
  const themeToggleMeta = showThemeToggle
    ? ""
    : '<meta name="perpay-theme-toggle" content="false">';
  const defaultThemeMeta =
    themeMode === "system"
      ? ""
      : `<meta name="perpay-default-theme" content="${escapeHtml(themeMode)}">`;
  const customThemeCss = orderDisplay
    ? buildCheckoutCustomThemeCss({
        brandColor: orderDisplay.brand_color ?? null,
        brandSecondaryColor: orderDisplay.brand_secondary_color ?? null,
        bgColorLight: orderDisplay.bg_color_light ?? null,
        bgColorDark: orderDisplay.bg_color_dark ?? null,
        bgBlur: orderDisplay.bg_blur ?? null,
        bgOverlay: orderDisplay.bg_overlay ?? null,
        customCss: orderDisplay.custom_css ?? null,
      })
    : "";
  const safeCustomThemeCss =
    customThemeCss && !customThemeCss.includes("<") && !/<\/style/i.test(customThemeCss)
      ? customThemeCss
      : "";
  const customThemeStyleTag = safeCustomThemeCss
    ? `<style id="perpay-custom-theme"${nonceAttr}>${safeCustomThemeCss}</style>`
    : "";

  return (
    '<!doctype html><html lang="' +
    escapeHtml(resolvedLocale) +
    '"' +
    htmlThemeAttrs +
    '><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="text-scale" content="scale"><meta name="color-scheme" content="' +
    colorSchemeContent +
    '"><meta name="theme-color" content="' +
    themeColorContent +
    '"><meta name="robots" content="noindex, nofollow, noarchive">' +
    themeToggleMeta +
    defaultThemeMeta +
    "<title>" +
    escapeHtml(title) +
    "</title>" +
    faviconTag +
    qrPreloadTag +
    themeTag +
    checkoutFrontend.styles
      .map((href) => '<link rel="stylesheet" href="' + href + '">')
      .join("") +
    customThemeStyleTag +
    '</head><body><div id="checkout-root" data-initial="' +
    escapeHtml(JSON.stringify(initial)) +
    '">' +
    checkoutFrontend.render(initial) +
    '</div><script' +
    nonceAttr +
    ' type="module" src="' +
    checkoutFrontend.script +
    '"></script></body></html>'
  );
}

/**
 * Authenticated admin-only live 1:1 preview shell serving the exact same real CheckoutApp
 * bundle inside the Checkout Studio iframe. Receives live draft updates via same-origin postMessage.
 */
export function renderCheckoutPreviewShell(cspNonce: string): string {
  if (!checkoutFrontend) {
    throw new Error("公开收银台尚未构建，请运行 npm run build:checkout");
  }
  const now = Date.now();
  const initial: CheckoutInitial = {
    previewMode: true,
    resolvedLocale: "zh-CN",
    systemName: "PerPay",
    helpUrl: null,
    showProductName: true,
    serverTime: now,
    demoMode: false,
    apiUrl: "",
    qrUrl: "",
    qrAvailable: true,
    alipayLaunchAvailable: true,
    initialError: null,
    checkout: {
      display: {
        name: "PerPay",
        help_url: null,
        show_product_name: true,
      },
      merchant_order_no: "ORD-20260418-8842",
      requested_amount_cents: 9900,
      currency: "CNY",
      product_name: "示例商品 · 专业版年度订阅",
      return_url: "https://merchant.example/return",
      payment_instructions: {
        payable_amount_cents: 9901,
        currency: "CNY",
        fixed_amount_code: false,
      },
      checkout: {
        status: "OPEN",
        expires_at: new Date(now + 298_000).toISOString(),
        closed_at: null,
      },
      payment: {
        status: "UNPAID",
        basis: "NONE",
        received_amount_cents: null,
      },
      refund: { status: "NONE" },
    },
  };
  const nonceAttr = ' nonce="' + escapeHtml(cspNonce) + '"';
  return (
    '<!doctype html><html lang="zh-CN" data-theme="light"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">' +
    '<meta name="color-scheme" content="light dark">' +
    '<meta name="theme-color" content="#ffffff">' +
    '<meta name="robots" content="noindex, nofollow, noarchive">' +
    '<meta name="perpay-theme-toggle" content="false">' +
    '<title>Checkout Preview</title>' +
    checkoutFrontend.styles
      .map((href) => '<link rel="stylesheet" href="' + href + '">')
      .join("") +
    `<style id="perpay-custom-theme"${nonceAttr}></style>` +
    '</head><body><div id="checkout-root" data-initial="' +
    escapeHtml(JSON.stringify(initial)) +
    '"></div><script' +
    nonceAttr +
    ' type="module" src="' +
    checkoutFrontend.script +
    '"></script></body></html>'
  );
}

function appendQrStyleQuery(
  url: string,
  dotStyle?: string,
  centerBadge?: string,
  fgColor?: string | null,
): string {
  const dot = dotStyle ?? DEFAULT_CHECKOUT_QR_DOT_STYLE;
  const badge = centerBadge ?? DEFAULT_CHECKOUT_QR_CENTER_BADGE;
  const cleanFg = fgColor && /^#[0-9a-f]{6}$/i.test(fgColor) ? fgColor.slice(1).toLowerCase() : null;
  if (dot === DEFAULT_CHECKOUT_QR_DOT_STYLE && badge === DEFAULT_CHECKOUT_QR_CENTER_BADGE && !cleanFg) {
    return url;
  }
  const sep = url.includes("?") ? "&" : "?";
  const fgParam = cleanFg ? `&fg=${cleanFg}` : "";
  return `${url}${sep}d=${encodeURIComponent(dot)}&b=${encodeURIComponent(badge)}${fgParam}`;
}

function validateInput(input: CheckoutPageInput): void {
  if (input.checkout === null && input.initialError === null) {
    throw new TypeError(
      "checkout page requires checkout data or an initial error",
    );
  }
  if (input.qrImageUrl !== null)
    assertSameOriginPath(input.qrImageUrl, "QR image URL");
  if (
    input.initialError?.retryAfterSeconds !== null &&
    input.initialError?.retryAfterSeconds !== undefined &&
    (!Number.isSafeInteger(input.initialError.retryAfterSeconds) ||
      input.initialError.retryAfterSeconds < 0)
  ) {
    throw new TypeError(
      "retry-after seconds must be a non-negative safe integer",
    );
  }
}

function assertSameOriginPath(value: string, label: string): void {
  if (
    !value.startsWith("/") ||
    value.startsWith("//") ||
    /[\r\n]/.test(value)
  ) {
    throw new TypeError(`${label} must be a same-origin absolute path`);
  }
  const parsed = new URL(value, "https://checkout.invalid");
  if (parsed.origin !== "https://checkout.invalid") {
    throw new TypeError(`${label} must be a same-origin absolute path`);
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Reject untrusted traffic without rendering React, reading settings, or echoing input. */
export function renderCheckoutRejection(
  status: 404 | 429,
  cspNonce: string,
  acceptLanguage?: string | null,
): string {
  const locale = parseAcceptLanguage(acceptLanguage);
  const copy = getCheckoutMessages(locale).rejection;
  const message = status === 404 ? copy.notFoundTitle : copy.rateLimitedTitle;
  const detail = status === 404 ? copy.notFoundDetail : copy.rateLimitedDetail;
  return '<!doctype html><html lang="' + escapeHtml(locale) + '"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="text-scale" content="scale"><meta name="color-scheme" content="light dark">' +
    '<title>' + message + '</title><link rel="icon" type="image/svg+xml" href="' +
    escapeHtml(WEB_ASSET_URLS.defaultFavicon) +
    '"><style nonce="' + escapeHtml(cspNonce) + '">' +
    ':root{color-scheme:light dark;font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;background:#fff;color:#171717;--muted:#525252;--border:#d4d4d4;--focus:#525252}' +
    '*{box-sizing:border-box}body{margin:0;min-width:320px;min-height:100svh;display:grid;place-items:center;padding:24px}' +
    'main{width:100%;max-width:30rem}h1{margin:8px 0 16px;font-size:1.5rem;line-height:1.4;overflow-wrap:anywhere}p{margin:0 0 16px;line-height:1.7;color:var(--muted)}' +
    '.code{font-variant-numeric:tabular-nums;font-weight:600}a{display:inline-flex;align-items:center;justify-content:center;min-height:2rem;padding:0.25rem 0.625rem;border:1px solid var(--border);border-radius:8px;font-size:0.875rem;color:inherit;text-decoration:none}' +
    'a:focus-visible{outline:2px solid var(--focus);outline-offset:3px}' +
    '@media(prefers-color-scheme:dark){:root{background:#171717;color:#fafafa;--muted:#a3a3a3;--border:#525252;--focus:#d4d4d4}}' +
    '</style></head><body><main><p class="code">' + status + '</p><h1>' + message +
    '</h1><p>' + detail + '</p>' + (status === 429 ? '<a href="">' + copy.reload + '</a>' : '') + '</main></body></html>';
}
