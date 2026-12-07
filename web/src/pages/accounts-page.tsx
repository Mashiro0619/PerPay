import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router";
import {
  AlertCircleIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  CircleDashedIcon,
  CreditCardIcon,
  PlusIcon,
  RefreshCwIcon,
} from "lucide-react";
import { cn } from "cn";
import {
  api,
  queryClient,
  refreshOperationalData,
  result,
  type AlipayAccount,
} from "@/api/client";
import { CopyText } from "@/components/copy-text";
import { ErrorState } from "@/components/error-state";
import { PageShell } from "@/components/page-header";
import { TOOLBAR_CONTROL_CLS } from "@/components/page-toolbar";
import { QrCode } from "@/components/qr-code";
import { StatusDot, StatusPill } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { useAuth } from "@/context/auth";
import { accountsKey, statusKey, useWorkspace } from "@/context/workspace";
import { compactDateTime, preciseDateTime } from "@/lib/format";
import { useOperationKey } from "@/lib/idempotency";
import {
  ALIPAY_ENV_LABEL,
  HEALTH_STATE_META,
  MANUAL_SCAN_UNAVAILABLE_LABEL,
} from "@/lib/labels";
import { siteBasePath } from "@/lib/scope";

export function accountReadinessItems(acc: AlipayAccount) {
  return [
    { key: "app_id", label: "AppID", done: Boolean(acc.app_id?.trim()), anchor: "ac-appid" },
    { key: "qr", label: "收款码", done: Boolean(acc.code_payload?.trim()), anchor: "ac-qr" },
    {
      key: "app_key",
      label: "应用密钥",
      done: Boolean(acc.application_public_key),
      anchor: "ac-keys",
    },
    {
      key: "pub_key",
      label: "支付宝公钥",
      done: Boolean(acc.platform_public_key?.trim()),
      anchor: "ac-pub",
    },
  ] as const;
}

export function AccountsPage() {
  const navigate = useNavigate();
  const { demoReadOnly } = useAuth();
  const { status } = useWorkspace();
  const getOpKey = useOperationKey();

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [appId, setAppId] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [scanningId, setScanningId] = useState<string | null>(null);
  const [zoomQr, setZoomQr] = useState<{ name: string; payload: string } | null>(null);

  const query = useQuery({
    queryKey: accountsKey,
    queryFn: ({ signal }) => result(api.listAlipayAccounts({ signal })),
  });

  const accounts: readonly AlipayAccount[] = query.data?.data ?? [];
  const manualScan = status?.ledger.manual_scan;
  const globalScanInFlight = Boolean(status?.ledger.in_flight || manualScan?.request);
  const globalScanBlockedReason =
    manualScan && !manualScan.available
      ? (MANUAL_SCAN_UNAVAILABLE_LABEL[manualScan.unavailable_reason ?? ""] ?? "当前暂不可手动查账")
      : null;

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setCreateError("请输入账号备注名称。");
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      const payload = {
        name: trimmed,
        enabled: true,
        environment: "PRODUCTION" as const,
        ...(appId.trim() ? { app_id: appId.trim() } : {}),
      };
      const opId = getOpKey(payload);
      const res = await result(
        api.createAlipayAccount({ body: { operation_id: opId, ...payload } }),
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: accountsKey }),
        queryClient.invalidateQueries({ queryKey: statusKey }),
      ]);
      toast.add({ title: `已添加「${res.data.name}」`, type: "success" });
      setCreateOpen(false);
      setName("");
      setAppId("");
      void navigate(`/accounts/${encodeURIComponent(res.data.id)}`);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "添加失败。");
    } finally {
      setCreating(false);
    }
  };

  const handleCheck = async (accountId: string) => {
    setCheckingId(accountId);
    try {
      const res = await result(api.checkAlipayAccount({ path: { accountId }, body: {} }));
      toast.add({
        title: res.data.ok ? "支付宝连接验证通过" : "连接验证未通过",
        description: res.data.message,
        type: res.data.ok ? "success" : "warning",
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: accountsKey }),
        queryClient.invalidateQueries({ queryKey: ["alipay-account", accountId] }),
        queryClient.invalidateQueries({ queryKey: statusKey }),
      ]);
    } catch (err) {
      toast.add({
        title: "检测失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setCheckingId(null);
    }
  };

  const handleScan = async (accountId: string) => {
    setScanningId(accountId);
    try {
      await result(api.requestLedgerScan({ body: { alipay_account_id: accountId } }));
      toast.add({ title: "已提交该账号即时查账", type: "success" });
      await refreshOperationalData();
    } catch (err) {
      toast.add({
        title: "查账失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setScanningId(null);
    }
  };

  const isSingle = accounts.length === 1;

  return (
    <PageShell width="xl">
      <div data-private-surface="" className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground tabular-nums">
            {query.isPending
              ? "正在加载收款账号…"
              : `共 ${accounts.length} 个收款账号 · ${accounts.filter((a) => a.enabled && a.configured).length} 个已就绪`}
          </p>
          {!demoReadOnly && (
            <Button
              type="button"
              className={TOOLBAR_CONTROL_CLS}
              onClick={() => {
                setName("");
                setAppId("");
                setCreateError(null);
                setCreateOpen(true);
              }}
            >
              <PlusIcon data-icon="inline-start" aria-hidden="true" />
              添加收款账号
            </Button>
          )}
        </div>

        {query.error && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}

        {query.isPending ? (
          <div className="grid grid-cols-1 gap-4 @3xl/main:grid-cols-2">
            <Skeleton className="h-44 w-full rounded-lg" />
            <Skeleton className="h-44 w-full rounded-lg" />
          </div>
        ) : query.error ? null : accounts.length === 0 ? (
          <Card className="overflow-hidden py-0">
            <Empty className="min-h-60 border-0 py-14">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <CreditCardIcon aria-hidden="true" />
                </EmptyMedia>
                <EmptyTitle>尚未添加支付宝收款账号</EmptyTitle>
                <EmptyDescription>
                  添加后可在线生成 RSA 应用密钥对、上传收款码图片并开启自动查账。
                </EmptyDescription>
              </EmptyHeader>
              {!demoReadOnly && (
                <EmptyContent>
                  <Button
                    size="sm"
                    onClick={() => {
                      setName("");
                      setAppId("");
                      setCreateError(null);
                      setCreateOpen(true);
                    }}
                  >
                    <PlusIcon data-icon="inline-start" aria-hidden="true" />
                    添加第一个账号
                  </Button>
                </EmptyContent>
              )}
            </Empty>
          </Card>
        ) : (
          <div
            className={cn(
              "grid grid-cols-1 gap-4",
              isSingle
                ? "w-full"
                : accounts.length >= 3
                  ? "@3xl/main:grid-cols-2 @6xl/main:grid-cols-3"
                  : "@3xl/main:grid-cols-2",
            )}
          >
            {accounts.map((acc) => {
              const checkFailed = Boolean(acc.last_check && !acc.last_check.ok);
              const isLegacySandbox = acc.environment === "SANDBOX";
              const readyMeta = isLegacySandbox
                ? { label: "旧沙箱账号", tone: "danger" as const }
                : !acc.enabled
                  ? { label: "已停用", tone: "muted" as const }
                  : !acc.configured
                    ? { label: "待完善", tone: "warning" as const }
                    : checkFailed
                      ? { label: "连接异常", tone: "danger" as const }
                      : { label: "已就绪", tone: "success" as const };
              const hMeta = acc.health
                ? checkFailed
                  ? { label: "连接异常", tone: "danger" as const }
                  : (HEALTH_STATE_META[acc.health.state] ?? {
                      label: acc.health.state,
                      tone: "muted" as const,
                    })
                : null;
              const detailTo = `/accounts/${encodeURIComponent(acc.id)}`;
              const readiness = accountReadinessItems(acc);
              const doneCount = readiness.filter((r) => r.done).length;
              const demoUnconnected = status?.ledger.manual_scan?.unavailable_reason === "demo_read_only";
              const scanDisabled =
                scanningId === acc.id ||
                !acc.configured ||
                !acc.enabled ||
                isLegacySandbox ||
                Boolean(globalScanBlockedReason);

              return (
                <Card
                  key={acc.id}
                  className="admin-card-interactive group/acc flex flex-col gap-0 overflow-hidden py-0 shadow-xs"
                >
                  <div
                    className={cn(
                      "flex flex-col",
                      isSingle && "@3xl/main:flex-row @3xl/main:items-stretch",
                    )}
                  >
                    <div
                      className={cn(
                        "flex items-start justify-between gap-3 p-4 sm:p-5",
                        isSingle && "@3xl/main:flex-1",
                      )}
                    >
                      <div className="flex min-w-0 items-start gap-3.5">
                        {acc.code_payload ? (
                          <Button
                            type="button"
                            variant="ghost"
                            aria-label={`放大查看 ${acc.name} 收款码`}
                            onClick={() =>
                              setZoomQr({ name: acc.name, payload: acc.code_payload! })
                            }
                            className={cn(
                              "h-auto shrink-0 rounded-lg border bg-white p-1.5 hover:bg-white hover:ring-2 hover:ring-ring/40",
                              isSingle ? "size-20" : "size-14",
                            )}
                          >
                            <QrCode
                              value={acc.code_payload}
                              border={1}
                              className="size-full"
                              label={`${acc.name} 收款码`}
                              decorative
                            />
                          </Button>
                        ) : (
                          <div
                            className={cn(
                              "flex shrink-0 items-center justify-center rounded-lg border border-dashed border-border bg-muted/40 text-muted-foreground",
                              isSingle ? "size-20" : "size-14",
                            )}
                          >
                            <CreditCardIcon className="size-5" aria-hidden="true" />
                          </div>
                        )}
                        <div className="flex min-w-0 flex-1 flex-col gap-1">
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <h2 className="min-w-0 truncate text-base font-semibold tracking-tight text-foreground">
                              <Link
                                to={detailTo}
                                className="inline-flex min-h-6 max-w-full items-center truncate rounded-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                              >
                                <span className="truncate">{acc.name}</span>
                              </Link>
                            </h2>
                            {acc.environment === "SANDBOX" && (
                              <Badge variant="outline" className="h-5 text-[11px]">
                                {ALIPAY_ENV_LABEL.SANDBOX}
                              </Badge>
                            )}
                            {acc.pending_application_key && (
                              <Badge variant="outline" className="h-5 text-xs">
                                待启用新密钥
                              </Badge>
                            )}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {acc.app_id ? (
                              <CopyText
                                subtle
                                value={acc.app_id}
                                label="AppID"
                                className="min-h-6 text-xs text-muted-foreground"
                              />
                            ) : (
                              <span className="inline-flex min-h-6 items-center">未填写 AppID</span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-xs text-muted-foreground tabular-nums">
                            {hMeta && (
                              <StatusDot
                                label={`查账${hMeta.label}`}
                                tone={hMeta.tone}
                                className="text-xs"
                              />
                            )}
                            {acc.health?.last_success_at && (
                              <span title={preciseDateTime(acc.health.last_success_at)}>
                                最近同步 {compactDateTime(acc.health.last_success_at)}
                              </span>
                            )}
                            {acc.last_check && (
                              <span
                                title={preciseDateTime(acc.last_check.checked_at)}
                                className={cn(!acc.last_check.ok && "text-danger-foreground")}
                              >
                                检测{acc.last_check.ok ? "通过" : "失败"} ·{" "}
                                {compactDateTime(acc.last_check.checked_at)}
                              </span>
                            )}
                          </div>
                          {acc.last_check && !acc.last_check.ok && acc.last_check.message && (
                            <p className="mt-1 flex items-start gap-1.5 rounded-md bg-danger/20 px-2.5 py-1.5 text-xs text-danger-foreground wrap-anywhere">
                              <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                              <span className="line-clamp-2">{acc.last_check.message}</span>
                            </p>
                          )}
                        </div>
                      </div>
                      <StatusPill spec={readyMeta} size="xs" className="shrink-0" />
                    </div>

                    {/* Readiness & bound sites panel (side column on wide single-account hero) */}
                    <div
                      className={cn(
                        "flex flex-col gap-3 px-4 pb-4 sm:px-5",
                        isSingle &&
                          "@3xl/main:w-96 @3xl/main:shrink-0 @3xl/main:justify-center @3xl/main:border-l @3xl/main:border-border/70 @3xl/main:bg-muted/15 @3xl/main:py-5",
                      )}
                    >
                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-center justify-between text-[11px] text-muted-foreground tabular-nums">
                          <span>接入就绪项</span>
                          <span className="font-mono">
                            {doneCount}/{readiness.length}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {readiness.map((item) => (
                            <span
                              key={item.key}
                              className={cn(
                                "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px]",
                                item.done
                                  ? "border-border/70 bg-background text-foreground"
                                  : "border-dashed border-warning-foreground/35 bg-warning/15 text-warning-foreground",
                              )}
                            >
                              {item.done ? (
                                <CheckCircle2Icon
                                  className="size-3 text-success-foreground"
                                  aria-hidden="true"
                                />
                              ) : (
                                <CircleDashedIcon className="size-3" aria-hidden="true" />
                              )}
                              {item.label}
                            </span>
                          ))}
                        </div>
                      </div>

                      {acc.sites.length > 0 && (
                        <div className="flex flex-col gap-1.5">
                          <span className="text-[11px] text-muted-foreground tabular-nums">
                            已绑定网站（{acc.sites.length}）
                          </span>
                          <div className="flex flex-wrap gap-1.5">
                            {acc.sites.slice(0, isSingle ? 8 : 4).map((s) => (
                              <Badge
                                key={s.client_id}
                                variant="secondary"
                                title={`管理 ${s.name} 收款路由`}
                                className="h-5 max-w-full truncate text-[11px] font-normal hover:bg-secondary/80"
                                render={
                                  <Link to={`${siteBasePath(s.client_id)}/settings/collection`} />
                                }
                              >
                                {s.name}
                              </Badge>
                            ))}
                            {acc.sites.length > (isSingle ? 8 : 4) && (
                              <Badge
                                variant="secondary"
                                className="h-5 text-[11px] font-normal tabular-nums"
                              >
                                +{acc.sites.length - (isSingle ? 8 : 4)}
                              </Badge>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-border/70 bg-muted/15 px-4 py-2.5 sm:px-5">
                    {!demoReadOnly ? (
                      <div className="-ml-2 flex items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          className="text-muted-foreground hover:text-foreground"
                          title={demoUnconnected ? "本地演示环境未连接支付宝，无法检测连接" : undefined}
                          disabled={checkingId === acc.id || !acc.configured || isLegacySandbox || demoUnconnected}
                          onClick={() => void handleCheck(acc.id)}
                        >
                          {checkingId === acc.id ? (
                            <Spinner data-icon="inline-start" aria-hidden="true" />
                          ) : (
                            <CheckCircle2Icon data-icon="inline-start" aria-hidden="true" />
                          )}
                          测试连接
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          title={globalScanBlockedReason ?? undefined}
                          className="text-muted-foreground hover:text-foreground"
                          disabled={scanDisabled}
                          onClick={() => void handleScan(acc.id)}
                        >
                          {scanningId === acc.id || globalScanInFlight ? (
                            <Spinner data-icon="inline-start" aria-hidden="true" />
                          ) : (
                            <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
                          )}
                          {globalScanInFlight ? "查账中" : "查账"}
                        </Button>
                      </div>
                    ) : (
                      <span />
                    )}
                    <Button
                      variant="ghost"
                      size="xs"
                      className="-mr-2 font-medium text-foreground"
                      render={<Link to={detailTo} />}
                      nativeButton={false}
                    >
                      配置账号
                      <ArrowRightIcon
                        data-icon="inline-end"
                        aria-hidden="true"
                        className="transition-transform duration-(--motion-fast) group-hover/acc:translate-x-0.5"
                      />
                    </Button>
                  </div>
                </Card>
              );
            })}
          </div>
        )}

        <Dialog open={zoomQr !== null} onOpenChange={(o) => !o && setZoomQr(null)}>
          <DialogContent data-private-surface="" className="sm:max-w-xs">
            <DialogHeader className="min-w-0 pr-8">
              <DialogTitle className="truncate leading-snug">{zoomQr?.name} · 收款码</DialogTitle>
              <DialogDescription>核对收款码内容是否与目标支付宝账号一致。</DialogDescription>
            </DialogHeader>
            {zoomQr && (
              <div className="flex flex-col items-center gap-3">
                <div className="rounded-xl border bg-white p-3.5 shadow-xs">
                  <QrCode value={zoomQr.payload} className="size-52" label={`${zoomQr.name} 收款码`} />
                </div>
                <CopyText
                  subtle
                  value={zoomQr.payload}
                  label="收款码链接"
                  truncate
                  className="max-w-full text-xs text-muted-foreground"
                />
              </div>
            )}
            <DialogFooter showCloseButton />
          </DialogContent>
        </Dialog>

        <Dialog open={createOpen} onOpenChange={(o) => !creating && setCreateOpen(o)}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader className="min-w-0 pr-8">
              <DialogTitle className="leading-snug">添加支付宝收款账号</DialogTitle>
              <DialogDescription>
                创建后直接进入配置页，可一键生成应用密钥对并上传收款码图片。
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={(e) => void handleCreate(e)} className="flex flex-col gap-4">
              <FieldGroup>
                <Field data-invalid={Boolean(createError) || undefined}>
                  <FieldLabel htmlFor="na-name">账号备注名称 *</FieldLabel>
                  <Input
                    id="na-name"
                    maxLength={80}
                    autoFocus
                    value={name}
                    disabled={creating}
                    onChange={(e) => {
                      setName(e.target.value);
                      if (createError) setCreateError(null);
                    }}
                    placeholder="例如：主收款支付宝"
                  />
                  {createError && <FieldError>{createError}</FieldError>}
                </Field>
                <Field>
                  <FieldLabel htmlFor="na-appid">开放平台 AppID（可选）</FieldLabel>
                  <Input
                    id="na-appid"
                    value={appId}
                    disabled={creating}
                    onChange={(e) => setAppId(e.target.value)}
                    placeholder="202100…"
                    className="font-mono"
                  />
                  <FieldDescription>也可以稍后在账号详情页填写。</FieldDescription>
                </Field>
              </FieldGroup>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={creating}
                  onClick={() => setCreateOpen(false)}
                >
                  取消
                </Button>
                <Button type="submit" disabled={creating}>
                  {creating && <Spinner data-icon="inline-start" aria-hidden="true" />}
                  创建并配置
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </div>
    </PageShell>
  );
}
