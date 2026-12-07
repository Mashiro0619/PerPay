import { useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import {
  ActivityIcon,
  ArchiveIcon,
  BellIcon,
  BookOpenCheckIcon,
  CheckIcon,
  CreditCardIcon,
  FileSearchIcon,
  GlobeIcon,
  InboxIcon,
  LandmarkIcon,
  LayoutGridIcon,
  MonitorIcon,
  MoonIcon,
  PaletteIcon,
  PanelLeftIcon,
  PlusIcon,
  ReceiptTextIcon,
  RefreshCwIcon,
  SettingsIcon,
  SunIcon,
  ZapIcon,
} from "lucide-react";
import { api, refreshOperationalData, result } from "@/api/client";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command";
import { Kbd } from "@/components/ui/kbd";
import { useSidebar } from "@/components/ui/sidebar";
import { toast } from "@/components/ui/toast";
import { useAuth } from "@/context/auth";
import { useWorkspace } from "@/context/workspace";
import { resourceIdPattern, shortId, shortcutLabel } from "@/lib/format";
import { MANUAL_SCAN_UNAVAILABLE_LABEL } from "@/lib/labels";
import { scopedPath, siteBasePath, switchScopePath } from "@/lib/scope";
import { useThemePreference } from "@/theme";

export function CommandPalette() {
  const location = useLocation();
  const navigate = useNavigate();
  const { demoReadOnly } = useAuth();
  const {
    siteId,
    sites,
    status,
    workItemCount,
    commandOpen,
    setCommandOpen,
    openTestPayment,
  } = useWorkspace();
  const { toggleSidebar } = useSidebar();
  const { preference, setPreference } = useThemePreference();
  const [query, setQuery] = useState("");
  const scanningRef = useRef(false);
  const openConflicts = status?.work_items?.ledger_conflicts ?? 0;
  const manualScan = status?.ledger.manual_scan;
  const canManualScan = manualScan ? manualScan.available : true;
  const manualScanReason = manualScan?.unavailable_reason
    ? (MANUAL_SCAN_UNAVAILABLE_LABEL[manualScan.unavailable_reason] ?? manualScan.unavailable_reason)
    : undefined;

  const close = () => {
    setCommandOpen(false);
    setQuery("");
  };

  const go = (path: string) => {
    close();
    void navigate(path);
  };

  const trimmed = query.trim();
  const normalizedUuid = trimmed.toLowerCase();
  const isUuid = resourceIdPattern.test(normalizedUuid);

  const triggerScan = async () => {
    if (scanningRef.current) return;
    scanningRef.current = true;
    close();
    try {
      await result(api.requestLedgerScan({ body: {} }));
      toast.add({ title: "已提交即时查账请求", type: "success" });
      await refreshOperationalData();
    } catch (err) {
      toast.add({
        title: "提交查账失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      scanningRef.current = false;
    }
  };

  return (
    <CommandDialog
      open={commandOpen}
      onOpenChange={(open) => {
        setCommandOpen(open);
        if (!open) setQuery("");
      }}
      title="快速跳转与操作"
      description="搜索页面、业务网站、订单编号或快捷操作"
      showCloseButton
    >
      <Command>
        <CommandInput
          value={query}
          onValueChange={setQuery}
          placeholder="搜索页面、网站或订单号…"
        />
        <CommandList className="admin-vscroll-fade max-h-none flex-1 pb-2 md:max-h-96">
          <CommandEmpty>没有找到匹配项。</CommandEmpty>

          {isUuid && (
            <CommandGroup heading="按 ID 精确打开">
              <CommandItem
                value={`jump-order-${normalizedUuid}`}
                onSelect={() => go(scopedPath(`/orders/${normalizedUuid}`, siteId))}
              >
                <FileSearchIcon aria-hidden="true" />
                <span className="truncate">订单详情 · {shortId(normalizedUuid)}</span>
              </CommandItem>
              <CommandItem
                value={`jump-notification-${normalizedUuid}`}
                onSelect={() => go(scopedPath(`/notifications/${normalizedUuid}`, siteId))}
              >
                <BellIcon aria-hidden="true" />
                <span className="truncate">回调通知 · {shortId(normalizedUuid)}</span>
              </CommandItem>
              {!siteId && (
                <CommandItem
                  value={`jump-ledger-${normalizedUuid}`}
                  onSelect={() => go(`/ledger/${normalizedUuid}`)}
                >
                  <LandmarkIcon aria-hidden="true" />
                  <span className="truncate">支付宝流水 · {shortId(normalizedUuid)}</span>
                </CommandItem>
              )}
            </CommandGroup>
          )}

          <CommandGroup heading={siteId ? "当前网站" : "页面导航"}>
            <CommandItem
              keywords={["overview", "dashboard", "home"]}
              onSelect={() => go(scopedPath("/", siteId))}
            >
              <LayoutGridIcon aria-hidden="true" />
              <span>{siteId ? "站点总览" : "总览"}</span>
            </CommandItem>
            <CommandItem
              keywords={["work", "todo", "inbox"]}
              onSelect={() => go(scopedPath("/work-items", siteId))}
            >
              <InboxIcon aria-hidden="true" />
              <span>待处理</span>
              {workItemCount > 0 && (
                <CommandShortcut className="tabular-nums">
                  {workItemCount > 99 ? "99+" : workItemCount}
                </CommandShortcut>
              )}
            </CommandItem>
            <CommandItem
              keywords={["orders", "payment"]}
              onSelect={() => go(scopedPath("/orders", siteId))}
            >
              <ReceiptTextIcon aria-hidden="true" />
              <span>订单</span>
            </CommandItem>
            <CommandItem
              keywords={["notifications", "webhook", "callback"]}
              onSelect={() => go(scopedPath("/notifications", siteId))}
            >
              <BellIcon aria-hidden="true" />
              <span>回调通知</span>
            </CommandItem>
            {siteId && (
              <>
                <CommandItem
                  keywords={["checkout", "studio", "theme", "cashier", "收银台"]}
                  onSelect={() => go(`${siteBasePath(siteId)}/settings/checkout`)}
                >
                  <PaletteIcon aria-hidden="true" />
                  <span>收银台</span>
                </CommandItem>
                <CommandItem
                  keywords={["site", "settings", "integration", "api", "接入"]}
                  onSelect={() => go(`${siteBasePath(siteId)}/settings`)}
                >
                  <SettingsIcon aria-hidden="true" />
                  <span>接入与设置</span>
                </CommandItem>
              </>
            )}
          </CommandGroup>

          {siteId && <CommandSeparator />}
          <CommandGroup heading={siteId ? "全局页面" : undefined}>
            <CommandItem
              keywords={[
                "ledger",
                "alipay",
                "reconciliation",
                "conflict",
                "exception",
                "match",
                "流水",
                "对账",
                "冲突",
                "异常",
                "匹配",
              ]}
              onSelect={() => go("/ledger")}
            >
              <LandmarkIcon aria-hidden="true" />
              <span>流水对账</span>
              {openConflicts > 0 && (
                <CommandShortcut className="tabular-nums">
                  {openConflicts > 99 ? "99+" : openConflicts} 冲突
                </CommandShortcut>
              )}
            </CommandItem>
            <CommandItem
              keywords={["sites", "clients", "merchant"]}
              onSelect={() => go("/sites")}
            >
              <GlobeIcon aria-hidden="true" />
              <span>业务网站</span>
            </CommandItem>
            <CommandItem
              keywords={["accounts", "qrcode"]}
              onSelect={() => go("/accounts")}
            >
              <CreditCardIcon aria-hidden="true" />
              <span>收款账号</span>
            </CommandItem>
            <CommandItem
              keywords={["audit", "logs"]}
              onSelect={() => go("/audit")}
            >
              <BookOpenCheckIcon aria-hidden="true" />
              <span>审计日志</span>
            </CommandItem>
            <CommandItem
              keywords={["system", "backup", "restore", "update"]}
              onSelect={() => go("/system")}
            >
              <ActivityIcon aria-hidden="true" />
              <span>系统运维</span>
            </CommandItem>
            <CommandItem
              keywords={["archives", "history"]}
              onSelect={() => go("/system?tab=archives")}
            >
              <ArchiveIcon aria-hidden="true" />
              <span>历史归档</span>
            </CommandItem>
            <CommandItem
              keywords={["settings", "config", "security"]}
              onSelect={() => go("/settings")}
            >
              <SettingsIcon aria-hidden="true" />
              <span>系统设置</span>
            </CommandItem>
          </CommandGroup>

          {sites.length > 0 && (
            <>
              <CommandSeparator />
              <CommandGroup heading="切换工作区">
                {siteId && (
                  <CommandItem
                    keywords={["all", "global", "overview", "全部"]}
                    onSelect={() => go(switchScopePath(location.pathname, null))}
                  >
                    <GlobeIcon aria-hidden="true" />
                    <span>全部网站（全局视图）</span>
                  </CommandItem>
                )}
                {sites.map((site) => {
                  const publicId = site.api_client_id ?? site.client_id;
                  const active = siteId === site.client_id;
                  return (
                    <CommandItem
                      key={site.client_id}
                      value={`site-${site.configuration.name}-${publicId}-${site.client_id}`}
                      keywords={[site.configuration.name, publicId, site.client_id]}
                      onSelect={() => go(switchScopePath(location.pathname, site.client_id))}
                    >
                      <GlobeIcon aria-hidden="true" />
                      <span className="truncate">{site.configuration.name}</span>
                      <CommandShortcut className="inline-flex items-center gap-1.5 font-mono">
                        <span>{shortId(publicId)}</span>
                        {active && <CheckIcon className="size-3.5 text-foreground" aria-hidden="true" />}
                      </CommandShortcut>
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            </>
          )}

          <CommandSeparator />
          <CommandGroup heading="快捷操作">
            {!demoReadOnly && (
              <>
                <CommandItem
                  keywords={["test", "payment", "pay", "checkout", "sandbox", "测试"]}
                  onSelect={() => {
                    close();
                    openTestPayment();
                  }}
                >
                  <ZapIcon aria-hidden="true" />
                  <span>发起测试收款</span>
                </CommandItem>
                <CommandItem
                  disabled={!canManualScan}
                  keywords={["scan", "sync", "ledger", "refresh", "alipay", "查账", "同步"]}
                  onSelect={() => {
                    if (!canManualScan) return;
                    void triggerScan();
                  }}
                >
                  <RefreshCwIcon aria-hidden="true" />
                  <span>立即查账（扫描支付宝流水）</span>
                  {!canManualScan && manualScanReason && (
                    <CommandShortcut>{manualScanReason}</CommandShortcut>
                  )}
                </CommandItem>
                <CommandItem
                  keywords={["new", "create", "site", "website", "client", "新建"]}
                  onSelect={() => go("/sites/new")}
                >
                  <PlusIcon aria-hidden="true" />
                  <span>新建业务网站</span>
                </CommandItem>
              </>
            )}
            <CommandItem
              keywords={["sidebar", "toggle", "nav", "collapse", "侧边栏"]}
              onSelect={() => {
                toggleSidebar();
                close();
              }}
            >
              <PanelLeftIcon aria-hidden="true" />
              <span>切换侧边栏</span>
              <CommandShortcut>{shortcutLabel("B")}</CommandShortcut>
            </CommandItem>
            <CommandItem
              keywords={["light", "theme", "appearance", "浅色"]}
              onSelect={() => {
                setPreference("light");
                close();
              }}
            >
              <SunIcon aria-hidden="true" />
              <span>切换浅色主题</span>
              {preference === "light" && (
                <CommandShortcut>
                  <CheckIcon className="size-3.5 text-foreground" aria-hidden="true" />
                </CommandShortcut>
              )}
            </CommandItem>
            <CommandItem
              keywords={["dark", "theme", "appearance", "深色"]}
              onSelect={() => {
                setPreference("dark");
                close();
              }}
            >
              <MoonIcon aria-hidden="true" />
              <span>切换深色主题</span>
              {preference === "dark" && (
                <CommandShortcut>
                  <CheckIcon className="size-3.5 text-foreground" aria-hidden="true" />
                </CommandShortcut>
              )}
            </CommandItem>
            <CommandItem
              keywords={["system", "auto", "theme", "appearance", "跟随"]}
              onSelect={() => {
                setPreference("system");
                close();
              }}
            >
              <MonitorIcon aria-hidden="true" />
              <span>主题跟随系统</span>
              {preference === "system" && (
                <CommandShortcut>
                  <CheckIcon className="size-3.5 text-foreground" aria-hidden="true" />
                </CommandShortcut>
              )}
            </CommandItem>
          </CommandGroup>

          {trimmed.length >= 2 && (
            <>
              <CommandSeparator />
              <CommandGroup heading="直接查找">
                <CommandItem
                  value={`search-orders-${trimmed}`}
                  onSelect={() =>
                    go(`${scopedPath("/orders", siteId)}?q=${encodeURIComponent(trimmed)}`)
                  }
                >
                  <ReceiptTextIcon aria-hidden="true" />
                  <span className="truncate">在订单中搜索「{trimmed}」</span>
                </CommandItem>
                <CommandItem
                  value={`search-ledger-${trimmed}`}
                  onSelect={() => go(`/ledger?q=${encodeURIComponent(trimmed)}`)}
                >
                  <LandmarkIcon aria-hidden="true" />
                  <span className="truncate">在支付宝流水中搜索「{trimmed}」</span>
                </CommandItem>
                <CommandItem
                  value={`search-audit-${trimmed}`}
                  onSelect={() => go(`/audit?q=${encodeURIComponent(trimmed)}`)}
                >
                  <BookOpenCheckIcon aria-hidden="true" />
                  <span className="truncate">在审计日志中搜索「{trimmed}」</span>
                </CommandItem>
              </CommandGroup>
            </>
          )}
        </CommandList>
        <div
          aria-hidden="true"
          className="hidden items-center justify-between border-t bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground md:flex"
        >
          <span className="inline-flex items-center gap-1.5">
            <Kbd className="border bg-background">↑</Kbd>
            <Kbd className="border bg-background">↓</Kbd>
            <span>选择</span>
            <span className="mx-1 inline-block size-0.5 shrink-0 rounded-full bg-muted-foreground/55" />
            <Kbd className="border bg-background">Enter</Kbd>
            <span>打开</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <Kbd className="border bg-background">Esc</Kbd>
            <span>关闭</span>
          </span>
        </div>
      </Command>
    </CommandDialog>
  );
}
