import { parseStaticPng, type StaticPng } from "./checkout-image.ts";

export const CHECKOUT_LOGO_MAX_BYTES = 24 * 1024;
export const CHECKOUT_LOGO_MAX_BASE64_LENGTH = 32_768;
export const CHECKOUT_LOGO_MIN_DIMENSION = 16;
export const CHECKOUT_LOGO_MAX_DIMENSION = 256;
export const CHECKOUT_LOGO_VERSION_PATTERN = /^[0-9a-f]{12}$/;

const LOGO_LIMITS = {
  maxBytes: CHECKOUT_LOGO_MAX_BYTES,
  minWidth: CHECKOUT_LOGO_MIN_DIMENSION,
  minHeight: CHECKOUT_LOGO_MIN_DIMENSION,
  maxWidth: CHECKOUT_LOGO_MAX_DIMENSION,
  maxHeight: CHECKOUT_LOGO_MAX_DIMENSION,
};

export type ParsedCheckoutLogoPng = StaticPng;

export function parseCheckoutLogoBytes(bytes: Uint8Array): ParsedCheckoutLogoPng | null {
  return parseStaticPng(bytes, LOGO_LIMITS);
}

/** Logos use canonical raw Base64. No data: prefix, whitespace or missing padding. */
export function parseCheckoutLogoPngStructure(base64: string): ParsedCheckoutLogoPng | null {
  if (
    typeof base64 !== "string" ||
    base64.length === 0 ||
    base64.length > CHECKOUT_LOGO_MAX_BASE64_LENGTH ||
    base64.length % 4 !== 0
  ) {
    return null;
  }

  let binary: string;
  try {
    binary = atob(base64);
    // A round trip also rejects alternate spellings, whitespace, and stray pad bits.
    if (btoa(binary) !== base64) return null;
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return parseCheckoutLogoBytes(bytes);
}

export function decodeCheckoutLogoPng(base64: string): Uint8Array | null {
  return parseCheckoutLogoPngStructure(base64)?.bytes ?? null;
}

export function isValidCheckoutLogoPngBase64(value: unknown): value is string {
  return typeof value === "string" && decodeCheckoutLogoPng(value) !== null;
}

export function isCheckoutLogoVersion(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && CHECKOUT_LOGO_VERSION_PATTERN.test(value));
}

/**
 * Deterministic 12-hex-character cache-busting fingerprint usable in both Node and browser
 * without requiring node:crypto.
 */
export function checkoutLogoVersion(base64: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < base64.length; i += 1) {
    const code = base64.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= code ^ ((i + 1) & 0xff);
    h2 = Math.imul(h2, 0x01000193) >>> 0;
  }
  h1 = (h1 ^ (h1 >>> 16)) >>> 0;
  h1 = Math.imul(h1, 0x85ebca6b) >>> 0;
  h1 = (h1 ^ (h1 >>> 13)) >>> 0;
  h2 = (h2 ^ (h2 >>> 16)) >>> 0;
  h2 = Math.imul(h2, 0xc2b2ae35) >>> 0;
  h2 = (h2 ^ (h2 >>> 13)) >>> 0;
  return (
    h1.toString(16).padStart(8, "0") +
    (h2 >>> 16).toString(16).padStart(4, "0")
  );
}
