import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import {
  ActivityIcon,
  BellIcon,
  BookOpenCheckIcon,
  CheckIcon,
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
import { useDraftNavigation } from "@/context/drafts";
import { useWorkspace } from "@/context/workspace";
import { useScrollFade } from "@/hooks/use-scroll-fade";
import { scopedPath, stripSiteScope, switchScopePath } from "@/lib/scope";
import { getSystemHealthBadges } from "@/lib/system-health";

function isDrillDownRoute(pathname: string): boolean {
  const inner = stripSiteScope(pathname);
  if (inner === "/sites/new" || inner === "/test-payment") return true;
  if (/^\/orders\/[^/]+/.test(inner)) return true;
  if (/^\/notifications\/[^/]+/.test(inner)) return true;
  if (/^\/ledger\/[^/]+/.test(inner)) return true;
  if (/^\/reconciliation\/[^/]+/.test(inner)) return true;
  if (/^\/accounts\/[^/]+/.test(inner)) return true;
  if (/^\/audit\/[^/]+/.test(inner)) return true;
  return false;
}

/**
 * Native-feeling frosted mobile bottom tab bar (`< md`).
 * Keeps all 5 tab positions consistent across global and single-site scope, and surfaces
 * workspace switching + test payment directly inside the "更多" sheet.
 */
export function MobileBottomNav() {
  const location = useLocation();
  const navigate = useNavigate();
  const { logout } = useAuth();
  const { allowNextNavigation } = useDraftNavigation();
  const { siteId, activeSite, sites, sitesHasMore, status, workItemCount } = useWorkspace();
  const [moreOpen, setMoreOpen] = useState(false);
  const workspaceScrollRef = useScrollFade<HTMLDivElement>();

  const { impaired: hasRealSystemIssue } = getSystemHealthBadges(status);

  useEffect(() => {
    setMoreOpen(false);
  }, [location.pathname]);

  if (isDrillDownRoute(location.pathname)) return null;

  const inner = stripSiteScope(location.pathname);

  const tabs = [
    {
      to: scopedPath("/", siteId),
      label: "总览",
      active: inner === "/",
      icon: LayoutDashboardIcon,
    },
    {
      to: scopedPath("/work-items", siteId),
      label: "待处理",
      active: inner.startsWith("/work-items"),
      icon: InboxIcon,
      badge: workItemCount,
    },
    {
      to: scopedPath("/orders", siteId),
      label: "订单",
      active: inner.startsWith("/orders"),
      icon: ReceiptTextIcon,
    },
    {
      to: scopedPath("/notifications", siteId),
      label: "通知",
      active: inner.startsWith("/notifications"),
      icon: BellIcon,
    },
  ];

  const moreActive = !tabs.some((t) => t.active);

  const moreLinks = [
    ...(siteId
      ? [
          { to: scopedPath("/settings/checkout", siteId), label: "收银台", icon: PaletteIcon },
          { to: scopedPath("/settings", siteId), label: "接入与设置", icon: SlidersHorizontalIcon },
        ]
      : []),
    { to: "/ledger", label: "流水对账", icon: LandmarkIcon },
    { to: "/sites", label: "业务网站", icon: GlobeIcon },
    { to: "/accounts", label: "收款账号", icon: CreditCardIcon },
    { to: "/audit", label: "审计日志", icon: BookOpenCheckIcon },
    { to: "/system", label: "系统运维", icon: ActivityIcon, dot: hasRealSystemIssue },
    { to: "/settings", label: "系统设置", icon: SettingsIcon },
  ];

  const switchWorkspace = (nextSiteId: string | null) => {
    setMoreOpen(false);
    void navigate(switchScopePath(location.pathname, nextSiteId));
  };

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
                <span className="relative flex size-6 items-center justify-center transition-opacity duration-(--motion-instant) group-active/tab:opacity-75">
                  <Icon
                    className={cn("size-[19px]", tab.active && "stroke-[2.25]")}
                    aria-hidden="true"
                  />
                  {tab.badge !== undefined && tab.badge > 0 && (
                    <span className="absolute bottom-1/2 left-[calc(50%+8px)] inline-flex h-[16px] min-w-[16px] items-center justify-center rounded-full bg-foreground px-[4px] text-[10px] leading-none font-semibold text-background tabular-nums">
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
              {hasRealSystemIssue && (
                <span
                  aria-hidden="true"
                  className="absolute top-0.5 right-0 size-1.5 rounded-full bg-warning-foreground"
                />
              )}
            </span>
            <span>更多</span>
          </Button>
        </div>
      </nav>

      <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
        <SheetContent
          side="bottom"
          className="overscroll-contain rounded-t-2xl px-4 pt-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))] [&>button]:top-3.5 [&>button]:right-3.5"
        >
          <SheetHeader className="p-0 pr-10 pb-2 text-left">
            <SheetTitle className="truncate text-base">
              {siteId ? (activeSite?.configuration.name ?? "当前站点") : "更多功能"}
            </SheetTitle>
            <SheetDescription className="sr-only">选择需要打开的管理页面、切换工作区或快捷操作</SheetDescription>
          </SheetHeader>

          {sites.length > 0 && (
            <div className="mb-2 flex flex-col gap-1.5 border-b pb-3">
              <span className="text-[11px] font-medium text-muted-foreground">切换工作区</span>
              <div
                ref={workspaceScrollRef}
                className="admin-scroll-fade flex gap-1.5 overflow-x-auto pb-0.5"
              >
                <Button
                  type="button"
                  size="xs"
                  variant={siteId === null ? "default" : "outline"}
                  className="shrink-0"
                  onClick={() => switchWorkspace(null)}
                >
                  {siteId === null && <CheckIcon data-icon="inline-start" aria-hidden="true" />}
                  全部网站
                </Button>
                {sitesHasMore && (
                  <Button type="button" size="xs" variant="outline" className="shrink-0"
                    onClick={() => { setMoreOpen(false); void navigate("/sites"); }}>
                    查找网站
                  </Button>
                )}
                {sites.map((site) => {
                  const active = siteId === site.client_id;
                  return (
                    <Button
                      key={site.client_id}
                      type="button"
                      size="xs"
                      variant={active ? "default" : "outline"}
                      className="max-w-[160px] shrink-0"
                      onClick={() => switchWorkspace(site.client_id)}
                    >
                      {active && <CheckIcon data-icon="inline-start" aria-hidden="true" />}
                      <span className="truncate">{site.configuration.name}</span>
                    </Button>
                  );
                })}
              </div>
            </div>
          )}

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
                void logout().then(() => {
                  allowNextNavigation();
                  void navigate("/login", { replace: true });
                });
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
