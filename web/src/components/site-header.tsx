import { useEffect, useRef } from "react";
import { ArrowLeft } from "lucide-react";
import { useLocation } from "react-router";
import { useSystemName } from "@/branding";
import { isMobileDrillDownRoute } from "@/lib/mobile-routes";
import { useWorkspace } from "@/workspace";
import { Link, useBackNavigation, type ListReturn } from "@/navigation";
import { CommandMenuTrigger } from "@/components/admin/command-menu";
import {
  MobileBottomActionBar,
  MobileChromeProvider,
  MobileHeaderActions,
  MobileHeaderBack,
  MobileHeaderTitle,
  useOptionalMobileChrome,
} from "@/components/admin/mobile-chrome-context";
import { TestPaymentButton } from "@/components/test-payment-provider";
import { ThemeControl } from "@/theme";
import { Button, buttonVariants } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { cn } from "@/lib/utils";

export {
  MobileBottomActionBar,
  MobileChromeProvider as MobileHeaderActionsProvider,
  MobileHeaderActions,
  MobileHeaderBack,
  MobileHeaderTitle,
};

function resolveParentCrumb(
  localPathname: string,
  title: string,
): { label: string; to: string; global: boolean } | null {
  let crumb: { label: string; to: string; global: boolean } | null = null;
  if (/^\/orders\/[^/]+/.test(localPathname)) {
    crumb = { label: "交易订单", to: "/orders", global: false };
  } else if (/^\/notifications\/[^/]+/.test(localPathname)) {
    crumb = { label: "回调通知监控", to: "/notifications", global: false };
  } else if (/^\/reconciliation\/(exceptions|conflicts)\/[^/]+/.test(localPathname)) {
    crumb = { label: "待办收件箱", to: "/work-items", global: false };
  } else if (
    /^\/(reconciliation\/(transactions|ledger)|ledger)\/[^/]+/.test(localPathname)
  ) {
    crumb = { label: "支付宝流水", to: "/reconciliation", global: true };
  } else if (/^\/reconciliation\/matches\/[^/]+/.test(localPathname)) {
    crumb = { label: "交易订单", to: "/orders", global: false };
  } else if (/^\/audit\/.+/.test(localPathname)) {
    crumb = { label: "安全审计日志", to: "/audit", global: true };
  } else if (localPathname === "/sites/new" || localPathname === "/sites/defaults") {
    crumb = { label: "商户网站", to: "/sites", global: true };
  } else if (/^\/settings\/accounts\/[^/]+/.test(localPathname)) {
    crumb = { label: "收款渠道", to: "/settings/accounts", global: true };
  } else if (/^\/settings\/archives\/[^/]+\/orders\/[^/]+/.test(localPathname)) {
    const archiveId = localPathname.split("/")[3] ?? "";
    crumb = {
      label: "归档详情",
      to: `/settings/archives/${archiveId}`,
      global: true,
    };
  } else if (/^\/settings\/archives\/[^/]+/.test(localPathname)) {
    crumb = { label: "历史冷数据归档", to: "/settings/archives", global: true };
  } else if (localPathname === "/settings/archives") {
    crumb = { label: "数据备份与恢复", to: "/settings/backup", global: true };
  } else if (/^\/settings\/security\/.+/.test(localPathname)) {
    crumb = { label: "登录与访问安全", to: "/settings/security", global: true };
  } else if (localPathname === "/settings/backup/edit") {
    crumb = { label: "数据备份与恢复", to: "/settings/backup", global: true };
  }
  return crumb && crumb.label !== title ? crumb : null;
}

function MobileBackButton() {
  const chrome = useOptionalMobileChrome();
  const back = chrome?.back;
  const listReturn: ListReturn | null =
    back && back.to
      ? {
          to: back.to,
          label: back.label,
          state: back.state,
          global: back.global ?? true,
          fromKey: back.fromKey,
          canPop: back.canPop,
        }
      : null;
  const goBack = useBackNavigation(listReturn);

  if (!back) return null;

  if (back.onBack) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon"
        data-mobile-header-back=""
        aria-label={back.label}
        onClick={back.onBack}
        className="-ml-2 size-9 shrink-0 text-foreground md:hidden"
      >
        <ArrowLeft className="size-4.5" aria-hidden="true" />
      </Button>
    );
  }

  if (!back.to) return null;

  return (
    <Link
      global={back.global ?? true}
      to={back.to}
      state={
        back.state && typeof back.state === "object"
          ? { ...(back.state as Record<string, unknown>), listReturnRestore: true }
          : { listReturnRestore: true }
      }
      data-mobile-header-back=""
      aria-label={back.label}
      onClick={(event) => {
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        ) {
          return;
        }
        event.preventDefault();
        goBack();
      }}
      className={cn(
        buttonVariants({ variant: "ghost", size: "icon" }),
        "-ml-2 size-9 shrink-0 text-foreground md:hidden",
      )}
    >
      <ArrowLeft className="size-4.5" aria-hidden="true" />
    </Link>
  );
}

export function SiteHeader({
  title,
  overview = false,
  busy = false,
}: {
  title: string;
  overview?: boolean;
  busy?: boolean;
}) {
  const systemName = useSystemName();
  const location = useLocation();
  const scope = useWorkspace();
  const chrome = useOptionalMobileChrome();
  const prevTitleRef = useRef(title);
  const animateTitle = prevTitleRef.current !== title;
  useEffect(() => {
    prevTitleRef.current = title;
  }, [title]);

  const siteName = scope.clientId
    ? (scope.site?.data?.data.configuration.name ?? scope.clientId)
    : null;
  const localPathname = scope.clientId
    ? location.pathname.slice(scope.base.length) || "/"
    : location.pathname;
  const parentCrumb = resolveParentCrumb(localPathname, title);
  const drillDown = isMobileDrillDownRoute(location.pathname, location.search);

  // Preserve active list query params when clicking the desktop parent breadcrumb matching listReturn.
  const savedReturn =
    location.state && typeof location.state === "object"
      ? ((location.state as { listReturn?: ListReturn }).listReturn ?? null)
      : null;
  const parentCrumbFullTarget = parentCrumb
    ? (() => {
        const expectedPath =
          parentCrumb.global || !scope.clientId
            ? parentCrumb.to
            : `${scope.base}${parentCrumb.to}`;
        if (savedReturn && savedReturn.to.split(/[?#]/)[0] === expectedPath) {
          return {
            to: savedReturn.to,
            global: true,
            state:
              savedReturn.state && typeof savedReturn.state === "object"
                ? { ...(savedReturn.state as Record<string, unknown>), listReturnRestore: true }
                : { listReturnRestore: true },
          };
        }
        return { to: parentCrumb.to, global: parentCrumb.global, state: undefined };
      })()
    : null;

  const mobileTitle = chrome?.titleOverride;

  return (
    <header
      data-slot="site-header"
      data-mobile-drilldown={drillDown ? "true" : undefined}
      className="sticky top-0 z-20 flex min-h-12 shrink-0 items-center gap-1.5 border-b bg-background/95 pt-[env(safe-area-inset-top)] pr-[max(0.75rem,env(safe-area-inset-right))] pl-[max(1rem,env(safe-area-inset-left))] backdrop-blur supports-backdrop-filter:bg-background/85 md:gap-2 md:pr-[max(1rem,env(safe-area-inset-right))] lg:px-6"
    >
      {/* Desktop sidebar toggle (hidden on mobile where bottom nav "更多" owns navigation) */}
      <SidebarTrigger className="-ml-1 hidden md:inline-flex" aria-label="切换导航" />
      <Separator
        orientation="vertical"
        className="mx-1 hidden h-4 data-vertical:self-auto md:block"
      />

      {/* Mobile native ← back button for drill-down & single-site workspace */}
      <MobileBackButton />

      {/* Mobile title area (single source of truth on < md) */}
      <div className="flex min-w-0 flex-1 items-center gap-1.5 md:hidden">
        {mobileTitle ? (
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-[15px] font-semibold tracking-tight text-foreground">
              {mobileTitle.title}
            </span>
            {mobileTitle.badge}
          </div>
        ) : (
          <span
            key={title}
            className={cn(
              "truncate font-semibold tracking-tight text-foreground",
              drillDown ? "text-[15px]" : "text-base",
              animateTitle && "admin-fade-enter",
            )}
          >
            {title}
          </span>
        )}
      </div>

      {/* Desktop breadcrumb */}
      <Breadcrumb aria-label="面包屑导航" className="hidden min-w-0 flex-1 md:block">
        <BreadcrumbList className="min-w-0 flex-nowrap">
          <BreadcrumbItem className="hidden min-w-0 max-w-36 xl:inline-flex">
            {siteName ? (
              <BreadcrumbLink className="truncate" render={<Link global to="/sites" />}>
                商户网站
              </BreadcrumbLink>
            ) : (
              <BreadcrumbLink className="truncate" render={<Link global to="/" />}>
                {systemName} 控制台
              </BreadcrumbLink>
            )}
          </BreadcrumbItem>
          {siteName && (
            <>
              <BreadcrumbSeparator className="hidden xl:list-item" />
              <BreadcrumbItem className="hidden min-w-0 max-w-44 lg:inline-flex">
                <BreadcrumbLink className="truncate" render={<Link global to={scope.base} />}>
                  {siteName}
                </BreadcrumbLink>
              </BreadcrumbItem>
            </>
          )}
          {parentCrumb && parentCrumbFullTarget && (
            <>
              <BreadcrumbSeparator
                className={siteName ? "hidden lg:list-item" : "hidden xl:list-item"}
              />
              <BreadcrumbItem className="hidden min-w-0 max-w-36 lg:inline-flex">
                <BreadcrumbLink
                  className="truncate"
                  render={
                    <Link
                      global={parentCrumbFullTarget.global}
                      to={parentCrumbFullTarget.to}
                      state={parentCrumbFullTarget.state}
                    />
                  }
                >
                  {parentCrumb.label}
                </BreadcrumbLink>
              </BreadcrumbItem>
            </>
          )}
          <BreadcrumbSeparator
            className={siteName || parentCrumb ? "hidden lg:list-item" : "hidden xl:list-item"}
          />
          <BreadcrumbItem className="min-w-0">
            <BreadcrumbPage
              key={title}
              className={
                animateTitle
                  ? "admin-fade-enter truncate font-medium"
                  : "truncate font-medium"
              }
            >
              {title}
            </BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>

      <div
        className="-mr-1 ml-auto flex shrink-0 items-center gap-0.5 md:mr-0 md:gap-1.5"
        inert={busy}
      >
        <div
          ref={chrome?.setActionsHost}
          data-mobile-header-actions=""
          className="flex shrink-0 items-center gap-0.5 empty:hidden md:hidden"
        />
        <div className={cn(drillDown && "hidden md:block")}>
          <CommandMenuTrigger />
        </div>
        {!overview && !scope.clientId && (
          <div className="hidden xl:block">
            <TestPaymentButton size="sm" variant="ghost">
              测试收款
            </TestPaymentButton>
          </div>
        )}
        <div className="hidden md:block">
          <ThemeControl />
        </div>
      </div>
    </header>
  );
}
