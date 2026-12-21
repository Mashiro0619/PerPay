// SPDX-License-Identifier: MIT
import { useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, result, type AdminToken, type AdminTokenScope } from "@/api/client";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { SettingsSectionRow } from "@/components/detail-layout";
import { Disclosure } from "@/components/disclosure";
import { ErrorState } from "@/components/error-state";
import { SecretDialog } from "@/components/secret-dialog";
import { Button, ButtonBusyContent } from "@/components/ui/button";
import {
  CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader, CodeBlockTitle,
} from "@/components/ui/code-block";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { toast } from "@/components/ui/toast";
import { dateTime } from "@/lib/format";

const labels = { read: "读取", operate: "网站与通知", secrets: "站点密钥" } as const;
const scopes = Object.keys(labels) as AdminTokenScope[];
const durations = [7, 30, 90, 365];

function mcpTemplate() {
  return JSON.stringify({
    mcpServers: { perpay: { url: window.location.origin + "/mcp", headers: { Authorization: "Bearer <PERPAY_ADMIN_TOKEN>" } } },
  }, null, 2);
}

export function AdminTokensSection() {
  const id = useId();
  const [name, setName] = useState("");
  const [days, setDays] = useState(30);
  const [permissions, setPermissions] = useState<AdminTokenScope[]>(["read"]);
  const [created, setCreated] = useState<string | null>(null);
  const [target, setTarget] = useState<AdminToken | null>(null);
  const [pending, setPending] = useState(false);
  const live = useRef(0);
  const query = useQuery({
    queryKey: ["admin-tokens"],
    queryFn: ({ signal }) => result(api.listAdminTokens({ signal })),
    refetchOnWindowFocus: true,
    staleTime: 0,
  });
  const records = query.data?.data ?? [];
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    const clear = () => { live.current++; setCreated(null); };
    const visibility = () => { if (document.hidden) clear(); };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", clear);
    window.addEventListener("perpay:session-expired", clear);
    return () => {
      live.current++;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("perpay:session-expired", clear);
    };
  }, []);
  useEffect(() => {
    if (!created) return;
    const timer = window.setTimeout(() => setCreated(null), 60_000);
    return () => window.clearTimeout(timer);
  }, [created]);

  const canCreate = !pending && Boolean(name.trim()) && permissions.length > 0;
  async function create() {
    if (!canCreate) return;
    const generation = live.current;
    setPending(true);
    try {
      // Never put the one-time token in a request cache or persisted form state.
      const { data } = await result(api.createAdminToken({ body: {
        name: name.trim(), scopes: permissions, expires_at: new Date(Date.now() + days * 86_400_000).toISOString(),
      } }));
      if (live.current === generation && !document.hidden) setCreated(data.token);
      else toast.add({ title: "令牌已创建，明文已清除", description: "未保存时请吊销并重新创建。", type: "warning" });
      setName("");
      setDays(30);
      setPermissions(["read"]);
      void query.refetch();
    } catch (err) {
      toast.add({ type: "error", title: "创建令牌失败", description: err instanceof Error ? err.message : undefined });
      void query.refetch();
    } finally { setPending(false); }
  }
  async function revoke() {
    if (!target || pending) return;
    setPending(true);
    try {
      await result(api.revokeAdminToken({ path: { tokenId: target.token_id }, body: {} }));
      setTarget(null);
      toast.add({ type: "success", title: "令牌已吊销" });
      await query.refetch();
    } catch (err) {
      toast.add({ type: "error", title: "吊销失败", description: err instanceof Error ? err.message : undefined });
    } finally { setPending(false); }
  }
  const template = mcpTemplate();
  return (
    <SettingsSectionRow title="管理令牌" description="供自动化脚本和 MCP 使用，权限覆盖全部网站。">
      <div className="grid min-w-0 grid-cols-1 gap-4">
        <form className="@container/token-form grid min-w-0 grid-cols-1 gap-3" onSubmit={event => { event.preventDefault(); void create(); }}>
          <Field>
            <FieldLabel htmlFor={id}>令牌名称</FieldLabel>
            <Input id={id} value={name} onChange={e => setName(e.target.value)} maxLength={64} disabled={pending}
              autoComplete="off" placeholder="例如，订单巡检" required />
          </Field>
          <div className="flex flex-wrap gap-x-5 gap-y-3">
            <Field className="w-auto min-w-0 max-w-full @max-[15rem]/token-form:w-full">
              <FieldLabel id={id + "-ttl"}>有效期</FieldLabel>
              <ToggleGroup variant="outline" spacing={1} size="sm" aria-labelledby={id + "-ttl"} disabled={pending}
                className="max-w-full flex-wrap @max-[15rem]/token-form:grid @max-[15rem]/token-form:grid-cols-2"
                value={[String(days)]} onValueChange={values => { if (values[0]) setDays(Number(values[0])); }}>
                {durations.map(day => <ToggleGroupItem key={day} value={String(day)}>{day} 天</ToggleGroupItem>)}
              </ToggleGroup>
            </Field>
            <Field className="w-auto min-w-0 max-w-full @max-[15rem]/token-form:w-full">
              <FieldLabel id={id + "-scopes"}>权限</FieldLabel>
              <ToggleGroup multiple variant="outline" spacing={1} size="sm" aria-labelledby={id + "-scopes"}
                className="max-w-full flex-wrap @max-[15rem]/token-form:grid @max-[15rem]/token-form:grid-cols-1"
                disabled={pending} value={permissions} onValueChange={values => setPermissions(scopes.filter(scope => values.includes(scope)))}>
                {scopes.map(scope => <ToggleGroupItem key={scope} value={scope}>{labels[scope]}</ToggleGroupItem>)}
              </ToggleGroup>
            </Field>
          </div>
          <div className="grid gap-1 text-xs text-muted-foreground">
            {!permissions.length && <span className="text-destructive">请至少选择一项权限。</span>}
            {permissions.includes("read") && <span>可查看订单、网站和通知记录。</span>}
            {permissions.includes("operate") && <span>可创建和修改网站、测试通知、重试投递。</span>}
            {permissions.includes("secrets") && <span className="font-medium text-destructive">可读取和更换站点密钥。接入 AI 后，模型也能看到明文。</span>}
          </div>
          <Button type="submit" disabled={!canCreate} className="justify-self-start">
            <ButtonBusyContent pending={pending && !target}>创建令牌</ButtonBusyContent>
          </Button>
        </form>

        {query.isPending ? <Skeleton className="h-14" /> : query.error ? (
          <ErrorState className="min-w-0" error={query.error} onRetry={() => void query.refetch()} />
        ) : records.length > 0 && (
          <ul className="divide-y rounded-lg border px-3">
            {records.map(record => {
              const expired = Date.parse(record.expires_at) <= now;
              const state = record.revoked_at ? "已吊销" : expired ? "已过期" : "";
              return (
                <li key={record.token_id} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 py-3">
                  <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
                    <span className="text-sm font-medium wrap-anywhere">{record.name}</span>
                    <span className="font-mono text-xs text-muted-foreground">{record.prefix}…</span>
                  </div>
                  {state ? <span className="text-xs leading-6 text-muted-foreground">{state}</span>
                    : <Button type="button" size="xs" variant="outline" disabled={pending}
                        aria-label={`吊销 ${record.name}`} onClick={() => setTarget(record)}>吊销</Button>}
                  <div className="col-span-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
                    <span>{record.scopes.map(scope => labels[scope]).join("、")}</span>
                    <span>{record.revoked_at ? `吊销于 ${dateTime(record.revoked_at)}` : `到期 ${dateTime(record.expires_at)}`}</span>
                    <span>{record.last_used_at ? `最近使用 ${dateTime(record.last_used_at)}` : "尚未使用"}</span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <Disclosure variant="bordered" label="MCP 客户端配置" hint="复制后在本机填入令牌">
          <CodeBlock size="sm">
            <CodeBlockHeader>
              <CodeBlockTitle>Streamable HTTP</CodeBlockTitle>
              <CodeBlockActions><CodeBlockCopyButton value={template} /></CodeBlockActions>
            </CodeBlockHeader>
            <CodeBlockContent wrap>{template}</CodeBlockContent>
          </CodeBlock>
        </Disclosure>
        <SecretDialog open={created !== null} oneTime title="保存管理令牌" secretLabel="管理令牌"
          secret={created} onOpenChange={open => !open && setCreated(null)}
          description="仅显示这一次。关闭、切到后台或 1 分钟后清除明文。" />
        <ConfirmDialog open={target !== null} onOpenChange={open => !open && setTarget(null)}
          title="吊销管理令牌" description="使用这枚令牌的脚本和 MCP 客户端将立即失去访问权限。"
          summary={target && <span>{target.name} · {target.prefix}…</span>}
          confirmLabel="确认吊销" destructive pending={pending} onConfirm={revoke} />
      </div>
    </SettingsSectionRow>
  );
}
