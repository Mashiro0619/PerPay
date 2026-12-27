// SPDX-License-Identifier: MIT

import { fileURLToPath } from "node:url";
import { renderQrCodeSvg } from "../src/shared/qr-svg.ts";
import { expect, test } from "./fixtures";

test("rounded payment codes decode after Chromium rasterizes the actual SVG", async ({ page }) => {
  await page.addScriptTag({ path: fileURLToPath(import.meta.resolve("jsqr")) });
  const short = "https://qr.alipay.com/fkx19283746501928374650";
  const dense = "https://qr.alipay.com/0AKuQMiq8smSYEWOgk_e4wyaocCCcoayw4e_kgOWEYSms8qiMQuKA";
  for (const [payload, centerBadge] of [
    [short, "none"], [short, "alipay"], [short, "logo"], [dense, "alipay"],
  ] as const) {
    const svg = renderQrCodeSvg(payload, { dotStyle: "rounded", centerBadge, fgColor: "#1677ff" });
    const results = await page.evaluate(async source => {
      const decode = (window as typeof window & { jsQR: typeof import("jsqr").default }).jsQR;
      const image = new Image();
      image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(source);
      await image.decode();
      // Match the integer scaling used by useQrDownload as well as on-screen sizes.
      const pngSize = image.naturalWidth * Math.max(1, Math.ceil(960 / image.naturalWidth));
      return [image.naturalWidth, 164, 192, 200, 224, 256, pngSize].map(size => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = size;
        const context = canvas.getContext("2d")!;
        if (size === pngSize) context.imageSmoothingEnabled = false;
        context.drawImage(image, 0, 0, size, size);
        const { data } = context.getImageData(0, 0, size, size);
        return { size, decoded: decode(data, size, size)?.data };
      });
    }, svg);
    for (const { size, decoded } of results) {
      expect.soft(decoded, `${centerBadge}, ${payload.length} characters at ${size}px`).toBe(payload);
    }
  }
});
