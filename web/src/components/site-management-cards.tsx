import { useMemo, useState } from "react";
import {
  ArrowRight,
  Globe,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useSearchParams } from "react-router";
import { useSiteOverview } from "@/hooks/use-site-overview";
import { count, money } from "@/lib/format";
import { useListReturnRestoration } from "@/lib/list-return";
import { cn } from "@/lib/utils";
import { Link, useNavigate } from "@/navigation";
import { MobileHeaderActions } from "@/components/admin/mobile-chrome-context";
import { CopyableText, PageHeader, PageRefreshButton, PageShell } from "@/components/admin/page-shell";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StatusPill } from "@/components/admin/status-pill";
import { ErrorNotice } from "@/components/request-state";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

export function SiteManagementCards() {
  const [search, setSearch] = useSearchParams();
  const navigate = useNavigate();
  const selectedRange = Number(search.get("range"));
  const range: 7 | 30 | 90 =
    selectedRange === 7 || selectedRange === 90 ? selectedRange : 30;
  const [statusTab, setStatusTab] = useState<"ALL" | "ACTIVE" | "PAUSED">("ALL");
  const [keyword, setKeyword] = useState("");

  const { query, sites, latest, pending, refresh, loadMore } = useSiteOverview(range, 30);

  const { recordAttrs, rememberBeforeLeave, clearRecent } = useListReturnRestoration<{
    statusTab?: "ALL" | "ACTIVE" | "PAUSED";
    keyword?: string;
  }>({
    ready: Boolean(latest) || !pending,
    filterSignature: `${range}:${statusTab}:${keyword.trim()}`,
    onRestoreUiState: (state) => {
      if (state.statusTab === "ALL" || state.statusTab === "ACTIVE" || state.statusTab === "PAUSED") {
        setStatusTab(state.statusTab);
      }
      if (typeof state.keyword === "string") {
        setKeyword(state.keyword);
      }
    },
  });

  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return sites.filter((site) => {
      if (statusTab === "ACTIVE" && !site.accepting_orders) return false;
      if (statusTab === "PAUSED" && site.accepting_orders) return false;
      const publicId = site.api_client_id ?? site.client_id;
      if (
        q &&
        !site.name.toLowerCase().includes(q) &&
        !publicId.toLowerCase().includes(q) &&
        !site.client_id.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [sites, statusTab, keyword]);
  const totalSiteCount = latest?.total_sites ?? sites.length;
  const hasLocalFilter = statusTab !== "ALL" || keyword.trim().length > 0;

  return (
    <PageShell width="xl">
      <MobileHeaderActions>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="刷新商户网站"
          title="刷新"
          disabled={query.isFetching}
          onClick={() => {
            clearRecent();
            refresh();
          }}
        >
          <RefreshCw aria-hidden="true" className={cn(query.isFetching && "animate-spin")} />
        </Button>
        <Link
          global
          to="/sites/new"
          aria-label="新建商户网站"
          title="新建商户网站"
          onClick={() => rememberBeforeLeave(undefined, { statusTab, keyword })}
          className={buttonVariants({ variant: "ghost", size: "icon" })}
        >
          <Plus aria-hidden="true" />
        </Link>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="更多商户网站操作"
              />
            }
          >
            <MoreHorizontal aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuItem
              onClick={() => {
                rememberBeforeLeave(undefined, { statusTab, keyword });
                void navigate("/sites/defaults", { global: true });
              }}
            >
              <SlidersHorizontal className="size-4" />
              新站默认规则
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </MobileHeaderActions>
      <PageHeader
        title="商户网站"
        description="管理接入 PerPay 网关的各个业务站点、API 密钥、收款分流策略与定制收银台。"
        hideActionsOnMobile
        actions={
          <>
            <Link
              global
              to="/sites/defaults"
              onClick={() => rememberBeforeLeave(undefined, { statusTab, keyword })}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              <SlidersHorizontal data-icon="inline-start" />
              新站默认规则
            </Link>
            <PageRefreshButton
              busy={query.isFetching}
              onClick={() => {
                clearRecent();
                refresh();
              }}
            />
            <Link
              global
              to="/sites/new"
              onClick={() => rememberBeforeLeave(undefined, { statusTab, keyword })}
              className={buttonVariants({ size: "sm" })}
            >
              <Plus data-icon="inline-start" />
              新建商户网站
            </Link>
          </>
        }
      />

      {/* Filter & Period Strip (hidden when no sites exist): 2 compact rows on mobile instead of 5 */}
      {(sites.length > 0 || pending) && (
      <div className="flex flex-col gap-2.5 md:flex-row md:flex-wrap md:items-center md:justify-between md:gap-3">
        <div className="flex w-full flex-col gap-2.5 md:w-auto md:flex-row md:flex-wrap md:items-center">
          <Tabs
            value={statusTab}
            onValueChange={(v) => setStatusTab(v as "ALL" | "ACTIVE" | "PAUSED")}
            className="mobile-tabs-scroll"
          >
            <TabsList>
              <TabsTrigger value="ALL">全部网站 ({totalSiteCount})</TabsTrigger>
              <TabsTrigger value="ACTIVE">接单中</TabsTrigger>
              <TabsTrigger value="PAUSED">已暂停</TabsTrigger>
            </TabsList>
          </Tabs>

          <div className="flex w-full items-center gap-2 md:w-auto">
            <div className="relative flex min-w-0 flex-1 items-center md:w-64 md:flex-none">
              <Search className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" />
              <Input
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="筛选站点名或 Client ID…"
                aria-label="筛选站点名或 Client ID"
                className="h-10 pr-8 pl-8 md:h-8"
              />
              {keyword && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="清空站点搜索词"
                  className="absolute right-1 text-muted-foreground"
                  onClick={() => setKeyword("")}
                >
                  <X />
                </Button>
              )}
            </div>
            <div className="shrink-0 md:hidden">
              <Select
                items={[
                  { value: "7", label: "近 7 天" },
                  { value: "30", label: "近 30 天" },
                  { value: "90", label: "近 90 天" },
                ]}
                value={String(range)}
                onValueChange={(val) => {
                  if (!val || !["7", "30", "90"].includes(val)) return;
                  const next = new URLSearchParams(search);
                  next.set("range", val);
                  setSearch(next, { replace: true });
                }}
              >
                <SelectTrigger aria-label="统计周期" className="h-10 w-24 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end">
                  <SelectItem value="7">近 7 天</SelectItem>
                  <SelectItem value="30">近 30 天</SelectItem>
                  <SelectItem value="90">近 90 天</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>

        <ToggleGroup
          value={[String(range)]}
          onValueChange={(values) => {
            const val = values[0];
            if (!val || !["7", "30", "90"].includes(val)) return;
            const next = new URLSearchParams(search);
            next.set("range", val);
            setSearch(next, { replace: true });
          }}
          variant="outline"
          size="sm"
          spacing={0}
          className="hidden md:inline-flex"
        >
          <ToggleGroupItem value="7">近 7 天</ToggleGroupItem>
          <ToggleGroupItem value="30">近 30 天</ToggleGroupItem>
          <ToggleGroupItem value="90">近 90 天</ToggleGroupItem>
        </ToggleGroup>
      </div>
      )}

      <ErrorNotice error={query.error} retry={refresh} />

      {pending ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          <Skeleton className="h-44 rounded-xl" />
          <Skeleton className="h-44 rounded-xl" />
          <Skeleton className="h-44 rounded-xl" />
        </div>
      ) : query.isError && sites.length === 0 ? null : filtered.length === 0 ? (
        <Card className="py-10">
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Globe />
              </EmptyMedia>
              <EmptyTitle>
                {sites.length === 0 ? "尚未创建任何商户网站" : "没有符合筛选的商户网站"}
              </EmptyTitle>
              <EmptyDescription>
                {sites.length === 0
                  ? "每个业务网站拥有独立的 Client ID、API 密钥、异步回调与收银台主题。"
                  : "请清空搜索词或切换接单状态筛选。"}
              </EmptyDescription>
            </EmptyHeader>
            {sites.length === 0 ? (
              <EmptyContent>
                <Link global to="/sites/new" className={buttonVariants()}>
                  <Plus data-icon="inline-start" />
                  创建第一个网站
                </Link>
              </EmptyContent>
            ) : hasLocalFilter ? (
              <EmptyContent>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setStatusTab("ALL");
                    setKeyword("");
                  }}
                >
                  清空筛选
                </Button>
              </EmptyContent>
            ) : null}
          </Empty>
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {(() => {
              const totalRevenue =
                latest?.total_confirmed_amount_cents ??
                sites.reduce((acc, item) => acc + item.confirmed_amount_cents, 0);
              const showShareBar =
                totalRevenue > 0 &&
                totalSiteCount > 1 &&
                (latest?.total_confirmed_amount_cents !== undefined || !query.hasNextPage);
              return filtered.map((site) => {
                const publicId = site.api_client_id ?? site.client_id;
                const workspaceHref = `/sites/${encodeURIComponent(site.client_id)}?range=${range}`;
                const settingsHref = `/sites/${encodeURIComponent(site.client_id)}/settings/integration`;
                const sharePct =
                  totalRevenue > 0
                    ? Math.round((site.confirmed_amount_cents / totalRevenue) * 100)
                    : 0;

                return (
                  <Card
                    key={site.client_id}
                    size="sm"
                    {...recordAttrs(site.client_id)}
                    className="justify-between transition-[box-shadow,ring-color,background-color] duration-(--motion-fast) hover:ring-foreground/20 hover:shadow-md dark:hover:shadow-none"
                  >
                    <CardHeader>
                      <div className="flex min-w-0 items-start justify-between gap-2">
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/8 text-primary">
                            <Globe className="size-4" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <CardTitle className="truncate">
                              <Link
                                global
                                to={workspaceHref}
                                onClick={() =>
                                  rememberBeforeLeave(site.client_id, { statusTab, keyword }, site.name)
                                }
                                className="inline-flex min-h-6 max-w-full items-center truncate hover:underline"
                              >
                                <span className="truncate">{site.name}</span>
                              </Link>
                            </CardTitle>
                            <div className="flex min-w-0 items-center font-mono text-xs text-muted-foreground">
                              <CopyableText
                                value={publicId}
                                label="复制 Client ID"
                              >
                                {publicId}
                              </CopyableText>
                            </div>
                          </div>
                        </div>
                        <StatusPill
                          tone={site.accepting_orders ? "success" : "warning"}
                        >
                          {site.accepting_orders ? "接单中" : "已暂停"}
                        </StatusPill>
                      </div>
                    </CardHeader>

                    <CardContent className="flex flex-col gap-3">
                      <div className="grid grid-cols-2 gap-3 rounded-lg bg-muted/35 px-3.5 py-2.5">
                        <div>
                          <div className="text-[11px] text-muted-foreground">
                            近 {range} 天实收
                          </div>
                          <div className="mt-0.5 text-base font-semibold tabular-nums">
                            {money(site.confirmed_amount_cents)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-muted-foreground">
                            当前待处理
                          </div>
                          <div
                            className={cn(
                              "mt-0.5 text-base font-semibold tabular-nums",
                              site.work_items > 0
                                ? "text-amber-700 dark:text-amber-400"
                                : "text-foreground",
                            )}
                          >
                            {count(site.work_items)} 项
                          </div>
                        </div>
                      </div>
                      {showShareBar && (
                        <div className="flex flex-col gap-1">
                          <div className="flex items-center justify-between text-[11px] text-muted-foreground tabular-nums">
                            <span>近 {range} 天收款占比</span>
                            <span>{sharePct}%</span>
                          </div>
                          <Progress
                            value={sharePct}
                            aria-label={`${site.name} 近 ${range} 天收款占比 ${sharePct}%`}
                            className="h-1"
                          />
                        </div>
                      )}
                    </CardContent>

                    <CardFooter className="justify-between border-t bg-muted/15 py-2.5">
                      <Link
                        global
                        to={settingsHref}
                        onClick={() =>
                          rememberBeforeLeave(site.client_id, { statusTab, keyword }, site.name)
                        }
                        className={buttonVariants({ variant: "ghost", size: "xs", className: "max-md:min-h-9 max-md:px-2.5" })}
                      >
                        <Settings2 data-icon="inline-start" />
                        接入与设置
                      </Link>
                      <Link
                        global
                        to={workspaceHref}
                        onClick={() =>
                          rememberBeforeLeave(site.client_id, { statusTab, keyword }, site.name)
                        }
                        className={buttonVariants({ variant: "outline", size: "xs", className: "group/enter max-md:min-h-9 max-md:px-2.5" })}
                      >
                        进入工作区
                        <ArrowRight
                          data-icon="inline-end"
                          className="transition-transform duration-(--motion-fast) group-hover/enter:translate-x-0.5"
                        />
                      </Link>
                    </CardFooter>
                  </Card>
                );
              });
            })()}
          </div>

          {query.hasNextPage && (
            <div className="flex justify-center pt-2">
              <Button
                type="button"
                variant="outline"
                disabled={query.isFetchingNextPage}
                onClick={loadMore}
              >
                {query.isFetchingNextPage && <Spinner data-icon="inline-start" />}
                加载更多网站
              </Button>
            </div>
          )}
        </>
      )}
    </PageShell>
  );
}
