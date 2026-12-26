// SPDX-License-Identifier: MIT
import { inflateSync } from "node:zlib";
import type { PngData } from "../shared/checkout-image.ts";

const CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const MAX_INFLATED_BYTES = 16 * 1024 * 1024;

// Each pass specifies the first x, x stride, first y and y stride.
const ADAM7 = [
  [0, 8, 0, 8],
  [4, 8, 0, 8],
  [0, 4, 4, 8],
  [2, 4, 0, 4],
  [0, 2, 2, 4],
  [1, 2, 0, 2],
  [0, 1, 1, 2],
] as const;
const PLAIN = [[0, 1, 0, 1]] as const;

export function hasValidPngScanlines(width: number, height: number, png: PngData): boolean {
  const channels = CHANNELS[png.colorType];
  if (!channels) return false;
  const bits = channels * png.bitDepth;
  const runs: Array<{ rows: number; stride: number }> = [];
  let expected = 0;
  for (const [x, dx, y, dy] of png.interlace ? ADAM7 : PLAIN) {
    if (x >= width || y >= height) continue;
    const columns = Math.ceil((width - x) / dx);
    const rows = Math.ceil((height - y) / dy);
    const stride = 1 + Math.ceil(columns * bits / 8); // Includes the row filter byte.
    runs.push({ rows, stride });
    expected += rows * stride;
  }
  if (expected <= 0 || expected > MAX_INFLATED_BYTES) return false;

  // info:true returns the consumed input size as well as the decompressed bytes.
  let data: Buffer;
  try {
    const { buffer, engine } = inflateSync(png.idatBytes, {
      info: true,
      maxOutputLength: expected,
    }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
    if (engine.bytesWritten !== png.idatBytes.length || buffer.length !== expected) return false;
    data = buffer;
  } catch {
    return false;
  }

  let offset = 0;
  for (const { rows, stride } of runs) {
    for (let row = 0; row < rows; row += 1) {
      if (data[offset]! > 4) return false;
      offset += stride;
    }
  }
  return true;
}
