import { useEffect, useRef } from "react";
import { parseCheckoutLogoPngStructure } from "../../../src/shared/checkout-logo";

function base64ToBytes(base64: string): Uint8Array | null {
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

/**
 * Renders a structurally validated PNG base64 string onto a <canvas> via
 * createImageBitmap(new Blob([bytes], { type: "image/png" })).
 * Avoids `img-src data:` / `blob:` so strict `img-src 'self'` CSP stays intact.
 */
export function LogoPngCanvas({
  base64,
  alt = "",
  fit = "contain",
  className,
}: {
  base64: string;
  alt?: string;
  fit?: "contain" | "cover";
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const meta = parseCheckoutLogoPngStructure(base64);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !meta || typeof createImageBitmap !== "function") return;
    const bytes = base64ToBytes(base64);
    if (!bytes) return;

    let cancelled = false;
    let bitmap: ImageBitmap | null = null;
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "image/png" });

    void createImageBitmap(blob)
      .then((decoded) => {
        if (cancelled) {
          decoded.close();
          return;
        }
        bitmap = decoded;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
        const rect = canvas.getBoundingClientRect();
        const cssW = rect.width > 0 ? rect.width : decoded.width;
        const cssH = rect.height > 0 ? rect.height : decoded.height;
        const targetW = Math.max(1, Math.round(cssW * dpr));
        const targetH = Math.max(1, Math.round(cssH * dpr));

        canvas.width = targetW;
        canvas.height = targetH;
        ctx.clearRect(0, 0, targetW, targetH);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";

        const scale =
          fit === "cover"
            ? Math.max(targetW / decoded.width, targetH / decoded.height)
            : Math.min(targetW / decoded.width, targetH / decoded.height);
        const drawW = decoded.width * scale;
        const drawH = decoded.height * scale;
        const dx = (targetW - drawW) / 2;
        const dy = (targetH - drawH) / 2;
        ctx.drawImage(decoded, dx, dy, drawW, drawH);
      })
      .catch(() => {
        // Ignore malformed or undecodable image frames.
      });

    return () => {
      cancelled = true;
      bitmap?.close();
    };
  }, [base64, fit, meta]);

  if (!meta) return null;

  return (
    <canvas
      ref={canvasRef}
      width={meta.width}
      height={meta.height}
      role={alt ? "img" : undefined}
      aria-label={alt || undefined}
      aria-hidden={alt ? undefined : true}
      className={className}
    />
  );
}
