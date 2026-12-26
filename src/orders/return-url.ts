import { normalizeMerchantUrl } from "../infrastructure/network/merchant-url.ts";
import { MAX_RETURN_URL_BYTES } from "./model.ts";

export type ReturnUrlErrorCode = "return_url_invalid" | "return_url_not_allowed";

export class ReturnUrlError extends Error {
  readonly code: ReturnUrlErrorCode;

  constructor(code: ReturnUrlErrorCode) {
    super(code);
    this.name = "ReturnUrlError";
    this.code = code;
  }
}

/**
 * Normalizes a browser return target and pins it to the configured merchant
 * origin. The returned value is safe to render as an escaped anchor href.
 */
export function prepareReturnUrl(value: string, allowedOrigin: string | null): string {
  const target = normalizeMerchantUrl(value, allowedOrigin, MAX_RETURN_URL_BYTES);
  if ("error" in target) throw new ReturnUrlError(`return_url_${target.error}`);
  return target.url;
}
