import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router";
import {
  ArrowLeftIcon,
  CheckCircle2Icon,
  ExternalLinkIcon,
  KeyRoundIcon,
  RefreshCwIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { cn } from "cn";
import { api, ApiError, queryClient, refreshOperationalData, result, type AlipayAccount, type AlipayAccountEnvelope } from "@/api/client";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyText } from "@/components/copy-text";
import { DetailPageHeader, MobileBackLink, SettingsSectionRow } from "@/components/detail-layout";
import { DirtyBar } from "@/components/dirty-bar";
import { ErrorState } from "@/components/error-state";
import { PageShell } from "@/components/page-header";
import { QrCode } from "@/components/qr-code";
import { StatusPill } from "@/components/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonBusyContent } from "@/components/ui/button";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/ui/code-block";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useAuth } from "@/context/auth";
import { useDraftNavigation } from "@/context/drafts";
import { useWorkspace } from "@/context/workspace";
import { alipayApplicationUrl } from "@/lib/application-key";
import { compactDateTime, preciseDateTime, shortId } from "@/lib/format";
import { accountCollectionStatus, MANUAL_SCAN_UNAVAILABLE_LABEL } from "@/lib/labels";
import { siteBasePath } from "@/lib/scope";
import {
  AccountAppIdField,
  AccountQrZoomDialog,
  AccountReadinessList,
  accountReadinessItems,
  invalidateAccountQueries,
  validateAlipayAppId,
} from "@/pages/accounts-page";
import { decodeQrImage, qrImageAccept } from "@/qr-image";
import { collectionCodeError } from "../../../src/shared/collection-code";

function accountForm(account: AlipayAccount | null) {
  return {
    name: account?.name ?? "",
    enabled: account?.enabled ?? true,
    app_id: account?.app_id ?? "",
    code_payload: account?.code_payload ?? "",
    platform_public_key: account?.platform_public_key ?? "",
    private_key: "",
  };
}

type AccountForm = ReturnType<typeof accountForm>;

const ACCOUNT_FIELD_KEYS = ["name", "app_id", "code_payload", "platform_public_key", "private_key"] as const;
type AccountFieldErrorKey = (typeof ACCOUNT_FIELD_KEYS)[number];
type AccountFieldErrors = Partial<Record<AccountFieldErrorKey, string>>;
type KeyAction = "generate" | "rotate" | "discard" | "activate";

type AccountModal =
  | { kind: "publicKey" }
  | { kind: "qrZoom" }
  | { kind: "rotateKey"; revision: number; fingerprint: string }
  | { kind: "activateKey"; revision: number; changeId: string }
  | { kind: "delete"; revision: number };

function historyIndex(): number {
  if (typeof window === "undefined") return 0;
  const state = window.history.state as { idx?: unknown } | null;
  return typeof state?.idx === "number" ? state.idx : 0;
}

function toastActionError(title: string, err: unknown) {
  toast.add({ title, description: err instanceof Error ? err.message : undefined, type: "error" });
}

function WithDisabledTooltip({ reason, children }: { reason: string | null; children: ReactNode }) {
  if (!reason) return children;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" tabIndex={0} />}>{children}</TooltipTrigger>
      <TooltipContent>{reason}</TooltipContent>
    </Tooltip>
  );
}

function PublicKeyCodeBlock({ title, value, maxHeight }: { title: string; value: string; maxHeight: string }) {
  return (
    <CodeBlock size="sm">
      <CodeBlockHeader>
        <CodeBlockTitle>{title}</CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton value={value} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent wrap className={maxHeight}>
        {value}
      </CodeBlockContent>
    </CodeBlock>
  );
}

export function AccountDetailPage() {
  const { accountId = "" } = useParams();
  return <AccountEditor key={accountId} accountId={accountId} />;
}

function AccountEditor({ accountId }: { accountId: string }) {
  const navigate = useNavigate();
  const { demoReadOnly } = useAuth();
  const { status } = useWorkspace();
  const qrFileRef = useRef<HTMLInputElement>(null);
  const [entryIdx] = useState(historyIndex);
  const canGoBack = entryIdx > 0;
  const handleBack = () => {
    const delta = entryIdx - historyIndex() - 1;
    void navigate(delta < 0 ? delta : -1);
  };
  const renderMobileBack = (className?: string) =>
    canGoBack ? (
      <div className={cn("sm:hidden", className)}>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="-ml-2 text-muted-foreground hover:text-foreground"
          onClick={handleBack}
        >
          <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
          返回上一页
        </Button>
      </div>
    ) : (
      <MobileBackLink to="/accounts" label="返回收款账号" className={className} />
    );

  const query = useQuery({
    queryKey: ["alipay-account", accountId],
    enabled: Boolean(accountId),
    queryFn: ({ signal }) => result(api.getAlipayAccount({ path: { accountId }, signal })),
  });

  const account = query.data?.data?.id === accountId ? query.data.data : null;
  const [base, setBase] = useState(account);
  const [form, setForm] = useState(() => accountForm(account));
  const [fieldErrors, setFieldErrors] = useState<AccountFieldErrors>({});
  const [editingPlatformKey, setEditingPlatformKey] = useState(false);
  const [decodingQr, setDecodingQr] = useState(false);

  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [keyAction, setKeyAction] = useState<KeyAction | null>(null);
  const keyBusy = keyAction !== null;
  const [modal, setModal] = useState<AccountModal | null>(null);
  const [activatePubKey, setActivatePubKey] = useState("");

  const closeModal = (kind: AccountModal["kind"]) =>
    setModal((prev) => (prev?.kind === kind ? null : prev));

  const closeActivateModal = () => {
    closeModal("activateKey");
    setActivatePubKey("");
  };

  const clearPrivateKey = () =>
    setForm((prev) => (prev.private_key ? { ...prev, private_key: "" } : prev));

  const qrDecodeAbortRef = useRef<AbortController | null>(null);
  const { allowNextNavigation } = useDraftNavigation();
  useEffect(() => () => qrDecodeAbortRef.current?.abort(), []);

  const syncFromAccount = (source: AlipayAccount) => {
    setBase(source);
    setForm(accountForm(source));
    setFieldErrors({});
    setEditingPlatformKey(false);
  };
  if (account && !base) syncFromAccount(account);

  const isDirty = Boolean(base && (
    form.name !== base.name ||
    form.enabled !== base.enabled ||
    form.app_id.trim() !== (base.app_id ?? "") ||
    form.code_payload.trim() !== (base.code_payload ?? "") ||
    form.platform_public_key.trim() !== (base.platform_public_key ?? "") ||
    (!base.application_public_key && form.private_key.trim())
  ));
  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;

  // An imported private key no longer applies once the server has an application key.
  // Only our own key operation may advance the revision of a dirty draft.
  const syncKeys = (source: AlipayAccount, previousRevision?: number) => {
    if (source.application_public_key) clearPrivateKey();
    setBase((prev) => prev && ({
      ...prev,
      revision: prev.revision === previousRevision ? source.revision : prev.revision,
      application_public_key: source.application_public_key || prev.application_public_key,
    }));
  };

  useEffect(() => {
    if (!account) return;
    if (!isDirty) syncFromAccount(account);
    else if (account.application_public_key) syncKeys(account);
  }, [account?.revision]);

  const applyAccount = (updated: AlipayAccount, previousRevision?: number) => {
    queryClient.setQueryData(["alipay-account", updated.id], { data: updated });
    if (updated.id === accountId) {
      if (previousRevision !== undefined && isDirtyRef.current) syncKeys(updated, previousRevision);
      else syncFromAccount(updated);
    }
    void invalidateAccountQueries();
  };

  const trimmedCodePayload = form.code_payload.trim();
  const qrValidationError = trimmedCodePayload ? collectionCodeError(trimmedCodePayload) : null;
  const appIdFormatError = validateAlipayAppId(form.app_id);
  const effectiveAppIdError = appIdFormatError ?? fieldErrors.app_id ?? null;
  const effectiveQrError = qrValidationError ?? fieldErrors.code_payload ?? null;

  const updateField = <K extends keyof AccountForm>(
    field: K,
    value: AccountForm[K],
    clearError = true,
  ) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    const key: keyof AccountForm = field;
    if (clearError && key !== "enabled") {
      setFieldErrors((prev) => prev[key] ? { ...prev, [key]: undefined } : prev);
    }
  };

  const handleSave = async () => {
    if (!account) return;
    const trimmedName = form.name.trim();
    const nextErrors: AccountFieldErrors = {};
    if (!trimmedName) nextErrors.name = "请输入账号备注名称。";
    if (appIdFormatError) nextErrors.app_id = appIdFormatError;
    if (qrValidationError) nextErrors.code_payload = qrValidationError;
    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      if (nextErrors.name) {
        toast.add({ title: "请输入账号备注名称", type: "warning" });
      } else if (nextErrors.app_id) {
        toast.add({ title: "开放平台 AppID 格式无效", description: nextErrors.app_id, type: "warning" });
      } else if (nextErrors.code_payload) {
        toast.add({ title: "收款码链接格式无效", description: nextErrors.code_payload, type: "error" });
      }
      return;
    }
    setFieldErrors({});
    setSaving(true);
    try {
      const res = await result(
        api.updateAlipayAccount({
          path: { accountId: account.id },
          body: {
            revision: base?.revision ?? account.revision,
            name: trimmedName,
            enabled: form.enabled,
            environment: "PRODUCTION",
            app_id: form.app_id.trim() || null,
            code_payload: trimmedCodePayload || null,
            platform_public_key: form.platform_public_key.trim() || null,
            ...(!account.application_public_key && form.private_key.trim()
              ? { private_key: form.private_key.trim() }
              : {}),
          },
        }),
      );
      applyAccount(res.data);
      toast.add({ title: "收款账号配置已保存", type: "success" });
    } catch (err) {
      if (err instanceof ApiError) {
        const mapped: AccountFieldErrors = {};
        for (const key of ACCOUNT_FIELD_KEYS) {
          const msg = err.fields[key];
          if (msg) mapped[key] = msg;
        }
        if (mapped.platform_public_key) setEditingPlatformKey(true);
        if (err.code === "alipay_account_app_conflict" && !mapped.app_id) {
          mapped.app_id = err.message;
        }
        if (Object.keys(mapped).length > 0) setFieldErrors(mapped);
      }
      toastActionError("保存失败", err);
    } finally {
      setSaving(false);
    }
  };

  const handleDecodeQrFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    qrDecodeAbortRef.current?.abort();
    const controller = new AbortController();
    qrDecodeAbortRef.current = controller;
    setDecodingQr(true);
    try {
      const decoded = await decodeQrImage(file, controller.signal);
      if (controller.signal.aborted) return;
      updateField("code_payload", decoded, false);
      toast.add({ title: "已识别收款码，请保存更改", type: "success" });
    } catch (err) {
      if (controller.signal.aborted) return;
      toastActionError("二维码识别失败", err);
    } finally {
      if (qrDecodeAbortRef.current === controller) {
        qrDecodeAbortRef.current = null;
        setDecodingQr(false);
      }
    }
  };

  const handleCheck = async () => {
    if (!account) return;
    setChecking(true);
    try {
      const res = await result(api.checkAlipayAccount({ path: { accountId: account.id }, body: {} }));
      toast.add({
        title: res.data.ok ? "连接验证通过" : "连接验证失败",
        description: res.data.message,
        type: res.data.ok ? "success" : "warning",
      });
      await Promise.all([query.refetch(), invalidateAccountQueries()]);
    } catch (err) {
      toastActionError("检测失败", err);
    } finally {
      setChecking(false);
    }
  };

  const handleScan = async () => {
    if (!account) return;
    setScanning(true);
    try {
      await result(api.requestLedgerScan({ body: { alipay_account_id: account.id } }));
      toast.add({ title: "已提交即时查账", type: "success" });
      await refreshOperationalData();
    } catch (err) {
      toastActionError("查账失败", err);
    } finally {
      setScanning(false);
    }
  };

  const runKeyAction = async (
    action: KeyAction,
    previousRevision: number,
    errorTitle: string,
    request: () => Promise<AlipayAccountEnvelope>,
  ): Promise<AlipayAccount | null> => {
    setKeyAction(action);
    try {
      const res = await request();
      applyAccount(res.data, previousRevision);
      return res.data;
    } catch (err) {
      toastActionError(errorTitle, err);
      return null;
    } finally {
      setKeyAction(null);
    }
  };

  const handleGenerateKey = async () => {
    if (!account) return;
    const rev = base?.revision ?? account.revision;
    const updated = await runKeyAction("generate", rev, "生成密钥失败", () =>
      result(api.generateAlipayAccountApplicationKey({ path: { accountId: account.id }, body: { revision: rev } })),
    );
    if (!updated) return;
    if (accountId === updated.id) clearPrivateKey();
    toast.add({ title: "已生成新的应用密钥对", type: "success" });
  };

  const handleStartRotateKey = async () => {
    const target = modal?.kind === "rotateKey" ? modal : null;
    const fingerprint = target?.fingerprint ?? account?.application_key_fingerprint;
    if (!account || !fingerprint) return;
    const changeId =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const rev = target?.revision ?? base?.revision ?? account.revision;
    const updated = await runKeyAction("rotate", rev, "更换密钥失败", () =>
      result(api.regenerateAlipayAccountApplicationKey({
        path: { accountId: account.id },
        body: { revision: rev, change_id: changeId, base_fingerprint: fingerprint },
      })),
    );
    if (!updated) return;
    if (accountId === updated.id) closeModal("rotateKey");
    toast.add({
      title: updated.pending_application_key ? "已生成待启用新密钥" : "已更换应用密钥对",
      description: updated.pending_application_key
        ? "请先将新应用公钥上传至支付宝开放平台，再点击「验证并启用」。"
        : undefined,
      type: "success",
    });
  };

  const handleDiscardPending = async () => {
    if (!account?.pending_application_key) return;
    const rev = base?.revision ?? account.revision;
    const changeId = account.pending_application_key.change_id;
    const updated = await runKeyAction("discard", rev, "放弃失败", () =>
      result(api.discardAlipayAccountApplicationKey({
        path: { accountId: account.id },
        body: { revision: rev, change_id: changeId },
      })),
    );
    if (updated) toast.add({ title: "已放弃待启用密钥变更", type: "success" });
  };

  const handleActivatePending = async () => {
    const target = modal?.kind === "activateKey" ? modal : null;
    const changeId = target?.changeId ?? account?.pending_application_key?.change_id;
    if (!account || !changeId || !activatePubKey.trim()) return;
    const rev = target?.revision ?? base?.revision ?? account.revision;
    const updated = await runKeyAction("activate", rev, "验证启用失败", () =>
      result(api.activateAlipayAccountApplicationKey({
        path: { accountId: account.id },
        body: { revision: rev, change_id: changeId, platform_public_key: activatePubKey.trim() },
      })),
    );
    if (!updated) return;
    if (accountId === updated.id) {
      const platform_public_key = updated.platform_public_key ?? "";
      setForm((prev) => ({ ...prev, platform_public_key, private_key: "" }));
      setBase((prev) => prev && { ...prev, platform_public_key, application_public_key: updated.application_public_key });
      closeActivateModal();
    }
    toast.add({ title: "新应用密钥验证通过并已启用", type: "success" });
  };

  const handleDelete = async () => {
    if (!account) return;
    const revision = modal?.kind === "delete" ? modal.revision : base?.revision ?? account.revision;
    setDeleting(true);
    try {
      await result(api.deleteAlipayAccount({ path: { accountId: account.id }, body: { revision } }));
      const deletedId = account.id;
      toast.add({ title: `已删除账号「${account.name}」`, type: "success" });
      allowNextNavigation();
      void navigate("/accounts", { replace: true });
      queryClient.removeQueries({ queryKey: ["alipay-account", deletedId] });
      void invalidateAccountQueries();
    } catch (err) {
      toastActionError("删除失败", err);
    } finally {
      setDeleting(false);
    }
  };

  if (query.isPending) {
    return (
      <PageShell width="md">
        <Skeleton className="h-12 w-56 rounded-lg" />
        <Skeleton className="h-52 w-full rounded-lg" />
        <Skeleton className="h-52 w-full rounded-lg" />
      </PageShell>
    );
  }

  if (query.error || !account) {
    return (
      <PageShell width="md">
        {renderMobileBack()}
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      </PageShell>
    );
  }

  const pendingKey = account.pending_application_key;
  const isLegacySandbox = account.environment === "SANDBOX";
  const inputDisabled = demoReadOnly || saving || isLegacySandbox;
  const mutationBusy = saving || keyBusy || deleting;
  const readiness = accountReadinessItems(account);
  const missingReadiness = readiness.filter((r) => !r.done);
  const globalManualScan = status?.ledger.manual_scan;
  const useGlobalScan =
    globalManualScan &&
    !globalManualScan.available &&
    (globalManualScan.unavailable_reason === "demo_read_only" ||
      globalManualScan.unavailable_reason === "database_unavailable");
  const manualScan = useGlobalScan ? globalManualScan : (account.manual_scan ?? globalManualScan);
  const globalScanInFlight = Boolean(
    manualScan?.request?.state === "WAITING" ||
      manualScan?.request?.state === "RUNNING" ||
      (!account.manual_scan && status?.ledger.in_flight),
  );
  const globalScanBlocked =
    manualScan && !manualScan.available
      ? (MANUAL_SCAN_UNAVAILABLE_LABEL[manualScan.unavailable_reason ?? ""] ?? "当前暂不可手动查账")
      : null;
  const checkReason =
    manualScan?.unavailable_reason === "demo_read_only"
      ? "本地演示环境未连接支付宝，无法检测连接"
      : null;
  const scanReason = !account.enabled ? "账号已停用，启用后可手动查账" : globalScanBlocked;
  const platformKeyUnchanged = Boolean(
    account.platform_public_key && form.platform_public_key.trim() === account.platform_public_key,
  );
  const subtitleItems: Array<{ key: string; text: string; title?: string }> = [];
  if (account.health?.last_success_at) {
    subtitleItems.push({
      key: "sync",
      text: `最近同步 ${compactDateTime(account.health.last_success_at)}`,
      title: preciseDateTime(account.health.last_success_at),
    });
  }
  if (account.last_check?.ok) {
    subtitleItems.push({
      key: "check",
      text: `最近检测通过（${preciseDateTime(account.last_check.checked_at)}）`,
    });
  }
  if (account.sites.length > 0) {
    subtitleItems.push({
      key: "sites",
      text: `绑定 ${account.sites.length} 个网站`,
    });
  }

  return (
    <PageShell width="md">
      <div data-private-surface="" className="flex flex-col gap-6">
        <DetailPageHeader
          backTo="/accounts"
          backLabel="返回收款账号"
          title={account.name}
          badge={
            <StatusPill spec={accountCollectionStatus(account)} />
          }
          subtitle={
            <>
              {subtitleItems.map((item, index) => (
                <Fragment key={item.key}>
                  {index > 0 && (
                    <span
                      aria-hidden="true"
                      className="inline-block size-0.5 shrink-0 rounded-full bg-muted-foreground/55"
                    />
                  )}
                  <span className="text-xs tabular-nums" title={item.title}>
                    {item.text}
                  </span>
                </Fragment>
              ))}
            </>
          }
          actions={
            !demoReadOnly && account.configured && !isLegacySandbox ? (
              <>
                <WithDisabledTooltip reason={checkReason}>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={checking || Boolean(checkReason)}
                    onClick={() => void handleCheck()}
                  >
                    {checking ? (
                      <Spinner data-icon="inline-start" aria-hidden="true" />
                    ) : (
                      <CheckCircle2Icon data-icon="inline-start" aria-hidden="true" />
                    )}
                    测试连接
                  </Button>
                </WithDisabledTooltip>
                <WithDisabledTooltip reason={scanReason}>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={scanning || globalScanInFlight || Boolean(scanReason)}
                    onClick={() => void handleScan()}
                  >
                    <ButtonBusyContent
                      pending={scanning || globalScanInFlight}
                      pendingLabel="查账中…"
                    >
                      <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
                      立即查账
                    </ButtonBusyContent>
                  </Button>
                </WithDisabledTooltip>
              </>
            ) : undefined
          }
        />

        {isLegacySandbox && (
          <Alert variant="destructive">
            <AlertTitle>旧版沙箱账号已停止支持</AlertTitle>
            <AlertDescription>
              此账号仅供查阅。请添加正式收款账号，并重新绑定网站。
            </AlertDescription>
          </Alert>
        )}

        {account.last_check && !account.last_check.ok && (
          <Alert variant="destructive">
            <AlertTitle className="tabular-nums">
              连接检测异常（{preciseDateTime(account.last_check.checked_at)}）
            </AlertTitle>
            <AlertDescription className="wrap-anywhere">
              {account.last_check.message}
            </AlertDescription>
          </Alert>
        )}

        {missingReadiness.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-warning-foreground/25 bg-warning/15 px-4 py-3 text-xs">
            <span className="font-medium text-foreground tabular-nums">
              还差 {missingReadiness.length} 项配置即可启用自动查账
            </span>
            <AccountReadinessList items={readiness} linked />
          </div>
        )}

        <div className="flex flex-col border-t border-border/75 pt-4">
          <SettingsSectionRow
            title="账号信息"
          >
            <FieldGroup>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field data-invalid={Boolean(fieldErrors.name) || undefined}>
                  <FieldLabel htmlFor="ac-name">备注名称</FieldLabel>
                  <Input
                    id="ac-name"
                    maxLength={80}
                    value={form.name}
                    disabled={inputDisabled}
                    aria-invalid={Boolean(fieldErrors.name) || undefined}
                    onChange={(e) => updateField("name", e.target.value)}
                  />
                  {fieldErrors.name && <FieldError>{fieldErrors.name}</FieldError>}
                </Field>
                <AccountAppIdField
                  id="ac-appid"
                  label="开放平台 AppID"
                  value={form.app_id}
                  disabled={inputDisabled}
                  error={effectiveAppIdError}
                  onChange={(next) => updateField("app_id", next)}
                />
              </div>
              <Field
                orientation="horizontal"
                className="items-center justify-between rounded-lg border bg-card px-4 py-3"
              >
                <div className="flex flex-col gap-0.5">
                  <FieldLabel htmlFor="ac-enabled" className="text-[13.5px] font-medium">
                    启用该账号
                  </FieldLabel>
                  <span className="text-xs text-muted-foreground">
                    停用后暂停自动查账，不再分配新订单。
                  </span>
                </div>
                <Switch
                  id="ac-enabled"
                  checked={form.enabled}
                  disabled={inputDisabled}
                  onCheckedChange={(c) => updateField("enabled", Boolean(c))}
                />
              </Field>
            </FieldGroup>
          </SettingsSectionRow>

          <SettingsSectionRow
            title="个人收款码"
            description="上传收款码图片，或粘贴 qr.alipay.com 链接。"
          >
            <Field data-invalid={Boolean(effectiveQrError) || undefined}>
              <FieldLabel htmlFor="ac-qr">收款码链接</FieldLabel>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <Input
                    id="ac-qr"
                    value={form.code_payload}
                    disabled={inputDisabled}
                    aria-invalid={Boolean(effectiveQrError) || undefined}
                    onChange={(e) => updateField("code_payload", e.target.value)}
                    placeholder="https://qr.alipay.com/fkx…"
                    className="font-mono text-xs"
                  />
                  <div className="flex items-center gap-2">
                    <Input
                      ref={qrFileRef}
                      type="file"
                      accept={qrImageAccept}
                      className="hidden"
                      aria-label="上传收款码图片"
                      disabled={inputDisabled || decodingQr}
                      onChange={(e) => void handleDecodeQrFile(e)}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={inputDisabled || decodingQr}
                      onClick={() => qrFileRef.current?.click()}
                    >
                      <ButtonBusyContent pending={decodingQr} pendingLabel="识别中…">
                        <UploadIcon data-icon="inline-start" aria-hidden="true" />
                        从图片识别
                      </ButtonBusyContent>
                    </Button>
                    {form.code_payload && !demoReadOnly && (
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        className="text-muted-foreground hover:text-foreground"
                        disabled={inputDisabled}
                        onClick={() => updateField("code_payload", "", false)}
                      >
                        清空
                      </Button>
                    )}
                  </div>
                  {effectiveQrError && <FieldError>{effectiveQrError}</FieldError>}
                </div>
                {trimmedCodePayload && !effectiveQrError && (
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label="放大预览收款码"
                    onClick={() => setModal({ kind: "qrZoom" })}
                    className="h-auto shrink-0 self-start rounded-lg border bg-white p-2 hover:bg-white hover:ring-2 hover:ring-ring/40"
                  >
                    <QrCode
                      value={trimmedCodePayload}
                      className="size-20"
                      label="收款码预览"
                      decorative
                    />
                  </Button>
                )}
              </div>
            </Field>
          </SettingsSectionRow>

          <SettingsSectionRow
            title="应用密钥与验签"
            description={
              <>
                私钥加密保存在服务器，无法查看原文。
                <a
                  href={alipayApplicationUrl(form.app_id || account.app_id)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ml-1 inline-flex items-center gap-0.5 text-foreground underline underline-offset-4 hover:opacity-80"
                >
                  支付宝开放平台
                  <ExternalLinkIcon className="size-3" aria-hidden="true" />
                </a>
              </>
            }
          >
            <div id="ac-keys" className="flex flex-col gap-4">
              <div className="flex flex-col gap-3 rounded-lg border bg-card px-4 py-3.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                <div className="flex min-w-0 max-w-full flex-col gap-0.5">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <KeyRoundIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span>
                      {account.application_public_key ? "应用公钥已配置" : "尚未生成应用密钥对"}
                    </span>
                  </div>
                  {account.application_key_fingerprint && (
                    <span className="inline-flex min-w-0 max-w-full items-center gap-1 text-xs text-muted-foreground">
                      <span className="shrink-0">指纹</span>
                      <CopyText
                        subtle
                        value={account.application_key_fingerprint}
                        label="密钥指纹"
                        truncate
                        className="min-w-0 max-w-full text-xs"
                      />
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
                  {account.application_public_key && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setModal({ kind: "publicKey" })}
                    >
                      查看公钥
                    </Button>
                  )}
                  {!demoReadOnly && !pendingKey && !isLegacySandbox && (
                    <Button
                      type="button"
                      variant={account.application_public_key ? "outline" : "default"}
                      size="sm"
                      disabled={mutationBusy}
                      onClick={() => {
                        if (account.application_public_key && account.application_key_fingerprint) {
                          setModal({
                            kind: "rotateKey",
                            revision: base?.revision ?? account.revision,
                            fingerprint: account.application_key_fingerprint,
                          });
                        } else {
                          void handleGenerateKey();
                        }
                      }}
                    >
                      <ButtonBusyContent pending={keyAction === "generate"}>
                        {account.application_public_key ? "更换密钥对" : "生成密钥对"}
                      </ButtonBusyContent>
                    </Button>
                  )}
                </div>
              </div>

              {pendingKey && (
                <div className="flex flex-col gap-3 rounded-lg border border-warning-foreground/30 bg-muted/45 p-4">
                  <div className="flex flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusPill label="待启用新密钥" tone="warning" size="xs" />
                      <span className="text-xs text-muted-foreground tabular-nums">
                        指纹 <span className="font-mono">{shortId(pendingKey.fingerprint)}</span>
                      </span>
                    </div>
                    <ol className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5 text-xs text-muted-foreground">
                      {["复制下方新应用公钥", "上传至支付宝开放平台", "点击「验证并启用」粘贴支付宝公钥"].map(
                        (step, index) => (
                          <li key={step}>
                            <span className="font-mono font-medium text-foreground">{index + 1}.</span> {step}
                          </li>
                        ),
                      )}
                    </ol>
                  </div>
                  <PublicKeyCodeBlock title="新应用公钥" value={pendingKey.public_key} maxHeight="max-h-28" />
                  {!demoReadOnly && (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        disabled={mutationBusy}
                        onClick={() => {
                          setActivatePubKey("");
                          setModal({
                            kind: "activateKey",
                            revision: base?.revision ?? account.revision,
                            changeId: pendingKey.change_id,
                          });
                        }}
                      >
                        验证并启用
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={mutationBusy}
                        onClick={() => void handleDiscardPending()}
                      >
                        放弃变更
                      </Button>
                    </div>
                  )}
                </div>
              )}

              <FieldGroup>
                {account.platform_public_key && platformKeyUnchanged && !editingPlatformKey ? (
                  <div
                    id="ac-pub"
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3"
                  >
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-sm font-medium text-foreground">
                        支付宝公钥已配置
                      </span>
                      <span className="truncate font-mono text-xs text-muted-foreground">
                        {shortId(account.platform_public_key.replace(/-----[^-]+-----|\s+/g, ""))}
                      </span>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setEditingPlatformKey(true)}
                    >
                      {inputDisabled ? "查看" : "修改"}
                    </Button>
                  </div>
                ) : (
                  <Field data-invalid={Boolean(fieldErrors.platform_public_key) || undefined}>
                    <div className="flex items-center justify-between gap-2">
                      <FieldLabel htmlFor="ac-pub">支付宝公钥（用于验签）</FieldLabel>
                      {platformKeyUnchanged && !fieldErrors.platform_public_key && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          className="text-muted-foreground"
                          onClick={() => setEditingPlatformKey(false)}
                        >
                          收起
                        </Button>
                      )}
                    </div>
                    <Textarea
                      id="ac-pub"
                      rows={3}
                      value={form.platform_public_key}
                      disabled={inputDisabled}
                      aria-invalid={Boolean(fieldErrors.platform_public_key) || undefined}
                      onChange={(e) => updateField("platform_public_key", e.target.value)}
                      placeholder="粘贴支付宝开放平台提供的支付宝公钥（支持纯 Base64 或 PEM）…"
                      className="font-mono text-xs"
                    />
                    {fieldErrors.platform_public_key ? (
                      <FieldError>{fieldErrors.platform_public_key}</FieldError>
                    ) : (
                      <FieldDescription>
                        在支付宝开放平台上传应用公钥后获取「支付宝公钥」，注意不是应用公钥。
                      </FieldDescription>
                    )}
                  </Field>
                )}

                {!account.application_public_key && !demoReadOnly && (
                  <Field data-invalid={Boolean(fieldErrors.private_key) || undefined}>
                    <FieldLabel htmlFor="ac-priv">导入应用私钥（可选）</FieldLabel>
                    <Textarea
                      id="ac-priv"
                      rows={3}
                      value={form.private_key}
                      disabled={inputDisabled}
                      aria-invalid={Boolean(fieldErrors.private_key) || undefined}
                      onChange={(e) => updateField("private_key", e.target.value)}
                      placeholder="粘贴已有 RSA2 应用私钥（PKCS#8 / PKCS#1 PEM 或纯 Base64）"
                      className="font-mono text-xs"
                    />
                    {fieldErrors.private_key && <FieldError>{fieldErrors.private_key}</FieldError>}
                    <FieldDescription>仅首次配置可导入。更换私钥请用「更换密钥对」。</FieldDescription>
                  </Field>
                )}
              </FieldGroup>
            </div>
          </SettingsSectionRow>

          <SettingsSectionRow title="已绑定网站">
            {account.sites.length === 0 ? (
              <p className="text-sm text-muted-foreground">暂无业务网站使用此账号收款。</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {account.sites.map((s) => (
                  <Badge
                    key={s.client_id}
                    variant="secondary"
                    title={s.name}
                    className="h-7 max-w-full truncate px-3 text-xs font-normal hover:bg-secondary/80"
                    render={<Link to={`${siteBasePath(s.client_id)}/settings/collection`} />}
                  >
                    {s.name}
                  </Badge>
                ))}
              </div>
            )}
          </SettingsSectionRow>

          {!demoReadOnly && (
            <SettingsSectionRow
              title={<span className="text-danger-foreground">危险操作</span>}
            >
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger-foreground/25 bg-danger/10 px-4 py-3.5">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-[13.5px] font-medium text-foreground">删除此收款账号</span>
                  <span className="text-xs text-muted-foreground">
                    {account.deletable
                      ? "删除后无法恢复，本地加密私钥将一并销毁。"
                      : "请先在各网站解绑此账号，等待相关业务处理完毕。"}
                  </span>
                </div>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={!account.deletable || mutationBusy}
                  onClick={() => setModal({ kind: "delete", revision: base?.revision ?? account.revision })}
                >
                  <Trash2Icon data-icon="inline-start" aria-hidden="true" />
                  删除收款账号
                </Button>
              </div>
            </SettingsSectionRow>
          )}
        </div>

        {renderMobileBack("border-t border-border/75 pt-4")}

        <DirtyBar
          dirty={isDirty && !demoReadOnly}
          saving={saving}
          disabled={Boolean(qrValidationError) || keyBusy || deleting}
          message="账号配置有未保存的更改"
          onSave={() => void handleSave()}
          onReset={() => syncFromAccount(account)}
        />

        <Dialog
          open={modal?.kind === "publicKey"}
          onOpenChange={(open) => !open && closeModal("publicKey")}
        >
          <DialogContent data-private-surface="" className="sm:max-w-xl">
            <DialogHeader className="min-w-0 pr-8">
              <DialogTitle className="leading-snug">当前应用公钥</DialogTitle>
              <DialogDescription>
                将此公钥配置到支付宝开放平台对应应用的接口加签方式中。
              </DialogDescription>
            </DialogHeader>
            {account.application_public_key && (
              <PublicKeyCodeBlock title="RSA2 应用公钥" value={account.application_public_key} maxHeight="max-h-56" />
            )}
            <DialogFooter showCloseButton />
          </DialogContent>
        </Dialog>

        <Dialog
          open={modal?.kind === "activateKey"}
          onOpenChange={(open) => !keyBusy && !open && closeActivateModal()}
        >
          <DialogContent data-private-surface="" className="sm:max-w-lg">
            <DialogHeader className="min-w-0 pr-8">
              <DialogTitle className="leading-snug">验证并启用新应用密钥</DialogTitle>
              <DialogDescription>
                验证通过后才会切换密钥。验证失败时，PerPay 继续使用原密钥。
              </DialogDescription>
            </DialogHeader>
            <Field>
              <FieldLabel htmlFor="act-pub">支付宝公钥 *</FieldLabel>
              <Textarea
                id="act-pub"
                rows={4}
                value={activatePubKey}
                disabled={keyBusy}
                onChange={(e) => setActivatePubKey(e.target.value)}
                placeholder="粘贴支付宝返回的新支付宝公钥…"
                className="font-mono text-xs"
              />
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={keyBusy} onClick={closeActivateModal}>
                取消
              </Button>
              <Button
                type="button"
                disabled={keyBusy || !activatePubKey.trim()}
                onClick={() => void handleActivatePending()}
              >
                <ButtonBusyContent pending={keyAction === "activate"}>验证并启用</ButtonBusyContent>
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <AccountQrZoomDialog
          open={modal?.kind === "qrZoom"}
          onOpenChange={(open) => !open && closeModal("qrZoom")}
          accountName={account.name}
          description="扫码核对目标收款账号是否正确。"
          payload={trimmedCodePayload && !qrValidationError ? trimmedCodePayload : null}
          qrLabel="收款码放大预览"
        />

        <ConfirmDialog
          open={modal?.kind === "rotateKey"}
          onOpenChange={(open) => !open && closeModal("rotateKey")}
          title="更换应用密钥对"
          description="生成后，请先将新应用公钥上传至支付宝开放平台，再点「验证并启用」。在此之前，PerPay 仍使用原密钥。"
          summary={<span>{account.name}{account.app_id && ` · AppID ${account.app_id}`}</span>}
          confirmLabel="生成新密钥"
          pending={keyAction === "rotate"}
          onConfirm={handleStartRotateKey}
        />

        <ConfirmDialog
          open={modal?.kind === "delete"}
          onOpenChange={(open) => !open && closeModal("delete")}
          title={`删除收款账号「${account.name}」`}
          description="确认删除此收款账号及其本地加密私钥？"
          confirmLabel="确认删除"
          destructive
          pending={deleting}
          onConfirm={handleDelete}
        />
      </div>
    </PageShell>
  );
}
