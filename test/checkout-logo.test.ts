import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deflateSync } from "node:zlib";
import {
  CHECKOUT_LOGO_MAX_BYTES,
  checkoutLogoVersion,
  decodeCheckoutLogoPng,
  isCheckoutLogoVersion,
  isValidCheckoutLogoPngBase64,
} from "../src/shared/checkout-logo.ts";

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i += 1) chunk[4 + i] = type.charCodeAt(i);
  chunk.set(data, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return chunk;
}

function makeSolidPng(width: number, height: number): Uint8Array {
  const signature = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const rowBytes = 1 + width * 3;
  const raw = new Uint8Array(rowBytes * height);
  const idat = deflateSync(raw);
  const parts = [
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", new Uint8Array(0)),
  ];
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

describe("checkout custom PNG logo validation", () => {
  it("accepts a valid 32x32 PNG and computes a deterministic 12-hex version", () => {
    const png = makeSolidPng(32, 32);
    const base64 = Buffer.from(png).toString("base64");
    const decoded = decodeCheckoutLogoPng(base64);
    assert.ok(decoded !== null);
    assert.deepEqual(decoded, png);
    assert.equal(isValidCheckoutLogoPngBase64(base64), true);

    const version = checkoutLogoVersion(base64);
    assert.equal(isCheckoutLogoVersion(version), true);
    assert.equal(checkoutLogoVersion(base64), version);

    // Ensure unsigned 32-bit hex formatting across 500 distinct inputs (MSB=0 and MSB=1).
    for (let i = 0; i < 500; i += 1) {
      const sampleVersion = checkoutLogoVersion(`logo-sample-${i}-${base64.slice(0, 16)}`);
      assert.match(sampleVersion, /^[0-9a-f]{12}$/);
    }
  });

  it("rejects SVG, JPEG, data URIs, polyglot trailing bytes, and invalid dimensions", () => {
    const svgBase64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString("base64");
    assert.equal(decodeCheckoutLogoPng(svgBase64), null);

    const jpegBase64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...new Array(80).fill(0)]).toString("base64");
    assert.equal(decodeCheckoutLogoPng(jpegBase64), null);

    const validPng = makeSolidPng(32, 32);
    const dataUri = "data:image/png;base64," + Buffer.from(validPng).toString("base64");
    assert.equal(decodeCheckoutLogoPng(dataUri), null);

    // Polyglot trailing bytes after IEND must be rejected.
    const polyglot = Buffer.concat([Buffer.from(validPng), Buffer.from("<script>alert(1)</script>")]);
    assert.equal(decodeCheckoutLogoPng(polyglot.toString("base64")), null);

    // Dimensions below 16 or above 256 must be rejected.
    assert.equal(decodeCheckoutLogoPng(Buffer.from(makeSolidPng(8, 8)).toString("base64")), null);
    assert.equal(decodeCheckoutLogoPng(Buffer.from(makeSolidPng(257, 64)).toString("base64")), null);

    // Exceeding 24 KB decoded size must be rejected.
    const oversizedChunk = pngChunk("IDAT", new Uint8Array(CHECKOUT_LOGO_MAX_BYTES));
    const oversized = Buffer.concat([
      Buffer.from(validPng.subarray(0, validPng.length - 12)),
      Buffer.from(oversizedChunk),
      Buffer.from(validPng.subarray(validPng.length - 12)),
    ]);
    assert.equal(decodeCheckoutLogoPng(oversized.toString("base64")), null);
  });

  it("rejects corrupted CRCs, ancillary metadata/APNG chunks, duplicate IHDR, 0-byte IDAT, non-canonical Base64, and invalid IHDR fields", () => {
    const validPng = makeSolidPng(32, 32);

    // 1. Corrupt chunk CRC-32.
    const badCrc = new Uint8Array(validPng);
    badCrc[badCrc.length - 1] = (badCrc[badCrc.length - 1] ?? 0) ^ 0xff;
    assert.equal(decodeCheckoutLogoPng(Buffer.from(badCrc).toString("base64")), null);

    // 2. Disallowed ancillary / APNG chunks (tEXt, zTXt, eXIf, acTL).
    for (const chunkType of ["tEXt", "zTXt", "eXIf", "acTL"]) {
      const injected = Buffer.concat([
        Buffer.from(validPng.subarray(0, validPng.length - 12)),
        Buffer.from(pngChunk(chunkType, new Uint8Array([1, 2, 3, 4]))),
        Buffer.from(validPng.subarray(validPng.length - 12)),
      ]);
      assert.equal(
        decodeCheckoutLogoPng(injected.toString("base64")),
        null,
        `expected ${chunkType} chunk to be rejected`,
      );
    }

    // 3. Duplicate IHDR chunk.
    const ihdrEnd = 8 + 12 + 13;
    const dupIhdr = Buffer.concat([
      Buffer.from(validPng.subarray(0, ihdrEnd)),
      Buffer.from(validPng.subarray(8, ihdrEnd)),
      Buffer.from(validPng.subarray(ihdrEnd)),
    ]);
    assert.equal(decodeCheckoutLogoPng(dupIhdr.toString("base64")), null);

    // 4. Zero-byte IDAT chunk only.
    const zeroIdat = Buffer.concat([
      Buffer.from(validPng.subarray(0, ihdrEnd)),
      Buffer.from(pngChunk("IDAT", new Uint8Array(0))),
      Buffer.from(pngChunk("IEND", new Uint8Array(0))),
    ]);
    assert.equal(decodeCheckoutLogoPng(zeroIdat.toString("base64")), null);

    // 5. Invalid IHDR bitDepth/colorType combination (bitDepth=4 with RGB colorType=2).
    const badIhdrData = new Uint8Array(13);
    const badIhdrView = new DataView(badIhdrData.buffer);
    badIhdrView.setUint32(0, 32, false);
    badIhdrView.setUint32(4, 32, false);
    badIhdrData[8] = 4;
    badIhdrData[9] = 2;
    const badIhdrPng = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from(pngChunk("IHDR", badIhdrData)),
      Buffer.from(pngChunk("IDAT", deflateSync(new Uint8Array(64)))),
      Buffer.from(pngChunk("IEND", new Uint8Array(0))),
    ]);
    assert.equal(decodeCheckoutLogoPng(badIhdrPng.toString("base64")), null);

    // 6. Non-canonical Base64 (extra whitespace or non-zero trailing pad bits).
    const canonical = Buffer.from(validPng).toString("base64");
    assert.equal(decodeCheckoutLogoPng(` ${canonical}`), null);
    if (canonical.endsWith("=")) {
      const nonCanonical =
        canonical.slice(0, -2) +
        (canonical[canonical.length - 2] === "A" ? "B" : "A") +
        canonical.slice(-1);
      if (nonCanonical !== canonical) {
        assert.equal(decodeCheckoutLogoPng(nonCanonical), null);
      }
    }
  });
});
