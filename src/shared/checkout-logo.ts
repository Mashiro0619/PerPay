import { imageVersion, parseStaticPng, type StaticPng } from "./checkout-image.ts";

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
  return parseStaticPng(bytes, LOGO_LIMITS);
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

export function checkoutLogoVersion(base64: string): string {
  return imageVersion(base64);
}
