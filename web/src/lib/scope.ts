import type { AdminWorkItem } from "@/api/client";
import { decodeRouteSegment } from "./private-routes";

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

// Only route names are case insensitive. Leave record IDs escaped for React Router.
function normalizeSection(pathname: string): string {
  if (!/^\/[^/]*[%A-Z]/.test(pathname)) return pathname;
  return pathname.replace(/^\/([^/]+)/, (part, name: string) => {
    const section = decodeRouteSegment(name);
    return section && /^[a-z-]+$/i.test(section) ? `/${section.toLowerCase()}` : part;
  });
}

export function splitSiteScope(pathname: string) {
  const path = normalizeSection(pathname);
  const match = /^\/sites\/([^/]+)(.*)$/.exec(path);
  const siteId = match?.[1] ? decodeRouteSegment(match[1]) : null;
  if (!siteId || RESERVED_SITE_SEGMENTS.has(siteId)) return { siteId: null, sub: path || "/" };
  return { siteId, sub: normalizeSection(match?.[2] || "/") };
}

export function extractSiteScope(pathname: string): string | null {
  return splitSiteScope(pathname).siteId;
}

export function stripSiteScope(pathname: string): string {
  return splitSiteScope(pathname).sub;
}

/** Map current pathname to the matching route when switching between global and a specific site. */
export function switchScopePath(pathname: string, nextClientId: string | null): string {
  const { siteId: fromSite, sub } = splitSiteScope(pathname);
  const base = siteBasePath(nextClientId);
  for (const list of ["/orders", "/work-items", "/notifications"]) {
    if (sub.startsWith(list)) return base + list;
  }
  if (nextClientId === null) {
    if (sub.startsWith("/reconciliation")) return "/work-items";
    return sub.startsWith("/settings") ? "/sites" : "/";
  }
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

function detailRoute<K extends string>(
  kind: K,
  title: string,
  base: string,
  parameter: string,
  scope: "global" | "both",
) {
  return { kind, title, path: `${base}/:${parameter}`, parameter, scope };
}

// The standalone router and related-detail drawers accept the same site scopes.
export const detailRoutes = [
  detailRoute("order", "订单详情", "/orders", "orderId", "both"),
  detailRoute("delivery", "通知详情", "/notifications", "deliveryId", "both"),
  detailRoute("ledger", "流水详情", "/ledger", "ledgerEntryId", "global"),
  detailRoute("evidence", "流水详情", "/reconciliation/ledger", "ledgerEntryId", "both"),
  detailRoute("match", "匹配详情", "/reconciliation/matches", "paymentMatchId", "both"),
  detailRoute("candidate", "自动匹配候选项", "/reconciliation/candidates", "candidateId", "both"),
  detailRoute("exception", "账务异常", "/reconciliation/exceptions", "exceptionId", "both"),
  detailRoute("conflict", "账本冲突", "/reconciliation/conflicts", "conflictId", "global"),
  detailRoute("audit", "审计详情", "/audit/:source", "eventId", "global"),
];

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
