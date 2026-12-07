import { Navigate, useLocation } from "react-router";

/** Redirect legacy `/reconciliation` links into unified `/ledger?tab=exceptions`. */
export function ReconciliationPage() {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  if (!params.get("tab")) {
    params.set("tab", "exceptions");
  }
  return <Navigate to={`/ledger?${params.toString()}`} replace />;
}
