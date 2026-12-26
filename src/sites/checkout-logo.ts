import { hasValidPngScanlines } from "../infrastructure/png-scanlines.ts";
import { parseCheckoutLogoPngStructure } from "../shared/checkout-logo.ts";

export function decodeVerifiedCheckoutLogoPng(base64: string): Uint8Array | null {
  const parsed = parseCheckoutLogoPngStructure(base64);
  if (!parsed || !hasValidPngScanlines(parsed.width, parsed.height, parsed)) return null;
  return parsed.bytes;
}

export function isVerifiedCheckoutLogoPngBase64(value: unknown): value is string {
  return typeof value === "string" && decodeVerifiedCheckoutLogoPng(value) !== null;
}
