import { Component, lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  createBrowserRouter,
  Navigate,
  Outlet,
  RouterProvider,
  useLocation,
  useNavigationType,
  useParams,
  useRouteError,
} from "react-router";
import { useSystemName } from "@/branding";
import { AppShell } from "@/components/app-shell";
import { ErrorState } from "@/components/error-state";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthProvider, useAuth } from "@/context/auth";
import { DraftProvider } from "@/context/drafts";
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
    <div className="relative flex min-h-48 flex-col gap-4 py-4 md:py-6">
      <div
        aria-hidden="true"
        className="admin-progress-line pointer-events-none absolute inset-x-0 top-0 h-[2px]"
      />
    </div>
  );
}

// Same-page selections live in history too. Leave POP restoration to the
// browser and keep the current position for filters, drawers and anchors.
function PageScrollReset() {
  const { pathname, hash } = useLocation();
  const action = useNavigationType();
  const previous = useRef(pathname);
  useLayoutEffect(() => {
    const changed = previous.current !== pathname;
    previous.current = pathname;
    if (changed && action !== "POP" && !hash && window.scrollY !== 0) {
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  }, [pathname, hash, action]);
  return null;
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
  const { clientId } = useParams();
  const { sites, sitesLoaded, sitesHasMore } = useWorkspace();
  if (!clientId) {
    return <>{children}</>;
  }
  if (clientId === "settings" || clientId === "new" || clientId === "defaults") {
    return <NotFoundPage />;
  }
  if (sitesLoaded && !sitesHasMore && !sites.some((s) => s.client_id === clientId)) {
    return <NotFoundPage />;
  }
  return <>{children}</>;
}

function AdminLayout() {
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
    <DraftProvider>
      <PageScrollReset />
      <AppShell>
        <Suspense fallback={<RouteFallback />}>
          <Outlet />
        </Suspense>
      </AppShell>
    </DraftProvider>
  );
}

function AdminRoot() {
  return (
    <AuthProvider>
      <WorkspaceProvider>
        <AdminLayout />
      </WorkspaceProvider>
    </AuthProvider>
  );
}

function RouteErrorBoundary() {
  const error = useRouteError();
  return (
    <div className="flex min-h-dvh items-center justify-center bg-background p-6">
      <div className="flex w-full max-w-md flex-col gap-4">
        <ErrorState
          title="页面渲染异常"
          error={error instanceof Error ? error : new Error(typeof error === "string" ? error : "页面加载失败，请刷新重试。")}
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

function createAdminRouter(basename: string) {
  return createBrowserRouter(
    [
      {
        element: <AdminRoot />,
        ErrorBoundary: RouteErrorBoundary,
        children: [
          { path: "/login", element: <Navigate to="/" replace /> },
          { path: "/setup", element: <Navigate to="/" replace /> },

          {
            path: "/",
            element: (
              <SiteScopeGuard>
                <OverviewPage />
              </SiteScopeGuard>
            ),
          },
          {
            path: "/work-items",
            element: (
              <SiteScopeGuard>
                <WorkItemsPage />
              </SiteScopeGuard>
            ),
          },
          {
            path: "/orders",
            element: (
              <SiteScopeGuard>
                <OrdersPage />
              </SiteScopeGuard>
            ),
          },
          { path: "/orders/:orderId", element: <OrderDetailPage /> },
          {
            path: "/notifications",
            element: (
              <SiteScopeGuard>
                <NotificationsPage />
              </SiteScopeGuard>
            ),
          },
          { path: "/notifications/:deliveryId", element: <NotificationDetailPage /> },
          { path: "/ledger", element: <LedgerPage /> },
          { path: "/ledger/:ledgerEntryId", element: <LedgerDetailPage /> },

          { path: "/reconciliation", element: <ReconciliationPage /> },
          { path: "/reconciliation/exceptions/:exceptionId", element: <ExceptionDetailPage /> },
          { path: "/reconciliation/conflicts/:conflictId", element: <ConflictDetailPage /> },
          { path: "/reconciliation/matches/:paymentMatchId", element: <MatchDetailPage /> },
          { path: "/reconciliation/candidates/:candidateId", element: <CandidateDetailPage /> },
          { path: "/reconciliation/ledger/:ledgerEntryId", element: <ReconciliationLedgerPage /> },

          { path: "/sites", element: <SitesPage /> },
          { path: "/sites/new", element: <SiteCreatePage /> },
          { path: "/sites/defaults", element: <Navigate to="/settings/site-defaults" replace /> },
          { path: "/sites/settings/*", element: <NotFoundPage /> },
          {
            path: "/sites/:clientId",
            element: (
              <SiteScopeGuard>
                <OverviewPage />
              </SiteScopeGuard>
            ),
          },
          {
            path: "/sites/:clientId/work-items",
            element: (
              <SiteScopeGuard>
                <WorkItemsPage />
              </SiteScopeGuard>
            ),
          },
          {
            path: "/sites/:clientId/orders",
            element: (
              <SiteScopeGuard>
                <OrdersPage />
              </SiteScopeGuard>
            ),
          },
          {
            path: "/sites/:clientId/orders/:orderId",
            element: (
              <SiteScopeGuard>
                <OrderDetailPage />
              </SiteScopeGuard>
            ),
          },
          {
            path: "/sites/:clientId/notifications",
            element: (
              <SiteScopeGuard>
                <NotificationsPage />
              </SiteScopeGuard>
            ),
          },
          {
            path: "/sites/:clientId/notifications/:deliveryId",
            element: (
              <SiteScopeGuard>
                <NotificationDetailPage />
              </SiteScopeGuard>
            ),
          },
          {
            path: "/sites/:clientId/reconciliation/exceptions/:exceptionId",
            element: (
              <SiteScopeGuard>
                <ExceptionDetailPage />
              </SiteScopeGuard>
            ),
          },
          {
            path: "/sites/:clientId/reconciliation/matches/:paymentMatchId",
            element: (
              <SiteScopeGuard>
                <MatchDetailPage />
              </SiteScopeGuard>
            ),
          },
          {
            path: "/sites/:clientId/reconciliation/candidates/:candidateId",
            element: (
              <SiteScopeGuard>
                <CandidateDetailPage />
              </SiteScopeGuard>
            ),
          },
          {
            path: "/sites/:clientId/reconciliation/ledger/:ledgerEntryId",
            element: (
              <SiteScopeGuard>
                <ReconciliationLedgerPage />
              </SiteScopeGuard>
            ),
          },
          {
            path: "/sites/:clientId/settings",
            element: (
              <SiteScopeGuard>
                <SiteSettingsPage />
              </SiteScopeGuard>
            ),
          },
          {
            path: "/sites/:clientId/settings/:section",
            element: (
              <SiteScopeGuard>
                <SiteSettingsPage />
              </SiteScopeGuard>
            ),
          },

          { path: "/accounts", element: <AccountsPage /> },
          { path: "/accounts/:accountId", element: <AccountDetailPage /> },

          { path: "/audit", element: <AuditPage /> },
          { path: "/audit/:source/:eventId", element: <AuditDetailPage /> },
          { path: "/system", element: <SystemPage /> },

          { path: "/settings", element: <SettingsPage /> },
          { path: "/settings/accounts", element: <Navigate to="/accounts" replace /> },
          { path: "/settings/onboarding/accounts", element: <Navigate to="/accounts" replace /> },
          { path: "/settings/onboarding/sites", element: <Navigate to="/sites/new" replace /> },
          { path: "/settings/onboarding/check", element: <Navigate to="/system" replace /> },
          { path: "/settings/site-defaults/checkout", element: <SettingsPage defaultsStudio /> },
          { path: "/settings/:tab", element: <SettingsPage /> },

          { path: "/test-payment", element: <TestPaymentPage /> },
          { path: "*", element: <NotFoundPage /> },
        ],
      },
    ],
    { basename },
  );
}

export function App({ basename }: { basename?: string } = {}) {
  const resolvedBase =
    basename ?? (import.meta.env.BASE_URL?.replace(/\/+$/, "") || "/admin");
  const [routerEntry, setRouterEntry] = useState(() => ({
    basename: resolvedBase,
    router: createAdminRouter(resolvedBase),
  }));
  const disposedRouterRef = useRef<ReturnType<typeof createAdminRouter> | null>(null);

  useEffect(() => {
    const current = routerEntry.router;
    if (routerEntry.basename !== resolvedBase || disposedRouterRef.current === current) {
      setRouterEntry({ basename: resolvedBase, router: createAdminRouter(resolvedBase) });
      return;
    }
    return () => {
      disposedRouterRef.current = current;
      current.dispose();
    };
  }, [resolvedBase, routerEntry]);

  return (
    <TooltipProvider>
      <Toaster>
        <DocumentTitleSync />
        <AdminErrorBoundary>
          <RouterProvider router={routerEntry.router} />
        </AdminErrorBoundary>
      </Toaster>
    </TooltipProvider>
  );
}
