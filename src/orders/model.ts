import { byteLimit, characterLimit, noControlCharacters, noOuterWhitespace, wellFormedText } from "../infrastructure/text-checks.ts";
import { withinCodePointLimit } from "../shared/text.ts";
import { MAX_PAYABLE_AMOUNT_CENTS } from "../shared/amount-allocation.ts";
import type { OrderOrigin } from "../shared/order-origin.ts";
import type { ListPosition } from "../shared/list-query.ts";
import type { PublicCheckoutDisplay } from "../shared/checkout-display.ts";
import { createHash } from "node:crypto";

import { z } from "zod";

export const MAX_REQUESTED_AMOUNT_CENTS = MAX_PAYABLE_AMOUNT_CENTS - 1;
export const ALIPAY_CHANNEL = "alipay";
export const MAX_IDEMPOTENCY_KEY_BYTES = 256;
export const MAX_ORDER_PRODUCT_NAME_CHARACTERS = 200;
export const MAX_ORDER_PRODUCT_NAME_BYTES = MAX_ORDER_PRODUCT_NAME_CHARACTERS * 4;
export const MAX_ORDER_NOTE_CHARACTERS = 500;
export const MAX_ORDER_NOTE_BYTES = MAX_ORDER_NOTE_CHARACTERS * 4;
export const MAX_NOTIFY_URL_BYTES = 4096;
export const MAX_RETURN_URL_BYTES = 4096;
export const IDEMPOTENCY_KEY_DIGEST_VERSION = 1;
export const IDEMPOTENCY_KEY_DIGEST_ALGORITHM = "sha256";
export const CREATE_ORDER_REQUEST_FINGERPRINT_VERSION = 2;
export const ORDER_RETURN_URL_FINGERPRINT_VERSION = 1;
export const MAX_ORDER_CLOCK_AHEAD_MILLISECONDS = 5 * 60 * 1000;
export const DEFAULT_AMOUNT_REUSE_COOLDOWN_SECONDS = 600;
export const MIN_AMOUNT_REUSE_COOLDOWN_SECONDS = 60;
export const MAX_AMOUNT_REUSE_COOLDOWN_SECONDS = 3600;

export function digestIdempotencyKey(apiClientId: string, idempotencyKey: string): string {
  return createHash(IDEMPOTENCY_KEY_DIGEST_ALGORITHM)
    .update(`perpay:idempotency-key:v${IDEMPOTENCY_KEY_DIGEST_VERSION}`, "ascii")
    .update("\0", "ascii")
    .update(apiClientId, "utf8")
    .update("\0", "ascii")
    .update(idempotencyKey, "utf8")
    .digest("hex");
}

export function orderEventDetailsFingerprint(detailsJson: string): string {
  return createHash("sha256")
    .update("perpay:order-event-details:v1\0", "utf8")
    .update(detailsJson, "utf8")
    .digest("hex");
}

const exactText = z.string().min(1).refine(...noOuterWhitespace);
const idempotencyKeySchema = exactText
  .refine(...noControlCharacters)
  .refine(...wellFormedText)
  .refine(...byteLimit(MAX_IDEMPOTENCY_KEY_BYTES));

const orderUrl = exactText.refine(...wellFormedText).refine(...noControlCharacters);

// Reject control characters before trimming, including tabs and newlines.
const displayText = z.string()
  .refine(...wellFormedText)
  .refine(...noControlCharacters)
  .transform((value) => value.trim());

const orderProductNameSchema = displayText
  .refine((value) => value.length > 0, "must contain at least 1 Unicode character")
  .refine(...characterLimit(MAX_ORDER_PRODUCT_NAME_CHARACTERS))
  .refine(...byteLimit(MAX_ORDER_PRODUCT_NAME_BYTES));

const orderNoteSchema = displayText
  .refine(...characterLimit(MAX_ORDER_NOTE_CHARACTERS))
  .refine(...byteLimit(MAX_ORDER_NOTE_BYTES))
  .transform((value) => value || null);

export const merchantOrderNumberSchema = z.string().min(1).max(64).refine(
  (value) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value),
  "must start with an ASCII letter or digit and contain only A-Z, a-z, 0-9, ., _, or -",
);

export const merchantMetadataSchema = z.record(
  z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
  z.string().refine(value => value.isWellFormed() && withinCodePointLimit(value, 256)),
).refine(value => Object.keys(value).length <= 20 && Buffer.byteLength(JSON.stringify(value)) <= 4096,
  "附加信息最多 20 项，合计不超过 4096 字节。");

export const createOrderRequestSchema = z
  .object({
    idempotency_key: idempotencyKeySchema,
    merchant_order_no: merchantOrderNumberSchema,
    amount_cents: z.number().int().min(1).max(MAX_REQUESTED_AMOUNT_CENTS),
    product_name: orderProductNameSchema,
    note: orderNoteSchema.nullable().optional(),
    notify_url: orderUrl.refine(...byteLimit(MAX_NOTIFY_URL_BYTES)).optional(),
    return_url: orderUrl.refine(...byteLimit(MAX_RETURN_URL_BYTES)).optional(),
    channel: z.literal(ALIPAY_CHANNEL).optional(),
    expires_in_seconds: z.number().int().min(60).max(1800).optional(),
    metadata: merchantMetadataSchema.optional(),
  })
  .strict();

export type CreateOrderRequest = z.infer<typeof createOrderRequestSchema>;

export const currencySchema = z.literal("CNY");
export type Currency = z.infer<typeof currencySchema>;

export const checkoutStatusSchema = z.enum(["OPEN", "EXPIRED", "CLOSED"]);
export type CheckoutStatus = z.infer<typeof checkoutStatusSchema>;

export const paymentStatusSchema = z.enum(["UNPAID", "CONFIRMED", "DISPUTED"]);
export type PaymentStatus = z.infer<typeof paymentStatusSchema>;

export const refundStatusSchema = z.enum(["NONE", "PARTIAL", "FULL"]);
export type RefundStatus = z.infer<typeof refundStatusSchema>;

export const paymentBasisSchema = z.enum(["NONE", "INFERRED", "MANUAL"]);
export type PaymentBasis = z.infer<typeof paymentBasisSchema>;

export interface PaymentOrder {
  readonly orderId: string;
  readonly apiClientId: string;
  readonly alipayAccountId: string;
  readonly providerAccountKey: string;
  readonly merchantOrderNo: string;
  readonly idempotencyKeyDigest: string;
  readonly idempotencyKeyDigestVersion: typeof IDEMPOTENCY_KEY_DIGEST_VERSION;
  readonly requestFingerprint: string;
  readonly requestFingerprintVersion: 1 | typeof CREATE_ORDER_REQUEST_FINGERPRINT_VERSION;
  readonly requestedAmountCents: number;
  readonly payableAmountCents: number;
  readonly allocationOffsetMaximumCents: number;
  readonly origin: OrderOrigin;
  readonly amountReuseCooldownSeconds: number;
  readonly receivedAmountCents: number | null;
  readonly currency: Currency;
  readonly productName: string;
  readonly note: string | null;
  readonly noteFingerprint: string;
  readonly returnUrl: string | null;
  readonly returnUrlFingerprint: string;
  readonly collectionProfileId: string;
  readonly checkoutStatus: CheckoutStatus;
  readonly paymentStatus: PaymentStatus;
  readonly refundStatus: RefundStatus;
  readonly paymentBasis: PaymentBasis;
  readonly eligibleFrom: number;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly closedAt: number | null;
  readonly updatedAt: number;
  readonly version: number;
}

export interface CheckoutSession {
  readonly checkoutId: string;
  readonly orderId: string;
  readonly tokenDigest: string;
  readonly tokenKeyVersion: number;
  readonly terminalObservationMilliseconds: number;
}

export interface CheckoutStateProjection {
  readonly status: CheckoutStatus;
  readonly expiresAt: number;
  readonly closedAt: number | null;
}

export interface PaymentStateProjection {
  readonly status: PaymentStatus;
  readonly basis: PaymentBasis;
  readonly receivedAmountCents: number | null;
}

export interface RefundStateProjection {
  readonly status: RefundStatus;
}

export interface PublicPaymentInstructions {
  readonly payableAmountCents: number;
  readonly currency: Currency;
  readonly collectionCodePayload: string;
}

export interface OrderStateProjection {
  readonly checkout: CheckoutStateProjection;
  readonly payment: PaymentStateProjection;
  readonly refund: RefundStateProjection;
}

interface OrderSummaryProjection extends OrderStateProjection {
  readonly orderId: string;
  readonly merchantOrderNo: string;
  readonly requestedAmountCents: number;
  readonly payableAmountCents: number;
  readonly receivedAmountCents: number | null;
  readonly currency: Currency;
  readonly productName: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly version: number;
}

/** Authenticated order data, including the deterministically reconstructed checkout reference. */
export interface OrderProjection extends OrderSummaryProjection {
  readonly note: string | null;
  readonly returnUrl: string | null;
  readonly checkoutToken: string;
  readonly notification: {
    readonly notifyUrl: string | null;
  };
}

export interface AdminOrderCursor {
  readonly position?: ListPosition;
  readonly createdAt: number;
  readonly orderId: string;
}

export interface AdminOrderFilters {
  readonly apiClientId?: string;
  readonly apiClientIds?: readonly string[];
  readonly alipayAccountId?: string;
  readonly checkoutStatus: CheckoutStatus | null;
  readonly paymentStatus: PaymentStatus | null;
}

/** Administrator order data deliberately excludes checkout credentials and request digests. */
export interface AdminOrderSummaryProjection extends OrderSummaryProjection {
  readonly apiClientId: string;
  readonly alipayAccountId: string;
  readonly alipayAccountName: string | null;
  readonly providerAccountKey: string;
  readonly eligibleFrom: number;
}

export type OrderEventType =
  | "CREATED"
  | "CHECKOUT_CLOSED"
  | "CHECKOUT_EXPIRED"
  | "PAYMENT_CONFIRMED"
  | "PAYMENT_DISPUTED"
  | "REFUND_UPDATED";

export interface AdminOrderEventProjection {
  readonly eventId: string;
  readonly sequence: number;
  readonly eventType: OrderEventType;
  readonly occurredAt: number;
  readonly detailsJson: string;
}

export interface AdminOrderDetailProjection extends AdminOrderSummaryProjection {
  readonly checkoutAvailable: boolean;
  readonly origin: OrderOrigin;
  readonly note: string | null;
  readonly notification: {
    readonly notifyUrl: string | null;
  };
  readonly events: readonly AdminOrderEventProjection[];
}

export interface AdminOrderPageProjection {
  readonly orders: readonly AdminOrderSummaryProjection[];
  readonly nextCursor: AdminOrderCursor | null;
}

/** Public checkout data selected by a high-entropy token; it intentionally contains no token or internal IDs. */
export interface PublicCheckoutProjection extends OrderStateProjection {
  readonly display?: PublicCheckoutDisplay;
  readonly merchantOrderNo: string;
  readonly requestedAmountCents: number;
  readonly currency: Currency;
  readonly productName: string;
  readonly returnUrl: string | null;
  readonly paymentInstructions: PublicPaymentInstructions | null;
}

/**
 * Fingerprints the immutable order core after createOrderRequestSchema.
 * Notification target evidence has its own versioned fingerprint and is
 * checked alongside this value by the same idempotent creation transaction.
 */
export function fingerprintCreateOrderRequest(request: CreateOrderRequest, version: 1 | 2 = CREATE_ORDER_REQUEST_FINGERPRINT_VERSION): string {
  // EasyPay keeps its original request identity. Native v2 distinguishes omitted TTL
  // from explicit values independently of the site's current default.
  const description = ["present", request.product_name] as const;
  const canonicalRequest = [
    "perpay:create-order-request",
    version,
    ["idempotency_key", request.idempotency_key],
    ["merchant_order_no", request.merchant_order_no],
    ["amount_cents", request.amount_cents],
    ["description", description],
    ...(version === 2 ? [
      ["channel", request.channel ?? ALIPAY_CHANNEL],
      ["expires_in_seconds", request.expires_in_seconds ?? null],
      ["metadata", Object.keys(request.metadata ?? {}).sort().map(key => [key, request.metadata![key]])],
    ] : []),
  ] as const;

  return createHash("sha256").update(JSON.stringify(canonicalRequest), "utf8").digest("hex");
}

export function fingerprintOrderReturnUrl(returnUrl: string | null): string {
  return createHash("sha256")
    .update("perpay:order-return-url:v1\0", "utf8")
    .update(JSON.stringify([ORDER_RETURN_URL_FINGERPRINT_VERSION, returnUrl]), "utf8")
    .digest("hex");
}

export const ORDER_NOTE_FINGERPRINT_VERSION = 1;

export function fingerprintOrderNote(note: string | null): string {
  return createHash("sha256")
    .update(`perpay:order-note:v${ORDER_NOTE_FINGERPRINT_VERSION}\0`, "utf8")
    .update(note ?? "", "utf8")
    .digest("hex");
}
