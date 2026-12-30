import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router";
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  ChevronRightIcon,
  CircleDashedIcon,
  CreditCardIcon,
  PlusIcon,
} from "lucide-react";
import { cn } from "cn";
import {
  api,
  ApiError,
  queryClient,
  result,
  type AlipayAccount,
} from "@/api/client";
import { useIsMobile } from "@/hooks/use-mobile";
import { CopyText } from "@/components/copy-text";
import { ErrorState } from "@/components/error-state";
import { PageShell } from "@/components/page-header";
import { TOOLBAR_CONTROL_CLS } from "@/components/page-toolbar";
import { QrCode } from "@/components/qr-code";
import { StatusDot, StatusPill } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonBusyContent } from "@/components/ui/button";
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
import { toast } from "@/components/ui/toast";
import { useAuth } from "@/context/auth";
import { accountsKey, statusKey } from "@/context/workspace";
import { compactDateTime, preciseDateTime } from "@/lib/format";
import { usePendingAction } from "@/hooks/use-pending-action";
import { useOperationKey } from "@/lib/idempotency";
import { accountCollectionStatus, ALIPAY_ENV_LABEL, HEALTH_STATE_META } from "@/lib/labels";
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

export function invalidateAccountQueries() {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: accountsKey }),
    queryClient.invalidateQueries({ queryKey: statusKey }),
  ]);
}

export function validateAlipayAppId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return /^[A-Za-z0-9._-]{1,64}$/.test(trimmed)
    ? null
    : "AppID 只能包含字母、数字、点、下划线和连字符（1–64 位）。";
}

export function AccountAppIdField({ id, label, value, disabled, error, onChange }: {
  id: string;
  label: string;
  value: string;
  disabled?: boolean;
  error: string | null;
  onChange: (value: string) => void;
}) {
  const trimmed = value.trim();
  return (
    <Field data-invalid={Boolean(error) || undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        value={value}
        disabled={disabled}
        aria-invalid={Boolean(error) || undefined}
        onChange={(e) => onChange(e.target.value)}
        placeholder="202100…"
        className="font-mono"
      />
      {error ? (
        <FieldError>{error}</FieldError>
      ) : trimmed && !/^\d{14,20}$/.test(trimmed) ? (
        <FieldDescription className="text-warning-foreground">
          支付宝开放平台正式 AppID 通常为 16 位数字（如 202100…），请核对后再连接测试。
        </FieldDescription>
      ) : null}
    </Field>
  );
}

export function AccountReadinessList({ items, linked = false }: {
  items: ReturnType<typeof accountReadinessItems>;
  linked?: boolean;
}) {
  return (
    <div className={cn("flex flex-wrap gap-1.5", linked && "items-center")}>
      {items.map((item) => {
        const icon = item.done ? (
          <CheckCircle2Icon className="size-3 text-success-foreground" aria-hidden="true" />
        ) : (
          <CircleDashedIcon
            className={cn("size-3", linked && "text-warning-foreground")}
            aria-hidden="true"
          />
        );
        const linkStyle = item.done
          ? "border-border/70 bg-background/80 text-muted-foreground"
          : "border-warning-foreground/35 bg-background font-medium text-foreground hover:bg-muted";
        const labelStyle = item.done
          ? "border-border/70 bg-background text-foreground"
          : "border-dashed border-warning-foreground/35 bg-warning/15 text-warning-foreground";
        const cls = cn(
          "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px]",
          linked ? cn("transition-colors", linkStyle) : labelStyle,
        );
        return linked ? (
          <a key={item.key} href={`#${item.anchor}`} className={cls}>
            {icon}
            {item.label}
          </a>
        ) : (
          <span key={item.key} className={cls}>
            {icon}
            {item.label}
          </span>
        );
      })}
    </div>
  );
}

export function AccountQrZoomDialog({ open, onOpenChange, accountName, description, payload, qrLabel }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accountName?: string;
  description: string;
  payload: string | null;
  qrLabel: string;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-private-surface="" className="sm:max-w-xs">
        <DialogHeader className="min-w-0 pr-8">
          <DialogTitle className="truncate leading-snug">{accountName} · 收款码</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {payload && (
          <div className="flex flex-col items-center gap-3">
            <div className="rounded-xl border bg-white p-3.5 shadow-xs">
              <QrCode value={payload} className="size-52" label={qrLabel} />
            </div>
            <CopyText
              subtle
              value={payload}
              label="收款码链接"
              truncate
              className="max-w-full text-xs text-muted-foreground"
            />
          </div>
        )}
        <DialogFooter showCloseButton />
      </DialogContent>
    </Dialog>
  );
}

function BoundSites({ sites, single }: { sites: AlipayAccount["sites"]; single: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const mobile = useIsMobile();
  const limit = mobile ? 2 : single ? 8 : 4;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground tabular-nums">已绑定网站 · {sites.length}</span>
        {sites.length > limit && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "收起" : `展开其余 ${sites.length - limit} 个`}
          </Button>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {(expanded ? sites : sites.slice(0, limit)).map((site) => (
          <Badge
            key={site.client_id}
            variant="secondary"
            title={`管理 ${site.name} 收款路由`}
            className="h-5 max-w-full text-xs font-normal hover:bg-secondary/80"
            render={<Link to={`${siteBasePath(site.client_id)}/settings/collection`} />}
          >
            <span className="truncate">{site.name}</span>
          </Badge>
        ))}
      </div>
    </div>
  );
}

function CreateAccountDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const getOpKey = useOperationKey();
  const [creating, create] = usePendingAction();
  const [name, setName] = useState("");
  const [appId, setAppId] = useState("");
  const [errors, setErrors] = useState<{ name?: string; appId?: string; form?: string }>({});
  const formatError = validateAlipayAppId(appId);

  function close() {
    onClose();
    setName("");
    setAppId("");
    setErrors({});
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (creating) return;
    const form = event.currentTarget;
    const trimmed = name.trim();
    if (!trimmed || formatError) {
      setErrors(trimmed ? {} : { name: "请输入账号备注名称。" });
      return;
    }
    const payload = {
      name: trimmed,
      enabled: true,
      environment: "PRODUCTION" as const,
      ...(appId.trim() ? { app_id: appId.trim() } : {}),
    };
    await create(async () => {
      setErrors({});
      const res = await result(
        api.createAlipayAccount({ body: { operation_id: getOpKey(payload), ...payload } }),
      );
      await invalidateAccountQueries();
      if (!form.isConnected) return;
      getOpKey.reset();
      toast.add({ title: `已添加「${res.data.name}」`, type: "success" });
      close();
      void navigate(`/accounts/${encodeURIComponent(res.data.id)}`);
    }, (err) => {
      if (err instanceof ApiError) {
        const appId = err.fields.app_id || (err.code === "alipay_account_app_conflict" ? err.message : undefined);
        if (appId || err.fields.name) {
          setErrors({ name: err.fields.name, appId });
          return;
        }
      }
      setErrors({ form: err instanceof Error ? err.message : "添加失败。" });
    });
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !creating && close()}>
      <DialogContent data-private-surface="" className="sm:max-w-md">
        <DialogHeader className="min-w-0 pr-8">
          <DialogTitle className="leading-snug">添加支付宝收款账号</DialogTitle>
          <DialogDescription>
            先填写备注名称，下一步配置收款码和密钥。
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
          <FieldGroup>
            <Field data-invalid={Boolean(errors.name) || undefined}>
              <FieldLabel htmlFor="na-name">账号备注名称 *</FieldLabel>
              <Input
                id="na-name"
                aria-invalid={Boolean(errors.name) || undefined}
                maxLength={80}
                autoFocus
                value={name}
                disabled={creating}
                onChange={(e) => {
                  setName(e.target.value);
                  setErrors({ appId: errors.appId });
                }}
                placeholder="例如：主收款支付宝"
              />
              {errors.name && <FieldError>{errors.name}</FieldError>}
            </Field>
            <AccountAppIdField
              id="na-appid"
              label="开放平台 AppID（可选）"
              value={appId}
              disabled={creating}
              error={formatError ?? errors.appId ?? null}
              onChange={(next) => {
                setAppId(next);
                setErrors({ name: errors.name });
              }}
            />
          </FieldGroup>
          {errors.form && <FieldError>{errors.form}</FieldError>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={creating} onClick={close}>
              取消
            </Button>
            <Button type="submit" disabled={creating}>
              <ButtonBusyContent pending={creating}>创建并配置</ButtonBusyContent>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function AccountsPage() {
  const navigate = useNavigate();
  const { demoReadOnly } = useAuth();
  const [createOpen, setCreateOpen] = useState(false);
  const [zoomQr, setZoomQr] = useState<{ name: string; payload: string } | null>(null);

  const query = useQuery({
    queryKey: accountsKey,
    queryFn: ({ signal }) => result(api.listAlipayAccounts({ signal })),
  });

  const accounts: readonly AlipayAccount[] = query.data?.data ?? [];

  const isSingle = accounts.length === 1;
  const rows = accounts.map((acc) => ({ acc, readyMeta: accountCollectionStatus(acc) }));
  const production = rows.filter(({ acc }) => acc.environment === "PRODUCTION");
  const readyCount = production.filter(({ readyMeta }) => readyMeta.tone === "success").length;
  const failedCount = production.filter(({ readyMeta }) => readyMeta.tone === "danger").length;

  return (
    <PageShell width="xl">
      <div data-private-surface="" className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground tabular-nums">
            {query.isPending
              ? "正在加载收款账号…"
              : `共 ${accounts.length} 个收款账号 · ${readyCount} 个已就绪` +
                (failedCount ? ` · ${failedCount} 个异常` : "")}
          </p>
          {!demoReadOnly && (
            <Button type="button" className={TOOLBAR_CONTROL_CLS} onClick={() => setCreateOpen(true)}>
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
                  准备好支付宝收款码和开放平台 AppID。
                </EmptyDescription>
              </EmptyHeader>
              {!demoReadOnly && (
                <EmptyContent>
                  <Button size="sm" onClick={() => setCreateOpen(true)}>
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
            {rows.map(({ acc, readyMeta }) => {
              const hMeta = acc.health && HEALTH_STATE_META[acc.health.state];
              const detailTo = `/accounts/${encodeURIComponent(acc.id)}`;
              const readiness = acc.configured ? null : accountReadinessItems(acc);

              return (
                <Card
                  key={acc.id}
                  onClick={(e) => {
                    if ((e.target as HTMLElement).closest("a,button")) return;
                    void navigate(detailTo);
                  }}
                  className="admin-card-interactive group/acc flex cursor-pointer flex-col gap-0 overflow-hidden py-0 shadow-xs"
                >
                  <div
                    className={cn(
                      "flex flex-col",
                      isSingle && "@3xl/main:flex-row @3xl/main:items-stretch",
                    )}
                  >
                    <div
                      className={cn(
                        "@container/account flex items-start justify-between gap-3 p-4 sm:p-5",
                        isSingle && "@3xl/main:flex-1",
                      )}
                    >
                      <div className="flex min-w-0 items-start gap-3.5 @max-[15rem]/account:flex-col @max-[15rem]/account:gap-2">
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
                              isSingle ? "size-14 sm:size-20" : "size-14",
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
                              isSingle ? "size-14 sm:size-20" : "size-14",
                            )}
                          >
                            <CreditCardIcon className="size-5" aria-hidden="true" />
                          </div>
                        )}
                        <div className="flex min-w-0 max-w-full flex-1 flex-col gap-1">
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <h2 className="min-w-0 text-base font-semibold tracking-tight text-foreground">
                              <Link
                                to={detailTo}
                                className="inline-flex min-h-6 max-w-full items-center rounded-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                              >
                                <span className="line-clamp-2 wrap-anywhere">{acc.name}</span>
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
                                wrap
                                className="min-h-6 text-xs text-muted-foreground"
                              />
                            ) : (
                              <span className="inline-flex min-h-6 items-center">未填写 AppID</span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-xs text-muted-foreground tabular-nums">
                            <StatusPill spec={readyMeta} size="xs" className="sm:hidden" />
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
                      <div className="flex shrink-0 items-center gap-1.5">
                        <StatusPill spec={readyMeta} size="xs" className="hidden shrink-0 sm:inline-flex" />
                        <ChevronRightIcon
                          aria-hidden="true"
                          className="size-4 text-muted-foreground/60 transition-transform duration-(--motion-fast) group-hover/acc:translate-x-0.5 group-hover/acc:text-foreground"
                        />
                      </div>
                    </div>

                    {/* Readiness & bound sites panel (side column on wide single-account hero) */}
                    {(readiness || acc.sites.length > 0) && (
                      <div
                        className={cn(
                          "flex flex-col gap-3 px-4 pb-4 sm:px-5",
                          isSingle &&
                            "@3xl/main:w-96 @3xl/main:shrink-0 @3xl/main:justify-center @3xl/main:border-l @3xl/main:border-border/70 @3xl/main:bg-muted/15 @3xl/main:py-5",
                        )}
                      >
                        {readiness && (
                          <div className="flex flex-col gap-1.5">
                            <div className="flex items-center justify-between text-[11px] text-muted-foreground tabular-nums">
                              <span>待完成配置</span>
                              <span className="font-mono">
                                {readiness.filter((r) => r.done).length}/{readiness.length}
                              </span>
                            </div>
                            <AccountReadinessList items={readiness} />
                          </div>
                        )}

                        {acc.sites.length > 0 && <BoundSites sites={acc.sites} single={isSingle} />}
                      </div>
                    )}
                  </div>
                </Card>
              );
            })}
          </div>
        )}

        <AccountQrZoomDialog
          open={zoomQr !== null}
          onOpenChange={(o) => !o && setZoomQr(null)}
          accountName={zoomQr?.name}
          description="请核对扫码显示的收款人。"
          payload={zoomQr?.payload ?? null}
          qrLabel={`${zoomQr?.name ?? ""} 收款码`}
        />

        {!demoReadOnly && <CreateAccountDialog open={createOpen} onClose={() => setCreateOpen(false)} />}
      </div>
    </PageShell>
  );
}
