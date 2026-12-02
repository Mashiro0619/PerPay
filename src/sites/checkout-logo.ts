import { inflateSync } from "node:zlib";
import { parseCheckoutLogoPngStructure } from "../shared/checkout-logo.ts";

const ADAM7_PASSES: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 8, 0, 8],
  [4, 8, 0, 8],
  [0, 4, 4, 8],
  [2, 4, 0, 4],
  [0, 2, 2, 4],
  [1, 2, 0, 2],
  [0, 1, 1, 2],
];

function samplesPerPixel(colorType: number): number {
  switch (colorType) {
    case 0:
    case 3:
      return 1;
    case 2:
      return 3;
    case 4:
      return 2;
    case 6:
      return 4;
    default:
      return 0;
  }
}

interface ScanlineRun {
  readonly count: number;
  readonly rowLength: number;
}

function expectedScanlineLayout(
  width: number,
  height: number,
  bitDepth: number,
  colorType: number,
  interlace: 0 | 1,
): { readonly totalBytes: number; readonly runs: readonly ScanlineRun[] } | null {
  const samples = samplesPerPixel(colorType);
  if (samples === 0) return null;
  const bitsPerPixel = samples * bitDepth;
  if (interlace === 0) {
    const rowLength = 1 + Math.ceil((width * bitsPerPixel) / 8);
    return {
      totalBytes: height * rowLength,
      runs: [{ count: height, rowLength }],
    };
  }
  const runs: ScanlineRun[] = [];
  let totalBytes = 0;
  for (const [xStart, xStep, yStart, yStep] of ADAM7_PASSES) {
    const passWidth = width > xStart ? Math.floor((width - xStart - 1) / xStep) + 1 : 0;
    const passHeight = height > yStart ? Math.floor((height - yStart - 1) / yStep) + 1 : 0;
    if (passWidth === 0 || passHeight === 0) continue;
    const rowLength = 1 + Math.ceil((passWidth * bitsPerPixel) / 8);
    totalBytes += passHeight * rowLength;
    runs.push({ count: passHeight, rowLength });
  }
  return { totalBytes, runs };
}

/**
 * Server-side strict PNG logo validation: verifies container invariants and confirms
 * the concatenated IDAT zlib stream inflates cleanly with exact scanline length,
 * no trailing stream garbage, and valid PNG filter type bytes (0..4) per scanline.
 */
export function decodeVerifiedCheckoutLogoPng(base64: string): Uint8Array | null {
  const parsed = parseCheckoutLogoPngStructure(base64);
  if (!parsed) return null;

  const layout = expectedScanlineLayout(
    parsed.width,
    parsed.height,
    parsed.bitDepth,
    parsed.colorType,
    parsed.interlace,
  );
  if (!layout || layout.totalBytes <= 0) return null;

  let inflated: Buffer;
  try {
    const result = inflateSync(parsed.idatBytes, {
      maxOutputLength: layout.totalBytes,
      info: true,
    }) as unknown as {
      readonly buffer: Buffer;
      readonly engine: { readonly bytesWritten: number };
    };
    if (result.engine.bytesWritten !== parsed.idatBytes.byteLength) {
      return null;
    }
    inflated = result.buffer;
  } catch {
    return null;
  }

  if (inflated.byteLength !== layout.totalBytes) {
    return null;
  }

  let offset = 0;
  for (const run of layout.runs) {
    for (let row = 0; row < run.count; row += 1) {
      const filterType = inflated[offset];
      if (filterType === undefined || filterType > 4) {
        return null;
      }
      offset += run.rowLength;
    }
  }

  return parsed.bytes;
}

export function isVerifiedCheckoutLogoPngBase64(value: unknown): value is string {
  return typeof value === "string" && decodeVerifiedCheckoutLogoPng(value) !== null;
}
