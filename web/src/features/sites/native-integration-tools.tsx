// SPDX-License-Identifier: MIT
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { api, result, type Site, type WebhookDiagnosticEnvelope } from "@/api/client";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyText } from "@/components/copy-text";
import { Disclosure } from "@/components/disclosure";
import { Button, ButtonBusyContent } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { usePendingAction } from "@/hooks/use-pending-action";
import { dateTime } from "@/lib/format";
import { webhookErrorLabel } from "@/lib/labels";

type Purpose = "api_secret" | "webhook_secret";

export function GraceChoice({ value, onChange, replacing }: {
  value: number;
  onChange: (seconds: number) => void;
  replacing: boolean;
}) {
  const id = useId();
  return (
    <Field>
      <FieldLabel id={id}>旧密钥保留多久</FieldLabel>
      <ToggleGroup variant="outline" size="sm" spacing={0} className="w-full" aria-labelledby={id}
        value={[String(value)]} onValueChange={items => { if (items[0]) onChange(Number(items[0])); }}>
        {([[0, "立即失效"], [3600, "1 小时"], [86400, "24 小时"], [604800, "7 天"]] as const)
          .map(([seconds, label]) => (
            <ToggleGroupItem key={seconds} value={String(seconds)} className="min-w-0 flex-1">{label}</ToggleGroupItem>
          ))}
      </ToggleGroup>
      {replacing && <p className="text-sm text-destructive">上一次轮换保留的密钥将立即失效。</p>}
    </Field>
  );
}

export function PreviousKey({ site, purpose, disabled, onUpdated }: {
  site: Site;
  purpose: Purpose;
  disabled: boolean;
  onUpdated: (updated: Site, previousRevision?: number) => void;
}) {
  const apiKey = purpose === "api_secret";
  const expiresAt = apiKey ? site.api_previous_expires_at : site.webhook_previous_expires_at;
  const [now, setNow] = useState(Date.now);
  const [revision, setRevision] = useState<number | null>(null);
  const [busy, submit] = usePendingAction();
  const end = expiresAt ? Date.parse(expiresAt) : 0;
  useEffect(() => {
    if (end <= now) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(end - Date.now(), 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [end, now]);
  if (!end || end <= now) return null;
  const revoke = async () => {
    if (revision === null || busy) return;
    await submit(async () => {
      const request = { path: { clientId: site.client_id }, body: { revision } };
      const response = await result(apiKey ? api.revokePreviousSiteApiSecret(request) : api.revokePreviousSiteWebhookSecret(request));
      onUpdated(response.data, revision);
      toast.add({ title: "旧密钥已停用", type: "success" });
      setRevision(null);
    }, (err) => {
      toast.add({ title: "停用失败", description: err instanceof Error ? err.message : undefined, type: "error" });
    });
  };
  return (
    <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
      <span>旧密钥有效至 {dateTime(end)}</span>
      <Button type="button" size="xs" variant="link" disabled={disabled || busy}
        onClick={() => setRevision(site.revision)}>提前停用</Button>
      <ConfirmDialog open={revision !== null} onOpenChange={open => !open && setRevision(null)}
        title={apiKey ? "停用旧 API 密钥" : "停用旧回调密钥"}
        description={apiKey ? "仍用旧密钥签名的请求将被拒绝。" : "后续通知只使用当前密钥签名，请确认接收端已更新。"}
        confirmLabel="立即停用" destructive pending={busy} onConfirm={revoke} />
    </div>
  );
}

const checks = { ok: "通过", failed: "失败", unknown: "未确认" } as const;

export function WebhookTest({ site, url, onChange }: {
  site: Site;
  url: string;
  onChange: (url: string) => void;
}) {
  const id = useId();
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [data, setData] = useState<WebhookDiagnosticEnvelope["data"] | null>(null);
  const [message, setMessage] = useState("");
  // The private configuration form edits the same URL as this test.
  useLayoutEffect(() => {
    setBusy(false);
    setData(null);
    setMessage("");
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [url]);
  const send = async () => {
    if (active.current || !url.trim()) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setData(null);
    setMessage("");
    try {
      const response = await result(api.testSiteWebhook({
        path: { clientId: site.client_id }, body: { revision: site.revision, notify_url: url.trim() },
        signal: controller.signal,
      }));
      if (!controller.signal.aborted) setData(response.data);
    } catch (err) {
      if (!controller.signal.aborted) setMessage(err instanceof Error ? err.message : "测试失败，请稍后重试。");
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  };
  return (
    <Disclosure variant="bordered" label="测试通知" hint="用当前密钥发送，不创建订单">
      <form className="grid min-w-0 gap-3" onSubmit={event => { event.preventDefault(); void send(); }}>
        <Field>
          <FieldLabel htmlFor={id}>通知地址</FieldLabel>
          <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
            <Input id={id} type="url" required autoComplete="off" value={url} disabled={busy}
              onChange={e => onChange(e.target.value)}
              placeholder={site.configuration.notification_origin + "/webhooks/perpay"} />
            <Button type="submit" disabled={!url.trim() || busy}>
              <ButtonBusyContent pending={busy} pendingLabel="发送中">发送测试通知</ButtonBusyContent>
            </Button>
          </div>
        </Field>
        <div role="status" aria-live="polite" className="grid min-w-0 gap-1 text-sm empty:hidden">
          {message && <p className="text-destructive">{message}</p>}
          {data && <>
            <p className={data.acknowledged ? "font-medium" : "font-medium text-destructive"}>
              {data.simulated ? "模拟签收成功，未访问商户网站" :
                data.acknowledged ? "接收端已签收" : webhookErrorLabel(data.error_code)}
            </p>
            {!data.simulated && <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
              <span>域名解析{checks[data.dns]}</span>
              <span>TLS {checks[data.tls]}</span>
              <span>HTTP {data.http_status ?? "—"}</span>
              <span>{data.elapsed_ms} ms</span>
            </div>}
            <div className="flex min-w-0 flex-wrap items-center gap-1 text-xs text-muted-foreground">
              事件号 <CopyText subtle wrap value={data.event_id} label="事件号"
                className="[&>span]:break-normal [&>span]:wrap-anywhere [&>span]:text-balance" />
            </div>
          </>}
        </div>
      </form>
    </Disclosure>
  );
}
