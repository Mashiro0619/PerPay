const PRIVATE_ROUTE_SEGMENTS = new Set([
  "accounts",
  "settings",
  "sites",
  "test-payment",
  "login",
  "setup",
]);

// Decode each segment once. Only static route names are case-insensitive.
export function decodeRouteSegment(value: string): string | null {
  try {
    return value.includes("%") ? decodeURIComponent(value) : value;
  } catch {
    return null;
  }
}

/**
 * Normalizes an app-relative route path (stripping query/hash, collapsing leading slashes,
 * lowercasing) and returns true when it belongs to a sensitive surface whose pixels must
 * never be snapshotted by `document.startViewTransition`.
 */
export function isPrivateRoute(pathname: string): boolean {
  const [first] = pathname.replace(/^\/+/, "").split(/[/?#]/, 1);
  const section = decodeRouteSegment(first ?? "");
  return section === null || PRIVATE_ROUTE_SEGMENTS.has(section.toLowerCase());
}

/**
 * Strips the configured SPA base path (e.g. `/admin/`) from `window.location.pathname`
 * case-insensitively, falling back to `"/"`.
 */
export function stripAdminBasePath(
  pathname: string,
  baseUrl: string = import.meta.env?.BASE_URL ?? "/admin/",
): string {
  const clean = pathname.split(/[?#]/, 1)[0] ?? "";
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  if (normalizedBase && normalizedBase !== "/") {
    const lowerClean = clean.toLowerCase();
    const lowerBase = normalizedBase.toLowerCase();
    if (lowerClean === lowerBase) return "/";
    if (lowerClean.startsWith(lowerBase + "/")) {
      return clean.slice(normalizedBase.length) || "/";
    }
  }
  return clean || "/";
}

/**
 * Detects currently mounted sensitive overlays or unauthenticated auth screens
 * rendered over arbitrary routes (e.g. `<AuthShell adminAuth>` at `/admin/` or `TestPaymentDialog`).
 */
export function hasPrivateSurfaceOpen(): boolean {
  if (typeof document === "undefined") return false;
  return document.querySelector("[data-admin-auth], [data-private-surface]") !== null;
}
