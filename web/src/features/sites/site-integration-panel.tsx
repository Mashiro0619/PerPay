import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  DownloadIcon,
  EyeIcon,
  FlaskConicalIcon,
  PencilIcon,
  RefreshCwIcon,
} from "lucide-react";
import { cn } from "cn";
import { api, queryClient, result, type Site } from "@/api/client";
import {
  exportSiteIntegration,
  getSiteEpay,
  rotateEpaySecret,
  saveSiteEpay,
  siteEpayKey,
  viewEpaySecret,
  type EpaySecret,
  type IntegrationProtocol,
} from "@/api/integration";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyText } from "@/components/copy-text";
import { MetaRow } from "@/components/detail-layout";
import { Disclosure } from "@/components/disclosure";
import { ErrorState } from "@/components/error-state";
import { SecretDialog } from "@/components/secret-dialog";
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
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { toast } from "@/components/ui/toast";
import { useAuth } from "@/context/auth";
import { sitesKey, useWorkspace } from "@/context/workspace";
import { triggerBlobDownload } from "@/lib/download";
import { shortId } from "@/lib/format";
import { useOperationKey } from "@/lib/idempotency";
import { siteBasePath } from "@/lib/scope";

interface EndpointSpec {
  readonly method: string;
  readonly path: string;
  readonly purpose: string;
}

const PROTOCOL_ENDPOINTS: Record<IntegrationProtocol, ReadonlyArray<EndpointSpec>> = {
  native: [
    { method: "GET", path: "/api/v1/system/status", purpose: "检查接入与通知就绪状态" },
    { method: "POST", path: "/api/v1/orders", purpose: "创建收款订单" },
    { method: "GET", path: "/api/v1/orders/{orderId}", purpose: "按系统订单号查询" },
    {
      method: "GET",
      path: "/api/v1/orders/by-merchant-no/{merchantOrderNo}",
      purpose: "按商户单号查询",
    },
    { method: "POST", path: "/api/v1/orders/{orderId}/actions/close", purpose: "关闭待付收银台" },
    { method: "GET", path: "/api/v1/events/{eventId}", purpose: "查询通知事件详情" },
  ],
  epay_v1: [
    { method: "GET/POST", path: "/submit.php", purpose: "页面跳转支付" },
    { method: "POST", path: "/mapi.php", purpose: "服务端接口下单" },
    { method: "GET/POST", path: "/api.php", purpose: "订单与商户查询" },
  ],
  epay_v2: [
    { method: "GET/POST", path: "/api/pay/submit", purpose: "页面跳转支付" },
    { method: "POST", path: "/api/pay/create", purpose: "服务端接口下单" },
    { method: "POST", path: "/api/pay/query", purpose: "查询单笔订单" },
    { method: "POST", path: "/api/merchant/info", purpose: "查询商户信息" },
    { method: "POST", path: "/api/merchant/orders", purpose: "查询订单列表" },
  ],
};

interface SecretModalState {
  title: string;
  secret: string;
  secretLabel?: string;
  publicKey?: string | null;
  publicKeyLabel?: string;
  notice?: string;
}

const EPAY_LABELS = {
  epay_v1: { secretLabel: "V1 商户密钥" },
  epay_merchant: { secretLabel: "商户私钥", publicKeyLabel: "商户公钥" },
  epay_platform: { secretLabel: "平台私钥", publicKeyLabel: "平台公钥" },
};
const PLATFORM_KEY_NOTICE = "业务网站只需要平台公钥。请勿将平台私钥交给商户。";

interface RotationTarget {
  kind: "api_secret" | "webhook_secret" | EpaySecret;
  label: string;
  revision: number;
  isInitial?: boolean;
}

function rotationDescription({ kind, isInitial }: RotationTarget): string {
  if (kind === "epay_platform") {
    return isInitial ? PLATFORM_KEY_NOTICE : `轮换后请立即更新业务网站的验签公钥。${PLATFORM_KEY_NOTICE}`;
  }
  if (kind === "webhook_secret") {
    return isInitial
      ? "生成后将创建回调通知密钥和 Webhook Key ID，用于对异步通知进行 HMAC-SHA256 签名。"
      : "轮换后新发出的异步回调将改用新密钥和新的 Key ID 签名。请及时更新业务端的回调密钥和 Key ID。";
  }
  return isInitial
    ? "生成后将创建该网站的签名密钥，请妥善保存到业务后端环境变量中。"
    : "轮换后旧密钥将立即失效，使用旧密钥签名的请求会被拒绝。请确认可及时更新业务端配置。";
}

const PROTOCOL_OPTIONS: ReadonlyArray<{ value: IntegrationProtocol; label: string }> = [
  { value: "native", label: "原生 API" },
  { value: "epay_v1", label: "易支付 V1" },
  { value: "epay_v2", label: "易支付 V2" },
];

const PROTOCOL_LABEL: Record<IntegrationProtocol, string> = {
  native: "原生 HMAC API",
  epay_v1: "易支付 V1（MD5）",
  epay_v2: "易支付 V2（RSA）",
};

const PRIVATE_CONTENT = {
  native: "API 签名密钥和回调通知密钥",
  epay_v1: "V1 商户密钥",
  epay_v2: "V2 商户私钥和平台公钥",
};

// Build the shareable file from placeholders only. It never receives a site or its credentials.
function integrationTemplate(protocol: IntegrationProtocol): string {
  const lines = [
    `PAYMENT_PROTOCOL=${protocol}`,
    "DEMO_NOTIFY_URL=<YOUR_NOTIFY_URL>",
    "DEMO_RETURN_URL=",
    "DEMO_PORT=6196",
    `DEMO_DATA_DIR=./data/demo-${protocol}`,
  ];
  if (protocol === "native") {
    lines.push(
      "PERPAY_URL=<YOUR_PERPAY_URL>",
      "PERPAY_CLIENT_ID=<YOUR_CLIENT_ID>",
      "PERPAY_API_SECRET=<YOUR_API_SECRET>",
      "PERPAY_WEBHOOK_SECRET=<YOUR_WEBHOOK_SECRET>",
      "PERPAY_WEBHOOK_KEY_ID=<YOUR_WEBHOOK_KEY_ID>",
      "",
      "# 签名请求头",
      "# X-PerPay-Signature-Version",
      "# X-PerPay-Client-Id",
      "# X-PerPay-Timestamp",
      "# X-PerPay-Nonce",
      "# X-PerPay-Signature",
    );
  } else {
    lines.push("EPAY_URL=<YOUR_EPAY_URL>/", "EPAY_PID=<YOUR_EPAY_PID>");
    if (protocol === "epay_v1") {
      lines.push("EPAY_V1_KEY=<YOUR_EPAY_V1_KEY>");
    } else {
      lines.push(
        "EPAY_MERCHANT_PRIVATE_KEY=<YOUR_MERCHANT_PRIVATE_KEY>",
        "EPAY_PLATFORM_PUBLIC_KEY=<YOUR_PLATFORM_PUBLIC_KEY>",
      );
    }
  }
  return lines.join("\n") + "\n";
}

/**
 * Protocol-scoped integration workspace: pick ONE protocol (原生 API / 易支付 V1 / 易支付 V2)
 * and see only its status switch, gateway, ID/PID, secrets, and export trigger.
 */
export function SiteIntegrationPanel({
  site,
  onSiteUpdated,
}: {
  site: Site;
  onSiteUpdated: (updated: Site, previousRevision?: number) => void;
}) {
  const { demoReadOnly } = useAuth();
  const { openTestPayment } = useWorkspace();
  const getOpKey = useOperationKey();

  const [protocol, setProtocol] = useState<IntegrationProtocol>("native");
  const [secretModal, setSecretModal] = useState<SecretModalState | null>(null);
  const credentials = useRef<AbortController | null>(null);
  const credentialSignal = () => (credentials.current ??= new AbortController()).signal;
  const clearCredentials = useCallback(() => {
    credentials.current?.abort();
    credentials.current = null;
    setSecretModal(null);
  }, []);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.hidden) clearCredentials();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", clearCredentials);
    window.addEventListener("perpay:session-expired", clearCredentials);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", clearCredentials);
      window.removeEventListener("perpay:session-expired", clearCredentials);
      credentials.current?.abort();
      credentials.current = null;
    };
  }, [clearCredentials]);

  useEffect(() => {
    if (!secretModal) return;
    const timeout = window.setTimeout(() => setSecretModal(null), 60_000);
    return () => window.clearTimeout(timeout);
  }, [secretModal]);

  const [rotateTarget, setRotateTarget] = useState<RotationTarget | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [renameOpen, setRenameOpen] = useState(false);
  const [renameBaseRevision, setRenameBaseRevision] = useState<number | null>(null);
  const [nextApiClientId, setNextApiClientId] = useState(site.api_client_id ?? site.client_id);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);

  const [notifyUrl, setNotifyUrl] = useState(
    site.configuration.notification_origin
      ? `${site.configuration.notification_origin}/webhooks/perpay`
      : "",
  );
  const [returnUrl, setReturnUrl] = useState(
    site.configuration.return_origin ? `${site.configuration.return_origin}/return` : "",
  );
  const [exporting, setExporting] = useState(false);

  const epayQuery = useQuery({
    queryKey: siteEpayKey(site.client_id),
    queryFn: ({ signal }) => getSiteEpay(site.client_id, signal),
  });

  const epay = epayQuery.data;
  const publicClientId = site.api_client_id ?? site.client_id;
  const gatewayOrigin = epay?.public_origin?.replace(/\/$/, "") || window.location.origin;
  const hasNotifyOrigin = Boolean(site.configuration.notification_origin?.trim());
  const hasAccounts = (site.configuration.collection?.accounts.length ?? 0) > 0;
  const activeProtocolEnabled =
    protocol === "native" ||
    (protocol === "epay_v1" ? Boolean(epay?.v1_enabled) : Boolean(epay?.v2_enabled));
  const missingNativeKeys = protocol === "native" && (!site.secrets.api_secret || !site.secrets.webhook_secret);
  const needsCallbackSetup = !hasNotifyOrigin || !site.configuration.notifications_enabled;
  const callbackHint = missingNativeKeys
    ? "使用原生回调需要 API 签名密钥和回调通知密钥，请在下方生成并保存到业务后端。"
    : protocol !== "native" && !epay
      ? null
      : !activeProtocolEnabled
        ? `请在下方启用 ${PROTOCOL_LABEL[protocol]} 并将凭据填入业务网站。`
        : needsCallbackSetup
          ? "需要收款通知时，请在「基本信息」填写回调通知域名并启用回调通知。"
          : "验证回调请从业务网站下单，传入完整的 notify_url，付款后到「回调通知」查看投递结果。";

  const envSnippet = integrationTemplate(protocol);

  const handleViewSecret = async (kind: RotationTarget["kind"], title: string) => {
    const signal = credentialSignal();
    setBusyKey(kind);
    try {
      if (kind !== "api_secret" && kind !== "webhook_secret") {
        const data = await viewEpaySecret(site.client_id, kind, signal);
        if (signal.aborted) return;
        setSecretModal({
          title,
          secret: data.secret,
          publicKey: data.public_key,
          ...EPAY_LABELS[kind],
          notice: kind === "epay_platform" ? PLATFORM_KEY_NOTICE : undefined,
        });
        return;
      }
      const request = { path: { clientId: site.client_id }, body: {}, signal };
      const res =
        kind === "api_secret"
          ? await result(api.viewSiteApiSecret(request))
          : await result(api.viewSiteWebhookSecret(request));
      if (signal.aborted) return;
      setSecretModal({
        title,
        secret: res.data.secret,
        ...(kind === "webhook_secret" && (res.data.key_id ?? site.webhook_key_id)
          ? {
              publicKey: res.data.key_id ?? site.webhook_key_id,
              publicKeyLabel: "Webhook Key ID（X-PerPay-Webhook-Key-Id）",
            }
          : {}),
      });
    } catch (err) {
      if (signal.aborted) return;
      toast.add({
        title: "读取密钥失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleConfirmRotate = async () => {
    if (!rotateTarget) return;
    const isInitial = Boolean(rotateTarget.isInitial);
    // Rotation can commit while the tab is hidden. Keep its revision, discard its plaintext.
    const signal = credentialSignal();
    const showRotated = (modal: SecretModalState) => {
      if (!signal.aborted) {
        setSecretModal(modal);
      } else {
        toast.add({
          title: `${rotateTarget.label}已${isInitial ? "生成" : "轮换"}`,
          description: "明文已清除。请重新点击「查看」并更新业务网站配置。",
          type: "success",
        });
      }
    };
    setBusyKey(rotateTarget.kind);
    try {
      if (rotateTarget.kind === "api_secret") {
        const previousRevision = rotateTarget.revision;
        const res = await result(
          api.rotateSiteApiSecret({
            path: { clientId: site.client_id },
            body: { revision: previousRevision },
          }),
        );
        onSiteUpdated(res.data.site, previousRevision);
        showRotated({
          title: isInitial ? "API 签名密钥" : "新的 API 签名密钥",
          secret: res.data.secret,
          notice: isInitial
            ? "请妥善保存到业务后端环境变量中，用于对 /api/v1/* 请求签名。"
            : "旧密钥已立即失效，请同步更新业务网站配置。",
        });
      } else if (rotateTarget.kind === "webhook_secret") {
        const previousRevision = rotateTarget.revision;
        const res = await result(
          api.rotateSiteWebhookSecret({
            path: { clientId: site.client_id },
            body: { revision: previousRevision },
          }),
        );
        onSiteUpdated(res.data.site, previousRevision);
        showRotated({
          title: isInitial ? "回调通知密钥" : "新的回调通知密钥",
          secret: res.data.secret,
          publicKey: res.data.key_id ?? res.data.site.webhook_key_id,
          publicKeyLabel: isInitial
            ? "Webhook Key ID（X-PerPay-Webhook-Key-Id）"
            : "新的 Webhook Key ID（X-PerPay-Webhook-Key-Id）",
          notice: isInitial
            ? "请将此密钥和 Key ID 写入业务后端配置，用于验证异步通知签名。"
            : "新发出的回调请求将使用此密钥和 Key ID 签名。",
        });
      } else if (epay) {
        const controller = new AbortController();
        const rotated = await rotateEpaySecret(
          site.client_id,
          rotateTarget.kind,
          rotateTarget.revision,
          controller.signal,
        );
        queryClient.setQueryData(siteEpayKey(site.client_id), rotated.configuration);
        showRotated({
          title: isInitial ? rotateTarget.label : `新的${rotateTarget.label}`,
          secret: rotated.secret,
          publicKey: rotated.public_key,
          ...EPAY_LABELS[rotateTarget.kind],
          notice: rotateTarget.kind === "epay_platform"
            ? PLATFORM_KEY_NOTICE
            : isInitial
              ? "请妥善保存到业务后端配置中。"
              : "旧密钥已立即失效，请同步更新业务网站配置。",
        });
      }
      setRotateTarget(null);
    } catch (err) {
      toast.add({
        title: isInitial ? "生成失败" : "轮换失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleEpay = async (field: "v1_enabled" | "v2_enabled", checked: boolean) => {
    if (!epay) return;
    setBusyKey(field);
    try {
      const controller = new AbortController();
      const updated = await saveSiteEpay(
        site.client_id,
        {
          revision: epay.revision,
          v1_enabled: field === "v1_enabled" ? checked : epay.v1_enabled,
          v2_enabled: field === "v2_enabled" ? checked : epay.v2_enabled,
        },
        controller.signal,
      );
      queryClient.setQueryData(siteEpayKey(site.client_id), updated);
      toast.add({ title: "协议开关已保存", type: "success" });
    } catch (err) {
      toast.add({
        title: "保存失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleRenameClientId = async () => {
    const trimmed = nextApiClientId.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/.test(trimmed)) {
      setRenameError("须为 3–64 位字母、数字、点、下划线或连字符，且以字母或数字开头。");
      return;
    }
    setRenaming(true);
    setRenameError(null);
    try {
      const previousRevision = renameBaseRevision ?? site.revision;
      const opId = getOpKey({ clientId: site.client_id, revision: previousRevision, trimmed });
      const res = await result(
        api.changeSiteClientId({
          path: { clientId: site.client_id },
          body: { operation_id: opId, revision: previousRevision, client_id: trimmed },
        }),
      );
      onSiteUpdated(res.data, previousRevision);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: sitesKey }),
        queryClient.invalidateQueries({ queryKey: ["sites-overview-page"] }),
        queryClient.invalidateQueries({ queryKey: ["site-overview"] }),
      ]);
      toast.add({ title: "公开 API Client ID 已更新", type: "success" });
      setRenameOpen(false);
      setRenameBaseRevision(null);
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : "修改失败。");
    } finally {
      setRenaming(false);
    }
  };

  const handleExport = async () => {
    if (protocol !== "native" && !epay) return;
    if (!notifyUrl.trim()) {
      toast.add({ title: "请填写业务网站异步通知地址", type: "warning" });
      return;
    }
    const signal = credentialSignal();
    setExporting(true);
    try {
      const blob = await exportSiteIntegration(
        site.client_id,
        {
          protocol,
          site_revision: site.revision,
          epay_revision: epay?.revision ?? 0,
          notify_url: notifyUrl.trim(),
          ...(returnUrl.trim() ? { return_url: returnUrl.trim() } : {}),
        },
        signal,
      );
      if (signal.aborted) return;
      triggerBlobDownload(blob, `perpay-private-${site.client_id}-${protocol}.env`);
      toast.add({ title: "私有配置已开始下载，请勿转发", type: "success" });
    } catch (err) {
      if (signal.aborted) return;
      toast.add({
        title: "导出失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      {/* Protocol switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ToggleGroup
          value={[protocol]}
          onValueChange={(vals) => {
            const next = vals[0];
            if (next === "native" || next === "epay_v1" || next === "epay_v2") {
              if (next !== protocol) clearCredentials();
              setProtocol(next);
            }
          }}
          variant="outline"
          size="sm"
          spacing={0}
          aria-label="选择接入协议"
        >
          {PROTOCOL_OPTIONS.map((opt) => {
            const enabled =
              opt.value === "native"
                ? Boolean(site.secrets.api_secret)
                : opt.value === "epay_v1"
                  ? Boolean(epay?.v1_enabled)
                  : Boolean(epay?.v2_enabled);
            return (
              <ToggleGroupItem key={opt.value} value={opt.value} className="gap-1.5 px-3">
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-1.5 rounded-full",
                    enabled ? "bg-success-foreground" : "bg-muted-foreground/40",
                  )}
                />
                {opt.label}
              </ToggleGroupItem>
            );
          })}
        </ToggleGroup>
        {!demoReadOnly && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => openTestPayment(site.client_id)}
          >
            <FlaskConicalIcon data-icon="inline-start" aria-hidden="true" />
            发起测试收款
          </Button>
        )}
      </div>

      {/* Setup readiness strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/25 px-4 py-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <span className="inline-flex items-center gap-1.5 text-foreground">
            {site.configuration.accepting_orders ? (
              <CheckCircle2Icon className="size-3.5 text-success-foreground" aria-hidden="true" />
            ) : (
              <AlertCircleIcon className="size-3.5 text-warning-foreground" aria-hidden="true" />
            )}
            {site.configuration.accepting_orders ? "接单已开启" : "当前暂停接单"}
          </span>
          <span className="inline-flex items-center gap-1.5 text-foreground">
            {hasAccounts ? (
              <CheckCircle2Icon className="size-3.5 text-success-foreground" aria-hidden="true" />
            ) : (
              <AlertCircleIcon className="size-3.5 text-warning-foreground" aria-hidden="true" />
            )}
            {hasAccounts
              ? `已绑定 ${site.configuration.collection?.accounts.length ?? 0} 个收款账号`
              : "未绑定收款账号"}
          </span>
          <span className="inline-flex items-center gap-1.5 text-foreground">
            {hasNotifyOrigin ? (
              <CheckCircle2Icon className="size-3.5 text-success-foreground" aria-hidden="true" />
            ) : (
              <AlertCircleIcon className="size-3.5 text-warning-foreground" aria-hidden="true" />
            )}
            {hasNotifyOrigin ? "回调域名已配置" : "未配置回调域名"}
          </span>
          <span className="inline-flex items-center gap-1.5">
            {protocol === "native" && site.configuration.notifications_enabled && !site.secrets.webhook_secret
              ? "已开通知但尚未生成原生回调密钥"
              : site.configuration.notifications_enabled ? "回调通知已开启" : "回调通知未开启"}
          </span>
        </div>
        {needsCallbackSetup && (
          <Link
            to={`${siteBasePath(site.client_id)}/settings`}
            className="shrink-0 font-medium text-foreground underline underline-offset-4"
          >
            前往基本信息配置
          </Link>
        )}
        {callbackHint && <p className="basis-full text-muted-foreground">{callbackHint}</p>}
      </div>

      {/* Active protocol panel */}
      {protocol === "native" ? (
        <div className="overflow-hidden rounded-lg border bg-card">
          <div className="flex flex-col gap-1 border-b border-border/70 px-4 py-3.5 sm:px-5 sm:py-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-col gap-0.5">
                <h3 className="text-sm font-semibold text-foreground">原生 HMAC 接口</h3>
                <p className="text-xs text-muted-foreground">
                  推荐使用：标准 REST 下单与 HMAC-SHA256 异步回调验签。
                </p>
              </div>
              {!demoReadOnly && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => {
                    setNextApiClientId(publicClientId);
                    setRenameError(null);
                    setRenameBaseRevision(site.revision);
                    setRenameOpen(true);
                  }}
                >
                  <PencilIcon data-icon="inline-start" aria-hidden="true" />
                  修改 Client ID
                </Button>
              )}
            </div>
            <div className="pt-2">
              <MetaRow label="API Client ID" value={<CopyText subtle value={publicClientId} />} />
              {site.api_client_id && site.api_client_id !== site.client_id && (
                <MetaRow label="系统站点 ID" value={<CopyText subtle value={site.client_id} />} />
              )}
              {epay?.public_origin && (
                <MetaRow label="网关地址" value={<CopyText subtle value={epay.public_origin} />} />
              )}
            </div>
          </div>

          <div className="divide-y divide-border/70">
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3.5 sm:px-5">
              <div className="flex flex-col gap-0.5">
                <span className="text-[13.5px] font-medium text-foreground">API 签名密钥</span>
                <span className="text-xs text-muted-foreground">
                  {site.secrets.api_secret ? "已生成 · 用于签发下单请求" : "尚未生成"}
                </span>
              </div>
              {!demoReadOnly && (
                <div className="flex items-center gap-1.5">
                  {site.secrets.api_secret && (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={busyKey !== null}
                      onClick={() => void handleViewSecret("api_secret", "API 签名密钥")}
                    >
                      {busyKey === "api_secret" ? (
                        <Spinner data-icon="inline-start" aria-hidden="true" />
                      ) : (
                        <EyeIcon data-icon="inline-start" aria-hidden="true" />
                      )}
                      查看
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={busyKey !== null}
                    onClick={() =>
                      setRotateTarget({
                        kind: "api_secret",
                        label: "API 签名密钥",
                        revision: site.revision,
                        isInitial: !site.secrets.api_secret,
                      })
                    }
                  >
                    <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
                    {site.secrets.api_secret ? "轮换" : "生成"}
                  </Button>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3.5 sm:px-5">
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-[13.5px] font-medium text-foreground">
                  回调通知密钥（Webhook）
                </span>
                <span className="text-xs text-muted-foreground">
                  {site.secrets.webhook_secret ? "已生成 · 用于验证异步回调签名" : "尚未生成"}
                </span>
                {site.webhook_key_id && (
                  <div className="mt-1 flex min-w-0 max-w-full items-center gap-1.5 text-xs text-muted-foreground">
                    <span className="shrink-0">Key ID：</span>
                    <CopyText subtle value={site.webhook_key_id} label="Webhook Key ID" truncate />
                  </div>
                )}
              </div>
              {!demoReadOnly && (
                <div className="flex items-center gap-1.5">
                  {site.secrets.webhook_secret && (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={busyKey !== null}
                      onClick={() =>
                        void handleViewSecret("webhook_secret", "回调通知密钥")
                      }
                    >
                      {busyKey === "webhook_secret" ? (
                        <Spinner data-icon="inline-start" aria-hidden="true" />
                      ) : (
                        <EyeIcon data-icon="inline-start" aria-hidden="true" />
                      )}
                      查看
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={busyKey !== null}
                    onClick={() =>
                      setRotateTarget({
                        kind: "webhook_secret",
                        label: "回调通知密钥",
                        revision: site.revision,
                        isInitial: !site.secrets.webhook_secret,
                      })
                    }
                  >
                    <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
                    {site.secrets.webhook_secret ? "轮换" : "生成"}
                  </Button>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : epayQuery.isPending ? (
        <Skeleton className="h-44 w-full rounded-xl" />
      ) : epayQuery.error || !epay ? (
        <ErrorState error={epayQuery.error} onRetry={() => void epayQuery.refetch()} />
      ) : protocol === "epay_v1" ? (
        <div className="overflow-hidden rounded-lg border bg-card">
          <div className="flex items-center justify-between gap-4 border-b border-border/70 px-5 py-4">
            <div className="flex flex-col gap-0.5">
              <FieldLabel htmlFor="epay-v1" className="text-sm font-semibold text-foreground">
                启用易支付 V1（MD5）
              </FieldLabel>
              <span className="text-xs text-muted-foreground">
                兼容绝大多数传统彩虹易支付商城插件，直接填写网关、PID 与商户密钥即可。
              </span>
            </div>
            <Switch
              id="epay-v1"
              checked={epay.v1_enabled}
              disabled={demoReadOnly || busyKey !== null}
              onCheckedChange={(c) => void handleToggleEpay("v1_enabled", Boolean(c))}
            />
          </div>
          <div className="border-b border-border/70 px-5 py-3">
            {epay.public_origin && (
              <MetaRow label="网关地址" value={<CopyText subtle value={epay.public_origin} />} />
            )}
            <MetaRow label="商户 PID" value={<CopyText subtle value={epay.pid} />} />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5">
            <div className="flex items-center gap-2">
              <span className="text-[13.5px] font-medium text-foreground">V1 商户密钥</span>
              <Badge variant="outline" className="h-5 font-mono text-[10.5px]">
                {epay.v1_key_version > 0 ? `v${epay.v1_key_version}` : "未生成"}
              </Badge>
            </div>
            {!demoReadOnly && (
              <div className="flex items-center gap-1.5">
                {epay.v1_key_version > 0 && (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={busyKey !== null}
                    onClick={() => void handleViewSecret("epay_v1", "V1 商户密钥")}
                  >
                    {busyKey === "epay_v1" ? (
                      <Spinner data-icon="inline-start" aria-hidden="true" />
                    ) : (
                      <EyeIcon data-icon="inline-start" aria-hidden="true" />
                    )}
                    查看
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={busyKey !== null}
                  onClick={() =>
                    setRotateTarget({
                      kind: "epay_v1",
                      label: "V1 商户密钥",
                      revision: epay.revision,
                      isInitial: epay.v1_key_version === 0,
                    })
                  }
                >
                  <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
                  {epay.v1_key_version > 0 ? "轮换" : "生成"}
                </Button>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border bg-card">
          <div className="flex items-center justify-between gap-4 border-b border-border/70 px-5 py-4">
            <div className="flex flex-col gap-0.5">
              <FieldLabel htmlFor="epay-v2" className="text-sm font-semibold text-foreground">
                启用易支付 V2（RSA）
              </FieldLabel>
              <span className="text-xs text-muted-foreground">
                使用非对称 RSA 密钥对进行双向验签，安全性高于 V1 MD5。
              </span>
            </div>
            <Switch
              id="epay-v2"
              checked={epay.v2_enabled}
              disabled={demoReadOnly || busyKey !== null}
              onCheckedChange={(c) => void handleToggleEpay("v2_enabled", Boolean(c))}
            />
          </div>
          <div className="border-b border-border/70 px-5 py-3">
            {epay.public_origin && (
              <MetaRow label="网关地址" value={<CopyText subtle value={epay.public_origin} />} />
            )}
            <MetaRow label="商户 PID" value={<CopyText subtle value={epay.pid} />} />
          </div>
          <div className="divide-y divide-border/70">
            {(
              [
                {
                  key: "epay_merchant",
                  label: "V2 商户密钥对",
                  hint: "商户私钥用于业务端发起请求签名",
                  ver: epay.merchant_key_version,
                },
                {
                  key: "epay_platform",
                  label: "V2 平台密钥对",
                  hint: "平台公钥用于验证异步回调签名",
                  ver: epay.platform_key_version,
                },
              ] as const
            ).map((item) => (
              <div
                key={item.key}
                className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5"
              >
                <div className="flex flex-col gap-0.5">
                  <div className="flex items-center gap-2">
                    <span className="text-[13.5px] font-medium text-foreground">{item.label}</span>
                    <Badge variant="outline" className="h-5 font-mono text-[10.5px]">
                      {item.ver > 0 ? `v${item.ver}` : "未生成"}
                    </Badge>
                  </div>
                  <span className="text-xs text-muted-foreground">{item.hint}</span>
                </div>
                {!demoReadOnly && (
                  <div className="flex items-center gap-1.5">
                    {item.ver > 0 && (
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={busyKey !== null}
                        onClick={() => void handleViewSecret(item.key, item.label)}
                      >
                        {busyKey === item.key ? (
                          <Spinner data-icon="inline-start" aria-hidden="true" />
                        ) : (
                          <EyeIcon data-icon="inline-start" aria-hidden="true" />
                        )}
                        查看
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={busyKey !== null}
                      onClick={() =>
                        setRotateTarget({
                          kind: item.key,
                          label: item.label,
                          revision: epay.revision,
                          isInitial: item.ver === 0,
                        })
                      }
                    >
                      <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
                      {item.ver > 0 ? "轮换" : "生成"}
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Quick endpoint reference & placeholder snippet */}
      <Disclosure
        variant="bordered"
        label={`${PROTOCOL_LABEL[protocol]} 接口速查与配置模板`}
        hint="脱敏模板可分享"
      >
        <div className="flex flex-col gap-4">
          <div className="divide-y divide-border/70 overflow-hidden rounded-lg border bg-card">
            {PROTOCOL_ENDPOINTS[protocol].map((ep) => (
              <div
                key={ep.path}
                className="flex flex-col gap-1.5 px-3.5 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between sm:gap-2"
              >
                <div className="flex items-center justify-between gap-2 sm:contents">
                  <Badge variant="secondary" className="h-5 shrink-0 font-mono text-[10.5px]">
                    {ep.method}
                  </Badge>
                  <span className="shrink-0 text-muted-foreground sm:order-3">{ep.purpose}</span>
                </div>
                <CopyText
                  subtle
                  wrap
                  value={`${gatewayOrigin}${ep.path}`}
                  display={ep.path}
                  label="接口地址"
                  className="max-w-full justify-start text-foreground sm:order-2 sm:min-w-0 sm:flex-1"
                />
              </div>
            ))}
          </div>
          <CodeBlock size="sm">
            <CodeBlockHeader>
              <CodeBlockTitle>.env 脱敏模板</CodeBlockTitle>
              <CodeBlockActions>
                <CodeBlockCopyButton value={envSnippet} />
              </CodeBlockActions>
            </CodeBlockHeader>
            <CodeBlockContent wrap>{envSnippet}</CodeBlockContent>
          </CodeBlock>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                triggerBlobDownload(
                  new Blob([envSnippet], { type: "text/plain;charset=utf-8" }),
                  `perpay-${protocol}.env.example`,
                )
              }
            >
              <DownloadIcon data-icon="inline-start" aria-hidden="true" />
              下载脱敏模板
            </Button>
            <span className="text-xs text-muted-foreground">
              模板不含网站信息和密钥，可分享。填入真实配置后请勿转发。
            </span>
          </div>
        </div>
      </Disclosure>

      {/* Authenticated export includes live credentials for the selected site. */}
      <Disclosure
        variant="bordered"
        label={`${PROTOCOL_LABEL[protocol]} 私有配置（含密钥）`}
        hint={
          !activeProtocolEnabled
            ? "未启用该协议"
            : missingNativeKeys
              ? "需先生成 API 和回调通知密钥"
              : hasNotifyOrigin
                ? "仅供业务后端使用"
                : "需先配置回调域名"
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleExport();
          }}
        >
          <FieldGroup>
            <Alert variant="warning">
              <AlertCircleIcon aria-hidden="true" />
              <AlertTitle>请勿转发或提交到代码仓库</AlertTitle>
              <AlertDescription className="break-all">
                「{site.configuration.name}」的 {PROTOCOL_LABEL[protocol]} 配置含{PRIVATE_CONTENT[protocol]}。
                请仅保存到业务后端。泄露后立即轮换相关密钥并更新后端配置。
              </AlertDescription>
            </Alert>
            {!activeProtocolEnabled && (
              <p className="flex flex-wrap items-center gap-1.5 rounded-md border border-warning-foreground/25 bg-warning/20 px-3 py-2 text-xs text-foreground">
                <AlertCircleIcon
                  className="size-3.5 shrink-0 text-warning-foreground"
                  aria-hidden="true"
                />
                <span>
                  请先在上方启用 {PROTOCOL_LABEL[protocol]}，再下载私有配置。
                </span>
              </p>
            )}
            {!hasNotifyOrigin && (
              <p className="flex flex-wrap items-center gap-1.5 rounded-md border border-warning-foreground/25 bg-warning/20 px-3 py-2 text-xs text-foreground">
                <AlertCircleIcon
                  className="size-3.5 shrink-0 text-warning-foreground"
                  aria-hidden="true"
                />
                <span>导出前请先在</span>
                <Link
                  to={`${siteBasePath(site.client_id)}/settings`}
                  className="font-medium underline underline-offset-4"
                >
                  基本信息
                </Link>
                <span>中填写并保存“回调通知域名”。</span>
              </p>
            )}
            {protocol !== "native" && epayQuery.error && (
              <ErrorState error={epayQuery.error} onRetry={() => void epayQuery.refetch()} />
            )}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="exp-notify">异步通知 URL *</FieldLabel>
                <Input
                  id="exp-notify"
                  type="url"
                  value={notifyUrl}
                  disabled={demoReadOnly || exporting}
                  onChange={(e) => setNotifyUrl(e.target.value)}
                  placeholder="https://shop.example.com/webhooks/perpay"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="exp-return">同步回跳 URL（可选）</FieldLabel>
                <Input
                  id="exp-return"
                  type="url"
                  value={returnUrl}
                  disabled={demoReadOnly || exporting}
                  onChange={(e) => setReturnUrl(e.target.value)}
                  placeholder="https://shop.example.com/return"
                />
              </Field>
            </div>
            <div>
              <Button
                type="submit"
                variant="outline"
                size="sm"
                disabled={
                  demoReadOnly ||
                  exporting ||
                  (protocol !== "native" && !epay) ||
                  missingNativeKeys ||
                  !hasNotifyOrigin ||
                  !activeProtocolEnabled
                }
              >
                {exporting ? (
                  <Spinner data-icon="inline-start" aria-hidden="true" />
                ) : (
                  <DownloadIcon data-icon="inline-start" aria-hidden="true" />
                )}
                下载含密钥的私有配置
              </Button>
            </div>
          </FieldGroup>
        </form>
      </Disclosure>

      <SecretDialog
        open={secretModal !== null}
        onOpenChange={(open) => !open && setSecretModal(null)}
        title={secretModal?.title ?? "密钥"}
        secret={secretModal?.secret ?? null}
        secretLabel={secretModal?.secretLabel}
        publicKey={secretModal?.publicKey}
        publicKeyLabel={secretModal?.publicKeyLabel}
        notice={secretModal?.notice}
      />

      <ConfirmDialog
        open={rotateTarget !== null}
        onOpenChange={(open) => !open && setRotateTarget(null)}
        title={`${rotateTarget?.isInitial ? "生成" : "轮换"}${rotateTarget?.label ?? "密钥"}`}
        description={rotateTarget ? rotationDescription(rotateTarget) : ""}
        confirmLabel={rotateTarget?.isInitial ? "确认生成" : "确认轮换"}
        destructive={!rotateTarget?.isInitial}
        pending={busyKey !== null}
        onConfirm={handleConfirmRotate}
      />

      <Dialog open={renameOpen} onOpenChange={(o) => !renaming && setRenameOpen(o)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader className="min-w-0 pr-8">
            <DialogTitle className="leading-snug">修改公开 API Client ID</DialogTitle>
            <DialogDescription>
              仅修改业务请求签名时使用的公开标识，历史订单与后台路由仍使用系统站点 ID（
              <span className="font-mono">{shortId(site.client_id)}</span>）。
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void handleRenameClientId();
            }}
            className="flex flex-col gap-4"
          >
            <Field data-invalid={Boolean(renameError) || undefined}>
              <FieldLabel htmlFor="rename-cid">新的公开 Client ID</FieldLabel>
              <Input
                id="rename-cid"
                value={nextApiClientId}
                className="font-mono"
                disabled={renaming}
                aria-invalid={Boolean(renameError) || undefined}
                onChange={(e) => {
                  setNextApiClientId(e.target.value);
                  if (renameError) setRenameError(null);
                }}
              />
              <FieldDescription>
                3–64 位字母、数字、<code className="font-mono text-foreground">.</code>、
                <code className="font-mono text-foreground">_</code> 或{" "}
                <code className="font-mono text-foreground">-</code>。
              </FieldDescription>
              {renameError && <FieldError>{renameError}</FieldError>}
            </Field>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={renaming}
                onClick={() => setRenameOpen(false)}
              >
                取消
              </Button>
              <Button type="submit" disabled={renaming}>
                <ButtonBusyContent pending={renaming}>保存修改</ButtonBusyContent>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
