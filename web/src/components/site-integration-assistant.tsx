import { useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { ApiError, queryClient, type Site } from "@/api/client";
import { isReadOnlyDemo } from "@/demo-mode";
import {
  getSiteEpay, rotateEpaySecret, saveSiteEpay, siteEpayKey, viewEpaySecret,
  type EpaySecret, type IntegrationProtocol, type SiteEpayConfiguration,
} from "@/api/integration";
import { useOptionalSystemStatus } from "@/features/system-status";
import { useDirtyDraft } from "@/drafts";
import { useOverlayCloseGuard } from "@/lib/overlay-context";
import { waitForOperation } from "@/lib/operation-timeout";
import { Link } from "@/navigation";
import { CopyValue } from "@/components/copy-value";
import { SecretViewDialog } from "@/components/secret-view-dialog";
import { ErrorNotice, Loading } from "@/components/request-state";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldTitle } from "@/components/ui/field";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemSeparator, ItemTitle } from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/admin-dialog";

export interface SiteIntegrationControls {
  discardDraft(): void;
  isWritePending(): boolean;
}

interface AssistantProps {
  site: Site;
  siteDirty?: boolean;
  disabled?: boolean;
  showClientId?: boolean;
  showKeyManagementLink?: boolean;
  clientIdAction?: ReactNode;
  onReloadSite: () => void;
  onProtocolChange?: (protocol: IntegrationProtocol) => void;
  selectedProtocol?: IntegrationProtocol;
  controlsRef?: Ref<SiteIntegrationControls>;
  onWritePendingChange?: (pending: boolean) => void;
}

const protocols = [
  { value: "native", label: "原生 API" },
  { value: "epay_v1", label: "易支付 V1" },
  { value: "epay_v2", label: "易支付 V2" },
] as const;

const secretLabels: Record<EpaySecret, string> = {
  epay_v1: "商户密钥", epay_merchant: "商户私钥", epay_platform: "平台私钥",
};
const rotationDescriptions: Record<EpaySecret, string> = {
  epay_v1: "旧商户密钥将立即失效。请同步更新业务网站的商户密钥。",
  epay_merchant: "旧商户私钥将不能用于新请求。请同步更新业务网站的商户私钥。",
  epay_platform: "响应和通知将改用新平台私钥签名。请同步更新业务网站的平台公钥。",
};

type Switches = Pick<SiteEpayConfiguration, "revision" | "v1_enabled" | "v2_enabled">;
type WriteCommand = {
  purpose: EpaySecret | null;
  values: Switches;
  keyVersion: number;
  controller: AbortController;
};

function keyVersion(configuration: SiteEpayConfiguration, purpose: EpaySecret): number {
  return purpose === "epay_v1" ? configuration.v1_key_version
    : purpose === "epay_merchant" ? configuration.merchant_key_version : configuration.platform_key_version;
}

export function SiteIntegrationAssistant(props: AssistantProps) {
  const [localProtocol, setLocalProtocol] = useState<IntegrationProtocol>("native");
  const protocol = props.selectedProtocol ?? localProtocol;
  const systemStatus = useOptionalSystemStatus();
  const statusOrigin = systemStatus?.status.data?.data.public_origin ?? "";
  const needsEpay = protocol !== "native";
  const query = useQuery({
    queryKey: siteEpayKey(props.site.client_id),
    queryFn: ({ signal }) => getSiteEpay(props.site.client_id, signal),
    enabled: needsEpay || !statusOrigin,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
  });
  const handleProtocolChange = (next: IntegrationProtocol) => {
    setLocalProtocol(next);
    props.onProtocolChange?.(next);
  };
  const fallbackConfig: SiteEpayConfiguration | undefined =
    !needsEpay && statusOrigin
      ? {
          client_id: props.site.client_id,
          pid: "",
          public_origin: statusOrigin,
          revision: 0,
          v1_enabled: false,
          v2_enabled: false,
          v1_key_version: 0,
          merchant_key_version: 0,
          platform_key_version: 0,
        }
      : undefined;
  const configuration = query.data ?? fallbackConfig;
  return <>
    {needsEpay && (
      <ErrorNotice error={query.error} retainedData={!!query.data} retry={() => { void query.refetch(); }} />
    )}
    {!configuration && query.isPending ? <Loading label="正在读取接入配置…" /> : configuration &&
      <IntegrationContent key={props.site.client_id} {...props}
        selectedProtocol={protocol}
        onProtocolChange={handleProtocolChange}
        configuration={configuration}
        readUnavailable={needsEpay && (query.isError || query.isPaused)}
        reading={needsEpay && query.isFetching}
        epayLoaded={Boolean(query.data)}
        onReload={async () => {
          const refreshed = await query.refetch();
          if (refreshed.error) throw refreshed.error;
          if (!refreshed.data) throw new Error("接入配置读取不完整，请重新读取。");
          props.onReloadSite();
          return refreshed.data;
        }} />}
  </>;
}

function IntegrationContent({ site, siteDirty = false, disabled = false, showClientId = true, showKeyManagementLink = true, clientIdAction, onProtocolChange, selectedProtocol, controlsRef, onWritePendingChange,
  configuration, reading, readUnavailable, epayLoaded, onReload }: AssistantProps & {
    configuration: SiteEpayConfiguration; reading: boolean; readUnavailable: boolean; epayLoaded: boolean; onReload: () => Promise<SiteEpayConfiguration>;
  }) {
  const id = useId();
  const [localProtocol, setProtocol] = useState<IntegrationProtocol>("native");
  const protocol = selectedProtocol ?? localProtocol;
  const readOnlyDemo = isReadOnlyDemo();
  const [draft, setDraft] = useState<{ base: Switches; values: Switches } | null>(null);
  const values = draft?.values ?? configuration;
  const dirty = draft !== null;
  const clearDraft = useDirtyDraft(dirty);
  const [error, setError] = useState<Error | null>(null);
  const [refreshRequired, setRefreshRequired] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [pendingRead, setPendingRead] = useState<{ purpose: EpaySecret; publicOnly: boolean } | null>(null);
  const [viewing, setViewing] = useState<{ purpose: EpaySecret; publicOnly: boolean } | null>(null);
  const [readError, setReadError] = useState<Error | null>(null);
  const [revealed, setRevealed] = useState<{ purpose: EpaySecret; secret: string; public_key?: string | null; publicOnly?: boolean } | null>(null);
  const [rotation, setRotation] = useState<EpaySecret | null>(null);
  const activeRead = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const activeWrite = useRef<AbortController | null>(null);
  const viewTrigger = useRef<HTMLButtonElement | null>(null);
  const rotationTrigger = useRef<HTMLButtonElement | null>(null);

  useLayoutEffect(() => () => {
    const controller = activeWrite.current;
    activeWrite.current = null;
    controller?.abort();
  }, []);

  const hideSecret = useCallback(() => {
    generation.current++;
    activeRead.current?.abort();
    activeRead.current = null;
    setPendingRead(null);
    setRevealed(null);
    setViewing(null);
    setReadError(null);
  }, []);

  useLayoutEffect(() => {
    hideSecret();
    const onHidden = () => { if (document.hidden) hideSecret(); };
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", hideSecret);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", hideSecret);
      generation.current++;
      activeRead.current?.abort();
      activeRead.current = null;
    };
  }, [site.client_id, site.revision, configuration.revision, protocol, hideSecret]);
  useEffect(() => {
    if (!revealed) return;
    const timer = window.setTimeout(hideSecret, 60_000);
    return () => window.clearTimeout(timer);
  }, [revealed, hideSecret]);
  useOverlayCloseGuard(() => activeWrite.current !== null);

  const persist = useMutation({
    networkMode: "always",
    retry: false,
    mutationFn: (command: WriteCommand) => waitForOperation(command.controller, signal => command.purpose
      ? rotateEpaySecret(site.client_id, command.purpose, command.values.revision, signal)
      : saveSiteEpay(site.client_id, command.values, signal)),
    onSuccess: async (saved, command) => {
      if (activeWrite.current !== command.controller) return;
      await queryClient.cancelQueries({ queryKey: siteEpayKey(site.client_id), exact: true });
      if (activeWrite.current !== command.controller) return;
      queryClient.setQueryData(siteEpayKey(site.client_id), saved);
      setDraft(null);
      clearDraft();
      setError(null);
      setRefreshRequired(false);
      setFeedback(command.purpose ? "密钥已更新，请更新业务网站配置。" : "易支付设置已保存。");
      if (command.purpose) setRotation(null);
    },
    onError: (reason, command) => {
      if (activeWrite.current !== command.controller) return;
      setError(reason);
      setRefreshRequired(true);
      setFeedback(reason instanceof ApiError && reason.status >= 400 && reason.status < 500
        ? "请重新读取配置，核对后再继续。" : "操作结果待确认，请重新读取配置。");
    },
    onSettled: (_data, _error, command) => {
      if (activeWrite.current === command.controller) activeWrite.current = null;
    },
  });
  useImperativeHandle(controlsRef, () => ({
    discardDraft() {
      clearDraft();
      setDraft(null);
    },
    isWritePending: () => activeWrite.current !== null || persist.isPending,
  }), [clearDraft, persist.isPending]);
  useLayoutEffect(() => {
    onWritePendingChange?.(persist.isPending);
    return () => onWritePendingChange?.(false);
  }, [onWritePendingChange, persist.isPending]);
  const busy = disabled || reading || pendingRead !== null || persist.isPending;
  const blocked = busy || siteDirty || dirty;
  const selected = protocols.find(item => item.value === protocol)!;
  const keyReady = (purpose: EpaySecret) => keyVersion(configuration, purpose) > 0;
  const protocolEnabled = protocol === "native" || (protocol === "epay_v1" ? configuration.v1_enabled : configuration.v2_enabled);
  const protocolIntendedEnabled = protocol === "native" || (protocol === "epay_v1" ? values.v1_enabled : values.v2_enabled);
  const keysReady = protocol === "native" || (protocol === "epay_v1"
    ? !!configuration.v1_key_version
    : !!configuration.merchant_key_version && !!configuration.platform_key_version);
  const fieldErrors = error instanceof ApiError ? error.fields : {};
  const needsRefresh = readUnavailable || refreshRequired || error instanceof ApiError && error.status === 409;
  const sitePath = "/sites/" + encodeURIComponent(site.client_id);
  const documentation = "https://github.com/Mashiro0619/PerPay/blob/main/docs/" +
    (protocol === "native" ? "integration-quickstart.md" : "epay-integration.md");

  function submit(purpose: EpaySecret | null) {
    if (activeWrite.current || busy || siteDirty || needsRefresh || (purpose && dirty)) return;
    const controller = new AbortController();
    activeWrite.current = controller;
    setError(null);
    setFeedback("");
    // Reopening after an interrupted write must read the current configuration.
    void queryClient.invalidateQueries({ queryKey: siteEpayKey(site.client_id), exact: true, refetchType: "none" });
    persist.mutate({
      purpose,
      values: { revision: purpose ? configuration.revision : values.revision, v1_enabled: values.v1_enabled, v2_enabled: values.v2_enabled },
      keyVersion: purpose ? keyVersion(configuration, purpose) : 0,
      controller,
    });
  }

  async function reloadConfiguration() {
    setRefreshRequired(true);
    const command = persist.variables;
    try {
      const remote = await onReload();
      if (draft) {
        // With boolean fields, concurrent edits either agree or affect different
        // switches. Preserve only our edits and take untouched fields remotely.
        const merged: Switches = {
          revision: remote.revision,
          v1_enabled: draft.values.v1_enabled === draft.base.v1_enabled ? remote.v1_enabled : draft.values.v1_enabled,
          v2_enabled: draft.values.v2_enabled === draft.base.v2_enabled ? remote.v2_enabled : draft.values.v2_enabled,
        };
        if (merged.v1_enabled === remote.v1_enabled && merged.v2_enabled === remote.v2_enabled) {
          setDraft(null);
          clearDraft();
          setFeedback("配置已重新读取，当前修改已与服务器一致。");
        } else {
          setDraft({ base: remote, values: merged });
          setFeedback("配置已重新读取，已保留你的修改，请核对后保存。");
        }
      } else if (command?.purpose) {
        const version = keyVersion(remote, command.purpose);
        setFeedback(version !== command.keyVersion
          ? `当前密钥版本已更新为 ${version}，请查看密钥并同步业务网站配置。`
          : version > 0 ? `当前密钥版本为 ${version}，与操作前一致。` : "当前尚未生成密钥。");
      } else {
        setFeedback("配置已重新读取。");
      }
      persist.reset();
      setError(null);
      setRefreshRequired(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason : new Error("读取失败，请重试。", { cause: reason }));
    }
  }

  async function read(purpose: EpaySecret, publicOnly = false) {
    if (document.hidden || blocked || activeRead.current || activeWrite.current) return;
    const controller = new AbortController();
    activeRead.current = controller;
    const current = ++generation.current;
    setViewing({ purpose, publicOnly });
    setPendingRead({ purpose, publicOnly });
    setRevealed(null);
    setReadError(null);
    setFeedback("");
    try {
      const secret = await viewEpaySecret(site.client_id, purpose, controller.signal);
      if (current === generation.current && !controller.signal.aborted && !document.hidden) {
        if (publicOnly && !secret.public_key) throw new Error("未读取到平台公钥，请重试。");
        setRevealed({ purpose, secret: publicOnly ? "" : secret.secret, public_key: secret.public_key, publicOnly });
      }
    } catch (reason) {
      if (current === generation.current && !controller.signal.aborted) {
        setReadError(reason instanceof Error ? reason : new Error("请求失败，请重试。", { cause: reason }));
        if (reason instanceof ApiError && reason.status === 409) setRefreshRequired(true);
      }
    } finally {
      if (activeRead.current === controller) { activeRead.current = null; setPendingRead(null); }
    }
  }

  function credential(purpose: EpaySecret, publicOnly = false) {
    const label = publicOnly ? "平台公钥" : secretLabels[purpose];
    const hint = publicOnly
      ? "填写到业务网站的「平台公钥」栏，用于验证本系统返回与回调通知的签名。"
      : purpose === "epay_v1"
        ? "用于业务网站与本系统通信时的签名与验签。"
        : purpose === "epay_merchant"
          ? "填写到业务网站的「商户私钥」栏，用于发起下单请求签名。"
          : "本系统服务端签名密钥；更换后需同步更新业务网站中配置的平台公钥。";
    const ready = keyReady(purpose);
    const rotationLabel = (ready ? "更换" : "生成") + label;
    const labelId = id + "-" + purpose + (publicOnly ? "-public" : "");
    return <div key={labelId} className="min-w-0">
      <Item role="group" aria-labelledby={labelId} size="sm" className="rounded-none border-0">
        <ItemContent>
          <ItemTitle id={labelId}>{label}</ItemTitle>
          <ItemDescription className="text-xs">{hint}</ItemDescription>
        </ItemContent>
        <ItemActions>
          {publicOnly && !ready ? (
            <span className="text-xs text-muted-foreground">生成平台私钥后自动生成</span>
          ) : (
            <ButtonGroup aria-label={label + "操作"}>
              {ready && (
                <Button type="button" variant="outline" size="sm" aria-label={"查看" + label}
                  disabled={blocked || readOnlyDemo}
                  title={readOnlyDemo ? "只读演示模式下不可查看密钥" : undefined}
                  onClick={event => { viewTrigger.current = event.currentTarget; void read(purpose, publicOnly); }}>
                  查看
                </Button>
              )}
              {!publicOnly && <Button type="button" variant="outline" size="sm" aria-label={rotationLabel}
                disabled={blocked || needsRefresh || readOnlyDemo}
                title={readOnlyDemo ? "只读演示模式下不可修改密钥" : undefined}
                onClick={event => {
                  rotationTrigger.current = event.currentTarget;
                  persist.reset(); setError(null); setRotation(purpose);
                }}>{ready ? "更换" : "生成"}</Button>}
            </ButtonGroup>
          )}
        </ItemActions>
      </Item>
    </div>;
  }
  return <Card size="sm" data-site-integration>
    <CardHeader>
      <CardTitle role="heading" aria-level={2}>网站接入助手</CardTitle>
    </CardHeader>
    <CardContent className="@container/integration flex min-w-0 flex-col gap-5">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <ToggleGroup aria-label="接入协议" value={[protocol]} variant="outline" spacing={0} className="max-w-full flex-wrap"
          disabled={busy} onValueChange={value => { if (value[0]) {
            setProtocol(value[0] as IntegrationProtocol); onProtocolChange?.(value[0] as IntegrationProtocol); setFeedback("");
          } }}>
          {protocols.map(item => <ToggleGroupItem key={item.value} value={item.value} className="px-2.5 text-muted-foreground aria-pressed:bg-secondary aria-pressed:font-medium aria-pressed:text-foreground dark:aria-pressed:bg-zinc-700 dark:aria-pressed:text-white">{item.label}</ToggleGroupItem>)}
        </ToggleGroup>
        {protocol !== "native" && <Field orientation="horizontal" className="w-auto gap-2">
          <FieldLabel htmlFor={id + "-enabled"}>启用{selected.label}</FieldLabel>
          <Switch id={id + "-enabled"} aria-label={"启用" + selected.label}
            checked={protocol === "epay_v1" ? values.v1_enabled : values.v2_enabled}
            disabled={busy || siteDirty} onCheckedChange={enabled => {
              const base = draft?.base ?? configuration;
              const changed = { revision: base.revision,
                v1_enabled: protocol === "epay_v1" ? enabled : values.v1_enabled,
                v2_enabled: protocol === "epay_v2" ? enabled : values.v2_enabled };
              setDraft(changed.v1_enabled === base.v1_enabled && changed.v2_enabled === base.v2_enabled ? null : { base, values: changed });
            }} />
        </Field>}
      </div>
      <ErrorNotice error={rotation ? null : error} />
      {Object.entries(fieldErrors).map(([field, message]) =>
        <p key={field} className="text-sm text-destructive">{message}</p>)}
      {needsRefresh && <Button type="button" variant="outline" className="self-start" disabled={busy} onClick={() => {
        void reloadConfiguration();
      }}>重新读取配置</Button>}
      {siteDirty && <Alert><AlertDescription>网站配置有未保存的修改，请先保存或撤销，再管理密钥。</AlertDescription></Alert>}
      {dirty && <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={busy || siteDirty || needsRefresh} onClick={() => submit(null)}>保存易支付设置</Button>
        <Button type="button" variant="outline" disabled={busy} onClick={() => { setDraft(null); clearDraft(); }}>撤销易支付修改</Button>
      </div>}
      {protocol !== "native" && !epayLoaded ? (
        <Loading label="正在读取易支付配置…" />
      ) : (
        <>
          {!protocolEnabled && !protocolIntendedEnabled && (
            <div role="status" className="rounded-lg border border-dashed bg-muted/20 px-3.5 py-2.5 text-xs text-muted-foreground">
              {selected.label}当前未启用。开启右上角开关并保存后，即可使用该协议接收新订单。
            </div>
          )}
          {protocolIntendedEnabled && !keysReady && (
            <Alert><AlertDescription>接入密钥尚未就绪，请先生成对应密钥后再发起下单。</AlertDescription></Alert>
          )}
          {feedback && <p role="status" className="text-xs text-muted-foreground">{feedback}</p>}
          {(protocol === "native" || protocolIntendedEnabled || keysReady) && (
            <>
              <FieldGroup className={showClientId || protocol !== "native" ? "grid min-w-0 grid-cols-1 gap-3 @lg/integration:grid-cols-2" : "grid min-w-0 grid-cols-1 gap-3"}>
                <Field className="settings-metric-tile gap-1.5">
                  <FieldTitle className="text-xs text-muted-foreground">{protocol === "native" ? "PerPay 服务地址" : "易支付网关"}</FieldTitle>
                  {configuration.public_origin
                    ? <CopyValue value={configuration.public_origin.replace(/\/$/, "") + (protocol === "native" ? "" : "/")} label="复制接入地址" />
                    : <FieldDescription>请先配置服务端公开地址。</FieldDescription>}
                </Field>
                {(showClientId || protocol !== "native") && <Field className="settings-metric-tile gap-1.5">
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                    <FieldTitle className="text-xs text-muted-foreground">{protocol === "native" ? "网站 ID（client_id）" : "商户 PID"}</FieldTitle>
                    {protocol === "native" && clientIdAction}
                  </div>
                  <CopyValue value={protocol === "native" ? site.api_client_id ?? site.client_id : configuration.pid} label={protocol === "native" ? "复制网站 ID" : "复制商户 PID"} />
                  {protocol === "native" && clientIdAction && siteDirty && <FieldDescription>请先保存或撤销当前配置修改，再更换网站 ID。</FieldDescription>}
                </Field>}
              </FieldGroup>
              {protocol === "native"
                ? showClientId && showKeyManagementLink && <Link to={sitePath + "/settings/integration"} className={buttonVariants({ variant: "outline", size: "sm", className: "self-start" })}>管理 API 与通知密钥</Link>
                : <ItemGroup className="gap-0 overflow-hidden rounded-lg border bg-muted/15">
                  {credential(protocol === "epay_v1" ? "epay_v1" : "epay_merchant")}
                  {protocol === "epay_v2" && <>
                    <ItemSeparator className="my-0" />
                    {credential("epay_platform", true)}
                    <ItemSeparator className="my-0" />
                    {credential("epay_platform")}
                  </>}
                </ItemGroup>}
            </>
          )}
        </>
      )}
      <Separator />
      <div className="flex min-w-0 flex-wrap gap-2">
        <a data-external-link href={documentation} target="_blank" rel="noopener noreferrer"
          className={buttonVariants({ variant: "outline", size: "sm" })}><ExternalLink data-icon="inline-start" />接入文档</a>
        <Link to={sitePath + "/orders"} className={buttonVariants({ variant: "outline", size: "sm" })}>查看网站订单</Link>
        {site.configuration.notifications_enabled && (
          <Link to={sitePath + "/notifications"} className={buttonVariants({ variant: "outline", size: "sm" })}>查看通知记录</Link>
        )}
      </div>
    </CardContent>
    <SecretViewDialog open={viewing !== null} title={viewing?.publicOnly ? "平台公钥" : viewing ? secretLabels[viewing.purpose] : "查看密钥"}
      pending={pendingRead !== null} error={readError} onClose={hideSecret} finalFocus={() => viewTrigger.current}
      onRetry={() => { if (viewing) void read(viewing.purpose, viewing.publicOnly); }}
      values={revealed ? [
        { label: revealed.publicOnly ? "平台公钥" : secretLabels[revealed.purpose], value: revealed.publicOnly ? revealed.public_key! : revealed.secret },
        ...(!revealed.publicOnly && revealed.purpose === "epay_merchant" && revealed.public_key
          ? [{ label: "商户公钥", value: revealed.public_key }] : []),
      ] : []} />
    <AlertDialog open={rotation !== null} onOpenChange={(open, event) => {
      if (!open && persist.isPending) event.cancel();
      else if (!open) setRotation(null);
    }}>
      <AlertDialogContent finalFocus={() => rotationTrigger.current}><AlertDialogHeader>
        <AlertDialogTitle>{rotation && keyReady(rotation) ? "更换" : "生成"}{rotation ? secretLabels[rotation] : "密钥"}？</AlertDialogTitle>
        <AlertDialogDescription>{rotation && keyReady(rotation) ? rotationDescriptions[rotation] : "生成后，请将接入密钥配置到业务网站。"}</AlertDialogDescription>
      </AlertDialogHeader>
      <ErrorNotice error={error} showDiagnostics={false} />
      {persist.isError && <p>请关闭后重新读取配置，核对当前密钥。</p>}
      <AlertDialogFooter><AlertDialogCancel disabled={persist.isPending}>{persist.isError ? "关闭" : "取消"}</AlertDialogCancel>
        <AlertDialogAction variant={rotation && keyReady(rotation) ? "destructive" : "default"}
          disabled={blocked || needsRefresh || persist.isError} onClick={() => { if (rotation && !persist.isError) submit(rotation); }}>
          {persist.isPending && <Spinner data-icon="inline-start" />}
          {persist.isPending ? "正在处理…" : rotation && keyReady(rotation) ? "确认更换" : "生成密钥"}
        </AlertDialogAction>
      </AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
  </Card>;
}
