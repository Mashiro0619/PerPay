import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getSystemHealthBadges } from "@/lib/system-health";
import { Link, useNavigate } from "react-router";
import {
  AlertTriangleIcon,
  CopyIcon,
  DatabaseBackupIcon,
  DatabaseIcon,
  DownloadIcon,
  MoreHorizontalIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ScaleIcon,
  SendIcon,
  Trash2Icon,
} from "lucide-react";
import { cn } from "cn";
import {
  ApiError,
  api,
  getRestoreSessionHold,
  result,
  setRestoreSessionHold,
  type BackupFile,
  type MaintenanceJob,
  type MaintenanceKind,
  type MaintenanceRequest,
  type MaintenanceState,
} from "@/api/client";
import {
  downloadManagedBackupFile,
  getMaintenanceJob,
  getMaintenanceState,
  maintenanceJobRequiresLogin,
  maintenanceKey,
} from "@/api/maintenance";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyText } from "@/components/copy-text";
import { Disclosure } from "@/components/disclosure";
import { DataTable, type ColumnDef } from "@/components/data-table";
import { SectionBlock } from "@/components/detail-layout";
import { OfficialRelease } from "@/features/system/official-release";
import { ErrorState } from "@/components/error-state";
import { PageShell } from "@/components/page-header";
import { StatusPill } from "@/components/status-badge";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { toast } from "@/components/ui/toast";
import { useAuth } from "@/context/auth";
import { statusKey, useWorkspace } from "@/context/workspace";
import { triggerBlobDownload } from "@/lib/download";
import { backupIntervalLabel, count, dateTime, preciseDateTime, shortId } from "@/lib/format";
import { useOperationKey } from "@/lib/idempotency";
import {
  BACKUP_ERROR_STAGE_LABEL,
  formatBytes,
  formatRelativeAge,
  HEALTH_STATE_META,
  MAINTENANCE_KIND_LABEL,
  MAINTENANCE_STATUS_META,
  OFFICIAL_UPDATE_DISABLED_LABEL,
  SCAN_KIND_LABEL,
} from "@/lib/labels";

const backupFilesKey = ["backup-files"] as const;

const BACKUP_SOURCE_ALERT = {
  missing: "找不到源数据库，请检查数据卷挂载",
  empty: "源数据库为空，请检查数据卷",
  uninitialized: "等待创建管理员，尚未备份",
  unreadable: "无法读取源数据库或实例标识",
  uninitialized_backup: "最新快照创建于初始化前，等待首次有效备份",
  first_backup_overdue: "首次备份超时，请检查备份服务",
} as const;

const SUBMIT_MESSAGES = {
  BACKUP: {
    queued: "已启动即时备份任务",
    error: "启动备份失败",
    success: "即时备份已完成",
    failure: "即时备份失败",
  },
  DELETE_BACKUP: {
    queued: "已提交删除备份任务",
    error: "删除失败",
    success: "备份已删除",
    failure: "删除备份失败",
  },
  RESTORE: { queued: "已提交恢复任务", error: "提交恢复失败" },
};

function isInFlightJob(job: MaintenanceJob | null | undefined): boolean {
  return job?.status === "QUEUED" || job?.status === "RUNNING";
}

function needsIntervention(job: MaintenanceJob | null) {
  return job?.stage === "recovery_required" || maintenanceJobRequiresLogin(job);
}

function releaseRestore(id: string) {
  if (getRestoreSessionHold() === id) setRestoreSessionHold(null);
}

function toastError(title: string, err: unknown) {
  toast.add({
    title,
    description: err instanceof Error ? err.message : undefined,
    type: "error",
  });
}

function notifyJobResult(job: MaintenanceJob, succeededTitle: string, failedTitle: string) {
  const succeeded = job.status === "SUCCEEDED";
  toast.add({
    title: succeeded ? succeededTitle : failedTitle,
    description: succeeded ? job.message : (job.error ?? job.message),
    type: succeeded ? "success" : "error",
  });
}

function healthMeta(state: string) {
  return HEALTH_STATE_META[state] ?? { label: state, tone: "muted" as const };
}

function errorCodeText(code: string | null | undefined): string | null {
  return code ? `错误码：${code}` : null;
}

function restoreUnavailable(file: BackupFile): string | null {
  switch (file.restore_status) {
    case "candidate": return file.sha256 ? null : "无法读取文件摘要";
    case "incompatible": return `数据库 v${file.schema_version} 与当前版本不兼容，请使用匹配版本恢复`;
    case "foreign_instance": return "属于其他实例";
    case "uninitialized": return "初始化前的备份，没有管理员";
    default: return "无法核验备份，请刷新列表后检查文件";
  }
}

export function SystemPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { demoReadOnly, restoreHold, forceSignedOut } = useAuth();
  const { status, statusError, refetchStatus } = useWorkspace();
  const getOpKey = useOperationKey();

  const [trackedJobId, setTrackedJobId] = useState<string | null>(restoreHold);
  const [unknownJob, setUnknownJob] = useState<string | null>(null);
  const [trackedJob, setTrackedJob] = useState<MaintenanceJob | null>(null);
  const prevServerActiveRef = useRef<string | undefined>(undefined);
  const [jobBusy, setJobBusy] = useState(false);
  const [downloadingBackup, setDownloadingBackup] = useState<string | null>(null);
  const [backupConfirmOpen, setBackupConfirmOpen] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<BackupFile | null>(null);
  const [deleteBackupTarget, setDeleteBackupTarget] = useState<BackupFile | null>(null);

  const [updateChannel, setUpdateChannel] = useState<"stable" | "prerelease">("stable");
  const [refreshingStatus, setRefreshingStatus] = useState(false);

  const invalidateMaintenanceData = (includeMaintenance = true) =>
    Promise.all([
      ...(includeMaintenance ? [queryClient.invalidateQueries({ queryKey: maintenanceKey })] : []),
      queryClient.invalidateQueries({ queryKey: backupFilesKey }),
      queryClient.invalidateQueries({ queryKey: statusKey }),
    ]);

  const relogin = (notice: string) => {
    forceSignedOut(notice);
    void navigate("/login", { replace: true });
  };

  const maintenanceQuery = useQuery<MaintenanceState>({
    queryKey: maintenanceKey,
    refetchInterval: (q) => (q.state.data?.active ? 1500 : false),
    queryFn: ({ signal }) => getMaintenanceState(signal),
  });

  const backupsQuery = useQuery({
    queryKey: backupFilesKey,
    enabled: !restoreHold,
    queryFn: ({ signal }) => result(api.listBackupFiles({ signal })),
  });

  const updateKey = ["official-update", updateChannel] as const;
  const officialUpdateQuery = useQuery({
    queryKey: updateKey,
    enabled: !restoreHold,
    staleTime: 5 * 60_000,
    queryFn: ({ signal }) =>
      result(api.checkOfficialUpdate({ query: { channel: updateChannel, refresh: false }, signal })),
  });

  useEffect(() => {
    if (!trackedJobId) return;
    const controller = new AbortController();
    const { signal } = controller;
    let failures = 0;
    let timer: number;

    async function poll(id: string) {
      try {
        const job = await getMaintenanceJob(id, signal).catch(async (error: unknown) => {
          if (!(error instanceof ApiError) || error.status !== 404) throw error;
          const state = await getMaintenanceState(signal);
          signal.throwIfAborted();
          queryClient.setQueryData(maintenanceKey, state);
          return [state.active, state.latest].find((item) => item?.id === id);
        });
        if (signal.aborted) return;
        failures = 0;
        if (!job) {
          setTrackedJobId(null);
          setTrackedJob(null);
          setUnknownJob(id);
          releaseRestore(id);
          void invalidateMaintenanceData(false);
          return;
        }
        setTrackedJob(job);
        setUnknownJob(null);
        if (job.status === "SUCCEEDED" || job.status === "FAILED") {
          setTrackedJobId(null);
          const label = MAINTENANCE_KIND_LABEL[job.kind] ?? job.kind;
          notifyJobResult(job, `${label}已完成`, `${label}失败`);
          if (!needsIntervention(job)) {
            releaseRestore(id);
            void invalidateMaintenanceData();
          }
          return;
        }
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) {
          setTrackedJobId(null);
          setTrackedJob((last) => needsIntervention(last) ? last : null);
          void queryClient.invalidateQueries({ queryKey: maintenanceKey });
          return;
        }
        if (++failures >= 3) setUnknownJob(id);
      }
      timer = window.setTimeout(() => void poll(id), Math.min(15_000, 1000 * 2 ** failures));
    }

    void poll(trackedJobId);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [trackedJobId]);

  const snapshot = maintenanceQuery.data;
  const serverJob = snapshot?.active ?? snapshot?.latest ?? null;
  useEffect(() => {
    // Only a successful observation can end another tab's maintenance.
    if (!snapshot) return;
    const previous = prevServerActiveRef.current;
    prevServerActiveRef.current = snapshot.active?.id;
    if (serverJob?.kind === "RESTORE" && (snapshot.active || needsIntervention(serverJob))) {
      if (trackedJob && snapshot.active?.id === trackedJob.id && !isInFlightJob(trackedJob)) return;
      if (!getRestoreSessionHold()) setRestoreSessionHold(serverJob.id);
      if (needsIntervention(serverJob)) setTrackedJob(serverJob);
      return;
    }
    if (previous && previous !== snapshot.active?.id && previous !== trackedJobId && previous !== trackedJob?.id) {
      releaseRestore(previous);
      void invalidateMaintenanceData(false);
    }
  }, [snapshot]);

  // An earlier list response can still describe an active job after its receipt arrived.
  const activeJob = trackedJob && (
    needsIntervention(trackedJob) || isInFlightJob(trackedJob) || trackedJob.id === serverJob?.id
  ) ? trackedJob : serverJob ?? trackedJob;
  const requiresRelogin = maintenanceJobRequiresLogin(activeJob);
  const maintenanceActionBusy = jobBusy || isInFlightJob(activeJob) || needsIntervention(activeJob);
  const showBackupActions = !demoReadOnly && (!restoreHold || (
    isInFlightJob(activeJob) && activeJob?.id === restoreHold && trackedJobId !== restoreHold
  ));
  const maintenanceUnauthorizedHold =
    restoreHold !== null &&
    maintenanceQuery.error instanceof ApiError &&
    maintenanceQuery.error.status === 401;

  const submitMaintenance = async (kind: MaintenanceKind) => {
    setJobBusy(true);
    try {
      let body: MaintenanceRequest;
      if (kind === "BACKUP") {
        body = { operation_id: getOpKey({ kind }), kind };
      } else {
        const file = kind === "RESTORE" ? restoreTarget : deleteBackupTarget;
        if (!file?.sha256 || (kind === "RESTORE" && restoreUnavailable(file))) return;
        const { name, sha256 } = file;
        body = { operation_id: getOpKey({ kind, name, sha256 }), kind, name, expected_sha256: sha256 };
      }
      const { data: job } = await result(api.startMaintenanceJob({ body, signal: new AbortController().signal }));
      getOpKey.reset();
      setTrackedJob(job);
      setUnknownJob(null);
      if (kind === "RESTORE") {
        setRestoreSessionHold(job.id);
        setRestoreTarget(null);
      } else if (kind === "BACKUP") {
        setBackupConfirmOpen(false);
      } else {
        setDeleteBackupTarget(null);
      }

      // A restore can invalidate the current session even if submission returns a terminal job.
      if (kind === "RESTORE" || isInFlightJob(job)) {
        setTrackedJobId(job.id);
        toast.add({ title: SUBMIT_MESSAGES[kind].queued, type: "info" });
      } else {
        setTrackedJobId(null);
        const { success, failure } = SUBMIT_MESSAGES[kind];
        notifyJobResult(job, success, failure);
        await invalidateMaintenanceData();
      }
    } catch (err) {
      toastError(SUBMIT_MESSAGES[kind].error, err);
    } finally {
      setJobBusy(false);
    }
  };

  const handleDownloadBackup = async (file: BackupFile) => {
    if (!file.sha256) {
      toast.add({ title: "备份缺少校验信息，无法下载", type: "warning" });
      return;
    }
    setDownloadingBackup(file.name);
    try {
      const controller = new AbortController();
      const blob = await downloadManagedBackupFile(file.name, file.sha256, controller.signal);
      triggerBlobDownload(blob, file.name);
      toast.add({ title: "备份下载已开始", type: "success" });
    } catch (err) {
      toastError("下载失败", err);
    } finally {
      setDownloadingBackup(null);
    }
  };

  const handleRefreshAll = async () => {
    setRefreshingStatus(true);
    try {
      const tasks: Promise<unknown>[] = [
        queryClient.refetchQueries({ queryKey: statusKey }),
        queryClient.refetchQueries({ queryKey: maintenanceKey }),
        queryClient.refetchQueries({ queryKey: backupFilesKey }),
      ];
      if (!restoreHold && official?.status !== "disabled") {
        // The result and any error must outlive this page and stay scoped to this channel.
        tasks.push(queryClient.fetchQuery({
          queryKey: updateKey,
          staleTime: 0,
          retry: false,
          queryFn: () => result(api.checkOfficialUpdate({ query: { channel: updateChannel, refresh: true } })),
        }));
      }
      await Promise.allSettled(tasks);
    } finally {
      setRefreshingStatus(false);
    }
  };

  const official = officialUpdateQuery.data?.data;

  const serviceRows = useMemo(() => {
    if (!status) return [];
    const ledgerMeta = healthMeta(status.ledger.state);
    const reconMeta = healthMeta(status.reconciliation.state);
    const webhookMeta = healthMeta(status.webhook.state);
    const waitingFirstBackup = getSystemHealthBadges(status).waitingFirstBackup;
    const dbBackupOk =
      status.database.ok &&
      (status.backup.status === "healthy" ||
        status.backup.status === "disabled" ||
        waitingFirstBackup);
    const dbMeta = !status.database.ok
      ? { label: "数据库异常", tone: "danger" as const }
      : status.backup.status === "healthy" || status.backup.status === "disabled"
        ? { label: "正常", tone: "success" as const }
        : waitingFirstBackup
          ? { label: "待首次备份", tone: "muted" as const }
          : { label: "备份异常", tone: "warning" as const };

    const backupFlags: string[] = [];
    if (status.backup.status === "unavailable" || status.backup.last_error_stage === "state") {
      backupFlags.push("无法读取备份状态，请检查备份卷、状态文件和备份服务日志");
    }
    const source = status.backup.source_status;
    if (source && source !== "ready") backupFlags.push(BACKUP_SOURCE_ALERT[source]);
    if (status.backup.recovery_required) backupFlags.push("需要恢复检查");
    if (status.backup.clock_moved_backwards) backupFlags.push("检测到系统时钟回拨");
    if (status.backup.configuration_mismatch) backupFlags.push("备份配置与容器不一致");
    const backupErrorParts: string[] = [...backupFlags];
    if (status.backup.last_error_stage) {
      backupErrorParts.push(
        `失败阶段：${BACKUP_ERROR_STAGE_LABEL[status.backup.last_error_stage] ?? status.backup.last_error_stage}`,
      );
    }

    const ledgerConflicts = status.work_items?.ledger_conflicts ?? 0;
    const financialExceptions = status.work_items?.financial_exceptions ?? 0;

    return [
      {
        id: "ledger",
        name: "支付宝流水同步",
        icon: RefreshCwIcon,
        meta: ledgerMeta,
        ok: ledgerMeta.tone === "success",
        summaryItems: [
          `最近同步 ${formatRelativeAge(status.ledger.last_success_age_milliseconds)}`,
          ...(status.ledger.consecutive_failures > 0 ? [`连续失败 ${status.ledger.consecutive_failures} 次`] : []),
        ],
        link:
          ledgerConflicts > 0
            ? { to: "/work-items?type=LEDGER_CONFLICT", label: `待处理冲突 ${count(ledgerConflicts)}` }
            : { to: "/ledger", label: "查看流水" },
        error: status.ledger.diagnostics?.latest_failure
          ? `${SCAN_KIND_LABEL[status.ledger.diagnostics.latest_failure.scan_kind] ?? status.ledger.diagnostics.latest_failure.scan_kind} · ${status.ledger.diagnostics.latest_failure.reason}`
          : errorCodeText(status.ledger.last_error_code),
      },
      {
        id: "recon",
        name: "自动对账",
        icon: ScaleIcon,
        meta: reconMeta,
        ok: reconMeta.tone === "success",
        summaryItems: [
          `最近运行 ${formatRelativeAge(status.reconciliation.last_success_age_milliseconds)}`,
          `待付订单 ${count(status.reconciliation.unpaid_orders ?? 0)}`,
          ...(status.reconciliation.pending_orders > 0 ? [`待对账 ${count(status.reconciliation.pending_orders)}`] : []),
        ],
        link:
          financialExceptions > 0
            ? { to: "/work-items?type=FINANCIAL_EXCEPTION", label: `待处理异常 ${count(financialExceptions)}` }
            : { to: "/orders?tab=unpaid", label: "查看订单" },
        error: errorCodeText(status.reconciliation.last_error_code),
      },
      {
        id: "webhook",
        name: "回调通知",
        icon: SendIcon,
        meta: webhookMeta,
        ok: webhookMeta.tone === "success",
        summaryItems: [
          `待投递 ${count(status.webhook.pending_deliveries)}`,
          ...(status.webhook.consecutive_failures > 0 ? [`连续失败 ${status.webhook.consecutive_failures} 次`] : []),
        ],
        link:
          status.webhook.dead_letters > 0
            ? {
                to: "/notifications?status=DEAD_LETTER",
                label: `失败通知 ${count(status.webhook.dead_letters)}`,
              }
            : { to: "/notifications", label: "通知队列" },
        error: errorCodeText(status.webhook.last_error_code),
      },
      {
        id: "db",
        name: "数据库与自动备份",
        icon: DatabaseIcon,
        meta: dbMeta,
        ok: dbBackupOk && backupFlags.length === 0,
        summaryItems: [
          status.database.ok ? "数据库正常" : "数据库连接失败",
          ...(status.backup.last_success_at ? [`最近备份 ${dateTime(status.backup.last_success_at)}`] : []),
          ...(status.backup.content_verified_at ? [`内容核验 ${dateTime(status.backup.content_verified_at)}`] : []),
          ...(status.backup.status === "disabled"
            ? ["自动备份未启用"]
            : status.backup_policy
              ? [
                  `${backupIntervalLabel(status.backup_policy.interval_seconds)}`,
                  `保留 ${status.backup_policy.keep_count} 份`,
                ]
              : []),
          ...(status.backup.retained_count !== null
            ? [`现存 ${status.backup.retained_count} 份`]
            : []),
        ],
        link: { to: "/settings/backup", label: "备份策略" },
        error: backupErrorParts.length > 0 ? backupErrorParts.join(" · ") : null,
      },
    ];
  }, [status]);

  const failedAccountsCount = (status?.alipay_accounts ?? []).filter(
    (a) => a.enabled && a.configured && a.last_check && !a.last_check.ok,
  ).length;
  const openWorkItemsTotal = status?.work_items?.total ?? 0;
  const healthyCount = serviceRows.filter((s) => s.ok).length;
  const hasAttention = failedAccountsCount > 0 || openWorkItemsTotal > 0;

  const renderDownloadButton = (file: BackupFile, variant: "ghost" | "outline") => (
    <Button
      type="button"
      variant={variant}
      size="xs"
      disabled={!file.sha256 || downloadingBackup === file.name}
      onClick={() => void handleDownloadBackup(file)}
    >
      {downloadingBackup === file.name ? (
        <Spinner data-icon="inline-start" aria-hidden="true" />
      ) : (
        <DownloadIcon data-icon="inline-start" aria-hidden="true" />
      )}
      下载
    </Button>
  );

  const backupCols = useMemo<ColumnDef<BackupFile>[]>(
    () => [
      {
        id: "created_at",
        header: "备份时间（北京时间）",
        className: "w-[182px]",
        cell: (f) => (
          <span className="text-sm font-medium tabular-nums">{preciseDateTime(f.created_at)}</span>
        ),
      },
      {
        id: "name",
        header: "备份文件",
        cell: (f) => {
          const unavailableReason = restoreUnavailable(f);
          return (
            <div className="flex w-0 min-w-full flex-col gap-1">
              <span className="flex min-w-0 items-center gap-2">
                {f.safety_backup && <Badge variant="secondary" className="h-5 shrink-0 text-xs">安全快照</Badge>}
                <CopyText subtle value={f.name} label="备份文件名" className="text-xs text-muted-foreground" />
              </span>
              {unavailableReason && (
                <span className="text-xs whitespace-normal text-warning-foreground">{unavailableReason}</span>
              )}
            </div>
          );
        },
      },
      {
        id: "size",
        header: "大小",
        align: "right",
        className: "w-[96px]",
        cell: (f) => (
          <span className="text-xs text-muted-foreground tabular-nums">
            {formatBytes(f.size_bytes)}
          </span>
        ),
      },
      {
        id: "actions",
        header: "",
        align: "right",
        className: "w-[120px]",
        cell: (f) => (
          <div className="flex items-center justify-end gap-1">
            {renderDownloadButton(f, "ghost")}
            {Boolean(f.sha256) && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`更多操作：${f.name}`}
                    />
                  }
                >
                  <MoreHorizontalIcon aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-44">
                  <DropdownMenuGroup>
                    <DropdownMenuItem
                      onClick={() => {
                        if (!f.sha256) return;
                        if (!navigator.clipboard) {
                          toast.add({ title: "当前浏览器不支持剪贴板复制", type: "warning" });
                          return;
                        }
                        void navigator.clipboard
                          .writeText(f.sha256)
                          .then(() =>
                            toast.add({ title: "已复制 SHA-256 校验值", type: "success" }),
                          )
                          .catch(() => toast.add({ title: "复制失败", type: "warning" }));
                      }}
                    >
                      <CopyIcon aria-hidden="true" />
                      复制 SHA-256
                    </DropdownMenuItem>
                    {showBackupActions && (
                      <DropdownMenuItem
                        disabled={maintenanceActionBusy || Boolean(restoreUnavailable(f))}
                        onClick={() => setRestoreTarget(f)}
                      >
                        <RotateCcwIcon aria-hidden="true" />
                        恢复此备份
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuGroup>
                  {showBackupActions && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuGroup>
                        <DropdownMenuItem
                          variant="destructive"
                          disabled={maintenanceActionBusy}
                          onClick={() => setDeleteBackupTarget(f)}
                        >
                          <Trash2Icon aria-hidden="true" />
                          删除备份
                        </DropdownMenuItem>
                      </DropdownMenuGroup>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        ),
      },
    ],
    [downloadingBackup, showBackupActions, maintenanceActionBusy],
  );

  const backupItems = backupsQuery.data?.data.items ?? [];
  const backupTotalBytes = useMemo(
    () => backupItems.reduce((sum, f) => sum + (f.size_bytes ?? 0), 0),
    [backupItems],
  );
  const criticalBackupMessages = status
    ? [
        status.backup.recovery_required && "请检查数据库恢复结果。",
        status.backup.clock_moved_backwards && "服务器时间曾回拨，请检查时间同步。",
        status.backup.configuration_mismatch && "备份服务与主服务的配置不一致。",
      ].filter((msg): msg is string => Boolean(msg))
    : [];

  if (activeJob?.stage === "recovery_required") {
    return (
      <PageShell width="xl">
        <Alert variant="destructive">
          <AlertTriangleIcon aria-hidden="true" />
          <AlertTitle>维护失败，服务未恢复</AlertTitle>
          <AlertDescription className="wrap-anywhere">
            <p>{activeJob.error ?? activeJob.message}</p>
            <p>任务编号 {activeJob.id}</p>
            {activeJob.result?.safety_backup_name && <p>已保留安全备份 {activeJob.result.safety_backup_name}</p>}
            <p>请检查应用日志和磁盘状态，排除故障后重启 PerPay。核对订单和通知后再恢复接单，请勿重复提交恢复。</p>
          </AlertDescription>
        </Alert>
      </PageShell>
    );
  }

  return (
    <PageShell width="xl">
      {/* Compact health hero summary strip */}
      {status && (
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2 rounded-lg border bg-card px-4 py-3 shadow-xs sm:items-center sm:px-5">
          <div className="flex min-w-0 flex-col items-start gap-1.5 text-xs sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-4">
            <StatusPill
              label={
                !status.database.ok
                  ? "数据库异常"
                  : !status.configured
                    ? "等待配置收款账号"
                    : healthyCount < serviceRows.length
                      ? `${healthyCount}/${serviceRows.length} 项服务正常`
                      : failedAccountsCount > 0
                        ? `收款账号连接异常 (${failedAccountsCount})`
                        : openWorkItemsTotal > 0
                          ? `服务正常 · ${count(openWorkItemsTotal)} 项待处理`
                          : `${healthyCount}/${serviceRows.length} 项服务正常`
              }
              tone={
                !status.database.ok || failedAccountsCount > 0
                  ? "danger"
                  : !status.configured
                    ? "muted"
                    : healthyCount === serviceRows.length && !hasAttention
                      ? "success"
                      : "warning"
              }
              size="xs"
              className="h-auto min-h-5 max-w-full leading-snug whitespace-normal"
            />
            <span className="max-w-full text-muted-foreground wrap-anywhere tabular-nums">
              实例 <span className="font-mono">{shortId(status.instance_id)}</span>
            </span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={refreshingStatus || officialUpdateQuery.isFetching}
            className="ml-auto shrink-0 text-muted-foreground hover:text-foreground"
            onClick={() => void handleRefreshAll()}
          >
            <RefreshCwIcon
              data-icon="inline-start"
              aria-hidden="true"
              className={refreshingStatus ? "animate-spin" : undefined}
            />
            刷新
          </Button>
        </div>
      )}

      {criticalBackupMessages.length > 0 && (
        <Alert variant="destructive">
          <AlertTriangleIcon aria-hidden="true" />
          <AlertTitle>检测到关键备份告警</AlertTitle>
          <AlertDescription>{criticalBackupMessages.join(" ")}</AlertDescription>
        </Alert>
      )}
      {unknownJob && (
        <Alert variant="destructive">
          <AlertTitle>上次维护结果未知</AlertTitle>
          <AlertDescription className="wrap-anywhere">
            暂时无法确认任务 {unknownJob} 的结果。请核对最新备份、系统状态和服务日志，避免重复操作。
          </AlertDescription>
        </Alert>
      )}
      {maintenanceUnauthorizedHold && !requiresRelogin && (
        <Alert variant="destructive">
          <AlertTriangleIcon aria-hidden="true" />
          <AlertTitle>登录已失效，恢复结果待核对</AlertTitle>
          <AlertDescription>
            请重新登录后查看恢复结果，勿重复提交。
          </AlertDescription>
          <AlertAction>
            <Button
              type="button"
              size="xs"
              onClick={() => relogin("登录会话已失效，请重新登录并核对恢复结果。")}
            >
              重新登录
            </Button>
          </AlertAction>
        </Alert>
      )}
      {maintenanceQuery.error && !maintenanceUnauthorizedHold && (
        <ErrorState
          title="无法获取维护任务状态"
          error={maintenanceQuery.error}
          onRetry={() => void maintenanceQuery.refetch()}
        />
      )}
      {activeJob &&
        (isInFlightJob(activeJob) ||
          activeJob.status === "FAILED" ||
          requiresRelogin) && (
        <Alert variant={activeJob.status === "FAILED" ? "destructive" : "default"}>
          <AlertTitle className="flex items-center gap-2">
            <span>{MAINTENANCE_KIND_LABEL[activeJob.kind] ?? activeJob.kind}</span>
            <StatusPill
              spec={
                MAINTENANCE_STATUS_META[activeJob.status] ?? {
                  label: activeJob.status,
                  tone: "muted",
                }
              }
              size="xs"
            />
          </AlertTitle>
          <AlertDescription className="wrap-anywhere">
            {activeJob.error ?? activeJob.message}
            {activeJob.result?.safety_backup_name &&
              ` · 已保留安全备份：${activeJob.result.safety_backup_name}`}
          </AlertDescription>
          {requiresRelogin && (
            <AlertAction>
              <Button
                type="button"
                size="xs"
                onClick={() =>
                  relogin(
                    activeJob.status === "SUCCEEDED"
                      ? "数据库恢复已完成，请重新登录。"
                      : "数据库恢复失败，请重新登录并核对数据。",
                  )
                }
              >
                重新登录
              </Button>
            </AlertAction>
          )}
        </Alert>
      )}

      <div className="grid grid-cols-1 items-start gap-6 @5xl/main:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] @5xl/main:grid-rows-[auto_1fr]">
        <SectionBlock title="后台服务状态">
          {!status && statusError ? (
            <ErrorState error={statusError} onRetry={refetchStatus} />
          ) : !status ? (
            <Skeleton className="h-60 w-full rounded-lg" />
          ) : (
            <div className="divide-y divide-border/70 overflow-hidden rounded-lg border bg-card">
              {serviceRows.map((svc) => {
                const Icon = svc.icon;
                return (
                  <div
                    key={svc.id}
                    className="flex flex-col gap-2 px-4 py-3.5 sm:px-5"
                  >
                    <div className="@container/service flex flex-wrap items-start justify-between gap-x-3 gap-y-2 sm:items-center">
                      <div className="flex min-w-0 flex-1 items-start gap-3 @max-[15rem]/service:basis-full">
                        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/70 text-muted-foreground @max-[15rem]/service:hidden">
                          <Icon className="size-4" aria-hidden="true" />
                        </span>
                        <div className="flex min-w-0 flex-col gap-1">
                          <span className="text-sm font-medium text-foreground">{svc.name}</span>
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted-foreground tabular-nums sm:gap-x-1.5">
                            {svc.summaryItems.map((part, partIdx) => (
                              <span
                                key={`${svc.id}-p-${partIdx}`}
                                className="inline-flex max-w-full items-center gap-1.5"
                              >
                                {partIdx > 0 && (
                                  <span aria-hidden="true" className="hidden text-muted-foreground/50 sm:inline">
                                    ·
                                  </span>
                                )}
                                <span>{part}</span>
                              </span>
                            ))}
                            {svc.link && (
                              <span className="hidden items-center gap-1.5 sm:inline-flex">
                                <span
                                  aria-hidden="true"
                                  className="size-0.5 shrink-0 rounded-full bg-muted-foreground/60"
                                />
                                <Link
                                  to={svc.link.to}
                                  className="whitespace-nowrap text-foreground/80 underline-offset-4 hover:text-foreground hover:underline"
                                >
                                  {svc.link.label}
                                </Link>
                              </span>
                            )}
                          </div>
                          {svc.link && (
                            <div className="pt-0.5 sm:hidden">
                              <Link
                                to={svc.link.to}
                                className="inline-flex items-center gap-0.5 text-xs font-medium text-foreground/85 underline decoration-border underline-offset-4 hover:text-foreground hover:decoration-foreground/50"
                              >
                                {svc.link.label}
                              </Link>
                            </div>
                          )}
                        </div>
                      </div>
                      <StatusPill spec={svc.meta} size="xs" className="shrink-0" />
                    </div>
                    {svc.error && (
                      <p
                        className={cn(
                          "rounded-md px-2.5 py-1.5 text-xs wrap-anywhere sm:ml-11",
                          svc.meta.tone === "warning"
                            ? "bg-warning/45 text-warning-foreground"
                            : "bg-danger/45 text-danger-foreground",
                        )}
                      >
                        {svc.error}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </SectionBlock>

        <SectionBlock title="版本与更新" className="@5xl/main:row-span-2">
          <div className="flex flex-col gap-3.5 rounded-lg border bg-card p-4 sm:p-5">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-xs text-muted-foreground">当前版本</span>
              <span className="font-mono text-lg font-semibold tracking-tight text-foreground wrap-anywhere tabular-nums">
                {official?.current_version ?? status?.version ?? "—"}
              </span>
            </div>

            {officialUpdateQuery.error && (
              <p role="alert" className="wrap-anywhere text-xs text-destructive">
                刷新版本信息失败。{officialUpdateQuery.error.message}{official && " 下方是上次检查结果。"}
              </p>
            )}
            {officialUpdateQuery.isPending ? (
              <p role="status" className="text-xs text-muted-foreground">正在检查{updateChannel === "stable" ? "正式版" : "预发布版"}…</p>
            ) : official?.status === "disabled" ? (
              <p className="rounded-lg bg-muted/45 px-3 py-2 text-xs text-muted-foreground">
                {OFFICIAL_UPDATE_DISABLED_LABEL[official.reason] ?? official.reason}
              </p>
            ) : official ? (
              <OfficialRelease
                key={updateChannel}
                release={official}
                canUpgrade={!restoreHold && !refreshingStatus && !officialUpdateQuery.isFetching && !officialUpdateQuery.isError}
              />
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3 text-xs text-muted-foreground">
              <span>更新通道</span>
              <ToggleGroup
                value={[updateChannel]}
                onValueChange={(vals) => {
                  const next = vals[0];
                  if (next === "stable" || next === "prerelease") setUpdateChannel(next);
                }}
                variant="outline"
                size="sm"
                spacing={0}
                aria-label="切换更新通道"
              >
                <ToggleGroupItem value="stable" className="h-6 px-2 text-[11px]">
                  稳定版
                </ToggleGroupItem>
                <ToggleGroupItem value="prerelease" className="h-6 px-2 text-[11px]">
                  预览版
                </ToggleGroupItem>
              </ToggleGroup>
            </div>
          </div>
        </SectionBlock>

        <SectionBlock
          title={backupsQuery.data ? `备份文件 · ${count(backupItems.length)}` : "备份文件"}
          action={
            showBackupActions ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={maintenanceActionBusy}
                onClick={() => setBackupConfirmOpen(true)}
              >
                {maintenanceActionBusy ? (
                  <Spinner data-icon="inline-start" aria-hidden="true" />
                ) : (
                  <DatabaseBackupIcon data-icon="inline-start" aria-hidden="true" />
                )}
                立即备份
              </Button>
            ) : undefined
          }
        >
          {backupsQuery.error && (
            <ErrorState error={backupsQuery.error} onRetry={() => void backupsQuery.refetch()} />
          )}
          {(!backupsQuery.error || backupItems.length > 0) && (
            <DataTable
              tableLabel="备份文件列表"
              rows={backupItems}
              columns={backupCols}
              getRowId={(f) => f.name}
              loading={backupsQuery.isPending && !restoreHold}
              footerSummary={
                backupItems.length > 0 ? (
                  <span className="tabular-nums">共占用 {formatBytes(backupTotalBytes)}</span>
                ) : undefined
              }
              emptyTitle={demoReadOnly ? "演示环境暂无备份" : "暂无备份文件"}
              emptyDescription={showBackupActions ? "点击「立即备份」创建第一份备份。" :
                restoreHold ? "恢复完成后可查看和创建备份。" : undefined}
              renderMobileCard={(f) => {
                const unavailableReason = restoreUnavailable(f);
                return (
                  <div className="flex flex-col gap-1.5 text-xs text-muted-foreground tabular-nums">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                      <span className="font-medium text-foreground" title="北京时间">{preciseDateTime(f.created_at)}</span>
                      <span>{formatBytes(f.size_bytes)}</span>
                    </div>
                    <Disclosure
                      label="文件信息"
                      hint={f.safety_backup && <Badge variant="secondary" className="h-5 text-xs">安全快照</Badge>}
                    >
                      <div className="flex flex-col items-start gap-2">
                        <span>文件名</span>
                        <CopyText value={f.name} label="复制备份文件名" wrap />
                        {f.sha256 && (
                          <>
                            <span>SHA-256</span>
                            <CopyText value={f.sha256} label="复制 SHA-256" wrap />
                          </>
                        )}
                      </div>
                    </Disclosure>
                    {unavailableReason && <span className="text-warning-foreground">{unavailableReason}</span>}
                  </div>
                );
              }}
              renderMobileActions={(f) => (
                <div className="flex flex-wrap items-center gap-1.5 px-3 pb-3">
                  {renderDownloadButton(f, "outline")}
                  {showBackupActions && (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={Boolean(restoreUnavailable(f)) || maintenanceActionBusy}
                        onClick={() => setRestoreTarget(f)}
                      >
                        <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
                        恢复
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="ml-auto text-danger-foreground hover:bg-danger/50 hover:text-danger-foreground"
                        disabled={!f.sha256 || maintenanceActionBusy}
                        onClick={() => setDeleteBackupTarget(f)}
                      >
                        <Trash2Icon data-icon="inline-start" aria-hidden="true" />
                        删除
                      </Button>
                    </>
                  )}
                </div>
              )}
            />
          )}
        </SectionBlock>
      </div>

      <ConfirmDialog
        open={backupConfirmOpen}
        onOpenChange={(o) => !o && !jobBusy && setBackupConfirmOpen(false)}
        title="立即创建数据库备份"
        description="备份期间服务照常运行。完成后可在备份列表下载。"
        confirmLabel="开始备份"
        pending={jobBusy}
        onConfirm={() => submitMaintenance("BACKUP")}
      />

      <ConfirmDialog
        open={restoreTarget !== null}
        onOpenChange={(o) => !o && setRestoreTarget(null)}
        title="恢复数据库备份"
        description={`整库将回到北京时间 ${restoreTarget ? preciseDateTime(restoreTarget.created_at) : ""}。此后新增或修改的订单、流水、配置和通知状态都将回退。支付宝实际收款和商户已发货的商品不会撤回。`}
        confirmLabel="确认回退整库"
        destructive
        pending={jobBusy}
        onConfirm={() => submitMaintenance("RESTORE")}
      >
        <p className="wrap-anywhere font-mono text-xs">{restoreTarget?.name}</p>
        <p className="text-sm leading-relaxed">
          请先暂停接单并保留最新账单。在线预检通过后，系统将暂停服务并保存安全快照。恢复后请重新登录，核对期间的收款、发货和待发通知。
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={deleteBackupTarget !== null}
        onOpenChange={(o) => !o && setDeleteBackupTarget(null)}
        title="删除备份文件"
        description={`确认永久删除 ${deleteBackupTarget?.name ?? ""}？`}
        confirmLabel="确认删除"
        destructive
        pending={jobBusy}
        onConfirm={() => submitMaintenance("DELETE_BACKUP")}
      />
    </PageShell>
  );
}
