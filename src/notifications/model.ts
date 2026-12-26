import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  brotliDecompressSync,
  gunzipSync,
  inflateSync,
  zstdDecompressSync,
} from "node:zlib";

import { z } from "zod";

import { parseStrictJson } from "../http/strict-json.ts";
import { isValidWebhookDnsHostname } from "../infrastructure/network/public-address.ts";
import { MAX_NOTIFY_URL_BYTES } from "../orders/model.ts";

export const WEBHOOK_TARGET_FINGERPRINT_VERSION = 1;
export const WEBHOOK_DELIVERY_REQUEST_FINGERPRINT_VERSION = 1;
export const MAX_WEBHOOK_RESPONSE_BYTES = 16 * 1024;
export const MAX_WEBHOOK_REQUEST_BYTES = 128 * 1024;
export const MAX_WEBHOOK_REASON_CHARACTERS = 500;
export const MAX_WEBHOOK_BATCH_ITEMS = 50;

const uuidV4Pattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const fingerprintPattern = /^[0-9a-f]{64}$/;
const controlCharacterPattern = /\p{Cc}/u;

export type WebhookTargetFormat = "NATIVE_JSON_V2" | "EPAY_V1" | "EPAY_V2";
export type WebhookDeliveryStatus =
  | "PENDING"
  | "LEASED"
  | "RETRY_WAIT"
  | "ACKNOWLEDGED"
  | "DEAD_LETTER";
export type WebhookAttemptOutcome =
  | "STARTED"
  | "ACKNOWLEDGED"
  | "RETRYABLE_FAILURE"
  | "PERMANENT_FAILURE"
  | "OUTCOME_UNKNOWN";

export interface PreparedWebhookTarget {
  readonly format: WebhookTargetFormat;
  readonly url: string;
  readonly allowedOrigin: string;
  readonly urlFingerprint: string;
  readonly requestFingerprint: string;
  readonly requestFingerprintVersion: typeof WEBHOOK_TARGET_FINGERPRINT_VERSION;
}

export interface WebhookEvent {
  readonly eventId: string;
  readonly eventType: string;
  readonly orderId: string;
  readonly orderVersion: number;
  readonly payloadJson: string;
  readonly payloadFingerprint: string;
  readonly createdAt: number;
}

export interface WebhookDelivery {
  readonly deliveryId: string;
  readonly eventId: string;
  readonly targetId: string;
  readonly generation: number;
  readonly predecessorDeliveryId: string | null;
  readonly requestKey: string;
  readonly requestedByType: "SYSTEM" | "ADMIN";
  readonly requestedByActorId: string | null;
  readonly reason: string | null;
  readonly status: WebhookDeliveryStatus;
  readonly attemptCount: number;
  readonly nextAttemptAt: number;
  readonly leaseExpiresAt: number | null;
  readonly acknowledgedAt: number | null;
  readonly deadLetteredAt: number | null;
  readonly lastErrorCode: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface WebhookAttempt {
  readonly nativeVersion?: 1 | 2;
  readonly previousKeyId?: string | null;
  readonly protocol?: "native" | "epay_v1" | "epay_v2";
  readonly requestMethod?: "POST" | "GET";
  readonly requestUrl?: string | null;
  readonly requestFingerprint?: string | null;
  readonly attemptId: string;
  readonly deliveryId: string;
  readonly attemptNumber: number;
  /** Internal lease token; never expose it through an HTTP projection. */
  readonly leaseToken: string;
  readonly keyVersion: number;
  readonly keyId: string;
  readonly requestTimestamp: number;
  readonly requestBodyFingerprint: string;
  readonly outcome: WebhookAttemptOutcome;
  readonly resolvedAddressesFingerprint: string | null;
  readonly connectedAddress: string | null;
  readonly httpStatus: number | null;
  readonly responseBytes: number | null;
  readonly responseFingerprint: string | null;
  readonly ackCode: string | null;
  readonly errorCode: string | null;
  readonly startedAt: number;
  readonly finishedAt: number | null;
}

const webhookReasonSchema = z
  .string()
  .refine((value) => value === value.trim(), {
    message: "must not contain leading or trailing whitespace",
  })
  .refine((value) => Array.from(value).length >= 1, {
    message: "must contain at least one Unicode character",
  })
  .refine((value) => Array.from(value).length <= MAX_WEBHOOK_REASON_CHARACTERS, {
    message: `must contain at most ${MAX_WEBHOOK_REASON_CHARACTERS} Unicode characters`,
  })
  .refine((value) => !controlCharacterPattern.test(value), {
    message: "must not contain control characters",
  })
  .refine((value) => hasOnlyUnicodeScalarValues(value), {
    message: "must contain only valid Unicode characters",
  });

export const webhookReplayRequestSchema = z
  .object({
    redelivery_id: z.string().regex(uuidV4Pattern),
    reason: webhookReasonSchema,
  })
  .strict();

export type WebhookReplayRequest = z.infer<typeof webhookReplayRequestSchema>;

export const webhookRetryRequestSchema = z.object({}).strict();

export const webhookBatchRetryRequestSchema = z
  .object({
    delivery_ids: z.array(z.string().regex(uuidV4Pattern)).min(1).max(MAX_WEBHOOK_BATCH_ITEMS),
  })
  .strict();

export type WebhookBatchRetryRequest = z.infer<typeof webhookBatchRetryRequestSchema>;

export const webhookBatchRedeliverRequestSchema = z
  .object({
    operation_id: z.string().regex(uuidV4Pattern),
    reason: webhookReasonSchema,
    delivery_ids: z.array(z.string().regex(uuidV4Pattern)).min(1).max(MAX_WEBHOOK_BATCH_ITEMS),
  })
  .strict();

export type WebhookBatchRedeliverRequest = z.infer<typeof webhookBatchRedeliverRequestSchema>;

export interface WebhookBatchRetryItemResult {
  readonly deliveryId: string;
  readonly outcome: "started" | "queued" | "skipped";
  readonly delivery: WebhookDelivery | null;
  readonly code: string | null;
  readonly message: string | null;
}

export interface WebhookBatchRetryResult {
  readonly acceptedCount: number;
  readonly startedCount: number;
  readonly queuedCount: number;
  readonly skippedCount: number;
  readonly items: readonly WebhookBatchRetryItemResult[];
}

export interface WebhookBatchRedeliverItemResult {
  readonly sourceDeliveryId: string;
  readonly outcome: "created" | "replayed" | "skipped";
  readonly delivery: WebhookDelivery | null;
  readonly code: string | null;
  readonly message: string | null;
}

export interface WebhookBatchRedeliverResult {
  readonly operationId: string;
  readonly createdCount: number;
  readonly replayedCount: number;
  readonly skippedCount: number;
  readonly items: readonly WebhookBatchRedeliverItemResult[];
}

export function deriveBatchRedeliveryId(operationId: string, deliveryId: string): string {
  assertUuid(operationId, "webhook batch operation ID");
  assertUuid(deliveryId, "webhook delivery ID");
  const bytes = createHash("sha256")
    .update(`perpay:webhook-batch-redeliver:v1\0${operationId}\0${deliveryId}`, "utf8")
    .digest()
    .subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function isValidWebhookReason(value: string): boolean {
  const characters = Array.from(value).length;
  return value === value.trim() &&
    characters >= 1 &&
    characters <= MAX_WEBHOOK_REASON_CHARACTERS &&
    !controlCharacterPattern.test(value) &&
    hasOnlyUnicodeScalarValues(value);
}

export function prepareWebhookTarget(
  value: string,
  allowedOrigin: string,
  format: WebhookTargetFormat = "NATIVE_JSON_V2",
): PreparedWebhookTarget {
  if (!["NATIVE_JSON_V2", "EPAY_V1", "EPAY_V2"].includes(format)) {
    throw new WebhookTargetError("webhook_target_invalid");
  }
  if (
    value !== value.trim() ||
    Buffer.byteLength(value, "utf8") > MAX_NOTIFY_URL_BYTES ||
    controlCharacterPattern.test(value)
  ) {
    throw new WebhookTargetError("webhook_target_invalid");
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new WebhookTargetError("webhook_target_invalid");
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    value.includes("#") ||
    value.endsWith("?") ||
    url.hash !== "" ||
    !isValidWebhookDnsHostname(url.hostname) ||
    url.origin !== allowedOrigin ||
    /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(`${url.pathname}${url.search}`)
  ) {
    throw new WebhookTargetError("webhook_target_not_allowed");
  }
  const normalized = url.toString();
  if (Buffer.byteLength(normalized, "utf8") > MAX_NOTIFY_URL_BYTES) {
    throw new WebhookTargetError("webhook_target_invalid");
  }
  const urlFingerprint = fingerprintTuple([
    "perpay:webhook-target-url",
    WEBHOOK_TARGET_FINGERPRINT_VERSION,
    normalized,
  ]);
  const requestFingerprint = fingerprintTuple([
    "perpay:webhook-target-request",
    WEBHOOK_TARGET_FINGERPRINT_VERSION,
    // Preserve the published URL commitment across the wire protocol upgrade.
    format === "NATIVE_JSON_V2" ? "NATIVE_JSON_V1" : format,
    allowedOrigin,
    normalized,
  ]);
  return Object.freeze({
    format,
    url: normalized,
    allowedOrigin,
    urlFingerprint,
    requestFingerprint,
    requestFingerprintVersion: WEBHOOK_TARGET_FINGERPRINT_VERSION,
  });
}

export type WebhookTargetErrorCode =
  | "webhook_disabled"
  | "webhook_target_invalid"
  | "webhook_target_not_allowed";

export class WebhookTargetError extends Error {
  readonly code: WebhookTargetErrorCode;

  constructor(code: WebhookTargetErrorCode) {
    super(code);
    this.name = "WebhookTargetError";
    this.code = code;
  }
}

export function webhookSigningKeyFingerprint(secret: string): string {
  return createHash("sha256")
    .update("perpay:webhook-signing-key:v1\0", "utf8")
    .update(Buffer.from(secret.slice("pp_wh_".length), "base64url"))
    .digest("hex");
}

export interface WebhookDeliveryRequest {
  readonly eventId: string;
  readonly targetId: string;
  readonly generation: number;
  readonly predecessorDeliveryId: string | null;
  readonly requestedByType: "SYSTEM" | "ADMIN";
  readonly requestedByActorId: string | null;
  readonly reason: string | null;
}

export function webhookDeliveryRequestFingerprint(input: WebhookDeliveryRequest): string {
  return fingerprintTuple([
    "perpay:webhook-delivery-request",
    WEBHOOK_DELIVERY_REQUEST_FINGERPRINT_VERSION,
    input.eventId,
    input.targetId,
    input.generation,
    input.predecessorDeliveryId,
    input.requestedByType,
    input.requestedByActorId,
    input.reason,
  ]);
}

export function webhookBodyFingerprint(body: Uint8Array): string {
  return createHash("sha256").update(body).digest("hex");
}

export interface WebhookMaterial {
  readonly siteId: string;
  readonly timestamp: number;
  readonly deliveryId: string;
  readonly eventId: string;
  readonly attemptNumber: number;
  readonly body: Uint8Array;
}

export function webhookSignature(input: WebhookMaterial & { readonly secret: string }): string {
  if (!/^pp_wh_[A-Za-z0-9_-]{43}$/.test(input.secret)) throw new RangeError("invalid webhook secret");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/.test(input.siteId)) throw new RangeError("invalid webhook site");
  assertUuid(input.deliveryId, "webhook delivery ID");
  assertUuid(input.eventId, "webhook event ID");
  if (!Number.isSafeInteger(input.timestamp) || input.timestamp < 1 || input.timestamp > 999_999_999_999) {
    throw new RangeError("webhook signature timestamp is invalid");
  }
  if (!Number.isSafeInteger(input.attemptNumber) || input.attemptNumber < 1 || input.attemptNumber > 999_999_999) {
    throw new RangeError("webhook attempt number is invalid");
  }
  const material = ["perpay:webhook:v2", input.siteId, String(input.timestamp), input.deliveryId, input.eventId,
    String(input.attemptNumber), webhookBodyFingerprint(input.body)].join("\n");
  return "v2=" + createHmac("sha256", input.secret).update(material).digest("hex");
}

export function webhookHeaders(input: WebhookMaterial, active: string, previous?: string) {
  const signatures = [webhookSignature({ ...input, secret: active })];
  if (previous) signatures.push(webhookSignature({ ...input, secret: previous }));
  return {
    "x-perpay-webhook-site-id": input.siteId,
    "x-perpay-webhook-timestamp": String(input.timestamp),
    "x-perpay-webhook-delivery-id": input.deliveryId,
    "x-perpay-webhook-event-id": input.eventId,
    "x-perpay-webhook-attempt": String(input.attemptNumber),
    "x-perpay-webhook-signature": signatures.join(","),
  };
}

export function verifyWebhookSignature(
  input: WebhookMaterial & { readonly signature: string; readonly secrets: readonly string[] },
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!Number.isSafeInteger(nowSeconds) || Math.abs(nowSeconds - input.timestamp) > 300 ||
      !/^v2=[0-9a-f]{64}(, *v2=[0-9a-f]{64})?$/.test(input.signature) ||
      input.secrets.length < 1 || input.secrets.length > 2 || input.body.byteLength > MAX_WEBHOOK_REQUEST_BYTES) return false;
  const supplied = input.signature.split(/, */).map(value => Buffer.from(value));
  let verified = false;
  try {
    for (const secret of input.secrets) {
      const expected = Buffer.from(webhookSignature({ ...input, secret }));
      for (const actual of supplied) verified = timingSafeEqual(expected, actual) || verified;
    }
    return verified;
  } catch { return false; }
}

export function decodeWebhookResponseBody(
  body: Uint8Array,
  contentEncoding: string | null,
): { readonly ok: boolean; readonly body: Buffer } {
  if (contentEncoding === null) {
    return { ok: true, body: Buffer.from(body) };
  }
  const normalized = contentEncoding.trim().toLowerCase();
  if (normalized.length === 0 || normalized.includes(",")) {
    return { ok: false, body: Buffer.alloc(0) };
  }
  if (normalized === "identity") {
    return { ok: true, body: Buffer.from(body) };
  }
  try {
    switch (normalized) {
      case "gzip":
      case "x-gzip":
        return {
          ok: true,
          body: gunzipSync(body, { maxOutputLength: MAX_WEBHOOK_RESPONSE_BYTES }),
        };
      case "deflate":
        return {
          ok: true,
          body: inflateSync(body, { maxOutputLength: MAX_WEBHOOK_RESPONSE_BYTES }),
        };
      case "br":
        return {
          ok: true,
          body: brotliDecompressSync(body, { maxOutputLength: MAX_WEBHOOK_RESPONSE_BYTES }),
        };
      case "zstd":
        return {
          ok: true,
          body: zstdDecompressSync(body, { maxOutputLength: MAX_WEBHOOK_RESPONSE_BYTES }),
        };
      default:
        return { ok: false, body: Buffer.alloc(0) };
    }
  } catch {
    return { ok: false, body: Buffer.alloc(0) };
  }
}

// RFC 9110 §5.6.7 HTTP-date formats (IMF-fixdate, obsolete RFC 850, and asctime).
const IMF_FIXDATE_PATTERN =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\d{2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/;
const RFC850_DATE_PATTERN =
  /^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (\d{2})-(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-(\d{2}) (\d{2}):(\d{2}):(\d{2}) GMT$/;
const ASCTIME_DATE_PATTERN =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) ( \d|\d{2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/;

const HTTP_MONTH_INDEX: Readonly<Record<string, number>> = {
  Jan: 0,
  Feb: 1,
  Mar: 2,
  Apr: 3,
  May: 4,
  Jun: 5,
  Jul: 6,
  Aug: 7,
  Sep: 8,
  Oct: 9,
  Nov: 10,
  Dec: 11,
};

function parseHttpDateMilliseconds(value: string, now: number): number | null {
  let year: number;
  let monthName: string;
  let day: number;
  let hour: number;
  let minute: number;
  let second: number;

  const imf = IMF_FIXDATE_PATTERN.exec(value);
  if (imf) {
    day = Number(imf[1]);
    monthName = imf[2]!;
    year = Number(imf[3]);
    hour = Number(imf[4]);
    minute = Number(imf[5]);
    second = Number(imf[6]);
  } else {
    const rfc850 = RFC850_DATE_PATTERN.exec(value);
    if (rfc850) {
      day = Number(rfc850[1]);
      monthName = rfc850[2]!;
      const twoDigitYear = Number(rfc850[3]);
      const nowYear = new Date(now).getUTCFullYear();
      year = Math.floor(nowYear / 100) * 100 + twoDigitYear;
      if (year > nowYear + 50) {
        year -= 100;
      } else if (year + 100 <= nowYear + 50) {
        year += 100;
      }
      hour = Number(rfc850[4]);
      minute = Number(rfc850[5]);
      second = Number(rfc850[6]);
    } else {
      const asctime = ASCTIME_DATE_PATTERN.exec(value);
      if (!asctime) return null;
      monthName = asctime[1]!;
      day = Number(asctime[2]);
      hour = Number(asctime[3]);
      minute = Number(asctime[4]);
      second = Number(asctime[5]);
      year = Number(asctime[6]);
    }
  }

  const month = HTTP_MONTH_INDEX[monthName];
  if (
    month === undefined ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return null;
  }
  const timestamp = Date.UTC(year, month, day, hour, minute, second);
  if (!Number.isFinite(timestamp)) return null;
  const check = new Date(timestamp);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second
  ) {
    return null;
  }
  return timestamp;
}

export function parseRetryAfterMilliseconds(
  value: string | null | undefined,
  now: number,
  maximumMilliseconds: number,
): number | null {
  if (
    typeof value !== "string" ||
    !Number.isSafeInteger(now) ||
    !Number.isSafeInteger(maximumMilliseconds) ||
    maximumMilliseconds < 1
  ) {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (/^[0-9]+$/.test(trimmed)) {
    const normalized = trimmed.replace(/^0+/, "");
    if (normalized.length === 0) return null;
    if (normalized.length > 15) return maximumMilliseconds;
    const seconds = Number(normalized);
    if (!Number.isSafeInteger(seconds) || seconds <= 0) return null;
    const clampedSeconds = Math.min(seconds, Math.ceil(maximumMilliseconds / 1_000));
    return Math.min(maximumMilliseconds, Math.max(1_000, Math.floor(clampedSeconds * 1_000)));
  }
  const parsedDate = parseHttpDateMilliseconds(trimmed, now);
  if (parsedDate === null || parsedDate <= now) return null;
  return Math.min(maximumMilliseconds, Math.max(1_000, Math.floor(parsedDate - now)));
}

export interface WebhookAckResult {
  readonly acknowledged: boolean;
  readonly code: string;
}

const webhookAckSchema = z.object({ ack: z.literal(true) }).strict();

export function assessWebhookAck(input: {
  readonly status: number;
  readonly contentType: string | null;
  readonly contentEncoding: string | null;
  readonly body: Uint8Array;
  readonly eventId: string;
  readonly deliveryId: string;
}): WebhookAckResult {
  if (input.status !== 200) return { acknowledged: false, code: "http_status_not_ack" };
  if (!isJsonUtf8ContentType(input.contentType)) {
    return { acknowledged: false, code: "ack_content_type_invalid" };
  }
  const decoded = decodeWebhookResponseBody(input.body, input.contentEncoding);
  if (!decoded.ok) {
    return { acknowledged: false, code: "ack_content_encoding_invalid" };
  }
  let parsed: unknown;
  try {
    parsed = parseStrictJson(decoded.body);
  } catch {
    return { acknowledged: false, code: "ack_json_invalid" };
  }
  const ack = webhookAckSchema.safeParse(parsed);
  if (!ack.success) return { acknowledged: false, code: "ack_shape_invalid" };
  return { acknowledged: true, code: "acknowledged" };
}

export function webhookRetryDelayMilliseconds(input: {
  readonly deliveryId: string;
  readonly attemptNumber: number;
  readonly baseMilliseconds: number;
  readonly maximumMilliseconds: number;
}): number {
  assertUuid(input.deliveryId, "webhook delivery ID");
  for (const [name, value] of [
    ["attempt number", input.attemptNumber],
    ["retry base", input.baseMilliseconds],
    ["retry maximum", input.maximumMilliseconds],
  ] as const) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new RangeError(`webhook ${name} is invalid`);
    }
  }
  if (input.maximumMilliseconds < input.baseMilliseconds) {
    throw new RangeError("webhook retry maximum is below its base");
  }
  const exponent = Math.min(input.attemptNumber - 1, 30);
  const unjittered = Math.min(
    input.maximumMilliseconds,
    input.baseMilliseconds * 2 ** exponent,
  );
  const entropy = createHash("sha256")
    .update(`${input.deliveryId}\0${input.attemptNumber}`, "ascii")
    .digest()
    .readUInt32BE(0) / 0xffffffff;
  const jittered = Math.floor(unjittered * (0.8 + entropy * 0.4));
  return Math.max(1, Math.min(input.maximumMilliseconds, jittered));
}

export function isCanonicalFingerprint(value: string): boolean {
  return fingerprintPattern.test(value);
}

const httpTokenPattern = /^[!#$%&'*+\-.^_`|~0-9a-z]+$/;

function isJsonUtf8ContentType(value: string | null): boolean {
  if (value === null) return false;
  const rawParts = value.split(";");
  const mediaType = rawParts[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") return false;
  let seenCharset = false;
  for (let index = 1; index < rawParts.length; index += 1) {
    const segment = rawParts[index]?.trim() ?? "";
    if (segment.length === 0) continue;
    const eqIndex = segment.indexOf("=");
    if (eqIndex <= 0) return false;
    const paramName = segment.slice(0, eqIndex).trim().toLowerCase();
    if (!httpTokenPattern.test(paramName)) return false;
    let paramValue = segment.slice(eqIndex + 1).trim();
    if (paramValue.startsWith("\"")) {
      if (!paramValue.endsWith("\"") || paramValue.length < 2) return false;
      const inner = paramValue.slice(1, -1);
      if (inner.includes("\"") || inner.includes("\\")) return false;
      paramValue = inner;
    } else if (paramValue.length === 0 || /\s/.test(paramValue)) {
      return false;
    }
    if (paramName === "charset") {
      if (seenCharset) return false;
      seenCharset = true;
      if (paramValue.toLowerCase() !== "utf-8") return false;
    }
  }
  return true;
}

function fingerprintTuple(value: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}

function assertUuid(value: string, label: string): void {
  if (!uuidV4Pattern.test(value)) throw new RangeError(`${label} is invalid`);
}

function hasOnlyUnicodeScalarValues(value: string): boolean {
  return value.isWellFormed();
}
