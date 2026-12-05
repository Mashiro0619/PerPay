import {
  Component,
  useEffect,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
} from "react";
import { onlineManager, useMutation } from "@tanstack/react-query";
import {
  createRoutesFromElements,
  Navigate,
  Route,
  useLocation,
  useMatch,
  useMatches,
  useParams,
} from "react-router";
import { api, result } from "@/api/client";
import { AuthBoundary, useSession } from "@/auth";
import { useSystemName } from "@/branding";
import { DraftProvider, useDraftGuard } from "@/drafts";
import { SystemStatusBoundary, useSystemStatus } from "@/features/system-status";
import {
  MaintenanceContext,
  useMaintenanceJobs,
  useMaintenanceMonitor,
} from "@/hooks/use-maintenance";
import { RouteScrollManager } from "@/lib/list-return";
import { playMotion } from "@/lib/motion";
import { deferOnboarding, deferredInstance } from "@/lib/onboarding";
import { readOverlayTarget } from "@/lib/overlay-navigation";
import { RequestNoticeProvider } from "@/lib/request-notices";
import { prepareWorkspaceNavigation } from "@/lib/workspace-navigation";
import { workspaceScope } from "@/lib/workspace-scope";
import { isPrivateRoute, Link, NavigationContext, useNavigate } from "@/navigation";
import {
  OfficialUpdateDialog,
  OfficialUpdateProvider,
  useOfficialUpdateAvailable,
} from "@/updates";
import {
  adminRoutePathname,
  useWorkspace,
  useWorkspaceNavigation,
  WorkspaceNavigationProvider,
  WorkspaceOutlet,
  WorkspaceProvider,
} from "@/workspace";
import { CommandMenuProvider } from "@/components/admin/command-menu";
import { MobileBottomNav } from "@/components/admin/mobile-bottom-nav";
import { MobileChromeProvider, useOptionalMobileChrome } from "@/components/admin/mobile-chrome-context";
import { MobileMoreSheet } from "@/components/admin/mobile-more-sheet";
import { SiteWorkspaceBar } from "@/components/admin/site-workspace-bar";
import { AppSidebar } from "@/components/app-sidebar";
import { MaintenanceJobResult } from "@/components/maintenance-operation";
import { PageHeadingProvider } from "@/components/page-heading";
import { RequestNoticeBanner } from "@/components/request-notice-banner";
import { ErrorNotice, Loading } from "@/components/request-state";
import { SiteHeader } from "@/components/site-header";
import { TestPaymentProvider } from "@/components/test-payment-provider";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  SidebarInset,
  SidebarProvider,
  useSidebar,
} from "@/components/ui/sidebar";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";

function resolvePageTitle(pathname: string, clientId: string | null): string {
  const local = clientId
    ? pathname.replace(/^\/sites\/[^/]+/, "") || "/"
    : pathname;

  if (clientId) {
    if (local === "/") return "网站概览";
    if (local.startsWith("/orders/")) return "订单详情";
    if (local === "/orders") return "本站订单";
    if (local === "/work-items") return "本站待办";
    if (local.startsWith("/notifications/")) return "回调详情";
    if (local === "/notifications") return "回调记录";
    if (local.startsWith("/reconciliation/")) return "对账记录详情";
    if (local === "/settings/display") return "收银台设计室";
    if (local === "/settings/integration") return "接口与密钥";
    if (local === "/settings/collection") return "收款账号";
    if (local === "/settings/orders") return "交易规则";
    if (local.startsWith("/settings")) return "基本设置";
    return "网站工作区";
  }

  if (pathname === "/") return "经营概览";
  if (pathname.startsWith("/work-items")) return "待办收件箱";
  if (pathname.startsWith("/orders/")) return "订单详情";
  if (pathname === "/orders") return "交易订单";
  if (pathname.startsWith("/reconciliation/transactions/") || pathname.startsWith("/ledger/"))
    return "流水详情";
  if (pathname.startsWith("/reconciliation/")) return "对账详情";
  if (pathname === "/reconciliation" || pathname === "/ledger") return "支付宝流水";
  if (pathname.startsWith("/notifications/")) return "回调详情";
  if (pathname === "/notifications") return "回调通知监控";
  if (pathname === "/settings/accounts/new") return "添加支付宝账号";
  if (pathname.startsWith("/settings/accounts/")) return "配置支付宝账号";
  if (pathname === "/settings/accounts") return "收款渠道";
  if (pathname === "/sites/new") return "新建商户网站";
  if (pathname === "/sites/defaults") return "新网站默认设置";
  if (pathname === "/sites") return "商户网站";
  if (pathname === "/audit/status") return "审计采集状态";
  if (pathname.startsWith("/audit/")) return "审计详情";
  if (pathname === "/audit") return "安全审计日志";
  if (pathname.startsWith("/system")) return "服务与自检";
  if (pathname.startsWith("/settings/onboarding")) return "首次配置向导";
  if (pathname.startsWith("/settings/archives"))
    return pathname.includes("/orders/") ? "归档订单详情" : "历史归档";
  if (pathname === "/settings/backup/edit") return "编辑备份策略";
  if (pathname === "/settings/security/password") return "修改管理员密码";
  if (pathname === "/settings/security/access") return "IP 白名单";
  if (pathname.startsWith("/settings/security/sessions/")) return "登录会话详情";
  if (pathname.startsWith("/settings")) return "系统设置";
  if (pathname === "/test-payment") return "发起测试收款";
  return "PerPay 控制台";
}

function AppShell() {
  const maintenance = useMaintenanceMonitor();
  return (
    <MaintenanceContext value={maintenance}>
      <RequestNoticeProvider>
        <TooltipProvider>
          <Toaster timeout={4000}>
            <SidebarProvider
              style={
                {
                  "--sidebar-width": "15.5rem",
                  "--header-height": "3rem",
                } as CSSProperties
              }
            >
              <CommandMenuProvider>
                <Workspace />
              </CommandMenuProvider>
            </SidebarProvider>
          </Toaster>
        </TooltipProvider>
      </RequestNoticeProvider>
    </MaintenanceContext>
  );
}

function Workspace() {
  const systemName = useSystemName();
  const updateAvailable = useOfficialUpdateAvailable();
  const scope = useWorkspace();
  const { switching } = useWorkspaceNavigation();
  const { setOpenMobile, toggleSidebar } = useSidebar();
  const session = useSession();
  const health = useSystemStatus();
  const location = useLocation();
  const navigate = useNavigate();
  const { requestDiscard } = useDraftGuard();
  const maintenance = useMaintenanceJobs();

  const overlayTarget = readOverlayTarget(location.search);
  useEffect(() => {
    if (overlayTarget) {
      void navigate(
        {
          pathname: overlayTarget.pathname,
          search: overlayTarget.search,
          hash: overlayTarget.hash,
        },
        { replace: true, global: true },
      );
    }
  }, [overlayTarget, navigate]);

  const pageShowsMaintenance = /^\/settings\/(?:backup|archives)\/?$/.test(
    location.pathname,
  );
  const maintenanceJob =
    maintenance.active?.kind === "RESTORE" || maintenance.active?.kind === "ARCHIVE"
      ? maintenance.active
      : maintenance.requiresLogin
        ? maintenance.latest
        : null;

  const logout = useMutation({
    networkMode: "always",
    retry: false,
    mutationFn: () => {
      if (!onlineManager.isOnline() || !navigator.onLine)
        throw new Error("网络已断开，退出登录未提交。恢复连接后请重新退出。");
      return result(api.logoutAdministratorSession({ body: {} }));
    },
    onSuccess: session.forget,
  });

  useEffect(() => {
    const instance = deferredInstance(location.state);
    if (instance) {
      deferOnboarding(instance);
      const state = { ...location.state };
      delete state.deferOnboardingFor;
      void navigate(
        {
          pathname: location.pathname,
          search: location.search,
          hash: location.hash,
        },
        { replace: true, state },
      );
    }
  }, [
    location.key,
    location.state,
    location.pathname,
    location.search,
    location.hash,
    navigate,
  ]);

  useEffect(() => {
    setOpenMobile(false);
  }, [location.key, setOpenMobile]);

  const displayStudio = Boolean(useMatch("/sites/:clientId/settings/display"));
  const notFound = useMatches().some((match) => match.id === "not-found");
  const title = notFound
    ? "找不到这个页面"
    : resolvePageTitle(location.pathname, scope.clientId);

  useEffect(() => {
    document.title = [
      title,
      scope.clientId
        ? (scope.site?.data?.data.configuration.name ?? scope.clientId)
        : systemName,
      scope.clientId ? systemName : null,
    ]
      .filter(Boolean)
      .join(" · ");
  }, [title, systemName, scope.clientId, scope.site?.data?.data.configuration.name]);

  if (displayStudio && !maintenance.requiresLogin) {
    return (
      <NavigationContext value={toggleSidebar}>
        <OfficialUpdateDialog />
        <main
          id="main-content"
          tabIndex={-1}
          inert={switching}
          aria-busy={switching}
          data-studio-fullscreen
          className="checkout-studio-viewport flex min-h-svh min-w-0 flex-1 flex-col bg-background outline-none"
        >
          <div className="flex shrink-0 flex-col gap-2 px-4 pt-3 empty:hidden">
            {!maintenanceJob && <RequestNoticeBanner />}
            {!pageShowsMaintenance && <MaintenanceJobResult job={maintenanceJob} />}
            {!maintenanceJob && (
              <>
                <ErrorNotice error={logout.error} />
                <ErrorNotice scope="page" error={session.error} retry={session.retry} />
                <ErrorNotice
                  scope="page"
                  error={health.status.error}
                  retry={() => void health.status.refetch()}
                />
              </>
            )}
          </div>
          <WorkspaceOutlet fullscreen />
        </main>
      </NavigationContext>
    );
  }

  return (
    <NavigationContext value={toggleSidebar}>
      <RouteScrollManager />
      <MobileChromeProvider>
        <OfficialUpdateDialog />
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:border focus:bg-background focus:px-4 focus:py-2 focus:text-sm focus:font-medium text-foreground focus:shadow-md"
        >
          跳转到主要内容
        </a>
        <AppSidebar
          variant="inset"
          pathname={location.pathname}
          updateAvailable={updateAvailable}
          username={session.username}
          logoutPending={logout.isPending}
          onLogout={() => requestDiscard(() => logout.mutate())}
        />
        <SidebarInset className="min-w-0" aria-busy={switching}>
          <SiteHeader
            title={title}
            overview={
              location.pathname === "/" ||
              location.pathname === "/orders" ||
              location.pathname === "/test-payment"
            }
            busy={switching}
          />
          <PageHeadingProvider routeKey={location.pathname}>
            <main
              id="main-content"
              tabIndex={-1}
              inert={switching}
              className="flex min-h-0 min-w-0 flex-1 flex-col pb-[calc(var(--admin-mobile-nav-height,0px)+var(--admin-bottom-bar-height,0px)+var(--admin-dirty-bar-offset,0px)+env(safe-area-inset-bottom))] outline-none md:pb-0"
            >
              {scope.clientId && <SiteWorkspaceBar />}
              <div className="mx-auto flex w-full max-w-7xl flex-col gap-3 px-4 pt-4 empty:hidden lg:px-8">
                {!maintenanceJob && <RequestNoticeBanner />}
                {!pageShowsMaintenance && <MaintenanceJobResult job={maintenanceJob} />}
                {!maintenanceJob && (
                  <>
                    <ErrorNotice error={logout.error} />
                    <ErrorNotice scope="page" error={session.error} retry={session.retry} />
                    <ErrorNotice
                      scope="page"
                      error={health.status.error}
                      retry={() => void health.status.refetch()}
                    />
                  </>
                )}
              </div>
              {(!maintenance.requiresLogin || pageShowsMaintenance) && (
                <RouteStage pathname={location.pathname}>
                  <WorkspaceOutlet />
                </RouteStage>
              )}
            </main>
          </PageHeadingProvider>
        </SidebarInset>
        <MobileBottomHost />
        <MobileBottomNav pathname={location.pathname} />
        <MobileMoreSheet
          username={session.username}
          updateAvailable={updateAvailable}
          logoutPending={logout.isPending}
          onLogout={() => requestDiscard(() => logout.mutate())}
        />
      </MobileChromeProvider>
    </NavigationContext>
  );
}

function MobileBottomHost() {
  const chrome = useOptionalMobileChrome();
  return <div ref={chrome?.setBottomHost} data-mobile-bottom-host="" />;
}

function RouteStage({
  pathname,
  children,
}: {
  pathname: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const previousPath = useRef(pathname);

  useLayoutEffect(() => {
    const prev = previousPath.current;
    previousPath.current = pathname;
    if (prev === pathname || !isPrivateRoute(pathname)) return;
    const el = ref.current;
    if (!el) return;
    return playMotion(
      el,
      [
        { opacity: 0, transform: "translateY(6px)" },
        { opacity: 1, transform: "translateY(0)" },
      ],
      { duration: 210, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
    );
  }, [pathname]);

  return (
    <div
      ref={ref}
      data-route-stage
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      {children}
    </div>
  );
}

function LegacySiteEditRedirect() {
  const { clientId } = useParams();
  const location = useLocation();
  const requested = new URLSearchParams(location.search).get("section");
  const section =
    requested && ["basic", "collection", "orders", "integration", "display"].includes(requested)
      ? requested
      : "basic";
  return (
    <Navigate
      to={"/sites/" + encodeURIComponent(clientId ?? "") + "/settings/" + section}
      replace
    />
  );
}

function LegacySiteSummaryRedirect() {
  const { clientId } = useParams();
  return <Navigate to={"/sites/" + encodeURIComponent(clientId ?? "")} replace />;
}

function LegacyLedgerDetailRedirect() {
  const { ledgerEntryId } = useParams();
  const location = useLocation();
  return (
    <Navigate
      to={
        "/reconciliation/transactions/" +
        encodeURIComponent(ledgerEntryId ?? "") +
        location.search
      }
      state={location.state}
      replace
    />
  );
}

function LegacySettingsEditRedirect() {
  const { section } = useParams();
  return <Navigate to={"/settings/" + encodeURIComponent(section ?? "collection-policy")} replace />;
}

export const appRoutes = createRoutesFromElements(
  <Route
    errorElement={<AppFailure />}
    loader={async ({ request }) => {
      const pathname = adminRoutePathname(new URL(request.url).pathname);
      const scope = workspaceScope(pathname);
      const localPath = scope.clientId ? pathname.slice(scope.base.length) || "/" : pathname;
      await prepareWorkspaceNavigation(request, scope.clientId, localPath);
      return null;
    }}
    shouldRevalidate={({ currentParams, nextParams }) =>
      currentParams.clientId !== nextParams.clientId
    }
    hydrateFallbackElement={
      <main className="mx-auto flex min-h-svh max-w-md flex-col justify-center gap-6 p-6">
        <Loading label="正在打开页面…" />
      </main>
    }
    element={
      <AuthBoundary>
        <OfficialUpdateProvider>
          <DraftProvider>
            <WorkspaceProvider>
              <WorkspaceNavigationProvider>
                <TestPaymentProvider>
                  <SystemStatusBoundary>
                    <AppShell />
                  </SystemStatusBoundary>
                </TestPaymentProvider>
              </WorkspaceNavigationProvider>
            </WorkspaceProvider>
          </DraftProvider>
        </OfficialUpdateProvider>
      </AuthBoundary>
    }
  >
    <Route
      index
      lazy={async () => ({
        Component: (await import("./pages/Dashboard")).default,
      })}
    />
    <Route
      path="orders"
      lazy={async () => ({
        Component: (await import("./pages/Orders")).default,
      })}
    />
    <Route
      path="orders/:orderId"
      lazy={async () => ({
        Component: (await import("./pages/OrderDetail")).default,
      })}
    />
    <Route
      path="work-items"
      lazy={async () => ({
        Component: (await import("./pages/WorkItems")).default,
      })}
    />
    <Route
      path="reconciliation"
      lazy={async () => ({
        Component: (await import("./pages/Reconciliation")).default,
      })}
    />
    <Route
      path="reconciliation/transactions/:ledgerEntryId"
      lazy={async () => ({
        Component: (await import("./pages/LedgerDetail")).default,
      })}
    />
    <Route
      path="reconciliation/:kind/:resourceId"
      lazy={async () => ({
        Component: (await import("./pages/ReconciliationDetail")).default,
      })}
    />
    <Route
      path="notifications"
      lazy={async () => ({
        Component: (await import("./pages/Notifications")).default,
      })}
    />
    <Route
      path="notifications/:deliveryId"
      lazy={async () => ({
        Component: (await import("./pages/NotificationDetail")).default,
      })}
    />
    <Route
      path="ledger"
      lazy={async () => ({
        Component: (await import("./pages/ReconciliationRedirect")).LedgerListRedirect,
      })}
    />
    <Route path="ledger/:ledgerEntryId" element={<LegacyLedgerDetailRedirect />} />
    <Route
      path="sites"
      lazy={async () => ({
        Component: (await import("./pages/Sites")).default,
      })}
    />
    <Route
      path="sites/new"
      lazy={async () => ({
        Component: (await import("./pages/CreateSite")).default,
      })}
    />
    <Route
      path="sites/defaults"
      lazy={async () => ({
        Component: (await import("./pages/SiteDefaults")).default,
      })}
    />
    <Route path="sites/:clientId">
      <Route
        index
        lazy={async () => ({
          Component: (await import("./pages/Dashboard")).default,
        })}
      />
      <Route
        path="orders"
        lazy={async () => ({
          Component: (await import("./pages/Orders")).default,
        })}
      />
      <Route
        path="orders/:orderId"
        lazy={async () => ({
          Component: (await import("./pages/OrderDetail")).default,
        })}
      />
      <Route
        path="notifications"
        lazy={async () => ({
          Component: (await import("./pages/Notifications")).default,
        })}
      />
      <Route
        path="notifications/:deliveryId"
        lazy={async () => ({
          Component: (await import("./pages/NotificationDetail")).default,
        })}
      />
      <Route
        path="work-items"
        lazy={async () => ({
          Component: (await import("./pages/WorkItems")).default,
        })}
      />
      <Route
        path="reconciliation/:kind/:resourceId"
        lazy={async () => ({
          Component: (await import("./pages/ReconciliationDetail")).default,
        })}
      />
      <Route
        path="settings/:section?"
        lazy={async () => ({
          Component: (await import("./pages/Sites")).SiteSettingsPage,
        })}
      />
      <Route path="edit" element={<LegacySiteEditRedirect />} />
      <Route path="summary" element={<LegacySiteSummaryRedirect />} />
    </Route>
    <Route
      path="settings/accounts/:accountId?"
      lazy={async () => ({
        Component: (await import("./pages/AlipayAccounts")).default,
      })}
    />
    <Route
      path="settings/onboarding/:step?"
      lazy={async () => ({
        Component: (await import("./pages/Onboarding")).default,
      })}
    />
    <Route
      path="settings/archives/:archiveId/orders/:orderId"
      lazy={async () => ({
        Component: (await import("./pages/HistoryArchives")).default,
      })}
    />
    <Route
      path="settings/archives/:archiveId?"
      lazy={async () => ({
        Component: (await import("./pages/HistoryArchives")).default,
      })}
    />
    <Route
      path="settings/backup/edit"
      lazy={async () => ({
        Component: (await import("./pages/Settings")).BackupSettingsEditorPage,
      })}
    />
    <Route path="settings/:section/edit" element={<LegacySettingsEditRedirect />} />
    <Route
      path="settings/security/password"
      lazy={async () => ({
        Component: (await import("./pages/SecuritySettings")).PasswordEditorPage,
      })}
    />
    <Route
      path="settings/security/access"
      lazy={async () => ({
        Component: (await import("./pages/AdminAccessSettings")).AdminAccessEditorPage,
      })}
    />
    <Route
      path="settings/security/sessions/:sessionId"
      lazy={async () => ({
        Component: (await import("./components/administrator-sessions")).AdministratorSessionDetailOverlay,
      })}
    />
    <Route
      path="settings/:section?"
      lazy={async () => ({
        Component: (await import("./pages/Settings")).default,
      })}
    />
    <Route
      path="audit"
      lazy={async () => ({
        Component: (await import("./pages/Audit")).default,
      })}
    />
    <Route
      path="audit/:source/:eventId"
      lazy={async () => ({
        Component: (await import("./pages/AuditDetail")).default,
      })}
    />
    <Route
      path="audit/status"
      lazy={async () => ({
        Component: (await import("./pages/AuditStatus")).default,
      })}
    />
    <Route
      path="system"
      lazy={async () => ({
        Component: (await import("./pages/System")).default,
      })}
    />
    <Route
      path="test-payment"
      lazy={async () => ({
        Component: (await import("./pages/TestPayment")).default,
      })}
    />
    <Route path="login" element={<Navigate to="/" replace />} />
    <Route path="setup" element={<Navigate to="/settings/onboarding" replace />} />
    <Route
      path="*"
      id="not-found"
      element={
        <div className="flex flex-1 items-center justify-center p-8">
          <Empty>
            <EmptyHeader>
              <EmptyTitle>找不到这个页面</EmptyTitle>
              <EmptyDescription>页面地址可能已变更或资源已被移除。</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Link global to="/" className={buttonVariants()}>
                返回全局概览
              </Link>
            </EmptyContent>
          </Empty>
        </div>
      }
    />
  </Route>,
);

function AppFailure() {
  return (
    <main className="flex min-h-svh items-center justify-center p-6">
      <Empty>
        <EmptyHeader>
          <EmptyTitle>页面加载失败</EmptyTitle>
          <EmptyDescription>重新加载会放弃未保存草稿，请稍后重试。</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button onClick={() => window.location.reload()}>重新加载页面</Button>
        </EmptyContent>
      </Empty>
    </main>
  );
}

export class AppErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? <AppFailure /> : this.props.children;
  }
}
