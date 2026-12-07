import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import {
  ActivityIcon,
  ArrowLeftIcon,
  BellIcon,
  BookOpenCheckIcon,
  CheckIcon,
  ChevronsUpDownIcon,
  CreditCardIcon,
  EllipsisVerticalIcon,
  GlobeIcon,
  InboxIcon,
  KeyRoundIcon,
  LandmarkIcon,
  LayoutDashboardIcon,
  LogOutIcon,
  PaletteIcon,
  PlusIcon,
  ReceiptTextIcon,
  SearchIcon,
  SettingsIcon,
  SlidersHorizontalIcon,
  WalletCardsIcon,
} from "lucide-react";
import { cn } from "cn";
import { useSystemName } from "@/branding";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { useAuth } from "@/context/auth";
import { useWorkspace } from "@/context/workspace";
import { shortId, shortcutLabel } from "@/lib/format";
import { scopedPath, siteBasePath, stripSiteScope, switchScopePath } from "@/lib/scope";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ThemeControl } from "@/theme";
import { CommandPalette } from "./command-palette";
import { MobileBottomNav } from "./mobile-bottom-nav";
import { StatusPill } from "./status-badge";
import { TestPaymentDialog } from "./test-payment-dialog";

interface Crumb {
  readonly label: string;
  readonly to?: string;
}

function readInitialSidebarOpen(): boolean {
  if (typeof window === "undefined") return true;
  if (window.innerWidth < 1024) return false;
  const match = /(?:^|;\s*)sidebar_state=(true|false)(?:;|$)/.exec(document.cookie);
  if (match?.[1] === "false") return false;
  return true;
}

function isOverviewRoute(pathname: string, siteId: string | null): boolean {
  const sub = stripSiteScope(pathname);
  if (siteId) return sub === "/" || sub === "";
  return pathname === "/";
}

/** Top-level section routes promote the SiteHeader title to `<h1>` (matching dashboard-01, zero duplicate banner). */
function isTopLevelHeaderRoute(pathname: string, siteId: string | null): boolean {
  const sub = stripSiteScope(pathname);
  if (siteId) {
    return (
      sub === "/" ||
      sub === "/work-items" ||
      sub === "/orders" ||
      sub === "/notifications" ||
      sub === "/settings" ||
      /^\/settings\/[^/]+$/.test(sub)
    );
  }
  return (
    pathname === "/" ||
    pathname === "/work-items" ||
    pathname === "/orders" ||
    pathname === "/notifications" ||
    pathname === "/ledger" ||
    pathname === "/reconciliation" ||
    pathname === "/sites" ||
    pathname === "/accounts" ||
    pathname === "/audit" ||
    pathname === "/system" ||
    pathname === "/archives" ||
    pathname === "/settings" ||
    /^\/settings\/[^/]+$/.test(pathname) ||
    pathname === "/test-payment"
  );
}

function buildBreadcrumbs(
  pathname: string,
  siteId: string | null,
  activeSiteName: string | null,
  fromState?: string,
): Crumb[] {
  const fromWorkItems = fromState === "work-items";
  if (siteId) {
    const base = siteBasePath(siteId);
    const sub = stripSiteScope(pathname);
    const siteLabel = activeSiteName ?? shortId(siteId);
    if (sub === "/") {
      return [
        { label: "业务网站", to: "/sites" },
        { label: siteLabel },
      ];
    }
    const root: Crumb[] = [
      { label: "业务网站", to: "/sites" },
      { label: siteLabel, to: base },
    ];
    if (sub === "/orders") return [...root, { label: "订单" }];
    if (sub.startsWith("/orders/"))
      return [...root, { label: "订单", to: `${base}/orders` }, { label: "订单详情" }];
    if (sub === "/work-items") return [...root, { label: "待处理" }];
    if (sub === "/notifications") return [...root, { label: "回调通知" }];
    if (sub.startsWith("/notifications/")) {
      return [
        ...root,
        fromWorkItems
          ? { label: "待处理", to: `${base}/work-items` }
          : { label: "回调通知", to: `${base}/notifications` },
        { label: "通知详情" },
      ];
    }
    if (sub.startsWith("/reconciliation/exceptions/")) {
      return [...root, { label: "待处理", to: `${base}/work-items` }, { label: "账务异常" }];
    }
    if (sub.startsWith("/reconciliation/conflicts/")) {
      return [...root, { label: "待处理", to: `${base}/work-items` }, { label: "账本冲突" }];
    }
    if (sub.startsWith("/reconciliation/matches/")) {
      return [...root, { label: "订单", to: `${base}/orders` }, { label: "收款关联" }];
    }
    if (sub.startsWith("/reconciliation/candidates/")) {
      return [...root, { label: "订单", to: `${base}/orders` }, { label: "候选匹配" }];
    }
    if (sub.startsWith("/reconciliation/ledger/")) {
      return [...root, { label: "订单", to: `${base}/orders` }, { label: "流水详情" }];
    }
    if (sub.startsWith("/reconciliation/")) {
      return [...root, { label: "待处理", to: `${base}/work-items` }, { label: "记录详情" }];
    }
    if (sub === "/settings/checkout" || sub === "/settings/display") {
      return [...root, { label: "收银台" }];
    }
    if (sub.startsWith("/settings")) return [...root, { label: "接入与设置" }];
    return root;
  }

  if (pathname === "/") return [{ label: "总览" }];
  if (pathname === "/work-items") return [{ label: "待处理" }];
  if (pathname === "/orders") return [{ label: "订单" }];
  if (pathname.startsWith("/orders/")) return [{ label: "订单", to: "/orders" }, { label: "订单详情" }];
  if (pathname === "/notifications") return [{ label: "回调通知" }];
  if (pathname.startsWith("/notifications/")) {
    return [
      fromWorkItems
        ? { label: "待处理", to: "/work-items" }
        : { label: "回调通知", to: "/notifications" },
      { label: "通知详情" },
    ];
  }
  if (pathname === "/ledger" || pathname === "/reconciliation") return [{ label: "流水对账" }];
  if (pathname.startsWith("/ledger/") || pathname.startsWith("/reconciliation/ledger/")) {
    return [{ label: "流水对账", to: "/ledger" }, { label: "流水详情" }];
  }
  if (pathname.startsWith("/reconciliation/exceptions/")) {
    return [
      fromWorkItems
        ? { label: "待处理", to: "/work-items" }
        : { label: "流水对账", to: "/ledger?tab=exceptions" },
      { label: "账务异常" },
    ];
  }
  if (pathname.startsWith("/reconciliation/conflicts/")) {
    return [
      fromWorkItems
        ? { label: "待处理", to: "/work-items" }
        : { label: "流水对账", to: "/ledger?tab=conflicts" },
      { label: "账本冲突" },
    ];
  }
  if (pathname.startsWith("/reconciliation/matches/")) {
    return [{ label: "流水对账", to: "/ledger?tab=matches" }, { label: "收款关联" }];
  }
  if (pathname.startsWith("/reconciliation/candidates/")) {
    return [{ label: "流水对账", to: "/ledger?tab=exceptions" }, { label: "候选匹配" }];
  }
  if (pathname.startsWith("/reconciliation/")) {
    return [{ label: "流水对账", to: "/ledger" }, { label: "记录详情" }];
  }
  if (pathname === "/sites") return [{ label: "业务网站" }];
  if (pathname === "/sites/new") return [{ label: "业务网站", to: "/sites" }, { label: "新建网站" }];
  if (pathname === "/accounts") return [{ label: "收款账号" }];
  if (pathname.startsWith("/accounts/"))
    return [{ label: "收款账号", to: "/accounts" }, { label: "账号配置" }];
  if (pathname === "/audit") return [{ label: "审计日志" }];
  if (pathname.startsWith("/audit/"))
    return [{ label: "审计日志", to: "/audit" }, { label: "事件详情" }];
  if (pathname === "/archives") return [{ label: "系统运维", to: "/system" }, { label: "历史归档" }];
  if (pathname.startsWith("/archives/"))
    return [
      { label: "系统运维", to: "/system" },
      { label: "历史归档", to: "/system?tab=archives" },
      { label: "归档内容" },
    ];
  if (pathname === "/system") return [{ label: "系统运维" }];
  if (pathname.startsWith("/settings")) return [{ label: "系统设置" }];
  if (pathname === "/test-payment") return [{ label: "测试收款" }];
  return [{ label: "页面未找到" }];
}

function WorkspaceBrandSwitcher() {
  const location = useLocation();
  const navigate = useNavigate();
  const systemName = useSystemName();
  const { demoReadOnly } = useAuth();
  const { siteId, activeSite, sites } = useWorkspace();
  const { setOpenMobile } = useSidebar();
  const [open, setOpen] = useState(false);
  const cmdRef = useRef<HTMLDivElement | null>(null);
  const searchable = sites.length > 5;

  useEffect(() => {
    if (!open || searchable) return;
    const frame = window.requestAnimationFrame(() => cmdRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [open, searchable]);

  const selectScope = (nextSiteId: string | null) => {
    setOpen(false);
    setOpenMobile(false);
    void navigate(switchScopePath(location.pathname, nextSiteId));
  };

  const brandLabel = activeSite ? activeSite.configuration.name : systemName;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <SidebarMenuButton
            aria-label={`${brandLabel}，切换工作区`}
            className="data-[slot=sidebar-menu-button]:p-1.5! data-popup-open:bg-sidebar-accent data-popup-open:text-sidebar-accent-foreground"
          />
        }
      >
        <WalletCardsIcon className="size-5!" aria-hidden="true" />
        <span className="truncate text-base font-semibold">{brandLabel}</span>
        <ChevronsUpDownIcon
          className="ml-auto size-4 text-sidebar-foreground/55"
          aria-hidden="true"
        />
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} className="w-64 overflow-hidden p-0">
        <Command ref={cmdRef} tabIndex={searchable ? undefined : -1}>
          {searchable && <CommandInput placeholder="切换业务网站…" />}
          <CommandList className="admin-vscroll-fade max-h-80">
            <CommandEmpty>未找到匹配的网站</CommandEmpty>
            <CommandGroup heading="工作区">
              <CommandItem value="全部网站 global all" onSelect={() => selectScope(null)}>
                <GlobeIcon className="text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">全部网站</span>
                <span className="text-xs text-muted-foreground tabular-nums">{sites.length}</span>
                {siteId === null && <CheckIcon className="shrink-0" aria-hidden="true" />}
              </CommandItem>
            </CommandGroup>
            {sites.length > 0 && (
              <>
                <CommandSeparator />
                <CommandGroup heading={`业务网站（${sites.length}）`}>
                  {sites.map((site) => (
                    <CommandItem
                      key={site.client_id}
                      value={`${site.configuration.name} ${site.client_id} ${site.api_client_id ?? ""}`}
                      onSelect={() => selectScope(site.client_id)}
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          site.configuration.accepting_orders
                            ? "bg-success-foreground"
                            : "bg-muted-foreground/45",
                        )}
                      />
                      <span className="min-w-0 flex-1 truncate">{site.configuration.name}</span>
                      {!site.configuration.accepting_orders && (
                        <span className="shrink-0 text-[11px] text-muted-foreground">暂停</span>
                      )}
                      {siteId === site.client_id && (
                        <CheckIcon className="shrink-0" aria-hidden="true" />
                      )}
                    </CommandItem>
                  ))}
                </CommandGroup>
              </>
            )}
          </CommandList>
          <div className="flex flex-col gap-0.5 border-t bg-muted/20 p-1">
            {!demoReadOnly && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 w-full justify-start gap-2 rounded-md px-2 text-sm font-normal text-foreground"
                onClick={() => {
                  setOpen(false);
                  setOpenMobile(false);
                  void navigate("/sites/new");
                }}
              >
                <PlusIcon data-icon="inline-start" className="text-muted-foreground" aria-hidden="true" />
                <span>新建业务网站</span>
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 w-full justify-start gap-2 rounded-md px-2 text-sm font-normal text-foreground"
              onClick={() => {
                setOpen(false);
                setOpenMobile(false);
                void navigate("/sites");
              }}
            >
              <SlidersHorizontalIcon
                data-icon="inline-start"
                className="text-muted-foreground"
                aria-hidden="true"
              />
              <span>管理全部网站</span>
            </Button>
          </div>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function NavUser() {
  const navigate = useNavigate();
  const { session, logout } = useAuth();
  const { isMobile, setOpenMobile } = useSidebar();
  const username = session?.username ?? "admin";
  const initials = username.slice(0, 2).toUpperCase();

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <SidebarMenuButton size="lg" className="aria-expanded:bg-sidebar-accent" />
            }
          >
            <Avatar className="size-8 rounded-lg">
              <AvatarFallback className="rounded-lg text-xs font-medium">
                {initials}
              </AvatarFallback>
            </Avatar>
            <div className="grid flex-1 text-left text-sm leading-tight">
              <span className="truncate font-medium">{username}</span>
              <span className="truncate text-xs text-muted-foreground">实例管理员</span>
            </div>
            <EllipsisVerticalIcon className="ml-auto" aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="min-w-56"
            side={isMobile ? "bottom" : "right"}
            align="end"
            sideOffset={4}
          >
            <DropdownMenuGroup>
              <DropdownMenuLabel className="p-0 font-normal">
                <div className="flex items-center gap-2 px-1.5 py-1.5 text-left text-sm">
                  <Avatar className="size-8 rounded-lg">
                    <AvatarFallback className="rounded-lg text-xs font-medium">
                      {initials}
                    </AvatarFallback>
                  </Avatar>
                  <div className="grid flex-1 text-left text-sm leading-tight">
                    <span className="truncate font-medium">{username}</span>
                    <span className="truncate text-xs text-muted-foreground">实例管理员</span>
                  </div>
                </div>
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem
                onClick={() => {
                  setOpenMobile(false);
                  void navigate("/settings/security");
                }}
              >
                <KeyRoundIcon aria-hidden="true" />
                <span>安全与访问</span>
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem
                variant="destructive"
                onClick={() => {
                  setOpenMobile(false);
                  void logout().then(() => navigate("/login", { replace: true }));
                }}
              >
                <LogOutIcon aria-hidden="true" />
                <span>退出登录</span>
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function AppSidebar({ shortcutDisplay }: { shortcutDisplay: string }) {
  const location = useLocation();
  const { siteId, status, workItemCount, setCommandOpen } = useWorkspace();
  const { setOpenMobile } = useSidebar();

  const closeMobile = () => setOpenMobile(false);
  const isExact = (path: string) => location.pathname === path;
  const isSection = (path: string) =>
    location.pathname === path || location.pathname.startsWith(`${path}/`);

  const mainItems = useMemo(
    () => [
      {
        label: "总览",
        to: scopedPath("/", siteId),
        icon: LayoutDashboardIcon,
        active: isExact(scopedPath("/", siteId)),
      },
      {
        label: "待处理",
        to: scopedPath("/work-items", siteId),
        icon: InboxIcon,
        active: isSection(scopedPath("/work-items", siteId)),
        badge: workItemCount > 0 ? (workItemCount > 99 ? "99+" : String(workItemCount)) : undefined,
      },
      {
        label: "订单",
        to: scopedPath("/orders", siteId),
        icon: ReceiptTextIcon,
        active: isSection(scopedPath("/orders", siteId)),
      },
      {
        label: "回调通知",
        to: scopedPath("/notifications", siteId),
        icon: BellIcon,
        active: isSection(scopedPath("/notifications", siteId)),
      },
    ],
    [siteId, location.pathname, workItemCount],
  );

  // Match the exact non-ignored conflict count displayed in LedgerPage's conflicts tab.
  const openConflicts = status?.work_items?.ledger_conflicts ?? 0;

  // Distinguish genuine runtime/backup impairment ("关注") from fresh-instance awaiting first backup ("待备份").
  const waitingFirstBackup = Boolean(
    status &&
      status.backup.status !== "healthy" &&
      status.backup.status !== "disabled" &&
      !status.backup.last_success_at &&
      !status.backup.last_error_at &&
      !status.backup.recovery_required &&
      !status.backup.clock_moved_backwards &&
      !status.backup.configuration_mismatch,
  );
  const systemImpaired = Boolean(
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
        (status.backup.status !== "healthy" &&
          status.backup.status !== "disabled" &&
          !waitingFirstBackup)),
  );
  const systemBadgeLabel = systemImpaired ? "关注" : waitingFirstBackup ? "待备份" : null;

  const mainMenu = (
    <SidebarMenu>
      {mainItems.map((item) => (
        <SidebarMenuItem key={item.to}>
          <SidebarMenuButton
            isActive={item.active}
            className={item.badge ? "pr-8" : undefined}
            render={<Link to={item.to} onClick={closeMobile} />}
          >
            <item.icon aria-hidden="true" />
            <span>{item.label}</span>
          </SidebarMenuButton>
          {item.badge && (
            <SidebarMenuBadge className="text-sidebar-foreground/70">
              {item.badge}
            </SidebarMenuBadge>
          )}
        </SidebarMenuItem>
      ))}
      {siteId && (
        <>
          <SidebarMenuItem>
            <SidebarMenuButton
              isActive={
                location.pathname === scopedPath("/settings/checkout", siteId) ||
                location.pathname === scopedPath("/settings/display", siteId)
              }
              render={<Link to={scopedPath("/settings/checkout", siteId)} onClick={closeMobile} />}
            >
              <PaletteIcon aria-hidden="true" />
              <span>收银台</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton
              isActive={
                isSection(scopedPath("/settings", siteId)) &&
                location.pathname !== scopedPath("/settings/checkout", siteId) &&
                location.pathname !== scopedPath("/settings/display", siteId)
              }
              render={<Link to={scopedPath("/settings", siteId)} onClick={closeMobile} />}
            >
              <SlidersHorizontalIcon aria-hidden="true" />
              <span>接入与设置</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </>
      )}
    </SidebarMenu>
  );

  return (
    <Sidebar variant="inset" collapsible="offcanvas">
      <SidebarHeader className="max-md:pr-10">
        <SidebarMenu>
          <SidebarMenuItem>
            <WorkspaceBrandSwitcher />
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        {siteId && (
          <SidebarGroup className="pb-0">
            <SidebarGroupContent>
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    className="text-sidebar-foreground/70 hover:text-sidebar-foreground"
                    render={<Link to={switchScopePath(location.pathname, null)} onClick={closeMobile} />}
                  >
                    <ArrowLeftIcon aria-hidden="true" />
                    <span>返回全部网站</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}

        {/* NavMain — matches official dashboard-01 */}
        <SidebarGroup>
          {siteId && <SidebarGroupLabel>当前站点</SidebarGroupLabel>}
          <SidebarGroupContent>
            {siteId ? <nav aria-label="单站点导航">{mainMenu}</nav> : mainMenu}
          </SidebarGroupContent>
        </SidebarGroup>

        {/* NavResources — matches official dashboard-01 NavDocuments group */}
        <SidebarGroup>
          <SidebarGroupLabel>{siteId ? "全局" : "账务与资源"}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={isSection("/ledger") || isSection("/reconciliation")}
                  className={openConflicts > 0 ? "pr-8" : undefined}
                  render={<Link to="/ledger" onClick={closeMobile} />}
                >
                  <LandmarkIcon aria-hidden="true" />
                  <span>流水对账</span>
                </SidebarMenuButton>
                {openConflicts > 0 && (
                  <SidebarMenuBadge className="text-sidebar-foreground/70">
                    {openConflicts > 99 ? "99+" : openConflicts}
                  </SidebarMenuBadge>
                )}
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={location.pathname === "/sites" || location.pathname === "/sites/new"}
                  render={<Link to="/sites" onClick={closeMobile} />}
                >
                  <GlobeIcon aria-hidden="true" />
                  <span>业务网站</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={isSection("/accounts")}
                  render={<Link to="/accounts" onClick={closeMobile} />}
                >
                  <CreditCardIcon aria-hidden="true" />
                  <span>收款账号</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        {/* NavSecondary — matches official dashboard-01 pinned bottom utilities */}
        <SidebarGroup className="mt-auto">
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={isSection("/audit")}
                  render={<Link to="/audit" onClick={closeMobile} />}
                >
                  <BookOpenCheckIcon aria-hidden="true" />
                  <span>审计日志</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={isSection("/system") || isSection("/archives")}
                  className={systemBadgeLabel ? "pr-16" : undefined}
                  render={<Link to="/system" onClick={closeMobile} />}
                >
                  <ActivityIcon aria-hidden="true" />
                  <span>系统运维</span>
                </SidebarMenuButton>
                {systemBadgeLabel && (
                  <SidebarMenuBadge className="gap-1 rounded-full border border-border bg-background px-1.5 text-[10.5px] font-medium text-foreground">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        systemImpaired ? "bg-warning-foreground" : "bg-muted-foreground/60",
                      )}
                    />
                    {systemBadgeLabel}
                  </SidebarMenuBadge>
                )}
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={isSection("/settings")}
                  render={<Link to="/settings" onClick={closeMobile} />}
                >
                  <SettingsIcon aria-hidden="true" />
                  <span>系统设置</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  type="button"
                  className="pr-14"
                  onClick={() => {
                    closeMobile();
                    setCommandOpen(true);
                  }}
                >
                  <SearchIcon aria-hidden="true" />
                  <span>搜索</span>
                </SidebarMenuButton>
                <SidebarMenuBadge>
                  <Kbd aria-hidden="true" className="border bg-background text-[10px]">
                    {shortcutDisplay}
                  </Kbd>
                </SidebarMenuBadge>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter>
        <NavUser />
      </SidebarFooter>
    </Sidebar>
  );
}

function SiteHeader({
  isOverview,
  promoteHeading,
  shortcutDisplay,
}: {
  isOverview: boolean;
  promoteHeading: boolean;
  shortcutDisplay: string;
}) {
  const location = useLocation();
  const { demoReadOnly } = useAuth();
  const { siteId, activeSite, setCommandOpen } = useWorkspace();
  const { state: sidebarState } = useSidebar();
  const fromState = (location.state as { from?: string } | null)?.from;

  const crumbs = useMemo(
    () =>
      buildBreadcrumbs(
        location.pathname,
        siteId,
        activeSite?.configuration.name ?? null,
        fromState,
      ),
    [location.pathname, siteId, activeSite, fromState],
  );

  const singleGlobalTitle = !siteId && crumbs.length === 1 && promoteHeading;
  const sidebarShortcut = shortcutLabel("B");

  return (
    <header
      data-slot="site-header"
      className="sticky top-0 z-30 flex h-(--header-height) shrink-0 items-center gap-2 border-b bg-background/95 transition-[width,height] ease-linear backdrop-blur-sm md:rounded-t-xl"
    >
      <div className="flex w-full min-w-0 items-center gap-1 px-4 lg:gap-2 lg:px-6">
        <Tooltip>
          <TooltipTrigger
            data-slot="sidebar-trigger"
            render={<SidebarTrigger className="-ml-1" />}
          />
          <TooltipContent side="bottom" align="start" className="hidden items-center gap-1.5 md:inline-flex">
            <span>{sidebarState === "expanded" ? "收起侧边栏" : "展开侧边栏"}</span>
            <Kbd>{sidebarShortcut}</Kbd>
          </TooltipContent>
        </Tooltip>
        <Separator
          orientation="vertical"
          className="mx-2 h-4 data-vertical:self-auto"
        />

        {singleGlobalTitle ? (
          <h1 className="truncate text-base font-medium">{crumbs[0]!.label}</h1>
        ) : (
          <div className="flex min-w-0 items-center gap-2">
            <Breadcrumb className="min-w-0">
              <BreadcrumbList className="flex-nowrap">
                {crumbs.map((crumb, idx) => {
                  const last = idx === crumbs.length - 1;
                  return (
                    <Fragment key={`${crumb.label}-${idx}`}>
                      <BreadcrumbItem className={cn(!last && "hidden sm:inline-flex", "min-w-0")}>
                        {last || !crumb.to ? (
                          promoteHeading ? (
                            <h1
                              aria-current="page"
                              className="admin-fade-enter max-w-[180px] truncate text-base font-medium text-foreground sm:max-w-[280px]"
                            >
                              {crumb.label}
                            </h1>
                          ) : (
                            <BreadcrumbPage className="admin-fade-enter max-w-[180px] truncate text-sm font-medium sm:max-w-[280px]">
                              {crumb.label}
                            </BreadcrumbPage>
                          )
                        ) : (
                          <BreadcrumbLink
                            className="max-w-[160px] truncate text-sm"
                            render={<Link to={crumb.to} />}
                          >
                            {crumb.label}
                          </BreadcrumbLink>
                        )}
                      </BreadcrumbItem>
                      {!last && <BreadcrumbSeparator className="hidden sm:inline-flex" />}
                    </Fragment>
                  );
                })}
              </BreadcrumbList>
            </Breadcrumb>
            {isOverview && activeSite && (
              <StatusPill
                size="xs"
                className="hidden sm:inline-flex"
                label={activeSite.configuration.accepting_orders ? "接单中" : "已暂停"}
                tone={activeSite.configuration.accepting_orders ? "success" : "muted"}
              />
            )}
          </div>
        )}

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {demoReadOnly && (
            <Badge variant="secondary" className="shrink-0 text-xs">
              <span className="sm:hidden">演示</span>
              <span className="hidden sm:inline">只读演示</span>
            </Badge>
          )}
          {sidebarState === "collapsed" && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="hidden h-8 gap-1.5 px-2 text-muted-foreground hover:text-foreground md:inline-flex"
              title="快速搜索"
              onClick={() => setCommandOpen(true)}
            >
              <SearchIcon className="size-3.5" aria-hidden="true" />
              <span className="text-xs">搜索</span>
              <Kbd aria-hidden="true" className="border bg-background text-[10px]">
                {shortcutDisplay}
              </Kbd>
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="md:hidden"
            aria-label="快速搜索"
            onClick={() => setCommandOpen(true)}
          >
            <SearchIcon aria-hidden="true" />
          </Button>
          <ThemeControl />
        </div>
      </div>
    </header>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const location = useLocation();
  const { siteId } = useWorkspace();

  const shortcutDisplay = shortcutLabel("K");
  const [defaultSidebarOpen] = useState(readInitialSidebarOpen);
  const overview = isOverviewRoute(location.pathname, siteId);
  const promoteHeading = isTopLevelHeaderRoute(location.pathname, siteId);

  return (
    <SidebarProvider defaultOpen={defaultSidebarOpen}>
      <AppSidebar shortcutDisplay={shortcutDisplay} />
      <SidebarInset className="min-w-0">
        <main className="flex min-w-0 flex-1 flex-col">
          <SiteHeader
            isOverview={overview}
            promoteHeading={promoteHeading}
            shortcutDisplay={shortcutDisplay}
          />
          <div
            id="main-content"
            data-route-stage=""
            className="
              @container/main flex min-w-0 flex-1 flex-col px-4 pt-4
              pb-[calc(1.75rem+var(--admin-mobile-nav-height)+var(--admin-bottom-bar-height)+var(--admin-dirty-bar-offset)+env(safe-area-inset-bottom))]
              md:pt-6 md:pb-[calc(2rem+var(--admin-bottom-bar-height)+var(--admin-dirty-bar-offset)+env(safe-area-inset-bottom))]
              lg:px-6
            "
          >
            {children}
          </div>
        </main>
      </SidebarInset>

      <MobileBottomNav />
      <CommandPalette />
      <TestPaymentDialog />
    </SidebarProvider>
  );
}
