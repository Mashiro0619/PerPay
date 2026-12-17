import { validatePublicHttpsOrigin } from "../../../src/shared/webhook-origin";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router";
import { Trash2Icon } from "lucide-react";
import {
  api,
  ApiError,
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
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { useAuth } from "@/context/auth";
import { useDraftNavigation } from "@/context/drafts";
import { accountsKey, sitesKey, statusKey, workItemsSummaryKey } from "@/context/workspace";
import { normalizeSiteDisplay } from "@/features/checkout-studio/normalize-display";
import { StudioWorkspace } from "@/features/checkout-studio/studio-workspace";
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

function isAccessLostError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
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
  const [focusField, setFocusField] = useState<"name" | "notification_origin" | "return_origin" | "collection" | "retry" | null>(null);
  const [retryReveal, setRetryReveal] = useState(0);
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

  const siteAccessLost = isAccessLostError(siteQuery.error);
  const rawSite = siteAccessLost ? null : (siteQuery.data?.data ?? null);
  const site = rawSite && rawSite.client_id === clientId ? rawSite : null;
  const accountsAccessLost = isAccessLostError(accountsQuery.error);
  const accounts = accountsAccessLost ? undefined : accountsQuery.data?.data;
  const [draft, setDraft] = useState<SiteConfiguration | null>(null);
  const [draftOwnerId, setDraftOwnerId] = useState<string | null>(null);
  const [baseSnapshot, setBaseSnapshot] = useState<string>("");
  const [baseRevision, setBaseRevision] = useState<number | null>(null);
  const lastClientIdRef = useRef<string | null>(null);
  const activeIdRef = useRef(clientId);
  activeIdRef.current = clientId;
  const isDirtyRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<
    Partial<Record<"name" | "notification_origin" | "return_origin", string>>
  >({});
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteRevision, setDeleteRevision] = useState<number | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Drop stale drafts immediately on site switch or lost access; seed warm cache without flashing <Skeleton>.
  if (
    (!site || siteAccessLost) &&
    draftOwnerId !== null &&
    (siteAccessLost || draftOwnerId !== clientId)
  ) {
    setDraft(null);
    setDraftOwnerId(null);
    setBaseSnapshot("");
    setBaseRevision(null);
  } else if (site && (!draft || draftOwnerId !== site.client_id)) {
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
    setFieldErrors({});
    setFocusField(null);
    setRetryReveal(0);
  }, [clientId]);

  useEffect(() => {
    if (!site) {
      lastClientIdRef.current = null;
      return;
    }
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

  const revealField = (field: NonNullable<typeof focusField>) => {
    const section = field === "collection" || field === "retry" ? "policy" : "general";
    if (field === "retry") setRetryReveal((version) => version + 1);
    setFocusField(field);
    if (navKey !== section) switchNav(section);
  };

  useEffect(() => {
    if (!focusField || saving) return;
    const id = {
      name: "ss-name", notification_origin: "ss-notify-origin", return_origin: "ss-return-origin",
      collection: "ss-collection", retry: "np-max",
    }[focusField];
    const target = document.getElementById(id);
    if (!target) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: "center" });
    setFocusField(null);
  }, [navKey, focusField, saving, retryReveal]);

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
      setDraft((current) => checkoutMode && current
        ? { ...current, policy: { ...current.policy, display: normalized.policy.display } }
        : structuredClone(normalized));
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
  const notifyOriginFormatError = validatePublicHttpsOrigin(draft?.notification_origin);
  const returnOriginFormatError = validatePublicHttpsOrigin(draft?.return_origin);
  const nameFieldError = fieldErrors.name ?? null;
  const notifyOriginError = missingNotifyOrigin
    ? "开启通知须填写回调通知域名。"
    : (notifyOriginFormatError ?? fieldErrors.notification_origin ?? null);
  const returnOriginError = returnOriginFormatError ?? fieldErrors.return_origin ?? null;
  const clearFieldError = (key: keyof typeof fieldErrors) => {
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const handleSave = async () => {
    if (!site || !draft) return;
    const trimmedName = draft.name.trim();
    if (!trimmedName) {
      setFieldErrors((prev) => ({ ...prev, name: "请填写网站名称。" }));
      revealField("name");
      return;
    }
    if ((draft.collection?.accounts.length ?? 0) === 0) {
      toast.add({ title: "请至少选择一个收款账号", type: "warning" });
      revealField("collection");
      return;
    }
    if (missingNotifyOrigin || notifyOriginFormatError) {
      revealField("notification_origin");
      return;
    }
    if (returnOriginFormatError) {
      revealField("return_origin");
      return;
    }
    if (
      draft.policy.notification_delivery.retry_maximum_seconds <
      draft.policy.notification_delivery.retry_base_seconds
    ) {
      revealField("retry");
      return;
    }
    setFieldErrors({});
    const payload: SiteConfiguration = {
      ...draft,
      name: trimmedName,
      notification_origin: draft.notification_origin?.trim() || null,
      return_origin: draft.return_origin?.trim() || null,
    };
    await saveConfiguration(payload);
  };

  const saveConfiguration = async (payload: SiteConfiguration) => {
    if (!site || saving) return false;
    setSaving(true);
    try {
      const res = await result(
        api.updateSite({
          path: { clientId: site.client_id },
          body: { revision: baseRevision ?? site.revision, configuration: payload },
        }),
      );
      setFieldErrors({});
      applyUpdatedSite(res.data);
      toast.add({ title: checkoutMode ? "收银台外观已保存" : "网站设置已保存", type: "success" });
      return true;
    } catch (err) {
      if (err instanceof ApiError) {
        const mapped: typeof fieldErrors = {};
        const nameErr = err.fields["configuration.name"] ?? err.fields.name;
        const notifyErr =
          err.fields["configuration.notification_origin"] ?? err.fields.notification_origin;
        const returnErr = err.fields["configuration.return_origin"] ?? err.fields.return_origin;
        if (nameErr) mapped.name = nameErr;
        if (notifyErr) mapped.notification_origin = notifyErr;
        if (returnErr) mapped.return_origin = returnErr;
        if (Object.keys(mapped).length > 0) {
          setFieldErrors(mapped);
          if (!checkoutMode) revealField(nameErr ? "name" : notifyErr ? "notification_origin" : "return_origin");
        }
      }
      toast.add({
        title: "保存失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
      return false;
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
    setFieldErrors({});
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

  if (!site) {
    return (
      <PageShell width="md">
        {checkoutMode && (
          <Button variant="ghost" className="self-start" onClick={() => void navigate(settingsBase, { replace: true })}>
            返回网站设置
          </Button>
        )}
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

  if (checkoutMode) {
    // Build the write from the saved version. Other settings may have a separate draft.
    const base = JSON.parse(baseSnapshot) as SiteConfiguration;
    const display = draft.policy.display;
    const updateDisplay = (next: SiteConfiguration["policy"]["display"]) =>
      setDraft({ ...draft, policy: { ...draft.policy, display: next } });

    return (
      <StudioWorkspace
        key={site.client_id}
        siteId={site.client_id}
        title={site.configuration.name}
        backTo={settingsBase}
        orderPolicy={draft.policy.orders}
        value={display}
        dirty={JSON.stringify(display) !== JSON.stringify(base.policy.display)}
        otherDirty={hasNonDisplayChanges}
        withinSettings={allowSameSiteSettings}
        disabled={formDisabled}
        saving={saving}
        onChange={updateDisplay}
        onReset={() => updateDisplay(base.policy.display)}
        onSave={() => saveConfiguration({ ...base, policy: { ...base.policy, display } })}
      />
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
        <TabsList className="admin-scroll-fade flex-nowrap overflow-x-auto max-[18rem]:w-full max-[18rem]:flex-wrap">
          {NAV_ITEMS.map((item) => {
            const tabDirty =
              (item.value === "general" && hasGeneralChanges) ||
              (item.value === "policy" && hasPolicyChanges);
            return (
              <TabsTrigger
                key={item.value}
                value={item.value}
                className="relative shrink-0 max-[18rem]:grow"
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

      {siteQuery.error && (
        <ErrorState
          title="刷新失败"
          error={siteQuery.error}
          onRetry={() => void siteQuery.refetch()}
        />
      )}

      <div className="min-w-0">
          {navKey === "general" && (
            <div className="flex flex-col">
              <SettingsSectionRow
                title="网站概况"
                description="收银台默认显示网站名称。"
              >
                <FieldGroup>
                  <Field data-invalid={Boolean(nameFieldError) || undefined}>
                    <FieldLabel htmlFor="ss-name">网站名称</FieldLabel>
                    <Input
                      id="ss-name"
                      aria-describedby={nameFieldError ? "ss-name-error" : undefined}
                      maxLength={40}
                      value={draft.name}
                      disabled={formDisabled}
                      aria-invalid={Boolean(nameFieldError) || undefined}
                      className="max-w-md"
                      onChange={(e) => {
                        setDraft({ ...draft, name: e.target.value });
                        clearFieldError("name");
                      }}
                    />
                    {nameFieldError && <FieldError id="ss-name-error">{nameFieldError}</FieldError>}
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
                          暂停后，已有订单仍会自动查账。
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
                          收款后通知下单时指定的地址。原生 API 还会通知收款争议。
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
                description="只填公网 HTTPS 域名，不带路径。下单时再传完整地址。"
              >
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field data-invalid={Boolean(notifyOriginError) || undefined}>
                    <FieldLabel htmlFor="ss-notify-origin">回调通知域名</FieldLabel>
                    <Input
                      id="ss-notify-origin"
                      aria-describedby={notifyOriginError ? "ss-notify-error" : undefined}
                      aria-invalid={Boolean(notifyOriginError) || undefined}
                      required={draft.notifications_enabled}
                      type="url"
                      value={draft.notification_origin ?? ""}
                      disabled={formDisabled}
                      placeholder="https://shop.example.com"
                      onChange={(e) => {
                        setDraft({
                          ...draft,
                          notification_origin: e.target.value || null,
                        });
                        clearFieldError("notification_origin");
                      }}
                      onBlur={(e) =>
                        setDraft({
                          ...draft,
                          notification_origin: e.target.value.trim() || null,
                        })
                      }
                    />
                    {notifyOriginError && <FieldError id="ss-notify-error">{notifyOriginError}</FieldError>}
                  </Field>
                  <Field data-invalid={Boolean(returnOriginError) || undefined}>
                    <FieldLabel htmlFor="ss-return-origin">付款回跳域名</FieldLabel>
                    <Input
                      id="ss-return-origin"
                      aria-describedby={returnOriginError ? "ss-return-error" : undefined}
                      aria-invalid={Boolean(returnOriginError) || undefined}
                      type="url"
                      value={draft.return_origin ?? ""}
                      disabled={formDisabled}
                      placeholder="https://shop.example.com"
                      onChange={(e) => {
                        setDraft({
                          ...draft,
                          return_origin: e.target.value || null,
                        });
                        clearFieldError("return_origin");
                      }}
                      onBlur={(e) =>
                        setDraft({
                          ...draft,
                          return_origin: e.target.value.trim() || null,
                        })
                      }
                    />
                    {returnOriginError && <FieldError id="ss-return-error">{returnOriginError}</FieldError>}
                  </Field>
                </div>
              </SettingsSectionRow>

              {!demoReadOnly && (
                <SettingsSectionRow
                  title={<span className="text-danger-foreground">危险操作</span>}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger-foreground/25 bg-danger/10 px-4 py-3.5">
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-xs text-muted-foreground">
                        删除后无法恢复。API 密钥和易支付 PID 立即失效，历史订单和审计日志保留。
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
              <div id="ss-collection" tabIndex={-1}>
                <SettingsSectionRow title="收款账号">
                  {accountsQuery.isPending ? (
                    <Skeleton className="h-28 w-full rounded-lg" />
                  ) : !accounts ? (
                    <ErrorState
                      error={accountsQuery.error}
                      onRetry={() => void accountsQuery.refetch()}
                    />
                  ) : (
                    <div className="flex flex-col gap-3">
                      {accountsQuery.error && (
                        <ErrorState
                          title="收款账号刷新失败"
                          error={accountsQuery.error}
                          onRetry={() => void accountsQuery.refetch()}
                        />
                      )}
                      <CollectionRoutingCard
                        value={draft.collection ?? { mode: "FIXED", accounts: [] }}
                        accounts={accounts}
                        disabled={formDisabled}
                        onChange={(collection) => setDraft({ ...draft, collection })}
                      />
                    </div>
                  )}
                </SettingsSectionRow>
              </div>

              <SettingsSectionRow title="订单与回调策略">
                <div className="flex flex-col gap-5">
                  <OrderPolicyCard
                    value={draft.policy.orders}
                    disabled={formDisabled}
                    onChange={(orders) =>
                      setDraft({ ...draft, policy: { ...draft.policy, orders } })
                    }
                  />
                  <NotificationPolicyCard
                    key={retryReveal}
                    defaultOpen={retryReveal > 0}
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
        message="网站设置有未保存的更改"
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
        description="网站无法恢复。API 密钥和易支付 PID 立即失效，无法再下单。历史订单和审计日志保留。"
        confirmLabel="确认删除"
        destructive
        pending={deleting}
        onConfirm={handleDelete}
      />
    </PageShell>
  );
}
