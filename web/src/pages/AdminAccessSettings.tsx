import { useId, useState } from "react";
import { onlineManager, useMutation, useQuery } from "@tanstack/react-query";
import { api, result, ApiError, queryClient, type AdminAccessView, type RuntimeSettings } from "@/api/client";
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

export function AdminAccessEditorPage() {
  const success = useSuccessToast();
  const settings = useQuery({ queryKey: ["settings"], queryFn: ({ signal }) => result(api.getRuntimeSettings({ signal })), staleTime: Infinity, refetchOnWindowFocus: false, refetchOnReconnect: false });
  return <><PageHeading title="管理员 IP 白名单" /><QueryView query={settings}>{({ data }) => <AdminAccessSettings settings={data} onSaved={(next, message) => { queryClient.setQueryData(["settings"], { data: next }); if (message) success(message); }} />}</QueryView></>;
}

export function AdminAccessSettings({
  settings,
  onSaved,
}: {
  settings: RuntimeSettings;
  onSaved: (settings: RuntimeSettings, message?: string) => void;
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
  const currentIp = source.data?.data.current_ip;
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
    save.reset();
  }
  const fieldError =
    save.error instanceof ApiError ? save.error.fields.cidrs : undefined;
  useOverlayCloseGuard(() => busy);
  return (
    <Card>
      <CardHeader>
        {!overlay && <CardTitle>管理员 IP 白名单</CardTitle>}
        <CardDescription>
          仅限制管理员访问，仍需密码登录。
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          id={formId}
          onSubmit={(event) => {
            event.preventDefault();
            if (dirty && !busy && !requiresReview) setConfirm(true);
          }}
        >
        <FieldGroup>
          {needsReload && !review && <Alert role="alert">
            <AlertTitle>{isOperationResultUnknown(save.error) ? "保存结果待确认" : "配置已在其他页面或设备中更新"}</AlertTitle>
            <AlertDescription>
              <p>{isOperationResultUnknown(save.error)
                ? "你的填写已保留。请重新读取并核对服务器规则，再继续保存。"
                : "你的修改已保留，重新读取后可继续保存。"}</p>
              <Button type="button" variant="outline" disabled={busy} onClick={() => reload.mutate()}>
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
                <ToggleGroup aria-label="IP 白名单冲突处理" variant="outline" className="max-w-full flex-wrap"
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
              disabled={!currentIp || busy || requiresReview}
              onClick={() => {
                if (currentIp && !text.split(/\r?\n/).map(value => value.trim()).includes(currentIp))
                  edit(enabled, [text.trim(), currentIp].filter(Boolean).join("\n"));
              }}
            >
              加入当前 IP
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
          <ErrorNotice error={requiresReview ? null : save.error} />
        </FieldGroup>
        </form>
      </CardContent>
      <OverlayFormActions>
        {overlay && <Button type="button" variant="outline" disabled={busy} onClick={() => overlay.requestClose()}>关闭</Button>}
        <Button
          form={formId}
          type="submit"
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
            <AlertDialogTitle>确认保存 IP 白名单？</AlertDialogTitle>
            <AlertDialogDescription>
              保存立即生效。启用时须允许当前
              IP；不匹配的来源即使已登录也会被拒绝。请确认有服务器离线恢复权限。
            </AlertDialogDescription>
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
              {save.isPending ? "保存中…" : "确认保存"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
