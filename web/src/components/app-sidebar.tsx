import type { ComponentProps } from "react";
import {
  Activity,
  Bell,
  ClipboardList,
  Globe,
  Inbox,
  KeyRound,
  LayoutDashboard,
  Palette,
  ReceiptText,
  ScrollText,
  Settings2,
  SlidersHorizontal,
  Wallet,
} from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { overviewQueries } from "@/api/workspace-queries";
import { useOptionalSystemStatus } from "@/features/system-status";
import { cn } from "@/lib/utils";
import { Link } from "@/navigation";
import { useWorkspace } from "@/workspace";
import { WorkspaceSwitcher } from "@/components/workspace-switcher";
import { NavUser } from "@/components/nav-user";
import { StatusPill } from "@/components/admin/status-pill";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from "@/components/ui/sidebar";

type NavItemDef = {
  key: string;
  title: string;
  url: string;
  icon: typeof LayoutDashboard;
  match: (pathname: string) => boolean;
  badge?: number;
  statusPill?: { label: string; tone: "warning" | "info" };
};

export function AppSidebar({
  pathname,
  username,
  logoutPending,
  onLogout,
  updateAvailable = false,
  ...props
}: ComponentProps<typeof Sidebar> & {
  pathname: string;
  username: string;
  logoutPending: boolean;
  onLogout: () => void;
  updateAvailable?: boolean;
}) {
  const sharedStatus = useOptionalSystemStatus();
  const scope = useWorkspace();
  const siteWorkQuery = useQuery(overviewQueries(scope.clientId, 30).workSummary);
  const siteWorkTotal = scope.clientId ? (siteWorkQuery.data?.data.total ?? 0) : 0;

  const globalWorkTotal =
    !sharedStatus?.checking && !sharedStatus?.unavailable
      ? (sharedStatus?.status.data?.data.work_items?.total ?? 0)
      : 0;

  const statusDegraded =
    !sharedStatus?.checking &&
    !sharedStatus?.unavailable &&
    Boolean(sharedStatus?.presentation?.notice);

  const siteBase = scope.clientId ? scope.base : null;
  const siteLocal = siteBase
    ? pathname.replace(/^\/sites\/[^/]+/i, "").replace(/\/+$/, "") || "/"
    : null;

  const siteNavItems: NavItemDef[] = siteBase
    ? [
        {
          key: "site-overview",
          title: "网站概览",
          url: siteBase,
          icon: LayoutDashboard,
          match: () => siteLocal === "/",
        },
        {
          key: "site-work-items",
          title: "本站待办",
          url: `${siteBase}/work-items`,
          icon: Inbox,
          match: () =>
            Boolean(
              siteLocal &&
                (siteLocal === "/work-items" ||
                  siteLocal.startsWith("/work-items/") ||
                  siteLocal.startsWith("/reconciliation")),
            ),
          ...(siteWorkTotal > 0 ? { badge: siteWorkTotal } : {}),
        },
        {
          key: "site-orders",
          title: "本站订单",
          url: `${siteBase}/orders`,
          icon: ClipboardList,
          match: () =>
            Boolean(
              siteLocal &&
                (siteLocal === "/orders" || siteLocal.startsWith("/orders/")),
            ),
        },
        {
          key: "site-notifications",
          title: "本站回调",
          url: `${siteBase}/notifications`,
          icon: Bell,
          match: () =>
            Boolean(
              siteLocal &&
                (siteLocal === "/notifications" ||
                  siteLocal.startsWith("/notifications/")),
            ),
        },
        {
          key: "site-integration",
          title: "接口与密钥",
          url: `${siteBase}/settings/integration`,
          icon: KeyRound,
          match: () => siteLocal === "/settings/integration",
        },
        {
          key: "site-collection",
          title: "收款账号",
          url: `${siteBase}/settings/collection`,
          icon: Wallet,
          match: () => siteLocal === "/settings/collection",
        },
        {
          key: "site-orders-policy",
          title: "交易规则",
          url: `${siteBase}/settings/orders`,
          icon: SlidersHorizontal,
          match: () => siteLocal === "/settings/orders",
        },
        {
          key: "site-basic",
          title: "基本设置",
          url: `${siteBase}/settings/basic`,
          icon: Settings2,
          match: () => siteLocal === "/settings" || siteLocal === "/settings/basic",
        },
        {
          key: "site-display",
          title: "收银台展示",
          url: `${siteBase}/settings/display`,
          icon: Palette,
          match: () => siteLocal === "/settings/display",
        },
      ]
    : [];

  const operationItems: NavItemDef[] = [
    {
      key: "overview",
      title: "概览",
      url: "/",
      icon: LayoutDashboard,
      match: (p) => p === "/",
    },
    {
      key: "inbox",
      title: "待办收件箱",
      url: "/work-items",
      icon: Inbox,
      match: (p) =>
        p.startsWith("/work-items") ||
        p.startsWith("/reconciliation/exceptions") ||
        p.startsWith("/reconciliation/conflicts"),
      ...(globalWorkTotal > 0 ? { badge: globalWorkTotal } : {}),
    },
    {
      key: "orders",
      title: "交易订单",
      url: "/orders",
      icon: ClipboardList,
      match: (p) => p.startsWith("/orders"),
    },
    {
      key: "ledger",
      title: "支付宝流水",
      url: "/reconciliation",
      icon: ReceiptText,
      match: (p) =>
        (p.startsWith("/reconciliation") &&
          !p.startsWith("/reconciliation/exceptions") &&
          !p.startsWith("/reconciliation/conflicts")) ||
        p.startsWith("/ledger"),
    },
    {
      key: "notifications",
      title: "回调通知监控",
      url: "/notifications",
      icon: Bell,
      match: (p) => p.startsWith("/notifications"),
    },
  ];

  const channelItems: NavItemDef[] = [
    {
      key: "channels",
      title: "收款渠道",
      url: "/settings/accounts",
      icon: Wallet,
      match: (p) => p.startsWith("/settings/accounts"),
    },
    {
      key: "sites",
      title: "商户网站",
      url: "/sites",
      icon: Globe,
      match: (p) =>
        p === "/sites" || p === "/sites/new" || p === "/sites/defaults",
    },
  ];

  const platformItems: NavItemDef[] = [
    {
      key: "audit",
      title: "审计日志",
      url: "/audit",
      icon: ScrollText,
      match: (p) => p.startsWith("/audit"),
    },
    {
      key: "system",
      title: "服务与自检",
      url: "/system",
      icon: Activity,
      match: (p) => p.startsWith("/system"),
      ...(statusDegraded
        ? { statusPill: { label: "异常", tone: "warning" as const } }
        : updateAvailable
          ? { statusPill: { label: "有更新", tone: "info" as const } }
          : {}),
    },
    {
      key: "settings",
      title: "系统设置",
      url: "/settings/collection-policy",
      icon: Settings2,
      match: (p) =>
        p === "/settings" ||
        (p.startsWith("/settings/") && !p.startsWith("/settings/accounts")),
    },
  ];

  function renderGroup(label: string, items: readonly NavItemDef[]) {
    return (
      <SidebarGroup key={label}>
        <SidebarGroupLabel>{label}</SidebarGroupLabel>
        <SidebarGroupContent>
          <SidebarMenu className="gap-0.5">
            {items.map((item) => {
              const active = item.match(pathname);
              const tooltipLabel =
                item.badge && item.badge > 0
                  ? `${item.title}（${item.badge}）`
                  : item.statusPill
                    ? `${item.title} · ${item.statusPill.label}`
                    : item.title;
              const collapsedDotTone =
                item.statusPill?.tone === "warning"
                  ? "bg-amber-500"
                  : item.statusPill?.tone === "info"
                    ? "bg-sky-500"
                    : item.badge && item.badge > 0
                      ? "bg-amber-500"
                      : null;
              return (
                <SidebarMenuItem key={item.key}>
                  <SidebarMenuButton
                    tooltip={tooltipLabel}
                    isActive={active}
                    aria-current={active ? "page" : undefined}
                    className="relative"
                    render={<Link global to={item.url} viewTransition={false} />}
                  >
                    <item.icon />
                    <span>{item.title}</span>
                    {collapsedDotTone && (
                      <span
                        aria-hidden="true"
                        className={cn(
                          "pointer-events-none absolute top-1.5 right-1.5 hidden size-1.5 rounded-full ring-2 ring-sidebar group-data-[collapsible=icon]:block",
                          collapsedDotTone,
                        )}
                      />
                    )}
                    {item.statusPill && (
                      <StatusPill
                        tone={item.statusPill.tone}
                        dot={false}
                        className="ml-auto px-1.5 py-0 text-[11px] group-data-[collapsible=icon]:hidden"
                      >
                        {item.statusPill.label}
                      </StatusPill>
                    )}
                  </SidebarMenuButton>
                  {item.badge !== undefined && item.badge > 0 && (
                    <SidebarMenuBadge className="rounded-full bg-primary/10 px-1.5 text-xs font-semibold text-primary tabular-nums">
                      {item.badge}
                    </SidebarMenuBadge>
                  )}
                </SidebarMenuItem>
              );
            })}
          </SidebarMenu>
        </SidebarGroupContent>
      </SidebarGroup>
    );
  }

  return (
    <Sidebar collapsible="icon" {...props}>
      <SidebarHeader>
        <WorkspaceSwitcher />
      </SidebarHeader>

      <SidebarContent>
        {siteBase && renderGroup("当前网站", siteNavItems)}
        {renderGroup(siteBase ? "全局控制台" : "日常运营", operationItems)}
        {renderGroup("渠道与商户", channelItems)}
        {renderGroup("平台与安全", platformItems)}
      </SidebarContent>

      <SidebarFooter>
        <NavUser
          name={username}
          pending={logoutPending}
          onLogout={onLogout}
        />
      </SidebarFooter>

      <SidebarRail />
    </Sidebar>
  );
}
