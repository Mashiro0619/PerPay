import { useEffect, useState } from "react";
import {
  CHECKOUT_LOGO_MAX_BYTES,
  CHECKOUT_LOGO_MAX_DIMENSION,
  CHECKOUT_LOGO_MIN_DIMENSION,
  parseCheckoutLogoPngStructure,
} from "../../../src/shared/checkout-logo";

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Accepts a PNG/JPG/WebP image file, preserves a direct valid PNG when already compliant,
 * or re-encodes via Canvas into a crisp static PNG within 16..256px and <= 24 KB.
 */
export async function processCheckoutLogoFile(file: File): Promise<string> {
  if (file.size === 0) throw new Error("图片为空，请重新选择。");
  if (file.size > 5 * 1024 * 1024) throw new Error("原始图片不能超过 5 MB。");

  if (file.type === "image/png" && file.size <= CHECKOUT_LOGO_MAX_BYTES) {
    const raw = new Uint8Array(await file.arrayBuffer());
    const direct = bytesToBase64(raw);
    if (parseCheckoutLogoPngStructure(direct)) return direct;
  }

  if (typeof createImageBitmap !== "function") {
    throw new Error("请上传 16×16 至 256×256 像素、不超过 24 KB 的静态 PNG 图片。");
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("无法解析该图片，请使用 PNG、JPG 或 WebP 格式。");
  }

  try {
    if (bitmap.width < CHECKOUT_LOGO_MIN_DIMENSION || bitmap.height < CHECKOUT_LOGO_MIN_DIMENSION) {
      throw new Error(`图片尺寸过小，宽高均需至少 ${CHECKOUT_LOGO_MIN_DIMENSION} 像素。`);
    }
    const edges = [256, 192, 160, 128, 96, 64, 48];
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("当前浏览器无法处理图片。");

    for (const maxEdge of edges) {
      const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
      const w = Math.max(CHECKOUT_LOGO_MIN_DIMENSION, Math.min(CHECKOUT_LOGO_MAX_DIMENSION, Math.round(bitmap.width * scale)));
      const h = Math.max(CHECKOUT_LOGO_MIN_DIMENSION, Math.min(CHECKOUT_LOGO_MAX_DIMENSION, Math.round(bitmap.height * scale)));
      canvas.width = w;
      canvas.height = h;
      ctx.clearRect(0, 0, w, h);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, 0, 0, w, h);

      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob || blob.size > CHECKOUT_LOGO_MAX_BYTES) continue;
      const b64 = bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
      if (parseCheckoutLogoPngStructure(b64)) return b64;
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
    if (!base64) {
      setUrl(null);
      return;
    }
    const parsed = parseCheckoutLogoPngStructure(base64);
    if (!parsed) {
      setUrl(null);
      return;
    }
    if (typeof URL.createObjectURL !== "function") {
      setUrl(`data:image/png;base64,${base64}`);
      return;
    }
    const bytes = new Uint8Array(parsed.bytes.byteLength);
    bytes.set(parsed.bytes);
    const blobUrl = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
    setUrl(blobUrl);
    return () => {
      URL.revokeObjectURL(blobUrl);
    };
  }, [base64]);
  return url;
}
