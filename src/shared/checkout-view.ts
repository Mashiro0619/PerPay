import { parsePublicCheckoutDisplay, type PublicCheckoutDisplay } from "./checkout-display.ts";
import { getCheckoutMessages, type ResolvedCheckoutLocale } from "./checkout-i18n.ts";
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

// The editor supplies the preview order after the iframe is ready.
export type CheckoutBootstrap = CheckoutInitial | { previewMode: true; serverTime: number };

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
    ...(value.display === undefined ? {} : { display: parsePublicCheckoutDisplay(record(value.display)) }),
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
