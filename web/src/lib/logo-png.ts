import { useEffect, useState } from "react";
import {
  CHECKOUT_LOGO_MAX_BYTES,
  CHECKOUT_LOGO_MAX_DIMENSION,
  CHECKOUT_LOGO_MIN_DIMENSION,
  parseCheckoutLogoBytes,
  parseCheckoutLogoPngStructure,
} from "../../../src/shared/checkout-logo";
import { checkImageFileSize, decodeImage, imageCanvas } from "./image-canvas";

async function verifiedLogo(blob: Blob | null) {
  if (!blob || blob.size > CHECKOUT_LOGO_MAX_BYTES) return null;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  // At most 24 KiB. Encode once, after validating the original PNG bytes.
  return parseCheckoutLogoBytes(bytes) ? btoa(String.fromCharCode(...bytes)) : null;
}

/**
 * Accepts a PNG/JPG/WebP image file, preserves a direct valid PNG when already compliant,
 * or re-encodes via Canvas into a crisp static PNG within 16..256px and <= 24 KB.
 */
export async function processCheckoutLogoFile(file: File): Promise<string> {
  checkImageFileSize(file, 5);
  if (file.type === "image/png") {
    const direct = await verifiedLogo(file);
    if (direct) return direct;
  }

  const bitmap = await decodeImage(file, "请上传 16×16 至 256×256 像素、不超过 24 KB 的静态 PNG 图片。");
  try {
    if (bitmap.width < CHECKOUT_LOGO_MIN_DIMENSION || bitmap.height < CHECKOUT_LOGO_MIN_DIMENSION) {
      throw new Error(`图片尺寸过小，宽高均需至少 ${CHECKOUT_LOGO_MIN_DIMENSION} 像素。`);
    }
    const canvas = imageCanvas(bitmap);
    for (const maxEdge of [CHECKOUT_LOGO_MAX_DIMENSION, 192, 160, 128, 96, 64, 48]) {
      const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
      canvas.resize(
        Math.max(CHECKOUT_LOGO_MIN_DIMENSION, Math.round(bitmap.width * scale)),
        Math.max(CHECKOUT_LOGO_MIN_DIMENSION, Math.round(bitmap.height * scale)),
      );
      const encoded = await verifiedLogo(await canvas.encode("image/png"));
      if (encoded) return encoded;
    }

    throw new Error("压缩后仍超过 24 KB 限制，请使用更简洁的 Logo 图片或手动压缩为 PNG。");
  } finally {
    bitmap.close();
  }
}

export function checkoutLogoDataUrl(base64: string | null | undefined): string | null {
  if (!base64) return null;
  return parseCheckoutLogoPngStructure(base64) ? `data:image/png;base64,${base64}` : null;
}

/**
 * Creates a CSP-safe same-origin blob: URL for previewing a validated base64 PNG logo
 * under strict `img-src 'self' blob:` (no `data:` URI required).
 */
export function useCheckoutLogoBlobUrl(base64: string | null | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const parsed = base64 && parseCheckoutLogoPngStructure(base64);
    if (!parsed) {
      setUrl(null);
      return;
    }
    if (typeof URL.createObjectURL !== "function") {
      setUrl(`data:image/png;base64,${base64}`);
      return;
    }
    const bytes = new Uint8Array(parsed.bytes);
    const blobUrl = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
    setUrl(blobUrl);
    return () => URL.revokeObjectURL(blobUrl);
  }, [base64]);
  return url;
}
