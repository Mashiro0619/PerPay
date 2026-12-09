import { MAX_COLLECTION_CODE_PAYLOAD_BYTES } from "../../orders/collection-profile.ts";
import {
  DEFAULT_CHECKOUT_QR_CENTER_BADGE,
  DEFAULT_CHECKOUT_QR_DOT_STYLE,
} from "../../shared/checkout-display.ts";
import { calibrateQrForegroundColor } from "../../shared/checkout-theme-color.ts";
import { renderQrCodeSvg, type QrSvgRenderOptions } from "../../shared/qr-svg.ts";

export type CollectionCodeRenderOptions = QrSvgRenderOptions;

export class CollectionCodeRenderError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "CollectionCodeRenderError";
  }
}

export class CollectionCodeSvgCache {
  readonly #entries = new Map<string, string>();
  readonly #maxEntries: number;
  readonly #renderer: (payload: string, options?: CollectionCodeRenderOptions) => string;

  constructor(
    maxEntries = 24,
    renderer: (payload: string, options?: CollectionCodeRenderOptions) => string = renderCollectionCodeSvg,
  ) {
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > 128) {
      throw new RangeError("collection code cache size is invalid");
    }
    this.#maxEntries = maxEntries;
    this.#renderer = renderer;
  }

  render(payload: string, options?: CollectionCodeRenderOptions): string {
    const dotStyle = options?.dotStyle ?? DEFAULT_CHECKOUT_QR_DOT_STYLE;
    const centerBadge = options?.centerBadge ?? DEFAULT_CHECKOUT_QR_CENTER_BADGE;
    const fgColor = options?.fgColor ? calibrateQrForegroundColor(options.fgColor) : null;
    const cacheKey = `${payload}\0${dotStyle}\0${centerBadge}\0${fgColor ?? ""}`;
    const cached = this.#entries.get(cacheKey);
    if (cached !== undefined) {
      this.#entries.delete(cacheKey);
      this.#entries.set(cacheKey, cached);
      return cached;
    }

    const svg = this.#renderer(payload, { dotStyle, centerBadge, fgColor });
    this.#entries.set(cacheKey, svg);
    if (this.#entries.size > this.#maxEntries) {
      const oldest = this.#entries.keys().next().value;
      if (oldest !== undefined) this.#entries.delete(oldest);
    }
    return svg;
  }
}

export function renderCollectionCodeSvg(
  payload: string,
  options?: CollectionCodeRenderOptions,
): string {
  if (
    !payload.isWellFormed() ||
    Buffer.byteLength(payload, "utf8") > MAX_COLLECTION_CODE_PAYLOAD_BYTES
  ) {
    throw new CollectionCodeRenderError("collection code payload exceeds the supported QR capacity");
  }

  try {
    return renderQrCodeSvg(payload, options);
  } catch (error) {
    throw new CollectionCodeRenderError("collection code QR generation failed", { cause: error });
  }
}
