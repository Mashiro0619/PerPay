import {
  ActivityIcon,
  BellIcon,
  BookOpenCheckIcon,
  CreditCardIcon,
  GlobeIcon,
  InboxIcon,
  LandmarkIcon,
  LayoutDashboardIcon,
  LayoutGridIcon,
  PaletteIcon,
  ReceiptTextIcon,
  SettingsIcon,
  SlidersHorizontalIcon,
  type LucideIcon,
} from "lucide-react";
import { shortId } from "@/lib/format";
import { scopedPath, siteBasePath, stripSiteScope } from "@/lib/scope";

export interface NavigationItem {
  readonly path: string;
  readonly label: string;
  readonly icon: LucideIcon;
  readonly keywords: string[];
  readonly mobileLabel?: string;
  readonly siteCommandLabel?: string;
  readonly commandIcon?: LucideIcon;
}

const workItems = {
  path: "/work-items",
  label: "待处理",
  icon: InboxIcon,
  keywords: ["work", "todo", "inbox"],
};
const orders = {
  path: "/orders",
  label: "订单",
  icon: ReceiptTextIcon,
  keywords: ["orders", "payment"],
};
const notifications = {
  path: "/notifications",
  label: "回调通知",
  mobileLabel: "通知",
  icon: BellIcon,
  keywords: ["notifications", "webhook", "callback"],
};

export const mainNavigation: NavigationItem[] = [
  {
    path: "/",
    label: "总览",
    siteCommandLabel: "站点总览",
    icon: LayoutDashboardIcon,
    commandIcon: LayoutGridIcon,
    keywords: ["overview", "dashboard", "home"],
  },
  workItems,
  orders,
  notifications,
];

export const siteNavigation: NavigationItem[] = [
  {
    path: "/settings/checkout",
    label: "收银台",
    icon: PaletteIcon,
    keywords: ["checkout", "studio", "theme", "cashier", "收银台"],
  },
  {
    path: "/settings",
    label: "接入与设置",
    icon: SlidersHorizontalIcon,
    commandIcon: SettingsIcon,
    keywords: ["site", "settings", "integration", "api", "接入"],
  },
];

const ledger = {
  path: "/ledger",
  label: "流水对账",
  icon: LandmarkIcon,
  keywords: [
    "ledger", "alipay", "reconciliation", "conflict", "exception", "match",
    "流水", "对账", "冲突", "异常", "匹配",
  ],
};
const sites = {
  path: "/sites",
  label: "业务网站",
  icon: GlobeIcon,
  keywords: ["sites", "clients", "merchant"],
};
const accounts = {
  path: "/accounts",
  label: "收款账号",
  icon: CreditCardIcon,
  keywords: ["accounts", "qrcode"],
};
const audit = {
  path: "/audit",
  label: "审计日志",
  icon: BookOpenCheckIcon,
  keywords: ["audit", "logs"],
};

export const resources = [ledger, sites, accounts];
export const utilities = [
  audit,
  {
    path: "/system",
    label: "系统运维",
    icon: ActivityIcon,
    keywords: ["system", "backup", "restore", "update"],
  },
  {
    path: "/settings",
    label: "系统设置",
    icon: SettingsIcon,
    keywords: ["settings", "config", "security"],
  },
];
export const globalNavigation = [...resources, ...utilities];
const sitePages = [...mainNavigation, ...siteNavigation];
const globalPages = [...mainNavigation, ...globalNavigation];

export function workspaceNavigation(siteId: string | null) {
  return siteId ? sitePages : mainNavigation;
}

export function workItemBadge(count: number | undefined) {
  if (!count || count < 0) return undefined;
  return count > 99 ? "99+" : String(count);
}

export function isDrillDownRoute(inner: string): boolean {
  return inner === "/sites/new" || inner === "/test-payment" ||
    /^\/(?:orders|notifications|ledger|reconciliation|accounts|audit)\/[^/]+/.test(inner);
}

export function sidebarActive(pathname: string, path: string, siteId: string | null) {
  const to = scopedPath(path, siteId);
  const inSection = (base: string) => pathname === base || pathname.startsWith(`${base}/`);
  if (path === "/") return pathname === to;
  if (path === "/sites") return pathname === to || pathname === "/sites/new";
  if (path === "/ledger") return inSection(to) || inSection("/reconciliation/matches");
  if (siteId && path.startsWith("/settings")) {
    const checkout = pathname === scopedPath("/settings/checkout", siteId) ||
      pathname === scopedPath("/settings/display", siteId);
    return path === "/settings" ? inSection(to) && !checkout : checkout;
  }
  return inSection(to);
}

interface Crumb {
  readonly label: string;
  readonly to?: string;
}

export function pageHeader(
  pathname: string,
  siteId: string | null,
  activeSiteName: string | null,
  activeAccountName: string | null,
  fromState?: string,
): { isOverview: boolean; promoteHeading: boolean; crumbs: Crumb[] } {
  const path = siteId ? stripSiteScope(pathname) : pathname;
  const isOverview = path === "/";
  const root: Crumb[] = [];
  const title = (label: string, promoteHeading = false) => ({
    isOverview,
    promoteHeading,
    crumbs: [...root, { label }],
  });
  const detail = (parent: NavigationItem, label: string, query = "") => ({
    isOverview,
    promoteHeading: false,
    crumbs: [...root, { label: parent.label, to: scopedPath(parent.path, siteId) + query }, { label }],
  });

  if (siteId) {
    const label = activeSiteName ?? shortId(siteId);
    root.push({ label: sites.label, to: sites.path });
    if (isOverview) return title(label, true);
    root.push({ label, to: siteBasePath(siteId) });
  }
  const page = (siteId ? sitePages : globalPages).find((item) => item.path === path);
  if (page) return title(page.label, true);
  if (path.startsWith("/settings")) {
    const label = !siteId ? "系统设置" : path === "/settings/display" ? "收银台" : "接入与设置";
    return title(label, /^\/settings\/[^/]+$/.test(path));
  }
  if (path.startsWith("/orders/")) return detail(orders, "订单详情");
  if (path.startsWith("/notifications/")) {
    return detail(fromState === "work-items" ? workItems : notifications, "通知详情");
  }
  if (path.startsWith("/reconciliation/")) {
    // A site has no ledger list. Link back to its orders or its work queue.
    const exceptionFilter = "?type=FINANCIAL_EXCEPTION";
    if (path.startsWith("/reconciliation/exceptions/")) {
      return detail(workItems, "账务异常", siteId ? "" : exceptionFilter);
    }
    if (path.startsWith("/reconciliation/conflicts/")) {
      return detail(workItems, "账本冲突", siteId ? "" : "?type=LEDGER_CONFLICT");
    }
    if (path.startsWith("/reconciliation/matches/")) {
      return siteId ? detail(orders, "收款关联") : detail(ledger, "收款关联", "?tab=matches");
    }
    if (path.startsWith("/reconciliation/candidates/")) {
      return siteId ? detail(orders, "候选匹配") : detail(workItems, "候选匹配", exceptionFilter);
    }
    if (path.startsWith("/reconciliation/ledger/")) return detail(siteId ? orders : ledger, "流水详情");
    return detail(siteId ? workItems : ledger, "记录详情");
  }
  if (siteId) return { isOverview, promoteHeading: false, crumbs: root };
  if (path === "/reconciliation") return title(ledger.label, true);
  if (path.startsWith("/ledger/")) return detail(ledger, "流水详情");
  if (path === "/sites/new") {
    root.push({ label: sites.label, to: sites.path });
    return title("新建业务网站", true);
  }
  if (path.startsWith("/accounts/")) return detail(accounts, activeAccountName ?? "账号配置");
  if (path.startsWith("/audit/")) return detail(audit, "事件详情");
  if (path === "/test-payment") return title("测试收款", true);
  return title("页面未找到");
}
