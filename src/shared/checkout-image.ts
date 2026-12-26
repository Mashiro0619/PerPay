// SPDX-License-Identifier: MIT
// Shared by browser previews and the server. Only the server inflates PNG data.
export interface ImageLimits {
  readonly maxBytes: number;
  readonly minWidth: number;
  readonly maxWidth: number;
  readonly minHeight: number;
  readonly maxHeight: number;
}

export interface PngData {
  readonly bitDepth: number;
  readonly colorType: number;
  readonly interlace: 0 | 1;
  readonly idatBytes: Uint8Array;
}

export interface StaticPng extends PngData {
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly plteEntries: number;
}

export function fitsImageSize(width: number, height: number, limits: ImageLimits): boolean {
  return width >= limits.minWidth && width <= limits.maxWidth &&
    height >= limits.minHeight && height <= limits.maxHeight;
}

export function readFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(bytes[offset]!, bytes[offset + 1]!, bytes[offset + 2]!, bytes[offset + 3]!);
}

// Versions use the original Base64 characters for logos, and raw byte values for assets.
export function imageVersion(value: string | Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < value.length; i += 1) {
    const code = typeof value === "string" ? value.charCodeAt(i) : value[i]!;
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ code ^ ((i + 1) & 0xff), 0x01000193) >>> 0;
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 0x85ebca6b) >>> 0;
  h1 = (h1 ^ (h1 >>> 13)) >>> 0;
  h2 = Math.imul(h2 ^ (h2 >>> 16), 0xc2b2ae35) >>> 0;
  h2 = (h2 ^ (h2 >>> 13)) >>> 0;
  return h1.toString(16).padStart(8, "0") + (h2 >>> 16).toString(16).padStart(4, "0");
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const BIT_DEPTHS: Readonly<Record<number, readonly number[]>> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};

const CRC32_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let c = index;
  for (let bit = 0; bit < 8; bit += 1) {
    c = (c & 1) !== 0 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return c;
});

function crc32(bytes: Uint8Array, start: number, end: number): number {
  let crc = 0xffffffff;
  for (let i = start; i < end; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// Only these singleton ancillary chunks are admitted, all before the IDAT run.
function validAncillary(type: string, size: number, color: number, palette: number): boolean {
  switch (type) {
    case "gAMA":
    case "cHRM":
    case "sRGB":
    case "sBIT":
      return palette === 0;
    case "pHYs":
      return size === 9;
    case "tRNS":
      if (color === 3) return size > 0 && size <= palette;
      return (color === 0 && size === 2) || (color === 2 && size === 6);
    case "bKGD":
      if (color === 3) return palette > 0 && size === 1;
      return size === (color === 0 || color === 4 ? 2 : 6);
    default:
      return false;
  }
}

export function parseStaticPng(bytes: Uint8Array, limits: ImageLimits): StaticPng | null {
  if (bytes.length < 58 || bytes.length > limits.maxBytes) return null;
  if (!PNG_SIGNATURE.every((octet, i) => bytes[i] === octet)) return null;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(8) !== 13 || readFourCC(bytes, 12) !== "IHDR") return null;
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  const bitDepth = bytes[24]!;
  const colorType = bytes[25]!;
  const interlace = bytes[28];
  if (!fitsImageSize(width, height, limits) || !BIT_DEPTHS[colorType]?.includes(bitDepth)) return null;
  if (bytes[26] !== 0 || bytes[27] !== 0 || (interlace !== 0 && interlace !== 1)) return null;
  if (crc32(bytes, 12, 29) !== view.getUint32(29)) return null;

  const seen = new Set<string>();
  let plteEntries = 0;
  let firstIdat = 0;
  let idatSize = 0;
  let offset = 33; // 8-byte signature and 25-byte IHDR
  while (offset + 12 <= bytes.length) {
    const size = view.getUint32(offset);
    const type = readFourCC(bytes, offset + 4);
    const end = offset + 8 + size;
    if (end + 4 > bytes.length || crc32(bytes, offset + 4, end) !== view.getUint32(end)) return null;

    if (type === "IEND") {
      if (size !== 0 || end + 4 !== bytes.length || idatSize === 0) return null;
      // IDAT is contiguous. Copy once, without a separate allocation for each chunk.
      const idatBytes = new Uint8Array(idatSize);
      let written = 0;
      for (let pos = firstIdat; pos < offset;) {
        const length = view.getUint32(pos);
        idatBytes.set(bytes.subarray(pos + 8, pos + 8 + length), written);
        written += length;
        pos += length + 12;
      }
      return { bytes, width, height, bitDepth, colorType, interlace, plteEntries, idatBytes };
    }

    if (type === "IDAT") {
      if (colorType === 3 && plteEntries === 0) return null;
      if (!firstIdat) firstIdat = offset;
      idatSize += size;
    } else {
      if (firstIdat || seen.has(type)) return null;
      seen.add(type);
      if (type === "PLTE") {
        if (colorType === 0 || colorType === 4 || size === 0 || size > 768 || size % 3 !== 0) return null;
        plteEntries = size / 3;
        if (colorType === 3 && plteEntries > (1 << bitDepth)) return null;
      } else if (!validAncillary(type, size, colorType, plteEntries)) {
        return null;
      }
    }
    offset = end + 4;
  }
  return null; // Missing IEND
}
