import { checkoutHelpUrl } from "./checkout-help.ts";
import {
  CHECKOUT_HELP_LABEL_MAX_LENGTH,
  CHECKOUT_TEXT_MAX_LENGTH,
  DEFAULT_CHECKOUT_AUTO_RETURN_SECONDS,
  DEFAULT_CHECKOUT_BRAND_ACCENT,
  DEFAULT_CHECKOUT_DESKTOP_LAYOUT,
  isCheckoutAutoReturnSeconds,
  isCheckoutBrandAccent,
  isCheckoutDesktopLayout,
  normalizeCheckoutOptionalText,
  type CheckoutBrandAccent,
  type CheckoutDesktopLayout,
  type PublicCheckoutDisplay,
} from "./checkout-display.ts";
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
export interface CheckoutInitial {
  demoMode?: boolean;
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
export function checkoutMoneyOffset(cents: number) {
  return cents === 0 ? "" : (cents < 0 ? "−" : "+") + checkoutMoney(Math.abs(cents));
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
    !Number.isSafeInteger(item.retry_after_seconds) ||
    Number(item.retry_after_seconds) < 0
  )
    throw new TypeError("checkout verification response is invalid");
  return {
    id: item.id,
    state: item.state as CheckoutVerification["state"],
    requested_at: item.requested_at,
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

function parseOptionalDesktopLayout(value: unknown): CheckoutDesktopLayout {
  if (value === undefined) return DEFAULT_CHECKOUT_DESKTOP_LAYOUT;
  if (!isCheckoutDesktopLayout(value)) {
    throw new TypeError("checkout display response is invalid");
  }
  return value;
}

function parseOptionalBrandAccent(value: unknown): CheckoutBrandAccent {
  if (value === undefined) return DEFAULT_CHECKOUT_BRAND_ACCENT;
  if (!isCheckoutBrandAccent(value)) {
    throw new TypeError("checkout display response is invalid");
  }
  return value;
}

function parseOptionalLogoVersion(value: unknown): string | null {
  if (value === undefined) return null;
  if (!isCheckoutLogoVersion(value)) {
    throw new TypeError("checkout display response is invalid");
  }
  return value;
}

function parseOptionalLocale(value: unknown): CheckoutLocale {
  if (value === undefined) return DEFAULT_CHECKOUT_LOCALE;
  if (!isCheckoutLocale(value)) {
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

function parseDisplay(value: unknown): NonNullable<CheckoutViewOrder["display"]> {
  const item = record(value);
  if (typeof item.name !== "string" || !item.name || item.name.length > 128 || typeof item.show_product_name !== "boolean" || (item.help_url !== null && typeof item.help_url !== "string")) {
    throw new TypeError("checkout display response is invalid");
  }
  return {
    desktop_layout: parseOptionalDesktopLayout(item.desktop_layout),
    brand_accent: parseOptionalBrandAccent(item.brand_accent),
    logo_version: parseOptionalLogoVersion(item.logo_version),
    locale: parseOptionalLocale(item.locale),
    show_locale_toggle: parseOptionalBoolean(item.show_locale_toggle, false),
    auto_return_seconds: parseOptionalAutoReturnSeconds(item.auto_return_seconds),
    name: item.name,
    help_url: checkoutHelpUrl(item.help_url),
    help_label: parseOptionalText(item.help_label, CHECKOUT_HELP_LABEL_MAX_LENGTH),
    show_brand: parseOptionalBoolean(item.show_brand),
    show_product_name: item.show_product_name,
    show_merchant_order_no: parseOptionalBoolean(item.show_merchant_order_no),
    show_countdown: parseOptionalBoolean(item.show_countdown),
    show_amount_adjustment: parseOptionalBoolean(item.show_amount_adjustment),
    show_alipay_launch: parseOptionalBoolean(item.show_alipay_launch),
    show_theme_toggle: parseOptionalBoolean(item.show_theme_toggle),
    show_payment_instructions: parseOptionalBoolean(item.show_payment_instructions),
    show_expired_detail: parseOptionalBoolean(item.show_expired_detail),
    show_disputed_detail: parseOptionalBoolean(item.show_disputed_detail),
    show_closed_detail: parseOptionalBoolean(item.show_closed_detail),
    payment_instructions: parseOptionalText(item.payment_instructions),
    adjustment_hint: parseOptionalText(item.adjustment_hint),
    notice: parseOptionalText(item.notice),
    confirmed_detail: parseOptionalText(item.confirmed_detail),
    expired_detail: parseOptionalText(item.expired_detail),
    disputed_detail: parseOptionalText(item.disputed_detail),
    closed_detail: parseOptionalText(item.closed_detail),
  };
}
