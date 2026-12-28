// SPDX-License-Identifier: MIT
import { crc32, deflateSync } from "node:zlib";

const signature = Buffer.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

export function pngChunk(type: string, data: Uint8Array = new Uint8Array(0)): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) chunk[4 + i] = type.charCodeAt(i);
  chunk.set(data, 8);
  view.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)));
  return chunk;
}

export function pngHeader(width: number, height: number, depth = 8, color = 2, interlace: 0 | 1 = 0): Uint8Array {
  const data = new Uint8Array(13);
  const view = new DataView(data.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  data[8] = depth;
  data[9] = color;
  data[12] = interlace;
  return pngChunk("IHDR", data);
}

// Accept arbitrary chunks so malformed-stream tests control the exact container.
export function pngFile(...chunks: Uint8Array[]): Buffer {
  return Buffer.concat([signature, ...chunks]);
}

export function makePng(width: number, height: number, fill = 0): Uint8Array {
  const stride = 1 + width * 3;
  const pixels = new Uint8Array(stride * height);
  if (fill) {
    pixels.fill(fill);
    for (let i = 0; i < pixels.length; i += stride) pixels[i] = 0; // No scanline filter.
  }
  return Uint8Array.from(pngFile(
    pngHeader(width, height),
    pngChunk("IDAT", deflateSync(pixels)),
    pngChunk("IEND"),
  ));
}
