import { useEffect, useState } from "react";
import { parseCheckoutLogoBytes, parseCheckoutLogoPngStructure } from "../../../src/shared/checkout-logo";
import { convertCheckoutImage } from "./image-canvas";

export function processCheckoutLogoFile(file: File, signal?: AbortSignal): Promise<string> {
  return convertCheckoutImage(file, "logo", bytes =>
    parseCheckoutLogoBytes(bytes) ? btoa(String.fromCharCode(...bytes)) : null, signal);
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
