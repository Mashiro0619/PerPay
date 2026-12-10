import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { apiSiteQueryParam, parseMultiSiteParam } from "@/lib/site-filter";
import { api, result } from "./client";
import type {
  AuditCategory,
  AuditEventDetail,
  AuditEventPage,
  AuditFilters,
  AuditMetadata,
  AuditSource,
} from "../../../src/shared/audit";

export const AUDIT_FILTER_KEYS = [
  "source", "category", "action", "outcome", "actor_type", "site_id",
  "source_address", "created_from", "created_to", "q",
] as const satisfies readonly (keyof Omit<AuditFilters, "deduplicate_http">)[];

export const AUDIT_ACTIVITY_ONLY_CATEGORIES = new Set<AuditCategory>(["requests", "background"]);

/** Whether the user enabled routine HTTP requests and background tasks in the unified view. */
export function isAuditActivityIncluded(search: URLSearchParams): boolean {
  if (search.get("include_activity") === "1") return true;
  if (search.get("source") === "activity") return true;
  const category = search.get("category") as AuditCategory | null;
  return Boolean(category && AUDIT_ACTIVITY_ONLY_CATEGORIES.has(category));
}

/** URL values are validated by the API; only declared filter keys leave the page. */
export function readAuditFilters(search: URLSearchParams): AuditFilters {
  const entries: Array<readonly [string, string]> = [];
  for (const key of AUDIT_FILTER_KEYS) {
    const raw = search.get(key)?.trim();
    if (!raw) continue;
    if (key === "site_id") {
      const normalized = apiSiteQueryParam(parseMultiSiteParam(raw));
      if (normalized) entries.push([key, normalized]);
      continue;
    }
    entries.push([key, raw]);
  }
  const filters = Object.fromEntries(entries) as AuditFilters;
  const includeActivity = isAuditActivityIncluded(search);
  if (!includeActivity) {
    return { ...filters, source: "core" };
  }
  if (filters.source) return filters;
  if (filters.category === "requests" || filters.action === "http.request") {
    return { ...filters, source: "activity" };
  }
  return { ...filters, deduplicate_http: true };
}

export const auditMetadataKey = ["audit-metadata"] as const;
export function auditMetadataQuery() {
  return queryOptions({
    queryKey: auditMetadataKey,
    queryFn: ({ signal }): Promise<{ data: AuditMetadata }> => result(api.getAuditMetadata({ signal })),
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
}

export function auditListKey(filters: AuditFilters) {
  return ["audit-events", JSON.stringify(filters)] as const;
}

export function auditEventsQuery(filters: AuditFilters, cursor?: string) {
  return queryOptions({
    queryKey: [...auditListKey(filters), cursor ?? null],
    queryFn: ({ signal }): Promise<AuditEventPage> => result(api.listAuditEvents({
      signal,
      query: { ...filters, limit: 50, ...(cursor ? { cursor } : {}) },
    })),
    placeholderData: keepPreviousData,
    // Keep the active page snapshot stable during focus changes, but always fetch fresh
    // rows when the user navigates back to the audit log page.
    staleTime: Infinity,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

export function auditEventQuery(source: AuditSource, eventId: string) {
  return queryOptions({
    queryKey: ["audit-event", source, eventId],
    queryFn: ({ signal }): Promise<{ data: AuditEventDetail }> => result(api.getAuditEvent({
      signal, path: { source, event_id: eventId },
    })),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
}
