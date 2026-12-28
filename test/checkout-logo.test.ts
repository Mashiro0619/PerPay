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
import {
  decodeVerifiedCheckoutLogoPng,
  isVerifiedCheckoutLogoPngBase64,
} from "../src/sites/checkout-logo.ts";
import { makePng, pngChunk, pngFile, pngHeader } from "./png-fixture.ts";

describe("checkout custom PNG logo validation", () => {
  it("accepts a valid 32x32 PNG and computes a deterministic 12-hex version", () => {
    const png = makePng(32, 32);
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

    const validPng = makePng(32, 32);
    const dataUri = "data:image/png;base64," + Buffer.from(validPng).toString("base64");
    assert.equal(decodeCheckoutLogoPng(dataUri), null);

    // Polyglot trailing bytes after IEND must be rejected.
    const polyglot = Buffer.concat([validPng, Buffer.from("<script>alert(1)</script>")]);
    assert.equal(decodeCheckoutLogoPng(polyglot.toString("base64")), null);

    // Dimensions below 16 or above 256 must be rejected.
    assert.equal(decodeCheckoutLogoPng(Buffer.from(makePng(8, 8)).toString("base64")), null);
    assert.equal(decodeCheckoutLogoPng(Buffer.from(makePng(257, 64)).toString("base64")), null);

    // Exceeding 24 KB decoded size must be rejected.
    const oversizedChunk = pngChunk("IDAT", new Uint8Array(CHECKOUT_LOGO_MAX_BYTES));
    const oversized = Buffer.concat([
      validPng.subarray(0, validPng.length - 12),
      oversizedChunk,
      validPng.subarray(validPng.length - 12),
    ]);
    assert.equal(decodeCheckoutLogoPng(oversized.toString("base64")), null);
  });

  it("rejects corrupted CRCs, ancillary metadata/APNG chunks, duplicate IHDR, 0-byte IDAT, non-canonical Base64, and invalid IHDR fields", () => {
    const validPng = makePng(32, 32);

    // 1. Corrupt chunk CRC-32.
    const badCrc = new Uint8Array(validPng);
    badCrc[badCrc.length - 1] = (badCrc[badCrc.length - 1] ?? 0) ^ 0xff;
    assert.equal(decodeCheckoutLogoPng(Buffer.from(badCrc).toString("base64")), null);

    // 2. Disallowed ancillary / APNG chunks (tEXt, zTXt, eXIf, acTL).
    for (const chunkType of ["tEXt", "zTXt", "eXIf", "acTL"]) {
      const injected = Buffer.concat([
        validPng.subarray(0, validPng.length - 12),
        pngChunk(chunkType, new Uint8Array([1, 2, 3, 4])),
        validPng.subarray(validPng.length - 12),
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
      validPng.subarray(0, ihdrEnd),
      validPng.subarray(8, ihdrEnd),
      validPng.subarray(ihdrEnd),
    ]);
    assert.equal(decodeCheckoutLogoPng(dupIhdr.toString("base64")), null);

    // 4. Zero-byte IDAT chunk only.
    const zeroIdat = Buffer.concat([
      validPng.subarray(0, ihdrEnd),
      pngChunk("IDAT"),
      pngChunk("IEND"),
    ]);
    assert.equal(decodeCheckoutLogoPng(zeroIdat.toString("base64")), null);

    // 5. Invalid IHDR bitDepth/colorType combination (bitDepth=4 with RGB colorType=2).
    const badIhdrPng = pngFile(
      pngHeader(32, 32, 4, 2),
      pngChunk("IDAT", deflateSync(new Uint8Array(64))),
      pngChunk("IEND"),
    );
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

  it("verifies IDAT zlib decompression, scanline lengths, filter bytes, chunk ordering, and supports Adam7 & multi-IDAT PNGs", () => {
    // Valid multi-chunk IDAT PNG (split across 2 contiguous IDAT chunks).
    const rawRgb = new Uint8Array((1 + 16 * 3) * 16);
    const compressedRgb = deflateSync(rawRgb);
    const splitAt = Math.floor(compressedRgb.length / 2);
    const multiIdatPng = pngFile(
      pngHeader(16, 16, 8, 2),
      pngChunk("IDAT", compressedRgb.subarray(0, splitAt)),
      pngChunk("IDAT", compressedRgb.subarray(splitAt)),
      pngChunk("IEND"),
    );
    assert.equal(isVerifiedCheckoutLogoPngBase64(multiIdatPng.toString("base64")), true);

    // Valid Adam7 interlaced 16x16 RGBA PNG.
    const adam7Passes: ReadonlyArray<readonly [number, number, number, number]> = [
      [0, 8, 0, 8], [4, 8, 0, 8], [0, 4, 4, 8], [2, 4, 0, 4], [0, 2, 2, 4], [1, 2, 0, 2], [0, 1, 1, 2],
    ];
    let adam7Size = 0;
    for (const [xs, xStep, ys, yStep] of adam7Passes) {
      const pw = Math.floor((16 - xs - 1) / xStep) + 1;
      const ph = Math.floor((16 - ys - 1) / yStep) + 1;
      adam7Size += ph * (1 + pw * 4);
    }
    const adam7Png = pngFile(
      pngHeader(16, 16, 8, 6, 1),
      pngChunk("IDAT", deflateSync(new Uint8Array(adam7Size))),
      pngChunk("IEND"),
    );
    assert.equal(isVerifiedCheckoutLogoPngBase64(adam7Png.toString("base64")), true);

    // Valid indexed-color PNG with PLTE + tRNS.
    const indexedPng = pngFile(
      pngHeader(16, 16, 4, 3),
      pngChunk("PLTE", new Uint8Array(6)), // 2 palette entries (<= 16)
      pngChunk("tRNS", new Uint8Array([255, 128])),
      pngChunk("IDAT", deflateSync(new Uint8Array((1 + 8) * 16))),
      pngChunk("IEND"),
    );
    assert.equal(isVerifiedCheckoutLogoPngBase64(indexedPng.toString("base64")), true);

    // 1. Valid PNG header & CRCs, but non-zlib garbage inside IDAT must be rejected.
    const garbageIdat = pngFile(
      pngHeader(16, 16, 8, 2),
      pngChunk("IDAT", Uint8Array.from([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02, 0x03, 0x04])),
      pngChunk("IEND"),
    );
    assert.equal(decodeVerifiedCheckoutLogoPng(garbageIdat.toString("base64")), null);

    // 2. Truncated zlib stream must be rejected.
    const truncatedIdat = pngFile(
      pngHeader(16, 16, 8, 2),
      pngChunk("IDAT", compressedRgb.subarray(0, compressedRgb.length - 3)),
      pngChunk("IEND"),
    );
    assert.equal(decodeVerifiedCheckoutLogoPng(truncatedIdat.toString("base64")), null);

    // 3. Inflated byte count shorter or longer than IHDR scanlines (including decompression bomb).
    const shortInflate = pngFile(
      pngHeader(16, 16, 8, 2),
      pngChunk("IDAT", deflateSync(new Uint8Array(rawRgb.length - 1))),
      pngChunk("IEND"),
    );
    const longInflate = pngFile(
      pngHeader(16, 16, 8, 2),
      pngChunk("IDAT", deflateSync(new Uint8Array(rawRgb.length + 1024))),
      pngChunk("IEND"),
    );
    assert.equal(decodeVerifiedCheckoutLogoPng(shortInflate.toString("base64")), null);
    assert.equal(decodeVerifiedCheckoutLogoPng(longInflate.toString("base64")), null);

    // 4. Invalid scanline filter byte (> 4) must be rejected.
    const badFilterRaw = new Uint8Array(rawRgb);
    badFilterRaw[0] = 5;
    const badFilterPng = pngFile(
      pngHeader(16, 16, 8, 2),
      pngChunk("IDAT", deflateSync(badFilterRaw)),
      pngChunk("IEND"),
    );
    assert.equal(decodeVerifiedCheckoutLogoPng(badFilterPng.toString("base64")), null);

    // 5. Trailing garbage appended after valid zlib stream inside IDAT must be rejected.
    const trailingZlib = pngFile(
      pngHeader(16, 16, 8, 2),
      pngChunk("IDAT", Buffer.concat([compressedRgb, Uint8Array.from([0x00, 0x01, 0x02])])),
      pngChunk("IEND"),
    );
    assert.equal(decodeVerifiedCheckoutLogoPng(trailingZlib.toString("base64")), null);

    // 6. Non-contiguous IDAT chunks separated by another chunk must be rejected.
    const nonContiguousIdat = pngFile(
      pngHeader(16, 16, 8, 2),
      pngChunk("IDAT", compressedRgb.subarray(0, splitAt)),
      pngChunk("pHYs", new Uint8Array(9)),
      pngChunk("IDAT", compressedRgb.subarray(splitAt)),
      pngChunk("IEND"),
    );
    assert.equal(decodeCheckoutLogoPng(nonContiguousIdat.toString("base64")), null);
    assert.equal(decodeVerifiedCheckoutLogoPng(nonContiguousIdat.toString("base64")), null);
  });
});
