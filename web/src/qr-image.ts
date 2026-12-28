import { MAX_COLLECTION_CODE_PAYLOAD_BYTES } from "../../src/shared/collection-code.ts";
import { withinCodePointLimit, withinUtf8Limit } from "../../src/shared/text.ts";

const maximumFileBytes = 10 * 1024 * 1024;
const maximumPixels = 24_000_000;
const maximumImageEdge = 8192;

async function yieldToMain(): Promise<void> {
  const sched = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (typeof sched?.yield === "function") {
    await sched.yield();
    return;
  }
  await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
}

export const qrImageAccept = "image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp";

export async function decodeQrImage(file: File, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) &&
    !(file.type === "" && /\.(png|jpe?g|webp)$/i.test(file.name))) {
    throw new Error("请选择 PNG、JPG 或 WebP 图片。");
  }
  if (file.size === 0) throw new Error("图片为空，请重新选择。");
  if (file.size > maximumFileBytes) throw new Error("图片不能超过 10 MB，请压缩或裁剪后重试。");
  if (typeof createImageBitmap !== "function") throw new Error("当前浏览器不支持图片识别，请更新浏览器或手动粘贴收款码内容。");

  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file); }
  catch (error) { throw new Error("无法读取图片，请重新导出为 PNG、JPG 或 WebP 后重试。", { cause: error }); }
  const canvas = document.createElement("canvas");
  try {
    signal.throwIfAborted();
    const longestEdge = Math.max(bitmap.width, bitmap.height);
    if (!bitmap.width || !bitmap.height || longestEdge > maximumImageEdge || bitmap.width * bitmap.height > maximumPixels) {
      throw new Error("图片尺寸过大或无效，请裁剪到二维码区域后重试。");
    }
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("当前浏览器无法读取图片，请换一个浏览器或手动粘贴收款码内容。");
    const { default: readQr } = await import("jsqr").catch((error) => {
      throw new Error("识别组件加载失败，请重试或手动粘贴收款码内容。", { cause: error });
    });
    for (const edge of [1024, 2048]) {
      await yieldToMain();
      signal.throwIfAborted();
      const scale = Math.min(1, edge / longestEdge);
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const image = context.getImageData(0, 0, canvas.width, canvas.height);
      const code = readQr(image.data, image.width, image.height, { inversionAttempts: "attemptBoth" });
      if (code) {
        const payload = code.data;
        if (withinCodePointLimit(payload, 7) || /[\ud800-\udfff]/u.test(payload) ||
          payload !== payload.trim() || /[\u0000-\u001f\u007f]/.test(payload)) {
          throw new Error("二维码内容格式不正确，请换一张收款码图片。");
        }
        if (!withinUtf8Limit(payload, MAX_COLLECTION_CODE_PAYLOAD_BYTES)) {
          throw new Error("收款码链接过长，请换一张收款码图片。");
        }
        return payload;
      }
      if (longestEdge <= edge) break;
    }
    throw new Error("未识别到二维码，请上传清晰、完整的二维码图片。");
  } finally {
    bitmap.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}
