import { api, result, type CheckoutAssetMetadata } from "@/api/client";
import {
  CHECKOUT_ASSET_RULES,
  CHECKOUT_ASSET_VERSION_PATTERN,
  parseCheckoutAssetBytes,
  type CheckoutAssetKind,
  type CheckoutAssetMimeType,
  type CheckoutAssetOwnerType,
} from "../../../src/shared/checkout-asset";
import { checkImageFileSize, decodeImage, imageCanvas } from "./image-canvas";

export interface ProcessedCheckoutAsset {
  readonly mimeType: CheckoutAssetMimeType;
  readonly bytes: Uint8Array<ArrayBuffer>;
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
  checkImageFileSize(file, 10);

  async function verified(blob: Blob | null, expectedType?: CheckoutAssetMimeType) {
    if (!blob || blob.size > rule.maxBytes || (expectedType && blob.type !== expectedType)) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const parsed = parseCheckoutAssetBytes(bytes, kind);
    if (!parsed) return null;
    const { mimeType, width, height } = parsed;
    return { mimeType, bytes, width, height };
  }

  if (file.type === "image/png" || file.type === "image/webp") {
    const direct = await verified(file);
    if (direct) return direct;
  }

  const bitmap = await decodeImage(
    file,
    `请上传 ${rule.minWidth}–${rule.maxWidth}×${rule.minHeight}–${rule.maxHeight}px、不超过 ${Math.round(rule.maxBytes / 1024)} KB 的静态 PNG 或 WebP 图片。`,
  );
  try {
    const canvas = imageCanvas(bitmap);
    const scaleSteps = [1, 0.85, 0.72, 0.6, 0.5];
    for (const step of scaleSteps) {
      const targetMaxW = Math.round(rule.recommendedWidth * step);
      const targetMaxH = Math.round(rule.recommendedHeight * step);
      const ratio = Math.min(1, targetMaxW / bitmap.width, targetMaxH / bitmap.height);
      const w = Math.round(bitmap.width * ratio);
      const h = Math.round(bitmap.height * ratio);
      // Upscale small images to the minimum, then clamp extreme aspect ratios.
      const scale = Math.max(1, rule.minWidth / Math.max(1, w), rule.minHeight / Math.max(1, h));
      canvas.resize(
        Math.max(rule.minWidth, Math.min(rule.maxWidth, Math.round(w * scale))),
        Math.max(rule.minHeight, Math.min(rule.maxHeight, Math.round(h * scale))),
      );

      // Keep QR edges lossless. Other images try WebP first and then PNG.
      if (kind !== "support_qr") {
        for (const quality of [0.86, 0.76, 0.66, 0.56]) {
          const webp = await verified(await canvas.encode("image/webp", quality), "image/webp");
          if (webp) return webp;
        }
      }
      const png = await verified(await canvas.encode("image/png"), "image/png");
      if (png) return png;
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
  const { data } = await result(api.uploadAdminCheckoutAsset({
    path: { ownerType, ownerId, kind },
    query: { expected_version: expectedVersion ?? "none" },
    headers: { "Content-Type": asset.mimeType },
    body: new Blob([asset.bytes], { type: asset.mimeType }),
  }));
  if (
    data?.owner_type !== ownerType || data.owner_id !== ownerId || data.asset_kind !== kind ||
    data.mime_type !== asset.mimeType || data.byte_size !== asset.bytes.byteLength ||
    !CHECKOUT_ASSET_VERSION_PATTERN.test(data.version)
  ) {
    throw new Error("未收到对应的素材信息，请刷新后核实发布结果。");
  }
  return data;
}

export async function deleteCheckoutAsset(
  ownerType: CheckoutAssetOwnerType,
  ownerId: string,
  kind: CheckoutAssetKind,
  expectedVersion: string,
): Promise<void> {
  await result(api.deleteAdminCheckoutAsset({
    path: { ownerType, ownerId, kind },
    query: { expected_version: expectedVersion },
  }));
}
