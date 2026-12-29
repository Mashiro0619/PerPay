import { api, result, type CheckoutAssetMetadata } from "@/api/client";
import {
  CHECKOUT_ASSET_VERSION_PATTERN,
  parseCheckoutAssetBytes,
  type CheckoutAssetKind,
  type CheckoutAssetMimeType,
  type CheckoutAssetOwnerType,
} from "../../../src/shared/checkout-asset";
import { convertCheckoutImage } from "./image-canvas";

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

export function processCheckoutAssetFile(
  file: File,
  kind: CheckoutAssetKind,
  signal?: AbortSignal,
): Promise<ProcessedCheckoutAsset> {
  return convertCheckoutImage(file, kind, bytes => {
    const parsed = parseCheckoutAssetBytes(bytes, kind);
    if (!parsed) return null;
    const { mimeType, width, height } = parsed;
    return { mimeType, bytes, width, height };
  }, signal);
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
