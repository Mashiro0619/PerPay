import {
  fitsImageSize,
  imageVersion,
  parseStaticPng,
  readFourCC,
  type ImageLimits,
  type PngData,
} from "./checkout-image.ts";

export const CHECKOUT_ASSET_KINDS = ["banner", "background", "support_qr"] as const;
export type CheckoutAssetKind = (typeof CHECKOUT_ASSET_KINDS)[number];

export const CHECKOUT_ASSET_OWNER_TYPES = ["site", "theme", "defaults"] as const;
export type CheckoutAssetOwnerType = (typeof CHECKOUT_ASSET_OWNER_TYPES)[number];

export type CheckoutAssetMimeType = "image/png" | "image/webp";

export interface CheckoutAssetRule extends ImageLimits {
  readonly kind: CheckoutAssetKind;
  readonly label: string;
  readonly recommendedWidth: number;
  readonly recommendedHeight: number;
}

export const CHECKOUT_ASSET_RULES: Readonly<Record<CheckoutAssetKind, CheckoutAssetRule>> =
  Object.freeze({
    banner: {
      kind: "banner",
      label: "顶部横幅图",
      maxBytes: 256 * 1024,
      minWidth: 320,
      maxWidth: 1600,
      minHeight: 80,
      maxHeight: 640,
      recommendedWidth: 1200,
      recommendedHeight: 280,
    },
    background: {
      kind: "background",
      label: "页面背景图",
      maxBytes: 256 * 1024,
      minWidth: 320,
      maxWidth: 1600,
      minHeight: 320,
      maxHeight: 1200,
      recommendedWidth: 1440,
      recommendedHeight: 900,
    },
    support_qr: {
      kind: "support_qr",
      label: "客服二维码",
      maxBytes: 64 * 1024,
      minWidth: 64,
      maxWidth: 512,
      minHeight: 64,
      maxHeight: 512,
      recommendedWidth: 280,
      recommendedHeight: 280,
    },
  });

export const CHECKOUT_ASSET_VERSION_PATTERN = /^[0-9a-f]{12}$/;

export function isCheckoutAssetKind(value: unknown): value is CheckoutAssetKind {
  return (
    typeof value === "string" &&
    (CHECKOUT_ASSET_KINDS as readonly string[]).includes(value)
  );
}

export function isCheckoutAssetOwnerType(
  value: unknown,
): value is CheckoutAssetOwnerType {
  return (
    typeof value === "string" &&
    (CHECKOUT_ASSET_OWNER_TYPES as readonly string[]).includes(value)
  );
}

export function isCheckoutAssetVersion(value: unknown): value is string | null {
  return (
    value === null ||
    (typeof value === "string" && CHECKOUT_ASSET_VERSION_PATTERN.test(value))
  );
}

export interface CheckoutAssetVersions {
  readonly banner_version: string | null;
  readonly background_version: string | null;
  readonly support_qr_version: string | null;
}

export const EMPTY_CHECKOUT_ASSET_VERSIONS: CheckoutAssetVersions = Object.freeze({
  banner_version: null,
  background_version: null,
  support_qr_version: null,
});

export interface ParsedCheckoutAssetImage {
  readonly mimeType: CheckoutAssetMimeType;
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly pngMeta?: PngData;
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 3]! << 24)) >>>
    0
  );
}

function readUint24LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16);
}

// The same frame headers occur both directly in RIFF and inside a VP8X container.
function frameDimensions(bytes: Uint8Array, type: string, start: number, size: number) {
  if (type === "VP8L") {
    if (size < 5 || bytes[start] !== 0x2f) return null;
    const bits = readUint32LE(bytes, start + 1);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (type !== "VP8 " || size < 10 || (bytes[start]! & 1) !== 0) return null;
  if (bytes[start + 3] !== 0x9d || bytes[start + 4] !== 0x01 || bytes[start + 5] !== 0x2a) return null;
  return {
    width: (bytes[start + 6]! | (bytes[start + 7]! << 8)) & 0x3fff,
    height: (bytes[start + 8]! | (bytes[start + 9]! << 8)) & 0x3fff,
  };
}

function parseStaticWebpBytes(bytes: Uint8Array, rule: CheckoutAssetRule): ParsedCheckoutAssetImage | null {
  if (readFourCC(bytes, 0) !== "RIFF" || readFourCC(bytes, 8) !== "WEBP") return null;
  if (readUint32LE(bytes, 4) + 8 !== bytes.length) return null;

  const first = readFourCC(bytes, 12);
  const firstSize = readUint32LE(bytes, 16);
  if (first !== "VP8X") {
    if (20 + firstSize + (firstSize & 1) !== bytes.length) return null;
    const frame = frameDimensions(bytes, first, 20, firstSize);
    if (!frame || !fitsImageSize(frame.width, frame.height, rule)) return null;
    return { mimeType: "image/webp", bytes, ...frame };
  }

  // Only ICCP and ALPH flags are allowed on an extended, static WebP.
  if (firstSize !== 10 || bytes.length < 30 || (bytes[20]! & ~0x30) !== 0) return null;
  if (bytes[21] !== 0 || bytes[22] !== 0 || bytes[23] !== 0) return null;
  const width = readUint24LE(bytes, 24) + 1;
  const height = readUint24LE(bytes, 27) + 1;
  if (!fitsImageSize(width, height, rule)) return null;

  const seen = new Set<string>();
  let offset = 30;
  let hasFrame = false;
  while (offset + 8 <= bytes.length) {
    const type = readFourCC(bytes, offset);
    const size = readUint32LE(bytes, offset + 4);
    const next = offset + 8 + size + (size & 1);
    if (next > bytes.length) return null;
    if (type === "ICCP" || type === "ALPH") {
      if (seen.has(type)) return null;
      seen.add(type);
    } else {
      const frame = frameDimensions(bytes, type, offset + 8, size);
      if (hasFrame || !frame || frame.width !== width || frame.height !== height) return null;
      hasFrame = true;
    }
    offset = next;
  }
  if (!hasFrame || offset !== bytes.length) return null;
  return { mimeType: "image/webp", bytes, width, height };
}

/**
 * Parse and validate static PNG or static WebP bytes against a checkout asset kind's
 * size and dimension rules. Shared by client and server (server adds zlib inflate check for PNG).
 */
export function parseCheckoutAssetBytes(
  bytes: Uint8Array,
  kind: CheckoutAssetKind,
): ParsedCheckoutAssetImage | null {
  const rule = CHECKOUT_ASSET_RULES[kind];
  if (bytes.byteLength < 20 || bytes.byteLength > rule.maxBytes) return null;
  if (bytes[0] === 0x89 && bytes[1] === 0x50) {
    const parsed = parseStaticPng(bytes, rule);
    if (!parsed) return null;
    const { width, height, bitDepth, colorType, interlace, idatBytes } = parsed;
    return {
      mimeType: "image/png",
      bytes,
      width,
      height,
      pngMeta: { bitDepth, colorType, interlace, idatBytes },
    };
  }
  if (bytes[0] === 0x52 && bytes[1] === 0x49) {
    return parseStaticWebpBytes(bytes, rule);
  }
  return null;
}

export function checkoutAssetVersionFromBytes(bytes: Uint8Array): string {
  return imageVersion(bytes);
}
