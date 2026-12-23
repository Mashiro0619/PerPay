import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router";
import {
  ArrowLeftIcon,
  CheckCircle2Icon,
  CircleDashedIcon,
  ExternalLinkIcon,
  KeyRoundIcon,
  PlusIcon,
  QrCodeIcon,
  RefreshCwIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { cn } from "cn";
import {
  api,
  ApiError,
  queryClient,
  refreshOperationalData,
  result,
  type AlipayAccount,
  type AlipayFixedAmountCode,
} from "@/api/client";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyText } from "@/components/copy-text";
import { DetailPageHeader, SettingsSectionRow } from "@/components/detail-layout";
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
import { accountsKey, statusKey, useWorkspace } from "@/context/workspace";
import { alipayApplicationUrl } from "@/lib/application-key";
import { compactDateTime, money, preciseDateTime, shortId } from "@/lib/format";
import { MANUAL_SCAN_UNAVAILABLE_LABEL } from "@/lib/labels";
import { siteBasePath } from "@/lib/scope";
import { accountReadinessItems } from "@/pages/accounts-page";
import { decodeQrImage, qrImageAccept } from "@/qr-image";
import { accountCollectionStatus } from "@/lib/labels";
import { collectionCodeError, collectionCodeId } from "../../../src/shared/collection-code";

const MAX_FIXED_AMOUNT_CODES = 100;
const MAX_FIXED_AMOUNT_CENTS = 100_000_000;

interface FixedCodeDraftRow {
  readonly key: string;
  readonly amountInput: string;
  readonly codePayload: string;
}

function centsToAmountInput(cents: number): string {
  return (cents / 100).toFixed(2);
}

function parseFixedAmountInput(raw: string): { cents: number | null; error: string | null } {
  const trimmed = raw.trim().replace(/^[¥￥\s]+/, "");
  if (!trimmed) return { cents: null, error: "请输入固定金额。" };
  if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) {
    return { cents: null, error: "请输入有效的人民币金额（最多两位小数）。" };
  }
  const [whole = "0", fraction = ""] = trimmed.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents < 1) {
    return { cents: null, error: "固定金额必须大于等于 0.01 元。" };
  }
  if (cents > MAX_FIXED_AMOUNT_CENTS) {
    return { cents: null, error: "固定金额不能超过 1,000,000 元。" };
  }
  return { cents, error: null };
}

function canonicalFixedCodesSignature(codes: readonly AlipayFixedAmountCode[] | undefined): string {
  return [...(codes ?? [])]
    .sort((a, b) => a.amount_cents - b.amount_cents)
    .map((item) => `${item.amount_cents}\t${item.code_payload.trim()}`)
    .join("\n");
}

function historyIndex(): number {
  if (typeof window === "undefined") return 0;
  const state = window.history.state as { idx?: unknown } | null;
  return typeof state?.idx === "number" ? state.idx : 0;
}

export function AccountDetailPage() {
  const { accountId = "" } = useParams();
  const navigate = useNavigate();
  const { demoReadOnly } = useAuth();
  const { status } = useWorkspace();
  const qrFileRef = useRef<HTMLInputElement>(null);
  const fixedBatchFileRef = useRef<HTMLInputElement>(null);
  const fixedRowFileRef = useRef<HTMLInputElement>(null);
  const fixedRowDecodeTargetRef = useRef<string | null>(null);
  const pendingFocusFixedRowRef = useRef<{ key: string; onlyIfEmpty: boolean } | null>(null);
  const fixedRowSeqRef = useRef(0);
  const nextFixedRowKey = () => `fixed-${++fixedRowSeqRef.current}`;
  const toFixedDraftRows = (codes: readonly AlipayFixedAmountCode[] | undefined): FixedCodeDraftRow[] =>
    [...(codes ?? [])]
      .sort((a, b) => a.amount_cents - b.amount_cents)
      .map((item) => ({
        key: nextFixedRowKey(),
        amountInput: centsToAmountInput(item.amount_cents),
        codePayload: item.code_payload,
      }));
  const entryIdxRef = useRef<{ accountId: string; idx: number } | null>(null);
  if (entryIdxRef.current?.accountId !== accountId) {
    entryIdxRef.current = { accountId, idx: historyIndex() };
  }
  const canGoBack = entryIdxRef.current.idx > 0;
  const handleBack = () => {
    const entryIdx = entryIdxRef.current?.idx ?? 0;
    if (entryIdx <= 0) {
      void navigate("/accounts");
      return;
    }
    const delta = entryIdx - historyIndex() - 1;
    void navigate(delta < 0 ? delta : -1);
  };
  const mobileBackButton = canGoBack ? (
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
  ) : (
    <Button
      variant="ghost"
      size="xs"
      className="-ml-2 text-muted-foreground hover:text-foreground"
      render={<Link to="/accounts" />}
      nativeButton={false}
    >
      <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
      返回收款账号
    </Button>
  );

  const query = useQuery({
    queryKey: ["alipay-account", accountId],
    enabled: Boolean(accountId),
    queryFn: ({ signal }) => result(api.getAlipayAccount({ path: { accountId }, signal })),
  });

  const account = query.data?.data ?? null;

  const [draftOwnerId, setDraftOwnerId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [appId, setAppId] = useState("");
  const [codePayload, setCodePayload] = useState("");
  const [fixedCodeRows, setFixedCodeRows] = useState<FixedCodeDraftRow[]>([]);
  const [fixedCodesSubmitted, setFixedCodesSubmitted] = useState(false);
  const [platformPublicKey, setPlatformPublicKey] = useState("");
  const [privateKey, setPrivateKey] = useState("");
  const [fieldErrors, setFieldErrors] = useState<
    Partial<
      Record<
        "name" | "app_id" | "code_payload" | "fixed_amount_codes" | "platform_public_key" | "private_key",
        string
      >
    >
  >({});
  const [decodingQr, setDecodingQr] = useState(false);
  const [decodingFixedTarget, setDecodingFixedTarget] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [keyAction, setKeyAction] = useState<"generate" | "rotate" | "discard" | "activate" | null>(
    null,
  );
  const keyBusy = keyAction !== null;
  const [rotateKeyOpen, setRotateKeyOpen] = useState(false);
  const [rotateKeyTarget, setRotateKeyTarget] = useState<{
    revision: number;
    fingerprint: string;
  } | null>(null);
  const [activateOpen, setActivateOpen] = useState(false);
  const [activateTarget, setActivateTarget] = useState<{
    revision: number;
    changeId: string;
  } | null>(null);
  const [activatePubKey, setActivatePubKey] = useState("");
  const [publicKeyOpen, setPublicKeyOpen] = useState(false);
  const [qrZoom, setQrZoom] = useState<{ title: string; payload: string } | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteRevision, setDeleteRevision] = useState<number | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [editingPlatformKey, setEditingPlatformKey] = useState(false);
  const [baseRevision, setBaseRevision] = useState<number | null>(null);
  const [baseValues, setBaseValues] = useState<{
    name: string;
    enabled: boolean;
    appId: string;
    codePayload: string;
    fixedCodesSignature: string;
    platformPublicKey: string;
    hasAppKey: boolean;
  } | null>(null);

  const snapshotAccountBase = (acc: AlipayAccount) => ({
    name: acc.name,
    enabled: acc.enabled,
    appId: acc.app_id ?? "",
    codePayload: acc.code_payload ?? "",
    fixedCodesSignature: canonicalFixedCodesSignature(acc.fixed_amount_codes),
    platformPublicKey: acc.platform_public_key ?? "",
    hasAppKey: Boolean(acc.application_public_key),
  });

  const lastAccountIdRef = useRef<string | null>(null);
  const activeIdRef = useRef(accountId);
  activeIdRef.current = accountId;
  const qrDecodeAbortRef = useRef<AbortController | null>(null);
  const fixedQrDecodeAbortRef = useRef<AbortController | null>(null);
  const { allowNextNavigation } = useDraftNavigation();
  const isDirtyRef = useRef(false);

  const cancelPendingQrDecodes = () => {
    qrDecodeAbortRef.current?.abort();
    qrDecodeAbortRef.current = null;
    fixedQrDecodeAbortRef.current?.abort();
    fixedQrDecodeAbortRef.current = null;
    fixedRowDecodeTargetRef.current = null;
    pendingFocusFixedRowRef.current = null;
    setDecodingQr(false);
    setDecodingFixedTarget(null);
  };

  const syncFromAccount = (acc: AlipayAccount) => {
    cancelPendingQrDecodes();
    setDraftOwnerId(acc.id);
    setBaseRevision(acc.revision);
    setBaseValues(snapshotAccountBase(acc));
    setName(acc.name);
    setEnabled(acc.enabled);
    setAppId(acc.app_id ?? "");
    setCodePayload(acc.code_payload ?? "");
    setFixedCodeRows(toFixedDraftRows(acc.fixed_amount_codes));
    setFixedCodesSubmitted(false);
    setPlatformPublicKey(acc.platform_public_key ?? "");
    setPrivateKey("");
    setFieldErrors({});
    setEditingPlatformKey(false);
  };

  useEffect(() => {
    setRotateKeyOpen(false);
    setRotateKeyTarget(null);
    setActivateOpen(false);
    setActivateTarget(null);
    setActivatePubKey("");
    setPublicKeyOpen(false);
    setQrZoom(null);
    setDeleteOpen(false);
    setDeleteRevision(null);
    setFieldErrors({});
    setFixedCodesSubmitted(false);
    setEditingPlatformKey(false);
  }, [accountId]);

  useEffect(() => {
    return () => {
      cancelPendingQrDecodes();
    };
  }, [accountId]);

  useEffect(() => {
    if (decodingFixedTarget !== null) return;
    const pending = pendingFocusFixedRowRef.current;
    if (!pending) return;
    const input = document.getElementById(`ac-fixed-amount-${pending.key}`);
    if (input instanceof HTMLInputElement && !input.disabled) {
      pendingFocusFixedRowRef.current = null;
      if (!pending.onlyIfEmpty || !input.value.trim()) {
        input.focus();
      }
    }
  }, [fixedCodeRows, decodingFixedTarget]);

  // Synchronously align form state with incoming account so warm-cache mounts &
  // account switches render immediately without a 1-frame <Skeleton> flash.
  if (account && draftOwnerId !== account.id) {
    setDraftOwnerId(account.id);
    setBaseRevision(account.revision);
    setBaseValues(snapshotAccountBase(account));
    setName(account.name);
    setEnabled(account.enabled);
    setAppId(account.app_id ?? "");
    setCodePayload(account.code_payload ?? "");
    setFixedCodeRows(toFixedDraftRows(account.fixed_amount_codes));
    setFixedCodesSubmitted(false);
    setPlatformPublicKey(account.platform_public_key ?? "");
    setPrivateKey("");
    setEditingPlatformKey(false);
  }

  const fixedCodesAnalysis = useMemo(() => {
    const generalCodeId = codePayload.trim() ? collectionCodeId(codePayload.trim()) : null;
    const amountCounts = new Map<number, number>();
    const codeIdCounts = new Map<string, number>();
    const parsedAmounts = new Map<string, { cents: number | null; error: string | null }>();

    for (const row of fixedCodeRows) {
      const parsed = parseFixedAmountInput(row.amountInput);
      parsedAmounts.set(row.key, parsed);
      if (parsed.cents !== null) {
        amountCounts.set(parsed.cents, (amountCounts.get(parsed.cents) ?? 0) + 1);
      }
      const trimmedPayload = row.codePayload.trim();
      const id = trimmedPayload && collectionCodeError(trimmedPayload) === null
        ? collectionCodeId(trimmedPayload)
        : null;
      if (id !== null) {
        codeIdCounts.set(id, (codeIdCounts.get(id) ?? 0) + 1);
      }
    }

    const rowErrors = new Map<
      string,
      {
        readonly cents: number | null;
        readonly amountError: string | null;
        readonly visibleAmountError: string | null;
        readonly payloadError: string | null;
        readonly visiblePayloadError: string | null;
      }
    >();
    const validCodes: AlipayFixedAmountCode[] = [];
    let summaryError: string | null =
      fixedCodeRows.length > MAX_FIXED_AMOUNT_CODES
        ? `固定金额收款码最多配置 ${MAX_FIXED_AMOUNT_CODES} 个。`
        : null;
    let hasAnyError = summaryError !== null;

    for (const row of fixedCodeRows) {
      const parsed = parsedAmounts.get(row.key) ?? { cents: null, error: "请输入固定金额。" };
      let amountError = parsed.error;
      if (!amountError && parsed.cents !== null && (amountCounts.get(parsed.cents) ?? 0) > 1) {
        amountError = "同一金额只能配置一个固定金额收款码。";
      }
      const amountMissing = !row.amountInput.trim();
      const visibleAmountError = amountError && (!amountMissing || fixedCodesSubmitted) ? amountError : null;

      const trimmedPayload = row.codePayload.trim();
      let payloadError: string | null = null;
      if (!trimmedPayload) {
        payloadError = "请输入或识别固定金额收款码链接。";
      } else {
        const formatErr = collectionCodeError(trimmedPayload);
        if (formatErr) {
          payloadError = formatErr;
        } else {
          const id = collectionCodeId(trimmedPayload);
          if (id !== null && generalCodeId !== null && id === generalCodeId) {
            payloadError = "固定金额收款码不能与通用收款码使用同一个支付宝收款码。";
          } else if (id !== null && (codeIdCounts.get(id) ?? 0) > 1) {
            payloadError = "同一账号内不能重复使用同一个支付宝收款码。";
          }
        }
      }
      const payloadMissing = !trimmedPayload;
      const visiblePayloadError =
        payloadError && (!payloadMissing || fixedCodesSubmitted) ? payloadError : null;

      rowErrors.set(row.key, {
        cents: parsed.cents,
        amountError,
        visibleAmountError,
        payloadError,
        visiblePayloadError,
      });

      if (amountError || payloadError) {
        hasAnyError = true;
        if (!summaryError) summaryError = amountError ?? payloadError;
      } else if (parsed.cents !== null) {
        validCodes.push({ amount_cents: parsed.cents, code_payload: trimmedPayload });
      }
    }

    const parsedCodes = hasAnyError
      ? null
      : [...validCodes].sort((a, b) => a.amount_cents - b.amount_cents);

    return {
      rowErrors,
      parsedCodes,
      summaryError,
      hasAnyError,
    };
  }, [codePayload, fixedCodeRows, fixedCodesSubmitted]);

  const isDirty = useMemo(() => {
    if (!account || !baseValues || draftOwnerId !== account.id || draftOwnerId !== accountId) return false;
    const fixedCodesDirty =
      fixedCodesAnalysis.parsedCodes === null
        ? true
        : canonicalFixedCodesSignature(fixedCodesAnalysis.parsedCodes) !== baseValues.fixedCodesSignature;
    return (
      name !== baseValues.name ||
      enabled !== baseValues.enabled ||
      appId.trim() !== baseValues.appId ||
      codePayload.trim() !== baseValues.codePayload ||
      fixedCodesDirty ||
      platformPublicKey.trim() !== baseValues.platformPublicKey ||
      (!baseValues.hasAppKey && privateKey.trim().length > 0)
    );
  }, [
    account,
    accountId,
    baseValues,
    draftOwnerId,
    name,
    enabled,
    appId,
    codePayload,
    fixedCodesAnalysis.parsedCodes,
    platformPublicKey,
    privateKey,
  ]);
  isDirtyRef.current = isDirty;

  useEffect(() => {
    if (!account) return;
    const changed = lastAccountIdRef.current !== account.id;
    lastAccountIdRef.current = account.id;
    if (changed || !isDirtyRef.current) {
      syncFromAccount(account);
    } else if (account.application_public_key) {
      setPrivateKey("");
      setBaseValues((prev) => (prev ? { ...prev, hasAppKey: true } : prev));
    }
  }, [account?.id, account?.revision]);

  const applyAccount = (
    updated: AlipayAccount,
    preserveDirty = false,
    expectedBaseRevision?: number,
  ) => {
    queryClient.setQueryData(["alipay-account", updated.id], { data: updated });
    if (activeIdRef.current === updated.id) {
      if (!preserveDirty || !isDirtyRef.current) {
        syncFromAccount(updated);
      } else {
        if (expectedBaseRevision !== undefined && baseRevision === expectedBaseRevision) {
          setBaseRevision(updated.revision);
        }
        if (updated.application_public_key) {
          setPrivateKey("");
          setBaseValues((prev) => (prev ? { ...prev, hasAppKey: true } : prev));
        }
      }
    }
    void queryClient.invalidateQueries({ queryKey: accountsKey });
    void queryClient.invalidateQueries({ queryKey: statusKey });
  };

  const qrValidationError = codePayload.trim() ? collectionCodeError(codePayload.trim()) : null;
  const appIdFormatError =
    appId.trim() && !/^[A-Za-z0-9._-]{1,64}$/.test(appId.trim())
      ? "AppID 只能包含字母、数字、点、下划线和连字符（1–64 位）。"
      : null;
  const effectiveAppIdError = appIdFormatError ?? fieldErrors.app_id ?? null;
  const effectiveQrError = qrValidationError ?? fieldErrors.code_payload ?? null;
  const clearFieldError = (key: keyof typeof fieldErrors) => {
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const handleSave = async () => {
    if (!account || decodingQr || decodingFixedTarget !== null) return;
    const trimmedName = name.trim();
    const nextErrors: typeof fieldErrors = {};
    if (!trimmedName) nextErrors.name = "请输入账号备注名称。";
    if (appIdFormatError) nextErrors.app_id = appIdFormatError;
    if (qrValidationError) nextErrors.code_payload = qrValidationError;
    if (fixedCodesAnalysis.hasAnyError) {
      setFixedCodesSubmitted(true);
      nextErrors.fixed_amount_codes =
        fixedCodesAnalysis.summaryError ?? "请检查固定金额收款码配置。";
    }
    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      if (nextErrors.name) {
        toast.add({ title: "请输入账号备注名称", type: "warning" });
      } else if (nextErrors.app_id) {
        toast.add({ title: "开放平台 AppID 格式无效", description: nextErrors.app_id, type: "warning" });
      } else if (nextErrors.code_payload) {
        toast.add({ title: "收款码链接格式无效", description: nextErrors.code_payload, type: "error" });
      } else if (nextErrors.fixed_amount_codes) {
        toast.add({
          title: "固定金额收款码配置无效",
          description: nextErrors.fixed_amount_codes,
          type: "warning",
        });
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
            revision: baseRevision ?? account.revision,
            name: trimmedName,
            enabled,
            environment: "PRODUCTION",
            app_id: appId.trim() || null,
            code_payload: codePayload.trim() || null,
            fixed_amount_codes: fixedCodesAnalysis.parsedCodes ?? [],
            platform_public_key: platformPublicKey.trim() || null,
            ...(!account.application_public_key && privateKey.trim()
              ? { private_key: privateKey.trim() }
              : {}),
          },
        }),
      );
      applyAccount(res.data);
      toast.add({ title: "收款账号配置已保存", type: "success" });
    } catch (err) {
      if (err instanceof ApiError) {
        const mapped: typeof fieldErrors = {};
        if (err.fields.name) mapped.name = err.fields.name;
        if (err.fields.app_id) mapped.app_id = err.fields.app_id;
        if (err.fields.code_payload) mapped.code_payload = err.fields.code_payload;
        const fixedFieldError =
          err.fields.fixed_amount_codes ??
          Object.entries(err.fields).find(([key]) => key.startsWith("fixed_amount_codes."))?.[1];
        if (fixedFieldError) mapped.fixed_amount_codes = fixedFieldError;
        if (err.fields.platform_public_key) {
          mapped.platform_public_key = err.fields.platform_public_key;
          setEditingPlatformKey(true);
        }
        if (err.fields.private_key) mapped.private_key = err.fields.private_key;
        if (err.code === "alipay_account_app_conflict" && !mapped.app_id) {
          mapped.app_id = err.message;
        }
        if (Object.keys(mapped).length > 0) setFieldErrors(mapped);
      }
      toast.add({
        title: "保存失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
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
    const targetAccountId = account?.id ?? accountId;
    setDecodingQr(true);
    try {
      const decoded = await decodeQrImage(file, controller.signal);
      if (controller.signal.aborted || activeIdRef.current !== targetAccountId) return;
      setCodePayload(decoded);
      clearFieldError("code_payload");
      clearFieldError("fixed_amount_codes");
      toast.add({ title: "已识别收款码，请保存更改", type: "success" });
    } catch (err) {
      if (controller.signal.aborted || activeIdRef.current !== targetAccountId) return;
      toast.add({
        title: "二维码识别失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      if (qrDecodeAbortRef.current === controller) {
        qrDecodeAbortRef.current = null;
        setDecodingQr(false);
      }
    }
  };

  const handleAddFixedRow = () => {
    if (decodingFixedTarget !== null || fixedCodeRows.length >= MAX_FIXED_AMOUNT_CODES) return;
    const rowKey = nextFixedRowKey();
    pendingFocusFixedRowRef.current = { key: rowKey, onlyIfEmpty: false };
    setFixedCodeRows((prev) => [...prev, { key: rowKey, amountInput: "", codePayload: "" }]);
    clearFieldError("fixed_amount_codes");
  };

  const handleUpdateFixedRow = (key: string, patch: Partial<Pick<FixedCodeDraftRow, "amountInput" | "codePayload">>) => {
    if (decodingFixedTarget === "batch" || decodingFixedTarget === key) return;
    setFixedCodeRows((prev) => prev.map((row) => (row.key === key ? { ...row, ...patch } : row)));
    clearFieldError("fixed_amount_codes");
  };

  const handleRemoveFixedRow = (key: string) => {
    if (decodingFixedTarget === "batch" || decodingFixedTarget === key) return;
    setFixedCodeRows((prev) => prev.filter((row) => row.key !== key));
    clearFieldError("fixed_amount_codes");
  };

  const handleDecodeFixedBatchFiles = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length === 0) return;
    const remainingSlots = MAX_FIXED_AMOUNT_CODES - fixedCodeRows.length;
    if (remainingSlots <= 0) {
      toast.add({ title: `固定金额收款码最多配置 ${MAX_FIXED_AMOUNT_CODES} 个`, type: "warning" });
      return;
    }
    const batch = files.slice(0, remainingSlots);
    const truncated = files.length > batch.length;
    fixedQrDecodeAbortRef.current?.abort();
    const controller = new AbortController();
    fixedQrDecodeAbortRef.current = controller;
    const targetAccountId = account?.id ?? accountId;
    setDecodingFixedTarget("batch");
    const added: FixedCodeDraftRow[] = [];
    let failedCount = 0;
    let firstError: string | undefined;
    try {
      for (const file of batch) {
        if (controller.signal.aborted || activeIdRef.current !== targetAccountId) return;
        try {
          const decoded = await decodeQrImage(file, controller.signal);
          if (controller.signal.aborted || activeIdRef.current !== targetAccountId) return;
          added.push({
            key: nextFixedRowKey(),
            amountInput: "",
            codePayload: decoded,
          });
        } catch (err) {
          if (controller.signal.aborted || activeIdRef.current !== targetAccountId) return;
          failedCount += 1;
          if (!firstError && err instanceof Error) firstError = err.message;
        }
      }
      if (added.length > 0) {
        pendingFocusFixedRowRef.current = { key: added[0]!.key, onlyIfEmpty: false };
        setFixedCodeRows((prev) => [...prev, ...added].slice(0, MAX_FIXED_AMOUNT_CODES));
        clearFieldError("fixed_amount_codes");
      }
      if (added.length > 0 && failedCount === 0) {
        toast.add({
          title:
            added.length === 1
              ? "已识别固定金额收款码，请填写对应金额后保存"
              : `已识别 ${added.length} 张固定金额收款码，请为每张二维码填写对应金额后保存`,
          description: truncated ? `超出 ${MAX_FIXED_AMOUNT_CODES} 个上限的图片已自动忽略。` : undefined,
          type: "success",
        });
      } else if (added.length > 0) {
        toast.add({
          title: `已识别 ${added.length} 张，${failedCount} 张识别失败`,
          description: firstError,
          type: "warning",
        });
      } else {
        toast.add({
          title: "二维码识别失败",
          description: firstError,
          type: "error",
        });
      }
    } finally {
      if (fixedQrDecodeAbortRef.current === controller) {
        fixedQrDecodeAbortRef.current = null;
        setDecodingFixedTarget(null);
      }
    }
  };

  const handleDecodeFixedRowFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    const rowKey = fixedRowDecodeTargetRef.current;
    fixedRowDecodeTargetRef.current = null;
    if (!file || !rowKey) return;
    fixedQrDecodeAbortRef.current?.abort();
    const controller = new AbortController();
    fixedQrDecodeAbortRef.current = controller;
    const targetAccountId = account?.id ?? accountId;
    setDecodingFixedTarget(rowKey);
    try {
      const decoded = await decodeQrImage(file, controller.signal);
      if (controller.signal.aborted || activeIdRef.current !== targetAccountId) return;
      pendingFocusFixedRowRef.current = { key: rowKey, onlyIfEmpty: true };
      setFixedCodeRows((prev) =>
        prev.map((row) =>
          row.key === rowKey
            ? {
                ...row,
                codePayload: decoded,
              }
            : row,
        ),
      );
      clearFieldError("fixed_amount_codes");
      toast.add({ title: "已识别收款码，请填写或核对对应金额后保存", type: "success" });
    } catch (err) {
      if (controller.signal.aborted || activeIdRef.current !== targetAccountId) return;
      toast.add({
        title: "二维码识别失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      if (fixedQrDecodeAbortRef.current === controller) {
        fixedQrDecodeAbortRef.current = null;
        setDecodingFixedTarget(null);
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
      await Promise.all([
        query.refetch(),
        queryClient.invalidateQueries({ queryKey: accountsKey }),
        queryClient.invalidateQueries({ queryKey: statusKey }),
      ]);
    } catch (err) {
      toast.add({
        title: "检测失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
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
      toast.add({
        title: "查账失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setScanning(false);
    }
  };

  const handleGenerateKey = async () => {
    if (!account) return;
    setKeyAction("generate");
    try {
      const previousRevision = baseRevision ?? account.revision;
      const res = await result(
        api.generateAlipayAccountApplicationKey({
          path: { accountId: account.id },
          body: { revision: previousRevision },
        }),
      );
      applyAccount(res.data, true, previousRevision);
      if (activeIdRef.current === res.data.id) {
        setPrivateKey("");
      }
      toast.add({ title: "已生成新的应用密钥对", type: "success" });
    } catch (err) {
      toast.add({
        title: "生成密钥失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setKeyAction(null);
    }
  };

  const handleStartRotateKey = async () => {
    const fingerprint = rotateKeyTarget?.fingerprint ?? account?.application_key_fingerprint;
    if (!account || !fingerprint) return;
    setKeyAction("rotate");
    try {
      const changeId =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const previousRevision = rotateKeyTarget?.revision ?? baseRevision ?? account.revision;
      const res = await result(
        api.regenerateAlipayAccountApplicationKey({
          path: { accountId: account.id },
          body: {
            revision: previousRevision,
            change_id: changeId,
            base_fingerprint: fingerprint,
          },
        }),
      );
      applyAccount(res.data, true, previousRevision);
      setRotateKeyOpen(false);
      setRotateKeyTarget(null);
      toast.add({
        title: res.data.pending_application_key ? "已生成待启用新密钥" : "已更换应用密钥对",
        description: res.data.pending_application_key
          ? "请先将新应用公钥上传至支付宝开放平台，再点击「验证并启用」。"
          : undefined,
        type: "success",
      });
    } catch (err) {
      toast.add({
        title: "更换密钥失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setKeyAction(null);
    }
  };

  const handleDiscardPending = async () => {
    if (!account?.pending_application_key) return;
    setKeyAction("discard");
    try {
      const previousRevision = baseRevision ?? account.revision;
      const res = await result(
        api.discardAlipayAccountApplicationKey({
          path: { accountId: account.id },
          body: {
            revision: previousRevision,
            change_id: account.pending_application_key.change_id,
          },
        }),
      );
      applyAccount(res.data, true, previousRevision);
      toast.add({ title: "已放弃待启用密钥变更", type: "success" });
    } catch (err) {
      toast.add({
        title: "放弃失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setKeyAction(null);
    }
  };

  const handleActivatePending = async () => {
    const changeId = activateTarget?.changeId ?? account?.pending_application_key?.change_id;
    if (!account || !changeId || !activatePubKey.trim()) return;
    setKeyAction("activate");
    try {
      const previousRevision = activateTarget?.revision ?? baseRevision ?? account.revision;
      const res = await result(
        api.activateAlipayAccountApplicationKey({
          path: { accountId: account.id },
          body: {
            revision: previousRevision,
            change_id: changeId,
            platform_public_key: activatePubKey.trim(),
          },
        }),
      );
      applyAccount(res.data, true, previousRevision);
      if (activeIdRef.current === res.data.id) {
        const nextPlatformKey = res.data.platform_public_key ?? "";
        setPlatformPublicKey(nextPlatformKey);
        setPrivateKey("");
        setBaseValues((prev) =>
          prev
            ? {
                ...prev,
                platformPublicKey: nextPlatformKey,
                hasAppKey: Boolean(res.data.application_public_key),
              }
            : prev,
        );
      }
      setActivateOpen(false);
      setActivateTarget(null);
      setActivatePubKey("");
      toast.add({ title: "新应用密钥验证通过并已启用", type: "success" });
    } catch (err) {
      toast.add({
        title: "验证启用失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setKeyAction(null);
    }
  };

  const handleDelete = async () => {
    if (!account) return;
    setDeleting(true);
    try {
      await result(
        api.deleteAlipayAccount({
          path: { accountId: account.id },
          body: { revision: deleteRevision ?? baseRevision ?? account.revision },
        }),
      );
      const deletedId = account.id;
      const deletedName = account.name;
      toast.add({ title: `已删除账号「${deletedName}」`, type: "success" });
      allowNextNavigation();
      void navigate("/accounts", { replace: true });
      queryClient.removeQueries({ queryKey: ["alipay-account", deletedId] });
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: accountsKey }),
        queryClient.invalidateQueries({ queryKey: statusKey }),
      ]);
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
        <div className="sm:hidden">{mobileBackButton}</div>
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      </PageShell>
    );
  }

  if (draftOwnerId !== account.id) {
    return (
      <PageShell width="md">
        <Skeleton className="h-12 w-56" />
        <Skeleton className="h-52 w-full rounded-lg" />
        <Skeleton className="h-52 w-full rounded-lg" />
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
  const globalHardReason =
    globalManualScan &&
    !globalManualScan.available &&
    (globalManualScan.unavailable_reason === "demo_read_only" ||
      globalManualScan.unavailable_reason === "database_unavailable")
      ? globalManualScan.unavailable_reason
      : null;
  const manualScan = globalHardReason ? globalManualScan : (account.manual_scan ?? globalManualScan);
  const globalScanInFlight = Boolean(
    manualScan?.request?.state === "WAITING" ||
      manualScan?.request?.state === "RUNNING" ||
      (!account.manual_scan && status?.ledger.in_flight),
  );
  const globalScanBlocked =
    manualScan && !manualScan.available
      ? (MANUAL_SCAN_UNAVAILABLE_LABEL[manualScan.unavailable_reason ?? ""] ?? "当前暂不可手动查账")
      : null;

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
              {account.health?.last_success_at && (
                <span className="text-xs tabular-nums" title={preciseDateTime(account.health.last_success_at)}>
                  最近同步 {compactDateTime(account.health.last_success_at)}
                </span>
              )}
              {account.health?.last_success_at && (account.last_check?.ok || account.sites.length > 0) && (
                <span
                  aria-hidden="true"
                  className="inline-block size-0.5 shrink-0 rounded-full bg-muted-foreground/55"
                />
              )}
              {account.last_check && account.last_check.ok && (
                <span className="text-xs tabular-nums">
                  最近检测通过（{preciseDateTime(account.last_check.checked_at)}）
                </span>
              )}
              {account.last_check?.ok && account.sites.length > 0 && (
                <span
                  aria-hidden="true"
                  className="inline-block size-0.5 shrink-0 rounded-full bg-muted-foreground/55"
                />
              )}
              {account.sites.length > 0 && (
                <span className="text-xs tabular-nums">绑定 {account.sites.length} 个网站</span>
              )}
            </>
          }
          actions={
            !demoReadOnly && account.configured && !isLegacySandbox ? (
              <>
                {(() => {
                  const checkReason =
                    manualScan?.unavailable_reason === "demo_read_only"
                      ? "本地演示环境未连接支付宝，无法检测连接"
                      : null;
                  const checkBtn = (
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
                  );
                  return checkReason ? (
                    <Tooltip>
                      <TooltipTrigger render={<span className="inline-flex" tabIndex={0} />}>
                        {checkBtn}
                      </TooltipTrigger>
                      <TooltipContent>{checkReason}</TooltipContent>
                    </Tooltip>
                  ) : (
                    checkBtn
                  );
                })()}
                {(() => {
                  const scanReason = !account.enabled
                    ? "账号已停用，启用后可手动查账"
                    : globalScanBlocked;
                  const scanBtn = (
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
                  );
                  return scanReason ? (
                    <Tooltip>
                      <TooltipTrigger render={<span className="inline-flex" tabIndex={0} />}>
                        {scanBtn}
                      </TooltipTrigger>
                      <TooltipContent>{scanReason}</TooltipContent>
                    </Tooltip>
                  ) : (
                    scanBtn
                  );
                })()}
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
            <div className="flex flex-wrap items-center gap-1.5">
              {readiness.map((item) => (
                <a
                  key={item.key}
                  href={`#${item.anchor}`}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] transition-colors",
                    item.done
                      ? "border-border/70 bg-background/80 text-muted-foreground"
                      : "border-warning-foreground/35 bg-background font-medium text-foreground hover:bg-muted",
                  )}
                >
                  {item.done ? (
                    <CheckCircle2Icon className="size-3 text-success-foreground" aria-hidden="true" />
                  ) : (
                    <CircleDashedIcon className="size-3 text-warning-foreground" aria-hidden="true" />
                  )}
                  {item.label}
                </a>
              ))}
            </div>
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
                    value={name}
                    disabled={inputDisabled}
                    aria-invalid={Boolean(fieldErrors.name) || undefined}
                    onChange={(e) => {
                      setName(e.target.value);
                      clearFieldError("name");
                    }}
                  />
                  {fieldErrors.name && <FieldError>{fieldErrors.name}</FieldError>}
                </Field>
                <Field data-invalid={Boolean(effectiveAppIdError) || undefined}>
                  <FieldLabel htmlFor="ac-appid">开放平台 AppID</FieldLabel>
                  <Input
                    id="ac-appid"
                    value={appId}
                    disabled={inputDisabled}
                    aria-invalid={Boolean(effectiveAppIdError) || undefined}
                    onChange={(e) => {
                      setAppId(e.target.value);
                      clearFieldError("app_id");
                    }}
                    placeholder="202100…"
                    className="font-mono"
                  />
                  {effectiveAppIdError ? (
                    <FieldError>{effectiveAppIdError}</FieldError>
                  ) : appId.trim() && !/^\d{14,20}$/.test(appId.trim()) ? (
                    <FieldDescription className="text-warning-foreground">
                      支付宝开放平台正式 AppID 通常为 16 位数字（如 202100…），请核对后再连接测试。
                    </FieldDescription>
                  ) : null}
                </Field>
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
                  checked={enabled}
                  disabled={inputDisabled}
                  onCheckedChange={(c) => setEnabled(Boolean(c))}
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
                    value={codePayload}
                    disabled={inputDisabled || decodingQr}
                    aria-invalid={Boolean(effectiveQrError) || undefined}
                    onChange={(e) => {
                      setCodePayload(e.target.value);
                      clearFieldError("code_payload");
                      clearFieldError("fixed_amount_codes");
                    }}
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
                    {codePayload && !demoReadOnly && (
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        className="text-muted-foreground hover:text-foreground"
                        disabled={inputDisabled || decodingQr}
                        onClick={() => {
                          setCodePayload("");
                          clearFieldError("code_payload");
                          clearFieldError("fixed_amount_codes");
                        }}
                      >
                        清空
                      </Button>
                    )}
                  </div>
                  {effectiveQrError && <FieldError>{effectiveQrError}</FieldError>}
                </div>
                {codePayload.trim() && !effectiveQrError && (
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label="放大预览收款码"
                    onClick={() =>
                      setQrZoom({
                        title: `${account.name} · 收款码`,
                        payload: codePayload.trim(),
                      })
                    }
                    className="h-auto shrink-0 self-start rounded-lg border bg-white p-2 hover:bg-white hover:ring-2 hover:ring-ring/40"
                  >
                    <QrCode
                      value={codePayload.trim()}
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
            title="固定金额收款码"
            description="可选。按金额配置支付宝「设置金额」收款码，订单应付金额命中时自动展示对应固额码（扫码免输金额），未命中自动回退至通用收款码。"
          >
            <div id="ac-fixed-codes" className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground tabular-nums">
                  {fixedCodeRows.length > 0
                    ? `已配置 ${fixedCodeRows.length} / ${MAX_FIXED_AMOUNT_CODES} 个`
                    : "未配置时，所有订单均使用上方通用收款码"}
                </span>
                {!demoReadOnly && !isLegacySandbox && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      ref={fixedBatchFileRef}
                      type="file"
                      multiple
                      accept={qrImageAccept}
                      className="hidden"
                      aria-label="批量上传固定金额收款码图片"
                      disabled={inputDisabled || decodingFixedTarget !== null}
                      onChange={(e) => void handleDecodeFixedBatchFiles(e)}
                    />
                    <Input
                      ref={fixedRowFileRef}
                      type="file"
                      accept={qrImageAccept}
                      className="hidden"
                      aria-label="上传单条固定金额收款码图片"
                      disabled={inputDisabled || decodingFixedTarget !== null}
                      onChange={(e) => void handleDecodeFixedRowFile(e)}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={
                        inputDisabled ||
                        decodingFixedTarget !== null ||
                        fixedCodeRows.length >= MAX_FIXED_AMOUNT_CODES
                      }
                      onClick={() => fixedBatchFileRef.current?.click()}
                    >
                      <ButtonBusyContent
                        pending={decodingFixedTarget === "batch"}
                        pendingLabel="识别中…"
                      >
                        <UploadIcon data-icon="inline-start" aria-hidden="true" />
                        从图片添加
                      </ButtonBusyContent>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={
                        inputDisabled ||
                        decodingFixedTarget !== null ||
                        fixedCodeRows.length >= MAX_FIXED_AMOUNT_CODES
                      }
                      onClick={handleAddFixedRow}
                    >
                      <PlusIcon data-icon="inline-start" aria-hidden="true" />
                      添加固额码
                    </Button>
                  </div>
                )}
              </div>

              {fieldErrors.fixed_amount_codes && (
                <FieldError role="alert">{fieldErrors.fixed_amount_codes}</FieldError>
              )}

              {fixedCodeRows.length === 0 ? (
                <div className="flex items-center gap-3 rounded-lg border border-dashed border-border/80 bg-muted/20 px-4 py-3.5 text-xs text-muted-foreground">
                  <QrCodeIcon className="size-4 shrink-0 text-muted-foreground/70" aria-hidden="true" />
                  <span>
                    可在支付宝「收钱 → 设置金额」保存常用面额收款码，上传图片识别后为每张二维码填写对应的固定金额。
                  </span>
                </div>
              ) : (
                <div className="flex flex-col gap-2.5" data-fixed-amount-codes-list>
                  {fixedCodeRows.map((row, index) => {
                    const rowState = fixedCodesAnalysis.rowErrors.get(row.key);
                    const amountErr = rowState?.visibleAmountError ?? null;
                    const payloadErr = rowState?.visiblePayloadError ?? null;
                    const trimmedPayload = row.codePayload.trim();
                    const canPreview = Boolean(trimmedPayload && !rowState?.payloadError);
                    const previewLabel =
                      rowState?.cents !== null && rowState?.cents !== undefined
                        ? money(rowState.cents)
                        : `#${index + 1}`;
                    const decodingThisRow = decodingFixedTarget === row.key;
                    const rowBusy = decodingFixedTarget === "batch" || decodingThisRow;
                    return (
                      <div
                        key={row.key}
                        data-fixed-amount-code-row
                        className="flex flex-col gap-2.5 rounded-lg border bg-card p-3"
                      >
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
                          {canPreview ? (
                            <Button
                              type="button"
                              variant="ghost"
                              aria-label={`放大预览 ${previewLabel} 固定金额收款码`}
                              onClick={() =>
                                setQrZoom({
                                  title: `${account.name} · 固额码 ${previewLabel}`,
                                  payload: trimmedPayload,
                                })
                              }
                              className="size-12 shrink-0 self-start rounded-md border bg-white p-1 hover:bg-white hover:ring-2 hover:ring-ring/40"
                            >
                              <QrCode
                                value={trimmedPayload}
                                border={1}
                                className="size-full"
                                label={`${previewLabel} 固额码`}
                                decorative
                              />
                            </Button>
                          ) : (
                            <div
                              className="flex size-12 shrink-0 items-center justify-center rounded-md border border-dashed border-border bg-muted/35 text-muted-foreground"
                              aria-hidden="true"
                            >
                              <QrCodeIcon className="size-4 opacity-60" />
                            </div>
                          )}

                          <div className="grid min-w-0 flex-1 grid-cols-1 gap-2 sm:grid-cols-[8.5rem_minmax(0,1fr)]">
                            <div className="flex min-w-0 flex-col gap-1">
                              <div className="relative">
                                <span
                                  aria-hidden="true"
                                  className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-xs text-muted-foreground"
                                >
                                  ¥
                                </span>
                                <Input
                                  id={`ac-fixed-amount-${row.key}`}
                                  aria-label={`第 ${index + 1} 个固定金额（元）`}
                                  inputMode="decimal"
                                  value={row.amountInput}
                                  disabled={inputDisabled || rowBusy}
                                  aria-invalid={Boolean(amountErr) || undefined}
                                  onChange={(e) =>
                                    handleUpdateFixedRow(row.key, { amountInput: e.target.value })
                                  }
                                  placeholder="10.00"
                                  className="pl-6 font-mono text-xs tabular-nums"
                                />
                              </div>
                              {amountErr && <FieldError>{amountErr}</FieldError>}
                            </div>

                            <div className="flex min-w-0 flex-col gap-1">
                              <Input
                                id={`ac-fixed-payload-${row.key}`}
                                aria-label={`第 ${index + 1} 个固额收款码链接`}
                                value={row.codePayload}
                                disabled={inputDisabled || rowBusy}
                                aria-invalid={Boolean(payloadErr) || undefined}
                                onChange={(e) =>
                                  handleUpdateFixedRow(row.key, { codePayload: e.target.value })
                                }
                                placeholder="https://qr.alipay.com/fkx…"
                                className="font-mono text-xs"
                              />
                              {payloadErr && <FieldError>{payloadErr}</FieldError>}
                            </div>
                          </div>

                          {!demoReadOnly && !isLegacySandbox && (
                            <div className="flex shrink-0 items-center gap-1 self-end sm:self-start">
                              <Button
                                type="button"
                                variant="outline"
                                size="xs"
                                disabled={inputDisabled || decodingFixedTarget !== null}
                                aria-label={`从图片识别第 ${index + 1} 个固额码`}
                                onClick={() => {
                                  fixedRowDecodeTargetRef.current = row.key;
                                  fixedRowFileRef.current?.click();
                                }}
                              >
                                <ButtonBusyContent pending={decodingThisRow} pendingLabel="识别中…">
                                  <UploadIcon data-icon="inline-start" aria-hidden="true" />
                                  识图
                                </ButtonBusyContent>
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                disabled={inputDisabled || rowBusy}
                                aria-label={`移除第 ${index + 1} 个固定金额收款码`}
                                className="text-muted-foreground hover:text-destructive"
                                onClick={() => handleRemoveFixedRow(row.key)}
                              >
                                <Trash2Icon className="size-3.5" aria-hidden="true" />
                              </Button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </SettingsSectionRow>

          <SettingsSectionRow
            title="应用密钥与验签"
            description={
              <>
                私钥加密保存在服务器，无法查看原文。
                <a
                  href={alipayApplicationUrl(appId || account.app_id)}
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
                      onClick={() => setPublicKeyOpen(true)}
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
                          setRotateKeyTarget({
                            revision: baseRevision ?? account.revision,
                            fingerprint: account.application_key_fingerprint,
                          });
                          setRotateKeyOpen(true);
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
                      <li>
                        <span className="font-mono font-medium text-foreground">1.</span> 复制下方新应用公钥
                      </li>
                      <li>
                        <span className="font-mono font-medium text-foreground">2.</span> 上传至支付宝开放平台
                      </li>
                      <li>
                        <span className="font-mono font-medium text-foreground">3.</span> 点击「验证并启用」粘贴支付宝公钥
                      </li>
                    </ol>
                  </div>
                  <CodeBlock size="sm">
                    <CodeBlockHeader>
                      <CodeBlockTitle>新应用公钥</CodeBlockTitle>
                      <CodeBlockActions>
                        <CodeBlockCopyButton value={pendingKey.public_key} />
                      </CodeBlockActions>
                    </CodeBlockHeader>
                    <CodeBlockContent wrap className="max-h-28">
                      {pendingKey.public_key}
                    </CodeBlockContent>
                  </CodeBlock>
                  {!demoReadOnly && (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        disabled={mutationBusy}
                        onClick={() => {
                          setActivateTarget({
                            revision: baseRevision ?? account.revision,
                            changeId: pendingKey.change_id,
                          });
                          setActivatePubKey("");
                          setActivateOpen(true);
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
                {account.platform_public_key &&
                !editingPlatformKey &&
                platformPublicKey.trim() === account.platform_public_key ? (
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
                      {account.platform_public_key &&
                        !fieldErrors.platform_public_key &&
                        platformPublicKey.trim() === account.platform_public_key && (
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
                      value={platformPublicKey}
                      disabled={inputDisabled}
                      aria-invalid={Boolean(fieldErrors.platform_public_key) || undefined}
                      onChange={(e) => {
                        setPlatformPublicKey(e.target.value);
                        clearFieldError("platform_public_key");
                      }}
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
                      value={privateKey}
                      disabled={inputDisabled}
                      aria-invalid={Boolean(fieldErrors.private_key) || undefined}
                      onChange={(e) => {
                        setPrivateKey(e.target.value);
                        clearFieldError("private_key");
                      }}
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
                  onClick={() => {
                    setDeleteRevision(baseRevision ?? account.revision);
                    setDeleteOpen(true);
                  }}
                >
                  <Trash2Icon data-icon="inline-start" aria-hidden="true" />
                  删除收款账号
                </Button>
              </div>
            </SettingsSectionRow>
          )}
        </div>

        <div className="border-t border-border/75 pt-4 sm:hidden">{mobileBackButton}</div>

        <DirtyBar
          dirty={isDirty && !demoReadOnly}
          saving={saving}
          disabled={Boolean(qrValidationError) || decodingQr || decodingFixedTarget !== null || keyBusy || deleting}
          message="账号配置有未保存的更改"
          onSave={() => void handleSave()}
          onReset={() => syncFromAccount(account)}
        />

        <Dialog open={publicKeyOpen} onOpenChange={setPublicKeyOpen}>
          <DialogContent data-private-surface="" className="sm:max-w-xl">
            <DialogHeader className="min-w-0 pr-8">
              <DialogTitle className="leading-snug">当前应用公钥</DialogTitle>
              <DialogDescription>
                将此公钥配置到支付宝开放平台对应应用的接口加签方式中。
              </DialogDescription>
            </DialogHeader>
            {account.application_public_key && (
              <CodeBlock size="sm">
                <CodeBlockHeader>
                  <CodeBlockTitle>RSA2 应用公钥</CodeBlockTitle>
                  <CodeBlockActions>
                    <CodeBlockCopyButton value={account.application_public_key} />
                  </CodeBlockActions>
                </CodeBlockHeader>
                <CodeBlockContent wrap className="max-h-56">
                  {account.application_public_key}
                </CodeBlockContent>
              </CodeBlock>
            )}
            <DialogFooter showCloseButton />
          </DialogContent>
        </Dialog>

        <Dialog
          open={activateOpen}
          onOpenChange={(o) => {
            if (!keyBusy) {
              setActivateOpen(o);
              if (!o) setActivateTarget(null);
            }
          }}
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
              <Button
                type="button"
                variant="outline"
                disabled={keyBusy}
                onClick={() => setActivateOpen(false)}
              >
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

        <Dialog open={qrZoom !== null} onOpenChange={(open) => !open && setQrZoom(null)}>
          <DialogContent data-private-surface="" className="sm:max-w-xs">
            <DialogHeader className="min-w-0 pr-8">
              <DialogTitle className="truncate leading-snug">
                {qrZoom?.title ?? `${account.name} · 收款码`}
              </DialogTitle>
              <DialogDescription>扫码核对目标收款账号与预设金额是否正确。</DialogDescription>
            </DialogHeader>
            {qrZoom && (
              <div className="flex flex-col items-center gap-3">
                <div className="rounded-xl border bg-white p-3.5 shadow-xs">
                  <QrCode value={qrZoom.payload} className="size-52" label="收款码放大预览" />
                </div>
                <CopyText
                  subtle
                  value={qrZoom.payload}
                  label="收款码链接"
                  truncate
                  className="max-w-full text-xs text-muted-foreground"
                />
              </div>
            )}
            <DialogFooter showCloseButton />
          </DialogContent>
        </Dialog>

        <ConfirmDialog
          open={rotateKeyOpen}
          onOpenChange={(open) => {
            setRotateKeyOpen(open);
            if (!open) setRotateKeyTarget(null);
          }}
          title="更换应用密钥对"
          description="生成后，请先将新应用公钥上传至支付宝开放平台，再点「验证并启用」。在此之前，PerPay 仍使用原密钥。"
          summary={<span>{account.name}{account.app_id && ` · AppID ${account.app_id}`}</span>}
          confirmLabel="生成新密钥"
          pending={keyAction === "rotate"}
          onConfirm={handleStartRotateKey}
        />

        <ConfirmDialog
          open={deleteOpen}
          onOpenChange={(open) => {
            setDeleteOpen(open);
            if (!open) setDeleteRevision(null);
          }}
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
