const dnsLabel = /^(?:[a-z0-9]|[a-z0-9][a-z0-9-]{0,61}[a-z0-9])$/i;

// URL canonicalizes IDNs to ASCII and IPv4 literals to dotted decimal.
export function isWebhookOrigin(url: URL): boolean {
  const host = url.hostname;
  return url.protocol === "https:" && !url.username && !url.password && !url.port &&
    url.pathname === "/" && !url.search && !url.hash &&
    host.length <= 253 && host.includes(".") && !/^\d+\.\d+\.\d+\.\d+$/.test(host) &&
    host.split(".").every((label) => dnsLabel.test(label));
}

export function validatePublicHttpsOrigin(raw: string | null | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  try {
    return isWebhookOrigin(new URL(value))
      ? null
      : "请填写公网 HTTPS 域名，不带端口、路径或参数。";
  } catch {
    return "请填写以 https:// 开头的域名。";
  }
}
