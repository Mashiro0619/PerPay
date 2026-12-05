import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ChevronsUpDown,
  Globe,
  Plus,
  RotateCw,
  Settings2,
  WalletCards,
} from "lucide-react";
import { useLocation } from "react-router";
import { api, result } from "@/api/client";
import { useSystemName } from "@/branding";
import { siteChoiceLabel } from "@/lib/site-choice-label";
import { cn } from "@/lib/utils";
import { useNavigate } from "@/navigation";
import { useWorkspace } from "@/workspace";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";

export function WorkspaceSwitcher() {
  const systemName = useSystemName();
  const { isMobile, state } = useSidebar();
  const location = useLocation();
  const navigate = useNavigate();
  const { clientId, site } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");

  const sitesQuery = useQuery({
    queryKey: ["sites", "switcher"],
    queryFn: ({ signal }) =>
      result(api.listSites({ query: { limit: 100 }, signal })),
    enabled: open,
    staleTime: 30_000,
  });

  useEffect(() => {
    setOpen(false);
  }, [location.key]);

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (!next) setSearch("");
  }

  const sites = sitesQuery.data?.data ?? [];
  const sortedSites = useMemo(
    () =>
      [...sites].sort((a, b) => {
        if (a.configuration.accepting_orders !== b.configuration.accepting_orders) {
          return a.configuration.accepting_orders ? -1 : 1;
        }
        return a.configuration.name.localeCompare(b.configuration.name, "zh-CN");
      }),
    [sites],
  );

  const activeSite = site?.data?.data;
  const activeLabel = clientId
    ? (activeSite?.configuration.name ?? clientId)
    : "全局控制台";
  const primaryTitle = clientId ? activeLabel : systemName;
  const secondaryLabel = clientId
    ? activeSite?.configuration.accepting_orders === false
      ? `${systemName} · 已暂停`
      : `${systemName} · 单站工作区`
    : "全局控制台";
  const siteAccepting = activeSite?.configuration.accepting_orders ?? true;
  const normalizedSearch = search.trim().toLowerCase();

  function switchToGlobalPath(): string {
    if (!clientId) return "/";
    const local = location.pathname.replace(/^\/sites\/[^/]+/i, "").replace(/\/+$/, "") || "/";
    if (local === "/orders" || local === "/work-items" || local === "/notifications") {
      return `${local}${location.search}`;
    }
    return "/";
  }

  function switchToSitePath(targetClientId: string): string {
    const base = `/sites/${encodeURIComponent(targetClientId)}`;
    if (clientId) {
      const local = location.pathname.replace(/^\/sites\/[^/]+/i, "").replace(/\/+$/, "") || "/";
      if (local === "/orders" || local === "/work-items" || local === "/notifications") {
        return `${base}${local}${location.search}`;
      }
      if (
        local === "/settings/basic" ||
        local === "/settings/collection" ||
        local === "/settings/orders" ||
        local === "/settings/integration" ||
        local === "/settings/display"
      ) {
        return `${base}${local}`;
      }
      return base;
    }
    const normalized = location.pathname.replace(/\/+$/, "") || "/";
    if (normalized === "/orders" || normalized === "/work-items" || normalized === "/notifications") {
      return `${base}${normalized}${location.search}`;
    }
    return base;
  }

  function selectTarget(path: string) {
    handleOpenChange(false);
    void navigate(path, { global: true });
  }

  const isCollapsedRail = !isMobile && state === "collapsed";

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <Popover open={open} onOpenChange={handleOpenChange}>
          <PopoverTrigger
            render={
              <SidebarMenuButton
                size="lg"
                tooltip={`${systemName} · ${activeLabel}`}
                aria-label={`${systemName}，当前空间：${activeLabel}`}
                className="rounded-lg transition-colors hover:bg-sidebar-accent/70 data-popup-open:bg-sidebar-accent data-popup-open:text-sidebar-accent-foreground"
              />
            }
          >
            {clientId ? (
              <div className="relative flex aspect-square size-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-accent text-sidebar-accent-foreground ring-1 ring-border">
                <Globe className="size-4" aria-hidden="true" />
                <span
                  aria-hidden="true"
                  className={cn(
                    "absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-sidebar",
                    siteAccepting ? "bg-emerald-500" : "bg-muted-foreground/50",
                  )}
                />
              </div>
            ) : (
              <div className="flex aspect-square size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-xs ring-1 ring-inset ring-foreground/10">
                <WalletCards className="size-4" aria-hidden="true" />
              </div>
            )}
            <div className="grid flex-1 text-left text-sm leading-tight group-data-[collapsible=icon]:hidden">
              <span className="truncate font-semibold tracking-tight">
                {primaryTitle}
              </span>
              <span className="truncate text-[11px] text-muted-foreground">
                {secondaryLabel}
              </span>
            </div>
            <ChevronsUpDown
              aria-hidden="true"
              className="ml-auto size-3.5 shrink-0 text-muted-foreground/75 transition-colors group-hover/menu-button:text-foreground group-data-[collapsible=icon]:hidden"
            />
          </PopoverTrigger>
          <PopoverContent
            align="start"
            side={isCollapsedRail ? "right" : "bottom"}
            sideOffset={isCollapsedRail ? 8 : 6}
            className={cn(
              "max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-xl border border-border bg-popover p-0 shadow-2xl ring-1 ring-foreground/10",
              isCollapsedRail ? "w-68" : "w-(--anchor-width) min-w-58",
            )}
          >
            <Command className="rounded-xl! p-0 [&_[data-slot=command-input-wrapper]]:border-b [&_[data-slot=command-input-wrapper]]:border-border/70 [&_[data-slot=command-input-wrapper]]:p-0 [&_[data-slot=input-group]]:h-10! [&_[data-slot=input-group]]:rounded-none! [&_[data-slot=input-group]]:border-0! [&_[data-slot=input-group]]:bg-transparent! [&_[data-slot=input-group]]:px-2! [&_[data-slot=input-group]]:ring-0! dark:[&_[data-slot=input-group]]:bg-transparent!">
              <CommandInput
                value={search}
                onValueChange={setSearch}
                placeholder="搜索网站或 Client ID…"
                className="text-base md:text-[13px]"
              />
              <CommandList className="max-h-[min(27rem,calc(100dvh-11rem))] scroll-py-1.5 p-1.5 [scrollbar-width:thin] [&::-webkit-scrollbar]:block [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-border">
                <CommandEmpty className="py-6 text-center text-xs text-muted-foreground">
                  未找到匹配的控制台或网站
                </CommandEmpty>

                <CommandGroup heading="工作空间" className="p-0 **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:pt-1 **:[[cmdk-group-heading]]:pb-1.5 **:[[cmdk-group-heading]]:text-[11px]">
                  <CommandItem
                    value="全局控制台 全部网站 gateway global"
                    data-checked={!clientId}
                    onSelect={() => selectTarget(switchToGlobalPath())}
                    className="gap-2.5 rounded-lg px-2 py-2"
                  >
                    <div
                      className={cn(
                        "flex size-7 shrink-0 items-center justify-center rounded-md transition-colors",
                        !clientId
                          ? "bg-primary text-primary-foreground shadow-xs"
                          : "border border-border/70 bg-muted/60 text-muted-foreground",
                      )}
                    >
                      <WalletCards className="size-3.5" aria-hidden="true" />
                    </div>
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate text-[13px] leading-tight font-medium">
                        全局控制台
                      </span>
                      <span className="truncate text-[11px] leading-tight text-muted-foreground">
                        跨全部网站汇总与渠道运维
                      </span>
                    </div>
                  </CommandItem>
                </CommandGroup>

                {sitesQuery.isPending ? (
                  <div className="mt-1.5 flex flex-col gap-1 border-t border-border/70 px-1 pt-2 pb-1" aria-busy="true">
                    <div className="px-1.5 py-1 text-[11px] font-medium text-muted-foreground">
                      商户网站
                    </div>
                    <Skeleton className="h-8 w-full rounded-lg" />
                    <Skeleton className="h-8 w-full rounded-lg" />
                    <Skeleton className="h-8 w-full rounded-lg" />
                  </div>
                ) : sitesQuery.isError ? (
                  <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-border/70 px-2 pt-3 pb-2 text-xs text-muted-foreground">
                    <span>网站列表读取失败</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => void sitesQuery.refetch()}
                    >
                      <RotateCw data-icon="inline-start" />
                      重试
                    </Button>
                  </div>
                ) : sortedSites.length > 0 ? (
                  <CommandGroup
                    heading={`商户网站 · ${sortedSites.length}`}
                    className="mt-1.5 border-t border-border/70 p-0 pt-1.5 **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:pt-1 **:[[cmdk-group-heading]]:pb-1.5 **:[[cmdk-group-heading]]:text-[11px]"
                  >
                    {sortedSites.map((entry) => {
                      const selected = entry.client_id === clientId;
                      const active = entry.configuration.accepting_orders;
                      const displayLabel = siteChoiceLabel(entry, sortedSites);
                      const matchedById =
                        normalizedSearch.length > 0 &&
                        entry.client_id.toLowerCase().includes(normalizedSearch) &&
                        !entry.configuration.name
                          .toLowerCase()
                          .includes(normalizedSearch);
                      return (
                        <CommandItem
                          key={entry.client_id}
                          value={`${entry.configuration.name} ${entry.client_id}`}
                          data-checked={selected}
                          title={`${entry.configuration.name} (${entry.client_id})`}
                          onSelect={() =>
                            selectTarget(switchToSitePath(entry.client_id))
                          }
                          className="gap-2.5 rounded-lg px-2 py-1.5"
                        >
                          <div
                            className={cn(
                              "relative flex size-6 shrink-0 items-center justify-center rounded-md",
                              selected
                                ? "bg-foreground text-background"
                                : "border border-border/60 bg-muted/50 text-muted-foreground",
                            )}
                          >
                            <Globe className="size-3.5" aria-hidden="true" />
                            <span
                              aria-hidden="true"
                              className={cn(
                                "absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full ring-[1.5px] ring-popover transition-colors group-data-selected/command-item:ring-muted",
                                active
                                  ? "bg-emerald-500"
                                  : "bg-muted-foreground/45",
                              )}
                            />
                          </div>
                          <div className="flex min-w-0 flex-1 flex-col">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span className="truncate text-[13px] font-medium">
                                {displayLabel}
                              </span>
                              {!active && (
                                <Badge
                                  variant="outline"
                                  className="h-4 shrink-0 rounded px-1 py-0 text-[10px] font-normal text-muted-foreground"
                                >
                                  已暂停
                                </Badge>
                              )}
                            </div>
                            {matchedById && (
                              <span className="truncate font-mono text-[10px] text-muted-foreground">
                                {entry.client_id}
                              </span>
                            )}
                          </div>
                        </CommandItem>
                      );
                    })}
                  </CommandGroup>
                ) : (
                  <div className="px-2 py-4 text-center text-xs text-muted-foreground">
                    暂未接入任何商户网站
                  </div>
                )}
              </CommandList>

              <div className="grid grid-cols-2 gap-1 border-t border-border/70 bg-muted/30 p-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7.5 justify-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-background hover:text-foreground hover:shadow-xs dark:hover:bg-muted"
                  onClick={() => selectTarget("/sites/new")}
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  <span>新建网站</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7.5 justify-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-background hover:text-foreground hover:shadow-xs dark:hover:bg-muted"
                  onClick={() => selectTarget("/sites")}
                >
                  <Settings2 className="size-3.5" aria-hidden="true" />
                  <span>全部网站</span>
                </Button>
              </div>
            </Command>
          </PopoverContent>
        </Popover>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
