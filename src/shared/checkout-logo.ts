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

export interface ParsedCheckoutLogoPng {
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly bitDepth: number;
  readonly colorType: number;
  readonly interlace: 0 | 1;
  readonly plteEntries: number;
  readonly idatBytes: Uint8Array;
}

const BEFORE_PLTE_AND_IDAT_CHUNKS = new Set(["gAMA", "cHRM", "sRGB", "sBIT"]);

/**
 * Parse and validate the static raster PNG container structure stored as raw Base64.
 * Enforces canonical Base64, PNG magic bytes, strict IHDR invariants (16..256), per-chunk
 * CRC-32, safe static chunk allowlist & ordering, contiguous non-empty IDAT, clean IEND
 * termination, and <= 24 KB.
 */
export function parseCheckoutLogoPngStructure(base64: string): ParsedCheckoutLogoPng | null {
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

  // Walk chunks strictly until IEND, verifying CRC-32, ordering, and static raster chunk allowlist.
  let offset = 8;
  let idatTotalBytes = 0;
  let sawIdat = false;
  let endedIdat = false;
  let sawPlte = false;
  let plteEntries = 0;
  let sawIend = false;
  const seenSingletons = new Set<string>();
  const idatSlices: Array<{ readonly start: number; readonly end: number }> = [];
  while (offset + 12 <= bytes.length) {
    const chunkLength = readUint32BE(bytes, offset);
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkLength;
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
      if (colorType === 3 && plteEntries > (1 << bitDepth)) {
        return null;
      }
      sawPlte = true;
    } else if (chunkType === "IDAT") {
      if (endedIdat) return null;
      sawIdat = true;
      idatTotalBytes += chunkLength;
      if (chunkLength > 0) {
        idatSlices.push({ start: dataStart, end: dataEnd });
      }
    } else if (chunkType === "IEND") {
      if (chunkLength !== 0 || nextOffset !== bytes.length) return null;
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
    bytes,
    width,
    height,
    bitDepth,
    colorType,
    interlace: interlace as 0 | 1,
    plteEntries,
    idatBytes,
  };
}

/**
 * Validate and decode a strict static raster PNG stored as raw Base64 (no data: prefix).
 * Enforces canonical Base64, PNG magic bytes, strict IHDR invariants (16..256), per-chunk
 * CRC-32, safe static chunk allowlist, contiguous non-empty IDAT, clean IEND termination, and <= 24 KB.
 */
export function decodeCheckoutLogoPng(base64: string): Uint8Array | null {
  return parseCheckoutLogoPngStructure(base64)?.bytes ?? null;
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
