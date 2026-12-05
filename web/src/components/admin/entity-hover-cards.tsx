import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Globe, Wallet } from "lucide-react";
import { api, result } from "@/api/client";
import {
  alipayAccountsQuery,
  accountHealth,
  accountState,
  accountStateTone,
  isAccountProductionReady,
} from "@/lib/alipay-accounts";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/hooks/use-mobile";
import { Link } from "@/navigation";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill } from "@/components/admin/status-pill";

export function SiteHoverLink({
  clientId,
  name,
  className,
}: {
  clientId: string;
  name?: string | null;
  className?: string;
}) {
  const isMobile = useIsMobile();
  const isTouchPrimary =
    isMobile ||
    (typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(hover: none)").matches);
  const siteQuery = useQuery({
    queryKey: ["site-hover", clientId],
    queryFn: ({ signal }) => result(api.getSite({ path: { clientId }, signal })),
    staleTime: 60_000,
    enabled: false,
  });

  if (isTouchPrimary) {
    return (
      <Link
        global
        to={`/sites/${encodeURIComponent(clientId)}`}
        className={cn(
          "inline-flex min-h-6 items-center",
          className ?? "font-medium text-foreground underline-offset-4 hover:underline",
        )}
      >
        <span className="truncate">{name ?? clientId}</span>
      </Link>
    );
  }

  return (
    <HoverCard
      onOpenChange={(open) => {
        if (open && !siteQuery.data && !siteQuery.isFetching) {
          void siteQuery.refetch();
        }
      }}
    >
      <HoverCardTrigger
        delay={250}
        render={
          <Link
            global
            to={`/sites/${encodeURIComponent(clientId)}`}
            className={cn(
              "inline-flex min-h-6 items-center",
              className ?? "font-medium text-foreground underline-offset-4 hover:underline",
            )}
          />
        }
      >
        <span className="truncate">{name ?? clientId}</span>
      </HoverCardTrigger>
      <HoverCardContent className="w-72 max-w-[calc(100vw-1rem)] p-3.5">
        <div className="flex flex-col gap-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                <Globe className="size-3.5" />
              </div>
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold">
                  {siteQuery.data?.data.configuration.name ?? name ?? clientId}
                </div>
                <div className="truncate font-mono text-xs text-muted-foreground">
                  {clientId}
                </div>
              </div>
            </div>
            {siteQuery.data ? (
              <StatusPill
                tone={siteQuery.data.data.configuration.accepting_orders ? "success" : "neutral"}
              >
                {siteQuery.data.data.configuration.accepting_orders ? "接单中" : "已暂停"}
              </StatusPill>
            ) : siteQuery.isFetching ? (
              <Skeleton className="h-5 w-14 shrink-0 rounded-full" />
            ) : null}
          </div>
          {siteQuery.data ? (
            <div className="grid grid-cols-2 gap-2 rounded-lg bg-muted/50 px-2.5 py-2 text-xs">
              <div>
                <span className="text-muted-foreground">异步回调：</span>
                <span className="font-medium">
                  {siteQuery.data.data.configuration.notifications_enabled ? "已开启" : "未启用"}
                </span>
              </div>
              <div>
                <span className="text-muted-foreground">收款号：</span>
                <span className="font-medium tabular-nums">
                  {siteQuery.data.data.configuration.collection?.accounts.length ?? 0} 个
                </span>
              </div>
            </div>
          ) : siteQuery.isFetching ? (
            <Skeleton className="h-9 w-full rounded-lg" />
          ) : null}
          <div className="flex items-center justify-end text-xs text-muted-foreground">
            <Link
              global
              to={`/sites/${encodeURIComponent(clientId)}`}
              className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
            >
              进入网站工作区 <ArrowRight className="size-3" />
            </Link>
          </div>
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}

export function AccountHoverLink({
  accountId,
  name,
  className,
}: {
  accountId: string | null | undefined;
  name?: string | null;
  className?: string;
}) {
  const isMobile = useIsMobile();
  const isTouchPrimary =
    isMobile ||
    (typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(hover: none)").matches);
  const accounts = useQuery({
    ...alipayAccountsQuery,
    staleTime: 60_000,
    enabled: false,
  });
  if (!accountId) {
    return <span className="text-muted-foreground">{name || "—"}</span>;
  }
  const account = accounts.data?.data.find((item) => item.id === accountId);
  const labelText = account?.name ?? name ?? accountId;

  if (isTouchPrimary) {
    return (
      <Link
        global
        to={`/settings/accounts/${encodeURIComponent(accountId)}`}
        className={cn(
          "inline-flex min-h-6 items-center",
          className ?? "text-foreground underline-offset-4 hover:underline",
        )}
      >
        <span className="truncate">{labelText}</span>
      </Link>
    );
  }

  return (
    <HoverCard
      onOpenChange={(open) => {
        if (open && !accounts.data && !accounts.isFetching) {
          void accounts.refetch();
        }
      }}
    >
      <HoverCardTrigger
        delay={250}
        render={
          <Link
            global
            to={`/settings/accounts/${encodeURIComponent(accountId)}`}
            className={cn(
              "inline-flex min-h-6 items-center",
              className ?? "text-foreground underline-offset-4 hover:underline",
            )}
          />
        }
      >
        <span className="truncate">{labelText}</span>
      </HoverCardTrigger>
      <HoverCardContent className="w-72 max-w-[calc(100vw-1rem)] p-3.5">
        <div className="flex flex-col gap-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                <Wallet className="size-3.5" />
              </div>
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold">{labelText}</div>
                <div className="truncate font-mono text-xs text-muted-foreground">
                  {account?.app_id ? `AppID: ${account.app_id}` : accountId}
                </div>
              </div>
            </div>
            {account ? (
              <StatusPill tone={accountStateTone(account)}>
                {account.environment === "PRODUCTION" &&
                account.enabled &&
                account.configured &&
                !isAccountProductionReady(account)
                  ? accountHealth(account)
                  : accountState(account)}
              </StatusPill>
            ) : accounts.isFetching ? (
              <Skeleton className="h-5 w-14 shrink-0 rounded-full" />
            ) : null}
          </div>
          {account && (
            <div className="rounded-lg bg-muted/50 px-2.5 py-2 text-xs text-muted-foreground">
              已分配给{" "}
              <span className="font-medium text-foreground tabular-nums">
                {account.sites.length}
              </span>{" "}
              个商户网站
            </div>
          )}
          <div className="flex items-center justify-end text-xs text-muted-foreground">
            <Link
              global
              to={`/settings/accounts/${encodeURIComponent(accountId)}`}
              className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
            >
              管理收款账号 <ArrowRight className="size-3" />
            </Link>
          </div>
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}
