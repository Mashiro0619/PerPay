import { useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  Bell,
  Check,
  CheckCheck,
  CircleAlert,
  Code2,
  Copy,
  Database,
  HardDrive,
  Info,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import type { SystemStatus } from "@/api/client";
import { useManualLedgerScan } from "@/features/manual-ledger-scan";
import { SystemStatusBoundary, useSystemStatus } from "@/features/system-status";
import {
  backupIntervalLabel,
  BUSINESS_TIME_ZONE,
  count,
  dateTime,
} from "@/lib/format";
import { manualScanSource } from "@/lib/manual-ledger-scan";
import { useRequestConnectionOnline } from "@/lib/request-notices";
import { runtimeErrorMessage } from "@/lib/runtime-copy";
import { presentSystemStatus } from "@/lib/system-status";
import { cn } from "@/lib/utils";
import { Link } from "@/navigation";
import { OfficialUpdatePanel } from "@/updates";
import { MobileHeaderActions } from "@/components/admin/mobile-chrome-context";
import { MetaRow, PageHeader, PageRefreshButton, PageShell } from "@/components/admin/page-shell";
import { StatusPill } from "@/components/admin/status-pill";
import { AlipayAccountStatus } from "@/components/alipay-account-status";
import { backupStatusMessage } from "@/components/backup-status";
import { useSuccessToast } from "@/components/Feedback";
import { ErrorNotice, Loading, QueryView, ReadPausedNotice } from "@/components/request-state";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/admin-dialog";
import { Spinner } from "@/components/ui/spinner";

const runtimeTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: BUSINESS_TIME_ZONE,
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

export default function System() {
  return (
    <SystemStatusBoundary>
      <SystemWorkspace />
    </SystemStatusBoundary>
  );
}

function SystemWorkspace() {
  const { status, checking, unavailable } = useSystemStatus();
  const online = useRequestConnectionOnline();
  const manualScan = useManualLedgerScan(status.data?.data);
  const [diagOpen, setDiagOpen] = useState(false);
  const [diagCopied, setDiagCopied] = useState(false);
  const diagTrigger = useRef<HTMLButtonElement>(null);
  const successToast = useSuccessToast();

  const snapshot = !checking && !status.isPending ? status.data?.data : undefined;
  const snapshotJson = snapshot ? JSON.stringify(snapshot, null, 2) : "";

  function copyDiagnosticsJson() {
    if (!snapshotJson || !navigator.clipboard?.writeText) return;
    void navigator.clipboard.writeText(snapshotJson).then(() => {
      setDiagCopied(true);
      successToast("已复制系统诊断 JSON");
      window.setTimeout(() => setDiagCopied(false), 1800);
    });
  }

  return (
    <PageShell width="xl">
      <MobileHeaderActions>
        {snapshot && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="查看原始诊断快照"
            onClick={() => setDiagOpen(true)}
          >
            <Code2 aria-hidden="true" />
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="刷新巡检"
          disabled={status.isFetching}
          onClick={() => void status.refetch()}
        >
          <RefreshCw className={cn(status.isFetching && "animate-spin")} aria-hidden="true" />
        </Button>
      </MobileHeaderActions>
      <PageHeader
        title="服务状态与在线更新"
        description="实时巡检后台自动查账、收款对账、Webhook 队列、SQLite 数据库与官方新版本更新。"
        hideActionsOnMobile
        actions={
          <>
            {snapshot && (
              <Button
                ref={diagTrigger}
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setDiagOpen(true)}
              >
                <Code2 data-icon="inline-start" />
                原始诊断快照
              </Button>
            )}
            <PageRefreshButton
              busy={status.isFetching}
              onClick={() => void status.refetch()}
              label="刷新巡检"
            />
          </>
        }
      />

      {checking ? (
        unavailable ? (
          !online || status.isPaused ? (
            <ReadPausedNotice />
          ) : status.error ? (
            <ErrorNotice
              scope="page"
              error={status.error}
              retry={() => void status.refetch()}
            />
          ) : (
            <p className="text-sm text-muted-foreground">暂时无法读取运行状态</p>
          )
        ) : (
          <Loading label="正在巡检各项后台服务…" />
        )
      ) : (
        <QueryView query={status}>
          {({ data }) => (
            <SystemStatusGrid
              data={data}
              updatedAt={status.dataUpdatedAt}
              manualScan={manualScan}
            />
          )}
        </QueryView>
      )}

      {snapshot && (
        <Dialog open={diagOpen} onOpenChange={setDiagOpen}>
          <DialogContent kind="technical" className="md:max-w-2xl">
            <DialogHeader>
              <DialogTitle>系统运行诊断 JSON</DialogTitle>
              <DialogDescription>
                用于反馈运行问题或核查后台状态快照（不含敏感密钥）。
              </DialogDescription>
            </DialogHeader>
            <div className="divide-y text-sm">
              <MetaRow label="服务版本" value={`v${snapshot.version}`} mono />
              <MetaRow
                label="实例 ID"
                value={snapshot.instance_id}
                mono
                copyValue={snapshot.instance_id}
              />
              {snapshot.backup.backup_name && (
                <MetaRow
                  label="最近备份文件"
                  value={snapshot.backup.backup_name}
                  mono
                />
              )}
            </div>
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs text-muted-foreground">
                  system-status-{snapshot.version}.json
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={copyDiagnosticsJson}
                >
                  {diagCopied ? (
                    <Check data-icon="inline-start" className="text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Copy data-icon="inline-start" />
                  )}
                  {diagCopied ? "已复制" : "复制 JSON"}
                </Button>
              </div>
              <pre
                tabIndex={0}
                aria-label="系统运行诊断 JSON"
                className="max-h-80 overflow-auto rounded-xl bg-muted p-3 font-mono text-[11px] leading-relaxed focus-visible:outline-2 focus-visible:outline-ring"
              >
                {snapshotJson}
              </pre>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={copyDiagnosticsJson}>
                {diagCopied ? "已复制 JSON" : "复制 JSON"}
              </Button>
              <Button type="button" onClick={() => setDiagOpen(false)}>
                关闭
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </PageShell>
  );
}

function SystemStatusGrid({
  data,
  updatedAt,
  manualScan,
}: {
  data: SystemStatus;
  updatedAt: number;
  manualScan: ReturnType<typeof useManualLedgerScan>;
}) {
  const state = presentSystemStatus(data);
  const freshUnconfigured = !data.configured && data.database.ok;
  const multiAccount = (data.alipay_accounts?.length ?? 0) > 1;
  const scanBlockedHint = manualScan.remaining > 0
    ? `请 ${manualScan.remaining} 秒后重试`
    : manualScan.unavailableReason;

  const services = [
    {
      key: "ledger",
      title: "支付宝自动查账轮询",
      icon: RefreshCw,
      healthy: state.ledgerHealthy,
      enabled: data.ledger.enabled,
      lastSuccess: data.ledger.last_success_at,
      detail: !data.ledger.enabled
        ? "未启用自动查账轮询"
        : data.ledger.last_error_code &&
            !(
              data.ledger.collection_ready &&
              data.ledger.last_error_code === "compensation_continuation"
            )
          ? `${runtimeErrorMessage("查账", data.ledger.last_error_code)}${data.ledger.consecutive_failures > 0 ? `（连续失败 ${data.ledger.consecutive_failures} 次）` : ""}`
          : !data.ledger.collection_ready
            ? data.configured
              ? "查账尚未就绪，新订单入口已保护性暂停"
              : "尚未完成支付宝收款账号配置"
            : data.ledger.in_flight
              ? "正在拉取最新支付宝账单…"
              : data.ledger.last_error_code === "compensation_continuation"
                ? "常规查账正常，后台正在补查历史账单"
                : "定时开放平台账单拉取正常",
      action: !data.ledger.enabled ? null : multiAccount ? (
        <span className="text-xs text-muted-foreground">请在下方按账号查账</span>
      ) : (
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="max-sm:h-8 max-sm:px-2.5"
            disabled={manualScan.disabled}
            title={manualScan.disabled ? scanBlockedHint ?? undefined : undefined}
            onClick={manualScan.submit}
          >
            {manualScan.pending && <Spinner data-icon="inline-start" />}
            {manualScan.remaining > 0 ? `立即查账 (${manualScan.remaining}s)` : "立即查账"}
          </Button>
          {manualScan.disabled && !manualScan.pending && scanBlockedHint && (
            <span className="max-w-52 text-left text-[11px] text-muted-foreground sm:text-right">
              {scanBlockedHint}
            </span>
          )}
        </div>
      ),
    },
    {
      key: "reconciliation",
      title: "收款金额对账引擎",
      icon: CheckCheck,
      healthy: state.reconciliationHealthy,
      enabled: data.reconciliation.enabled,
      lastSuccess: data.reconciliation.last_success_at,
      detail: !data.reconciliation.enabled
        ? "未启用自动对账引擎"
        : data.reconciliation.last_error_code
          ? runtimeErrorMessage("自动确认收款", data.reconciliation.last_error_code)
          : !data.reconciliation.confirmation_ready
            ? "对账引擎尚未就绪，等待前置查账或初始化完成"
            : data.reconciliation.pending_orders > 0
              ? `当前监控 ${count(data.reconciliation.pending_orders)} 笔在途待核对订单`
              : "实时匹配入账流水与在途订单",
      action: null,
    },
    {
      key: "webhook",
      title: "异步回调投递队列",
      icon: Bell,
      healthy: state.webhookHealthy,
      enabled: data.webhook.enabled,
      lastSuccess: data.webhook.last_success_at,
      detail: !data.webhook.enabled
        ? "未启用异步队列（各网站主动轮询查单）"
        : data.webhook.last_error_code
          ? runtimeErrorMessage("通知", data.webhook.last_error_code)
          : data.webhook.pending_deliveries > 0
            ? `队列中有 ${count(data.webhook.pending_deliveries)} 条待投递通知`
            : "商户异步通知推送通畅",
      action: data.webhook.enabled && !state.webhookHealthy ? (
        <Link
          global
          to="/notifications"
          className={buttonVariants({ variant: "outline", size: "xs" })}
        >
          查看队列
        </Link>
      ) : null,
    },
    {
      key: "database",
      title: "在线主数据库 (SQLite)",
      icon: Database,
      healthy: data.database.ok,
      enabled: true,
      lastSuccess: null,
      detail: data.database.ok
        ? "WAL 事务读写与完整性自检正常"
        : data.database.result,
      action: null,
    },
    {
      key: "backup",
      title: "定时热备份守护",
      icon: HardDrive,
      healthy: state.backupHealthy,
      enabled: data.backup.enabled,
      lastSuccess: data.backup.last_success_at,
      detail: !data.backup.enabled
        ? data.backup_policy
          ? `未启用定时守护（预设策略：${backupIntervalLabel(data.backup_policy.interval_seconds)} · 保留 ${count(data.backup_policy.keep_count)} 份，现有 ${count(data.backup.retained_count ?? 0)} 份）`
          : "未启用定时备份守护"
        : !state.backupHealthy
          ? backupStatusMessage(data.backup)
          : data.backup_policy
            ? `策略：${backupIntervalLabel(data.backup_policy.interval_seconds)} · 保留 ${count(data.backup_policy.keep_count)} 份（现有 ${count(data.backup.retained_count ?? 0)} 份）`
            : backupStatusMessage(data.backup),
      action: (
        <Link
          global
          to="/settings/backup"
          className={buttonVariants({ variant: "ghost", size: "xs" })}
        >
          备份管理
          <ArrowUpRight data-icon="inline-end" />
        </Link>
      ),
    },
  ];

  const enabledServices = services.filter((svc) => svc.enabled);
  const disabledCount = services.length - enabledServices.length;
  const healthyCount = enabledServices.filter((svc) => svc.healthy).length;
  const attentionCount = enabledServices.length - healthyCount;

  return (
    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
      {/* Main 8:4 Split: Gateway Summary & Core Services + Self-Update */}
      <div className="flex flex-col gap-6 lg:col-span-8">
        <Card>
          <CardContent className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex min-w-0 items-center gap-3.5">
              <div
                className={cn(
                  "flex size-10 shrink-0 items-center justify-center rounded-xl",
                  freshUnconfigured
                    ? "bg-muted text-foreground"
                    : !state.canReceive
                      ? "bg-destructive/12 text-destructive"
                      : attentionCount > 0
                        ? "bg-amber-500/12 text-amber-700 dark:text-amber-400"
                        : "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400",
                )}
              >
                {freshUnconfigured ? (
                  <Info className="size-5" />
                ) : !state.canReceive ? (
                  <CircleAlert className="size-5" />
                ) : attentionCount > 0 ? (
                  <AlertTriangle className="size-5" />
                ) : (
                  <ShieldCheck className="size-5" />
                )}
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold text-foreground">
                    {freshUnconfigured
                      ? "尚未完成首次配置"
                      : state.canReceive
                        ? "PerPay 收款网关整体可用"
                        : "收款网关需立即处理异常"}
                  </h2>
                  <StatusPill
                    className="max-w-full whitespace-normal text-left"
                    tone={
                      freshUnconfigured
                        ? "neutral"
                        : !state.canReceive
                          ? "danger"
                          : attentionCount > 0
                            ? "warning"
                            : "success"
                    }
                  >
                    {freshUnconfigured
                      ? "待初始化收款配置"
                      : attentionCount === 0
                        ? `${healthyCount}/${enabledServices.length} 已启用环节正常${disabledCount > 0 ? ` · ${disabledCount} 项未启用` : ""}`
                        : `${attentionCount} 项已启用环节需关注`}
                  </StatusPill>
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                  {freshUnconfigured
                    ? `请先完成支付宝收款账号与首个商户网站配置 · 版本 v${data.version}`
                    : `实例版本 v${data.version} · 最近巡检时间 ${updatedAt ? runtimeTime.format(updatedAt) : "刚刚"}`}
                </p>
              </div>
            </div>

            {!data.configured && (
              <Link
                global
                to="/settings/onboarding"
                className={buttonVariants({ size: "sm" })}
              >
                继续首次配置向导
              </Link>
            )}
          </CardContent>
        </Card>

        {manualScan.error && <ErrorNotice error={manualScan.error} />}

        <Card>
            <CardHeader className="max-md:flex max-md:flex-col max-md:gap-2">
              <CardTitle>核心守护服务</CardTitle>
              <CardDescription>各后台任务独立监控心跳与最近成功执行时间</CardDescription>
              <div data-slot="card-action" className="self-start md:col-start-2 md:row-span-2 md:row-start-1 md:justify-self-end">
                <StatusPill tone={attentionCount === 0 ? "success" : freshUnconfigured ? "neutral" : "warning"}>
                  {healthyCount}/{enabledServices.length} 正常{disabledCount > 0 ? ` · ${disabledCount} 未启用` : ""}
                </StatusPill>
              </div>
            </CardHeader>
            <CardContent className="divide-y px-0 pb-0">
              {services.map((svc) => {
                const Icon = svc.icon;
                return (
                  <div
                    key={svc.key}
                    className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5"
                  >
                    <div className="flex min-w-0 items-start gap-3">
                      <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                        <Icon className="size-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-foreground">
                            {svc.title}
                          </span>
                          <StatusPill
                            tone={
                              !svc.enabled
                                ? "neutral"
                                : svc.healthy
                                  ? "success"
                                  : "warning"
                            }
                          >
                            {!svc.enabled
                              ? "未启用"
                              : svc.healthy
                                ? "正常"
                                : "需关注"}
                          </StatusPill>
                        </div>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {svc.detail}
                        </p>
                        {svc.lastSuccess && (
                          <p className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
                            最近成功：{dateTime(svc.lastSuccess)}
                          </p>
                        )}
                      </div>
                    </div>

                    {svc.action && <div className="shrink-0">{svc.action}</div>}
                  </div>
                );
              })}
            </CardContent>
          </Card>

          {data.alipay_accounts && (
            <AlipayAccountStatus
              accounts={data.alipay_accounts}
              source={manualScanSource(data)}
              snapshotUpdatedAt={updatedAt}
            />
          )}
        </div>

        <div className="flex flex-col gap-6 lg:col-span-4">
          <OfficialUpdatePanel currentVersion={data.version} />

          <Card size="sm">
            <CardHeader>
              <CardTitle>快捷管理入口</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              <Link
                global
                to="/settings/accounts"
                className={cn(
                  buttonVariants({ variant: "outline", size: "sm" }),
                  "group/link justify-between",
                )}
              >
                收款渠道（支付宝账号）
                <ArrowUpRight className="transition-transform duration-(--motion-fast) group-hover/link:translate-x-0.5 group-hover/link:-translate-y-0.5" />
              </Link>
              <Link
                global
                to="/settings/collection-policy"
                className={cn(
                  buttonVariants({ variant: "outline", size: "sm" }),
                  "group/link justify-between",
                )}
              >
                查账频率与系统设置
                <ArrowUpRight className="transition-transform duration-(--motion-fast) group-hover/link:translate-x-0.5 group-hover/link:-translate-y-0.5" />
              </Link>
            </CardContent>
          </Card>
        </div>
    </div>
  );
}
