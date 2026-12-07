import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import {
  ActivityIcon,
  BellIcon,
  BookOpenCheckIcon,
  CreditCardIcon,
  GlobeIcon,
  InboxIcon,
  LandmarkIcon,
  LayoutDashboardIcon,
  LogOutIcon,
  MoreHorizontalIcon,
  PaletteIcon,
  ReceiptTextIcon,
  SettingsIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useAuth } from "@/context/auth";
import { useWorkspace } from "@/context/workspace";
import { scopedPath, stripSiteScope, switchScopePath } from "@/lib/scope";

function isDrillDownRoute(pathname: string): boolean {
  const inner = stripSiteScope(pathname);
  if (inner === "/sites/new" || inner === "/test-payment") return true;
  if (/^\/orders\/[^/]+/.test(inner)) return true;
  if (/^\/notifications\/[^/]+/.test(inner)) return true;
  if (/^\/ledger\/[^/]+/.test(inner)) return true;
  if (/^\/reconciliation\/[^/]+/.test(inner)) return true;
  if (/^\/accounts\/[^/]+/.test(inner)) return true;
  if (/^\/audit\/[^/]+/.test(inner)) return true;
  if (/^\/archives\/[^/]+/.test(inner)) return true;
  return false;
}

/**
 * Native-feeling frosted mobile bottom tab bar (`< md`).
 * Auto-hides on drill-down detail views so reading stays unobstructed.
 */
export function MobileBottomNav() {
  const location = useLocation();
  const navigate = useNavigate();
  const { logout } = useAuth();
  const { siteId, activeSite, status, workItemCount } = useWorkspace();
  const [moreOpen, setMoreOpen] = useState(false);

  const openConflicts = status?.work_items?.ledger_conflicts ?? 0;
  const hasRealSystemIssue = Boolean(
    status &&
      status.configured &&
      (!status.database.ok ||
        status.status === "not_ready" ||
        status.ledger.state === "degraded" ||
        status.ledger.state === "stopped" ||
        status.reconciliation.state === "degraded" ||
        status.reconciliation.state === "stopped" ||
        status.webhook.state === "degraded" ||
        status.webhook.state === "stopped" ||
        Boolean(status.backup.recovery_required) ||
        Boolean(status.backup.clock_moved_backwards) ||
        Boolean(status.backup.configuration_mismatch) ||
        Boolean(status.backup.last_error_at)),
  );
  const moreHasIndicator = hasRealSystemIssue || (Boolean(siteId) && openConflicts > 0);

  // Reset open drawer state whenever navigating across routes (incl. browser back/forward).
  useEffect(() => {
    setMoreOpen(false);
  }, [location.pathname]);

  if (isDrillDownRoute(location.pathname)) return null;

  const inner = stripSiteScope(location.pathname);

  const tabs = siteId
    ? [
        { to: scopedPath("/", siteId), label: "总览", active: inner === "/", icon: LayoutDashboardIcon },
        { to: scopedPath("/work-items", siteId), label: "待处理", active: inner.startsWith("/work-items"), icon: InboxIcon, badge: workItemCount },
        { to: scopedPath("/orders", siteId), label: "订单", active: inner.startsWith("/orders"), icon: ReceiptTextIcon },
        { to: scopedPath("/notifications", siteId), label: "通知", active: inner.startsWith("/notifications"), icon: BellIcon },
      ]
    : [
        { to: "/", label: "总览", active: inner === "/", icon: LayoutDashboardIcon },
        { to: "/work-items", label: "待处理", active: inner.startsWith("/work-items"), icon: InboxIcon, badge: workItemCount },
        { to: "/orders", label: "订单", active: inner.startsWith("/orders"), icon: ReceiptTextIcon },
        { to: "/ledger", label: "流水", active: inner.startsWith("/ledger") || inner.startsWith("/reconciliation"), icon: LandmarkIcon },
      ];

  const moreActive = !tabs.some((t) => t.active);

  const moreLinks = [
    ...(siteId
      ? [
          { to: scopedPath("/settings/checkout", siteId), label: "收银台", icon: PaletteIcon },
          { to: scopedPath("/settings", siteId), label: "接入与设置", icon: SlidersHorizontalIcon },
          { to: "/ledger", label: "流水对账", icon: LandmarkIcon, badge: openConflicts > 0 ? openConflicts : undefined },
          { to: "/sites", label: "业务网站", icon: GlobeIcon },
          { to: "/accounts", label: "收款账号", icon: CreditCardIcon },
          { to: switchScopePath(location.pathname, null), label: "全部网站", icon: LayoutDashboardIcon },
        ]
      : [
          { to: "/notifications", label: "回调通知", icon: BellIcon },
          { to: "/sites", label: "业务网站", icon: GlobeIcon },
          { to: "/accounts", label: "收款账号", icon: CreditCardIcon },
        ]),
    { to: "/audit", label: "审计日志", icon: BookOpenCheckIcon },
    { to: "/system", label: "系统运维", icon: ActivityIcon, dot: hasRealSystemIssue },
    { to: "/settings", label: "系统设置", icon: SettingsIcon },
  ];

  return (
    <>
      <nav
        aria-label="移动端主导航"
        data-mobile-bottom-nav=""
        className="fixed inset-x-0 bottom-0 z-30 border-t bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-sm md:hidden"
      >
        <div className="grid h-14 grid-cols-5">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            return (
              <Link
                key={tab.to}
                to={tab.to}
                aria-current={tab.active ? "page" : undefined}
                className={cn(
                  "group/tab relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  tab.active ? "text-foreground" : "text-muted-foreground",
                )}
              >
                <span className="relative flex size-6 items-center justify-center transition-transform duration-(--motion-instant) group-active/tab:scale-90">
                  <Icon
                    className={cn("size-[19px]", tab.active && "stroke-[2.25]")}
                    aria-hidden="true"
                  />
                  {tab.badge !== undefined && tab.badge > 0 && (
                    <span className="absolute -top-0.5 -right-2.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-foreground px-1 text-[10px] leading-none font-semibold text-background tabular-nums">
                      {tab.badge > 99 ? "99+" : tab.badge}
                    </span>
                  )}
                </span>
                <span>{tab.label}</span>
              </Link>
            );
          })}

          <Button
            type="button"
            variant="ghost"
            onClick={() => setMoreOpen(true)}
            aria-label="更多页面与操作"
            className={cn(
              "group/tab flex h-full w-full flex-col items-center justify-center gap-0.5 rounded-none p-0 text-[11px] font-medium hover:bg-transparent",
              moreActive ? "text-foreground" : "text-muted-foreground",
            )}
          >
            <span className="relative flex size-6 items-center justify-center transition-transform duration-(--motion-instant) group-active/tab:scale-90">
              <MoreHorizontalIcon className="size-5" aria-hidden="true" />
              {moreHasIndicator && (
                <span
                  aria-hidden="true"
                  className="absolute top-0.5 right-0 size-1.5 rounded-full bg-foreground"
                />
              )}
            </span>
            <span>更多</span>
          </Button>
        </div>
      </nav>

      <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
        <SheetContent side="bottom" className="rounded-t-2xl px-4 pt-3 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
          <SheetHeader className="pr-8 pb-2 text-left">
            <SheetTitle className="truncate text-base">
              {siteId ? (activeSite?.configuration.name ?? "当前站点") : "更多功能"}
            </SheetTitle>
            <SheetDescription className="sr-only">选择需要打开的管理页面或快捷操作</SheetDescription>
          </SheetHeader>
          <div className="grid grid-cols-3 gap-2 py-2">
            {moreLinks.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={`${item.to}-${item.label}`}
                  to={item.to}
                  onClick={() => setMoreOpen(false)}
                  className="flex flex-col items-center justify-center gap-1.5 rounded-lg bg-muted/60 px-2 py-3.5 text-center text-xs font-medium text-foreground transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring active:bg-muted"
                >
                  <span className="relative inline-flex items-center justify-center">
                    <Icon className="size-4.5 text-foreground/80" aria-hidden="true" />
                    {"badge" in item && item.badge !== undefined && item.badge > 0 && (
                      <span className="absolute -top-1.5 -right-3 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-foreground px-1 text-[10px] leading-none font-semibold text-background tabular-nums">
                        {item.badge > 99 ? "99+" : item.badge}
                      </span>
                    )}
                    {"dot" in item && item.dot && (
                      <span
                        aria-hidden="true"
                        className="absolute -top-0.5 -right-1.5 size-1.5 rounded-full bg-warning-foreground"
                      />
                    )}
                  </span>
                  <span className="max-w-full truncate">{item.label}</span>
                </Link>
              );
            })}
          </div>
          <div className="mt-2 flex items-center gap-2 border-t pt-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="flex-1"
              onClick={() => {
                setMoreOpen(false);
                void logout().then(() => navigate("/login", { replace: true }));
              }}
            >
              <LogOutIcon data-icon="inline-start" aria-hidden="true" />
              退出登录
            </Button>
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
