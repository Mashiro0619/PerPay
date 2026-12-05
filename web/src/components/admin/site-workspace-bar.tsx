import { useRef } from "react";
import { ArrowLeft, Copy, Globe, MoreHorizontal, Palette } from "lucide-react";
import { useLocation } from "react-router";
import { useWorkspace } from "@/workspace";
import { isSingleSiteDetailRoute } from "@/lib/mobile-routes";
import { useHorizontalScrollFade } from "@/hooks/use-scroll-fade";
import { useIsMobile } from "@/hooks/use-mobile";
import { Link, useBackNavigation, useDetailBack, useNavigate } from "@/navigation";
import { cn } from "@/lib/utils";
import {
  MobileHeaderActions,
  MobileHeaderBack,
  MobileHeaderTitle,
} from "@/components/admin/mobile-chrome-context";
import { CopyableText } from "@/components/admin/page-shell";
import { StatusPill } from "@/components/admin/status-pill";
import { TestPaymentButton } from "@/components/test-payment-provider";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const SITE_TABS = [
  { id: "overview", label: "概览", path: "", exact: true },
  { id: "orders", label: "订单", path: "/orders" },
  { id: "work-items", label: "待办", path: "/work-items" },
  { id: "notifications", label: "回调", path: "/notifications" },
  { id: "integration", label: "接口与密钥", path: "/settings/integration" },
  { id: "collection", label: "收款账号", path: "/settings/collection" },
  { id: "policy", label: "交易规则", path: "/settings/orders" },
  { id: "basic", label: "基本设置", path: "/settings/basic" },
] as const;

const SITE_SETTINGS_TABS = [
  { id: "integration", label: "接口与密钥", path: "/settings/integration" },
  { id: "collection", label: "收款账号", path: "/settings/collection" },
  { id: "policy", label: "交易规则", path: "/settings/orders" },
  { id: "basic", label: "基本设置", path: "/settings/basic" },
] as const;

export function SiteWorkspaceBar() {
  const { clientId, base, site } = useWorkspace();
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const scrollTabsRef = useRef<HTMLElement | null>(null);
  useHorizontalScrollFade(scrollTabsRef);
  const backToSites = useDetailBack("/sites", "返回商户网站", { global: true });
  const goBackToSites = useBackNavigation(backToSites);

  if (!clientId || !site?.data) return null;

  const isDetail = isSingleSiteDetailRoute(pathname, search);
  const data = site.data.data;
  const publicClientId = data.api_client_id ?? data.client_id;
  const notificationsEnabled = data.configuration.notifications_enabled;
  const hasCollectionAccounts =
    (data.configuration.collection?.accounts.length ?? 0) > 0;
  const canTestPayment =
    data.configuration.accepting_orders && hasCollectionAccounts;
  const testDisabledReason = !data.configuration.accepting_orders
    ? "网站已暂停接单，恢复后可发起测试收款"
    : !hasCollectionAccounts
      ? "请先为该网站分配收款账号"
      : undefined;
  const local =
    pathname
      .replace(/^\/sites\/[^/]+/i, "")
      .replace(/\/+$/, "") || "/";
  const isSettingsSubroute = local === "/settings" || local.startsWith("/settings/");
  const currentSettingsSection = isSettingsSubroute
    ? local.split("/")[2] || "basic"
    : "basic";
  const displayStudioState = { returnToSection: currentSettingsSection };

  function isTabActive(tab: { id: string; path: string; exact?: boolean }) {
    if (tab.exact) return local === "/";
    if (tab.id === "basic") {
      return local === "/settings" || local === "/settings/basic";
    }
    if (tab.id === "work-items") {
      return (
        local === tab.path ||
        local.startsWith(tab.path + "/") ||
        local.startsWith("/reconciliation")
      );
    }
    return local === tab.path || local.startsWith(tab.path + "/");
  }

  function copyClientId() {
    if (!navigator.clipboard?.writeText) {
      toast.add({ type: "error", title: "复制失败，请手动复制", timeout: 3000 });
      return;
    }
    void navigator.clipboard
      .writeText(publicClientId)
      .then(() => toast.add({ type: "success", title: "已复制网站 Client ID", timeout: 2200 }))
      .catch(() => toast.add({ type: "error", title: "复制失败", timeout: 3000 }));
  }

  // On mobile single-site detail routes (e.g. /sites/:id/orders/:orderId), collapse completely so
  // the detail screen has clean native ← Back chrome.
  if (isMobile && isDetail) {
    return null;
  }

  return (
    <>
      {isMobile && !isDetail && (
        <>
          <MobileHeaderBack back={{ ...backToSites, label: "返回商户网站" }} />
          <MobileHeaderTitle
            title={data.configuration.name}
            badgeKey={data.configuration.accepting_orders}
            badge={
              <span
                aria-label={data.configuration.accepting_orders ? "接单中" : "已暂停接单"}
                title={data.configuration.accepting_orders ? "接单中" : "已暂停接单"}
                className={cn(
                  "size-2 shrink-0 rounded-full",
                  data.configuration.accepting_orders ? "bg-emerald-500" : "bg-amber-500",
                )}
              />
            }
          />
          <MobileHeaderActions>
            {canTestPayment && (
              <TestPaymentButton
                iconOnly
                size="icon"
                variant="ghost"
                aria-label="测试本站收款"
              >
                测试本站收款
              </TestPaymentButton>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="本站更多操作"
                  />
                }
              >
                <MoreHorizontal aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuItem
                  onClick={() =>
                    void navigate(`${base}/settings/display`, {
                      global: true,
                      state: displayStudioState,
                    })
                  }
                >
                  <Palette className="size-4" aria-hidden="true" />
                  收银台设计室
                </DropdownMenuItem>
                <DropdownMenuItem onClick={copyClientId}>
                  <Copy className="size-4" aria-hidden="true" />
                  复制 Client ID
                </DropdownMenuItem>
                {testDisabledReason && (
                  <DropdownMenuItem disabled className="text-xs whitespace-normal">
                    无法测试收款：{testDisabledReason}
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </MobileHeaderActions>
        </>
      )}

      {/* Semantic H1 preserved on mobile single-site primary tabs without taking vertical chrome */}
      {isMobile && (local === "/" || local === "/orders" || local === "/notifications") && (
        <h1 className="sr-only">{data.configuration.name}</h1>
      )}

      {/* Mobile compact horizontal pill strip shown ONLY inside /settings/* sub-routes */}
      {isMobile && isSettingsSubroute && (
        <div className="min-w-0 border-b bg-muted/20 px-3 py-2 md:hidden">
          <nav
            ref={scrollTabsRef}
            aria-label="单站设置分类"
            className="mobile-tabs-scroll flex items-center gap-1.5"
          >
            {SITE_SETTINGS_TABS.map((tab) => {
              const active = isTabActive(tab);
              return (
                <Link
                  key={tab.id}
                  global
                  to={`${base}${tab.path}`}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "inline-flex min-h-9 shrink-0 items-center rounded-full border px-3 text-xs font-medium whitespace-nowrap transition-colors",
                    active
                      ? "border-foreground/25 bg-foreground text-background"
                      : "border-border bg-background text-muted-foreground active:text-foreground",
                  )}
                >
                  {tab.label}
                </Link>
              );
            })}
          </nav>
        </div>
      )}

      {/* Desktop & tablet (`md+`) full workspace bar */}
      <div className="hidden min-w-0 border-b bg-muted/20 md:block">
        <div className="mx-auto flex w-full max-w-7xl min-w-0 flex-col gap-3 px-4 pt-4 lg:px-8">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
              <Link
                global
                to={backToSites.to}
                state={backToSites.state}
                onClick={(event) => {
                  if (
                    !backToSites.canPop ||
                    event.defaultPrevented ||
                    event.button !== 0 ||
                    event.metaKey ||
                    event.ctrlKey ||
                    event.shiftKey ||
                    event.altKey
                  ) {
                    return;
                  }
                  if (backToSites.to.split(/[?#]/)[0] === "/sites") {
                    event.preventDefault();
                    goBackToSites();
                  }
                }}
                className={cn(
                  buttonVariants({ variant: "ghost", size: "xs" }),
                  "-ml-1.5 text-muted-foreground hover:text-foreground",
                )}
              >
                <ArrowLeft data-icon="inline-start" />
                商户网站
              </Link>
              <span aria-hidden="true" className="text-muted-foreground/40">
                /
              </span>
              <div className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                <Globe className="size-3.5" />
              </div>
              {local === "/" || local === "/orders" || local === "/notifications" ? (
                <h1 className="max-w-full truncate text-base font-semibold text-foreground">
                  {data.configuration.name}
                </h1>
              ) : (
                <span className="max-w-full truncate text-base font-semibold text-foreground">
                  {data.configuration.name}
                </span>
              )}
              <CopyableText
                value={publicClientId}
                label="复制网站 Client ID"
                className="ml-0 inline-flex max-w-64 rounded-md border bg-background px-2 py-0.5 font-mono text-xs text-muted-foreground hover:border-foreground/20 hover:bg-muted/60 hover:text-foreground hover:no-underline lg:max-w-sm"
              >
                {publicClientId}
              </CopyableText>
              <StatusPill tone={data.configuration.accepting_orders ? "success" : "warning"}>
                {data.configuration.accepting_orders ? "接单中" : "已暂停接单"}
              </StatusPill>
            </div>

            <div className="flex w-auto shrink-0 flex-wrap items-center gap-2">
              <Link
                global
                to={`${base}/settings/display`}
                state={displayStudioState}
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                <Palette data-icon="inline-start" />
                收银台设计室
              </Link>
              {testDisabledReason ? (
                <Tooltip>
                  <TooltipTrigger render={<span className="inline-flex" tabIndex={0} />}>
                    <TestPaymentButton size="sm" disabled>
                      测试本站收款
                    </TestPaymentButton>
                  </TooltipTrigger>
                  <TooltipContent>{testDisabledReason}</TooltipContent>
                </Tooltip>
              ) : (
                <TestPaymentButton size="sm" disabled={!canTestPayment}>
                  测试本站收款
                </TestPaymentButton>
              )}
            </div>
          </div>

          <nav
            aria-label="单站工作区导航"
            className="-mb-px flex flex-wrap items-center gap-x-1 gap-y-0.5"
          >
            {SITE_TABS.map((tab) => {
              const active = isTabActive(tab);
              const mutedOff = tab.id === "notifications" && !notificationsEnabled;
              return (
                <Link
                  key={tab.id}
                  global
                  to={`${base}${tab.path}`}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "relative inline-flex shrink-0 items-center gap-1 rounded-t-md px-2.5 py-2 text-[13px] font-medium whitespace-nowrap transition-colors duration-(--motion-fast) hover:bg-muted/50 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none lg:px-3 lg:text-sm",
                    active
                      ? "text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span className={mutedOff ? "opacity-60" : undefined}>{tab.label}</span>
                  {mutedOff && (
                    <span className="rounded bg-muted px-1 py-0.5 text-[10px] leading-none font-normal text-muted-foreground">
                      已关
                    </span>
                  )}
                  {active && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-2 bottom-0 h-0.5 rounded-t-full bg-foreground"
                    />
                  )}
                </Link>
              );
            })}
          </nav>
        </div>
      </div>
    </>
  );
}
