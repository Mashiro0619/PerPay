import { useId, useState } from "react";
import { onlineManager, useMutation, useQuery } from "@tanstack/react-query";
import { api, result, ApiError, queryClient, type AdminAccessView, type RuntimeSettings } from "@/api/client";
import { PageHeader, PageShell } from "@/components/admin/page-shell";
import { StickyDirtyBar, useFormSaveShortcut } from "@/components/admin/sticky-dirty-bar";
import { useDetailBack } from "@/navigation";
import { PageHeading } from "@/components/page-heading";
import { useSuccessToast } from "@/components/Feedback";
import { OverlayFormActions } from "@/components/overlay-actions";
import { useOverlayCloseGuard, useOverlayContext } from "@/lib/overlay-context";
import { useDirtyDraft } from "@/drafts";
import { isOperationResultUnknown, useOperationWait } from "@/hooks/use-operation-wait";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/components/ui/card";
import {
  FieldGroup,
  Field,
  FieldLabel,
  FieldDescription,
  FieldError,
  FieldTitle,
} from "@/components/ui/field";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ErrorNotice, QueryView } from "@/components/request-state";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
} from "@/components/admin-dialog";

function parseIpv4(raw: string): bigint | null {
  const parts = raw.split(".");
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || (part.length > 1 && part.startsWith("0"))) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    value = (value << 8n) | BigInt(octet);
  }
  return value;
}

function parseIpv6(raw: string): bigint | null {
  if (!raw || raw.includes(":::")) return null;
  const halves = raw.split("::");
  if (halves.length > 2) return null;
  const expandSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(":");
    const groups: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i]!;
      if (token.includes(".")) {
        if (i !== tokens.length - 1) return null;
        const v4 = parseIpv4(token);
        if (v4 === null) return null;
        groups.push(Number((v4 >> 16n) & 0xffffn), Number(v4 & 0xffffn));
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(token)) return null;
        groups.push(parseInt(token, 16));
      }
    }
    return groups;
  };
  const left = expandSide(halves[0]!);
  if (!left) return null;
  let full: number[];
  if (halves.length === 2) {
    const right = expandSide(halves[1]!);
    if (!right) return null;
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    full = [...left, ...Array<number>(missing).fill(0), ...right];
  } else {
    if (left.length !== 8) return null;
    full = left;
  }
  let value = 0n;
  for (const group of full) {
    value = (value << 16n) | BigInt(group);
  }
  return value;
}

type ParsedIpRule = { family: 4 | 6; addr: bigint; prefix: number };

function normalizeAddress(raw: string): { family: 4 | 6; addr: bigint } | null {
  const trimmed = raw.trim();
  const v4 = parseIpv4(trimmed);
  if (v4 !== null) return { family: 4, addr: v4 };
  const v6 = parseIpv6(trimmed);
  if (v6 !== null) {
    if ((v6 >> 32n) === 0xffffn) {
      return { family: 4, addr: v6 & 0xffffffffn };
    }
    return { family: 6, addr: v6 };
  }
  return null;
}

function parseCidrRule(entry: string): { rule?: ParsedIpRule; error?: string } {
  const slashIdx = entry.indexOf("/");
  const hasSlash = slashIdx !== -1;
  const host = hasSlash ? entry.slice(0, slashIdx) : entry;
  const prefixRaw = hasSlash ? entry.slice(slashIdx + 1) : null;
  if (hasSlash && (!prefixRaw || !/^\d{1,3}$/.test(prefixRaw) || (prefixRaw.length > 1 && prefixRaw.startsWith("0")))) {
    return { error: `「${entry}」的网段掩码格式无效。` };
  }
  const v4 = parseIpv4(host);
  if (v4 !== null) {
    const prefix = prefixRaw === null ? 32 : Number(prefixRaw);
    if (prefix > 32) return { error: `「${entry}」的 IPv4 掩码必须在 1–32 之间。` };
    if (prefix === 0) return { error: "不支持放行全部地址（如 0.0.0.0/0）。" };
    return { rule: { family: 4, addr: v4, prefix } };
  }
  const v6 = parseIpv6(host);
  if (v6 !== null) {
    const prefix = prefixRaw === null ? 128 : Number(prefixRaw);
    if (prefix > 128) return { error: `「${entry}」的 IPv6 掩码必须在 1–128 之间。` };
    if (prefix === 0) return { error: "不支持放行全部地址（如 ::/0）。" };
    if ((v6 >> 32n) === 0xffffn && prefix >= 96) {
      return { rule: { family: 4, addr: v6 & 0xffffffffn, prefix: prefix - 96 } };
    }
    return { rule: { family: 6, addr: v6, prefix } };
  }
  return { error: `「${entry}」不是有效的 IP 地址或 CIDR 网段。` };
}

function ipMatchesRule(ip: { family: 4 | 6; addr: bigint }, rule: ParsedIpRule): boolean {
  if (ip.family !== rule.family) return false;
  const bits = ip.family === 4 ? 32n : 128n;
  const shift = bits - BigInt(rule.prefix);
  return (ip.addr >> shift) === (rule.addr >> shift);
}

function validateAdminCidrs(
  rawText: string,
  enabled: boolean,
  currentIp: string | null | undefined,
): string | null {
  const bytes = new TextEncoder().encode(rawText).length;
  if (bytes > 8192) {
    return "IP 白名单总大小不能超过 8 KB。";
  }
  const lines = rawText.trim() === "" ? [] : rawText.split(/\r?\n/).map((line) => line.trim());
  if (lines.some((line) => line === "")) {
    return "请删除列表中的空白行。";
  }
  if (lines.length > 100) {
    return "最多填写 100 条 IP 或网段规则。";
  }
  const rules: ParsedIpRule[] = [];
  for (const line of lines) {
    const parsed = parseCidrRule(line);
    if (parsed.error) return parsed.error;
    if (parsed.rule) rules.push(parsed.rule);
  }
  if (enabled && rules.length === 0) {
    return "启用 IP 白名单时请至少填写一条包含当前 IP 的规则。";
  }
  if (enabled && currentIp) {
    const normalizedCurrent = normalizeAddress(currentIp);
    if (normalizedCurrent && !rules.some((rule) => ipMatchesRule(normalizedCurrent, rule))) {
      return `当前识别 IP（${currentIp}）不在允许列表中，启用后将无法访问后台。`;
    }
  }
  return null;
}

export function AdminAccessEditorPage() {
  const overlay = useOverlayContext();
  const success = useSuccessToast();
  const settings = useQuery({
    queryKey: ["settings"],
    queryFn: ({ signal }) => result(api.getRuntimeSettings({ signal })),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const body = (
    <QueryView query={settings}>
      {({ data }) => (
        <AdminAccessSettings
          settings={data}
          hideHeading={!overlay}
          onSaved={(next, message) => {
            queryClient.setQueryData(["settings"], { data: next });
            if (message) success(message);
          }}
        />
      )}
    </QueryView>
  );
  const back = useDetailBack("/settings/security", "返回登录与访问安全", { global: true });
  if (overlay) {
    return (
      <>
        <PageHeading title="管理员 IP 白名单" />
        {body}
      </>
    );
  }
  return (
    <PageShell width="sm" data-settings-section="security">
      <PageHeader
        back={back}
        title="管理员 IP 白名单"
        description="启用后仅允许列表中的 IP 或网段访问管理后台，仍需密码登录。"
      />
      {body}
    </PageShell>
  );
}

export function AdminAccessSettings({
  settings,
  onSaved,
  hideHeading = false,
}: {
  settings: RuntimeSettings;
  onSaved: (settings: RuntimeSettings, message?: string) => void;
  hideHeading?: boolean;
}) {
  const overlay = useOverlayContext();
  const formId = useId();
  const wait = useOperationWait();
  const source = useQuery({
    queryKey: ["admin-access-source"],
    queryFn: ({ signal }) => wait(operationSignal =>
      result(api.getAdminAccessSettings({ signal: operationSignal })), signal),
    networkMode: "always",
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const initial = source.data && source.data.data.revision >= settings.revision
    ? source.data.data : { ...settings.admin_access, revision: settings.revision };
  const [draft, setDraft] = useState<{
    enabled: boolean;
    text: string;
    revision: number;
    base: RuntimeSettings["admin_access"];
  } | null>(null);
  const [needsReload, setNeedsReload] = useState(false);
  const [review, setReview] = useState<{
    snapshot: AdminAccessView;
    enabled: boolean;
    text: string;
  } | null>(null);
  const [choice, setChoice] = useState<"local" | "remote" | null>(null);
  const enabled = draft?.enabled ?? initial.enabled;
  const text = draft?.text ?? initial.cidrs.join("\n");
  const dirty =
    enabled !== initial.enabled || text !== initial.cidrs.join("\n");
  useDirtyDraft(dirty);
  const [confirm, setConfirm] = useState(false);
  const [clientValidationError, setClientValidationError] = useState<string | null>(null);
  const currentIp = source.data?.data.current_ip;
  const currentIpIncluded = Boolean(
    currentIp && text.split(/\r?\n/).map((value) => value.trim()).includes(currentIp),
  );
  const confirmCopy =
    !initial.enabled && enabled
      ? {
          title: "确认启用 IP 白名单？",
          description:
            "保存后立即生效。启用时须允许当前 IP；不匹配的来源即使已登录也会被拒绝。请确认有服务器离线恢复权限。",
          label: "确认启用",
        }
      : initial.enabled && enabled
        ? {
            title: "确认更新已启用的 IP 白名单？",
            description:
              "保存后立即生效。不匹配新规则的来源即使已登录也会被拒绝，请确认当前 IP 仍在放行列表中。",
            label: "确认更新",
          }
        : initial.enabled && !enabled
          ? {
              title: "确认关闭 IP 白名单？",
              description:
                "关闭后管理后台将不再限制来源 IP（仍需密码登录），已填写的规则会保留以便后续重新启用。",
              label: "确认关闭",
            }
          : {
              title: "确认暂存 IP 白名单规则？",
              description:
                "当前白名单未启用，保存仅暂存规则列表，不会立即限制后台访问。",
              label: "确认暂存",
            };
  const save = useMutation({
    networkMode: "always",
    retry: false,
    mutationFn: async () => {
      if (!onlineManager.isOnline() || !navigator.onLine)
        throw new Error("网络已断开，白名单未提交。恢复连接后请重新提交。");
      return wait(signal => result(
        api.updateAdminAccessSettings({
          signal,
          body: {
            revision: draft?.revision ?? initial.revision,
            enabled,
            cidrs:
              text.trim() === ""
                ? []
                : text.split(/\r?\n/).map((value) => value.trim()),
          },
        }),
      ));
    },
    onSuccess: (response) => {
      setDraft(null);
      onSaved(response.data, "IP 白名单已保存");
      void source.refetch();
    },
    onError: (error) => {
      if (isOperationResultUnknown(error) ||
          (error instanceof ApiError && error.code === "settings_revision_conflict"))
        setNeedsReload(true);
    },
    onSettled: () => setConfirm(false),
  });
  function applyReload(snapshot: AdminAccessView, nextEnabled: boolean, nextText: string) {
    setDraft({ revision: snapshot.revision, base: snapshot, enabled: nextEnabled, text: nextText });
    setNeedsReload(false);
    setReview(null);
    setChoice(null);
    save.reset();
  }
  const reload = useMutation({
    networkMode: "always",
    retry: false,
    mutationFn: async () => {
      if (!onlineManager.isOnline() || !navigator.onLine)
        throw new Error("网络已断开，恢复连接后请重新读取。");
      const response = await source.refetch({ throwOnError: true });
      return response.data!.data;
    },
    onSuccess: (snapshot) => {
      void queryClient.invalidateQueries({ queryKey: ["settings"], exact: true });
      const base = draft?.base ?? initial;
      const normalizedText = text.trim() ? text.split(/\r?\n/).map(value => value.trim()).join("\n") : "";
      const baseText = base.cidrs.join("\n");
      const remoteText = snapshot.cidrs.join("\n");
      const nextEnabled = enabled === base.enabled ? snapshot.enabled : enabled;
      const nextText = normalizedText === baseText ? remoteText : text;
      if (normalizedText !== baseText && remoteText !== baseText && remoteText !== normalizedText) {
        setReview({ snapshot, enabled: nextEnabled, text: nextText });
        setChoice(null);
      } else applyReload(snapshot, nextEnabled, nextText);
    },
  });
  const busy = save.isPending || reload.isPending;
  const requiresReview = needsReload || review !== null;
  function edit(nextEnabled: boolean, nextText: string) {
    setDraft({
      revision: draft?.revision ?? initial.revision,
      base: draft?.base ?? initial,
      enabled: nextEnabled,
      text: nextText,
    });
    setClientValidationError(null);
    save.reset();
  }
  function requestConfirm() {
    if (!dirty || busy || requiresReview) return;
    const validation = validateAdminCidrs(text, enabled, currentIp);
    if (validation) {
      setClientValidationError(validation);
      document.getElementById("admin-access-cidrs")?.focus();
      return;
    }
    setClientValidationError(null);
    setConfirm(true);
  }
  const serverFieldError =
    save.error instanceof ApiError ? save.error.fields.cidrs : undefined;
  const fieldError = clientValidationError ?? serverFieldError;
  useOverlayCloseGuard(() => busy);
  useFormSaveShortcut(!overlay && dirty && !busy && !requiresReview, requestConfirm);
  return (
    <div className="flex min-w-0 flex-col gap-4">
    <Card>
      {!hideHeading && (
        <CardHeader>
          {!overlay && <CardTitle>管理员 IP 白名单</CardTitle>}
          <CardDescription>
            仅限制管理员访问，仍需密码登录。
          </CardDescription>
        </CardHeader>
      )}
      <CardContent>
        <form
          id={formId}
          onSubmit={(event) => {
            event.preventDefault();
            requestConfirm();
          }}
        >
        <FieldGroup>
          {needsReload && !review && <Alert role="alert" className="rounded-xl px-4 py-3">
            <AlertTitle>{isOperationResultUnknown(save.error) ? "保存结果待确认" : "配置已在其他页面或设备中更新"}</AlertTitle>
            <AlertDescription className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <span className="min-w-0">{isOperationResultUnknown(save.error)
                ? "你的填写已保留。请重新读取并核对服务器规则，再继续保存。"
                : "你的修改已保留，重新读取后可继续保存。"}</span>
              <Button type="button" variant="outline" size="sm" className="shrink-0 self-start sm:self-center" disabled={busy} onClick={() => reload.mutate()}>
                {reload.isPending && <Spinner aria-hidden="true" data-icon="inline-start" />}
                {reload.isPending ? "正在读取…" : "重新读取配置"}
              </Button>
            </AlertDescription>
          </Alert>}
          {review && <Alert role="alert">
            <AlertTitle>IP 白名单存在不同修改</AlertTitle>
            <AlertDescription>
              <FieldGroup>
                <Field><FieldTitle>服务器规则</FieldTitle><FieldDescription className="whitespace-pre-wrap break-all">{review.snapshot.cidrs.join("\n") || "空规则"}</FieldDescription></Field>
                <Field><FieldTitle>我的规则</FieldTitle><FieldDescription className="whitespace-pre-wrap break-all">{review.text || "空规则"}</FieldDescription></Field>
                <ToggleGroup aria-label="IP 白名单冲突处理" variant="outline" spacing={0} className="max-w-full flex-wrap"
                  value={choice ? [choice] : []} onValueChange={value => setChoice(value[0] === "local" || value[0] === "remote" ? value[0] : null)}>
                  <ToggleGroupItem value="local">保留我的修改</ToggleGroupItem>
                  <ToggleGroupItem value="remote">采用服务器值</ToggleGroupItem>
                </ToggleGroup>
                <Button type="button" className="w-fit" disabled={!choice} onClick={() => applyReload(review.snapshot, review.enabled, choice === "local" ? review.text : review.snapshot.cidrs.join("\n"))}>应用核对结果</Button>
              </FieldGroup>
            </AlertDescription>
          </Alert>}
          <Field orientation="horizontal" data-disabled={busy || requiresReview || undefined}>
            <Switch
              id="admin-access-enabled"
              name="enabled"
              checked={enabled}
              disabled={busy || requiresReview}
              onCheckedChange={(value) => edit(value, text)}
            />
            <FieldLabel htmlFor="admin-access-enabled">
              启用 IP 白名单
            </FieldLabel>
          </Field>
          <Field data-invalid={Boolean(fieldError)} data-disabled={busy || requiresReview || undefined}>
            <FieldLabel htmlFor="admin-access-cidrs">
              允许的 IP / 网段
            </FieldLabel>
            <Textarea
              id="admin-access-cidrs"
              name="cidrs"
              className="settings-long-text"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={text}
              disabled={busy || requiresReview}
              onChange={(event) => edit(enabled, event.target.value)}
              aria-invalid={Boolean(fieldError)}
              aria-describedby={
                fieldError
                  ? "admin-access-help admin-access-error"
                  : "admin-access-help"
              }
              placeholder={"192.0.2.10\n2001:db8::/64"}
            />
            <FieldDescription id="admin-access-help">
              每行填写一个 IP 地址或网段（如 192.0.2.10 或 2001:db8::/64），最多 100 条（总大小不超过 8 KB），不支持放行全部地址（如 0.0.0.0/0）。启用时须包含当前 IP；关闭时保留已填规则。
            </FieldDescription>
            {fieldError && <FieldError id="admin-access-error">{fieldError}</FieldError>}
          </Field>
          <Field>
            <FieldDescription>
              当前识别 IP：
              {currentIp ?? (source.isPending ? "正在读取…" : "无法识别")}
            </FieldDescription>
            <Button
              type="button"
              variant="outline"
              className="w-full sm:w-fit"
              disabled={!currentIp || currentIpIncluded || busy || requiresReview}
              onClick={() => {
                if (currentIp && !currentIpIncluded)
                  edit(enabled, [text.trim(), currentIp].filter(Boolean).join("\n"));
              }}
            >
              {currentIpIncluded ? "已包含当前 IP" : "加入当前 IP"}
            </Button>
          </Field>
          <FieldDescription>
            IP 变化可能导致无法登录，可通过服务器恢复访问。{" "}
            <a
              data-external-link
              href="https://github.com/Mashiro0619/PerPay/blob/main/docs/maintenance.md#管理员-ip-白名单与离线恢复"
              target="_blank"
              rel="noopener noreferrer"
            >
              查看恢复方法
            </a>
          </FieldDescription>
          <ErrorNotice
            scope="page"
            error={source.error ?? reload.error}
            retry={() => { if (needsReload) reload.mutate(); else void source.refetch(); }}
          />
          <ErrorNotice error={requiresReview || serverFieldError ? null : save.error} />
        </FieldGroup>
        </form>
      </CardContent>
      <OverlayFormActions className={!overlay && dirty && !requiresReview ? "max-md:hidden" : undefined}>
        {overlay && <Button type="button" variant="outline" disabled={busy} onClick={() => overlay.requestClose()}>关闭</Button>}
        <Button
          form={formId}
          type="submit"
          className="ml-auto"
          disabled={!dirty || busy || requiresReview}
        >
          保存白名单
        </Button>
      </OverlayFormActions>
      <AlertDialog
        open={confirm}
        onOpenChange={(value) => {
          if (!save.isPending) setConfirm(value);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmCopy.title}</AlertDialogTitle>
            <AlertDialogDescription>{confirmCopy.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter safeActionFirst>
            <AlertDialogCancel
              disabled={save.isPending}
              onClick={() => setConfirm(false)}
            >
              取消
            </AlertDialogCancel>
            <AlertDialogAction disabled={save.isPending} onClick={() => save.mutate()}>
              {save.isPending && <Spinner aria-hidden="true" data-icon="inline-start" />}
              {save.isPending ? "保存中…" : confirmCopy.label}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
    {!overlay && !requiresReview && (
      <StickyDirtyBar
        dirty={dirty}
        pending={save.isPending}
        disabled={busy}
        onReset={() => {
          setDraft(null);
          setClientValidationError(null);
          save.reset();
        }}
        onSave={requestConfirm}
        saveLabel="保存白名单"
      />
    )}
    </div>
  );
}
