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
import { api, ApiError, queryClient, result, type Site } from "@/api/client";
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
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { toast } from "@/components/ui/toast";
import { useAuth } from "@/context/auth";
import { sitesKey, useWorkspace } from "@/context/workspace";
import { boundAccounts, canCollect, siteCollectionStatus } from "@/lib/site-collection";
import { triggerBlobDownload } from "@/lib/download";
import { GraceChoice, PreviousKey, WebhookTest } from "./native-integration-tools";
import { dateTime, shortId } from "@/lib/format";
import { useOperationKey } from "@/lib/idempotency";
import { siteBasePath } from "@/lib/scope";

interface EndpointSpec {
  readonly method: string;
  readonly path: string;
  readonly purpose: string;
}

const PROTOCOL_ENDPOINTS: Record<IntegrationProtocol, ReadonlyArray<EndpointSpec>> = {
  native: [
    { method: "GET", path: "/api/v2/system/status", purpose: "检查接单与通知状态" },
    { method: "POST", path: "/api/v2/orders", purpose: "创建收款订单" },
    { method: "GET", path: "/api/v2/orders/{orderId}", purpose: "按系统订单号查询" },
    {
      method: "GET",
      path: "/api/v2/orders/by-merchant-no/{merchantOrderNo}",
      purpose: "按商户单号查询",
    },
    { method: "POST", path: "/api/v2/orders/{orderId}/actions/close", purpose: "关闭待付收银台" },
    { method: "POST", path: "/api/v2/orders/by-merchant-no/{merchantOrderNo}/actions/close", purpose: "按商户单号关单" },
    { method: "GET", path: "/api/v2/orders", purpose: "筛选订单" },
    { method: "GET", path: "/api/v2/events", purpose: "补拉收款事件" },
    { method: "GET", path: "/api/v2/events/{eventId}", purpose: "查询通知事件详情" },
  ],
  epay_v1: [
    { method: "GET/POST", path: "/submit.php", purpose: "页面跳转支付" },
    { method: "POST", path: "/mapi.php", purpose: "服务端下单" },
    { method: "GET/POST", path: "/api.php", purpose: "订单与商户查询" },
  ],
  epay_v2: [
    { method: "GET/POST", path: "/api/pay/submit", purpose: "页面跳转支付" },
    { method: "POST", path: "/api/pay/create", purpose: "服务端下单" },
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
const PLATFORM_KEY_NOTICE = "只向商户提供平台公钥，切勿提供平台私钥。";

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
    return isInitial ? "请将回调密钥保存到业务后端，用于验证通知。"
      : "保留旧密钥期间，通知同时附上新旧签名。请在到期前更新接收端。";
  }
  if (kind === "api_secret") {
    return isInitial ? "请将 API 密钥和密钥编号一起保存到业务后端。"
      : "密钥和编号将一起更换。请在旧密钥到期前更新业务后端。";
  }
  return isInitial
    ? "请将生成的密钥保存到业务后端。"
    : "旧密钥将立即失效。请同步更新业务后端，否则请求会被拒绝。";
}

const PROTOCOL_OPTIONS: ReadonlyArray<{ value: IntegrationProtocol; label: string }> = [
  { value: "native", label: "原生 API" },
  { value: "epay_v1", label: "易支付 V1" },
  { value: "epay_v2", label: "易支付 V2" },
];

const PROTOCOL_LABEL: Record<IntegrationProtocol, string> = {
  native: "原生 API v2",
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
  const lines: string[] = [];
  if (protocol === "native") {
    lines.push(
      "# 业务后端接入配置（必填）",
      "PERPAY_URL=<YOUR_PERPAY_URL>",
      "PERPAY_SITE_ID=<YOUR_SITE_ID>",
      "PERPAY_CLIENT_ID=<YOUR_CLIENT_ID>",
      "PERPAY_API_KEY_ID=<YOUR_API_KEY_ID>",
      "PERPAY_API_SECRET=<YOUR_API_SECRET>",
      "PERPAY_WEBHOOK_SECRET=<YOUR_WEBHOOK_SECRET>",
      "",
      "# 签名请求头",
      "# X-PerPay-Key-Id",
      "# X-PerPay-Client-Id",
      "# X-PerPay-Timestamp",
      "# X-PerPay-Nonce",
      "# X-PerPay-Signature",
    );
  } else {
    lines.push(
      "# 易支付商户接入配置（必填）",
      "EPAY_URL=<YOUR_EPAY_URL>/",
      "EPAY_PID=<YOUR_EPAY_PID>",
    );
    if (protocol === "epay_v1") {
      lines.push("EPAY_V1_KEY=<YOUR_EPAY_V1_KEY>");
    } else {
      lines.push(
        "EPAY_MERCHANT_PRIVATE_KEY=<YOUR_MERCHANT_PRIVATE_KEY>",
        "EPAY_PLATFORM_PUBLIC_KEY=<YOUR_PLATFORM_PUBLIC_KEY>",
      );
    }
  }
  lines.push(
    "",
    "# 以下为官方 Node.js 联调示例（examples/node-client）专用变量，接入自有后端可忽略",
    `PAYMENT_PROTOCOL=${protocol}`,
    "DEMO_NOTIFY_URL=<YOUR_NOTIFY_URL>",
    "DEMO_RETURN_URL=",
    "DEMO_PORT=6196",
    `DEMO_DATA_DIR=./data/demo-${protocol}`,
  );
  return lines.join("\n") + "\n";
}

function NativeIdentifier({ label, value }: { label: string; value: string }) {
  return (
    <MetaRow
      wrap
      label={label}
      className="max-sm:flex-col max-sm:gap-0.5 max-sm:items-stretch max-sm:[&>span:last-child]:text-left"
      labelClassName="max-sm:text-xs"
      value={<CopyText subtle wrap label={label} value={value}
        className="leading-5 sm:text-right! [&>span]:break-normal [&>span]:wrap-anywhere [&>span]:text-balance" />}
    />
  );
}

export function integrationBrief(protocol: IntegrationProtocol): string {
  return [
    `为我的业务后端接入 PerPay ${PROTOCOL_LABEL[protocol]}。先阅读本项目的订单模型和履约流程。`,
    "用下方占位符生成 .env.example。实际值由站长在后端填写，不要索取、输出或提交真实密钥。",
    protocol === "native"
      ? "以部署地址下的 /llms-full.txt 和版本对应的 openapi.yaml 为准。请求按最终路径、原始查询串和正文签名。通知先验原始字节、时间和网站身份，再比较事件号与订单归属。"
      : "按随版本提供的 docs/epay-integration.md 接入。验签并核对商户、单号、渠道和原价，异步处理成功后回复 success。撤销后需主动查单核对。",
    "商品原价和应付金额可能不同。买家按应付付款，商户按原价核单。浏览器回跳不触发发货。",
    protocol === "native"
      ? "保持商户单号和幂等键稳定。按事件号去重，按订单版本合并查单、通知与补拉。保存事件和履约任务后回复 HTTP 200、application/json 和 {\"ack\":true}。WEBHOOK_TEST 不创建订单。"
      : "同一业务单号重试要沿用原参数。money 保持商品原价。注意浏览器回跳与异步通知会分别到达。",
    "用模拟数据验证加价、减价、超时重试、重复通知、撤销再确认和一次履约。禁止直接发起真实支付。",
    "",
    integrationTemplate(protocol),
  ].join("\n");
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
  const { openTestPayment, accounts } = useWorkspace();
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

  const [rotateTarget, openRotation] = useState<RotationTarget | null>(null);
  const [graceSeconds, setGraceSeconds] = useState(86_400);
  const setRotateTarget = (next: RotationTarget | null) => {
    if (next) setGraceSeconds(86_400);
    openRotation(next);
  };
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

  const epayAccessLost =
    epayQuery.error instanceof ApiError &&
    (epayQuery.error.status === 401 || epayQuery.error.status === 403);
  const epay = epayAccessLost ? undefined : epayQuery.data;
  const publicClientId = site.api_client_id ?? site.client_id;
  const gatewayOrigin = epay?.public_origin?.replace(/\/$/, "") || window.location.origin;
  const hasNotifyOrigin = Boolean(site.configuration.notification_origin?.trim());
  const bound = boundAccounts(site.configuration.collection, accounts);
  const collection = siteCollectionStatus(site.configuration.accepting_orders, bound);
  const configured = bound.filter(canCollect).length;
  const accountLink = bound.length === 1 ? `/accounts/${encodeURIComponent(bound[0]!.id)}` : "/accounts";
  const missingNativeWebhookSecret =
    protocol === "native" && site.configuration.notifications_enabled && !site.secrets.webhook_secret;
  const activeProtocolEnabled =
    protocol === "native" ||
    (protocol === "epay_v1" ? Boolean(epay?.v1_enabled) : Boolean(epay?.v2_enabled));
  const missingNativeKeys = protocol === "native" && (!site.secrets.api_secret || !site.secrets.webhook_secret);
  const needsCallbackSetup = !hasNotifyOrigin || !site.configuration.notifications_enabled;
  const callbackHint = missingNativeKeys
    ? "请生成缺少的密钥，保存到业务后端。"
    : protocol !== "native" && !epay
      ? null
      : !activeProtocolEnabled
        ? `请启用 ${PROTOCOL_LABEL[protocol]} 并配置业务后端。`
        : needsCallbackSetup
          ? "如需回调，请填写通知域名并开启通知。"
          : protocol === "native" ? null : "从业务网站下一笔订单，付款后在「回调通知」核对结果。";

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
        ...(kind === "api_secret" && (res.data.key_id ?? site.api_key_id)
          ? { publicKey: res.data.key_id ?? site.api_key_id, publicKeyLabel: "API 密钥编号（X-PerPay-Key-Id）" }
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
          description: "明文已清除，请重新查看并更新业务后端。",
          type: "success",
        });
      }
    };
    setBusyKey(rotateTarget.kind);
    try {
      if (rotateTarget.kind === "api_secret" || rotateTarget.kind === "webhook_secret") {
        const apiKey = rotateTarget.kind === "api_secret";
        const previousRevision = rotateTarget.revision;
        const request = {
          path: { clientId: site.client_id },
          body: { revision: previousRevision, ...(!isInitial && { grace_seconds: graceSeconds }) },
        };
        const res = await result(apiKey ? api.rotateSiteApiSecret(request) : api.rotateSiteWebhookSecret(request));
        onSiteUpdated(res.data.site, previousRevision);
        const until = apiKey ? res.data.site.api_previous_expires_at : res.data.site.webhook_previous_expires_at;
        showRotated({
          title: (isInitial ? "" : "新的") + rotateTarget.label,
          secret: res.data.secret,
          ...(apiKey ? { publicKey: res.data.key_id ?? res.data.site.api_key_id, publicKeyLabel: "API 密钥编号（X-PerPay-Key-Id）" } : {}),
          notice: isInitial ? (apiKey ? "密钥和编号请一起保存到业务后端。" : "请保存到通知接收端。")
            : until ? `旧密钥有效至 ${dateTime(until)}，请在此之前更新业务后端。` : "旧密钥已失效，请立即更新业务后端。",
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
              ? "请将密钥保存到业务后端。"
              : "旧密钥已失效，请立即更新业务后端。",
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
      toast.add({ title: "正在下载私有配置，请勿转发", type: "success" });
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
          className="max-w-full max-[22rem]:w-full"
        >
          {PROTOCOL_OPTIONS.map((opt) => {
            const enabled =
              opt.value === "native"
                ? Boolean(site.secrets.api_secret)
                : opt.value === "epay_v1"
                  ? Boolean(epay?.v1_enabled)
                  : Boolean(epay?.v2_enabled);
            return (
              <ToggleGroupItem key={opt.value} value={opt.value} className="gap-1.5 px-3 max-[22rem]:h-auto max-[22rem]:min-h-7 max-[22rem]:min-w-0 max-[22rem]:flex-1 max-[22rem]:gap-1 max-[22rem]:px-1! max-[22rem]:py-1 max-[22rem]:whitespace-normal max-[18rem]:text-[5vw]">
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
        <div className="grid w-full grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] gap-x-3 gap-y-1.5 sm:flex sm:w-auto sm:flex-wrap sm:items-center sm:gap-x-4">
          <span className="inline-flex min-w-0 items-start gap-1.5 text-foreground">
            {collection.tone === "success" ? (
              <CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0 text-success-foreground" aria-hidden="true" />
            ) : (
              <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0 text-warning-foreground" aria-hidden="true" />
            )}
            <span>{site.configuration.accepting_orders ? collection.label : "已暂停接单"}</span>
          </span>
          <span className="inline-flex min-w-0 items-start gap-1.5 text-foreground">
            {configured > 0 ? (
              <CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0 text-success-foreground" aria-hidden="true" />
            ) : (
              <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0 text-warning-foreground" aria-hidden="true" />
            )}
            {bound.length ? (
              <Link to={accountLink} className="underline underline-offset-4">
                {configured ? `${configured} 个账号已配置` : "前往配置收款账号"}
              </Link>
            ) : <span>{site.configuration.collection?.accounts.length ? "待核对收款账号" : "未绑定收款账号"}</span>}
          </span>
          <span className="inline-flex min-w-0 items-start gap-1.5 text-foreground">
            {hasNotifyOrigin ? (
              <CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0 text-success-foreground" aria-hidden="true" />
            ) : (
              <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0 text-warning-foreground" aria-hidden="true" />
            )}
            <span>{hasNotifyOrigin ? "回调域名已配置" : "未配置回调域名"}</span>
          </span>
          <span className="inline-flex min-w-0 items-start gap-1.5 text-foreground">
            {missingNativeWebhookSecret ? (
              <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0 text-warning-foreground" aria-hidden="true" />
            ) : site.configuration.notifications_enabled ? (
              <CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0 text-success-foreground" aria-hidden="true" />
            ) : (
              <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            )}
            <span>
              {missingNativeWebhookSecret
                ? "已开通知但尚未生成原生回调密钥"
                : site.configuration.notifications_enabled
                  ? "回调通知已开启"
                  : "回调通知未开启"}
            </span>
          </span>
        </div>
        {needsCallbackSetup && (
          <Link
            to={`${siteBasePath(site.client_id)}/settings`}
            className="shrink-0 font-medium text-foreground underline underline-offset-4"
          >
            前往基本信息
          </Link>
        )}
        {callbackHint && <p className="basis-full text-muted-foreground">{callbackHint}</p>}
      </div>

      {/* Active protocol panel */}
      {protocol === "native" ? (
        <div className="overflow-hidden rounded-lg border bg-card">
          <div className="flex flex-col gap-1 border-b border-border/70 px-4 py-3.5 sm:px-5 sm:py-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-foreground">
                原生 API v2<span className="hidden sm:inline">（HMAC-SHA256）</span>
              </h3>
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
              <NativeIdentifier label={publicClientId === site.client_id ? "网站 ID / Client ID" : "Client ID"}
                value={publicClientId} />
              {publicClientId !== site.client_id && (
                <NativeIdentifier label="网站 ID" value={site.client_id} />
              )}
              {site.secrets.api_secret && site.api_key_id && (
                <NativeIdentifier label="API 密钥编号" value={site.api_key_id} />
              )}
              {epay?.public_origin && <NativeIdentifier label="网关地址" value={epay.public_origin} />}
            </div>
          </div>

          <div className="divide-y divide-border/70">
            {(["api_secret", "webhook_secret"] as const).map(kind => {
              const apiKey = kind === "api_secret";
              const label = apiKey ? "API 签名密钥" : "回调通知密钥";
              const generated = site.secrets[kind];
              return (
                <div key={kind} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3.5 sm:px-5">
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="text-sm font-medium">{label}</span>
                    <span className="text-xs text-muted-foreground">
                      {!generated ? "尚未生成" : apiKey ? "已生成" : "已生成 · 验证回调签名"}
                    </span>
                    {generated && !demoReadOnly && (
                      <PreviousKey key={site.client_id + kind} site={site} purpose={kind}
                        disabled={busyKey !== null} onUpdated={onSiteUpdated} />
                    )}
                  </div>
                  {!demoReadOnly && (
                    <div className="flex items-center gap-1.5">
                      {generated && (
                        <Button type="button" variant="outline" size="xs" disabled={busyKey !== null}
                          onClick={() => void handleViewSecret(kind, label)}>
                          {busyKey === kind ? <Spinner data-icon="inline-start" aria-hidden="true" />
                            : <EyeIcon data-icon="inline-start" aria-hidden="true" />}
                          查看
                        </Button>
                      )}
                      <Button type="button" variant="ghost" size="xs" disabled={busyKey !== null}
                        onClick={() => setRotateTarget({ kind, label, revision: site.revision, isInitial: !generated })}>
                        <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
                        {generated ? "轮换" : "生成"}
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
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
                在业务网站填写网关地址、PID 和 V1 商户密钥。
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
              <MetaRow
                wrap
                label="网关地址"
                value={<CopyText subtle wrap value={epay.public_origin} className="text-right! leading-5" />}
              />
            )}
            <MetaRow
              wrap
              label="商户 PID"
              value={<CopyText subtle wrap value={epay.pid} className="text-right! leading-5" />}
            />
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
                在业务网站配置商户私钥和平台公钥。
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
              <MetaRow
                wrap
                label="网关地址"
                value={<CopyText subtle wrap value={epay.public_origin} className="text-right! leading-5" />}
              />
            )}
            <MetaRow
              wrap
              label="商户 PID"
              value={<CopyText subtle wrap value={epay.pid} className="text-right! leading-5" />}
            />
          </div>
          <div className="divide-y divide-border/70">
            {(
              [
                {
                  key: "epay_merchant",
                  label: "V2 商户密钥对",
                  hint: "用商户私钥为请求签名",
                  ver: epay.merchant_key_version,
                },
                {
                  key: "epay_platform",
                  label: "V2 平台密钥对",
                  hint: "用平台公钥验证回调签名",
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

      {protocol === "native" && !needsCallbackSetup && !missingNativeWebhookSecret && !demoReadOnly && (
        <WebhookTest key={site.client_id + ":" + site.revision} site={site} url={notifyUrl} onChange={setNotifyUrl} />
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
                key={ep.method + ep.path}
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
            <div className="flex items-center gap-1 text-xs text-muted-foreground">
              AI 接入包
              <CodeBlockCopyButton value={integrationBrief(protocol)} label="复制 AI 接入包" copiedLabel="已复制 AI 接入包" />
            </div>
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
                仅存入业务后端。若泄露，请立即轮换密钥并更新配置。
              </AlertDescription>
            </Alert>
            {!activeProtocolEnabled && (
              <p className="flex flex-wrap items-center gap-1.5 rounded-md border border-warning-foreground/25 bg-warning/20 px-3 py-2 text-xs text-foreground">
                <AlertCircleIcon
                  className="size-3.5 shrink-0 text-warning-foreground"
                  aria-hidden="true"
                />
                <span>
                  请先启用 {PROTOCOL_LABEL[protocol]}。
                </span>
              </p>
            )}
            {!hasNotifyOrigin && (
              <p className="flex flex-wrap items-center gap-1.5 rounded-md border border-warning-foreground/25 bg-warning/20 px-3 py-2 text-xs text-foreground">
                <AlertCircleIcon
                  className="size-3.5 shrink-0 text-warning-foreground"
                  aria-hidden="true"
                />
                <span>请在</span>
                <Link
                  to={`${siteBasePath(site.client_id)}/settings`}
                  className="font-medium underline underline-offset-4"
                >
                  基本信息
                </Link>
                <span>填写并保存回调通知域名。</span>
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
        title={(() => {
          const verb = rotateTarget?.isInitial ? "生成" : "轮换";
          const label = rotateTarget?.label ?? "密钥";
          return `${verb}${/^[A-Za-z0-9]/.test(label) ? " " : ""}${label}`;
        })()}
        description={rotateTarget ? rotationDescription(rotateTarget) : ""}
        summary={<span>{site.configuration.name} · Client ID {shortId(publicClientId)}</span>}
        confirmLabel={rotateTarget?.isInitial ? "确认生成" : "确认轮换"}
        destructive={!rotateTarget?.isInitial}
        pending={busyKey !== null}
        onConfirm={handleConfirmRotate}
      >
        {rotateTarget && !rotateTarget.isInitial &&
          (rotateTarget.kind === "api_secret" || rotateTarget.kind === "webhook_secret") && (
          <GraceChoice value={graceSeconds} onChange={setGraceSeconds}
            replacing={Date.parse((rotateTarget.kind === "api_secret" ? site.api_previous_expires_at : site.webhook_previous_expires_at) ?? "") > Date.now()} />
        )}
      </ConfirmDialog>

      <Dialog open={renameOpen} onOpenChange={(o) => !renaming && setRenameOpen(o)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader className="min-w-0 pr-8">
            <DialogTitle className="leading-snug">修改公开 API Client ID</DialogTitle>
            <DialogDescription>
              修改后请同步更新业务后端。历史订单仍归属「{site.configuration.name}」。
              <span className="mt-2 block">当前 Client ID</span>
              <span className="block font-mono text-xs text-balance break-all">{publicClientId}</span>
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
              <Textarea
                id="rename-cid"
                value={nextApiClientId}
                rows={2}
                spellCheck={false}
                autoCapitalize="none"
                className="min-h-10 resize-none font-mono break-all"
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }}
                disabled={renaming}
                aria-invalid={Boolean(renameError) || undefined}
                onChange={(e) => {
                  setNextApiClientId(e.target.value.replace(/[\r\n]/g, ""));
                  if (renameError) setRenameError(null);
                }}
              />
              <FieldDescription>
                3–64 位，以英文字母或数字开头，可含点、下划线和连字符。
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
