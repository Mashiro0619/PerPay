import type { ComponentProps } from "react";
import {
  Bell,
  ClipboardList,
  Inbox,
  LayoutDashboard,
  Menu,
  ReceiptText,
} from "lucide-react";
import { useLocation } from "react-router";
import { useOptionalSystemStatus } from "@/features/system-status";
import { isMobileDrillDownRoute } from "@/lib/mobile-routes";
import { workspaceScope } from "@/lib/workspace-scope";
import { cn } from "@/lib/utils";
import { Link } from "@/navigation";
import { useOptionalMobileChrome } from "@/components/admin/mobile-chrome-context";
import { Button } from "@/components/ui/button";

type NavIconProps = ComponentProps<"svg">;

/** Solid active variants matching Lucide's 24x24 outline geometry with evenodd transparent cutouts. */
function LayoutDashboardFilled({ className, ...props }: NavIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} {...props}>
      <rect x="2.5" y="2.5" width="8" height="10" rx="2" />
      <rect x="13.5" y="2.5" width="8" height="6" rx="2" />
      <rect x="13.5" y="11.5" width="8" height="10" rx="2" />
      <rect x="2.5" y="15.5" width="8" height="6" rx="2" />
    </svg>
  );
}

function InboxFilled({ className, ...props }: NavIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} {...props}>
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M7.24 3.5h9.52a2.5 2.5 0 0 1 2.24 1.38L22 11v7.5A2.5 2.5 0 0 1 19.5 21h-15A2.5 2.5 0 0 1 2 18.5V11l3-6.12A2.5 2.5 0 0 1 7.24 3.5Zm0 2a.5.5 0 0 0-.45.28L4.23 11H8a1 1 0 0 1 .83.45L10.3 13.7a.7.7 0 0 0 .58.3h2.24a.7.7 0 0 0 .58-.3l1.47-2.25A1 1 0 0 1 16 11h3.77l-2.56-5.22a.5.5 0 0 0-.45-.28H7.24Z"
      />
    </svg>
  );
}

function ClipboardListFilled({ className, ...props }: NavIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} {...props}>
      <rect x="8" y="2" width="8" height="4.25" rx="1.25" />
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M6 4h.75v1A2.75 2.75 0 0 0 9.5 7.75h5A2.75 2.75 0 0 0 17.25 5V4H18a2.5 2.5 0 0 1 2.5 2.5v13A2.5 2.5 0 0 1 18 22H6a2.5 2.5 0 0 1-2.5-2.5v-13A2.5 2.5 0 0 1 6 4Zm2.25 7.25a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8Zm3 .05a.85.85 0 0 0 0 1.7h5a.85.85 0 0 0 0-1.7h-5Zm-3 4.2a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8Zm3 .05a.85.85 0 0 0 0 1.7h5a.85.85 0 0 0 0-1.7h-5Z"
      />
    </svg>
  );
}

function ReceiptTextFilled({ className, ...props }: NavIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} {...props}>
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M3.5 2.75a.75.75 0 0 1 1.1-.66L6.25 3l1.65-.91a.75.75 0 0 1 .72 0L10.25 3l1.64-.91a.75.75 0 0 1 .72 0L14.25 3l1.64-.91a.75.75 0 0 1 .72 0L18.25 3l1.65-.91a.75.75 0 0 1 1.1.66v18.5a.75.75 0 0 1-1.1.66L18.25 21l-1.64.91a.75.75 0 0 1-.72 0L14.25 21l-1.64.91a.75.75 0 0 1-.72 0L10.25 21l-1.63.91a.75.75 0 0 1-.72 0L6.25 21l-1.65.91a.75.75 0 0 1-1.1-.66V2.75ZM8.1 7.4a.85.85 0 0 0 0 1.7h7.8a.85.85 0 0 0 0-1.7H8.1Zm0 3.75a.85.85 0 0 0 0 1.7h7.8a.85.85 0 0 0 0-1.7H8.1Zm0 3.75a.85.85 0 0 0 0 1.7h4.8a.85.85 0 0 0 0-1.7H8.1Z"
      />
    </svg>
  );
}

function BellFilled({ className, ...props }: NavIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} {...props}>
      <path d="M12 2.5a6.5 6.5 0 0 0-6.5 6.5c0 4.02-1.1 5.79-1.88 6.72A1.25 1.25 0 0 0 4.58 17.75h14.84a1.25 1.25 0 0 0 .96-2.03C19.6 14.79 18.5 13.02 18.5 9A6.5 6.5 0 0 0 12 2.5Z" />
      <path d="M9.7 19.25a2.5 2.5 0 0 0 4.6 0H9.7Z" />
    </svg>
  );
}

function MenuFilled({ className, ...props }: NavIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} {...props}>
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M6 3.5h12A3.5 3.5 0 0 1 21.5 7v10a3.5 3.5 0 0 1-3.5 3.5H6A3.5 3.5 0 0 1 2.5 17V7A3.5 3.5 0 0 1 6 3.5ZM7.5 7.4a.85.85 0 0 0 0 1.7h9a.85.85 0 0 0 0-1.7h-9Zm0 3.75a.85.85 0 0 0 0 1.7h9a.85.85 0 0 0 0-1.7h-9Zm0 3.75a.85.85 0 0 0 0 1.7h6a.85.85 0 0 0 0-1.7h-6Z"
      />
    </svg>
  );
}

const GLOBAL_TABS = [
  {
    key: "overview",
    label: "概览",
    to: "/",
    icon: LayoutDashboard,
    activeIcon: LayoutDashboardFilled,
    match: (p: string) => p === "/",
  },
  {
    key: "work-items",
    label: "待办",
    to: "/work-items",
    icon: Inbox,
    activeIcon: InboxFilled,
    match: (p: string) =>
      p.startsWith("/work-items") ||
      p.startsWith("/reconciliation/exceptions") ||
      p.startsWith("/reconciliation/conflicts"),
  },
  {
    key: "orders",
    label: "订单",
    to: "/orders",
    icon: ClipboardList,
    activeIcon: ClipboardListFilled,
    match: (p: string) => p.startsWith("/orders"),
  },
  {
    key: "reconciliation",
    label: "流水",
    to: "/reconciliation",
    icon: ReceiptText,
    activeIcon: ReceiptTextFilled,
    match: (p: string) =>
      (p.startsWith("/reconciliation") &&
        !p.startsWith("/reconciliation/exceptions") &&
        !p.startsWith("/reconciliation/conflicts")) ||
      p.startsWith("/ledger"),
  },
] as const;

const SITE_TABS = [
  {
    key: "overview",
    label: "概览",
    to: "/",
    icon: LayoutDashboard,
    activeIcon: LayoutDashboardFilled,
    match: (p: string) => p === "/",
  },
  {
    key: "work-items",
    label: "待办",
    to: "/work-items",
    icon: Inbox,
    activeIcon: InboxFilled,
    match: (p: string) =>
      p.startsWith("/work-items") || p.startsWith("/reconciliation"),
  },
  {
    key: "orders",
    label: "订单",
    to: "/orders",
    icon: ClipboardList,
    activeIcon: ClipboardListFilled,
    match: (p: string) => p.startsWith("/orders"),
  },
  {
    key: "notifications",
    label: "回调",
    to: "/notifications",
    icon: Bell,
    activeIcon: BellFilled,
    match: (p: string) => p.startsWith("/notifications"),
  },
] as const;

export function MobileBottomNav({ pathname }: { pathname: string }) {
  const location = useLocation();
  const chrome = useOptionalMobileChrome();
  const sharedStatus = useOptionalSystemStatus();
  const scope = workspaceScope(pathname);

  // Hide bottom tab bar on drill-down / detail routes or when multi-select batch bar takes over.
  if (isMobileDrillDownRoute(pathname, location.search) || chrome?.batchActive) {
    return null;
  }

  const localPath = scope.clientId
    ? pathname.slice(scope.base.length).replace(/\/+$/, "") || "/"
    : pathname.replace(/\/+$/, "") || "/";

  const tabs = scope.clientId ? SITE_TABS : GLOBAL_TABS;
  const globalWorkTotal =
    !sharedStatus?.checking && !sharedStatus?.unavailable
      ? (sharedStatus?.status.data?.data.work_items?.total ?? 0)
      : 0;
  const workTotal = scope.clientId ? 0 : globalWorkTotal;

  const moreOpen = chrome?.moreOpen ?? false;
  const matchedPrimary = tabs.some((tab) => tab.match(localPath));
  const moreActive = moreOpen || !matchedPrimary;

  return (
    <nav
      aria-label={scope.clientId ? "单站移动端快捷导航" : "移动端快捷导航"}
      data-mobile-bottom-nav
      data-scope={scope.clientId ? "site" : "global"}
      className="fixed inset-x-0 bottom-0 z-30 border-t bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur supports-backdrop-filter:bg-background/85 md:hidden"
    >
      <div className="grid h-14 grid-cols-5 items-stretch">
        {tabs.map((tab) => {
          const active = tab.match(localPath) && !moreOpen;
          const Icon = active ? tab.activeIcon : tab.icon;
          const badge = tab.key === "work-items" && workTotal > 0 ? workTotal : 0;
          const targetTo = scope.clientId
            ? tab.to === "/"
              ? scope.base
              : `${scope.base}${tab.to}`
            : tab.to;
          return (
            <Link
              key={tab.key}
              global
              to={targetTo}
              viewTransition={false}
              aria-current={active ? "page" : undefined}
              className={cn(
                "group/tab relative flex min-h-11 min-w-0 flex-col items-center justify-center gap-0.5 px-1 text-[11px] transition-colors duration-(--motion-fast)",
                active
                  ? "font-medium text-foreground"
                  : "text-muted-foreground active:text-foreground",
              )}
            >
              <span className="relative inline-flex items-center justify-center transition-transform duration-(--motion-instant) group-active/tab:scale-90">
                <Icon
                  className="size-4.5"
                  data-icon-variant={active ? "solid" : "outline"}
                  aria-hidden="true"
                />
                {badge > 0 && (
                  <span
                    aria-label={`${badge} 项待办`}
                    className="absolute -top-1 -right-2.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-amber-600 px-1 text-[9px] leading-none font-semibold text-white tabular-nums dark:bg-amber-400 dark:text-zinc-950"
                  >
                    {badge > 99 ? "99+" : badge}
                  </span>
                )}
              </span>
              <span className="truncate leading-tight">{tab.label}</span>
            </Link>
          );
        })}

        <Button
          type="button"
          variant="ghost"
          aria-expanded={moreOpen}
          onClick={() => chrome?.setMoreOpen(true)}
          className={cn(
            "group/tab relative flex h-full min-h-11 min-w-0 flex-col items-center justify-center gap-0.5 rounded-none border-0 px-1 text-[11px] font-normal hover:bg-transparent active:scale-100!",
            moreActive
              ? "font-medium text-foreground"
              : "text-muted-foreground active:text-foreground",
          )}
        >
          {moreActive ? (
            <MenuFilled
              className="size-4.5 transition-transform duration-(--motion-instant) group-active/tab:scale-90"
              data-icon-variant="solid"
              aria-hidden="true"
            />
          ) : (
            <Menu
              className="size-4.5 transition-transform duration-(--motion-instant) group-active/tab:scale-90"
              data-icon-variant="outline"
              aria-hidden="true"
            />
          )}
          <span className="truncate leading-tight">
            更多<span className="sr-only">，展开全部导航菜单</span>
          </span>
        </Button>
      </div>
    </nav>
  );
}
