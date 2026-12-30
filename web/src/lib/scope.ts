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

const RESERVED_SITE_SEGMENTS = new Set(["new", "defaults"]);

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
  returnLabel?: string,
) {
  return { kind, title, base, path: `${base}/:${parameter}`, parameter, scope, returnLabel };
}

// Standalone pages, related-detail drawers and links use the same paths and site scopes.
export const detailRoutes = [
  detailRoute("order", "订单详情", "/orders", "orderId", "both", "返回订单"),
  detailRoute("delivery", "通知详情", "/notifications", "deliveryId", "both", "返回通知"),
  detailRoute("ledger", "流水详情", "/ledger", "ledgerEntryId", "global", "返回流水"),
  detailRoute("evidence", "流水详情", "/reconciliation/ledger", "ledgerEntryId", "both", "返回流水"),
  detailRoute("match", "匹配详情", "/reconciliation/matches", "paymentMatchId", "both", "返回匹配"),
  detailRoute("candidate", "自动匹配候选项", "/reconciliation/candidates", "candidateId", "both", "返回候选记录"),
  detailRoute("exception", "账务异常", "/reconciliation/exceptions", "exceptionId", "both", "返回异常"),
  detailRoute("conflict", "账本冲突", "/reconciliation/conflicts", "conflictId", "global", "返回冲突"),
  detailRoute("audit", "审计详情", "/audit/:source", "eventId", "global"),
];

export function detailTarget(
  kind: Exclude<(typeof detailRoutes)[number]["kind"], "audit" | "evidence">,
  id: string,
  siteId?: string | null,
  orderId?: string | null,
) {
  // A site can open the evidence for its order, never the global ledger record.
  const page = kind === "ledger" && siteId ? "evidence" : kind;
  const route = detailRoutes.find((item) => item.kind === page)!;
  const path = `${route.base}/${encodeURIComponent(id)}`;
  const query = page === "evidence" && orderId != null ? `?order_id=${encodeURIComponent(orderId)}` : "";
  return {
    to: scopedPath(path + query, route.scope === "both" ? siteId : null),
    returnLabel: route.returnLabel,
  };
}

export function workItemDetailPath(
  item: Pick<AdminWorkItem, "type" | "resource_id">,
  clientId?: string | null,
): string {
  const kind = item.type === "NOTIFICATION_FAILURE"
    ? "delivery"
    : item.type === "LEDGER_CONFLICT"
      ? "conflict"
      : "exception";
  return detailTarget(kind, item.resource_id, clientId).to;
}

/** Check if a raw `?next=` redirect target is safe to navigate within the admin router. */
export function safeNextPath(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) return "/";
  if (/^\/(?:login|setup)(?:[/?#]|$)/.test(raw)) return "/";
  return raw;
}
