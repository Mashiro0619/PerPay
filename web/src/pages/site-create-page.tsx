import { validatePublicHttpsOrigin } from "../../../src/shared/webhook-origin";
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router";
import { PlusIcon } from "lucide-react";
import {
  api,
  ApiError,
  queryClient,
  result,
  type SiteCollection,
  type SitePolicy,
} from "@/api/client";
import { SettingsSectionRow } from "@/components/detail-layout";
import { Disclosure } from "@/components/disclosure";
import { ErrorState } from "@/components/error-state";
import { PageShell } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useAuth } from "@/context/auth";
import { useDraftNavigation, useRegisterDraft } from "@/context/drafts";
import { accountsKey, sitesKey, statusKey } from "@/context/workspace";
import { boundAccounts, canCollect } from "@/lib/site-collection";
import { normalizeSiteDisplay } from "@/features/checkout-studio/normalize-display";
import {
  CollectionRoutingCard,
  NotificationPolicyCard,
  OrderPolicyCard,
} from "@/features/sites/site-policy-fields";
import { useOperationKey } from "@/lib/idempotency";
import { siteBasePath } from "@/lib/scope";

const SITE_CLIENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/;

function isAccessLostError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}

function validateClientId(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (value.length < 3 || value.length > 64) {
    return "站点标识长度须为 3–64 位。";
  }
  if (!/^[A-Za-z0-9]/.test(value)) {
    return "须以英文字母或数字开头。";
  }
  if (!SITE_CLIENT_ID_RE.test(value)) {
    return "只能包含英文字母、数字、点、下划线和连字符。";
  }
  return null;
}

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
  const [notificationOrigin, setNotificationOrigin] = useState("");
  const [returnOrigin, setReturnOrigin] = useState("");
  const [collection, setCollection] = useState<SiteCollection>({ mode: "FIXED", accounts: [] });
  const [policy, setPolicy] = useState<SitePolicy | null>(() =>
    defaultsQuery.data?.data.policy ? structuredClone(defaultsQuery.data.data.policy) : null,
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState({
    name: false,
    clientId: false,
    notificationOrigin: false,
    returnOrigin: false,
  });
  const initializedAccountsRef = useRef(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const clientIdRef = useRef<HTMLInputElement>(null);
  const notifyOriginRef = useRef<HTMLInputElement>(null);
  const returnOriginRef = useRef<HTMLInputElement>(null);

  const accessLost =
    isAccessLostError(defaultsQuery.error) || isAccessLostError(accountsQuery.error);

  // Synchronously seed default policy when query resolves so we never flash <ErrorState> for 1 frame.
  if (!accessLost && defaultsQuery.data?.data.policy && !policy) {
    setPolicy(structuredClone(defaultsQuery.data.data.policy));
  }

  useEffect(() => {
    if (initializedAccountsRef.current || accessLost) return;
    const list = accountsQuery.data?.data ?? [];
    if (list.length > 0) {
      initializedAccountsRef.current = true;
      const preferred = list.find(canCollect) ?? list[0]!;
      setCollection({ mode: "FIXED", accounts: [{ account_id: preferred.id, weight: 1 }] });
    }
  }, [accountsQuery.data, accessLost]);

  const accounts = accessLost ? [] : (accountsQuery.data?.data ?? []);
  const nameError = touched.name && !name.trim() ? "请填写网站名称。" : null;
  const clientIdError = touched.clientId ? validateClientId(clientId) : null;
  const notifyOriginError = touched.notificationOrigin
    ? validatePublicHttpsOrigin(notificationOrigin)
    : null;
  const returnOriginError = touched.returnOrigin
    ? validatePublicHttpsOrigin(returnOrigin)
    : null;
  const hasUnsavedDraft =
    !submitting &&
    Boolean(
      name.trim() ||
        clientId.trim() ||
        notificationOrigin.trim() ||
        returnOrigin.trim() ||
        !accepting,
    );
  useRegisterDraft(!accessLost && hasUnsavedDraft, {
    message: "网站尚未保存，确定离开？",
  });

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!policy) return;
    setError(null);

    const trimmedName = name.trim();
    const nextClientIdError = validateClientId(clientId);
    const nextNotifyOriginError = validatePublicHttpsOrigin(notificationOrigin);
    const nextReturnOriginError = validatePublicHttpsOrigin(returnOrigin);
    if (!trimmedName || nextClientIdError || nextNotifyOriginError || nextReturnOriginError) {
      setTouched({
        name: true,
        clientId: true,
        notificationOrigin: true,
        returnOrigin: true,
      });
      if (!trimmedName) {
        nameRef.current?.focus();
      } else if (nextClientIdError) {
        clientIdRef.current?.focus();
      } else if (nextNotifyOriginError) {
        notifyOriginRef.current?.focus();
      } else {
        returnOriginRef.current?.focus();
      }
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
        notifications_enabled: false,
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
  if (accessLost || !policy || !accountsQuery.data) {
    return (
      <PageShell width="md">
        <ErrorState
          error={initError ?? new Error("无法加载默认设置。")}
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
      {initError && (
        <ErrorState
          title="刷新失败"
          error={initError}
          onRetry={() => {
            void defaultsQuery.refetch();
            void accountsQuery.refetch();
          }}
        />
      )}
      <form onSubmit={(e) => void handleSubmit(e)} noValidate className="flex flex-col">
        <SettingsSectionRow
          title="基本信息"
          description="回调和回跳只填公网 HTTPS 域名，不带路径。"
        >
          <FieldGroup>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field data-invalid={Boolean(nameError) || undefined}>
                <FieldLabel htmlFor="ns-name">网站名称 *</FieldLabel>
                <Input
                  id="ns-name"
                  ref={nameRef}
                  maxLength={40}
                  value={name}
                  disabled={demoReadOnly || submitting}
                  aria-invalid={Boolean(nameError) || undefined}
                  aria-describedby={nameError ? "ns-name-error" : undefined}
                  onChange={(e) => setName(e.target.value)}
                  onBlur={() => {
                    if (name.length > 0) setTouched((prev) => ({ ...prev, name: true }));
                  }}
                  placeholder="例如：官网商店"
                  autoFocus
                />
                {nameError && <FieldError id="ns-name-error">{nameError}</FieldError>}
              </Field>
              <Field data-invalid={Boolean(clientIdError) || undefined}>
                <FieldLabel htmlFor="ns-cid">站点标识（可选）</FieldLabel>
                <Input
                  id="ns-cid"
                  ref={clientIdRef}
                  value={clientId}
                  disabled={demoReadOnly || submitting}
                  aria-invalid={Boolean(clientIdError) || undefined}
                  aria-describedby={clientIdError ? "ns-cid-desc ns-cid-error" : "ns-cid-desc"}
                  onChange={(e) => setClientId(e.target.value)}
                  onBlur={() => setTouched((prev) => ({ ...prev, clientId: true }))}
                  placeholder="留空自动生成，如 shop-main"
                  className="font-mono"
                />
                <FieldDescription id="ns-cid-desc">
                  3–64 位，以英文字母或数字开头，可含点、下划线和连字符。
                </FieldDescription>
                {clientIdError && <FieldError id="ns-cid-error">{clientIdError}</FieldError>}
              </Field>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field data-invalid={Boolean(notifyOriginError) || undefined}>
                <FieldLabel htmlFor="ns-notify-origin">回调通知域名（可选）</FieldLabel>
                <Input
                  id="ns-notify-origin"
                  ref={notifyOriginRef}
                  type="url"
                  value={notificationOrigin}
                  disabled={demoReadOnly || submitting}
                  aria-invalid={Boolean(notifyOriginError) || undefined}
                  aria-describedby={notifyOriginError ? "ns-notify-origin-error" : undefined}
                  onChange={(e) => setNotificationOrigin(e.target.value)}
                  onBlur={() => setTouched((prev) => ({ ...prev, notificationOrigin: true }))}
                  placeholder="https://shop.example.com"
                />
                {notifyOriginError && (
                  <FieldError id="ns-notify-origin-error">{notifyOriginError}</FieldError>
                )}
              </Field>
              <Field data-invalid={Boolean(returnOriginError) || undefined}>
                <FieldLabel htmlFor="ns-return-origin">付款回跳域名（可选）</FieldLabel>
                <Input
                  id="ns-return-origin"
                  ref={returnOriginRef}
                  type="url"
                  value={returnOrigin}
                  disabled={demoReadOnly || submitting}
                  aria-invalid={Boolean(returnOriginError) || undefined}
                  aria-describedby={returnOriginError ? "ns-return-origin-error" : undefined}
                  onChange={(e) => setReturnOrigin(e.target.value)}
                  onBlur={() => setTouched((prev) => ({ ...prev, returnOrigin: true }))}
                  placeholder="https://shop.example.com"
                />
                {returnOriginError && (
                  <FieldError id="ns-return-origin-error">{returnOriginError}</FieldError>
                )}
              </Field>
            </div>

            <FieldDescription>
              回调默认关闭。建站后先在「接口接入」配置密钥，再到「基本信息」开启通知。
            </FieldDescription>
            <Field orientation="horizontal" className="items-center justify-between rounded-lg border px-4 py-3">
              <FieldLabel htmlFor="ns-accepting" className="text-[13.5px] font-medium">
                创建后立即接单
              </FieldLabel>
              <Switch
                id="ns-accepting"
                checked={accepting}
                disabled={demoReadOnly || submitting}
                onCheckedChange={(c) => setAccepting(Boolean(c))}
              />
            </Field>
          </FieldGroup>
        </SettingsSectionRow>

        <SettingsSectionRow title="收款账号">
          <CollectionRoutingCard
            value={collection}
            accounts={accounts}
            disabled={demoReadOnly || submitting}
            onChange={setCollection}
          />
          {accepting && collection.accounts.length > 0 && !boundAccounts(collection, accounts).some(canCollect) && (
            <FieldDescription>可以先建站。收款账号配置并启用后，网站才能接单。</FieldDescription>
          )}
        </SettingsSectionRow>

        <SettingsSectionRow
          title="订单与回调策略"
          description="新网站沿用系统默认值。"
          className="border-b-0"
        >
          <Disclosure variant="bordered" label="自定义设置">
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
