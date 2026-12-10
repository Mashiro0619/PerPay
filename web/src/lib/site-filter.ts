/**
 * Shared helpers for multi-site URL query params and API request scoping.
 * Preserves 100% backward compatibility with single-site bookmarks (`?site=site_a`).
 */

export function parseMultiSiteParam(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const segment of raw.split(",")) {
    const trimmed = segment.trim();
    if (!trimmed || trimmed === "ALL" || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function serializeMultiSiteParam(ids: readonly string[]): string | undefined {
  const unique = parseMultiSiteParam(ids.join(","));
  return unique.length > 0 ? unique.join(",") : undefined;
}

/** Canonical lexicographically sorted comma-separated string for GET list queries & cache keys. */
export function apiSiteQueryParam(ids: readonly string[]): string | undefined {
  const unique = parseMultiSiteParam(ids.join(",")).sort();
  return unique.length > 0 ? unique.join(",") : undefined;
}

/** Canonical site scope object for POST JSON bodies (`api_client_id` for 1, `api_client_ids` for 2+). */
export function apiSiteBodyScope(
  ids: readonly string[],
): { api_client_id?: string; api_client_ids?: string[] } {
  const unique = parseMultiSiteParam(ids.join(",")).sort();
  if (unique.length === 0) return {};
  if (unique.length === 1) return { api_client_id: unique[0]! };
  return { api_client_ids: unique };
}
