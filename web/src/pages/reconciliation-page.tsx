import { Navigate, useLocation } from "react-router";

/** Redirect legacy `/reconciliation` links into `/work-items` (or `/ledger?tab=matches`). */
export function ReconciliationPage() {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const tab = params.get("tab");
  if (tab === "matches") {
    return <Navigate to="/ledger?tab=matches" replace />;
  }
  if (tab === "conflicts") {
    return <Navigate to="/work-items?type=LEDGER_CONFLICT" replace />;
  }
  if (tab === "exceptions") {
    return <Navigate to="/work-items?type=FINANCIAL_EXCEPTION" replace />;
  }
  return <Navigate to="/work-items" replace />;
}
