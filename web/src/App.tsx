import {
  Component,
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import {
  createBrowserRouter,
  Navigate,
  Outlet,
  useLocation,
  useNavigationType,
  useParams,
  useRouteError,
} from "react-router";
import { RouterProvider } from "react-router/dom";
import { useQueryClient } from "@tanstack/react-query";
import { sessionKey } from "@/api/client";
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
import { detailRoutes } from "@/lib/scope";
import { AuthPage } from "@/pages/auth-page";

function lazyPage<TModule, TProps>(
  load: () => Promise<TModule>,
  select: (mod: TModule) => ComponentType<TProps>,
) {
  return lazy(() => load().then((mod) => ({ default: select(mod) })));
}

const loadOperationDetailPages = () => import("@/pages/operation-detail-pages");
const loadAuditPages = () => import("@/pages/audit-page");
const loadMiscPages = () => import("@/pages/misc-pages");

const OverviewPage = lazyPage(() => import("@/pages/overview-page"), (m) => m.OverviewPage);
const WorkItemsPage = lazyPage(() => import("@/pages/work-items-page"), (m) => m.WorkItemsPage);
const OrdersPage = lazyPage(() => import("@/pages/orders-page"), (m) => m.OrdersPage);
const NotificationsPage = lazyPage(() => import("@/pages/notifications-page"), (m) => m.NotificationsPage);
const LedgerPage = lazyPage(() => import("@/pages/ledger-page"), (m) => m.LedgerPage);
const ReconciliationPage = lazyPage(() => import("@/pages/reconciliation-page"), (m) => m.ReconciliationPage);
const OrderDetailPage = lazyPage(loadOperationDetailPages, (m) => m.OrderDetailPage);
const NotificationDetailPage = lazyPage(loadOperationDetailPages, (m) => m.NotificationDetailPage);
const LedgerDetailPage = lazyPage(loadOperationDetailPages, (m) => m.LedgerDetailPage);
const ExceptionDetailPage = lazyPage(loadOperationDetailPages, (m) => m.ExceptionDetailPage);
const ConflictDetailPage = lazyPage(loadOperationDetailPages, (m) => m.ConflictDetailPage);
const MatchDetailPage = lazyPage(loadOperationDetailPages, (m) => m.MatchDetailPage);
const CandidateDetailPage = lazyPage(loadOperationDetailPages, (m) => m.CandidateDetailPage);
const ReconciliationLedgerPage = lazyPage(loadOperationDetailPages, (m) => m.ReconciliationLedgerPage);
const SitesPage = lazyPage(() => import("@/pages/sites-page"), (m) => m.SitesPage);
const SiteCreatePage = lazyPage(() => import("@/pages/site-create-page"), (m) => m.SiteCreatePage);
const SiteSettingsPage = lazyPage(() => import("@/pages/site-settings-page"), (m) => m.SiteSettingsPage);
const AccountsPage = lazyPage(() => import("@/pages/accounts-page"), (m) => m.AccountsPage);
const AccountDetailPage = lazyPage(() => import("@/pages/account-detail-page"), (m) => m.AccountDetailPage);
const AuditPage = lazyPage(loadAuditPages, (m) => m.AuditPage);
const AuditDetailPage = lazyPage(loadAuditPages, (m) => m.AuditDetailPage);
const SystemPage = lazyPage(() => import("@/pages/system-page"), (m) => m.SystemPage);
const SettingsPage = lazyPage(() => import("@/pages/settings-page"), (m) => m.SettingsPage);
const TestPaymentPage = lazyPage(loadMiscPages, (m) => m.TestPaymentPage);
const NotFoundPage = lazyPage(loadMiscPages, (m) => m.NotFoundPage);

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

function RenderFailure({ error, onRetry }: { error: Error; onRetry?: () => void }) {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-background p-6">
      <div className="flex w-full max-w-md flex-col gap-4">
        <ErrorState
          title="页面渲染异常"
          error={error}
          onRetry={onRetry}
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

class AdminErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  override render() {
    if (!this.state.error) return this.props.children;
    return <RenderFailure error={this.state.error} onRetry={() => this.setState({ error: null })} />;
  }
}

function SiteScopeGuard({ children }: { children: ReactNode }) {
  const { clientId } = useParams();
  const { siteId, sites, sitesLoaded, sitesHasMore } = useWorkspace();
  if (clientId && (
    clientId !== siteId ||
    (sitesLoaded && !sitesHasMore && !sites.some((site) => site.client_id === clientId))
  )) return <NotFoundPage />;
  return <>{children}</>;
}

function AuthRedirect() {
  // Logout can reach /login before AdminLayout receives the session update.
  return useQueryClient().getQueryData(sessionKey) ? <Navigate to="/" replace /> : null;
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
    <WorkspaceProvider>
      <DraftProvider>
        <PageScrollReset />
        <AppShell>
          <Suspense fallback={<RouteFallback />}>
            <Outlet />
          </Suspense>
        </AppShell>
      </DraftProvider>
    </WorkspaceProvider>
  );
}

function AdminRoot() {
  return (
    <AuthProvider>
      <AdminLayout />
    </AuthProvider>
  );
}

function RouteErrorBoundary() {
  const error = useRouteError();
  const failure = error instanceof Error ? error
    : new Error(typeof error === "string" ? error : "页面加载失败，请刷新重试。");
  return <RenderFailure error={failure} />;
}

const detailPages = {
  order: <OrderDetailPage />,
  delivery: <NotificationDetailPage />,
  ledger: <LedgerDetailPage />,
  evidence: <ReconciliationLedgerPage />,
  exception: <ExceptionDetailPage />,
  conflict: <ConflictDetailPage />,
  candidate: <CandidateDetailPage />,
  match: <MatchDetailPage />,
  audit: <AuditDetailPage />,
};

function guardedRoute(path: string, page: ReactNode) {
  return { path, element: <SiteScopeGuard>{page}</SiteScopeGuard> };
}

// Keep the same guard and page mounted when changing the list's scope.
const workspacePages = [
  guardedRoute("/", <OverviewPage />),
  guardedRoute("/work-items", <WorkItemsPage />),
  guardedRoute("/orders", <OrdersPage />),
  guardedRoute("/notifications", <NotificationsPage />),
];

const sitePath = "/sites/:clientId";

function createAdminRouter(basename: string) {
  return createBrowserRouter(
    [
      {
        element: <AdminRoot />,
        ErrorBoundary: RouteErrorBoundary,
        children: [
          { path: "/login", element: <AuthRedirect /> },
          { path: "/setup", element: <AuthRedirect /> },

          ...workspacePages,
          ...detailRoutes.map(({ kind, path }) => ({ path, element: detailPages[kind] })),
          { path: "/ledger", element: <LedgerPage /> },
          { path: "/reconciliation", element: <ReconciliationPage /> },

          { path: "/sites", element: <SitesPage /> },
          { path: "/sites/new", element: <SiteCreatePage /> },
          { path: "/sites/defaults", element: <Navigate to="/settings/site-defaults" replace /> },
          { path: "/sites/settings/*", element: <NotFoundPage /> },
          ...workspacePages.map(({ path, element }) => ({
            path: path === "/" ? sitePath : sitePath + path,
            element,
          })),
          ...detailRoutes
            .filter(({ scope }) => scope === "both")
            .map(({ path, kind }) => guardedRoute(sitePath + path, detailPages[kind])),
          guardedRoute(sitePath + "/settings", <SiteSettingsPage />),
          guardedRoute(sitePath + "/settings/:section", <SiteSettingsPage />),

          { path: "/accounts", element: <AccountsPage /> },
          { path: "/accounts/:accountId", element: <AccountDetailPage /> },

          { path: "/audit", element: <AuditPage /> },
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
  const [router, setRouter] = useState<ReturnType<typeof createAdminRouter> | null>(null);

  // Creating the router subscribes to history. Only committed renders own a subscription.
  useLayoutEffect(() => {
    const current = createAdminRouter(resolvedBase);
    setRouter(current);
    return () => current.dispose();
  }, [resolvedBase]);

  return (
    <TooltipProvider>
      <Toaster>
        <DocumentTitleSync />
        <AdminErrorBoundary>
          {router && <RouterProvider router={router} />}
        </AdminErrorBoundary>
      </Toaster>
    </TooltipProvider>
  );
}
