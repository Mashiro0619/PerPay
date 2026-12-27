export function checkImageFileSize(file: File, limitMB: number) {
  if (file.size === 0) throw new Error("图片为空，请重新选择。");
  if (file.size > limitMB * 1024 * 1024) throw new Error(`原始图片不能超过 ${limitMB} MB。`);
}

export async function decodeImage(file: File, unsupported: string) {
  if (typeof createImageBitmap !== "function") throw new Error(unsupported);
  try {
    return await createImageBitmap(file);
  } catch {
    throw new Error("无法解析该图片，请使用 PNG、JPG 或 WebP 格式。");
  }
}

export function imageCanvas(bitmap: ImageBitmap) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("当前浏览器无法处理图片。");

  return {
    resize(width: number, height: number) {
      // Setting either dimension clears the canvas and resets the drawing state.
      canvas.width = width;
      canvas.height = height;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, 0, 0, width, height);
    },
    encode(type: "image/png" | "image/webp", quality?: number) {
      return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
    },
  };
}
