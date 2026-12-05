import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  Archive,
  Bell,
  ClipboardList,
  Clock,
  DatabaseBackup,
  Globe,
  Inbox,
  KeyRound,
  LayoutDashboard,
  Monitor,
  Moon,
  Plus,
  ReceiptText,
  ScrollText,
  Search,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Wallet,
  Wrench,
  Zap,
} from "lucide-react";
import { api, result } from "@/api/client";
import { alipayAccountsQuery } from "@/lib/alipay-accounts";
import { resourceIdPattern } from "@/lib/format";
import { useNavigate } from "@/navigation";
import { useOpenTestPayment } from "@/components/test-payment-provider";
import { Button } from "@/components/ui/button";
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

const CommandMenuContext = createContext<{
  open: boolean;
  setOpen: (open: boolean) => void;
}>({
  open: false,
  setOpen: () => undefined,
});

export function useCommandMenu() {
  return useContext(CommandMenuContext);
}

export function CommandMenuProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <CommandMenuContext value={{ open, setOpen }}>
      {children}
      <GlobalCommandDialog open={open} onOpenChange={setOpen} />
    </CommandMenuContext>
  );
}

function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
}

export function CommandMenuTrigger() {
  const { setOpen } = useCommandMenu();
  const shortcutLabel = isApplePlatform() ? "⌘K" : "Ctrl K";
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      data-command-trigger=""
      onClick={() => setOpen(true)}
      className="size-8 gap-0 px-0 font-normal text-foreground hover:bg-muted md:h-8 md:w-36 md:justify-between md:gap-2 md:border-border md:bg-muted/35 md:px-2.5 md:text-muted-foreground md:hover:bg-muted/60 md:hover:text-foreground dark:md:border-input dark:md:bg-input/30 dark:md:hover:bg-input/50 lg:w-44 xl:w-64"
    >
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <Search className="size-4 shrink-0 md:size-3.5 md:text-muted-foreground" />
        <span className="hidden truncate xl:inline">搜索单号、网站、设置…</span>
        <span className="hidden whitespace-nowrap md:inline xl:hidden">搜索…</span>
        <span className="sr-only md:hidden">搜索</span>
      </span>
      <Kbd className="hidden shrink-0 md:inline-flex">{shortcutLabel}</Kbd>
    </Button>
  );
}

function GlobalCommandDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [query, setQuery] = useState("");
  const navigate = useNavigate();
  const themePreference = useSyncExternalStore(
    (listener) => window.perpayTheme?.subscribe(listener) ?? (() => undefined),
    () => window.perpayTheme?.getPreference() ?? "system",
    () => "system",
  );
  const resolvedTheme =
    themePreference === "system"
      ? (window.perpayTheme?.getSystemTheme?.() ?? "light")
      : themePreference;
  const openTestPayment = useOpenTestPayment();

  const sites = useQuery({
    queryKey: ["command-sites"],
    queryFn: ({ signal }) => result(api.listSites({ query: { limit: 50 }, signal })),
    enabled: open,
    staleTime: 30_000,
  });

  const accounts = useQuery({
    ...alipayAccountsQuery,
    enabled: open,
    staleTime: 30_000,
  });

  const trimmed = query.trim();
  const looksLikeUuid = resourceIdPattern.test(trimmed);

  function go(to: string, global = true) {
    onOpenChange(false);
    setQuery("");
    void navigate(to, { global });
  }

  return (
    <CommandDialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) setQuery("");
      }}
      title="全局速查与命令面板"
      description="输入商户订单号、支付宝流水号、网站名称或选择后台页面快速跳转"
      className="md:max-w-lg"
      showCloseButton
    >
      <Command className="h-full flex-1 rounded-none! md:max-h-[calc(82dvh-1rem)] md:rounded-xl!">
        <CommandInput
          placeholder="输入单号、流水号、商户网站或功能名称…"
          value={query}
          onValueChange={setQuery}
        />
      <CommandList className="max-h-none flex-1 p-1.5 pb-4 md:max-h-[min(24rem,calc(100dvh-6rem))] md:p-1 md:pb-2">
        <CommandEmpty>未找到匹配的页面或网站</CommandEmpty>

        {trimmed.length > 0 && (
          <CommandGroup heading="即时查询">
            <CommandItem
              value={`search-orders-${trimmed}`}
              onSelect={() => go(`/orders?q=${encodeURIComponent(trimmed)}`)}
            >
              <ClipboardList className="text-muted-foreground" />
              <span>
                在交易订单中搜索「<strong className="font-medium">{trimmed}</strong>」
              </span>
            </CommandItem>
            <CommandItem
              value={`search-ledger-${trimmed}`}
              onSelect={() => go(`/reconciliation?q=${encodeURIComponent(trimmed)}`)}
            >
              <ReceiptText className="text-muted-foreground" />
              <span className="truncate">
                在支付宝流水中搜索「<strong className="font-medium">{trimmed}</strong>」
              </span>
            </CommandItem>
            <CommandItem
              value={`search-notifications-${trimmed}`}
              onSelect={() => go(`/notifications?q=${encodeURIComponent(trimmed)}`)}
            >
              <Bell className="text-muted-foreground" />
              <span className="truncate">
                在回调通知中搜索「<strong className="font-medium">{trimmed}</strong>」
              </span>
            </CommandItem>
            <CommandItem
              value={`search-audit-${trimmed}`}
              onSelect={() => go(`/audit?q=${encodeURIComponent(trimmed)}`)}
            >
              <ScrollText className="text-muted-foreground" />
              <span className="truncate">
                在审计日志中搜索「<strong className="font-medium">{trimmed}</strong>」
              </span>
            </CommandItem>
            {looksLikeUuid && (
              <>
                <CommandItem
                  value={`direct-order-${trimmed}`}
                  onSelect={() => go(`/orders/${encodeURIComponent(trimmed)}`)}
                >
                  <ClipboardList className="text-primary" />
                  <span>直接打开内部订单号 {trimmed}</span>
                </CommandItem>
                <CommandItem
                  value={`direct-ledger-${trimmed}`}
                  onSelect={() =>
                    go(`/reconciliation/transactions/${encodeURIComponent(trimmed)}`)
                  }
                >
                  <ReceiptText className="text-primary" />
                  <span>直接打开内部流水号 {trimmed}</span>
                </CommandItem>
              </>
            )}
          </CommandGroup>
        )}

        <CommandGroup heading="日常运营">
          <CommandItem value="概览 总览 dashboard overview" onSelect={() => go("/")}>
            <LayoutDashboard />
            <span>全局概览</span>
          </CommandItem>
          <CommandItem value="待办收件箱 待处理 异常 冲突 inbox work-items" onSelect={() => go("/work-items")}>
            <Inbox />
            <span>待办收件箱</span>
          </CommandItem>
          <CommandItem value="交易订单 全部订单 orders" onSelect={() => go("/orders")}>
            <ClipboardList />
            <span>交易订单</span>
          </CommandItem>
          <CommandItem value="支付宝流水 对账 账单 ledger reconciliation" onSelect={() => go("/reconciliation")}>
            <ReceiptText />
            <span>支付宝流水</span>
          </CommandItem>
          <CommandItem value="回调监控 付款通知 webhook notifications" onSelect={() => go("/notifications")}>
            <Bell />
            <span>回调通知监控</span>
          </CommandItem>
        </CommandGroup>

        <CommandSeparator />

        <CommandGroup heading="渠道与基础设施">
          <CommandItem value="收款渠道 支付宝账号 收款码 密钥 accounts channels" onSelect={() => go("/settings/accounts")}>
            <Wallet />
            <span>收款渠道</span>
          </CommandItem>
          <CommandItem value="商户网站 站点 接入 sites" onSelect={() => go("/sites")}>
            <Globe />
            <span>商户网站</span>
          </CommandItem>
          <CommandItem value="新网站默认设置 新建网站默认规则 默认设置 收银台 defaults" onSelect={() => go("/sites/defaults")}>
            <SlidersHorizontal />
            <span>新网站默认设置</span>
          </CommandItem>
          <CommandItem value="服务与自检 服务状态 在线更新 查账 system health" onSelect={() => go("/system")}>
            <Activity />
            <span>服务与自检</span>
          </CommandItem>
          <CommandItem value="审计日志 安全记录 audit logs" onSelect={() => go("/audit")}>
            <ScrollText />
            <span>安全审计日志</span>
          </CommandItem>
        </CommandGroup>

        <CommandSeparator />

        <CommandGroup heading="系统与安全设置">
          <CommandItem value="查账轮询策略 间隔 并发 settings collection policy" onSelect={() => go("/settings/collection-policy")}>
            <Clock />
            <span>查账轮询策略</span>
          </CommandItem>
          <CommandItem value="登录与访问安全 活跃会话 密钥 security sessions" onSelect={() => go("/settings/security")}>
            <ShieldCheck />
            <span>登录与访问安全</span>
          </CommandItem>
          <CommandItem value="修改管理员密码 改密 password" onSelect={() => go("/settings/security/password")}>
            <KeyRound />
            <span>修改管理员密码</span>
          </CommandItem>
          <CommandItem value="管理员 IP 白名单 CIDR 访问控制 access whitelist" onSelect={() => go("/settings/security/access")}>
            <ShieldCheck />
            <span>管理员 IP 白名单</span>
          </CommandItem>
          <CommandItem value="数据备份与恢复 自动备份 backup" onSelect={() => go("/settings/backup")}>
            <DatabaseBackup />
            <span>数据备份与恢复</span>
          </CommandItem>
          <CommandItem value="编辑自动备份策略 备份间隔 保留份数 backup edit" onSelect={() => go("/settings/backup/edit")}>
            <Settings />
            <span>编辑自动备份策略</span>
          </CommandItem>
          <CommandItem value="历史冷数据归档 导出 archives" onSelect={() => go("/settings/archives")}>
            <Archive />
            <span>历史冷数据归档</span>
          </CommandItem>
          <CommandItem value="品牌与公共提示 系统名称 404 display branding" onSelect={() => go("/settings/display")}>
            <Monitor />
            <span>品牌与公共提示</span>
          </CommandItem>
          <CommandItem value="底层高级参数 令牌轮换 advanced" onSelect={() => go("/settings/advanced")}>
            <Wrench />
            <span>底层高级参数</span>
          </CommandItem>
          <CommandItem value="首次配置向导 onboarding setup" onSelect={() => go("/settings/onboarding")}>
            <Sparkles />
            <span>首次配置向导</span>
          </CommandItem>
        </CommandGroup>

        {(sites.data?.data.length ?? 0) > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="商户网站工作区">
              {sites.data!.data.map((site) => (
                <CommandItem
                  key={site.client_id}
                  value={`网站 ${site.configuration.name} ${site.client_id}`}
                  onSelect={() => go(`/sites/${encodeURIComponent(site.client_id)}`)}
                >
                  <Globe className="shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{site.configuration.name}</span>
                  <CommandShortcut className="max-w-36 shrink-0 truncate font-mono">
                    {site.client_id}
                  </CommandShortcut>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}

        {(accounts.data?.data.length ?? 0) > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="支付宝收款号">
              {accounts.data!.data.map((account) => (
                <CommandItem
                  key={account.id}
                  value={`支付宝账号 ${account.name} ${account.app_id ?? ""} ${account.id}`}
                  onSelect={() => go(`/settings/accounts/${encodeURIComponent(account.id)}`)}
                >
                  <Wallet className="shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{account.name}</span>
                  {account.app_id && (
                    <CommandShortcut className="max-w-36 shrink-0 truncate font-mono">
                      {account.app_id}
                    </CommandShortcut>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}

        <CommandSeparator />

        <CommandGroup heading="快捷动作">
          <CommandItem
            value="发起测试收款 测试订单 test payment"
            onSelect={() => {
              onOpenChange(false);
              setQuery("");
              openTestPayment();
            }}
          >
            <Zap />
            <span>发起测试收款</span>
          </CommandItem>
          <CommandItem value="新建网站 添加网站 create site" onSelect={() => go("/sites/new")}>
            <Plus />
            <span>新建商户网站</span>
          </CommandItem>
          <CommandItem value="添加支付宝账号 新建收款号 add account" onSelect={() => go("/settings/accounts/new")}>
            <Plus />
            <span>添加支付宝收款账号</span>
          </CommandItem>
          <CommandItem
            value="切换深色模式 浅色主题 theme dark light"
            onSelect={() => {
              window.perpayTheme?.setPreference(resolvedTheme === "dark" ? "light" : "dark");
              onOpenChange(false);
            }}
          >
            {resolvedTheme === "dark" ? <Sun /> : <Moon />}
            <span>切换为{resolvedTheme === "dark" ? "浅色" : "深色"}外观</span>
          </CommandItem>
        </CommandGroup>
      </CommandList>
      <div className="hidden items-center justify-between border-t bg-muted/25 px-3 py-1.5 text-[11px] text-muted-foreground md:flex">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
            <span>选择</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <Kbd>↵</Kbd>
            <span>打开</span>
          </span>
        </div>
        <span className="inline-flex items-center gap-1">
          <Kbd>Esc</Kbd>
          <span>关闭</span>
        </span>
      </div>
      </Command>
    </CommandDialog>
  );
}
