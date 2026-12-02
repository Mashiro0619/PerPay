export const CHECKOUT_LOGO_MAX_BYTES = 24 * 1024;
export const CHECKOUT_LOGO_MAX_BASE64_LENGTH = 32_768;
export const CHECKOUT_LOGO_MIN_DIMENSION = 16;
export const CHECKOUT_LOGO_MAX_DIMENSION = 256;
export const CHECKOUT_LOGO_VERSION_PATTERN = /^[0-9a-f]{12}$/;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const CANONICAL_BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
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

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  );
}

/**
 * Validate and decode a strict static raster PNG stored as raw Base64 (no data: prefix).
 * Enforces canonical Base64, PNG magic bytes, strict IHDR invariants (16..256), per-chunk
 * CRC-32, safe static chunk allowlist, non-empty IDAT, clean IEND termination, and <= 24 KB.
 */
export function decodeCheckoutLogoPng(base64: string): Uint8Array | null {
  if (
    typeof base64 !== "string" ||
    base64.length === 0 ||
    base64.length > CHECKOUT_LOGO_MAX_BASE64_LENGTH ||
    base64.length % 4 !== 0 ||
    !CANONICAL_BASE64_PATTERN.test(base64)
  ) {
    return null;
  }

  let binary: string;
  try {
    binary = atob(base64);
    if (btoa(binary) !== base64) return null;
  } catch {
    return null;
  }

  // Minimum valid PNG: 8 sig + 25 IHDR + 13 IDAT(>=1 byte) + 12 IEND = 58 bytes.
  if (binary.length < 58 || binary.length > CHECKOUT_LOGO_MAX_BYTES) {
    return null;
  }

  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }

  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return null;
  }

  // First chunk MUST be IHDR with length 13.
  const ihdrLength = readUint32BE(bytes, 8);
  if (
    ihdrLength !== 13 ||
    bytes[12] !== 0x49 ||
    bytes[13] !== 0x48 ||
    bytes[14] !== 0x44 ||
    bytes[15] !== 0x52
  ) {
    return null;
  }

  const width = readUint32BE(bytes, 16);
  const height = readUint32BE(bytes, 20);
  const bitDepth = bytes[24]!;
  const colorType = bytes[25]!;
  const compression = bytes[26]!;
  const filter = bytes[27]!;
  const interlace = bytes[28]!;
  if (
    width < CHECKOUT_LOGO_MIN_DIMENSION ||
    width > CHECKOUT_LOGO_MAX_DIMENSION ||
    height < CHECKOUT_LOGO_MIN_DIMENSION ||
    height > CHECKOUT_LOGO_MAX_DIMENSION ||
    !isValidPngBitDepth(colorType, bitDepth) ||
    compression !== 0 ||
    filter !== 0 ||
    (interlace !== 0 && interlace !== 1)
  ) {
    return null;
  }

  // Walk chunks strictly until IEND, verifying CRC-32 and static raster chunk allowlist.
  let offset = 8;
  let idatTotalBytes = 0;
  let sawPlte = false;
  let sawIend = false;
  while (offset + 12 <= bytes.length) {
    const chunkLength = readUint32BE(bytes, offset);
    const dataEnd = offset + 8 + chunkLength;
    const nextOffset = dataEnd + 4;
    if (nextOffset > bytes.length) return null;

    const chunkType = String.fromCharCode(
      bytes[offset + 4]!,
      bytes[offset + 5]!,
      bytes[offset + 6]!,
      bytes[offset + 7]!,
    );
    if (!ALLOWED_PNG_CHUNKS.has(chunkType)) return null;
    if (chunkType === "IHDR" && offset !== 8) return null;

    const expectedCrc = readUint32BE(bytes, dataEnd);
    if (crc32Slice(bytes, offset + 4, dataEnd) !== expectedCrc) return null;

    if (chunkType === "PLTE") {
      if (sawPlte || idatTotalBytes > 0 || chunkLength === 0 || chunkLength % 3 !== 0 || chunkLength > 768) {
        return null;
      }
      sawPlte = true;
    } else if (chunkType === "IDAT") {
      idatTotalBytes += chunkLength;
    } else if (chunkType === "IEND") {
      if (chunkLength !== 0 || nextOffset !== bytes.length) return null;
      sawIend = true;
      break;
    }
    offset = nextOffset;
  }

  if (idatTotalBytes === 0 || !sawIend) return null;
  if (colorType === 3 && !sawPlte) return null;
  return bytes;
}

export function isValidCheckoutLogoPngBase64(value: unknown): value is string {
  return typeof value === "string" && decodeCheckoutLogoPng(value) !== null;
}

export function isCheckoutLogoVersion(value: unknown): value is string | null {
  return (
    value === null ||
    (typeof value === "string" && CHECKOUT_LOGO_VERSION_PATTERN.test(value))
  );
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
