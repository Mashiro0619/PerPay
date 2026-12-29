import { CHECKOUT_ASSET_RULES, type CheckoutAssetKind, type CheckoutAssetRule } from "../../../src/shared/checkout-asset";
import { CHECKOUT_LOGO_MAX_BYTES, CHECKOUT_LOGO_MAX_DIMENSION, CHECKOUT_LOGO_MIN_DIMENSION } from "../../../src/shared/checkout-logo";

const logoEdges = [CHECKOUT_LOGO_MAX_DIMENSION, 192, 160, 128, 96, 64, 48];
const assetScales = [1, 0.85, 0.72, 0.6, 0.5];
const photoQualities = [0.86, 0.76, 0.66, 0.56, undefined];
const lossless = [undefined];

function targetSize(image: ImageBitmap, rule: CheckoutAssetRule | null, step: number) {
  const maxWidth = rule ? Math.round(rule.recommendedWidth * step) : step;
  const maxHeight = rule ? Math.round(rule.recommendedHeight * step) : step;
  const ratio = Math.min(1, maxWidth / image.width, maxHeight / image.height);
  const w = Math.round(image.width * ratio);
  const h = Math.round(image.height * ratio);
  if (!rule) return {
    width: Math.max(CHECKOUT_LOGO_MIN_DIMENSION, w),
    height: Math.max(CHECKOUT_LOGO_MIN_DIMENSION, h),
  };
  // Upscale small assets to the minimum, then clamp extreme aspect ratios.
  const scale = Math.max(1, rule.minWidth / Math.max(1, w), rule.minHeight / Math.max(1, h));
  return {
    width: Math.max(rule.minWidth, Math.min(rule.maxWidth, Math.round(w * scale))),
    height: Math.max(rule.minHeight, Math.min(rule.maxHeight, Math.round(h * scale))),
  };
}

/** Keep a compliant original, otherwise try smaller encodings until the same byte validator accepts one. */
export async function convertCheckoutImage<T>(
  file: File,
  kind: CheckoutAssetKind | "logo",
  accept: (bytes: Uint8Array<ArrayBuffer>) => T | null,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  const rule = kind === "logo" ? null : CHECKOUT_ASSET_RULES[kind];
  const limitMB = rule ? 10 : 5;
  const maxBytes = rule?.maxBytes ?? CHECKOUT_LOGO_MAX_BYTES;
  if (file.size === 0) throw new Error("图片为空，请重新选择。");
  if (file.size > limitMB * 1024 * 1024) throw new Error(`原始图片不能超过 ${limitMB} MB。`);

  async function read(blob: Blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    signal?.throwIfAborted();
    return accept(bytes);
  }

  if (file.size <= maxBytes && (file.type === "image/png" || (rule && file.type === "image/webp"))) {
    const direct = await read(file);
    if (direct !== null) return direct;
    signal?.throwIfAborted();
  }
  if (typeof createImageBitmap !== "function") {
    throw new Error(rule
      ? `请上传 ${rule.minWidth}–${rule.maxWidth}×${rule.minHeight}–${rule.maxHeight}px、不超过 ${Math.round(maxBytes / 1024)} KB 的静态 PNG 或 WebP 图片。`
      : "请上传 16×16 至 256×256 像素、不超过 24 KB 的静态 PNG 图片。");
  }

  let image: ImageBitmap;
  try {
    image = await createImageBitmap(file);
  } catch {
    throw new Error("无法解析该图片，请使用 PNG、JPG 或 WebP 格式。");
  }
  try {
    signal?.throwIfAborted();
    if (!rule && Math.min(image.width, image.height) < CHECKOUT_LOGO_MIN_DIMENSION) {
      throw new Error(`图片尺寸过小，宽高均需至少 ${CHECKOUT_LOGO_MIN_DIMENSION} 像素。`);
    }
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("当前浏览器无法处理图片。");

    // Re-encode logos and support codes losslessly. Photos try WebP before PNG.
    const qualities = rule && kind !== "support_qr" ? photoQualities : lossless;
    for (const step of rule ? assetScales : logoEdges) {
      const { width, height } = targetSize(image, rule, step);
      canvas.width = width;
      canvas.height = height;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(image, 0, 0, width, height);
      for (const quality of qualities) {
        signal?.throwIfAborted();
        const type = quality === undefined ? "image/png" : "image/webp";
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, quality));
        signal?.throwIfAborted();
        if (!blob || blob.size > maxBytes || (rule && blob.type !== type)) continue;
        const result = await read(blob);
        if (result !== null) return result;
      }
    }
    throw new Error(rule
      ? `图片压缩后仍超过 ${Math.round(maxBytes / 1024)} KB 限制，请使用更简洁的图片或手动压缩后重试。`
      : "压缩后仍超过 24 KB 限制，请使用更简洁的 Logo 图片或手动压缩为 PNG。");
  } finally {
    image.close();
  }
}
