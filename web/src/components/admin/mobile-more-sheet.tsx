import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  ArrowLeft,
  Bell,
  Check,
  ChevronDown,
  ChevronRight,
  Compass,
  FileSearch,
  Globe,
  KeyRound,
  LogOut,
  Monitor,
  Moon,
  Palette,
  ScanLine,
  Search,
  Settings,
  Settings2,
  SlidersHorizontal,
  Sun,
  Wallet,
  WalletCards,
} from "lucide-react";
import { useLocation } from "react-router";
import { api, result } from "@/api/client";
import { useSystemName } from "@/branding";
import { useOptionalSystemStatus } from "@/features/system-status";
import { cn } from "@/lib/utils";
import { useNavigate } from "@/navigation";
import { useThemePreference, type ThemePreference } from "@/theme";
import { useWorkspace } from "@/workspace";
import { useOptionalMobileChrome } from "@/components/admin/mobile-chrome-context";
import { useTestPaymentTrigger } from "@/components/test-payment-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";

function initials(username?: string | null): string {
  const clean = (username ?? "AD").trim();
  if (!clean) return "AD";
  return clean.slice(0, 2).toUpperCase();
}

export function MobileMoreSheet({
  username,
  updateAvailable = false,
  logoutPending = false,
  onLogout,
}: {
  username?: string | null;
  updateAvailable?: boolean;
  logoutPending?: boolean;
  onLogout: () => void;
}) {
  const chrome = useOptionalMobileChrome();
  const open = chrome?.moreOpen ?? false;
  const setOpen = chrome?.setMoreOpen ?? (() => undefined);

  const systemName = useSystemName();
  const location = useLocation();
  const navigate = useNavigate();
  const { clientId, base, site } = useWorkspace();
  const sharedStatus = useOptionalSystemStatus();
  const { preference, setPreference } = useThemePreference();
  const openTestPayment = useTestPaymentTrigger();

  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [siteSearch, setSiteSearch] = useState("");

  useEffect(() => {
    setOpen(false);
    setSwitcherOpen(false);
    setSiteSearch("");
  }, [location.key, setOpen]);

  const sitesQuery = useQuery({
    queryKey: ["sites", "switcher"],
    queryFn: ({ signal }) => result(api.listSites({ query: { limit: 100 }, signal })),
    enabled: open && switcherOpen,
    staleTime: 30_000,
  });

  const sortedSites = useMemo(() => {
    const list = sitesQuery.data?.data ?? [];
    const needle = siteSearch.trim().toLowerCase();
    return [...list]
      .filter((item) => {
        if (!needle) return true;
        return (
          item.configuration.name.toLowerCase().includes(needle) ||
          item.client_id.toLowerCase().includes(needle) ||
          (item.api_client_id?.toLowerCase().includes(needle) ?? false)
        );
      })
      .sort((a, b) => {
        if (a.configuration.accepting_orders !== b.configuration.accepting_orders) {
          return a.configuration.accepting_orders ? -1 : 1;
        }
        return a.configuration.name.localeCompare(b.configuration.name, "zh-CN");
      });
  }, [sitesQuery.data?.data, siteSearch]);

  const activeSite = site?.data?.data;
  const activeSiteName = clientId
    ? (activeSite?.configuration.name ?? clientId)
    : `${systemName} · 全局控制台`;
  const siteAccepting = activeSite?.configuration.accepting_orders ?? true;
  const hasCollectionAccounts =
    (activeSite?.configuration.collection?.accounts.length ?? 0) > 0;
  const canSiteTestPay = Boolean(clientId && siteAccepting && hasCollectionAccounts);

  const systemDegraded = Boolean(
    !sharedStatus?.checking &&
      !sharedStatus?.unavailable &&
      sharedStatus?.status.data?.data.status &&
      sharedStatus.status.data.data.status !== "ready",
  );

  function go(to: string, opts?: { global?: boolean; state?: unknown }) {
    setOpen(false);
    void navigate(to, {
      global: opts?.global ?? true,
      state: opts?.state,
      viewTransition: false,
    });
  }

  const localPath = clientId
    ? location.pathname.slice(base.length).replace(/\/+$/, "") || "/"
    : location.pathname.replace(/\/+$/, "") || "/";

  const currentSettingsSection = localPath.startsWith("/settings/")
    ? localPath.split("/")[2] || "basic"
    : "basic";

  const globalItems = [
    {
      label: "回调通知监控",
      description: "投递记录与重试",
      to: "/notifications",
      icon: Bell,
      active: localPath.startsWith("/notifications"),
    },
    {
      label: "收款渠道",
      description: "支付宝账号管理",
      to: "/settings/accounts",
      icon: Wallet,
      active: localPath.startsWith("/settings/accounts"),
    },
    {
      label: "商户网站",
      description: "站点与接入配置",
      to: "/sites",
      icon: Globe,
      active: localPath === "/sites",
    },
    {
      label: "安全审计日志",
      description: "操作与访问留痕",
      to: "/audit",
      icon: FileSearch,
      active: localPath.startsWith("/audit"),
    },
    {
      label: "服务与自检",
      description: updateAvailable ? "发现新版本" : "守护状态与更新",
      to: "/system",
      icon: Activity,
      active: localPath.startsWith("/system"),
      badge: systemDegraded ? "异常" : updateAvailable ? "更新" : undefined,
      badgeTone: systemDegraded ? "warning" : "info",
    },
    {
      label: "系统设置",
      description: "轮询、安全与备份",
      to: "/settings",
      icon: Settings,
      active:
        localPath.startsWith("/settings") &&
        !localPath.startsWith("/settings/accounts") &&
        !localPath.startsWith("/settings/onboarding"),
    },
  ] as const;

  const siteItems = [
    {
      label: "收银台设计室",
      description: "品牌与文案预览",
      to: `${base}/settings/display`,
      icon: Palette,
      active: localPath === "/settings/display",
      state: { returnToSection: currentSettingsSection },
    },
    {
      label: "接口与密钥",
      description: "API / 易支付对接",
      to: `${base}/settings/integration`,
      icon: KeyRound,
      active: localPath === "/settings/integration",
    },
    {
      label: "收款账号",
      description: "渠道分配与权重",
      to: `${base}/settings/collection`,
      icon: Wallet,
      active: localPath === "/settings/collection",
    },
    {
      label: "交易规则",
      description: "有效期与防撞尾数",
      to: `${base}/settings/orders`,
      icon: SlidersHorizontal,
      active: localPath === "/settings/orders",
    },
    {
      label: "基本设置",
      description: "名称、状态与开关",
      to: `${base}/settings/basic`,
      icon: Settings2,
      active: localPath === "/settings" || localPath === "/settings/basic",
    },
  ] as const;

  const themeOptions: ReadonlyArray<{
    value: ThemePreference;
    label: string;
    icon: typeof Sun;
  }> = [
    { value: "light", label: "浅色", icon: Sun },
    { value: "dark", label: "深色", icon: Moon },
    { value: "system", label: "跟随系统", icon: Monitor },
  ];

  return (
    <Drawer open={open} onOpenChange={setOpen}>
      <DrawerContent aria-label="更多导航与偏好" data-mobile-more-sheet="">
        <DrawerHeader className="pb-2">
          <DrawerTitle>{clientId ? "站点菜单" : "更多功能"}</DrawerTitle>
          <DrawerDescription className="sr-only">
            切换工作区、访问二级功能模块、调整外观主题或退出登录。
          </DrawerDescription>
        </DrawerHeader>

        <DrawerBody className="gap-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
          {/* Inline workspace / site switcher (zero nested popover) */}
          <div className="overflow-hidden rounded-xl border bg-muted/25">
            <Button
              type="button"
              variant="ghost"
              aria-expanded={switcherOpen}
              onClick={() => setSwitcherOpen((v) => !v)}
              className="flex h-auto min-h-13 w-full items-center justify-between gap-3 rounded-none px-3.5 py-2.5 text-left hover:bg-muted/50"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/12 text-primary">
                  {clientId ? <Globe className="size-4" /> : <WalletCards className="size-4" />}
                </span>
                <div className="flex min-w-0 flex-col">
                  <span className="truncate text-sm font-medium text-foreground">
                    {activeSiteName}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    {clientId
                      ? siteAccepting
                        ? "单站工作区 · 接单中"
                        : "单站工作区 · 已暂停"
                      : "点此快速切换商户网站"}
                  </span>
                </div>
              </div>
              <ChevronDown
                className={cn(
                  "size-4 shrink-0 text-muted-foreground transition-transform duration-200",
                  switcherOpen && "rotate-180",
                )}
              />
            </Button>

            {switcherOpen && (
              <div className="flex flex-col gap-2 border-t bg-background/60 p-2.5">
                {(sitesQuery.data?.data.length ?? 0) > 4 && (
                  <div className="relative">
                    <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={siteSearch}
                      onChange={(e) => setSiteSearch(e.target.value)}
                      placeholder="搜索网站名称或 ID…"
                      aria-label="搜索网站"
                      className="h-9 pl-8 text-base"
                    />
                  </div>
                )}
                <div className="flex max-h-48 flex-col gap-0.5 overflow-y-auto overscroll-contain">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => go("/")}
                    className={cn(
                      "h-10 w-full justify-between rounded-lg px-2.5 text-sm font-normal",
                      !clientId && "bg-muted font-medium",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <WalletCards className="size-4 shrink-0 text-muted-foreground" />
                      <span className="truncate">全局控制台</span>
                    </span>
                    {!clientId && <Check className="size-4 shrink-0 text-primary" />}
                  </Button>
                  {sitesQuery.isPending && (
                    <div className="px-2.5 py-2 text-xs text-muted-foreground">正在加载网站…</div>
                  )}
                  {sortedSites.map((item) => {
                    const selected = item.client_id === clientId;
                    return (
                      <Button
                        key={item.client_id}
                        type="button"
                        variant="ghost"
                        onClick={() => go(`/sites/${encodeURIComponent(item.client_id)}`)}
                        className={cn(
                          "h-10 w-full justify-between rounded-lg px-2.5 text-sm font-normal",
                          selected && "bg-muted font-medium",
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <span
                            className={cn(
                              "size-2 shrink-0 rounded-full",
                              item.configuration.accepting_orders
                                ? "bg-emerald-500"
                                : "bg-amber-500",
                            )}
                          />
                          <span className="truncate">{item.configuration.name}</span>
                        </span>
                        {selected && <Check className="size-4 shrink-0 text-primary" />}
                      </Button>
                    );
                  })}
                  {!sitesQuery.isPending && sortedSites.length === 0 && (
                    <div className="px-2.5 py-2 text-xs text-muted-foreground">
                      没有匹配的商户网站
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Secondary entries (no duplicate bottom-bar tabs!) */}
          <div className="flex flex-col gap-2">
            <div className="px-1 text-xs font-medium text-muted-foreground">
              {clientId ? "本站配置与工具" : "管理与监控"}
            </div>
            <div className="grid grid-cols-2 gap-2">
              {(clientId ? siteItems : globalItems).map((item) => {
                const Icon = item.icon;
                const badge = "badge" in item ? item.badge : undefined;
                const badgeTone = "badgeTone" in item ? item.badgeTone : undefined;
                const navState = "state" in item ? item.state : undefined;
                return (
                  <Button
                    key={item.to}
                    type="button"
                    variant="outline"
                    onClick={() => go(item.to, { state: navState })}
                    className={cn(
                      "flex h-auto min-h-16 flex-col items-start justify-between gap-1.5 rounded-xl border bg-card px-3 py-2.5 text-left font-normal hover:bg-muted/60",
                      item.active && "border-foreground/30 bg-muted/65",
                    )}
                  >
                    <div className="flex w-full items-center justify-between gap-1">
                      <Icon
                        className={cn(
                          "size-4.5 shrink-0",
                          item.active ? "text-foreground" : "text-muted-foreground",
                        )}
                      />
                      {badge && (
                        <Badge
                          variant="secondary"
                          className={cn(
                            "h-4.5 rounded-full px-1.5 text-[10px] font-medium",
                            badgeTone === "warning"
                              ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                              : "bg-sky-500/15 text-sky-600 dark:text-sky-400",
                          )}
                        >
                          {badge}
                        </Badge>
                      )}
                    </div>
                    <div className="flex w-full min-w-0 flex-col gap-0.5">
                      <span className="truncate text-[13px] leading-tight font-medium text-foreground">
                        {item.label}
                      </span>
                      <span className="truncate text-[11px] leading-tight text-muted-foreground">
                        {item.description}
                      </span>
                    </div>
                  </Button>
                );
              })}
            </div>
          </div>

          {/* Quick actions */}
          <div className="flex flex-col gap-1.5 rounded-xl border bg-card p-1.5">
            {openTestPayment && (
              <Button
                type="button"
                variant="ghost"
                disabled={Boolean(clientId && !canSiteTestPay)}
                onClick={() => {
                  setOpen(false);
                  openTestPayment();
                }}
                className="h-11 w-full justify-between rounded-lg px-2.5 text-sm font-normal"
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <ScanLine className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate">
                    {clientId ? "测试本站收款" : "发起测试收款"}
                  </span>
                </span>
                {clientId && !canSiteTestPay ? (
                  <span className="shrink-0 text-[11px] text-muted-foreground">
                    {!siteAccepting ? "已暂停接单" : "未分配渠道"}
                  </span>
                ) : (
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                )}
              </Button>
            )}
            {clientId ? (
              <Button
                type="button"
                variant="ghost"
                onClick={() => go("/sites")}
                className="h-11 w-full justify-between rounded-lg px-2.5 text-sm font-normal"
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <ArrowLeft className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate">返回全部商户网站</span>
                </span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </Button>
            ) : (
              <Button
                type="button"
                variant="ghost"
                onClick={() => go("/settings/onboarding")}
                className="h-11 w-full justify-between rounded-lg px-2.5 text-sm font-normal"
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <Compass className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate">首次配置向导</span>
                </span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </Button>
            )}
          </div>

          {/* Theme segmented switch (moved out of crowded mobile topbar) */}
          <div className="flex flex-col gap-2">
            <div className="px-1 text-xs font-medium text-muted-foreground">外观主题</div>
            <div
              role="radiogroup"
              aria-label="外观主题"
              className="grid grid-cols-3 gap-1 rounded-xl border bg-muted/35 p-1"
            >
              {themeOptions.map((opt) => {
                const Icon = opt.icon;
                const active = preference === opt.value;
                return (
                  <Button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    variant={active ? "secondary" : "ghost"}
                    onClick={() => setPreference(opt.value)}
                    className={cn(
                      "h-9 gap-1.5 rounded-lg text-xs font-medium",
                      active
                        ? "bg-background text-foreground shadow-xs hover:bg-background"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Icon className="size-3.5" aria-hidden="true" />
                    {opt.label}
                  </Button>
                );
              })}
            </div>
          </div>

          {/* Account footer row */}
          <div className="flex items-center justify-between gap-2 rounded-xl border bg-muted/20 px-3 py-2.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-foreground">
                {initials(username)}
              </span>
              <div className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-medium text-foreground">
                  {username || "admin"}
                </span>
                <span className="text-[11px] text-muted-foreground">管理员</span>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-9 px-2.5 text-xs text-muted-foreground hover:text-foreground"
                onClick={() => go("/settings/security/password")}
              >
                改密码
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={logoutPending}
                className="h-9 gap-1 px-2.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={() => {
                  setOpen(false);
                  onLogout();
                }}
              >
                <LogOut className="size-3.5" aria-hidden="true" />
                退出
              </Button>
            </div>
          </div>
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  );
}
