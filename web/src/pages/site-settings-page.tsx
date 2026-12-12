import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router";
import { Trash2Icon } from "lucide-react";
import {
  api,
  queryClient,
  result,
  type Site,
  type SiteConfiguration,
} from "@/api/client";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { SettingsSectionRow } from "@/components/detail-layout";
import { DirtyBar } from "@/components/dirty-bar";
import { ErrorState } from "@/components/error-state";
import { PageShell } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { useAuth } from "@/context/auth";
import { useDraftNavigation } from "@/context/drafts";
import { accountsKey, sitesKey, statusKey, workItemsSummaryKey } from "@/context/workspace";
import { normalizeSiteDisplay } from "@/features/checkout-studio/normalize-display";
import { CheckoutStudio } from "@/features/checkout-studio/checkout-studio";
import { SiteIntegrationPanel } from "@/features/sites/site-integration-panel";
import {
  CollectionRoutingCard,
  NotificationPolicyCard,
  OrderPolicyCard,
} from "@/features/sites/site-policy-fields";
import { siteBasePath } from "@/lib/scope";

type SettingsNavKey = "general" | "policy" | "integration";

const NAV_ITEMS: ReadonlyArray<{ value: SettingsNavKey; label: string }> = [
  { value: "general", label: "基本信息" },
  { value: "policy", label: "收款与策略" },
  { value: "integration", label: "接口接入" },
];

function isCheckoutStudioRoute(raw: string | undefined): boolean {
  return raw === "checkout" || raw === "display";
}

function parseNavSection(raw: string | undefined): SettingsNavKey {
  if (raw === "collection" || raw === "orders" || raw === "policy") return "policy";
  if (raw === "integration") return "integration";
  return "general";
}

function normalizeConfiguration(cfg: SiteConfiguration): SiteConfiguration {
  return {
    ...cfg,
    policy: {
      ...cfg.policy,
      display: normalizeSiteDisplay(cfg.policy.display),
    },
  };
}

/**
 * Clean inline-editable site settings & dedicated full-width Checkout Studio.
 * Uses a single horizontal pill tab bar across all viewports so narrow desktop panes
 * never suffer a 3-column crush.
 */
export function SiteSettingsPage() {
  const { clientId = "", section: rawSection } = useParams();
  const navigate = useNavigate();
  const { demoReadOnly } = useAuth();
  const { allowNextNavigation } = useDraftNavigation();
  const checkoutMode = isCheckoutStudioRoute(rawSection);
  const navKey = parseNavSection(rawSection);
  const notifyOriginRef = useRef<HTMLInputElement>(null);
  const settingsBase = `${siteBasePath(clientId)}/settings`;
  const allowSameSiteSettings = (nextPath: string) =>
    nextPath === settingsBase || nextPath.startsWith(`${settingsBase}/`);

  const siteQuery = useQuery({
    queryKey: ["site", clientId],
    enabled: Boolean(clientId),
    queryFn: ({ signal }) => result(api.getSite({ path: { clientId }, signal })),
  });

  const accountsQuery = useQuery({
    queryKey: accountsKey,
    enabled: !checkoutMode && navKey === "policy",
    queryFn: ({ signal }) => result(api.listAlipayAccounts({ signal })),
  });

  const site = siteQuery.data?.data ?? null;
  const [draft, setDraft] = useState<SiteConfiguration | null>(null);
  const [draftOwnerId, setDraftOwnerId] = useState<string | null>(null);
  const [baseSnapshot, setBaseSnapshot] = useState<string>("");
  const [baseRevision, setBaseRevision] = useState<number | null>(null);
  const lastClientIdRef = useRef<string | null>(null);
  const activeIdRef = useRef(clientId);
  activeIdRef.current = clientId;
  const isDirtyRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [checkoutInvalid, setCheckoutInvalid] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteRevision, setDeleteRevision] = useState<number | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Synchronously seed draft on mount / site switch so warm-cache visits never flash <Skeleton>.
  if (site && (!draft || draftOwnerId !== site.client_id)) {
    const normalized = normalizeConfiguration(site.configuration);
    setDraft(structuredClone(normalized));
    setDraftOwnerId(site.client_id);
    setBaseSnapshot(JSON.stringify(normalized));
    setBaseRevision(site.revision);
  }

  const isDirty = useMemo(() => {
    if (!draft || !baseSnapshot || draftOwnerId !== clientId) return false;
    return JSON.stringify(draft) !== baseSnapshot;
  }, [draft, baseSnapshot, draftOwnerId, clientId]);
  isDirtyRef.current = isDirty;

  const hasNonDisplayChanges = useMemo(() => {
    if (!isDirty || !draft || !site || !baseSnapshot || draftOwnerId !== site.client_id) return false;
    const base = JSON.parse(baseSnapshot) as SiteConfiguration;
    const { policy: draftPolicy, ...draftRest } = draft;
    const { policy: basePolicy, ...baseRest } = base;
    const { display: _dd, ...draftPolicyRest } = draftPolicy;
    const { display: _bd, ...basePolicyRest } = basePolicy;
    return (
      JSON.stringify({ ...draftRest, policy: draftPolicyRest }) !==
      JSON.stringify({ ...baseRest, policy: basePolicyRest })
    );
  }, [isDirty, draft, site, baseSnapshot, draftOwnerId]);

  useEffect(() => {
    setDeleteOpen(false);
    setDeleteRevision(null);
    setCheckoutInvalid(false);
  }, [clientId]);

  useEffect(() => {
    if (!site) return;
    const siteChanged = lastClientIdRef.current !== site.client_id;
    lastClientIdRef.current = site.client_id;
    const normalized = normalizeConfiguration(site.configuration);
    const snap = JSON.stringify(normalized);
    if (siteChanged || !isDirtyRef.current) {
      setDraft(structuredClone(normalized));
      setDraftOwnerId(site.client_id);
      setBaseSnapshot(snap);
      setBaseRevision(site.revision);
    }
  }, [site?.client_id, site?.revision]);

  const switchNav = (next: SettingsNavKey) => {
    const target =
      next === "general"
        ? `${siteBasePath(clientId)}/settings`
        : next === "policy"
          ? `${siteBasePath(clientId)}/settings/collection`
          : `${siteBasePath(clientId)}/settings/integration`;
    void navigate(target, { replace: true });
  };

  const invalidateSiteConsumers = (cid: string) =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: sitesKey }),
      queryClient.invalidateQueries({ queryKey: statusKey }),
      queryClient.invalidateQueries({ queryKey: ["sites-overview-page"] }),
      queryClient.invalidateQueries({ queryKey: ["site-overview"] }),
      queryClient.invalidateQueries({ queryKey: accountsKey }),
      queryClient.invalidateQueries({ queryKey: ["alipay-account"] }),
      queryClient.invalidateQueries({ queryKey: workItemsSummaryKey(null) }),
      queryClient.invalidateQueries({ queryKey: workItemsSummaryKey(cid) }),
      queryClient.invalidateQueries({ queryKey: ["audit-metadata"] }),
    ]);

  const applyUpdatedSite = (updated: Site) => {
    queryClient.setQueryData(["site", updated.client_id], { data: updated });
    if (activeIdRef.current === updated.client_id) {
      const normalized = normalizeConfiguration(updated.configuration);
      setDraft(structuredClone(normalized));
      setDraftOwnerId(updated.client_id);
      setBaseSnapshot(JSON.stringify(normalized));
      setBaseRevision(updated.revision);
    }
    void invalidateSiteConsumers(updated.client_id);
  };

  const applySiteMetaUpdated = (updated: Site, previousRevision?: number) => {
    queryClient.setQueryData(["site", updated.client_id], { data: updated });
    if (activeIdRef.current === updated.client_id) {
      if (!isDirtyRef.current) {
        const normalized = normalizeConfiguration(updated.configuration);
        setDraft(structuredClone(normalized));
        setDraftOwnerId(updated.client_id);
        setBaseSnapshot(JSON.stringify(normalized));
        setBaseRevision(updated.revision);
      } else if (previousRevision !== undefined && baseRevision === previousRevision) {
        setBaseRevision(updated.revision);
      }
    }
    void invalidateSiteConsumers(updated.client_id);
  };

  const { hasGeneralChanges, hasPolicyChanges } = useMemo(() => {
    if (!isDirty || !draft || !site || !baseSnapshot || draftOwnerId !== site.client_id) {
      return { hasGeneralChanges: false, hasPolicyChanges: false };
    }
    const base = JSON.parse(baseSnapshot) as SiteConfiguration;
    const generalChanged =
      draft.name !== base.name ||
      draft.accepting_orders !== base.accepting_orders ||
      draft.notifications_enabled !== base.notifications_enabled ||
      (draft.notification_origin ?? null) !== (base.notification_origin ?? null) ||
      (draft.return_origin ?? null) !== (base.return_origin ?? null);
    const policyChanged =
      JSON.stringify(draft.collection) !== JSON.stringify(base.collection) ||
      JSON.stringify(draft.policy.orders) !== JSON.stringify(base.policy.orders) ||
      JSON.stringify(draft.policy.notification_delivery) !==
        JSON.stringify(base.policy.notification_delivery);
    return { hasGeneralChanges: generalChanged, hasPolicyChanges: policyChanged };
  }, [isDirty, draft, site, baseSnapshot, draftOwnerId]);

  const missingNotifyOrigin = draft?.notifications_enabled && !draft.notification_origin?.trim();
  const handleSave = async () => {
    if (!site || !draft) return;
    if (checkoutMode && checkoutInvalid) {
      toast.add({
        title: "存在未通过校验的自定义样式或色值，请先修正后再保存",
        type: "warning",
      });
      return;
    }
    const trimmedName = draft.name.trim();
    if (!trimmedName) {
      toast.add({ title: "请填写网站名称", type: "warning" });
      return;
    }
    if ((draft.collection?.accounts.length ?? 0) === 0) {
      toast.add({ title: "请至少选择一个收款账号", type: "warning" });
      return;
    }
    if (missingNotifyOrigin) {
      toast.add({ title: "请在「基本信息」填写回调通知域名或关闭通知", type: "warning" });
      notifyOriginRef.current?.focus();
      return;
    }
    if (
      draft.policy.notification_delivery.retry_maximum_seconds <
      draft.policy.notification_delivery.retry_base_seconds
    ) {
      toast.add({ title: "最大重试间隔不能小于初始重试间隔", type: "warning" });
      return;
    }
    const payload: SiteConfiguration = {
      ...draft,
      name: trimmedName,
      notification_origin: draft.notification_origin?.trim() || null,
      return_origin: draft.return_origin?.trim() || null,
    };
    setSaving(true);
    try {
      const res = await result(
        api.updateSite({
          path: { clientId: site.client_id },
          body: { revision: baseRevision ?? site.revision, configuration: payload },
        }),
      );
      applyUpdatedSite(res.data);
      toast.add({ title: "站点设置已保存", type: "success" });
    } catch (err) {
      toast.add({
        title: "保存失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleReset = () => {
    if (!site) return;
    const normalized = normalizeConfiguration(site.configuration);
    setDraft(structuredClone(normalized));
    setDraftOwnerId(site.client_id);
    setBaseSnapshot(JSON.stringify(normalized));
    setBaseRevision(site.revision);
    setCheckoutInvalid(false);
  };

  const handleDelete = async () => {
    if (!site) return;
    setDeleting(true);
    try {
      await result(
        api.deleteSite({
          path: { clientId: site.client_id },
          body: { revision: deleteRevision ?? baseRevision ?? site.revision },
        }),
      );
      const deletedId = site.client_id;
      const deletedName = site.configuration.name;
      toast.add({ title: `已删除网站「${deletedName}」`, type: "success" });
      allowNextNavigation();
      void navigate("/sites", { replace: true });
      queryClient.removeQueries({ queryKey: ["site", deletedId] });
      void invalidateSiteConsumers(deletedId);
    } catch (err) {
      toast.add({
        title: "删除失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setDeleting(false);
    }
  };

  if (siteQuery.isPending) {
    return (
      <PageShell width={checkoutMode ? "xl" : "md"}>
        <Skeleton className="h-9 w-48" />
        <Skeleton className="h-72 w-full rounded-xl" />
      </PageShell>
    );
  }

  if (siteQuery.error || !site) {
    return (
      <PageShell width="md">
        <ErrorState error={siteQuery.error} onRetry={() => void siteQuery.refetch()} />
      </PageShell>
    );
  }

  if (!draft || draftOwnerId !== site.client_id) {
    return (
      <PageShell width={checkoutMode ? "xl" : "md"}>
        <Skeleton className="h-9 w-48" />
        <Skeleton className="h-72 w-full rounded-xl" />
      </PageShell>
    );
  }

  const formDisabled = demoReadOnly || saving;

  // Dedicated full-width Checkout Studio (SiteHeader carries the single h1)
  if (checkoutMode) {
    return (
      <PageShell width="flush">
        <CheckoutStudio
          key={site.client_id}
          siteId={site.client_id}
          value={draft.policy.display}
          disabled={formDisabled}
          dirty={isDirty && !demoReadOnly}
          saving={saving}
          onChange={(display) =>
            setDraft({ ...draft, policy: { ...draft.policy, display } })
          }
          onValidationChange={setCheckoutInvalid}
          onSave={() => void handleSave()}
          onReset={handleReset}
        />
        <DirtyBar
          headless
          dirty={(isDirty || checkoutInvalid) && !demoReadOnly}
          saving={saving}
          disabled={checkoutInvalid}
          allowPathname={allowSameSiteSettings}
          message={
            hasNonDisplayChanges
              ? "收银台外观及其他站点配置有未保存的更改"
              : "收银台外观有未保存的更改"
          }
          onSave={() => void handleSave()}
          onBlockedSave={() =>
            toast.add({
              title: "存在未通过校验的自定义样式或色值，请先修正后再保存",
              type: "warning",
            })
          }
          onReset={handleReset}
        />
      </PageShell>
    );
  }

  return (
    <PageShell width="md">
      {/* Unified horizontal pill tabs across desktop & mobile (no duplicate h1, no 3-col crush) */}
      <Tabs
        value={navKey}
        onValueChange={(v) => {
          if (v === "general" || v === "policy" || v === "integration") {
            switchNav(v);
          }
        }}
        className="max-w-full min-w-0"
      >
        <TabsList className="admin-scroll-fade flex-nowrap overflow-x-auto">
          {NAV_ITEMS.map((item) => {
            const tabDirty =
              (item.value === "general" && hasGeneralChanges) ||
              (item.value === "policy" && hasPolicyChanges);
            return (
              <TabsTrigger
                key={item.value}
                value={item.value}
                className="relative shrink-0"
              >
                {item.label}
                {tabDirty && (
                  <>
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute top-1 right-1 size-1.5 rounded-full bg-warning-foreground"
                    />
                    <span className="sr-only">（有未保存更改）</span>
                  </>
                )}
              </TabsTrigger>
            );
          })}
        </TabsList>
      </Tabs>

      <div className="min-w-0">
          {navKey === "general" && (
            <div className="flex flex-col">
              <SettingsSectionRow
                title="网站概况"
                description="用于控制台展示与收银台默认抬头。"
              >
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="ss-name">网站名称</FieldLabel>
                    <Input
                      id="ss-name"
                      maxLength={40}
                      value={draft.name}
                      disabled={formDisabled}
                      className="max-w-md"
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    />
                  </Field>
                  <div className="divide-y divide-border/70 overflow-hidden rounded-lg border bg-card">
                    <Field
                      orientation="horizontal"
                      className="items-center justify-between gap-4 px-4 py-3.5"
                    >
                      <div className="flex flex-col gap-0.5">
                        <FieldLabel htmlFor="ss-accepting" className="text-[13.5px] font-medium">
                          接收新订单
                        </FieldLabel>
                        <span className="text-xs text-muted-foreground">
                          暂停后不再创建新收银台，不影响已有订单自动查账
                        </span>
                      </div>
                      <Switch
                        id="ss-accepting"
                        checked={draft.accepting_orders}
                        disabled={formDisabled}
                        onCheckedChange={(c) =>
                          setDraft({ ...draft, accepting_orders: Boolean(c) })
                        }
                      />
                    </Field>
                    <Field
                      orientation="horizontal"
                      className="items-center justify-between gap-4 px-4 py-3.5"
                    >
                      <div className="flex flex-col gap-0.5">
                        <FieldLabel htmlFor="ss-notify" className="text-[13.5px] font-medium">
                          启用回调通知
                        </FieldLabel>
                        <span className="text-xs text-muted-foreground">
                          向下单时指定的地址推送收款通知。原生接口还会通知收款争议。
                        </span>
                      </div>
                      <Switch
                        id="ss-notify"
                        checked={draft.notifications_enabled}
                        disabled={formDisabled}
                        onCheckedChange={(c) =>
                          setDraft({ ...draft, notifications_enabled: Boolean(c) })
                        }
                      />
                    </Field>
                  </div>
                </FieldGroup>
              </SettingsSectionRow>

              <SettingsSectionRow
                title="安全域名"
                description="仅允许公网 HTTPS 域名（不含路径），防止回调被恶意重定向。"
              >
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field data-invalid={missingNotifyOrigin || undefined}>
                    <FieldLabel htmlFor="ss-notify-origin">回调通知域名</FieldLabel>
                    <Input
                      id="ss-notify-origin"
                      ref={notifyOriginRef}
                      aria-invalid={missingNotifyOrigin || undefined}
                      required={draft.notifications_enabled}
                      type="url"
                      value={draft.notification_origin ?? ""}
                      disabled={formDisabled}
                      placeholder="https://shop.example.com"
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          notification_origin: e.target.value || null,
                        })
                      }
                      onBlur={(e) =>
                        setDraft({
                          ...draft,
                          notification_origin: e.target.value.trim() || null,
                        })
                      }
                    />
                    {missingNotifyOrigin && <FieldError>开启通知须填写回调通知域名。</FieldError>}
                    {!draft.notifications_enabled && (
                      <FieldDescription>关闭回调通知时不会发送请求。</FieldDescription>
                    )}
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="ss-return-origin">付款回跳域名</FieldLabel>
                    <Input
                      id="ss-return-origin"
                      type="url"
                      value={draft.return_origin ?? ""}
                      disabled={formDisabled}
                      placeholder="https://shop.example.com"
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          return_origin: e.target.value || null,
                        })
                      }
                      onBlur={(e) =>
                        setDraft({
                          ...draft,
                          return_origin: e.target.value.trim() || null,
                        })
                      }
                    />
                    <FieldDescription>限制支付完成后允许跳回的域名。</FieldDescription>
                  </Field>
                </div>
              </SettingsSectionRow>

              {!demoReadOnly && (
                <SettingsSectionRow
                  title={<span className="text-danger-foreground">危险操作</span>}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger-foreground/25 bg-danger/10 px-4 py-3.5">
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-[13.5px] font-medium text-foreground">删除此业务网站</span>
                      <span className="text-xs text-muted-foreground">
                        操作不可撤销，API 密钥与易支付 PID 将立即失效；历史订单与审计日志仍保留。
                      </span>
                    </div>
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      onClick={() => {
                        setDeleteRevision(baseRevision ?? site.revision);
                        setDeleteOpen(true);
                      }}
                    >
                      <Trash2Icon data-icon="inline-start" aria-hidden="true" />
                      删除此网站
                    </Button>
                  </div>
                </SettingsSectionRow>
              )}
            </div>
          )}

          {navKey === "policy" && (
            <div className="flex flex-col">
              <SettingsSectionRow
                title="收款账号路由"
                description="选择接收该网站付款的支付宝账号与分配策略。"
              >
                {accountsQuery.error ? (
                  <ErrorState
                    error={accountsQuery.error}
                    onRetry={() => void accountsQuery.refetch()}
                  />
                ) : accountsQuery.isPending ? (
                  <Skeleton className="h-28 w-full rounded-lg" />
                ) : (
                  <CollectionRoutingCard
                    value={draft.collection ?? { mode: "FIXED", accounts: [] }}
                    accounts={accountsQuery.data?.data ?? []}
                    disabled={formDisabled}
                    onChange={(collection) => setDraft({ ...draft, collection })}
                  />
                )}
              </SettingsSectionRow>

              <SettingsSectionRow
                title="订单与回调策略"
                description="控制二维码有效期、同额复用冷却、微调偏移与回调重试策略。"
              >
                <div className="flex flex-col gap-5">
                  <OrderPolicyCard
                    value={draft.policy.orders}
                    disabled={formDisabled}
                    onChange={(orders) =>
                      setDraft({ ...draft, policy: { ...draft.policy, orders } })
                    }
                  />
                  <NotificationPolicyCard
                    value={draft.policy.notification_delivery}
                    disabled={formDisabled}
                    onChange={(notification_delivery) =>
                      setDraft({
                        ...draft,
                        policy: { ...draft.policy, notification_delivery },
                      })
                    }
                  />
                </div>
              </SettingsSectionRow>
            </div>
          )}

          {navKey === "integration" && (
            <SiteIntegrationPanel
              key={site.client_id}
              site={site}
              onSiteUpdated={applySiteMetaUpdated}
            />
          )}
      </div>

      <DirtyBar
        dirty={isDirty && !demoReadOnly}
        saving={saving}
        allowPathname={allowSameSiteSettings}
        message="站点配置有未保存的更改"
        onSave={() => void handleSave()}
        onReset={handleReset}
      />

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={(open) => {
          setDeleteOpen(open);
          if (!open) setDeleteRevision(null);
        }}
        title={`删除网站「${site.configuration.name}」`}
        description="删除后该网站的 API 密钥与易支付 PID 将立即失效，无法再发起新订单。"
        confirmLabel="确认删除"
        destructive
        pending={deleting}
        onConfirm={handleDelete}
      />
    </PageShell>
  );
}
