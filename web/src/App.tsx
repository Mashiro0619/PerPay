import { Component, lazy, Suspense, useEffect, type ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes, useParams } from "react-router";
import { useSystemName } from "@/branding";
import { AppShell } from "@/components/app-shell";
import { ErrorState } from "@/components/error-state";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthProvider, useAuth } from "@/context/auth";
import { WorkspaceProvider, useWorkspace } from "@/context/workspace";
import { AuthPage } from "@/pages/auth-page";

const OverviewPage = lazy(() =>
  import("@/pages/overview-page").then((m) => ({ default: m.OverviewPage })),
);
const WorkItemsPage = lazy(() =>
  import("@/pages/work-items-page").then((m) => ({ default: m.WorkItemsPage })),
);
const OrdersPage = lazy(() =>
  import("@/pages/orders-page").then((m) => ({ default: m.OrdersPage })),
);
const NotificationsPage = lazy(() =>
  import("@/pages/notifications-page").then((m) => ({ default: m.NotificationsPage })),
);
const LedgerPage = lazy(() =>
  import("@/pages/ledger-page").then((m) => ({ default: m.LedgerPage })),
);
const ReconciliationPage = lazy(() =>
  import("@/pages/reconciliation-page").then((m) => ({ default: m.ReconciliationPage })),
);
const OrderDetailPage = lazy(() =>
  import("@/pages/operation-detail-pages").then((m) => ({ default: m.OrderDetailPage })),
);
const NotificationDetailPage = lazy(() =>
  import("@/pages/operation-detail-pages").then((m) => ({ default: m.NotificationDetailPage })),
);
const LedgerDetailPage = lazy(() =>
  import("@/pages/operation-detail-pages").then((m) => ({ default: m.LedgerDetailPage })),
);
const ExceptionDetailPage = lazy(() =>
  import("@/pages/operation-detail-pages").then((m) => ({ default: m.ExceptionDetailPage })),
);
const ConflictDetailPage = lazy(() =>
  import("@/pages/operation-detail-pages").then((m) => ({ default: m.ConflictDetailPage })),
);
const MatchDetailPage = lazy(() =>
  import("@/pages/operation-detail-pages").then((m) => ({ default: m.MatchDetailPage })),
);
const CandidateDetailPage = lazy(() =>
  import("@/pages/operation-detail-pages").then((m) => ({ default: m.CandidateDetailPage })),
);
const ReconciliationLedgerPage = lazy(() =>
  import("@/pages/operation-detail-pages").then((m) => ({ default: m.ReconciliationLedgerPage })),
);
const SitesPage = lazy(() =>
  import("@/pages/sites-page").then((m) => ({ default: m.SitesPage })),
);
const SiteCreatePage = lazy(() =>
  import("@/pages/site-create-page").then((m) => ({ default: m.SiteCreatePage })),
);
const SiteSettingsPage = lazy(() =>
  import("@/pages/site-settings-page").then((m) => ({ default: m.SiteSettingsPage })),
);
const AccountsPage = lazy(() =>
  import("@/pages/accounts-page").then((m) => ({ default: m.AccountsPage })),
);
const AccountDetailPage = lazy(() =>
  import("@/pages/account-detail-page").then((m) => ({ default: m.AccountDetailPage })),
);
const AuditPage = lazy(() =>
  import("@/pages/audit-page").then((m) => ({ default: m.AuditPage })),
);
const AuditDetailPage = lazy(() =>
  import("@/pages/audit-page").then((m) => ({ default: m.AuditDetailPage })),
);
const SystemPage = lazy(() =>
  import("@/pages/system-page").then((m) => ({ default: m.SystemPage })),
);
const SettingsPage = lazy(() =>
  import("@/pages/settings-page").then((m) => ({ default: m.SettingsPage })),
);
const TestPaymentPage = lazy(() =>
  import("@/pages/misc-pages").then((m) => ({ default: m.TestPaymentPage })),
);
const NotFoundPage = lazy(() =>
  import("@/pages/misc-pages").then((m) => ({ default: m.NotFoundPage })),
);

function RouteFallback() {
  return (
    <div className="flex flex-col gap-5 py-4 md:py-6">
      <Skeleton className="h-8 w-44" />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Skeleton className="h-28 rounded-xl" />
        <Skeleton className="h-28 rounded-xl" />
        <Skeleton className="h-28 rounded-xl" />
        <Skeleton className="h-28 rounded-xl" />
      </div>
      <Skeleton className="h-64 w-full rounded-xl" />
    </div>
  );
}

function DocumentTitleSync() {
  const systemName = useSystemName();
  useEffect(() => {
    document.title = `${systemName} · 收款管理`;
  }, [systemName]);
  return null;
}

class AdminErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  override render() {
    if (this.state.error) {
      return (
        <div className="flex min-h-dvh items-center justify-center bg-background p-6">
          <div className="flex w-full max-w-md flex-col gap-4">
            <ErrorState
              title="页面渲染异常"
              error={this.state.error}
              onRetry={() => this.setState({ error: null })}
            />
            <div className="flex justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => window.location.reload()}
              >
                刷新页面
              </Button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function SiteScopeGuard({ children }: { children: ReactNode }) {
  const { clientId = "" } = useParams();
  const { sites, sitesLoading } = useWorkspace();
  if (clientId === "settings" || clientId === "new" || clientId === "defaults") {
    return <NotFoundPage />;
  }
  if (!sitesLoading && sites.length > 0 && !sites.some((s) => s.client_id === clientId)) {
    return <NotFoundPage />;
  }
  return <>{children}</>;
}

function AdminRoutes() {
  const { initialized, session, sessionError, retrySession, loading, restoreHold } = useAuth();

  if (loading) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-background text-muted-foreground">
        <div className="flex items-center gap-2.5 text-sm">
          <Spinner aria-hidden="true" />
          <span>正在加载控制台…</span>
        </div>
      </div>
    );
  }

  if (initialized && sessionError && !session && restoreHold === null) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-background p-6">
        <div className="w-full max-w-md">
          <ErrorState
            title="无法验证登录状态"
            error={sessionError}
            onRetry={retrySession}
          />
        </div>
      </div>
    );
  }

  if (!initialized || (!session && restoreHold === null)) {
    return <AuthPage />;
  }

  return (
    <AppShell>
      <Suspense fallback={<RouteFallback />}>
        <Routes>
          <Route path="/login" element={<Navigate to="/" replace />} />
          <Route path="/setup" element={<Navigate to="/" replace />} />

          <Route path="/" element={<OverviewPage />} />
          <Route path="/work-items" element={<WorkItemsPage />} />
          <Route path="/orders" element={<OrdersPage />} />
          <Route path="/orders/:orderId" element={<OrderDetailPage />} />
          <Route path="/notifications" element={<NotificationsPage />} />
          <Route path="/notifications/:deliveryId" element={<NotificationDetailPage />} />
          <Route path="/ledger" element={<LedgerPage />} />
          <Route path="/ledger/:ledgerEntryId" element={<LedgerDetailPage />} />

          <Route path="/reconciliation" element={<ReconciliationPage />} />
          <Route path="/reconciliation/exceptions/:exceptionId" element={<ExceptionDetailPage />} />
          <Route path="/reconciliation/conflicts/:conflictId" element={<ConflictDetailPage />} />
          <Route path="/reconciliation/matches/:paymentMatchId" element={<MatchDetailPage />} />
          <Route path="/reconciliation/candidates/:candidateId" element={<CandidateDetailPage />} />
          <Route path="/reconciliation/ledger/:ledgerEntryId" element={<ReconciliationLedgerPage />} />

          <Route path="/sites" element={<SitesPage />} />
          <Route path="/sites/new" element={<SiteCreatePage />} />
          <Route path="/sites/defaults" element={<Navigate to="/settings/site-defaults" replace />} />
          <Route path="/sites/settings/*" element={<NotFoundPage />} />
          <Route path="/sites/:clientId" element={<SiteScopeGuard><OverviewPage /></SiteScopeGuard>} />
          <Route path="/sites/:clientId/work-items" element={<SiteScopeGuard><WorkItemsPage /></SiteScopeGuard>} />
          <Route path="/sites/:clientId/orders" element={<SiteScopeGuard><OrdersPage /></SiteScopeGuard>} />
          <Route path="/sites/:clientId/orders/:orderId" element={<SiteScopeGuard><OrderDetailPage /></SiteScopeGuard>} />
          <Route path="/sites/:clientId/notifications" element={<SiteScopeGuard><NotificationsPage /></SiteScopeGuard>} />
          <Route path="/sites/:clientId/notifications/:deliveryId" element={<SiteScopeGuard><NotificationDetailPage /></SiteScopeGuard>} />
          <Route path="/sites/:clientId/reconciliation/exceptions/:exceptionId" element={<SiteScopeGuard><ExceptionDetailPage /></SiteScopeGuard>} />
          <Route path="/sites/:clientId/reconciliation/matches/:paymentMatchId" element={<SiteScopeGuard><MatchDetailPage /></SiteScopeGuard>} />
          <Route path="/sites/:clientId/reconciliation/candidates/:candidateId" element={<SiteScopeGuard><CandidateDetailPage /></SiteScopeGuard>} />
          <Route path="/sites/:clientId/reconciliation/ledger/:ledgerEntryId" element={<SiteScopeGuard><ReconciliationLedgerPage /></SiteScopeGuard>} />
          <Route path="/sites/:clientId/settings" element={<SiteScopeGuard><SiteSettingsPage /></SiteScopeGuard>} />
          <Route path="/sites/:clientId/settings/:section" element={<SiteScopeGuard><SiteSettingsPage /></SiteScopeGuard>} />

          <Route path="/accounts" element={<AccountsPage />} />
          <Route path="/accounts/:accountId" element={<AccountDetailPage />} />

          <Route path="/audit" element={<AuditPage />} />
          <Route path="/audit/:source/:eventId" element={<AuditDetailPage />} />
          <Route path="/system" element={<SystemPage />} />

          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/settings/accounts" element={<Navigate to="/accounts" replace />} />
          <Route path="/settings/onboarding/accounts" element={<Navigate to="/accounts" replace />} />
          <Route path="/settings/onboarding/sites" element={<Navigate to="/sites/new" replace />} />
          <Route path="/settings/onboarding/check" element={<Navigate to="/system" replace />} />
          <Route path="/settings/:tab" element={<SettingsPage />} />

          <Route path="/test-payment" element={<TestPaymentPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </Suspense>
    </AppShell>
  );
}

export function App({ basename }: { basename?: string } = {}) {
  const resolvedBase =
    basename ?? (import.meta.env.BASE_URL?.replace(/\/+$/, "") || "/admin");

  return (
    <TooltipProvider>
      <Toaster>
        <DocumentTitleSync />
        <AdminErrorBoundary>
          <BrowserRouter basename={resolvedBase}>
            <AuthProvider>
              <WorkspaceProvider>
                <AdminRoutes />
              </WorkspaceProvider>
            </AuthProvider>
          </BrowserRouter>
        </AdminErrorBoundary>
      </Toaster>
    </TooltipProvider>
  );
}
