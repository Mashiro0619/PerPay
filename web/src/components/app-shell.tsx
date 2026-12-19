import { Fragment, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useMatch, useNavigate } from "react-router";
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
  SidebarRail,
  SidebarSeparator,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { useAuth } from "@/context/auth";
import { useDraftNavigation } from "@/context/drafts";
import { useSiteOptions, useWorkspace } from "@/context/workspace";
import { shortId, shortcutLabel } from "@/lib/format";
import { boundAccounts, indexAccountsBySite, siteCollectionStatus } from "@/lib/site-collection";
import { scopedPath, siteBasePath, stripSiteScope, switchScopePath } from "@/lib/scope";
import { getSystemHealthBadges } from "@/lib/system-health";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ThemeControl } from "@/theme";
import { CommandPalette } from "./command-palette";
import { AdminContent, ContentWidthControl, ContentWidthProvider } from "./content-width";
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
    pathname === "/sites/new" ||
    pathname === "/accounts" ||
    pathname === "/audit" ||
    pathname === "/system" ||
    pathname === "/settings" ||
    /^\/settings\/[^/]+$/.test(pathname) ||
    pathname === "/test-payment"
  );
}

function buildBreadcrumbs(
  pathname: string,
  siteId: string | null,
  activeSiteName: string | null,
  activeAccountName: string | null,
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
      { label: "待处理", to: "/work-items?type=FINANCIAL_EXCEPTION" },
      { label: "账务异常" },
    ];
  }
  if (pathname.startsWith("/reconciliation/conflicts/")) {
    return [
      { label: "待处理", to: "/work-items?type=LEDGER_CONFLICT" },
      { label: "账本冲突" },
    ];
  }
  if (pathname.startsWith("/reconciliation/matches/")) {
    return [{ label: "流水对账", to: "/ledger?tab=matches" }, { label: "收款关联" }];
  }
  if (pathname.startsWith("/reconciliation/candidates/")) {
    return [{ label: "待处理", to: "/work-items?type=FINANCIAL_EXCEPTION" }, { label: "候选匹配" }];
  }
  if (pathname.startsWith("/reconciliation/")) {
    return [{ label: "流水对账", to: "/ledger" }, { label: "记录详情" }];
  }
  if (pathname === "/sites") return [{ label: "业务网站" }];
  if (pathname === "/sites/new") return [{ label: "业务网站", to: "/sites" }, { label: "新建业务网站" }];
  if (pathname === "/accounts") return [{ label: "收款账号" }];
  if (pathname.startsWith("/accounts/"))
    return [{ label: "收款账号", to: "/accounts" }, { label: activeAccountName ?? "账号配置" }];
  if (pathname === "/audit") return [{ label: "审计日志" }];
  if (pathname.startsWith("/audit/"))
    return [{ label: "审计日志", to: "/audit" }, { label: "事件详情" }];
  if (pathname === "/system") return [{ label: "系统运维" }];
  if (pathname.startsWith("/settings")) return [{ label: "系统设置" }];
  if (pathname === "/test-payment") return [{ label: "测试收款" }];
  return [{ label: "页面未找到" }];
}

const ALL_SITES_COMMAND_VALUE = "all";

function siteMonogram(name: string, fallbackId?: string): string {
  const trimmed = name.trim();
  if (!trimmed) {
    const idChar = (fallbackId ?? "").replace(/^site[_-]?/i, "").trim().charAt(0);
    return idChar ? idChar.toUpperCase() : "S";
  }
  const sepParts = trimmed.split(/[·•｜|]/u).map((part) => part.trim()).filter(Boolean);
  if (sepParts.length > 1) {
    const tailChars = [...sepParts[sepParts.length - 1]!];
    return (tailChars[0] ?? "S").toUpperCase();
  }
  const cjkCodeSuffix = /^[\u4e00-\u9fff]+[\s_-]+([A-Za-z0-9]{1,2})$/u.exec(trimmed);
  if (cjkCodeSuffix) {
    return cjkCodeSuffix[1]!.toUpperCase();
  }
  const words = trimmed.split(/[\s_-]+/u).filter(Boolean);
  if (words.length >= 2 && /^[A-Za-z0-9]/u.test(words[0]!) && /^[A-Za-z0-9]/u.test(words[1]!)) {
    return `${words[0]![0]!}${words[1]![0]!}`.toUpperCase();
  }
  const chars = [...trimmed];
  return (chars[0] ?? "S").toUpperCase();
}

function WorkspaceBrandSwitcher() {
  const location = useLocation();
  const navigate = useNavigate();
  const systemName = useSystemName();
  const { demoReadOnly } = useAuth();
  const { siteId, activeSite, sites, sitesLoaded, sitesHasMore, accounts } = useWorkspace();
  const accountsBySite = useMemo(() => indexAccountsBySite(accounts), [accounts]);
  const { isMobile, state, setOpenMobile } = useSidebar();
  const [open, setOpen] = useState(false);
  const cmdRef = useRef<HTMLDivElement | null>(null);
  const searchable = sites.length > 5 || sitesHasMore;
  const [search, setSearch] = useState("");
  const [highlighted, setHighlighted] = useState<string>(siteId ?? ALL_SITES_COMMAND_VALUE);
  const { options, loading, failed } = useSiteOptions(open ? search : "");
  const siteCount = sitesLoaded ? `${sites.length}${sitesHasMore ? "+" : ""}` : "—";
  const collapsed = state === "collapsed" && !isMobile;

  const trimmedSearch = search.trim();
  const acceptingSites = useMemo(
    () => options.filter((site) => site.configuration.accepting_orders),
    [options],
  );
  const pausedSites = useMemo(
    () => options.filter((site) => !site.configuration.accepting_orders),
    [options],
  );

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) {
      setHighlighted(siteId ?? ALL_SITES_COMMAND_VALUE);
    }
  };

  const selectScope = (nextSiteId: string | null) => {
    setOpen(false);
    setOpenMobile(false);
    void navigate(switchScopePath(location.pathname, nextSiteId));
  };

  const activePublicId = activeSite
    ? shortId(activeSite.api_client_id ?? activeSite.client_id)
    : siteId
      ? shortId(siteId)
      : null;
  const brandLabel = activeSite?.configuration.name ?? (siteId ? shortId(siteId) : systemName);
  const visualSubtitle = !siteId
    ? `全部网站 · ${siteCount}`
    : !activeSite
      ? "单站点"
      : activePublicId ?? "单站点";
  const activeStatus = activeSite && siteCollectionStatus(
    activeSite.configuration.accepting_orders, accountsBySite.get(activeSite.client_id) ?? [],
  );
  const dotColor = (tone?: string) => tone === "success" ? "bg-success-foreground"
    : tone === "warning" ? "bg-warning-foreground" : "bg-muted-foreground/50";

  const renderSiteItem = (site: (typeof options)[number]) => {
    const active = siteId === site.client_id;
    const accepting = site.configuration.accepting_orders;
    const status = siteCollectionStatus(accepting, accountsBySite.get(site.client_id) ?? []);
    const publicId = site.api_client_id ?? site.client_id;
    const monogram = siteMonogram(site.configuration.name, publicId);
    return (
      <CommandItem
        key={site.client_id}
        value={site.client_id}
        keywords={[site.configuration.name, publicId, site.client_id]}
        onSelect={() => selectScope(site.client_id)}
        className="gap-2.5 rounded-lg px-2 py-1.5 text-left max-md:px-2"
      >
        <span
          aria-hidden="true"
          className={cn(
            "relative flex size-6 shrink-0 items-center justify-center rounded-md border bg-foreground/[0.06] text-xs font-medium",
            active ? "border-foreground/20" : "border-transparent",
            accepting ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {monogram}
          <span
            className={cn(
              "absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-popover",
              dotColor(status.tone),
            )}
          />
        </span>
        <span className="min-w-0 flex-1 leading-tight">
          <span
            className={cn(
              "block truncate text-[13px]",
              active && "font-medium",
              !accepting && !active && "text-muted-foreground",
            )}
          >
            {site.configuration.name}
          </span>
          <span className="block truncate font-mono text-[11px] text-muted-foreground/80">
            {shortId(publicId)}{status.tone === "warning" && ` · ${status.label}`}
          </span>
        </span>
        <span className="flex size-4 shrink-0 items-center justify-center">
          {active && (
            <CheckIcon className="size-3.5 text-foreground" aria-hidden="true" />
          )}
        </span>
      </CommandItem>
    );
  };

  return (
    <Popover
      open={open}
      onOpenChange={handleOpenChange}
      onOpenChangeComplete={(next) => { if (!next) setSearch(""); }}
    >
      <Tooltip disabled={!collapsed || open}>
        <PopoverTrigger
          render={
            <TooltipTrigger
              render={
                <SidebarMenuButton
                  size="lg"
                  aria-description="切换工作区"
                  className="data-popup-open:bg-sidebar-accent data-popup-open:text-sidebar-accent-foreground"
                />
              }
            />
          }
        >
          {siteId ? (
            <div
              aria-hidden="true"
              className="relative flex aspect-square size-8 shrink-0 items-center justify-center rounded-lg border border-sidebar-border bg-sidebar-accent/70 text-xs font-semibold text-sidebar-foreground"
            >
              {siteMonogram(brandLabel, activeSite?.api_client_id ?? siteId)}
              <span
                className={cn(
                  "absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-sidebar",
                  dotColor(activeStatus?.tone),
                )}
              />
            </div>
          ) : (
            <div className="flex aspect-square size-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground shadow-xs">
              <WalletCardsIcon className="size-4" aria-hidden="true" />
            </div>
          )}
          <div className="grid min-w-0 flex-1 text-left text-sm leading-tight">
            <span className="truncate font-semibold">{brandLabel}</span>
            <span className="flex min-w-0 items-center gap-1 text-xs text-sidebar-foreground/65">
              <span
                className={cn(
                  "min-w-0 truncate",
                  siteId && activeSite && "font-mono text-[11.5px]",
                )}
              >
                {visualSubtitle}
              </span>
              {siteId && activeStatus && (
                <>
                  <span className="sr-only">· 单站点</span>
                  <span className={activeStatus.tone === "success" ? "sr-only" : "shrink-0 text-[11px] text-sidebar-foreground/55"}>
                    · {activeStatus.label}
                  </span>
                </>
              )}
            </span>
          </div>
          <ChevronsUpDownIcon
            className="ml-auto size-4 text-sidebar-foreground/55"
            aria-hidden="true"
          />
        </PopoverTrigger>
        <TooltipContent side="right" align="center" sideOffset={8}>
          {brandLabel} · 切换工作区
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        side={collapsed ? "right" : "bottom"}
        align="start"
        sideOffset={collapsed ? 10 : 6}
        initialFocus={searchable ? undefined : cmdRef}
        className={cn(
          "gap-0 overflow-hidden rounded-xl p-0",
          collapsed ? "w-68" : "w-(--anchor-width) min-w-64",
        )}
      >
        <Command
          ref={cmdRef}
          label="切换工作区"
          tabIndex={searchable ? undefined : -1}
          value={highlighted}
          onValueChange={setHighlighted}
          className="rounded-none! bg-transparent p-0"
        >
          {searchable && (
            <CommandInput
              variant="flush"
              placeholder="搜索业务网站…"
              value={search}
              onValueChange={setSearch}
              loading={loading}
              onClear={() => setSearch("")}
              maxLength={128}
            />
          )}
          <CommandList
            aria-label="工作区列表"
            className="admin-vscroll-fade max-h-[min(23rem,max(6rem,calc(var(--available-height)-7rem)))]"
          >
            <CommandEmpty className="py-6 text-xs text-muted-foreground">
              {loading ? "正在搜索…" : failed ? "搜索失败，请重试" : "未找到匹配的网站"}
            </CommandEmpty>
            <CommandGroup className="p-1">
              <CommandItem
                value={ALL_SITES_COMMAND_VALUE}
                keywords={["全部网站", "global", "all"]}
                onSelect={() => selectScope(null)}
                className="gap-2.5 rounded-lg px-2 py-1.5 text-left max-md:px-2"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "flex size-6 shrink-0 items-center justify-center rounded-md border bg-foreground/[0.06] text-foreground",
                    siteId === null ? "border-foreground/20" : "border-transparent text-muted-foreground",
                  )}
                >
                  <GlobeIcon className="size-3.5" aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1 leading-tight">
                  <span className="block truncate text-[13px] font-medium">全部网站</span>
                  <span className="block truncate text-[11px] text-muted-foreground/80">
                    汇总 {siteCount} 个站点
                  </span>
                </span>
                <span className="flex size-4 shrink-0 items-center justify-center">
                  {siteId === null && (
                    <CheckIcon className="size-3.5 text-foreground" aria-hidden="true" />
                  )}
                </span>
              </CommandItem>
            </CommandGroup>
            {acceptingSites.length > 0 && (
              <>
                <CommandSeparator className="mx-0 bg-border/70" />
                <CommandGroup
                  heading={
                    <span className="flex items-center justify-between">
                      <span>未暂停</span>
                      {!trimmedSearch && (
                        <span className="font-mono tabular-nums">
                          {acceptingSites.length}
                          {sitesHasMore ? "+" : ""}
                        </span>
                      )}
                    </span>
                  }
                  className="p-1 **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:pt-1.5 **:[[cmdk-group-heading]]:pb-1 **:[[cmdk-group-heading]]:text-[11px] **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground/80"
                >
                  {acceptingSites.map(renderSiteItem)}
                </CommandGroup>
              </>
            )}
            {pausedSites.length > 0 && (
              <>
                <CommandSeparator className="mx-0 bg-border/70" />
                <CommandGroup
                  heading={
                    <span className="flex items-center justify-between">
                      <span>已暂停</span>
                      {!trimmedSearch && (
                        <span className="font-mono tabular-nums">{pausedSites.length}</span>
                      )}
                    </span>
                  }
                  className="p-1 **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:pt-1.5 **:[[cmdk-group-heading]]:pb-1 **:[[cmdk-group-heading]]:text-[11px] **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground/80"
                >
                  {pausedSites.map(renderSiteItem)}
                </CommandGroup>
              </>
            )}
            {sitesHasMore && !trimmedSearch && (
              <p className="px-3 py-1.5 text-[11px] text-muted-foreground/80">
                仅显示首批网站，输入名称或 ID 检索全部
              </p>
            )}
          </CommandList>
        </Command>
        <Separator className="bg-border/70" />
        <div
          className={cn(
            "bg-muted/20 p-1",
            demoReadOnly ? "flex" : "grid grid-cols-2 gap-1",
          )}
        >
          {!demoReadOnly && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 justify-center gap-1.5 rounded-lg px-2 text-xs font-medium text-foreground"
              onClick={() => {
                setOpen(false);
                setOpenMobile(false);
                void navigate("/sites/new");
              }}
            >
              <PlusIcon data-icon="inline-start" aria-hidden="true" />
              <span>新建网站</span>
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={cn(
              "h-8 justify-center gap-1.5 rounded-lg px-2 text-xs font-normal text-muted-foreground hover:text-foreground",
              demoReadOnly && "w-full",
            )}
            onClick={() => {
              setOpen(false);
              setOpenMobile(false);
              void navigate("/sites");
            }}
          >
            <SlidersHorizontalIcon data-icon="inline-start" aria-hidden="true" />
            <span>{demoReadOnly ? "管理全部网站" : "管理全部"}</span>
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function NavUser() {
  const navigate = useNavigate();
  const { session, logout } = useAuth();
  const { allowNextNavigation } = useDraftNavigation();
  const { isMobile, state, setOpenMobile } = useSidebar();
  const [menuOpen, setMenuOpen] = useState(false);
  const username = session?.username ?? "admin";
  const initials = username.slice(0, 2).toUpperCase();
  const collapsed = state === "collapsed" && !isMobile;

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <Tooltip disabled={!collapsed || menuOpen}>
            <TooltipTrigger
              render={
                <DropdownMenuTrigger
                  render={
                    <SidebarMenuButton
                      size="lg"
                      aria-label={collapsed ? `${username} 实例管理员` : undefined}
                      aria-description="账户菜单"
                      className="aria-expanded:bg-sidebar-accent"
                    />
                  }
                />
              }
            >
              <Avatar className="size-8 shrink-0 rounded-lg">
                <AvatarFallback className="rounded-lg text-xs font-medium">
                  {initials}
                </AvatarFallback>
              </Avatar>
              <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-medium">{username}</span>
                <span className="truncate text-xs text-muted-foreground">实例管理员</span>
              </div>
              <EllipsisVerticalIcon className="ml-auto" aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent side="right" align="center" sideOffset={8}>
              {username}（实例管理员）
            </TooltipContent>
          </Tooltip>
          <DropdownMenuContent
            className="min-w-44"
            side={isMobile ? "bottom" : "right"}
            align="end"
            sideOffset={collapsed ? 10 : 4}
          >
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
                  void logout().then(() => {
                    allowNextNavigation();
                    void navigate("/login", { replace: true });
                  });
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

function AppSidebar() {
  const location = useLocation();
  const { siteId, status, workItemCount } = useWorkspace();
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
        badge: workItemCount ? (workItemCount > 99 ? "99+" : String(workItemCount)) : undefined,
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

  const { impaired: systemImpaired, badgeLabel: systemBadgeLabel } = getSystemHealthBadges(status);

  const mainMenu = (
    <SidebarMenu>
      {mainItems.map((item) => (
        <SidebarMenuItem key={item.to}>
          <SidebarMenuButton
            isActive={item.active}
            tooltip={item.badge ? `${item.label}（${item.badge}）` : item.label}
            className={item.badge ? "pr-8" : undefined}
            render={<Link to={item.to} onClick={closeMobile} />}
          >
            <item.icon aria-hidden="true" />
            <span>{item.label}</span>
          </SidebarMenuButton>
          {item.badge && (
            <>
              <SidebarMenuBadge className="text-sidebar-foreground/70">
                {item.badge}
              </SidebarMenuBadge>
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-1 right-1 hidden size-1.5 rounded-full bg-sidebar-foreground/65 group-data-[collapsible=icon]:block"
              />
            </>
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
              tooltip="收银台"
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
              tooltip="接入与设置"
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
    <Sidebar variant="inset" collapsible="icon">
      <SidebarHeader className="max-md:pr-10">
        <SidebarMenu>
          <SidebarMenuItem>
            <WorkspaceBrandSwitcher />
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        {/* NavMain — matches official dashboard-01 */}
        <SidebarGroup>
          {siteId && <SidebarGroupLabel>当前站点</SidebarGroupLabel>}
          <SidebarGroupContent>
            {siteId ? <nav aria-label="单站点导航">{mainMenu}</nav> : mainMenu}
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarSeparator className="mx-auto my-0.5 hidden w-4 bg-sidebar-border/80 group-data-[collapsible=icon]:block" />

        {/* NavResources — matches official dashboard-01 NavDocuments group */}
        <SidebarGroup>
          <SidebarGroupLabel>{siteId ? "全局" : "账务与资源"}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={isSection("/ledger") || isSection("/reconciliation/matches")}
                  tooltip="流水对账"
                  render={<Link to="/ledger" onClick={closeMobile} />}
                >
                  <LandmarkIcon aria-hidden="true" />
                  <span>流水对账</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={location.pathname === "/sites" || location.pathname === "/sites/new"}
                  tooltip="业务网站"
                  render={<Link to="/sites" onClick={closeMobile} />}
                >
                  <GlobeIcon aria-hidden="true" />
                  <span>业务网站</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={isSection("/accounts")}
                  tooltip="收款账号"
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
                  tooltip="审计日志"
                  render={<Link to="/audit" onClick={closeMobile} />}
                >
                  <BookOpenCheckIcon aria-hidden="true" />
                  <span>审计日志</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={isSection("/system")}
                  tooltip={systemBadgeLabel ? `系统运维（${systemBadgeLabel}）` : "系统运维"}
                  className={systemBadgeLabel ? "pr-16" : undefined}
                  render={<Link to="/system" onClick={closeMobile} />}
                >
                  <ActivityIcon aria-hidden="true" />
                  <span>系统运维</span>
                </SidebarMenuButton>
                {systemBadgeLabel && (
                  <>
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
                    <span
                      aria-hidden="true"
                      className={cn(
                        "pointer-events-none absolute top-1 right-1 hidden size-1.5 rounded-full group-data-[collapsible=icon]:block",
                        systemImpaired ? "bg-warning-foreground" : "bg-sidebar-foreground/65",
                      )}
                    />
                  </>
                )}
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={isSection("/settings")}
                  tooltip="系统设置"
                  render={<Link to="/settings" onClick={closeMobile} />}
                >
                  <SettingsIcon aria-hidden="true" />
                  <span>系统设置</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter>
        <NavUser />
      </SidebarFooter>
      <SidebarRail />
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
  const { siteId, activeSite, accounts, setCommandOpen } = useWorkspace();
  const { state: sidebarState, setOpenMobile } = useSidebar();
  const fromState = (location.state as { from?: string } | null)?.from;

  const activeAccountName = useMemo(() => {
    if (!location.pathname.startsWith("/accounts/")) return null;
    const rawId = location.pathname.slice("/accounts/".length).split("/")[0];
    if (!rawId) return null;
    let decodedId = rawId;
    try {
      decodedId = decodeURIComponent(rawId);
    } catch {
      // ignore malformed URI sequence
    }
    return accounts.find((a) => a.id === decodedId)?.name ?? null;
  }, [location.pathname, accounts]);

  const crumbs = useMemo(
    () =>
      buildBreadcrumbs(
        location.pathname,
        siteId,
        activeSite?.configuration.name ?? null,
        activeAccountName,
        fromState,
      ),
    [location.pathname, siteId, activeSite, activeAccountName, fromState],
  );

  const singleGlobalTitle = !siteId && crumbs.length === 1 && promoteHeading;
  const sidebarShortcut = shortcutLabel("B");

  return (
    <header
      data-slot="site-header"
      className="sticky top-0 z-30 flex h-(--header-height) shrink-0 items-center gap-2 border-b bg-background/95 backdrop-blur-sm md:rounded-t-xl"
    >
      <div className="flex w-full min-w-0 items-center gap-1 px-4 max-[18rem]:gap-0 max-[18rem]:px-1.5 lg:gap-2 lg:px-6">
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
          className="mx-2 max-[18rem]:hidden h-4 data-vertical:self-auto"
        />

        {singleGlobalTitle ? (
          <h1 className="min-w-0 flex-1 truncate text-base font-medium">{crumbs[0]!.label}</h1>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {location.pathname === "/sites/new" && (
              <Button
                variant="ghost"
                size="icon-sm"
                className="-ml-2 sm:hidden"
                aria-label="返回业务网站"
                nativeButton={false}
                render={<Link to="/sites" />}
              >
                <ArrowLeftIcon aria-hidden="true" />
              </Button>
            )}
            <div className="flex min-w-0 flex-col sm:contents">
              {siteId && !isOverview && (
                <Button
                  type="button"
                  size="xs"
                  variant="link"
                  className="relative h-4 max-w-full self-start gap-1 px-0 max-[18rem]:text-[min(0.75rem,5vw)] text-muted-foreground after:absolute after:inset-x-0 after:-inset-y-1 sm:hidden"
                  onClick={() => setOpenMobile(true)}
                  aria-label={`切换网站，当前为${activeSite?.configuration.name ?? shortId(siteId)}`}
                >
                  <span className="truncate">{activeSite?.configuration.name ?? shortId(siteId)}</span>
                  <ChevronsUpDownIcon className="size-3" aria-hidden="true" />
                </Button>
              )}
              <Breadcrumb className="min-w-0">
                <BreadcrumbList className="flex-nowrap">
                  {crumbs.map((crumb, idx) => {
                    const last = idx === crumbs.length - 1;
                    return (
                      <Fragment key={`${crumb.to ?? "current"}-${idx}`}>
                        <BreadcrumbItem className={cn(!last && "hidden sm:inline-flex", "min-w-0")}>
                          {last || !crumb.to ? (
                            promoteHeading ? (
                              <h1
                                aria-current="page"
                                className="max-w-full truncate text-base font-medium text-foreground max-[18rem]:text-[min(1rem,6vw)] sm:max-w-[280px]"
                              >
                                {crumb.label}
                              </h1>
                            ) : (
                              <BreadcrumbPage className="max-w-full truncate text-sm font-medium max-[18rem]:text-[min(1rem,6vw)] sm:max-w-[280px]">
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
            </div>
            {isOverview && activeSite && (
              <StatusPill
                size="xs"
                className="hidden sm:inline-flex"
                spec={siteCollectionStatus(activeSite.configuration.accepting_orders, boundAccounts(activeSite.configuration.collection, accounts))}
              />
            )}
          </div>
        )}

        <div className="ml-auto flex shrink-0 items-center gap-1.5 max-[18rem]:gap-0">
          {demoReadOnly && (
            <Badge variant="secondary" className="shrink-0 text-xs">
              <span className="sm:hidden">演示</span>
              <span className="hidden sm:inline">只读演示</span>
            </Badge>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="hidden h-8 gap-2 px-2.5 text-muted-foreground hover:text-foreground md:inline-flex"
            aria-description="快速搜索"
            onClick={() => setCommandOpen(true)}
          >
            <SearchIcon className="size-3.5" aria-hidden="true" />
            <span className="text-xs">搜索…</span>
            <Kbd className="border bg-muted/50 text-[10px]">
              {shortcutDisplay}
            </Kbd>
          </Button>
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
          <ContentWidthControl />
          <ThemeControl iconOnly />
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
  const defaultsStudio = useMatch("/settings/site-defaults/checkout");
  const siteSettings = useMatch("/sites/:clientId/settings/:section");
  const section = siteSettings?.params.section;
  const studio = Boolean(defaultsStudio) || section === "checkout" || section === "display";
  const overview = isOverviewRoute(location.pathname, siteId);
  const promoteHeading = isTopLevelHeaderRoute(location.pathname, siteId);

  return (
    <ContentWidthProvider>
      <SidebarProvider defaultOpen={defaultSidebarOpen}>
        {!studio && <AppSidebar />}
        <SidebarInset className="min-w-0">
          <main className="flex min-w-0 flex-1 flex-col">
            {!studio && (
              <SiteHeader
                isOverview={overview}
                promoteHeading={promoteHeading}
                shortcutDisplay={shortcutDisplay}
              />
            )}
            {/* Keep the settings tree mounted when entering the editor with a draft. */}
            <AdminContent
              unframed={studio}
              className={
                studio
                  ? undefined
                  : "pt-4 pb-[calc(5.5rem+var(--admin-mobile-nav-height)+var(--admin-dirty-bar-offset)+var(--admin-bottom-bar-height)+env(safe-area-inset-bottom))] md:pt-6 md:pb-[calc(6rem+var(--admin-dirty-bar-offset)+var(--admin-bottom-bar-height))]"
              }
            >
              {children}
            </AdminContent>
          </main>
        </SidebarInset>

        {!studio && <MobileBottomNav />}
        {!studio && <CommandPalette />}
        {!studio && <TestPaymentDialog />}
      </SidebarProvider>
    </ContentWidthProvider>
  );
}
