import { ApiError, readCsrfToken, type CheckoutAssetMetadata } from "@/api/client";
import {
  CHECKOUT_ASSET_RULES,
  parseCheckoutAssetBytes,
  type CheckoutAssetKind,
  type CheckoutAssetMimeType,
  type CheckoutAssetOwnerType,
} from "../../../src/shared/checkout-asset";

export interface ProcessedCheckoutAsset {
  readonly mimeType: CheckoutAssetMimeType;
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
}

export function checkoutAssetAdminUrl(
  ownerType: CheckoutAssetOwnerType,
  ownerId: string,
  kind: CheckoutAssetKind,
  version: string | null | undefined,
): string | null {
  if (!version) return null;
  return `/api/admin/v1/checkout-assets/${encodeURIComponent(ownerType)}/${encodeURIComponent(ownerId)}/${encodeURIComponent(kind)}?v=${encodeURIComponent(version)}`;
}

/**
 * Validates and/or resizes & compresses an uploaded PNG/JPG/WebP file via Canvas
 * into a clean static WebP or PNG strictly matching CHECKOUT_ASSET_RULES[kind].
 */
export async function processCheckoutAssetFile(
  file: File,
  kind: CheckoutAssetKind,
): Promise<ProcessedCheckoutAsset> {
  const rule = CHECKOUT_ASSET_RULES[kind];
  if (file.size === 0) throw new Error("图片为空，请重新选择。");
  if (file.size > 10 * 1024 * 1024) throw new Error("原始图片不能超过 10 MB。");

  if (
    (file.type === "image/png" || file.type === "image/webp") &&
    file.size <= rule.maxBytes
  ) {
    const raw = new Uint8Array(await file.arrayBuffer());
    const direct = parseCheckoutAssetBytes(raw, kind);
    if (direct) {
      return {
        mimeType: direct.mimeType,
        bytes: direct.bytes,
        width: direct.width,
        height: direct.height,
      };
    }
  }

  if (typeof createImageBitmap !== "function") {
    throw new Error(
      `请上传 ${rule.minWidth}–${rule.maxWidth}×${rule.minHeight}–${rule.maxHeight}px、不超过 ${Math.round(rule.maxBytes / 1024)} KB 的静态 PNG 或 WebP 图片。`,
    );
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("无法解析该图片，请使用 PNG、JPG 或 WebP 格式。");
  }

  try {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("当前浏览器无法处理图片。");

    const scaleSteps = [1, 0.85, 0.72, 0.6, 0.5];
    const webpQualities = [0.86, 0.76, 0.66, 0.56];

    for (const step of scaleSteps) {
      const targetMaxW = Math.round(rule.recommendedWidth * step);
      const targetMaxH = Math.round(rule.recommendedHeight * step);
      const ratio = Math.min(1, targetMaxW / bitmap.width, targetMaxH / bitmap.height);
      let w = Math.round(bitmap.width * ratio);
      let h = Math.round(bitmap.height * ratio);

      // Fit cleanly inside the kind's allowed min/max bounds
      if (w < rule.minWidth || h < rule.minHeight) {
        const upRatio = Math.max(rule.minWidth / Math.max(1, w), rule.minHeight / Math.max(1, h));
        w = Math.min(rule.maxWidth, Math.round(w * upRatio));
        h = Math.min(rule.maxHeight, Math.round(h * upRatio));
      }
      w = Math.max(rule.minWidth, Math.min(rule.maxWidth, w));
      h = Math.max(rule.minHeight, Math.min(rule.maxHeight, h));

      canvas.width = w;
      canvas.height = h;
      ctx.clearRect(0, 0, w, h);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, 0, 0, w, h);

      // Try static WebP first (best size/quality for banners & backgrounds)
      if (kind !== "support_qr") {
        for (const q of webpQualities) {
          const webpBlob = await new Promise<Blob | null>((resolve) =>
            canvas.toBlob(resolve, "image/webp", q),
          );
          if (webpBlob && webpBlob.type === "image/webp" && webpBlob.size <= rule.maxBytes) {
            const bytes = new Uint8Array(await webpBlob.arrayBuffer());
            const parsed = parseCheckoutAssetBytes(bytes, kind);
            if (parsed) {
              return {
                mimeType: parsed.mimeType,
                bytes: parsed.bytes,
                width: parsed.width,
                height: parsed.height,
              };
            }
          }
        }
      }

      // PNG pass (crisp edges for QR codes or fallback when browser lacks WebP encoder)
      const pngBlob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/png"),
      );
      if (pngBlob && pngBlob.type === "image/png" && pngBlob.size <= rule.maxBytes) {
        const bytes = new Uint8Array(await pngBlob.arrayBuffer());
        const parsed = parseCheckoutAssetBytes(bytes, kind);
        if (parsed) {
          return {
            mimeType: parsed.mimeType,
            bytes: parsed.bytes,
            width: parsed.width,
            height: parsed.height,
          };
        }
      }
    }

    throw new Error(
      `图片压缩后仍超过 ${Math.round(rule.maxBytes / 1024)} KB 限制，请使用更简洁的图片或手动压缩后重试。`,
    );
  } finally {
    bitmap.close();
  }
}

export async function uploadCheckoutAsset(
  ownerType: CheckoutAssetOwnerType,
  ownerId: string,
  kind: CheckoutAssetKind,
  asset: ProcessedCheckoutAsset,
  expectedVersion: string | null,
): Promise<CheckoutAssetMetadata> {
  const headers = new Headers();
  headers.set("Content-Type", asset.mimeType);
  const csrf = readCsrfToken();
  if (csrf) headers.set("X-CSRF-Token", csrf);

  const bodyBytes = new Uint8Array(asset.bytes.byteLength);
  bodyBytes.set(asset.bytes);

  const response = await fetch(
    `/api/admin/v1/checkout-assets/${encodeURIComponent(ownerType)}/${encodeURIComponent(ownerId)}/${encodeURIComponent(kind)}?expected_version=${expectedVersion ?? "none"}`,
    {
      method: "PUT",
      credentials: "same-origin",
      cache: "no-store",
      headers,
      body: new Blob([bodyBytes], { type: asset.mimeType }),
    },
  );
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(response, payload);
  }
  return (payload as { data: CheckoutAssetMetadata }).data;
}

export async function deleteCheckoutAsset(
  ownerType: CheckoutAssetOwnerType,
  ownerId: string,
  kind: CheckoutAssetKind,
  expectedVersion: string,
): Promise<void> {
  const headers = new Headers();
  const csrf = readCsrfToken();
  if (csrf) headers.set("X-CSRF-Token", csrf);

  const response = await fetch(
    `/api/admin/v1/checkout-assets/${encodeURIComponent(ownerType)}/${encodeURIComponent(ownerId)}/${encodeURIComponent(kind)}?expected_version=${expectedVersion}`,
    {
      method: "DELETE",
      credentials: "same-origin",
      cache: "no-store",
      headers,
    },
  );
  if (!response.ok && response.status !== 204) {
    const payload = await response.json().catch(() => null);
    throw new ApiError(response, payload);
  }
}
