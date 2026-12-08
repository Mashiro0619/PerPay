import type { AdminWorkItem } from "@/api/client";

export function siteBasePath(clientId: string | null | undefined): string {
  return clientId ? `/sites/${encodeURIComponent(clientId)}` : "";
}

export function scopedPath(path: string, clientId: string | null | undefined): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  if (!clientId) return normalized;
  if (normalized === "/") return siteBasePath(clientId);
  return `${siteBasePath(clientId)}${normalized}`;
}

const RESERVED_SITE_SEGMENTS = new Set(["new", "defaults", "settings"]);

/** Extract current site scope `clientId` when browsing `/sites/:clientId/**` (excluding reserved segments). */
export function extractSiteScope(pathname: string): string | null {
  const match = /^\/sites\/([^/]+)(?:\/|$)/.exec(pathname);
  if (!match?.[1]) return null;
  let raw: string;
  try {
    raw = decodeURIComponent(match[1]);
  } catch {
    return null;
  }
  if (RESERVED_SITE_SEGMENTS.has(raw)) return null;
  return raw;
}

/** Strip leading `/sites/:clientId` prefix when inside a site scope, returning the inner pathname (`/` for site root). */
export function stripSiteScope(pathname: string): string {
  const currentSite = extractSiteScope(pathname);
  if (!currentSite) return pathname || "/";
  const match = /^\/sites\/[^/]+(.*)$/.exec(pathname);
  const rest = match?.[1] ?? "";
  return rest.length > 0 ? rest : "/";
}

/** Map current pathname to the matching route when switching between global and a specific site. */
export function switchScopePath(pathname: string, nextClientId: string | null): string {
  const fromSite = extractSiteScope(pathname);
  const sub = stripSiteScope(pathname);

  if (nextClientId === null) {
    if (sub === "/" || sub === "") return "/";
    if (sub.startsWith("/orders")) return "/orders";
    if (sub.startsWith("/work-items")) return "/work-items";
    if (sub.startsWith("/notifications")) return "/notifications";
    if (sub.startsWith("/reconciliation")) return "/work-items";
    if (sub.startsWith("/settings")) return "/sites";
    return "/";
  }

  const base = siteBasePath(nextClientId);
  if (sub === "/" || sub === "" || sub === "/sites") return base;
  if (sub.startsWith("/orders")) return `${base}/orders`;
  if (sub.startsWith("/work-items")) return `${base}/work-items`;
  if (sub.startsWith("/notifications")) return `${base}/notifications`;
  if (fromSite && sub.startsWith("/settings")) {
    if (sub === "/settings/checkout" || sub === "/settings/display") {
      return `${base}/settings/checkout`;
    }
    if (
      sub === "/settings/integration" ||
      sub === "/settings/collection" ||
      sub === "/settings/policy" ||
      sub === "/settings/orders"
    ) {
      return `${base}${sub}`;
    }
    return `${base}/settings`;
  }
  return base;
}

export function workItemDetailPath(
  item: Pick<AdminWorkItem, "type" | "resource_id">,
  clientId?: string | null,
): string {
  if (item.type === "NOTIFICATION_FAILURE") {
    return scopedPath(`/notifications/${encodeURIComponent(item.resource_id)}`, clientId);
  }
  if (item.type === "LEDGER_CONFLICT") {
    return `/reconciliation/conflicts/${encodeURIComponent(item.resource_id)}`;
  }
  return scopedPath(`/reconciliation/exceptions/${encodeURIComponent(item.resource_id)}`, clientId);
}

/** Check if a raw `?next=` redirect target is safe to navigate within the admin router. */
export function safeNextPath(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) return "/";
  if (/^\/(?:login|setup)(?:[/?#]|$)/.test(raw)) return "/";
  return raw;
}
