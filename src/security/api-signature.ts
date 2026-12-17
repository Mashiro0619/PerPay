// SPDX-License-Identifier: MIT
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";

export const DEFAULT_API_SIGNATURE_MAX_SKEW_SECONDS = 300;
export const API_NONCE_PATTERN = /^[A-Za-z0-9._-]{16,64}$/;
const KEY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export class ApiSignatureError extends Error {
  readonly code: string;
  constructor(code: string) {
    super("Invalid signed API request");
    this.name = "ApiSignatureError";
    this.code = code;
  }
}

export interface ApiRequestAuthentication {
  readonly clientId: string;
  readonly keyId: string;
  readonly timestamp: string;
  readonly nonce: string;
  readonly signature: string;
}

interface RequestBytes {
  readonly method: string;
  readonly target: string;
  readonly body: Uint8Array;
  readonly secret: string;
}

export type ApiRequestToSign = RequestBytes & Omit<ApiRequestAuthentication, "signature">;
export interface ApiRequestToVerify extends RequestBytes {
  readonly authentication: ApiRequestAuthentication;
  readonly now?: Date;
  readonly maxClockSkewSeconds?: number;
}

export function createApiRequestNonce(): string {
  return randomUUID();
}

/** Each fingerprint belongs to a distinct random key. Domain separation keeps the stored fingerprint private. */
export function apiKeyId(fingerprint: string): string {
  const bytes = createHash("sha256").update("perpay:api:key-id:v2\0" + fingerprint).digest();
  bytes[6] = (bytes[6]! & 15) | 64;
  bytes[8] = (bytes[8]! & 63) | 128;
  const id = bytes.toString("hex");
  return [id.slice(0, 8), id.slice(8, 12), id.slice(12, 16), id.slice(16, 20), id.slice(20, 32)].join("-");
}

function validateIdentity(auth: Omit<ApiRequestAuthentication, "signature">): void {
  if (typeof auth.clientId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/.test(auth.clientId)) {
    throw new ApiSignatureError("INVALID_CLIENT_ID");
  }
  if (!KEY_ID.test(auth.keyId)) throw new ApiSignatureError("INVALID_KEY_ID");
  if (typeof auth.timestamp !== "string" || !/^[1-9][0-9]{0,11}$/.test(auth.timestamp)) {
    throw new ApiSignatureError("INVALID_TIMESTAMP");
  }
  if (typeof auth.nonce !== "string" || !API_NONCE_PATTERN.test(auth.nonce)) throw new ApiSignatureError("INVALID_NONCE");
}

export function validateApiHeaderFormat(auth: ApiRequestAuthentication): void {
  validateIdentity(auth);
  if (!/^v2=[0-9a-f]{64}$/.test(auth.signature)) throw new ApiSignatureError("INVALID_SIGNATURE");
}

export function validateApiAuthenticationFormat(
  auth: ApiRequestAuthentication,
  now = new Date(),
  maxSkewSeconds = DEFAULT_API_SIGNATURE_MAX_SKEW_SECONDS,
): void {
  validateApiHeaderFormat(auth);
  validateTimestamp(auth, now, maxSkewSeconds);
}

function validateTimestamp(auth: ApiRequestAuthentication, now = new Date(),
  maxSkewSeconds = DEFAULT_API_SIGNATURE_MAX_SKEW_SECONDS): void {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime()) || !Number.isInteger(maxSkewSeconds) ||
    maxSkewSeconds < 0 || maxSkewSeconds > DEFAULT_API_SIGNATURE_MAX_SKEW_SECONDS) {
    throw new ApiSignatureError("INVALID_VERIFICATION_CLOCK");
  }
  if (Math.abs(Math.floor(now.getTime() / 1000) - Number(auth.timestamp)) > maxSkewSeconds) {
    throw new ApiSignatureError("TIMESTAMP_OUT_OF_RANGE");
  }
}

/** Sign the actual origin-form bytes, preserving query order and percent-escape spelling. */
export function validateApiRequestTarget(target: string): void {
  if (typeof target !== "string" || target.length > 8192 || !/^\/(?!\/)[\x21-\x7e]*$/.test(target) ||
      /[\\#]|%(?![a-fA-F0-9]{2})/.test(target) || target.endsWith("?")) {
    throw new ApiSignatureError("INVALID_TARGET");
  }
  const path = target.split("?", 1)[0]!;
  if (path.split("/").some((part) => /^(?:\.|%2e){1,2}$/i.test(part)) ||
      /%(?:2f|5c|00|0a|0d)/i.test(path)) throw new ApiSignatureError("INVALID_TARGET");
}

function signature(input: RequestBytes, auth: Omit<ApiRequestAuthentication, "signature">): string {
  if (!/^pp_api_[A-Za-z0-9_-]{43}$/.test(input.secret)) throw new ApiSignatureError("INVALID_SECRET");
  if (typeof input.method !== "string" || !/^[A-Za-z]+$/.test(input.method)) throw new ApiSignatureError("INVALID_METHOD");
  if (!(input.body instanceof Uint8Array)) throw new ApiSignatureError("INVALID_BODY");
  validateApiRequestTarget(input.target);
  const bodyHash = createHash("sha256").update(input.body).digest("hex");
  const material = ["perpay:api:v2", auth.clientId, auth.keyId, auth.timestamp, auth.nonce,
    input.method.toUpperCase(), input.target, bodyHash].join("\n");
  return "v2=" + createHmac("sha256", input.secret).update(material).digest("hex");
}

export function signApiRequest(input: ApiRequestToSign): ApiRequestAuthentication {
  validateIdentity(input);
  const { clientId, keyId, timestamp, nonce } = input;
  return { clientId, keyId, timestamp, nonce, signature: signature(input, input) };
}

export function verifyApiRequestSignature(input: ApiRequestToVerify) {
  const auth = input.authentication;
  validateApiHeaderFormat(auth);
  if (!timingSafeEqual(Buffer.from(auth.signature), Buffer.from(signature(input, auth)))) {
    throw new ApiSignatureError("INVALID_SIGNATURE");
  }
  validateTimestamp(auth, input.now, input.maxClockSkewSeconds);
  return { clientId: auth.clientId, keyId: auth.keyId, timestamp: Number(auth.timestamp), nonce: auth.nonce };
}
