import { withinUtf8Limit } from "./text.ts";

/** Shared by the settings API and admin UI; never verifies the recipient account. */
export const MAX_COLLECTION_CODE_PAYLOAD_BYTES = 2_331;
const COLLECTION_CODE_PATTERN = /^https?:\/\/qr\.alipay\.com\/([A-Za-z0-9_-]+)(?:\?[^#]*)?$/i;

export function collectionCodeError(value: string): string | null {
  if (!withinUtf8Limit(value, MAX_COLLECTION_CODE_PAYLOAD_BYTES)) {
    return "收款码链接过长，请核对是否为正常的支付宝收款码。";
  }
  // Alipay's original QR links may use uppercase characters or HTTP. Preserve
  // the payload exactly; do not turn arbitrary URLs or app-launch links into codes.
  if (/[\ud800-\udfff]/u.test(value) || /[\s\u0000-\u001f\u007f\\]/u.test(value) ||
      !COLLECTION_CODE_PATTERN.test(value)) {
    return "请使用支付宝收款码，内容应为 qr.alipay.com 开头的完整收款链接。";
  }
  return null;
}

/** The path identifies the collection code; its original link stays unchanged. */
export function collectionCodeId(value: string): string | null {
  return COLLECTION_CODE_PATTERN.exec(value)?.[1] ?? null;
}

/** Build the Alipay scan-intent scheme URL for a validated qr.alipay.com payload. */
export function alipayQrLaunchUrl(value: string): string | null {
  if (collectionCodeError(value) !== null) return null;
  return `alipays://platformapi/startapp?saId=10000007&qrcode=${encodeURIComponent(value)}`;
}
