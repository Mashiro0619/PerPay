export const CHECKOUT_ASSET_KINDS = ["banner", "background", "support_qr"] as const;
export type CheckoutAssetKind = (typeof CHECKOUT_ASSET_KINDS)[number];

export const CHECKOUT_ASSET_OWNER_TYPES = ["site", "theme", "defaults"] as const;
export type CheckoutAssetOwnerType = (typeof CHECKOUT_ASSET_OWNER_TYPES)[number];

export type CheckoutAssetMimeType = "image/png" | "image/webp";

export interface CheckoutAssetRule {
  readonly kind: CheckoutAssetKind;
  readonly label: string;
  readonly maxBytes: number;
  readonly minWidth: number;
  readonly maxWidth: number;
  readonly minHeight: number;
  readonly maxHeight: number;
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
      label: "客服联系二维码",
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
  readonly pngMeta?: {
    readonly bitDepth: number;
    readonly colorType: number;
    readonly interlace: 0 | 1;
    readonly idatBytes: Uint8Array;
  };
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const ALLOWED_PNG_CHUNKS = new Set([
  "IHDR",
  "PLTE",
  "IDAT",
  "IEND",
  "tRNS",
  "gAMA",
  "cHRM",
  "sRGB",
  "pHYs",
  "bKGD",
  "sBIT",
]);
const BEFORE_PLTE_AND_IDAT_CHUNKS = new Set(["gAMA", "cHRM", "sRGB", "sBIT"]);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let bit = 0; bit < 8; bit += 1) {
      c = (c & 1) !== 0 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32Slice(bytes: Uint8Array, start: number, end: number): number {
  let crc = 0xffffffff;
  for (let i = start; i < end; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  );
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

function readFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset]!,
    bytes[offset + 1]!,
    bytes[offset + 2]!,
    bytes[offset + 3]!,
  );
}

function isValidPngBitDepth(colorType: number, bitDepth: number): boolean {
  switch (colorType) {
    case 0:
      return bitDepth === 1 || bitDepth === 2 || bitDepth === 4 || bitDepth === 8 || bitDepth === 16;
    case 2:
    case 4:
    case 6:
      return bitDepth === 8 || bitDepth === 16;
    case 3:
      return bitDepth === 1 || bitDepth === 2 || bitDepth === 4 || bitDepth === 8;
    default:
      return false;
  }
}

function parseStaticPngBytes(
  bytes: Uint8Array,
  rule: CheckoutAssetRule,
): ParsedCheckoutAssetImage | null {
  if (bytes.byteLength < 58 || bytes.byteLength > rule.maxBytes) return null;
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return null;
  }

  const ihdrLength = readUint32BE(bytes, 8);
  if (ihdrLength !== 13 || readFourCC(bytes, 12) !== "IHDR") return null;

  const width = readUint32BE(bytes, 16);
  const height = readUint32BE(bytes, 20);
  const bitDepth = bytes[24]!;
  const colorType = bytes[25]!;
  const compression = bytes[26]!;
  const filter = bytes[27]!;
  const interlace = bytes[28]!;

  if (
    width < rule.minWidth ||
    width > rule.maxWidth ||
    height < rule.minHeight ||
    height > rule.maxHeight ||
    !isValidPngBitDepth(colorType, bitDepth) ||
    compression !== 0 ||
    filter !== 0 ||
    (interlace !== 0 && interlace !== 1)
  ) {
    return null;
  }

  let offset = 8;
  let idatTotalBytes = 0;
  let sawIdat = false;
  let endedIdat = false;
  let sawPlte = false;
  let plteEntries = 0;
  let sawIend = false;
  const seenSingletons = new Set<string>();
  const idatSlices: Array<{ readonly start: number; readonly end: number }> = [];

  while (offset + 12 <= bytes.byteLength) {
    const chunkLength = readUint32BE(bytes, offset);
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkLength;
    const nextOffset = dataEnd + 4;
    if (nextOffset > bytes.byteLength) return null;

    const chunkType = readFourCC(bytes, offset + 4);
    if (!ALLOWED_PNG_CHUNKS.has(chunkType)) return null;
    if (chunkType === "IHDR" && offset !== 8) return null;

    const expectedCrc = readUint32BE(bytes, dataEnd);
    if (crc32Slice(bytes, offset + 4, dataEnd) !== expectedCrc) return null;

    if (chunkType !== "IDAT" && chunkType !== "IEND" && sawIdat) {
      endedIdat = true;
    }

    if (chunkType === "PLTE") {
      if (
        colorType === 0 ||
        colorType === 4 ||
        sawPlte ||
        sawIdat ||
        chunkLength === 0 ||
        chunkLength % 3 !== 0 ||
        chunkLength > 768
      ) {
        return null;
      }
      plteEntries = chunkLength / 3;
      if (colorType === 3 && plteEntries > (1 << bitDepth)) return null;
      sawPlte = true;
    } else if (chunkType === "IDAT") {
      if (endedIdat) return null;
      sawIdat = true;
      idatTotalBytes += chunkLength;
      if (chunkLength > 0) {
        idatSlices.push({ start: dataStart, end: dataEnd });
      }
    } else if (chunkType === "IEND") {
      if (chunkLength !== 0 || nextOffset !== bytes.byteLength) return null;
      sawIend = true;
      break;
    } else if (chunkType !== "IHDR") {
      if (seenSingletons.has(chunkType)) return null;
      seenSingletons.add(chunkType);
      if (BEFORE_PLTE_AND_IDAT_CHUNKS.has(chunkType)) {
        if (sawPlte || sawIdat) return null;
      } else if (chunkType === "pHYs") {
        if (sawIdat || chunkLength !== 9) return null;
      } else if (chunkType === "tRNS") {
        if (sawIdat || colorType === 4 || colorType === 6) return null;
        if (colorType === 0 && chunkLength !== 2) return null;
        if (colorType === 2 && chunkLength !== 6) return null;
        if (colorType === 3 && (!sawPlte || chunkLength === 0 || chunkLength > plteEntries)) {
          return null;
        }
      } else if (chunkType === "bKGD") {
        if (sawIdat) return null;
        if (colorType === 3 && (!sawPlte || chunkLength !== 1)) return null;
        if ((colorType === 0 || colorType === 4) && chunkLength !== 2) return null;
        if ((colorType === 2 || colorType === 6) && chunkLength !== 6) return null;
      }
    }
    offset = nextOffset;
  }

  if (idatTotalBytes === 0 || !sawIend) return null;
  if (colorType === 3 && !sawPlte) return null;

  const idatBytes = new Uint8Array(idatTotalBytes);
  let idatOffset = 0;
  for (const slice of idatSlices) {
    idatBytes.set(bytes.subarray(slice.start, slice.end), idatOffset);
    idatOffset += slice.end - slice.start;
  }

  return {
    mimeType: "image/png",
    bytes,
    width,
    height,
    pngMeta: {
      bitDepth,
      colorType,
      interlace: interlace as 0 | 1,
      idatBytes,
    },
  };
}

const ALLOWED_WEBP_EXTENDED_CHUNKS = new Set(["VP8X", "ICCP", "ALPH", "VP8 ", "VP8L"]);

/**
 * Strict static WebP container parser: validates RIFF/WEBP size, rejects animated
 * WebP (VP8X animation flag, ANIM, ANMF) and metadata chunks (EXIF, XMP), and enforces
 * exact static VP8 / VP8L / VP8X image frame dimensions.
 */
function parseStaticWebpBytes(
  bytes: Uint8Array,
  rule: CheckoutAssetRule,
): ParsedCheckoutAssetImage | null {
  if (bytes.byteLength < 20 || bytes.byteLength > rule.maxBytes) return null;
  if (readFourCC(bytes, 0) !== "RIFF" || readFourCC(bytes, 8) !== "WEBP") {
    return null;
  }
  const riffSize = readUint32LE(bytes, 4);
  if (riffSize + 8 !== bytes.byteLength) return null;

  const firstChunk = readFourCC(bytes, 12);
  let width = 0;
  let height = 0;

  if (firstChunk === "VP8 ") {
    const chunkSize = readUint32LE(bytes, 16);
    const paddedEnd = 20 + chunkSize + (chunkSize & 1);
    if (chunkSize < 10 || paddedEnd !== bytes.byteLength) return null;
    // Keyframe check (bit 0 of frame tag == 0) + VP8 start code 0x9d 0x01 0x2a
    if ((bytes[20]! & 1) !== 0) return null;
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
    width = (bytes[26]! | (bytes[27]! << 8)) & 0x3fff;
    height = (bytes[28]! | (bytes[29]! << 8)) & 0x3fff;
  } else if (firstChunk === "VP8L") {
    const chunkSize = readUint32LE(bytes, 16);
    const paddedEnd = 20 + chunkSize + (chunkSize & 1);
    if (chunkSize < 5 || paddedEnd !== bytes.byteLength) return null;
    if (bytes[20] !== 0x2f) return null;
    const bits = readUint32LE(bytes, 21);
    width = (bits & 0x3fff) + 1;
    height = ((bits >>> 14) & 0x3fff) + 1;
  } else if (firstChunk === "VP8X") {
    const vp8xSize = readUint32LE(bytes, 16);
    if (vp8xSize !== 10 || bytes.byteLength < 30) return null;
    const flags = bytes[20]!;
    // Allow ONLY ICCP (0x20) and ALPH (0x10); reject animation (0x02), XMP (0x04), EXIF (0x08), and all reserved bits.
    if ((flags & ~0x30) !== 0) {
      return null;
    }
    if (bytes[21] !== 0 || bytes[22] !== 0 || bytes[23] !== 0) {
      return null;
    }
    width = readUint24LE(bytes, 24) + 1;
    height = readUint24LE(bytes, 27) + 1;

    let offset = 30;
    let sawImageData = false;
    let sawIccp = false;
    let sawAlph = false;
    while (offset + 8 <= bytes.byteLength) {
      const chunkId = readFourCC(bytes, offset);
      const chunkSize = readUint32LE(bytes, offset + 4);
      const paddedSize = chunkSize + (chunkSize & 1);
      const nextOffset = offset + 8 + paddedSize;
      if (nextOffset > bytes.byteLength) return null;
      if (!ALLOWED_WEBP_EXTENDED_CHUNKS.has(chunkId)) return null;
      if (chunkId === "VP8X") return null;
      if (chunkId === "ICCP") {
        if (sawIccp) return null;
        sawIccp = true;
      } else if (chunkId === "ALPH") {
        if (sawAlph) return null;
        sawAlph = true;
      } else if (chunkId === "VP8 " || chunkId === "VP8L") {
        if (sawImageData || chunkSize < 5) return null;
        let frameWidth = 0;
        let frameHeight = 0;
        if (chunkId === "VP8 ") {
          if (chunkSize < 10 || (bytes[offset + 8]! & 1) !== 0) return null;
          if (
            bytes[offset + 11] !== 0x9d ||
            bytes[offset + 12] !== 0x01 ||
            bytes[offset + 13] !== 0x2a
          ) {
            return null;
          }
          frameWidth = (bytes[offset + 14]! | (bytes[offset + 15]! << 8)) & 0x3fff;
          frameHeight = (bytes[offset + 16]! | (bytes[offset + 17]! << 8)) & 0x3fff;
        } else {
          if (bytes[offset + 8] !== 0x2f) return null;
          const bits = readUint32LE(bytes, offset + 9);
          frameWidth = (bits & 0x3fff) + 1;
          frameHeight = ((bits >>> 14) & 0x3fff) + 1;
        }
        // Reject VP8X/frame dimension mismatches (decompression bomb defense).
        if (frameWidth !== width || frameHeight !== height) {
          return null;
        }
        sawImageData = true;
      }
      offset = nextOffset;
    }
    if (!sawImageData || offset !== bytes.byteLength) return null;
  } else {
    return null;
  }

  if (
    width < rule.minWidth ||
    width > rule.maxWidth ||
    height < rule.minHeight ||
    height > rule.maxHeight
  ) {
    return null;
  }

  return {
    mimeType: "image/webp",
    bytes,
    width,
    height,
  };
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
    return parseStaticPngBytes(bytes, rule);
  }
  if (bytes[0] === 0x52 && bytes[1] === 0x49) {
    return parseStaticWebpBytes(bytes, rule);
  }
  return null;
}

/**
 * Deterministic 12-hex-character fingerprint for binary assets usable in both Node and browser.
 */
export function checkoutAssetVersionFromBytes(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    const code = bytes[i]!;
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
