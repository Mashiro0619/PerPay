import { checkoutHelpUrl } from "./checkout-help.ts";
import {
  CHECKOUT_FOOTER_TEXT_MAX_LENGTH,
  CHECKOUT_HELP_LABEL_MAX_LENGTH,
  CHECKOUT_HIGHLIGHT_MAX_LENGTH,
  CHECKOUT_HIGHLIGHTS_MAX_COUNT,
  CHECKOUT_PAY_HEADING_MAX_LENGTH,
  CHECKOUT_PAYMENT_BLOCKS,
  CHECKOUT_QUERY_BUTTON_LABEL_MAX_LENGTH,
  CHECKOUT_SUBTITLE_MAX_LENGTH,
  CHECKOUT_SUMMARY_BLOCKS,
  CHECKOUT_SUPPORT_QR_LABEL_MAX_LENGTH,
  CHECKOUT_TEXT_MAX_LENGTH,
  CHECKOUT_TRUST_BADGE_MAX_LENGTH,
  CHECKOUT_TRUST_BADGES_MAX_COUNT,
  DEFAULT_CHECKOUT_AMOUNT_EMPHASIS,
  DEFAULT_CHECKOUT_AUTO_RETURN_SECONDS,
  DEFAULT_CHECKOUT_BANNER_ALIGN,
  DEFAULT_CHECKOUT_BANNER_HEIGHT,
  DEFAULT_CHECKOUT_BG_BLUR,
  DEFAULT_CHECKOUT_BG_OVERLAY,
  DEFAULT_CHECKOUT_BRAND_ACCENT,
  DEFAULT_CHECKOUT_BUTTON_STYLE,
  DEFAULT_CHECKOUT_CARD_STYLE,
  DEFAULT_CHECKOUT_CARD_WIDTH,
  DEFAULT_CHECKOUT_CORNER_STYLE,
  DEFAULT_CHECKOUT_DENSITY,
  DEFAULT_CHECKOUT_DESKTOP_LAYOUT,
  DEFAULT_CHECKOUT_FONT_STYLE,
  DEFAULT_CHECKOUT_LOGO_SHAPE,
  DEFAULT_CHECKOUT_NOTICE_TONE,
  DEFAULT_CHECKOUT_PAYMENT_BLOCKS,
  DEFAULT_CHECKOUT_QR_CENTER_BADGE,
  DEFAULT_CHECKOUT_QR_DOT_STYLE,
  DEFAULT_CHECKOUT_QR_FRAME_STYLE,
  DEFAULT_CHECKOUT_QR_SIZE,
  DEFAULT_CHECKOUT_SUMMARY_BLOCKS,
  DEFAULT_CHECKOUT_SURFACE_STYLE,
  DEFAULT_CHECKOUT_THEME_MODE,
  isCheckoutAmountEmphasis,
  isCheckoutAutoReturnSeconds,
  isCheckoutBannerAlign,
  isCheckoutBannerHeight,
  isCheckoutBgBlur,
  isCheckoutBgOverlay,
  isCheckoutBrandAccent,
  isCheckoutButtonStyle,
  isCheckoutCardStyle,
  isCheckoutCardWidth,
  isCheckoutCornerStyle,
  isCheckoutDensity,
  isCheckoutDesktopLayout,
  isCheckoutFontStyle,
  isCheckoutLogoShape,
  isCheckoutNoticeTone,
  isCheckoutQrCenterBadge,
  isCheckoutQrDotStyle,
  isCheckoutQrFrameStyle,
  isCheckoutQrSize,
  isCheckoutSurfaceStyle,
  isCheckoutThemeMode,
  normalizeCheckoutBlockOrder,
  normalizeCheckoutConfirmedGuide,
  normalizeCheckoutCustomCss,
  normalizeCheckoutFaqList,
  normalizeCheckoutHexColor,
  normalizeCheckoutOptionalText,
  normalizeCheckoutStringList,
  type CheckoutAmountEmphasis,
  type CheckoutBannerAlign,
  type CheckoutBannerHeight,
  type CheckoutBrandAccent,
  type CheckoutButtonStyle,
  type CheckoutCardStyle,
  type CheckoutCardWidth,
  type CheckoutConfirmedGuide,
  type CheckoutCornerStyle,
  type CheckoutDensity,
  type CheckoutDesktopLayout,
  type CheckoutFaqItem,
  type CheckoutFontStyle,
  type CheckoutLogoShape,
  type CheckoutNoticeTone,
  type CheckoutPaymentBlock,
  type CheckoutQrCenterBadge,
  type CheckoutQrDotStyle,
  type CheckoutQrFrameStyle,
  type CheckoutQrSize,
  type CheckoutSummaryBlock,
  type CheckoutSurfaceStyle,
  type CheckoutThemeMode,
  type PublicCheckoutDisplay,
} from "./checkout-display.ts";
import { isCheckoutAssetVersion } from "./checkout-asset.ts";
import { isCheckoutLogoVersion } from "./checkout-logo.ts";
import {
  DEFAULT_CHECKOUT_LOCALE,
  getCheckoutMessages,
  isCheckoutLocale,
  type CheckoutLocale,
  type ResolvedCheckoutLocale,
} from "./checkout-i18n.ts";
import { collectionCodeError } from "./collection-code.ts";
import type { CheckoutVerification } from "./checkout-verification.ts";
export type CheckoutViewState =
  | "UNPAID"
  | "CONFIRMED"
  | "DISPUTED"
  | "CLOSED"
  | "EXPIRED"
  | "NOT_FOUND"
  | "RATE_LIMITED"
  | "UNAVAILABLE";
export interface CheckoutViewOrder {
  verification?: CheckoutVerification;
  display?: PublicCheckoutDisplay;
  merchant_order_no: string;
  requested_amount_cents: number;
  currency: "CNY";
  product_name: string;
  return_url: string | null;
  payment_instructions: {
    payable_amount_cents: number;
    currency: "CNY";
    collection_code_payload?: string;
    fixed_amount_code?: boolean;
  } | null;
  checkout: {
    status: "OPEN" | "CLOSED" | "EXPIRED";
    expires_at: string;
    closed_at: string | null;
  };
  payment: {
    status: "UNPAID" | "CONFIRMED" | "DISPUTED";
    basis: "NONE" | "INFERRED" | "MANUAL";
    received_amount_cents: number | null;
  };
  refund: { status: "NONE" | "PARTIAL" | "FULL" };
}
export interface CheckoutPreviewAssetUrls {
  readonly logo?: string | null;
  readonly banner?: string | null;
  readonly background?: string | null;
  readonly support_qr?: string | null;
}
export interface CheckoutInitial {
  demoMode?: boolean;
  previewMode?: boolean;
  previewAssetUrls?: CheckoutPreviewAssetUrls;
  resolvedLocale?: ResolvedCheckoutLocale;
  systemName?: string;
  helpUrl?: string | null;
  showProductName?: boolean;
  notFoundDetail?: string | null;
  checkout: CheckoutViewOrder | null;
  initialError: {
    status: 404 | 429 | 503;
    code: string;
    message: string;
    retryAfterSeconds: number | null;
  } | null;
  apiUrl: string;
  internalReturnUrl?: string;
  qrUrl: string;
  logoBaseUrl?: string;
  assetBaseUrl?: string;
  qrAvailable: boolean;
  alipayLaunchAvailable?: boolean;
  serverTime: number;
}
export const checkoutCopy: Readonly<
  Record<
    CheckoutViewState,
    { readonly badge: string; readonly heading: string; readonly detail: string }
  >
> = getCheckoutMessages("zh-CN").states;
export function checkoutState(order: CheckoutViewOrder): CheckoutViewState {
  if (order.payment.status !== "UNPAID") return order.payment.status;
  if (order.checkout.status !== "OPEN") return order.checkout.status;
  return "UNPAID";
}
export function initialCheckoutState(
  initial: CheckoutInitial,
): CheckoutViewState {
  if (initial.initialError)
    return initial.initialError.status === 404
      ? "NOT_FOUND"
      : initial.initialError.status === 429
        ? "RATE_LIMITED"
        : "UNAVAILABLE";
  return initial.checkout ? checkoutState(initial.checkout) : "NOT_FOUND";
}
export function checkoutMoney(cents: number) {
  if (!Number.isSafeInteger(cents) || cents < 0)
    throw new TypeError("amount cents is invalid");
  return (
    "¥" +
    Math.floor(cents / 100)
      .toString()
      .replace(/\B(?=(\d{3})+(?!\d))/g, ",") +
    "." +
    String(cents % 100).padStart(2, "0")
  );
}
export function merchantReturnUrl(value: unknown, internalReturnUrl?: string): string | null {
  if (typeof value !== "string" || !value) return null;
  try {
    const url = new URL(value);
    // The server constructs this exact checkout relay from its configured origin.
    // External merchant URLs still require HTTPS.
    return (url.protocol === "https:" ||
      (url.protocol === "http:" && value === internalReturnUrl)) &&
      !url.username &&
      !url.password &&
      !url.hash
      ? url.href
      : null;
  } catch {
    return null;
  }
}
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};
const amount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
export function parseCheckoutPayload(payload: unknown, internalReturnUrl?: string): CheckoutViewOrder {
  const value = record(record(payload).data),
    checkout = record(value.checkout),
    payment = record(value.payment),
    refund = record(value.refund),
    instructions = record(value.payment_instructions);
  if (
    typeof value.merchant_order_no !== "string" ||
    !value.merchant_order_no ||
    typeof value.product_name !== "string" ||
    !value.product_name ||
    value.currency !== "CNY" ||
    !amount(value.requested_amount_cents) ||
    !["OPEN", "CLOSED", "EXPIRED"].includes(String(checkout.status)) ||
    typeof checkout.expires_at !== "string" ||
    !Number.isFinite(Date.parse(checkout.expires_at)) ||
    !["UNPAID", "CONFIRMED", "DISPUTED"].includes(String(payment.status)) ||
    !["NONE", "INFERRED", "MANUAL"].includes(String(payment.basis)) ||
    (payment.received_amount_cents !== null &&
      !amount(payment.received_amount_cents)) ||
    !["NONE", "PARTIAL", "FULL"].includes(String(refund.status)) ||
    (value.payment_instructions !== null &&
      (!amount(instructions.payable_amount_cents) ||
        instructions.currency !== "CNY"))
  )
    throw new TypeError("checkout response is invalid");
  return {
    ...(value.verification === undefined
      ? {}
      : { verification: parseVerification(value.verification) }),
    ...(value.display === undefined ? {} : { display: parseDisplay(value.display) }),
    merchant_order_no: value.merchant_order_no,
    product_name: value.product_name,
    currency: "CNY",
    requested_amount_cents: value.requested_amount_cents,
    return_url: merchantReturnUrl(value.return_url, internalReturnUrl),
    payment_instructions:
      value.payment_instructions === null
        ? null
        : {
            payable_amount_cents: instructions.payable_amount_cents as number,
            currency: "CNY",
            ...(typeof instructions.collection_code_payload === "string" &&
            collectionCodeError(instructions.collection_code_payload) === null
              ? { collection_code_payload: instructions.collection_code_payload }
              : {}),
            fixed_amount_code:
              typeof instructions.fixed_amount_code === "boolean"
                ? instructions.fixed_amount_code
                : false,
          },
    checkout: {
      status: checkout.status as CheckoutViewOrder["checkout"]["status"],
      expires_at: checkout.expires_at,
      closed_at:
        typeof checkout.closed_at === "string" ? checkout.closed_at : null,
    },
    payment: {
      status: payment.status as CheckoutViewOrder["payment"]["status"],
      basis: payment.basis as CheckoutViewOrder["payment"]["basis"],
      received_amount_cents: payment.received_amount_cents as number | null,
    },
    refund: { status: refund.status as CheckoutViewOrder["refund"]["status"] },
  };
}

function parseVerification(value: unknown): CheckoutVerification {
  const item = record(value);
  if (
    typeof item.id !== "string" ||
    !item.id ||
    !["WAITING", "SCANNING", "RECONCILING", "COMPLETED", "FAILED"].includes(
      String(item.state),
    ) ||
    typeof item.requested_at !== "string" ||
    !Number.isFinite(Date.parse(item.requested_at)) ||
    (item.covered_until !== undefined &&
      (typeof item.covered_until !== "string" || !Number.isFinite(Date.parse(item.covered_until)))) ||
    !Number.isSafeInteger(item.retry_after_seconds) ||
    Number(item.retry_after_seconds) < 0
  )
    throw new TypeError("checkout verification response is invalid");
  return {
    id: item.id,
    state: item.state as CheckoutVerification["state"],
    requested_at: item.requested_at,
    ...(item.covered_until !== undefined ? { covered_until: item.covered_until } : {}),
    retry_after_seconds: Number(item.retry_after_seconds),
  };
}

function parseOptionalBoolean(value: unknown, fallback = true): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new TypeError("checkout display response is invalid");
  return value;
}

function parseOptionalText(value: unknown, maxLength = CHECKOUT_TEXT_MAX_LENGTH): string | null {
  if (value === undefined) return null;
  const normalized = normalizeCheckoutOptionalText(value, maxLength);
  if (normalized === undefined) throw new TypeError("checkout display response is invalid");
  return normalized;
}

function parseOptionalHexColor(value: unknown): string | null {
  if (value === undefined) return null;
  const normalized = normalizeCheckoutHexColor(value);
  if (normalized === undefined) throw new TypeError("checkout display response is invalid");
  return normalized;
}

function parseOptionalEnum<T extends string>(
  value: unknown,
  guard: (candidate: unknown) => candidate is T,
  fallback: T,
): T {
  if (value === undefined) return fallback;
  if (!guard(value)) throw new TypeError("checkout display response is invalid");
  return value;
}

function parseOptionalLogoVersion(value: unknown): string | null {
  if (value === undefined) return null;
  if (!isCheckoutLogoVersion(value)) {
    throw new TypeError("checkout display response is invalid");
  }
  return value;
}

function parseOptionalAssetVersion(value: unknown): string | null {
  if (value === undefined) return null;
  if (!isCheckoutAssetVersion(value)) {
    throw new TypeError("checkout display response is invalid");
  }
  return value;
}

function parseOptionalAutoReturnSeconds(value: unknown): number | null {
  if (value === undefined) return DEFAULT_CHECKOUT_AUTO_RETURN_SECONDS;
  if (!isCheckoutAutoReturnSeconds(value)) {
    throw new TypeError("checkout display response is invalid");
  }
  return value;
}

function parseOptionalBgBlur(value: unknown): number {
  if (value === undefined) return DEFAULT_CHECKOUT_BG_BLUR;
  if (!isCheckoutBgBlur(value)) {
    throw new TypeError("checkout display response is invalid");
  }
  return value;
}

function parseOptionalBgOverlay(value: unknown): number {
  if (value === undefined) return DEFAULT_CHECKOUT_BG_OVERLAY;
  if (!isCheckoutBgOverlay(value)) {
    throw new TypeError("checkout display response is invalid");
  }
  return value;
}

function parseOptionalStringList(
  value: unknown,
  maxCount: number,
  maxLength: number,
): readonly string[] {
  if (value === undefined) return [];
  const normalized = normalizeCheckoutStringList(value, maxCount, maxLength);
  if (!normalized) throw new TypeError("checkout display response is invalid");
  return normalized;
}

function parseOptionalFaqList(value: unknown): readonly CheckoutFaqItem[] {
  if (value === undefined) return [];
  const normalized = normalizeCheckoutFaqList(value);
  if (!normalized) throw new TypeError("checkout display response is invalid");
  return normalized;
}

function parseOptionalConfirmedGuide(value: unknown): CheckoutConfirmedGuide | null {
  if (value === undefined) return null;
  const normalized = normalizeCheckoutConfirmedGuide(value);
  if (normalized === undefined) throw new TypeError("checkout display response is invalid");
  return normalized;
}

function parseOptionalBlocks<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: readonly T[],
): readonly T[] {
  if (value === undefined) return fallback;
  const normalized = normalizeCheckoutBlockOrder(value, allowed);
  if (!normalized) throw new TypeError("checkout display response is invalid");
  return normalized;
}

function parseDisplay(value: unknown): NonNullable<CheckoutViewOrder["display"]> {
  const item = record(value);
  if (
    typeof item.name !== "string" ||
    !item.name ||
    item.name.length > 128 ||
    typeof item.show_product_name !== "boolean" ||
    (item.help_url !== null && typeof item.help_url !== "string")
  ) {
    throw new TypeError("checkout display response is invalid");
  }
  return {
    theme_mode: parseOptionalEnum<CheckoutThemeMode>(
      item.theme_mode,
      isCheckoutThemeMode,
      DEFAULT_CHECKOUT_THEME_MODE,
    ),
    desktop_layout: parseOptionalEnum<CheckoutDesktopLayout>(
      item.desktop_layout,
      isCheckoutDesktopLayout,
      DEFAULT_CHECKOUT_DESKTOP_LAYOUT,
    ),
    split_reverse: parseOptionalBoolean(item.split_reverse, false),
    brand_accent: parseOptionalEnum<CheckoutBrandAccent>(
      item.brand_accent,
      isCheckoutBrandAccent,
      DEFAULT_CHECKOUT_BRAND_ACCENT,
    ),
    brand_color: parseOptionalHexColor(item.brand_color),
    brand_secondary_color: parseOptionalHexColor(item.brand_secondary_color),
    bg_color_light: parseOptionalHexColor(item.bg_color_light),
    bg_color_dark: parseOptionalHexColor(item.bg_color_dark),
    surface_style: parseOptionalEnum<CheckoutSurfaceStyle>(
      item.surface_style,
      isCheckoutSurfaceStyle,
      DEFAULT_CHECKOUT_SURFACE_STYLE,
    ),
    card_style: parseOptionalEnum<CheckoutCardStyle>(
      item.card_style,
      isCheckoutCardStyle,
      DEFAULT_CHECKOUT_CARD_STYLE,
    ),
    card_width: parseOptionalEnum<CheckoutCardWidth>(
      item.card_width,
      isCheckoutCardWidth,
      DEFAULT_CHECKOUT_CARD_WIDTH,
    ),
    density: parseOptionalEnum<CheckoutDensity>(
      item.density,
      isCheckoutDensity,
      DEFAULT_CHECKOUT_DENSITY,
    ),
    corner_style: parseOptionalEnum<CheckoutCornerStyle>(
      item.corner_style,
      isCheckoutCornerStyle,
      DEFAULT_CHECKOUT_CORNER_STYLE,
    ),
    font_style: parseOptionalEnum<CheckoutFontStyle>(
      item.font_style,
      isCheckoutFontStyle,
      DEFAULT_CHECKOUT_FONT_STYLE,
    ),
    amount_emphasis: parseOptionalEnum<CheckoutAmountEmphasis>(
      item.amount_emphasis,
      isCheckoutAmountEmphasis,
      DEFAULT_CHECKOUT_AMOUNT_EMPHASIS,
    ),
    button_style: parseOptionalEnum<CheckoutButtonStyle>(
      item.button_style,
      isCheckoutButtonStyle,
      DEFAULT_CHECKOUT_BUTTON_STYLE,
    ),
    button_pill: parseOptionalBoolean(item.button_pill, false),
    logo_version: parseOptionalLogoVersion(item.logo_version),
    logo_shape: parseOptionalEnum<CheckoutLogoShape>(
      item.logo_shape,
      isCheckoutLogoShape,
      DEFAULT_CHECKOUT_LOGO_SHAPE,
    ),
    qr_dot_style: parseOptionalEnum<CheckoutQrDotStyle>(
      item.qr_dot_style,
      isCheckoutQrDotStyle,
      DEFAULT_CHECKOUT_QR_DOT_STYLE,
    ),
    qr_center_badge: parseOptionalEnum<CheckoutQrCenterBadge>(
      item.qr_center_badge,
      isCheckoutQrCenterBadge,
      DEFAULT_CHECKOUT_QR_CENTER_BADGE,
    ),
    qr_frame_style: parseOptionalEnum<CheckoutQrFrameStyle>(
      item.qr_frame_style,
      isCheckoutQrFrameStyle,
      DEFAULT_CHECKOUT_QR_FRAME_STYLE,
    ),
    qr_fg_color: parseOptionalHexColor(item.qr_fg_color),
    qr_size: parseOptionalEnum<CheckoutQrSize>(
      item.qr_size,
      isCheckoutQrSize,
      DEFAULT_CHECKOUT_QR_SIZE,
    ),
    bg_blur: parseOptionalBgBlur(item.bg_blur),
    bg_overlay: parseOptionalBgOverlay(item.bg_overlay),
    banner_height: parseOptionalEnum<CheckoutBannerHeight>(
      item.banner_height,
      isCheckoutBannerHeight,
      DEFAULT_CHECKOUT_BANNER_HEIGHT,
    ),
    banner_align: parseOptionalEnum<CheckoutBannerAlign>(
      item.banner_align,
      isCheckoutBannerAlign,
      DEFAULT_CHECKOUT_BANNER_ALIGN,
    ),
    custom_css:
      item.custom_css === undefined || item.custom_css === null
        ? null
        : typeof item.custom_css === "string"
          ? (normalizeCheckoutCustomCss(item.custom_css) ?? null)
          : (() => {
              throw new TypeError("checkout display response is invalid");
            })(),
    banner_version: parseOptionalAssetVersion(item.banner_version),
    background_version: parseOptionalAssetVersion(item.background_version),
    support_qr_version: parseOptionalAssetVersion(item.support_qr_version),
    support_qr_label: parseOptionalText(
      item.support_qr_label,
      CHECKOUT_SUPPORT_QR_LABEL_MAX_LENGTH,
    ),
    locale: parseOptionalEnum<CheckoutLocale>(
      item.locale,
      isCheckoutLocale,
      DEFAULT_CHECKOUT_LOCALE,
    ),
    show_locale_toggle: parseOptionalBoolean(item.show_locale_toggle, false),
    auto_return_seconds: parseOptionalAutoReturnSeconds(item.auto_return_seconds),
    name: item.name,
    subtitle: parseOptionalText(item.subtitle, CHECKOUT_SUBTITLE_MAX_LENGTH),
    help_url: checkoutHelpUrl(item.help_url),
    help_label: parseOptionalText(item.help_label, CHECKOUT_HELP_LABEL_MAX_LENGTH),
    show_brand: parseOptionalBoolean(item.show_brand),
    show_product_name: item.show_product_name,
    show_merchant_order_no: parseOptionalBoolean(item.show_merchant_order_no),
    show_countdown: parseOptionalBoolean(item.show_countdown),
    show_amount_adjustment: parseOptionalBoolean(item.show_amount_adjustment),
    show_alipay_launch: parseOptionalBoolean(item.show_alipay_launch),
    show_theme_toggle: parseOptionalBoolean(item.show_theme_toggle, false),
    show_payment_instructions: parseOptionalBoolean(item.show_payment_instructions),
    show_expired_detail: parseOptionalBoolean(item.show_expired_detail),
    show_disputed_detail: parseOptionalBoolean(item.show_disputed_detail),
    show_closed_detail: parseOptionalBoolean(item.show_closed_detail),
    payment_instructions: parseOptionalText(item.payment_instructions),
    adjustment_hint: parseOptionalText(item.adjustment_hint),
    notice: parseOptionalText(item.notice),
    notice_tone: parseOptionalEnum<CheckoutNoticeTone>(
      item.notice_tone,
      isCheckoutNoticeTone,
      DEFAULT_CHECKOUT_NOTICE_TONE,
    ),
    trust_badges: parseOptionalStringList(
      item.trust_badges,
      CHECKOUT_TRUST_BADGES_MAX_COUNT,
      CHECKOUT_TRUST_BADGE_MAX_LENGTH,
    ),
    pay_heading: parseOptionalText(item.pay_heading, CHECKOUT_PAY_HEADING_MAX_LENGTH),
    query_button_label: parseOptionalText(
      item.query_button_label,
      CHECKOUT_QUERY_BUTTON_LABEL_MAX_LENGTH,
    ),
    footer_text: parseOptionalText(item.footer_text, CHECKOUT_FOOTER_TEXT_MAX_LENGTH),
    highlights: parseOptionalStringList(
      item.highlights,
      CHECKOUT_HIGHLIGHTS_MAX_COUNT,
      CHECKOUT_HIGHLIGHT_MAX_LENGTH,
    ),
    faq: parseOptionalFaqList(item.faq),
    confirmed_guide: parseOptionalConfirmedGuide(item.confirmed_guide),
    summary_blocks: parseOptionalBlocks<CheckoutSummaryBlock>(
      item.summary_blocks,
      CHECKOUT_SUMMARY_BLOCKS,
      DEFAULT_CHECKOUT_SUMMARY_BLOCKS,
    ),
    payment_blocks: parseOptionalBlocks<CheckoutPaymentBlock>(
      item.payment_blocks,
      CHECKOUT_PAYMENT_BLOCKS,
      DEFAULT_CHECKOUT_PAYMENT_BLOCKS,
    ),
    confirmed_detail: parseOptionalText(item.confirmed_detail),
    expired_detail: parseOptionalText(item.expired_detail),
    disputed_detail: parseOptionalText(item.disputed_detail),
    closed_detail: parseOptionalText(item.closed_detail),
  };
}
