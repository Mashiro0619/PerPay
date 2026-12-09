import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router";
import { AlertCircleIcon, PlusIcon } from "lucide-react";
import {
  api,
  queryClient,
  result,
  type SiteCollection,
  type SitePolicy,
} from "@/api/client";
import { DetailPageHeader, SettingsSectionRow } from "@/components/detail-layout";
import { Disclosure } from "@/components/disclosure";
import { ErrorState } from "@/components/error-state";
import { PageShell } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useAuth } from "@/context/auth";
import { useDraftNavigation, useRegisterDraft } from "@/context/drafts";
import { accountsKey, sitesKey, statusKey } from "@/context/workspace";
import { normalizeSiteDisplay } from "@/features/checkout-studio/normalize-display";
import {
  CollectionRoutingCard,
  NotificationPolicyCard,
  OrderPolicyCard,
} from "@/features/sites/site-policy-fields";
import { useOperationKey } from "@/lib/idempotency";
import { siteBasePath } from "@/lib/scope";

export function SiteCreatePage() {
  const navigate = useNavigate();
  const { demoReadOnly } = useAuth();
  const { allowNextNavigation } = useDraftNavigation();
  const getOpKey = useOperationKey();

  const defaultsQuery = useQuery({
    queryKey: ["site-defaults"],
    queryFn: ({ signal }) => result(api.getSiteDefaults({ signal })),
  });
  const accountsQuery = useQuery({
    queryKey: accountsKey,
    queryFn: ({ signal }) => result(api.listAlipayAccounts({ signal })),
  });

  const [name, setName] = useState("");
  const [clientId, setClientId] = useState("");
  const [accepting, setAccepting] = useState(true);
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const [notificationOrigin, setNotificationOrigin] = useState("");
  const [returnOrigin, setReturnOrigin] = useState("");
  const [collection, setCollection] = useState<SiteCollection>({ mode: "FIXED", accounts: [] });
  const [policy, setPolicy] = useState<SitePolicy | null>(() =>
    defaultsQuery.data?.data.policy ? structuredClone(defaultsQuery.data.data.policy) : null,
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const initializedAccountsRef = useRef(false);

  // Synchronously seed default policy when query resolves so we never flash <ErrorState> for 1 frame.
  if (defaultsQuery.data?.data.policy && !policy) {
    setPolicy(structuredClone(defaultsQuery.data.data.policy));
  }

  useEffect(() => {
    if (initializedAccountsRef.current) return;
    const list = accountsQuery.data?.data ?? [];
    if (list.length > 0) {
      initializedAccountsRef.current = true;
      const preferred = list.find((a) => a.enabled && a.configured) ?? list[0]!;
      setCollection({ mode: "FIXED", accounts: [{ account_id: preferred.id, weight: 1 }] });
    }
  }, [accountsQuery.data]);

  const accounts = accountsQuery.data?.data ?? [];
  const hasUnsavedDraft =
    !submitting &&
    Boolean(
      name.trim() ||
        clientId.trim() ||
        notificationOrigin.trim() ||
        returnOrigin.trim() ||
        notificationsEnabled ||
        !accepting,
    );
  useRegisterDraft(hasUnsavedDraft, {
    message: "新建业务网站尚未保存，确定要离开此页面吗？",
  });

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!policy) return;
    setError(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("请填写网站名称。");
      return;
    }
    if (collection.accounts.length === 0) {
      setError("请至少选择一个收款账号。");
      return;
    }

    const display = normalizeSiteDisplay({
      ...policy.display,
      checkout_name: policy.display.checkout_name?.trim() || trimmedName,
    });

    const payload = {
      ...(clientId.trim() ? { client_id: clientId.trim() } : {}),
      configuration: {
        name: trimmedName,
        accepting_orders: accepting,
        notifications_enabled: notificationsEnabled,
        notification_origin: notificationOrigin.trim() || null,
        return_origin: returnOrigin.trim() || null,
        collection,
        policy: { ...policy, display },
      },
    };

    setSubmitting(true);
    try {
      const opId = getOpKey(payload);
      const res = await result(api.createSite({ body: { operation_id: opId, ...payload } }));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: sitesKey }),
        queryClient.invalidateQueries({ queryKey: statusKey }),
        queryClient.invalidateQueries({ queryKey: ["sites-overview-page"] }),
        queryClient.invalidateQueries({ queryKey: ["site-overview"] }),
        queryClient.invalidateQueries({ queryKey: accountsKey }),
        queryClient.invalidateQueries({ queryKey: ["audit-metadata"] }),
      ]);
      toast.add({ title: `已创建网站「${res.data.configuration.name}」`, type: "success" });
      allowNextNavigation();
      void navigate(`${siteBasePath(res.data.client_id)}/settings/integration`, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "创建网站失败。");
    } finally {
      setSubmitting(false);
    }
  };

  if (defaultsQuery.isPending || accountsQuery.isPending) {
    return (
      <PageShell width="md">
        <Skeleton className="h-12 w-48" />
        <Skeleton className="h-56 w-full rounded-xl" />
        <Skeleton className="h-44 w-full rounded-xl" />
      </PageShell>
    );
  }

  const initError = defaultsQuery.error ?? accountsQuery.error;
  if (initError || !policy) {
    return (
      <PageShell width="md">
        <DetailPageHeader backTo="/sites" backLabel="返回业务网站" title="新建业务网站" />
        <ErrorState
          error={initError ?? new Error("未能加载默认策略配置。")}
          onRetry={() => {
            void defaultsQuery.refetch();
            void accountsQuery.refetch();
          }}
        />
      </PageShell>
    );
  }

  return (
    <PageShell width="md" className="pb-10">
      <DetailPageHeader
        backTo="/sites"
        backLabel="返回业务网站"
        title="新建业务网站"
      />

      <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col border-t border-border/75 pt-4">
        <SettingsSectionRow
          title="基本信息"
          description="回调与回跳域名仅接受公网 HTTPS 域名（不含路径）。"
        >
          <FieldGroup>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="ns-name">网站名称 *</FieldLabel>
                <Input
                  id="ns-name"
                  maxLength={40}
                  value={name}
                  disabled={demoReadOnly || submitting}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：官网商店"
                  autoFocus
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="ns-cid">站点标识（可选）</FieldLabel>
                <Input
                  id="ns-cid"
                  value={clientId}
                  disabled={demoReadOnly || submitting}
                  onChange={(e) => setClientId(e.target.value)}
                  placeholder="留空自动生成，如 shop-main"
                  className="font-mono"
                />
                <FieldDescription>3–64 位字母、数字、.、_ 或 -。</FieldDescription>
              </Field>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="ns-notify-origin">回调通知域名（可选）</FieldLabel>
                <Input
                  id="ns-notify-origin"
                  type="url"
                  value={notificationOrigin}
                  disabled={demoReadOnly || submitting}
                  onChange={(e) => setNotificationOrigin(e.target.value)}
                  placeholder="https://shop.example.com"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="ns-return-origin">付款回跳域名（可选）</FieldLabel>
                <Input
                  id="ns-return-origin"
                  type="url"
                  value={returnOrigin}
                  disabled={demoReadOnly || submitting}
                  onChange={(e) => setReturnOrigin(e.target.value)}
                  placeholder="https://shop.example.com"
                />
              </Field>
            </div>

            <div className="divide-y divide-border/70 overflow-hidden rounded-lg border bg-card">
              <Field
                orientation="horizontal"
                className="items-center justify-between px-4 py-3"
              >
                <FieldLabel htmlFor="ns-accepting" className="text-[13.5px] font-medium">
                  创建后立即接收新订单
                </FieldLabel>
                <Switch
                  id="ns-accepting"
                  checked={accepting}
                  disabled={demoReadOnly || submitting}
                  onCheckedChange={(c) => setAccepting(Boolean(c))}
                />
              </Field>
              <Field
                orientation="horizontal"
                className="items-center justify-between px-4 py-3"
              >
                <FieldLabel htmlFor="ns-notify-on" className="text-[13.5px] font-medium">
                  启用异步回调通知
                </FieldLabel>
                <Switch
                  id="ns-notify-on"
                  checked={notificationsEnabled}
                  disabled={demoReadOnly || submitting}
                  onCheckedChange={(c) => setNotificationsEnabled(Boolean(c))}
                />
              </Field>
            </div>
            {notificationsEnabled && !notificationOrigin.trim() && (
              <p className="flex items-center gap-1.5 text-xs text-warning-foreground">
                <AlertCircleIcon className="size-3.5 shrink-0" aria-hidden="true" />
                已开启异步回调，建议同步填写上方“回调通知域名”，否则无法发送回调或导出对接清单。
              </p>
            )}
          </FieldGroup>
        </SettingsSectionRow>

        <SettingsSectionRow
          title="收款路由"
          description="选择接收该网站付款的支付宝账号与分配方式。"
        >
          <CollectionRoutingCard
            value={collection}
            accounts={accounts}
            disabled={demoReadOnly || submitting}
            onChange={setCollection}
          />
        </SettingsSectionRow>

        <SettingsSectionRow
          title="订单与回调策略"
          description="默认继承全局配置，按需展开覆盖。"
          className="border-b-0"
        >
          <Disclosure variant="bordered" label="自定义订单与回调策略">
            <div className="flex flex-col gap-5">
              <OrderPolicyCard
                value={policy.orders}
                disabled={demoReadOnly || submitting}
                onChange={(orders) => setPolicy({ ...policy, orders })}
              />
              <NotificationPolicyCard
                value={policy.notification_delivery}
                disabled={demoReadOnly || submitting}
                onChange={(notification_delivery) => setPolicy({ ...policy, notification_delivery })}
              />
            </div>
          </Disclosure>
        </SettingsSectionRow>

        {error && (
          <div className="pt-2">
            <ErrorState error={new Error(error)} title="无法创建网站" />
          </div>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-border/75 pt-5">
          <Button
            variant="outline"
            disabled={submitting}
            render={<Link to="/sites" />}
            nativeButton={false}
          >
            取消
          </Button>
          <Button type="submit" disabled={demoReadOnly || submitting || accounts.length === 0}>
            {submitting ? (
              <Spinner data-icon="inline-start" aria-hidden="true" />
            ) : (
              <PlusIcon data-icon="inline-start" aria-hidden="true" />
            )}
            创建网站
          </Button>
        </div>
      </form>
    </PageShell>
  );
}
