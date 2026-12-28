import { validatePublicHttpsOrigin } from "../../../src/shared/webhook-origin";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router";
import { PlusIcon } from "lucide-react";
import {
  api,
  isAccessLostError,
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

function changed(current: unknown, initial: unknown) {
  return current !== initial && JSON.stringify(current) !== JSON.stringify(initial);
}

const INITIAL_TEXT = { name: "", clientId: "", notificationOrigin: "", returnOrigin: "" };
type TextField = keyof typeof INITIAL_TEXT;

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

  const [fields, setFields] = useState(INITIAL_TEXT);
  const [touched, setTouched] = useState<Partial<Record<TextField, boolean>> | "all">({});
  const [accepting, setAccepting] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [basePolicy, setBasePolicy] = useState<SitePolicy>();
  const [baseCollection, setBaseCollection] = useState<SiteCollection>({ mode: "FIXED", accounts: [] });
  const [routing, setRouting] = useState<SiteCollection>();
  const [custom, setCustom] = useState<SitePolicy>();

  const accessLost = isAccessLostError(defaultsQuery.error) || isAccessLostError(accountsQuery.error);
  const accounts = accessLost ? [] : (accountsQuery.data?.data ?? []);
  const disabled = demoReadOnly || submitting;

  // The two queries can finish in either order. Keep their first usable defaults across refreshes.
  if (!accessLost && !basePolicy && defaultsQuery.data?.data.policy) {
    setBasePolicy(structuredClone(defaultsQuery.data.data.policy));
  }
  if (!baseCollection.accounts.length && accounts.length) {
    const preferred = accounts.find(canCollect) ?? accounts[0]!;
    setBaseCollection({ mode: "FIXED", accounts: [{ account_id: preferred.id, weight: 1 }] });
  }

  const collection = routing ?? baseCollection;
  const policy = custom ?? basePolicy;
  const dirty =
    !accepting ||
    Object.values(fields).some((text) => text.trim()) ||
    changed(collection, baseCollection) ||
    changed(policy?.orders, basePolicy?.orders) ||
    changed(policy?.notification_delivery, basePolicy?.notification_delivery);
  useRegisterDraft(!accessLost && !submitting && dirty, {
    message: "网站尚未保存，确定离开？",
    saving: submitting,
  });

  const { name, clientId, notificationOrigin, returnOrigin } = fields;
  const trimmedName = name.trim();
  const inputs = [
    {
      key: "name", id: "ns-name", label: "网站名称 *",
      error: trimmedName ? null : "请填写网站名称。",
      props: { autoFocus: true, maxLength: 40, placeholder: "例如：官网商店" },
    },
    {
      key: "clientId", id: "ns-cid", label: "站点标识（可选）",
      error: validateClientId(clientId),
      props: { placeholder: "留空自动生成，如 shop-main", className: "font-mono" },
    },
    {
      key: "notificationOrigin", id: "ns-notify-origin", label: "回调通知域名（可选）",
      error: validatePublicHttpsOrigin(notificationOrigin),
      props: { type: "url", placeholder: "https://shop.example.com" },
    },
    {
      key: "returnOrigin", id: "ns-return-origin", label: "付款回跳域名（可选）",
      error: validatePublicHttpsOrigin(returnOrigin),
      props: { type: "url", placeholder: "https://shop.example.com" },
    },
  ] as const;

  function renderField({ key, id, label, error, props }: (typeof inputs)[number]) {
    const invalid = Boolean(error && (touched === "all" || touched[key])) || undefined;
    const description = key === "clientId" ? `${id}-desc` : undefined;
    const describedBy = [description, invalid && `${id}-error`].filter(Boolean).join(" ") || undefined;
    return (
      <Field key={key} data-invalid={invalid}>
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <Input
          {...props}
          id={id}
          value={fields[key]}
          disabled={disabled}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          onChange={(event) => setFields({ ...fields, [key]: event.target.value })}
          onBlur={() => {
            if (touched !== "all" && !touched[key] && (key !== "name" || fields.name)) {
              setTouched({ ...touched, [key]: true });
            }
          }}
        />
        {description && (
          <FieldDescription id={description}>
            3–64 位，以英文字母或数字开头，可含点、下划线和连字符。
          </FieldDescription>
        )}
        {invalid && <FieldError id={`${id}-error`}>{error}</FieldError>}
      </Field>
    );
  }

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!policy || disabled || accessLost) return;
    setError(null);
    const form = event.currentTarget;
    const invalid = inputs.find((field) => field.error);
    if (invalid) {
      setTouched("all");
      const input = form.elements.namedItem(invalid.id);
      if (input instanceof HTMLInputElement) input.focus();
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
      await Promise.all(
        [sitesKey, statusKey, ["sites-overview-page"], ["site-overview"], accountsKey, ["audit-metadata"]]
          .map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      );
      // The list still needs refreshing if the user left, but this form no longer owns navigation.
      if (!form.isConnected) return;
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

  function retry() {
    void defaultsQuery.refetch();
    void accountsQuery.refetch();
  }

  if (accessLost || !policy || !accountsQuery.data) {
    return (
      <PageShell width="md">
        <ErrorState error={initError ?? new Error("无法加载默认设置。")} onRetry={retry} />
      </PageShell>
    );
  }

  return (
    <PageShell width="md" className="pb-10">
      {initError && <ErrorState title="刷新失败" error={initError} onRetry={retry} />}
      <form onSubmit={(e) => void handleSubmit(e)} noValidate className="flex flex-col">
        <SettingsSectionRow
          title="基本信息"
          description="回调和回跳只填公网 HTTPS 域名，不带路径。"
        >
          <FieldGroup>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {inputs.slice(0, 2).map(renderField)}
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {inputs.slice(2).map(renderField)}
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
                disabled={disabled}
                onCheckedChange={(c) => setAccepting(Boolean(c))}
              />
            </Field>
          </FieldGroup>
        </SettingsSectionRow>

        <SettingsSectionRow title="收款账号">
          <CollectionRoutingCard
            value={collection}
            accounts={accounts}
            disabled={disabled}
            onChange={setRouting}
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
                disabled={disabled}
                onChange={(orders) => setCustom({ ...policy, orders })}
              />
              <NotificationPolicyCard
                value={policy.notification_delivery}
                disabled={disabled}
                onChange={(notification_delivery) => setCustom({ ...policy, notification_delivery })}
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
          <Button type="submit" disabled={disabled || accounts.length === 0}>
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
