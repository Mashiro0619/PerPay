import CreateSite from "./CreateSite";
import { SiteManagementCards } from "@/components/site-management-cards";
import { ArrowLeft, Globe, Monitor, Receipt, Save, Wallet, Webhook } from "lucide-react";
import { CopyValue } from "@/components/copy-value";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader, PageShell } from "@/components/admin/page-shell";
import { StickyDirtyBar, useFormSaveShortcut } from "@/components/admin/sticky-dirty-bar";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useLocation, useNavigation, useParams } from "react-router";
import { PageHeading } from "@/components/page-heading";
import { DetailPage } from "@/components/detail/DetailPrimitives";
import { ActionBar } from "@/components/record/ActionBar";
import { FieldList } from "@/components/record/FieldList";
import { RecordSummary } from "@/components/record/RecordSummary";
import { ScrollingTabs } from "@/components/scrolling-tabs";
import { OverlaySummary } from "@/components/overlay-actions";
import { overviewQueries, overviewRange } from "@/api/workspace-queries";
import { count, dateTime, money } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { IntegrationProtocol } from "@/api/integration";
import {
  api,
  ApiError,
  queryClient,
  result,
  type Site,
  type SiteConfiguration,
} from "@/api/client";
import { Link, useNavigate } from "@/navigation";
import { useDirtyDraft } from "@/drafts";
import { ErrorNotice, QueryView } from "@/components/request-state";
import { useSuccessToast } from "@/components/Feedback";
import { SitePolicyFields, SiteTextField } from "@/components/SitePolicyFields";
import { CheckoutDisplayStudio } from "@/components/CheckoutDisplayStudio";
import { SiteCollectionFields } from "@/components/site-collection-fields";
import { siteTimeoutError, siteTimeoutSeconds } from "@/lib/site-timeout";
import { isOperationResultUnknown, useOperationWait } from "@/hooks/use-operation-wait";
import { waitForOperation } from "@/lib/operation-timeout";
import { SiteConfigurationConflicts } from "@/components/site-configuration-conflicts";
import { SiteClientIdChange } from "@/components/site-client-id-change";
import { SiteIntegrationAssistant, type SiteIntegrationControls } from "@/components/site-integration-assistant";
import { SecretViewDialog } from "@/components/secret-view-dialog";
import { mergeSiteConfiguration, resolveSiteConflicts, type SiteConflictChoices } from "@/lib/site-configuration";
import { latestEditorSnapshot, siteEditorKey, siteEditorQueryOptions } from "@/lib/site-editor-query";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemSeparator,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Spinner } from "@/components/ui/spinner";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/admin-dialog";

export default function Sites() {
  return <SiteManagementCards />;
}
const siteSections = [
  { value: "basic", label: "基本设置", description: "配置网站名称、接单状态与对外识别的网站 ID。", icon: Globe },
  { value: "collection", label: "收款账号", description: "分配可用于本站收款的支付宝账号与分配策略。", icon: Wallet },
  { value: "orders", label: "交易规则", description: "控制收银台有效期、金额加价规则与待付款订单上限。", icon: Receipt },
  { value: "integration", label: "接口与密钥", description: "管理付款回调、返回域名、重试策略以及原生 API / 易支付接入。", icon: Webhook },
  { value: "display", label: "收银台展示", description: "自定义本站收银台的展示模块与状态文案。", icon: Monitor },
] as const;

const SITE_RETURN_SECTIONS = ["basic", "collection", "orders", "integration"] as const;

function readReturnToSection(state: unknown): (typeof SITE_RETURN_SECTIONS)[number] {
  if (state && typeof state === "object" && "returnToSection" in state) {
    const candidate = (state as { returnToSection?: unknown }).returnToSection;
    if (
      typeof candidate === "string" &&
      (SITE_RETURN_SECTIONS as readonly string[]).includes(candidate)
    ) {
      return candidate as (typeof SITE_RETURN_SECTIONS)[number];
    }
  }
  return "basic";
}

export function SiteSettingsPage() {
  const { clientId, section = "basic" } = useParams();
  const location = useLocation();
  const query = useQuery(siteEditorQueryOptions(clientId));
  const selected = siteSections.find(item => item.value === section);
  if (!selected) return <PageShell width="md"><ErrorNotice error={new Error("网站设置分组不存在")} /></PageShell>;
  const isNotFound =
    query.error instanceof ApiError &&
    query.error.status === 404 &&
    query.error.code === "site_not_found";
  if (section === "display") {
    const returnToSection = readReturnToSection(location.state);
    const returnTo = "/sites/" + encodeURIComponent(clientId ?? "") + "/settings/" + returnToSection;
    if (query.data && !isNotFound) {
      return (
        <div
          className="checkout-studio-route flex min-h-0 min-w-0 flex-1 flex-col"
          data-site-settings-section="display"
        >
          <CheckoutDisplayStudio
            key={query.data.site.client_id}
            site={query.data.site}
            returnTo={returnTo}
            onCacheSite={cacheSite}
          />
        </div>
      );
    }
    return (
      <div
        className="checkout-studio-route flex min-h-0 min-w-0 flex-1 flex-col"
        data-site-settings-section="display"
      >
        <div className="checkout-studio-topbar flex min-h-13 shrink-0 items-center gap-2 border-b border-border bg-background px-4">
          <Link
            global
            to={isNotFound ? "/sites" : returnTo}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
          >
            <ArrowLeft data-icon="inline-start" aria-hidden="true" />
            {isNotFound ? "返回网站列表" : "返回网站设置"}
          </Link>
          <Separator orientation="vertical" className="h-4 data-vertical:self-auto" />
          <h1 className="truncate text-sm font-semibold tracking-tight">收银台展示</h1>
        </div>
        <div className="flex flex-1 flex-col items-center justify-center p-6">
          <div className="w-full max-w-lg">
            {isNotFound ? (
              <ErrorNotice scope="page" error={query.error} retry={() => { void query.refetch(); }} />
            ) : (
              <QueryView query={query}>{() => null}</QueryView>
            )}
          </div>
        </div>
      </div>
    );
  }
  if (isNotFound) {
    return <PageShell width="md"><ErrorNotice scope="page" error={query.error} retry={() => { void query.refetch(); }} /></PageShell>;
  }
  return (
    <PageShell width="xl" data-site-settings-section={section}>
      <div className="flex min-w-0 max-w-3xl flex-col gap-6">
        <PageHeader
          title={selected.label}
          description={selected.description}
          className="max-sm:sr-only"
        />
        <QueryView query={query}>
          {({ site, configuration }) => (
            <SiteEditor
              key={site.client_id + ":" + section}
              initial={site}
              configuration={configuration}
              section={section}
              embedded
            />
          )}
        </QueryView>
      </div>
    </PageShell>
  );
}

export function SiteSummaryOverlay() {
  const { clientId } = useParams();
  const location = useLocation();
  const range = overviewRange(new URLSearchParams(location.search));
  const site = useQuery(siteEditorQueryOptions(clientId));
  const queries = overviewQueries(clientId ?? null, range);
  const analytics = useQuery({ ...queries.analytics, enabled: !!clientId, placeholderData: undefined });
  const work = useQuery(queries.workSummary);
  return <QueryView query={site}>{({ site: current }) => {
    const period = analytics.data?.data;
    const pending = work.data?.data;
    // A statistic that has not been read is left out rather than shown as a number.
    const conclusion = [
      "近 " + range + " 天实收",
      period && "收款确认 " + count(period.confirmations.count) + " 笔",
      period && "当前待付款 " + count(period.pending.orders),
      pending && "待处理 " + count(pending.total),
    ].filter(Boolean).join(" · ");
    return <DetailPage>
      <PageHeading title={current.configuration.name} />
      <OverlaySummary>
        {/* The placeholder keeps the height of the amount, so the fixed area does not move when it arrives. */}
        <RecordSummary label="网站概况" size={period ? "amount" : "phrase"}
          value={period ? money(period.confirmations.amount_cents)
            : <span className="inline-flex min-h-9 items-center max-md:min-h-8">
              {analytics.isPending ? (
                <>
                  <Skeleton className="h-7 w-28" aria-hidden="true" />
                  <span className="sr-only">正在读取…</span>
                </>
              ) : "暂不可用"}
            </span>}
          status={<Badge variant={current.configuration.accepting_orders ? "success" : "warning"}>{current.configuration.accepting_orders ? "接单中" : "暂停接单"}</Badge>}
          meta={[conclusion]} />
      </OverlaySummary>
      <ErrorNotice error={analytics.error} retry={() => { void analytics.refetch(); }} />
      <ErrorNotice error={work.error} retry={() => { void work.refetch(); }} />
      <FieldList items={[
        { label: "通知", value: current.configuration.notifications_enabled ? "开启" : "关闭" },
        { label: "网站 ID", value: current.api_client_id ?? current.client_id, kind: "id", copy: current.api_client_id ?? current.client_id },
      ]} />
      <ActionBar menuLabel="更多操作，网站操作"
        primary={{ label: "查看网站总览", to: "/sites/" + encodeURIComponent(current.client_id) + "?range=" + range }}
        secondary={{ label: "编辑网站", to: "/sites/" + encodeURIComponent(current.client_id) + "/settings/basic" }} />
    </DetailPage>;
  }}</QueryView>;
}

export function SiteEditorPage() {
  const { clientId } = useParams();
  return clientId ? <ExistingSiteEditor /> : <CreateSite />;
}
async function cacheSite(site: Site, signal?: AbortSignal): Promise<Site> {
  // A GET begun before this write must not replace the committed snapshot later.
  await queryClient.cancelQueries({ queryKey: siteEditorKey(site.client_id) });
  await queryClient.cancelQueries({ queryKey: ["workspace-site", site.client_id] });
  signal?.throwIfAborted();
  const snapshot = latestEditorSnapshot(site);
  queryClient.setQueryData(siteEditorKey(site.client_id), snapshot);
  queryClient.setQueryData<{ data: Site }>(["workspace-site", site.client_id], previous =>
    previous && previous.data.revision > snapshot.site.revision ? previous : { data: snapshot.site },
  );
  void queryClient.invalidateQueries({ queryKey: ["site-overview"] });
  return snapshot.site;
}
function isSiteRevisionConflict(error: unknown) {
  return error instanceof ApiError && error.status === 409 && error.code === "site_revision_conflict";
}
function ExistingSiteEditor() {
  const { clientId, section = "basic" } = useParams();
  const query = useQuery(siteEditorQueryOptions(clientId));
  if (
    clientId &&
    !["basic", "collection", "orders", "integration", "display"].includes(section)
  )
    return <ErrorNotice error={new Error("网站设置分组不存在")} />;
  if (query.error instanceof ApiError && query.error.status === 404 && query.error.code === "site_not_found") {
    return <ErrorNotice scope="page" error={query.error} retry={() => { void query.refetch(); }} />;
  }
  return (
    <QueryView query={query}>
      {(data) => (
        <SiteEditor
          key={(clientId ?? "new") + ":" + section}
          initial={data.site}
          configuration={data.configuration}
          section={clientId ? section : "all"}
        />
      )}
    </QueryView>
  );
}
function SiteEditor({
  initial,
  configuration,
  section,
  embedded = false,
}: {
  initial: Site | null;
  configuration: SiteConfiguration;
  section: string;
  embedded?: boolean;
}) {
  const run = useOperationWait();
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [protocol, setProtocol] = useState<IntegrationProtocol>("native");
  const navigate = useNavigate();
  const location = useLocation();
  const navigation = useNavigation();
  const currentNavigation = useRef({ key: location.key, pending: navigation.state !== "idle" });
  useLayoutEffect(() => {
    currentNavigation.current = { key: location.key, pending: navigation.state !== "idle" };
  }, [location.key, navigation.state]);
  const sections = siteSections;
  const visible = (value: string) => section === "all" || section === value;
  const [saved, setSaved] = useState(initial);
  const [changingClientId, setChangingClientId] = useState(false);
  const changeClientIdTrigger = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState(() => structuredClone(configuration));
  const [timeoutRaw, setTimeoutRaw] = useState(() => siteTimeoutSeconds(configuration.policy.notification_delivery.timeout_milliseconds));
  const [timeoutSubmitted, setTimeoutSubmitted] = useState(false);
  const timeoutError = siteTimeoutError(timeoutRaw);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved?.configuration ?? configuration) ||
    timeoutRaw !== siteTimeoutSeconds((saved?.configuration ?? configuration).policy.notification_delivery.timeout_milliseconds);
  const [logoProcessing, setLogoProcessing] = useState(false);
  const [logoResetToken, setLogoResetToken] = useState(0);
  const clearDraft = useDirtyDraft(dirty || logoProcessing);
  const integrationControls = useRef<SiteIntegrationControls>(null);
  const [integrationWritePending, setIntegrationWritePending] = useState(false);
  const [needsReview, setNeedsReview] = useState(false);
  const [review, setReview] = useState<({ site: Site } & ReturnType<typeof mergeSiteConfiguration>) | null>(null);
  const [choices, setChoices] = useState<SiteConflictChoices>({});
  const reloadController = useRef<AbortController | null>(null);
  const reloadTrigger = useRef<HTMLButtonElement>(null);
  const mounted = useRef(true);
  const deletionConfirmed = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      reloadController.current?.abort();
    };
  }, []);
  const [confirmation, setConfirmation] = useState<
    "save" | "api" | "webhook" | "delete" | null
  >(null);
  const [revealed, setRevealed] = useState<{
    purpose: "api" | "webhook";
    label: string;
    value: string;
  } | null>(null);
  const [secretDialog, setSecretDialog] = useState<"api" | "webhook" | null>(null);
  const [secretReadPending, setSecretReadPending] = useState(false);
  const [secretReadError, setSecretReadError] = useState<unknown>(null);
  const [missingSecrets, setMissingSecrets] = useState<Partial<Record<"api" | "webhook", number>>>({});
  const secretOrigin = useRef<HTMLElement | null>(null);
  const secretReadController = useRef<AbortController | null>(null);
  const secretDisplayMode = useRef<"read" | "rotate" | "display" | null>(null);
  const secretDisplayGeneration = useRef(0);
  const secretDisplayRequest = useRef<number | null>(null);
  const observedSecretRevision = useRef(initial?.revision ?? -1);
  useEffect(
    () => () => {
      secretDisplayGeneration.current++;
      secretDisplayRequest.current = null;
      secretReadController.current?.abort();
    },
    [],
  );
  const invalidateSecretDisplay = useCallback(() => {
    secretDisplayGeneration.current++;
    setRevealed(null);
    if (secretDisplayMode.current !== "rotate") {
      secretReadController.current?.abort();
      secretDisplayRequest.current = null;
      secretDisplayMode.current = null;
      setSecretDialog(null);
      setSecretReadPending(false);
      setSecretReadError(null);
    }
  }, []);
  const hideSecret = useCallback(() => {
    secretDisplayRequest.current = null;
    secretDisplayMode.current = null;
    invalidateSecretDisplay();
  }, [invalidateSecretDisplay]);
  const observeSecretRevision = useCallback((revision: number) => {
    if (revision <= observedSecretRevision.current) return;
    observedSecretRevision.current = revision;
    invalidateSecretDisplay();
  }, [invalidateSecretDisplay]);
  useEffect(() => {
    // A newer snapshot can retire a key even while a view/rotation is pending.
    if (initial) observeSecretRevision(initial.revision);
  }, [initial, observeSecretRevision]);
  useEffect(() => {
    const clear = () => {
      hideSecret();
      setConfirmation(value => value === "api" || value === "webhook" ? null : value);
    };
    const visibility = () => { if (document.hidden) clear(); };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", clear);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", clear);
    };
  }, [hideSecret]);
  useEffect(() => {
    if (!revealed) return;
    const timer = window.setTimeout(hideSecret, 60_000);
    return () => window.clearTimeout(timer);
  }, [revealed, hideSecret]);
  async function readSecret(purpose: "api" | "webhook", origin?: HTMLElement) {
    if (!saved) return;
    observeSecretRevision(latestEditorSnapshot(saved).site.revision);
    secretReadController.current?.abort();
    const controller = new AbortController();
    secretReadController.current = controller;
    const generation = ++secretDisplayGeneration.current;
    secretDisplayRequest.current = generation;
    secretDisplayMode.current = "read";
    if (origin) secretOrigin.current = origin;
    setSecretDialog(purpose);
    setRevealed(null);
    setSecretReadError(null);
    setSecretReadPending(true);
    const path = { clientId: saved.client_id };
    const canDisplay = () => mounted.current && !document.hidden && !controller.signal.aborted &&
      generation === secretDisplayGeneration.current && secretDisplayRequest.current === generation;
    try {
      const response = await result(purpose === "api"
        ? api.viewSiteApiSecret({ path, body: {}, signal: controller.signal })
        : api.viewSiteWebhookSecret({ path, body: {}, signal: controller.signal }));
      observeSecretRevision(latestEditorSnapshot(saved).site.revision);
      if (canDisplay()) {
        secretDisplayMode.current = "display";
        setRevealed({ purpose, label: purpose === "api" ? "API 密钥" : "通知签名密钥", value: response.data.secret });
        setMissingSecrets(previous => ({ ...previous, [purpose]: undefined }));
      }
    } catch (error) {
      if (canDisplay()) {
        setSecretReadError(error);
        if (error instanceof ApiError && error.code === "site_secret_missing")
          setMissingSecrets(previous => ({ ...previous, [purpose]: observedSecretRevision.current }));
      }
    } finally {
      if (canDisplay()) setSecretReadPending(false);
    }
  }
  const setFeedback = useSuccessToast();
  const requireWriteReview = (error: unknown) => {
    if (!isSiteRevisionConflict(error) && !isOperationResultUnknown(error)) return;
    if (saved) void queryClient.invalidateQueries({ queryKey: siteEditorKey(saved.client_id), refetchType: "none" });
    if (!mounted.current) return;
    setNeedsReview(true);
    setReview(null);
    setChoices({});
    setFeedback("");
  };
  const save = useMutation({
    networkMode: "always",
    retry: false,
    mutationFn: async () => {
      if (draft.notifications_enabled && timeoutError) throw new Error(timeoutError);
      if (!saved) throw new Error("未找到对应的网站信息，请刷新后重试。");
      void queryClient.invalidateQueries({ queryKey: siteEditorKey(saved.client_id), refetchType: "none" });
      return run(signal => result(api.updateSite({
        path: { clientId: saved.client_id },
        body: { revision: saved.revision, configuration: draft },
        signal,
      })));
    },
    onError: requireWriteReview,
    onSuccess: async (response) => {
      const latest = await cacheSite(response.data);
      void queryClient.invalidateQueries({ queryKey: ["sites"] });
      if (!mounted.current) return;
      observeSecretRevision(latest.revision);
      setSaved(response.data);
      setDraft(structuredClone(response.data.configuration));
      setTimeoutRaw(siteTimeoutSeconds(response.data.configuration.policy.notification_delivery.timeout_milliseconds));
      setLogoResetToken((token) => token + 1);
      setNeedsReview(false);
      setReview(null);
      clearDraft();
      setFeedback("业务网站配置已保存");
      if (!saved) {
        void queryClient.invalidateQueries({ queryKey: ["settings"] });
        void navigate("/sites/" + response.data.client_id);
      }
    },
  });
  function completeDeletion(site: Site, originKey: string) {
    deletionConfirmed.current = true;
    const returnToList = mounted.current && currentNavigation.current.key === originKey && !currentNavigation.current.pending;
    // A confirmed deletion releases only this editor's parent and child drafts.
    integrationControls.current?.discardDraft();
    clearDraft();
    queryClient.removeQueries({ queryKey: siteEditorKey(site.client_id) });
    queryClient.removeQueries({ queryKey: ["workspace-site", site.client_id] });
    void queryClient.invalidateQueries({ queryKey: ["site-overview"] });
    void queryClient.invalidateQueries({ queryKey: ["sites"] });
    void queryClient.invalidateQueries({ queryKey: ["settings"] });
    // Clear shared data even after departure, but never replace a newer navigation.
    if (returnToList) void navigate("/sites", { preserveSelectedSite: false });
  }
  const action = useMutation({
    networkMode: "always",
    retry: false,
    mutationFn: async (
      kind: "api" | "webhook" | "delete",
    ): Promise<void> => {
      if (!saved) return;
      const path = { clientId: saved.client_id };
      void queryClient.invalidateQueries({ queryKey: siteEditorKey(saved.client_id), refetchType: "none" });
      if (kind === "delete") {
        if (integrationControls.current?.isWritePending()) {
          throw new Error("易支付设置仍在保存，请完成后再删除网站。");
        }
        deletionConfirmed.current = false;
        const originKey = currentNavigation.current.key;
        try {
          await run(signal => result(api.deleteSite({ path, body: { revision: saved.revision }, signal })));
        } catch (error) {
          if (!(error instanceof ApiError && error.status === 404 && error.code === "site_not_found")) throw error;
        }
        completeDeletion(saved, originKey);
        return;
      }
      observeSecretRevision(latestEditorSnapshot(saved).site.revision);
      const displayGeneration = ++secretDisplayGeneration.current;
      secretDisplayRequest.current = displayGeneration;
      secretDisplayMode.current = "rotate";
      setRevealed(null);
      const response = await run(signal => result(
        kind === "api"
          ? api.rotateSiteApiSecret({
              path,
              body: { revision: saved.revision },
              signal,
            })
          : api.rotateSiteWebhookSecret({
              path,
              body: { revision: saved.revision },
              signal,
            }),
      ));
      // Publishing this rotation's own revision must keep its returned key valid.
      // A newer snapshot still invalidates the display without cancelling the write.
      observedSecretRevision.current = Math.max(observedSecretRevision.current, response.data.site.revision);
      const latest = await cacheSite(response.data.site);
      if (!mounted.current) return;
      observeSecretRevision(latest.revision);
      setSaved(response.data.site);
      const superseded = response.data.site.revision < observedSecretRevision.current;
      // A GET may already have observed this same committed rotation. Preserve its
      // explicit display request unless the user hid it or another request replaced it.
      setConfirmation(null);
      if (mounted.current && !document.hidden && secretDisplayRequest.current === displayGeneration && !superseded) {
        secretDisplayMode.current = "display";
        setSecretReadPending(false);
        setSecretReadError(null);
        setSecretDialog(kind);
        setRevealed({
          purpose: kind,
          label: kind === "api" ? "API 密钥" : "通知签名密钥",
          value: response.data.secret,
        });
        setMissingSecrets(previous => ({ ...previous, [kind]: undefined }));
      }
      setFeedback(superseded
        ? "密钥操作已完成，请重新查看当前密钥。"
        : "密钥已更新，请同步更新业务网站配置。");
    },
    onError: async (error, kind) => {
      requireWriteReview(error);
      if (kind !== "delete" && mounted.current) hideSecret();
      if (saved && kind !== "delete") {
        // Reopening the editor must also reread an operation's uncertain state.
        await queryClient.cancelQueries({ queryKey: siteEditorKey(saved.client_id) });
        await queryClient.invalidateQueries({ queryKey: siteEditorKey(saved.client_id), refetchType: "none" });
      }
    },
  });
  function applyReview(site: Site, configuration: SiteConfiguration, timeoutResolved = false) {
    observeSecretRevision(site.revision);
    setSaved(site);
    setDraft(configuration);
    setLogoResetToken((token) => token + 1);
    // The numeric policy omits rejected input; an unrelated merge must retain it.
    setTimeoutRaw(raw => timeoutResolved || !siteTimeoutError(raw)
      ? siteTimeoutSeconds(configuration.policy.notification_delivery.timeout_milliseconds)
      : raw);
    setReview(null);
    setChoices({});
    setNeedsReview(false);
    const checkedSecret = action.variables === "api" || action.variables === "webhook";
    const aligned = JSON.stringify(configuration) === JSON.stringify(site.configuration) && (timeoutResolved || !siteTimeoutError(timeoutRaw));
    save.reset();
    action.reset();
    setFeedback(aligned
      ? checkedSecret ? "已重新读取密钥状态，请查看当前密钥并更新业务网站配置。" : "已重新读取，当前配置与服务器一致。"
      : "最新配置已合并，尚未保存");
  }
  const reload = useMutation({
    networkMode: "always",
    retry: false,
    mutationFn: async () => {
      if (!saved) throw new Error("未找到对应的网站信息，请刷新后重试。");
      const controller = new AbortController();
      reloadController.current = controller;
      const originKey = currentNavigation.current.key;
      try {
        return await waitForOperation(controller, async signal => {
          try {
            const response = await result(api.getSite({ path: { clientId: saved.client_id }, signal }));
            signal.throwIfAborted();
            return await cacheSite(response.data, signal);
          } catch (error) {
            if (error instanceof ApiError && error.status === 404 && error.code === "site_not_found") {
              signal.throwIfAborted();
              completeDeletion(saved, originKey);
              return null;
            }
            throw error;
          }
        });
      } finally {
        if (reloadController.current === controller) reloadController.current = null;
      }
    },
    onSuccess: site => {
      if (!site || !mounted.current || !saved) return;
      observeSecretRevision(site.revision);
      const merged = mergeSiteConfiguration(saved.configuration, draft, site.configuration, section);
      setChoices({});
      if (merged.conflicts.length) setReview({ site, ...merged });
      else applyReview(site, merged.configuration);
    },
  });
  const errors = save.error instanceof ApiError ? save.error.fields : {};
  const busy = save.isPending || action.isPending || reload.isPending || secretReadPending;
  useEffect(() => {
    if (!busy && save.error) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [section, save.error, busy]);
  const writeResultUnknown = isOperationResultUnknown(save.error) || isOperationResultUnknown(action.error);
  const requiresConfigurationReview = writeResultUnknown || needsReview || !!review || (!!initial && !!saved && initial.revision > saved.revision && dirty);
  const requiresSecretReview = action.isError && (action.variables === "api" || action.variables === "webhook");
  const requiresReview = requiresConfigurationReview || requiresSecretReview;
  useEffect(() => {
    // The write/reload callback adopts its own response and must finish first.
    if (busy || !initial || !saved || initial.revision <= saved.revision) return;
    if (dirty || logoProcessing || needsReview) {
      setNeedsReview(true);
      if (review && initial.revision > review.site.revision) {
        setReview(null);
        setChoices({});
      }
      return;
    }
    setSaved(initial);
    setDraft(structuredClone(initial.configuration));
    setTimeoutRaw(siteTimeoutSeconds(initial.configuration.policy.notification_delivery.timeout_milliseconds));
    setLogoResetToken((token) => token + 1);
  }, [initial, saved, dirty, logoProcessing, needsReview, review, busy]);
  const change = (edit: (next: SiteConfiguration) => void) => {
    setDraft((current) => {
      const next = structuredClone(current);
      edit(next);
      return next;
    });
    setFeedback("");
    save.reset();
  };
  function resetDraft() {
    const baseline = saved?.configuration ?? configuration;
    setDraft(structuredClone(baseline));
    setTimeoutRaw(siteTimeoutSeconds(baseline.policy.notification_delivery.timeout_milliseconds));
    setLogoResetToken((token) => token + 1);
    setFeedback("");
    save.reset();
  }
  const impact = [
    saved?.configuration.accepting_orders && !draft.accepting_orders
      ? "暂停新订单，旧订单继续处理。"
      : "",
    saved?.configuration.notifications_enabled && !draft.notifications_enabled
      ? "暂停后续通知发送，正在发送的通知可能完成。"
      : "",
    saved &&
    (saved.configuration.notifications_enabled || draft.notifications_enabled) &&
    saved.configuration.notification_origin !== draft.notification_origin
      ? "修改后，后续通知将按新通知域名校验，旧地址可能无法发送。"
      : "",
    saved && saved.configuration.return_origin !== draft.return_origin
      ? "修改后，新订单的返回地址将按新返回域名校验。"
      : "",
  ]
    .filter(Boolean)
    .join(" ");
  const selectedSectionMeta = sections.find((item) => item.value === section);
  const sectionTitle = section === "integration" ? "通知与回调" : (selectedSectionMeta?.label ?? "网站设置");
  const sectionDescription = section === "integration"
    ? "配置付款结果异步通知开关、安全域名白名单与失败重试策略。"
    : selectedSectionMeta?.description;
  const sectionBadge = section === "basic" ? (
    <Badge variant={draft.accepting_orders ? "success" : "warning"}>
      {draft.accepting_orders ? "允许接单" : "暂停接单"}
    </Badge>
  ) : section === "collection" ? (
    <Badge variant={draft.collection?.accounts.length ? "secondary" : "warning"}>
      {draft.collection?.accounts.length
        ? { FIXED: "指定账号", RANDOM: "随机分配", WEIGHTED: "按权重分配" }[draft.collection.mode]
        : "未配置"}
    </Badge>
  ) : section === "integration" ? (
    <Badge variant={draft.notifications_enabled ? "success" : "outline"}>
      {draft.notifications_enabled ? "通知已开启" : "通知已关闭"}
    </Badge>
  ) : null;
  const formActions = (
    <Field orientation="horizontal" data-settings-actions className="w-full flex-wrap items-center justify-end gap-2">
      {dirty && (
        <Badge variant="warning" role="status" className="mr-auto">
          未保存
        </Badge>
      )}
      {dirty && (
        <Button type="button" variant="outline" size="sm" disabled={busy || requiresReview} onClick={resetDraft}>
          重置
        </Button>
      )}
      <Button
        form={formId}
        type="submit"
        className="h-auto min-h-8 max-w-full whitespace-normal"
        disabled={!dirty || busy || logoProcessing || requiresReview}
        aria-busy={save.isPending}
        title={logoProcessing ? "正在压缩 Logo，完成后即可保存" : undefined}
      >
        {save.isPending ? (
          <Spinner aria-hidden="true" data-icon="inline-start" />
        ) : (
          <Save data-icon="inline-start" />
        )}
        {save.isPending ? "正在保存…" : "保存业务网站"}
      </Button>
    </Field>
  );
  const isSecretConfirmation = confirmation === "api" || confirmation === "webhook";
  const secretConfigured = (purpose: "api" | "webhook") => missingSecrets[purpose] === saved?.revision
    ? false : saved?.secrets?.[purpose === "api" ? "api_secret" : "webhook_secret"];
  const generatingSecret = isSecretConfirmation && secretConfigured(confirmation) === false;
  const secretActionName = (purpose: "api" | "webhook") =>
    (secretConfigured(purpose) === false ? "生成" : "更换") + (purpose === "api" ? " API 密钥" : "通知签名密钥");
  const standaloneTabs = !embedded && Boolean(saved);
  useFormSaveShortcut(
    dirty && !busy && !logoProcessing && !requiresReview,
    () => {
      formRef.current?.requestSubmit();
    },
  );
  const editorMainContent = (
    <>
      <ErrorNotice error={save.error || (action.variables === "delete" || !visible("integration") ? action.error : null)} />
      <ErrorNotice error={reload.error} />
      {requiresReview && (
        <Alert role="alert" className="rounded-xl px-4 py-3">
          <AlertTitle>{writeResultUnknown ? "操作结果待确认" : requiresConfigurationReview ? "业务网站配置已变更" : "核对密钥操作结果"}</AlertTitle>
          <AlertDescription className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <span className="min-w-0">{writeResultUnknown
              ? "输入和操作前的版本已保留。请读取最新配置核对结果，再继续保存、更换或删除。"
              : requiresConfigurationReview
              ? "你的修改已保留。读取最新配置将合并无冲突项，冲突需核对；不会自动保存或重试密钥操作。"
              : "重新读取密钥状态后，可查看已保存的密钥。未保存的配置会保留。"}</span>
            <Button ref={reloadTrigger} variant="outline" size="sm" className="h-auto min-h-8 max-w-full shrink-0 self-start whitespace-normal py-1.5 sm:self-center" disabled={busy} onClick={() => reload.mutate()}>
              {reload.isPending && <Spinner aria-hidden="true" data-icon="inline-start" />}
              {reload.isPending ? "正在读取…" : requiresConfigurationReview ? "读取最新配置并核对" : "重新读取密钥状态"}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {review && (
        <SiteConfigurationConflicts
          conflicts={review.conflicts}
          choices={choices}
          onChoose={setChoices}
          disabled={busy}
          onApply={() => {
            const configuration = resolveSiteConflicts(review.configuration, review.conflicts, choices);
            if (configuration) applyReview(review.site, configuration,
              review.conflicts.some(conflict => conflict.path === "policy.notification_delivery.timeout_milliseconds"));
          }}
        />
      )}
      <form
        id={formId}
        ref={formRef}
        className="settings-form-surface w-full min-w-0"
        onSubmit={(event) => {
          event.preventDefault();
          if (busy || logoProcessing || requiresReview) return;
          if (draft.notifications_enabled && timeoutError) {
            setTimeoutSubmitted(true);
            requestAnimationFrame(() => {
              formRef.current
                ?.querySelector<HTMLElement>("[data-site-timeout-input]")
                ?.focus();
            });
            return;
          }
          if (impact) setConfirmation("save");
          else save.mutate();
        }}
      >
        <FieldSet disabled={busy || requiresReview}>
          <FieldLegend className="sr-only">网站配置</FieldLegend>
          <Card size="sm" data-site-editor-card={section}>
            {(!embedded || section === "integration") && (
              <CardHeader>
                <CardTitle role="heading" aria-level={2}>{sectionTitle}</CardTitle>
                {sectionDescription && <CardDescription>{sectionDescription}</CardDescription>}
                {sectionBadge && <CardAction>{sectionBadge}</CardAction>}
              </CardHeader>
            )}
            <CardContent>
              <FieldGroup>
                {visible("basic") && (
                  <>
                    <SiteTextField
                      label="业务网站名称"
                      fullWidth
                      required
                      maxLength={40}
                      value={draft.name}
                      error={errors["configuration.name"]}
                      onChange={(text) =>
                        change((p) => {
                          p.name = text;
                        })
                      }
                    />
                    <Field orientation="horizontal" className="settings-toggle-card" data-disabled={busy || requiresReview || undefined}>
                      <FieldContent>
                        <FieldLabel htmlFor="site-accepting">
                          允许新订单
                        </FieldLabel>
                        <FieldDescription>
                          关闭后将暂停接收新订单，已创建订单继续处理。
                        </FieldDescription>
                      </FieldContent>
                      <Switch
                        id="site-accepting"
                        checked={draft.accepting_orders}
                        onCheckedChange={(value) =>
                          change((p) => {
                            p.accepting_orders = value;
                          })
                        }
                      />
                    </Field>
                    {saved && (
                      <>
                        <Separator />
                        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                          <div className="settings-metric-tile gap-1.5">
                            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                              <span className="settings-metric-label">网站 ID</span>
                              <Button
                                type="button"
                                variant="outline"
                                size="xs"
                                disabled={busy || dirty || requiresReview}
                                onClick={(event) => {
                                  changeClientIdTrigger.current = event.currentTarget;
                                  setChangingClientId(true);
                                }}
                              >
                                更换网站 ID
                              </Button>
                            </div>
                            <div className="font-mono text-xs">
                              <CopyValue value={saved.api_client_id ?? saved.client_id} label="复制网站 ID" />
                            </div>
                            {dirty && (
                              <span className="text-xs text-muted-foreground">
                                请先保存或撤销当前配置修改，再更换网站 ID。
                              </span>
                            )}
                          </div>
                          <div className="settings-metric-tile gap-1.5">
                            <span className="settings-metric-label">创建时间</span>
                            <span className="settings-metric-value">{dateTime(saved.created_at)}</span>
                          </div>
                        </div>
                      </>
                    )}
                  </>
                )}
                {visible("integration") && (
                  <>
                    <Field orientation="horizontal" className="settings-toggle-card" data-disabled={busy || requiresReview || !saved || undefined}>
                      <FieldContent>
                        <FieldLabel htmlFor="site-notifications">
                          开启通知
                        </FieldLabel>
                        <FieldDescription>
                          {protocol === "native" && secretConfigured("webhook") === false
                            ? "开启后在收款确认时回调业务网站；原生 API 通知需先在下方生成通知签名密钥。"
                            : "开启后在收款确认时向业务网站回调地址发送异步付款通知。"}
                        </FieldDescription>
                      </FieldContent>
                      <Switch
                        id="site-notifications"
                        disabled={!saved}
                        checked={draft.notifications_enabled}
                        onCheckedChange={(value) =>
                          change((p) => {
                            p.notifications_enabled = value;
                          })
                        }
                      />
                    </Field>
                    <div className="flex min-w-0 flex-col gap-2">
                      <FieldGroup className="settings-fields">
                        {draft.notifications_enabled && (
                          <SiteTextField
                            label="通知域名"
                            fullWidth
                            type="url"
                            placeholder="https://notify.example.com"
                            value={draft.notification_origin ?? ""}
                            error={errors["configuration.notification_origin"]}
                            onChange={(text) =>
                              change((p) => {
                                p.notification_origin = text || null;
                              })
                            }
                          />
                        )}
                        <SiteTextField
                          label="返回域名"
                          fullWidth
                          type="url"
                          placeholder="https://shop.example.com"
                          value={draft.return_origin ?? ""}
                          error={errors["configuration.return_origin"]}
                          onChange={(text) =>
                            change((p) => {
                              p.return_origin = text || null;
                            })
                          }
                        />
                      </FieldGroup>
                      <FieldDescription>
                        {draft.notifications_enabled
                          ? "例如通知地址为 https://shop.example.com/payment/notify，通知域名填 https://shop.example.com。不含路径、端口或通配符。"
                          : "异步通知当前已关闭，仅需按需配置买家付款后的同步跳转返回域名（不含路径、端口或通配符）。"}
                      </FieldDescription>
                    </div>
                    {draft.notifications_enabled && <Separator />}
                  </>
                )}
                {visible("collection") && (
                  <SiteCollectionFields
                    hideHeading
                    value={draft.collection ?? { mode: "FIXED", accounts: [] }}
                    disabled={busy || requiresReview}
                    error={Object.entries(errors).find(([field]) => field.startsWith("configuration.collection"))?.[1]}
                    onChange={collection => change(next => { next.collection = collection; })}
                  />
                )}
                <SitePolicyFields
                  section={section === "all" ? undefined : section}
                  showNotificationPolicy={draft.notifications_enabled}
                  expandedNotificationPolicy={draft.notifications_enabled && !!timeoutError}
                  disabled={busy || requiresReview}
                  value={draft.policy}
                  secondsDraft={timeoutRaw}
                  onSecondsDraftChange={(raw) => {
                    setTimeoutRaw(raw);
                    if (!siteTimeoutError(raw)) setTimeoutSubmitted(false);
                  }}
                  timeoutSubmitted={timeoutSubmitted}
                  errors={errors}
                  logoResetToken={logoResetToken}
                  onLogoProcessingChange={setLogoProcessing}
                  onChange={(policy) =>
                    change((p) => {
                      p.policy = policy;
                    })
                  }
                />
              </FieldGroup>
            </CardContent>
            <CardFooter
              className={cn(
                "settings-save-footer",
                dirty && !requiresReview && "max-md:hidden",
              )}
            >
              {formActions}
            </CardFooter>
          </Card>
        </FieldSet>
        {!requiresReview && (
          <StickyDirtyBar
            dirty={dirty}
            pending={save.isPending}
            disabled={busy || logoProcessing}
            formId={formId}
            onReset={resetDraft}
            saveLabel="保存业务网站"
            className="mt-4"
          />
        )}
      </form>
      {saved && visible("integration") && (
        <SiteIntegrationAssistant
          site={saved}
          siteDirty={dirty || requiresReview}
          disabled={busy}
          showClientId={false}
          showKeyManagementLink={false}
          onReloadSite={() => reload.mutate()}
          selectedProtocol={protocol}
          onProtocolChange={setProtocol}
          controlsRef={integrationControls}
          onWritePendingChange={setIntegrationWritePending}
        />
      )}
      {saved && visible("integration") && protocol === "native" && (
        <Card size="sm">
          <CardHeader>
            <CardTitle role="heading" aria-level={2}>原生 API 接入与密钥</CardTitle>
            <CardDescription>用于业务网站签名下单与验签异步通知，更换后请同步更新接入端配置。</CardDescription>
          </CardHeader>
          <CardContent className="flex min-w-0 flex-col gap-4">
            <div className="settings-metric-tile gap-1.5">
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <span className="settings-metric-label">网站 ID（client_id）</span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={busy || dirty || requiresReview}
                  onClick={(event) => {
                    changeClientIdTrigger.current = event.currentTarget;
                    setChangingClientId(true);
                  }}
                >
                  更换网站 ID
                </Button>
              </div>
              <div className="font-mono text-xs">
                <CopyValue value={saved.api_client_id ?? saved.client_id} label="复制网站 ID" />
              </div>
              {dirty && (
                <span className="text-xs text-muted-foreground">
                  请先保存或撤销当前配置修改，再更换网站 ID。
                </span>
              )}
            </div>
            {!saved.secrets && (
              <Alert>
                <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                  <span>密钥状态未返回。</span>
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => reload.mutate()}>
                    重新读取密钥状态
                  </Button>
                </AlertDescription>
              </Alert>
            )}
            <ItemGroup className="gap-0 overflow-hidden rounded-lg border bg-muted/15">
              <div className="min-w-0">
                <Item
                  role="group"
                  aria-labelledby={formId + "-api-key-label"}
                  size="sm"
                  className="flex-col items-stretch rounded-none border-0 sm:flex-row sm:items-center"
                >
                  <ItemContent>
                    <ItemTitle id={formId + "-api-key-label"}>API 密钥</ItemTitle>
                    <ItemDescription className="line-clamp-none text-xs">用于服务端原生 API 下单、查单与关单请求签名。</ItemDescription>
                  </ItemContent>
                  <ItemActions className="self-start sm:self-center">
                    <div role="group" aria-label="API 密钥操作" className="flex flex-wrap items-center gap-2">
                      {secretConfigured("api") === true && (
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label="查看 API 密钥"
                          disabled={busy}
                          onClick={event => { void readSecret("api", event.currentTarget); }}
                        >
                          查看
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        size="sm"
                        className={secretConfigured("api") === true ? "text-destructive hover:bg-destructive/10 hover:text-destructive dark:text-red-300 dark:hover:text-red-200" : undefined}
                        disabled={busy || requiresReview || secretConfigured("api") === undefined}
                        onClick={event => { secretOrigin.current = event.currentTarget; action.reset(); setConfirmation("api"); }}
                      >
                        {secretActionName("api")}
                      </Button>
                    </div>
                  </ItemActions>
                </Item>
              </div>
              <ItemSeparator className="my-0" />
              <div
                className={cn(
                  "min-w-0",
                  !saved.configuration.notifications_enabled &&
                    !draft.notifications_enabled &&
                    "bg-muted/25 opacity-75",
                )}
              >
                <Item
                  role="group"
                  aria-labelledby={formId + "-webhook-key-label"}
                  size="sm"
                  className="flex-col items-stretch rounded-none border-0 sm:flex-row sm:items-center"
                >
                  <ItemContent>
                    <ItemTitle id={formId + "-webhook-key-label"} className="flex flex-wrap items-center gap-2">
                      <span>通知签名密钥</span>
                      {!saved.configuration.notifications_enabled &&
                        !draft.notifications_enabled && (
                          <Badge variant="outline" className="h-4 px-1.5 text-[10px] font-normal">
                            通知已关闭
                          </Badge>
                        )}
                    </ItemTitle>
                    <ItemDescription className="line-clamp-none text-xs">
                      {!saved.configuration.notifications_enabled &&
                      !draft.notifications_enabled
                        ? "当前未开启异步通知；如需开启原生 API 回调，可提前生成并配置该密钥。"
                        : "用于业务网站校验 PerPay 异步付款通知签名。"}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions className="self-start sm:self-center">
                    <div role="group" aria-label="通知签名密钥操作" className="flex flex-wrap items-center gap-2">
                      {secretConfigured("webhook") === true && (
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label="查看通知签名密钥"
                          disabled={busy}
                          onClick={event => { void readSecret("webhook", event.currentTarget); }}
                        >
                          查看
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        size="sm"
                        className={secretConfigured("webhook") === true ? "text-destructive hover:bg-destructive/10 hover:text-destructive dark:text-red-300 dark:hover:text-red-200" : undefined}
                        disabled={busy || requiresReview || secretConfigured("webhook") === undefined}
                        onClick={event => { secretOrigin.current = event.currentTarget; action.reset(); setConfirmation("webhook"); }}
                      >
                        {secretActionName("webhook")}
                      </Button>
                    </div>
                  </ItemActions>
                </Item>
              </div>
            </ItemGroup>
          </CardContent>
        </Card>
      )}
      {saved && changingClientId && <SiteClientIdChange site={saved} finalFocus={() => changeClientIdTrigger.current}
        onClose={refresh => { setChangingClientId(false); if (refresh) reload.mutate(); }}
        onChanged={async site => {
          const latest = await cacheSite(site);
          observeSecretRevision(latest.revision);
          setSaved(latest);
          setDraft(structuredClone(latest.configuration));
          setTimeoutRaw(siteTimeoutSeconds(latest.configuration.policy.notification_delivery.timeout_milliseconds));
          clearDraft();
          setChangingClientId(false);
          setFeedback("网站 ID 已更换，请同步更新业务网站接入配置。");
          void queryClient.invalidateQueries({ queryKey: ["sites"] });
        }} />}
      {saved && visible("basic") && (
        <Card size="sm" className="settings-danger-card">
          <CardHeader>
            <CardTitle role="heading" aria-level={2}>删除网站</CardTitle>
            <CardDescription>仅限无历史订单的网站。删除后不可恢复，原网站 ID 不可复用。</CardDescription>
            <CardAction>
              <Button
                variant="destructive"
                size="sm"
                disabled={busy || requiresReview || integrationWritePending}
                onClick={() => setConfirmation("delete")}
              >
                删除网站
              </Button>
            </CardAction>
          </CardHeader>
        </Card>
      )}
    </>
  );
  return (
    <div className={embedded ? "flex min-w-0 flex-col gap-5" : "admin-settings-layout flex min-w-0 flex-col gap-5"}>
      {!embedded && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <PageHeading title={selectedSectionMeta?.label ?? "网站设置"} />
          <Link to="/sites" className={buttonVariants({ variant: "outline", size: "sm" })}>
            返回网站列表
          </Link>
        </div>
      )}
      {standaloneTabs && saved ? (
        <Tabs
          value={section}
          onValueChange={(value) => {
            if (value) void navigate("/sites/" + saved.client_id + "/settings/" + value);
          }}
          className="gap-5"
        >
          <ScrollingTabs selection={{
            items: sections,
            value: section,
            onValueChange: value => {
              void navigate("/sites/" + saved.client_id + "/settings/" + value);
            },
            label: "网站设置分组",
          }}>
            <TabsList className="min-w-max" aria-label="网站设置分组" activateOnFocus={false}>
              {sections.map((item) => (
                <TabsTrigger value={item.value} key={item.value}>
                  {item.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </ScrollingTabs>
          <TabsContent value={section} className="flex min-w-0 flex-col gap-5">
            {editorMainContent}
          </TabsContent>
        </Tabs>
      ) : editorMainContent}
      <SecretViewDialog open={secretDialog !== null} title={secretDialog === "api" ? "API 密钥" : "通知签名密钥"}
        values={revealed ? [{ label: revealed.label, value: revealed.value }] : []}
        pending={secretReadPending} error={secretReadError} onClose={hideSecret}
        onRetry={() => { if (secretDialog) void readSecret(secretDialog); }} finalFocus={() => secretOrigin.current} />
      <AlertDialog
        open={confirmation !== null}
        onOpenChange={(open, event) => {
          if (!open && isSecretConfirmation && action.isPending) event.cancel();
          else if (!open) { setConfirmation(null); if (isSecretConfirmation) hideSecret(); }
        }}
      >
        <AlertDialogContent finalFocus={() => secretDialog !== null ? false : requiresSecretReview ? reloadTrigger.current : isSecretConfirmation ? secretOrigin.current : null}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {isSecretConfirmation ? secretActionName(confirmation) + "？"
                : confirmation === "delete" ? "确认删除网站？" : "确认保存配置？"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmation === "delete"
                ? "仅限无历史订单的网站。删除后不可恢复，原网站 ID 不可复用。"
                : confirmation === "save"
                  ? impact
                  : generatingSecret ? "生成后复制到业务网站的接入配置。"
                    : confirmation === "webhook"
                      ? "后续通知和重试将使用新密钥，请同步业务网站的验签配置；正在发送的通知仍可能使用旧签名。"
                      : "已有 API 密钥将立即失效，请同步更新业务网站的接入配置。"}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {isSecretConfirmation && !!action.error && <>
            <ErrorNotice error={action.error} showDiagnostics={false} />
            <p className="text-sm text-muted-foreground">请关闭后重新读取配置，核对当前密钥。</p>
          </>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isSecretConfirmation && action.isPending}>{isSecretConfirmation && action.error ? "关闭" : "取消"}</AlertDialogCancel>
            <AlertDialogAction
              variant={(isSecretConfirmation && !generatingSecret) || confirmation === "delete" ? "destructive" : "default"}
              disabled={busy || requiresReview || (isSecretConfirmation && !!action.error) || (confirmation === "save" && !!timeoutError) || (confirmation === "delete" && integrationWritePending)}
              onClick={event => {
                if (busy || requiresReview || (confirmation === "save" && timeoutError)) return;
                if (confirmation === "delete" && integrationControls.current?.isWritePending()) return;
                const selected = confirmation;
                if (selected === "api" || selected === "webhook") {
                  event.preventDefault();
                  action.mutate(selected);
                } else {
                  setConfirmation(null);
                  if (selected === "save") save.mutate();
                  else if (selected) action.mutate(selected);
                }
              }}
            >
              {isSecretConfirmation ? action.isPending ? <><Spinner data-icon="inline-start" />处理中…</> : generatingSecret ? "生成密钥" : "确认更换" : "确认"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export { default as SiteDefaultsPage } from "./SiteDefaults";
