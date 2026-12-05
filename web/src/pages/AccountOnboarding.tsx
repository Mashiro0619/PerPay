import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, CheckCircle2, Globe, ScanLine, Wallet } from "lucide-react";
import { Navigate, useParams } from "react-router";
import { api, queryClient, result } from "@/api/client";
import { alipayAccountKey, alipayAccountsQuery } from "@/lib/alipay-accounts";
import { cn } from "@/lib/utils";
import { Link, useNavigate } from "@/navigation";
import { QueryView } from "@/components/request-state";
import { TestPaymentButton } from "@/components/test-payment-provider";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { AlipayAccountDetail, AlipayAccountList } from "./AlipayAccounts";
import CreateSite from "./CreateSite";

const STEPS = [
  {
    id: "accounts",
    title: "连接支付宝账号",
    subtitle: "上传收款码并完成开放平台密钥配对",
    icon: Wallet,
  },
  {
    id: "sites",
    title: "接入商户网站",
    subtitle: "创建业务站点并绑定收款账号",
    icon: Globe,
  },
  {
    id: "check",
    title: "发起验证收款",
    subtitle: "扫码完成一笔真实小额收款闭环",
    icon: ScanLine,
  },
] as const;

export function AccountOnboarding({
  instanceId,
  refreshVersion = 0,
  onRefreshLockChange,
}: {
  instanceId: string | null;
  refreshVersion?: number;
  onRefreshLockChange?: (locked: boolean) => void;
}) {
  const { step: requested } = useParams();
  const navigate = useNavigate();
  const accounts = useQuery(alipayAccountsQuery);
  const sites = useQuery({
    queryKey: ["onboarding", "sites"],
    queryFn: ({ signal }) =>
      result(api.listSites({ query: { limit: 100 }, signal })),
  });

  const [accountId, setAccountId] = useState<string | null>(null);
  const [createSite, setCreateSite] = useState(false);
  const [createdSiteId, setCreatedSiteId] = useState<string | null>(null);
  const savedAccountId = useRef<string | null>(null);
  const previousRefreshVersion = useRef(refreshVersion);

  useLayoutEffect(() => {
    if (previousRefreshVersion.current === refreshVersion) return;
    previousRefreshVersion.current = refreshVersion;
    setCreatedSiteId(null);
    if (accountId === "new" && savedAccountId.current) {
      const saved = accounts.data?.data.find(
        (account) => account.id === savedAccountId.current,
      );
      if (saved) queryClient.setQueryData(alipayAccountKey(saved.id), { data: saved });
      setAccountId(saved?.id ?? null);
    }
  }, [refreshVersion, accountId, accounts.data]);

  const accountReady =
    accounts.data?.data.some(
      (account) =>
        account.environment === "PRODUCTION" &&
        account.enabled &&
        account.configured,
    ) ?? false;
  const siteReady =
    (sites.data?.data.some(
      (site) =>
        site.configuration.accepting_orders &&
        Boolean(site.configuration.collection?.accounts.length),
    ) ??
      false) ||
    Boolean(createdSiteId);

  const firstMissing = !accountReady ? 0 : !siteReady ? 1 : 2;
  const aliases: Record<string, string> = {
    application: "accounts",
    provider: "accounts",
    collection: "accounts",
    optional: "sites",
    api: "sites",
  };
  const requestedId = requested
    ? (aliases[requested] ?? requested)
    : STEPS[firstMissing]!.id;
  const requestedIndex = STEPS.findIndex((step) => step.id === requestedId);
  const index =
    requestedIndex < 0 ? firstMissing : Math.min(requestedIndex, firstMissing);
  const current = STEPS[index]!;

  useEffect(() => {
    setAccountId(null);
    setCreateSite(false);
  }, [current.id]);

  const path = "/settings/onboarding/" + current.id;
  if (accounts.isSuccess && sites.isSuccess && requested !== current.id) {
    return <Navigate to={path} replace />;
  }

  return (
    <div className="flex min-w-0 flex-col gap-6" data-account-onboarding>
      {/* Clean 3-Step Horizontal Stepper (compact 3-col bar on mobile, spacious cards on sm+) */}
      <nav aria-label="配置步骤">
        <ol className="grid grid-cols-3 gap-1.5 sm:gap-3">
          {STEPS.map((step, pos) => {
            const Icon = step.icon;
            const completed =
              (pos === 0 && accountReady) || (pos === 1 && siteReady);
            const active = step.id === current.id;
            const locked = pos > firstMissing;

            const content = (
              <div
                className={cn(
                  "flex h-full flex-col items-center justify-center gap-1 rounded-xl border px-2 py-2.5 text-center transition-colors sm:flex-row sm:items-start sm:justify-start sm:gap-3 sm:p-3.5 sm:text-left",
                  active
                    ? "border-primary bg-primary/5 ring-1 ring-primary/20"
                    : locked
                      ? "bg-muted/20 opacity-55"
                      : "bg-card hover:bg-muted/40",
                )}
              >
                <div
                  className={cn(
                    "flex size-6 shrink-0 items-center justify-center rounded-lg text-xs font-semibold sm:size-7",
                    completed
                      ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                      : active
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground",
                  )}
                >
                  {completed ? <CheckCircle2 className="size-3.5 sm:size-4" /> : <Icon className="size-3 sm:size-3.5" />}
                </div>
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold text-foreground sm:whitespace-normal sm:text-sm">
                    <span className="hidden sm:inline">{pos + 1}. </span>
                    {step.title}
                  </div>
                  <div className="mt-0.5 hidden text-xs text-muted-foreground sm:block">
                    {step.subtitle}
                  </div>
                </div>
              </div>
            );

            return (
              <li key={step.id}>
                {locked ? (
                  content
                ) : (
                  <Link
                    global
                    to={`/settings/onboarding/${step.id}`}
                    aria-current={active ? "step" : undefined}
                    className="block h-full"
                  >
                    {content}
                  </Link>
                )}
              </li>
            );
          })}
        </ol>
      </nav>

      {/* Step 1: Alipay Account */}
      {current.id === "accounts" && (
        <QueryView query={accounts}>
          {({ data }) => {
            const editingId = accountId ?? (data.length === 0 ? "new" : null);
            return editingId ? (
              <AlipayAccountDetail
                accountId={editingId}
                onSaved={(saved) => {
                  savedAccountId.current = saved.id;
                  if (
                    saved.environment === "PRODUCTION" &&
                    saved.enabled &&
                    saved.configured
                  ) {
                    setAccountId(null);
                  } else {
                    setAccountId(saved.id);
                  }
                }}
                onBack={data.length > 0 ? () => setAccountId(null) : undefined}
                onRefreshLockChange={onRefreshLockChange}
              />
            ) : (
              <div className="flex flex-col gap-4">
                <AlipayAccountList onSelect={(id) => setAccountId(id)} />
                {accountReady ? (
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      onClick={() =>
                        void navigate("/settings/onboarding/sites", { global: true })
                      }
                    >
                      下一步：配置商户网站
                      <ArrowRight data-icon="inline-end" />
                    </Button>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed bg-muted/20 px-4 py-3 text-xs text-muted-foreground">
                    <span>
                      至少需要 1 个已启用且完成配置的正式环境支付宝账号才能进入下一步。
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setAccountId("new")}
                    >
                      添加支付宝账号
                    </Button>
                  </div>
                )}
              </div>
            );
          }}
        </QueryView>
      )}

      {/* Step 2: Merchant Site */}
      {current.id === "sites" && (
        <QueryView query={sites}>
          {({ data }) => {
            const showForm = createSite || data.length === 0;
            return showForm ? (
              <CreateSite
                onCreated={async (clientId) => {
                  setCreatedSiteId(clientId);
                  setCreateSite(false);
                  await sites.refetch().catch(() => undefined);
                  void navigate("/settings/onboarding/check", { global: true });
                }}
                onRefreshLockChange={onRefreshLockChange}
              />
            ) : (
              <Card>
                <CardHeader>
                  <CardTitle>已配置的商户网站 ({data.length})</CardTitle>
                  <CardDescription>
                    {siteReady
                      ? "已存在可用的接入网站，可直接进入下一步验证收款或继续添加新站点。"
                      : "现有网站当前均处于暂停接单或未分配收款账号状态，请先恢复/绑定网站，或新建一个可用站点。"}
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant={siteReady ? "outline" : "default"}
                      onClick={() => setCreateSite(true)}
                    >
                      新建另一个网站
                    </Button>
                    {!siteReady && (
                      <Link
                        global
                        to="/sites"
                        className={buttonVariants({ variant: "outline" })}
                      >
                        管理已有网站
                      </Link>
                    )}
                  </div>
                  {siteReady && (
                    <Button
                      type="button"
                      onClick={() =>
                        void navigate("/settings/onboarding/check", { global: true })
                      }
                    >
                      下一步：验证收款
                      <ArrowRight data-icon="inline-end" />
                    </Button>
                  )}
                </CardContent>
              </Card>
            );
          }}
        </QueryView>
      )}

      {/* Step 3: Live Verification */}
      {current.id === "check" && (
        <Card>
          <CardHeader>
            <CardTitle>大功告成！发起第一笔测试收款</CardTitle>
            <CardDescription>
              支付宝渠道与业务网站均已就绪。现在可以发起一笔 ¥0.01 测试订单，体验扫码付款与秒级自动查账确认。
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center gap-3">
            <TestPaymentButton variant="default">立即发起测试收款</TestPaymentButton>
            <Link
              global
              to="/"
              state={instanceId ? { deferOnboardingFor: instanceId } : undefined}
              className={buttonVariants({ variant: "outline" })}
            >
              进入全局控制台
              <ArrowRight data-icon="inline-end" />
            </Link>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
