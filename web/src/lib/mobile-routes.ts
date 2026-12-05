import { workspaceScope } from "./workspace-scope";

/**
 * Single source of truth for mobile (< 768px) drill-down / secondary detail routes.
 * On these routes:
 *  - `MobileBottomNav` is hidden so the user gets full vertical height and optional `MobileBottomActionBar`.
 *  - `SiteHeader` left slot shows a native `←` Back button.
 *  - `SiteWorkspaceBar` collapses out of view inside single-site detail routes.
 */
export function isMobileDrillDownRoute(pathname: string, search = ""): boolean {
  const scope = workspaceScope(pathname);
  const local = scope.clientId ? pathname.slice(scope.base.length) || "/" : pathname;
  const parts = local.split("/").filter(Boolean);

  if (parts[0] === "orders" && parts.length >= 2) return true;
  if (parts[0] === "notifications" && parts.length >= 2) return true;
  if (parts[0] === "reconciliation" && parts.length >= 3) return true;
  if (parts[0] === "ledger" && parts.length >= 2) return true;
  if (parts[0] === "audit" && parts.length >= 2) return true;
  if (parts[0] === "test-payment") return true;

  if (scope.clientId) {
    // Fullscreen display studio hides bottom nav too.
    if (parts[0] === "settings" && parts[1] === "display") return true;
  } else {
    if (parts[0] === "sites" && (parts[1] === "new" || parts[1] === "defaults")) return true;
    if (parts[0] === "settings") {
      if (parts[1] === "accounts" && parts.length >= 3) return true;
      if (parts[1] === "archives") return true;
      if (parts[1] === "backup" && parts.length >= 3) return true;
      if (parts[1] === "security" && parts.length >= 3) return true;
      if (parts[1] === "onboarding") return true;
    }
  }

  // Mobile inline triage view inside WorkItems (`?selected=TYPE:ID`) behaves as a drill-down detail screen.
  if (parts[0] === "work-items" && parts.length === 1 && search) {
    const selected = new URLSearchParams(search).get("selected");
    if (selected && selected.trim().length > 0) return true;
  }

  return false;
}

/** True when on a single-site detail record route (hide `SiteWorkspaceBar` below `md`). */
export function isSingleSiteDetailRoute(pathname: string, search = ""): boolean {
  const scope = workspaceScope(pathname);
  if (!scope.clientId) return false;
  return isMobileDrillDownRoute(pathname, search);
}
