import { DEFAULT_SYSTEM_NAME, escapeHtml } from "../../shared/branding.ts";
import { checkoutHelpUrl } from "../../shared/checkout-help.ts";
import { isCheckoutLogoVersion } from "../../shared/checkout-logo.ts";
import {
  DEFAULT_CHECKOUT_QR_CENTER_BADGE,
  DEFAULT_CHECKOUT_QR_DOT_STYLE,
  DEFAULT_CHECKOUT_THEME_MODE,
  isCheckoutThemeMode,
} from "../../shared/checkout-display.ts";
import { buildCheckoutCustomThemeCss } from "../../shared/checkout-theme-color.ts";
import { collectionCodeError } from "../../shared/collection-code.ts";
import {
  getCheckoutMessages,
  parseAcceptLanguage,
  resolveCheckoutLocale,
} from "../../shared/checkout-i18n.ts";
import { serializeOrderState } from "../order-view.ts";
import type { PublicCheckoutProjection } from "../../orders/model.ts";
import { WEB_ASSET_URLS } from "./assets.ts";
import { checkoutFrontend } from "./checkout-frontend.ts";
import {
  initialCheckoutState,
  merchantReturnUrl,
  type CheckoutInitial,
} from "../../shared/checkout-view.ts";

export type CheckoutPageInitialError = Readonly<NonNullable<CheckoutInitial["initialError"]>>;
export type CheckoutPageErrorStatus = CheckoutPageInitialError["status"];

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

const styleLinks = checkoutFrontend?.styles
  .map((href) => '<link rel="stylesheet" href="' + href + '">')
  .join("") ?? "";
const defaultFavicon = '<link rel="icon" type="image/svg+xml" href="' +
  escapeHtml(WEB_ASSET_URLS.defaultFavicon) + '">';

function requireCheckoutFrontend() {
  if (!checkoutFrontend) throw new Error("公开收银台尚未构建，请运行 npm run build:checkout");
  return checkoutFrontend;
}

// The preview starts empty and receives drafts from the studio. Both modes
// load the same assets and serialize only the public bootstrap fields.
function checkoutBody(
  frontend: NonNullable<typeof checkoutFrontend>,
  initial: CheckoutInitial,
  nonce: string,
  themeCss = "",
) {
  const style = themeCss || initial.previewMode
    ? `<style id="perpay-custom-theme"${nonce}>${themeCss}</style>`
    : "";
  const payload = escapeHtml(JSON.stringify(initial));
  const markup = initial.previewMode ? "" : frontend.render(initial);
  return (
    styleLinks + style +
    `</head><body><div id="checkout-root" data-initial="${payload}">` +
    markup +
    `</div><script${nonce} type="module" src="${frontend.script}"></script></body></html>`
  );
}

export function renderCheckoutPage(input: CheckoutPageInput): string {
  validateInput(input);
  const frontend = requireCheckoutFrontend();
  const missing = input.checkout === null && input.initialError?.status === 404;
  const order = input.checkout;
  const display = order?.display;
  const showProductName = input.showProductName !== false && (display?.show_product_name ?? true);
  const showMerchantOrderNo = display?.show_merchant_order_no ?? true;
  const orderDisplay = display ? { ...display, show_product_name: showProductName } : undefined;
  const resolvedLocale = orderDisplay
    ? resolveCheckoutLocale(orderDisplay.locale, input.acceptLanguage)
    : parseAcceptLanguage(input.acceptLanguage);
  const messages = getCheckoutMessages(resolvedLocale);
  const apiUrl = missing ? "" : checkoutApiPath(input.checkoutToken);
  const { qr_dot_style: dot, qr_center_badge: badge, qr_fg_color: color } = orderDisplay ?? {};
  const resolvedQrUrl = missing ? "" : appendQrStyleQuery(
    input.qrImageUrl ?? `${apiUrl}/qr.svg`,
    input.qrImageUrl === null ? dot || undefined : dot,
    input.qrImageUrl === null ? badge || undefined : badge,
    color,
  );
  const initial: CheckoutInitial = {
    resolvedLocale,
    systemName: input.systemName ?? DEFAULT_SYSTEM_NAME,
    helpUrl: checkoutHelpUrl(input.helpUrl),
    ...(input.notFoundDetail !== undefined ? { notFoundDetail: input.notFoundDetail } : {}),
    serverTime: input.serverTime ?? Date.now(),
    demoMode: input.demoMode ?? false,
    showProductName,
    apiUrl,
    ...(input.internalReturnUrl ? { internalReturnUrl: input.internalReturnUrl } : {}),
    qrUrl: resolvedQrUrl,
    ...(!missing && {
      logoBaseUrl: `${apiUrl}/logo.png`,
      assetBaseUrl: `${apiUrl}/assets`,
    }),
    qrAvailable: input.qrImageUrl !== null,
    alipayLaunchAvailable: order?.paymentInstructions
      ? collectionCodeError(order.paymentInstructions.collectionCodePayload) === null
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
              }
            : null,
          ...serializeOrderState(order),
        }
      : null,
  };
  const initialVisualState = initialCheckoutState(initial);
  const titleSystemName = orderDisplay?.name ?? initial.systemName ?? DEFAULT_SYSTEM_NAME;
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
    ? '<script' + nonceAttr + '>' + frontend.themeInline + '</script>'
    : '<script src="' + frontend.theme + '"></script>';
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
      : defaultFavicon;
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
    checkoutBody(frontend, initial, nonceAttr, safeCustomThemeCss)
  );
}

/**
 * Authenticated admin-only live 1:1 preview shell serving the exact same real CheckoutApp
 * bundle inside the Checkout Studio iframe. Receives live draft updates via same-origin postMessage.
 */
export function renderCheckoutPreviewShell(cspNonce: string): string {
  const frontend = requireCheckoutFrontend();
  const now = Date.now();
  const initial: CheckoutInitial = {
    previewMode: true,
    resolvedLocale: "zh-CN",
    systemName: DEFAULT_SYSTEM_NAME,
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
    checkoutBody(frontend, initial, nonceAttr)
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
    '<title>' + message + '</title>' + defaultFavicon +
    '<style nonce="' + escapeHtml(cspNonce) + '">' +
    ':root{color-scheme:light dark;font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;background:#fff;color:#171717;--muted:#525252;--border:#d4d4d4;--focus:#525252}' +
    '*{box-sizing:border-box}body{margin:0;min-width:320px;min-height:100svh;display:grid;place-items:center;padding:24px}' +
    'main{width:100%;max-width:30rem}h1{margin:8px 0 16px;font-size:1.5rem;line-height:1.4;overflow-wrap:anywhere}p{margin:0 0 16px;line-height:1.7;color:var(--muted)}' +
    '.code{font-variant-numeric:tabular-nums;font-weight:600}a{display:inline-flex;align-items:center;justify-content:center;min-height:2rem;padding:0.25rem 0.625rem;border:1px solid var(--border);border-radius:8px;font-size:0.875rem;color:inherit;text-decoration:none}' +
    'a:focus-visible{outline:2px solid var(--focus);outline-offset:3px}' +
    '@media(prefers-color-scheme:dark){:root{background:#171717;color:#fafafa;--muted:#a3a3a3;--border:#525252;--focus:#d4d4d4}}' +
    '</style></head><body><main><p class="code">' + status + '</p><h1>' + message +
    '</h1><p>' + detail + '</p>' + (status === 429 ? '<a href="">' + copy.reload + '</a>' : '') + '</main></body></html>';
}
