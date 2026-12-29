import { useMemo, useRef, useState, type RefObject } from "react";
import { useLocation, useNavigate } from "react-router";
import {
  BellIcon,
  BookOpenCheckIcon,
  CheckIcon,
  FileSearchIcon,
  GlobeIcon,
  LandmarkIcon,
  PlusIcon,
  ReceiptTextIcon,
  RefreshCwIcon,
  ZapIcon,
} from "lucide-react";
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
import { submitManualScan } from "@/lib/admin-batch";
import { useAuth } from "@/context/auth";
import { useSiteOptions, useWorkspace, useWorkspaceDialogs } from "@/context/workspace";
import { resourceIdPattern, shortId } from "@/lib/format";
import { planManualScan } from "@/lib/manual-scan";
import { scopedPath, switchScopePath } from "@/lib/scope";
import {
  globalNavigation,
  workItemBadge,
  workspaceNavigation,
  type NavigationItem,
} from "./navigation";

export function CommandPalette() {
  const { setCommandOpen } = useWorkspace();
  const { commandOpen } = useWorkspaceDialogs();
  // A scan can outlive the dialog, even if the user immediately opens it again.
  const scanningRef = useRef(false);
  const [query, setQuery] = useState("");
  return (
    <CommandDialog
      open={commandOpen}
      onOpenChange={setCommandOpen}
      onOpenChangeComplete={(open) => { if (!open) setQuery(""); }}
      title="快速跳转与操作"
      description="搜索页面、业务网站、订单编号或快捷操作"
      showCloseButton
    >
      <PaletteCommands scanningRef={scanningRef} query={query} setQuery={setQuery} />
    </CommandDialog>
  );
}

function PaletteCommands({ scanningRef, query, setQuery }: {
  scanningRef: RefObject<boolean>;
  query: string;
  setQuery: (value: string) => void;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const { demoReadOnly } = useAuth();
  const {
    siteId,
    status,
    accounts,
    workItemCount,
    setCommandOpen,
    openTestPayment,
  } = useWorkspace();
  const { commandOpen } = useWorkspaceDialogs();
  const scan = useMemo(
    () => planManualScan(status?.ledger.manual_scan, accounts),
    [status?.ledger.manual_scan, accounts],
  );

  const close = () => {
    setCommandOpen(false);
  };

  const go = (path: string) => {
    close();
    void navigate(path);
  };

  const trimmed = query.trim();
  const { options: sites } = useSiteOptions(commandOpen ? trimmed : "");
  const normalizedUuid = trimmed.toLowerCase();
  const isUuid = resourceIdPattern.test(normalizedUuid);

  const triggerScan = async () => {
    if (scanningRef.current || !scan.target) return;
    scanningRef.current = true;
    close();
    try {
      await submitManualScan(scan.target, "command");
    } finally {
      scanningRef.current = false;
    }
  };

  const pending = workItemBadge(workItemCount);
  function pageCommands(items: NavigationItem[], scope: string | null = null) {
    return items.map((item) => {
      const Icon = item.commandIcon ?? item.icon;
      const to = scopedPath(item.path, scope);
      return (
        <CommandItem key={to} keywords={item.keywords} onSelect={() => go(to)}>
          <Icon aria-hidden="true" />
          <span>{scope && item.siteCommandLabel ? item.siteCommandLabel : item.label}</span>
          {item.path === "/work-items" && pending && (
            <CommandShortcut className="tabular-nums">{pending}</CommandShortcut>
          )}
        </CommandItem>
      );
    });
  }

  return (
    <Command label="快速跳转与操作">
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
          {pageCommands(workspaceNavigation(siteId), siteId)}
        </CommandGroup>

        {siteId && <CommandSeparator />}
        <CommandGroup heading={siteId ? "全局页面" : undefined}>
          {pageCommands(globalNavigation)}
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

        {!demoReadOnly && (
          <>
            <CommandSeparator />
            <CommandGroup heading="快捷操作">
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
                disabled={!scan.target}
                keywords={["scan", "sync", "ledger", "refresh", "alipay", "查账", "同步"]}
                onSelect={() => void triggerScan()}
              >
                <RefreshCwIcon aria-hidden="true" />
                <span>立即查账（扫描支付宝流水）</span>
                {scan.message && <CommandShortcut>{scan.message}</CommandShortcut>}
              </CommandItem>
              <CommandItem
                keywords={["new", "create", "site", "website", "client", "新建"]}
                onSelect={() => go("/sites/new")}
              >
                <PlusIcon aria-hidden="true" />
                <span>新建业务网站</span>
              </CommandItem>
            </CommandGroup>
          </>
        )}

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
    </Command>
  );
}
