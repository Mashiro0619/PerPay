import { isValidWebhookDnsHostname } from "./public-address.ts";

export function isMerchantHttpsUrl(value: string, url: URL): boolean {
  return url.protocol === "https:" &&
    url.username === "" && url.password === "" &&
    !value.includes("#") && !value.endsWith("?") && url.hash === "" &&
    isValidWebhookDnsHostname(url.hostname) &&
    !/%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(`${url.pathname}${url.search}`);
}

export function normalizeMerchantUrl(
  value: string,
  allowedOrigin: string | null,
  maximumBytes: number,
): { url: string } | { error: "invalid" | "not_allowed" } {
  if (value !== value.trim() || Buffer.byteLength(value) > maximumBytes || /\p{Cc}/u.test(value)) {
    return { error: "invalid" };
  }
  const url = URL.parse(value);
  if (!url) return { error: "invalid" };
  if (!isMerchantHttpsUrl(value, url) || url.origin !== allowedOrigin) {
    return { error: "not_allowed" };
  }
  if (Buffer.byteLength(url.href) > maximumBytes) return { error: "invalid" };
  return { url: url.href };
}
