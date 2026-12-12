import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getSystemHealthBadges } from "@/lib/system-health";
import { Link, useNavigate } from "react-router";
import {
  AlertTriangleIcon,
  ArrowUpCircleIcon,
  CheckCircle2Icon,
  CopyIcon,
  DatabaseBackupIcon,
  DatabaseIcon,
  DownloadIcon,
  ExternalLinkIcon,
  MoreHorizontalIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ScaleIcon,
  SendIcon,
  Trash2Icon,
} from "lucide-react";
import {
  ApiError,
  api,
  queryClient,
  result,
  setRestoreSessionHold,
} from "@/api/client";
import {
  downloadManagedBackupFile,
  getMaintenanceJob,
  getMaintenanceState,
  listManagedBackupFiles,
  maintenanceJobRequiresLogin,
  maintenanceKey,
  startMaintenance,
  type MaintenanceJob,
  type MaintenanceState,
  type ManagedBackupFile,
} from "@/api/maintenance";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyText } from "@/components/copy-text";
import { DataTable, type ColumnDef } from "@/components/data-table";
import { SectionBlock } from "@/components/detail-layout";
import { Disclosure } from "@/components/disclosure";
import { ErrorState } from "@/components/error-state";
import { PageShell } from "@/components/page-header";
import { StatusPill } from "@/components/status-badge";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/ui/code-block";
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
import { backupIntervalLabel, compactDateTime, count, dateTime, preciseDateTime, shortId } from "@/lib/format";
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
import { isReleaseVersion } from "../../../src/shared/release-version";
import upgradeScript from "@/lib/compose-upgrade.sh?raw";

function buildUpgradeCommand(version: string): string {
  if (!isReleaseVersion(version)) {
    throw new RangeError("目标版本号格式无效");
  }
  return upgradeScript.replace("__PERPAY_VERSION__", version).trim();
}

function restoreUnavailable(file: ManagedBackupFile): string | null {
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
  const { demoReadOnly, restoreHold, forceSignedOut } = useAuth();
  const { status, statusError, refetchStatus } = useWorkspace();
  const getOpKey = useOperationKey();

  const [trackedJobId, setTrackedJobId] = useState<string | null>(restoreHold);
  const [unknownJob, setUnknownJob] = useState<string | null>(null);
  const [updateFailure, setUpdateFailure] = useState<{channel: string; message: string} | null>(null);
  const [trackedJob, setTrackedJob] = useState<MaintenanceJob | null>(null);
  const prevServerActiveRef = useRef<MaintenanceJob | null>(null);
  const [jobBusy, setJobBusy] = useState(false);
  const [downloadingBackup, setDownloadingBackup] = useState<string | null>(null);
  const [backupConfirmOpen, setBackupConfirmOpen] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<ManagedBackupFile | null>(null);
  const [deleteBackupTarget, setDeleteBackupTarget] = useState<ManagedBackupFile | null>(null);

  const [updateChannel, setUpdateChannel] = useState<"stable" | "prerelease">("stable");
  const [refreshingStatus, setRefreshingStatus] = useState(false);

  const maintenanceQuery = useQuery<MaintenanceState>({
    queryKey: maintenanceKey,
    refetchInterval: (q) => (q.state.data?.active ? 1500 : false),
    queryFn: ({ signal }) => getMaintenanceState(signal),
  });

  const backupsQuery = useQuery({
    queryKey: ["backup-files"],
    enabled: !restoreHold,
    queryFn: ({ signal }) => listManagedBackupFiles(signal),
  });

  const officialUpdateQuery = useQuery({
    queryKey: ["official-update", updateChannel],
    enabled: !restoreHold,
    staleTime: 5 * 60_000,
    queryFn: ({ signal }) =>
      result(api.checkOfficialUpdate({ query: { channel: updateChannel, refresh: false }, signal })),
  });

  useEffect(() => {
    if (!trackedJobId) return;
    let alive = true;
    let failures = 0;
    let timer: number;
    let activeController: AbortController | null = null;
    const poll = async () => {
      if (!alive) return;
      activeController = new AbortController();
      try {
        const signal = activeController.signal;
        const job = await getMaintenanceJob(trackedJobId, signal).catch(async (error: unknown) => {
          if (!(error instanceof ApiError) || error.status !== 404) throw error;
          const snapshot = await getMaintenanceState(signal);
          if (!alive) return null;
          queryClient.setQueryData(maintenanceKey, snapshot);
          return [snapshot.active, snapshot.latest].find((item) => item?.id === trackedJobId) ?? null;
        });
        if (!alive) return;
        failures = 0;
        if (!job) {
          setTrackedJobId(null);
          setTrackedJob(null);
          setUnknownJob(trackedJobId);
          setRestoreSessionHold(null);
          void queryClient.invalidateQueries({ queryKey: ["backup-files"] });
          void queryClient.invalidateQueries({ queryKey: statusKey });
          return;
        }
        setUnknownJob(null);
        setTrackedJob(job);
        if (job.status === "SUCCEEDED" || job.status === "FAILED") {
          setTrackedJobId(null);
          const kindLabel = MAINTENANCE_KIND_LABEL[job.kind] ?? job.kind;
          toast.add({
            title:
              job.status === "SUCCEEDED" ? `${kindLabel}已完成` : `${kindLabel}失败`,
            description: job.status === "FAILED" ? (job.error ?? job.message) : job.message,
            type: job.status === "SUCCEEDED" ? "success" : "error",
          });
          if (!maintenanceJobRequiresLogin(job)) {
            setRestoreSessionHold(null);
            await Promise.all([
              queryClient.invalidateQueries({ queryKey: maintenanceKey }),
              queryClient.invalidateQueries({ queryKey: ["backup-files"] }),
              queryClient.invalidateQueries({ queryKey: statusKey }),
            ]);
          }
          return;
        }
      } catch (error) {
        if (!alive) return;
        if (error instanceof ApiError && error.status === 401) {
          setTrackedJobId(null);
          setTrackedJob(null);
          void queryClient.invalidateQueries({ queryKey: maintenanceKey });
          return;
        }
        failures++;
        if (failures >= 3) setUnknownJob(trackedJobId);
      }
      if (alive) timer = window.setTimeout(() => void poll(), Math.min(15_000, 1000 * 2 ** failures));
    };
    void poll();
    return () => {
      alive = false;
      activeController?.abort();
      window.clearTimeout(timer);
    };
  }, [trackedJobId]);

  const serverActiveJob = maintenanceQuery.data?.active ?? null;
  const serverLatestJob = maintenanceQuery.data?.latest ?? null;

  // When a pre-existing server maintenance job finishes (e.g. opened page mid-run), refresh caches.
  useEffect(() => {
    const prev = prevServerActiveRef.current;
    prevServerActiveRef.current = serverActiveJob;
    if (!prev || serverActiveJob?.id === prev.id) return;
    if (trackedJobId === prev.id) return;
    if (serverLatestJob && maintenanceJobRequiresLogin(serverLatestJob)) return;
    setRestoreSessionHold(null);
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: ["backup-files"] }),
      queryClient.invalidateQueries({ queryKey: statusKey }),
    ]);
  }, [serverActiveJob, serverLatestJob, trackedJobId]);

  const isInFlightJob = (job: MaintenanceJob | null | undefined): boolean =>
    job?.status === "QUEUED" || job?.status === "RUNNING";

  const activeJob =
    (isInFlightJob(trackedJob) ? trackedJob : null) ??
    serverActiveJob ??
    (trackedJob &&
    (!serverLatestJob ||
      serverLatestJob.id === trackedJob.id ||
      maintenanceJobRequiresLogin(trackedJob))
      ? trackedJob
      : serverLatestJob) ??
    null;
  const maintenanceRunning = isInFlightJob(activeJob);
  const maintenanceActionBusy = jobBusy || maintenanceRunning || activeJob?.stage === "recovery_required";
  const requiresRelogin = maintenanceJobRequiresLogin(activeJob);
  const maintenanceUnauthorizedHold =
    restoreHold !== null &&
    maintenanceQuery.error instanceof ApiError &&
    maintenanceQuery.error.status === 401;

  const handleStartBackup = async () => {
    setJobBusy(true);
    try {
      const controller = new AbortController();
      const opId = getOpKey({ kind: "BACKUP" });
      const job = await startMaintenance({ operation_id: opId, kind: "BACKUP" }, controller.signal);
      getOpKey.reset();
      setBackupConfirmOpen(false);
      setTrackedJob(job);
      if (isInFlightJob(job)) {
        setTrackedJobId(job.id);
        toast.add({ title: "已启动即时备份任务", type: "info" });
      } else {
        setTrackedJobId(null);
        toast.add({
          title: job.status === "SUCCEEDED" ? "即时备份已完成" : "即时备份失败",
          description: job.status === "FAILED" ? (job.error ?? job.message) : job.message,
          type: job.status === "SUCCEEDED" ? "success" : "error",
        });
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: maintenanceKey }),
          queryClient.invalidateQueries({ queryKey: ["backup-files"] }),
          queryClient.invalidateQueries({ queryKey: statusKey }),
        ]);
      }
    } catch (err) {
      toast.add({
        title: "启动备份失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setJobBusy(false);
    }
  };

  const handleDownloadBackup = async (file: ManagedBackupFile) => {
    if (!file.sha256) {
      toast.add({ title: "该备份缺少校验指纹，暂不可下载", type: "warning" });
      return;
    }
    setDownloadingBackup(file.name);
    try {
      const controller = new AbortController();
      const blob = await downloadManagedBackupFile(file.name, file.sha256, controller.signal);
      triggerBlobDownload(blob, file.name);
      toast.add({ title: "备份下载已开始", type: "success" });
    } catch (err) {
      toast.add({
        title: "下载失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setDownloadingBackup(null);
    }
  };

  const handleConfirmRestore = async () => {
    if (!restoreTarget?.sha256 || restoreUnavailable(restoreTarget)) return;
    setJobBusy(true);
    try {
      const controller = new AbortController();
      const opId = getOpKey({
        kind: "RESTORE",
        name: restoreTarget.name,
        sha256: restoreTarget.sha256,
      });
      const job = await startMaintenance(
        {
          operation_id: opId,
          kind: "RESTORE",
          name: restoreTarget.name,
          expected_sha256: restoreTarget.sha256,
        },
        controller.signal,
      );
      getOpKey.reset();
      setRestoreSessionHold(opId);
      setTrackedJob(job);
      setTrackedJobId(job.id);
      setRestoreTarget(null);
      toast.add({ title: "数据库恢复任务已提交，已暂停其他写操作", type: "info" });
    } catch (err) {
      toast.add({
        title: "提交恢复失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setJobBusy(false);
    }
  };

  const handleConfirmDeleteBackup = async () => {
    if (!deleteBackupTarget?.sha256) return;
    setJobBusy(true);
    try {
      const controller = new AbortController();
      const opId = getOpKey({
        kind: "DELETE_BACKUP",
        name: deleteBackupTarget.name,
        sha256: deleteBackupTarget.sha256,
      });
      const job = await startMaintenance(
        {
          operation_id: opId,
          kind: "DELETE_BACKUP",
          name: deleteBackupTarget.name,
          expected_sha256: deleteBackupTarget.sha256,
        },
        controller.signal,
      );
      getOpKey.reset();
      setTrackedJob(job);
      setDeleteBackupTarget(null);
      if (isInFlightJob(job)) {
        setTrackedJobId(job.id);
        toast.add({ title: "已提交删除备份任务", type: "info" });
      } else {
        setTrackedJobId(null);
        toast.add({
          title: job.status === "SUCCEEDED" ? "删除备份已完成" : "删除备份失败",
          description: job.status === "FAILED" ? (job.error ?? job.message) : job.message,
          type: job.status === "SUCCEEDED" ? "success" : "error",
        });
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: maintenanceKey }),
          queryClient.invalidateQueries({ queryKey: ["backup-files"] }),
          queryClient.invalidateQueries({ queryKey: statusKey }),
        ]);
      }
    } catch (err) {
      toast.add({
        title: "删除失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setJobBusy(false);
    }
  };

  const handleRefreshAll = async () => {
    setRefreshingStatus(true);
    try {
      const tasks: Promise<unknown>[] = [
        queryClient.refetchQueries({ queryKey: statusKey }),
        queryClient.refetchQueries({ queryKey: maintenanceKey }),
        queryClient.refetchQueries({ queryKey: ["backup-files"] }),
      ];
      if (!restoreHold && official?.status !== "disabled") {
        setUpdateFailure(null);
        tasks.push(
          result(api.checkOfficialUpdate({ query: { channel: updateChannel, refresh: true } }))
            .then((res) => {
              queryClient.setQueryData(["official-update", updateChannel], res);
            })
            .catch((error: unknown) => {
              setUpdateFailure({ channel: updateChannel, message: error instanceof Error ? error.message : "请检查网络后重试。" });
            }),
        );
      }
      await Promise.all(tasks);
    } finally {
      setRefreshingStatus(false);
    }
  };

  const official = officialUpdateQuery.data?.data;

  const manualUpgradeCmd = useMemo(() => {
    if (!official || official.status === "disabled") return null;
    try {
      return buildUpgradeCommand(official.latest_version);
    } catch {
      return null;
    }
  }, [official]);

  const serviceRows = useMemo(() => {
    if (!status) return [];
    const ledgerMeta = HEALTH_STATE_META[status.ledger.state] ?? {
      label: status.ledger.state,
      tone: "muted" as const,
    };
    const reconMeta = HEALTH_STATE_META[status.reconciliation.state] ?? {
      label: status.reconciliation.state,
      tone: "muted" as const,
    };
    const webhookMeta = HEALTH_STATE_META[status.webhook.state] ?? {
      label: status.webhook.state,
      tone: "muted" as const,
    };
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
    if (source && source !== "ready") backupFlags.push({
      missing: "找不到源数据库，请检查数据卷挂载",
      empty: "源数据库为空，请检查数据卷",
      uninitialized: "等待创建管理员，尚未备份",
      unreadable: "无法读取源数据库或实例标识",
      uninitialized_backup: "最新快照创建于初始化前，等待首次有效备份",
      first_backup_overdue: "首次备份已超时，请检查备份服务",
    }[source]);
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
          `连续失败 ${status.ledger.consecutive_failures} 次`,
        ],
        link:
          ledgerConflicts > 0
            ? { to: "/work-items?type=LEDGER_CONFLICT", label: `待处理冲突 ${count(ledgerConflicts)}` }
            : { to: "/ledger", label: "查看流水" },
        error: status.ledger.diagnostics?.latest_failure
          ? `${SCAN_KIND_LABEL[status.ledger.diagnostics.latest_failure.scan_kind] ?? status.ledger.diagnostics.latest_failure.scan_kind} · ${status.ledger.diagnostics.latest_failure.reason}`
          : status.ledger.last_error_code
            ? `错误码：${status.ledger.last_error_code}`
            : null,
      },
      {
        id: "recon",
        name: "自动对账引擎",
        icon: ScaleIcon,
        meta: reconMeta,
        ok: reconMeta.tone === "success",
        summaryItems: [
          `最近运行 ${formatRelativeAge(status.reconciliation.last_success_age_milliseconds)}`,
          `待付订单 ${count(status.reconciliation.unpaid_orders ?? 0)}`,
          `对账任务 ${count(status.reconciliation.pending_orders)}`,
        ],
        link:
          financialExceptions > 0
            ? { to: "/work-items?type=FINANCIAL_EXCEPTION", label: `待处理异常 ${count(financialExceptions)}` }
            : { to: "/orders?tab=unpaid", label: "待付订单" },
        error: status.reconciliation.last_error_code
          ? `错误码：${status.reconciliation.last_error_code}`
          : null,
      },
      {
        id: "webhook",
        name: "回调通知队列",
        icon: SendIcon,
        meta: webhookMeta,
        ok: webhookMeta.tone === "success",
        summaryItems:
          status.webhook.dead_letters > 0
            ? [
                `待投递 ${count(status.webhook.pending_deliveries)}`,
                `连续错误 ${status.webhook.consecutive_failures} 次`,
              ]
            : [
                `待投递 ${count(status.webhook.pending_deliveries)}`,
                "失败通知 0",
                `连续错误 ${status.webhook.consecutive_failures} 次`,
              ],
        link:
          status.webhook.dead_letters > 0
            ? {
                to: "/notifications?status=DEAD_LETTER",
                label: `失败通知 ${count(status.webhook.dead_letters)}`,
              }
            : { to: "/notifications", label: "通知队列" },
        error: status.webhook.last_error_code
          ? `错误码：${status.webhook.last_error_code}`
          : null,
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

  const backupCols = useMemo<ColumnDef<ManagedBackupFile>[]>(
    () => [
      {
        id: "name",
        header: "备份文件",
        cell: (f) => (
          <div className="flex flex-col gap-1">
          <span className="inline-flex max-w-[300px] items-center gap-2 font-mono text-xs font-medium">
            <span className="truncate" title={f.name}>
              {f.name}
            </span>
            {f.safety_backup && (
              <Badge variant="secondary" className="h-5 shrink-0 text-[10.5px]">
                安全快照
              </Badge>
            )}
          </span>
          {restoreUnavailable(f) && <span className="text-xs text-warning-foreground">{restoreUnavailable(f)}</span>}
          </div>
        ),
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
        id: "created_at",
        header: "创建时间",
        align: "right",
        className: "w-[152px]",
        cell: (f) => (
          <span className="text-xs text-muted-foreground tabular-nums">
            {dateTime(f.created_at)}
          </span>
        ),
      },
      {
        id: "actions",
        header: "",
        align: "right",
        className: "w-[120px]",
        cell: (f) => {
          const canMutate = !demoReadOnly && !restoreHold;
          const hasMenu = Boolean(f.sha256);
          return (
            <div className="flex items-center justify-end gap-1">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={!f.sha256 || downloadingBackup === f.name}
                onClick={() => void handleDownloadBackup(f)}
              >
                {downloadingBackup === f.name ? (
                  <Spinner data-icon="inline-start" aria-hidden="true" />
                ) : (
                  <DownloadIcon data-icon="inline-start" aria-hidden="true" />
                )}
                下载
              </Button>
              {hasMenu && (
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
                      {canMutate && (
                        <DropdownMenuItem
                          disabled={maintenanceActionBusy || Boolean(restoreUnavailable(f))}
                          onClick={() => setRestoreTarget(f)}
                        >
                          <RotateCcwIcon aria-hidden="true" />
                          恢复此备份
                        </DropdownMenuItem>
                      )}
                    </DropdownMenuGroup>
                    {canMutate && (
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
          );
        },
      },
    ],
    [downloadingBackup, demoReadOnly, restoreHold, maintenanceActionBusy],
  );

  const backupItems = backupsQuery.data?.data.items ?? [];
  const backupTotalBytes = useMemo(
    () => backupItems.reduce((sum, f) => sum + (f.size_bytes ?? 0), 0),
    [backupItems],
  );
  const criticalBackupAlerts = Boolean(
    status &&
      (status.backup.recovery_required ||
        status.backup.clock_moved_backwards ||
        status.backup.configuration_mismatch),
  );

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
        <div className="flex items-start justify-between gap-3 rounded-lg border bg-card px-4 py-3 shadow-xs sm:items-center sm:px-5">
          <div className="flex min-w-0 flex-col items-start gap-1.5 text-xs sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-4">
            <StatusPill
              label={
                !status.database.ok
                  ? "数据库异常"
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
                  : healthyCount === serviceRows.length && !hasAttention
                    ? "success"
                    : "warning"
              }
              size="xs"
            />
            <span className="text-muted-foreground tabular-nums">
              实例 <span className="font-mono">{shortId(status.instance_id)}</span>
            </span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={refreshingStatus}
            className="shrink-0 text-muted-foreground hover:text-foreground"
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

      {criticalBackupAlerts && status && (
        <Alert variant="destructive">
          <AlertTriangleIcon aria-hidden="true" />
          <AlertTitle>检测到关键备份告警</AlertTitle>
          <AlertDescription>
            {[
              status.backup.recovery_required && "当前实例标记为需要执行恢复检查。",
              status.backup.clock_moved_backwards && "检测到宿主机系统时钟曾向后回拨，请核查 NTP 同步。",
              status.backup.configuration_mismatch && "备份伴生容器配置与主实例不一致。",
            ]
              .filter(Boolean)
              .join(" ")}
          </AlertDescription>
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
      {maintenanceUnauthorizedHold && (
        <Alert variant="destructive">
          <AlertTriangleIcon aria-hidden="true" />
          <AlertTitle>登录会话已失效，恢复结果待核对</AlertTitle>
          <AlertDescription>
            当前无法读取维护任务状态，请重新登录以继续操作。
          </AlertDescription>
          <AlertAction>
            <Button
              type="button"
              size="xs"
              onClick={() => {
                setRestoreSessionHold(null);
                forceSignedOut("登录会话已失效，请重新登录并核对恢复结果。");
                void navigate("/login", { replace: true });
              }}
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
        (activeJob.status === "QUEUED" ||
          activeJob.status === "RUNNING" ||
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
                onClick={() => {
                  setRestoreSessionHold(null);
                  forceSignedOut(activeJob.status === "SUCCEEDED" ? "数据库恢复已完成，请重新登录。" : "数据库恢复失败，请重新登录并核对数据。");
                  void navigate("/login", { replace: true });
                }}
              >
                重新登录
              </Button>
            </AlertAction>
          )}
        </Alert>
      )}

      {/* Equal-height 8:4 top split: icon-led daemon list + Version & Update card */}
      <div className="grid grid-cols-1 items-stretch gap-6 @5xl/main:grid-cols-12">
        <div className="flex min-w-0 flex-col @5xl/main:col-span-8">
          <SectionBlock title="后台服务状态" className="flex-1">
            {!status && statusError ? (
              <ErrorState error={statusError} onRetry={refetchStatus} />
            ) : !status ? (
              <Skeleton className="h-60 w-full rounded-lg" />
            ) : (
              <div className="flex flex-1 flex-col divide-y divide-border/70 overflow-hidden rounded-lg border bg-card">
                {serviceRows.map((svc) => {
                  const Icon = svc.icon;
                  return (
                    <div
                      key={svc.id}
                      className="flex flex-1 items-start justify-between gap-3 px-4 py-3.5 sm:items-center sm:px-5"
                    >
                      <div className="flex min-w-0 items-start gap-3">
                        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/70 text-muted-foreground">
                          <Icon className="size-4" aria-hidden="true" />
                        </span>
                        <div className="flex min-w-0 flex-col gap-1">
                          <span className="text-sm font-medium text-foreground">{svc.name}</span>
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted-foreground tabular-nums sm:gap-x-1.5">
                            {svc.summaryItems.map((part, partIdx) => (
                              <span
                                key={`${svc.id}-p-${partIdx}`}
                                className="inline-flex items-center gap-1.5 whitespace-nowrap"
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
                          {svc.error && (
                            <span className="mt-1 rounded-md bg-danger/45 px-2 py-1 text-xs text-danger-foreground wrap-anywhere">
                              {svc.error}
                            </span>
                          )}
                        </div>
                      </div>
                      <StatusPill spec={svc.meta} size="xs" className="shrink-0" />
                    </div>
                  );
                })}
              </div>
            )}
          </SectionBlock>
        </div>

        <div className="flex min-w-0 flex-col @5xl/main:col-span-4">
          <SectionBlock title="版本与更新" className="flex-1">
            <div className="flex flex-1 flex-col gap-3.5 rounded-lg border bg-card p-4 sm:p-5">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-xs text-muted-foreground">当前版本</span>
                <span className="font-mono text-lg font-semibold tracking-tight text-foreground wrap-anywhere tabular-nums">
                  {official?.current_version ?? status?.version ?? "—"}
                </span>
              </div>

              {updateFailure?.channel === updateChannel && (
                <p role="alert" className="wrap-anywhere text-xs text-destructive">
                  刷新版本信息失败。{updateFailure.message}{official && " 下方是上次检查结果。"}
                </p>
              )}
              {officialUpdateQuery.isPending ? (
                <p role="status" className="text-xs text-muted-foreground">正在检查{updateChannel === "stable" ? "正式版" : "预发布版"}…</p>
              ) : officialUpdateQuery.error ? (
                <p className="text-xs text-muted-foreground">
                  暂无法获取官方发布信息。
                </p>
              ) : official?.status === "disabled" ? (
                <p className="rounded-lg bg-muted/45 px-3 py-2 text-xs text-muted-foreground">
                  {OFFICIAL_UPDATE_DISABLED_LABEL[official.reason] ??
                    `版本检查已禁用：${official.reason}`}
                </p>
              ) : official ? (
                <div className="flex flex-col gap-2.5 rounded-lg border border-border/70 bg-muted/25 p-3">
                  <div className="flex items-start gap-2.5">
                    {official.status === "update_available" ? (
                      <ArrowUpCircleIcon
                        className="mt-0.5 size-4 shrink-0 text-warning-foreground"
                        aria-hidden="true"
                      />
                    ) : (
                      <CheckCircle2Icon
                        className="mt-0.5 size-4 shrink-0 text-success-foreground"
                        aria-hidden="true"
                      />
                    )}
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-xs font-medium text-foreground wrap-anywhere">
                        {official.status === "update_available"
                          ? `发现新版本 ${official.latest_version}`
                          : official.status === "ahead"
                            ? `领先于官方版（${official.latest_version}）`
                            : "已是最新版本"}
                      </span>
                      <span className="text-[11px] text-muted-foreground tabular-nums">
                        {official.published_at
                          ? `发布于 ${dateTime(official.published_at).slice(0, 10)} · `
                          : ""}
                        检查于 {compactDateTime(official.checked_at)}
                      </span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      variant="outline"
                      size="xs"
                      render={
                        <a href={official.release_url} target="_blank" rel="noopener noreferrer" />
                      }
                      nativeButton={false}
                    >
                      更新说明
                      <ExternalLinkIcon data-icon="inline-end" aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              ) : null}

              {manualUpgradeCmd && official?.status === "update_available" && (
                <Disclosure label="Docker 升级命令">
                  <p className="mb-2 text-xs wrap-anywhere text-muted-foreground">
                    在原部署目录用 Bash 执行。先备份并单独保存主密钥。自定义项目名或文件请先设置 COMPOSE_PROJECT_NAME 和 COMPOSE_FILE。多文件部署请按维护指南手动升级。
                  </p>
                  <CodeBlock size="sm">
                    <CodeBlockHeader>
                      <CodeBlockTitle>Bash 升级脚本</CodeBlockTitle>
                      <CodeBlockActions>
                        <CodeBlockCopyButton value={manualUpgradeCmd} />
                      </CodeBlockActions>
                    </CodeBlockHeader>
                    <CodeBlockContent wrap className="max-h-72">{manualUpgradeCmd}</CodeBlockContent>
                  </CodeBlock>
                </Disclosure>
              )}

              <div className="mt-auto flex items-center justify-between gap-2 border-t border-border/60 pt-3 text-xs text-muted-foreground">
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
        </div>
      </div>

      {/* Bottom data management: 备份文件 */}
      <SectionBlock
        title={backupsQuery.data ? `备份文件 · ${count(backupItems.length)}` : "备份文件"}
        className="pt-1"
        action={
          !demoReadOnly && !restoreHold ? (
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
            emptyTitle="暂无备份文件"
            emptyDescription="恢复前系统会自动保存安全快照。"
            renderMobileCard={(f) => (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-start justify-between gap-2">
                  <span title={f.name} className="min-w-0 truncate font-mono text-xs font-medium">
                    {f.name}
                  </span>
                  {f.safety_backup && (
                    <Badge variant="secondary" className="h-5 shrink-0 text-[10.5px]">
                      安全快照
                    </Badge>
                  )}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
                  <span>
                    {formatBytes(f.size_bytes)} · {dateTime(f.created_at)}
                  </span>
                  {f.sha256 && <CopyText subtle value={f.sha256} truncate className="text-xs" />}
                </div>
                {restoreUnavailable(f) && <span className="text-xs text-warning-foreground">{restoreUnavailable(f)}</span>}
              </div>
            )}
            renderMobileActions={(f) => (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={!f.sha256 || downloadingBackup === f.name}
                  onClick={() => void handleDownloadBackup(f)}
                >
                  {downloadingBackup === f.name ? (
                    <Spinner data-icon="inline-start" aria-hidden="true" />
                  ) : (
                    <DownloadIcon data-icon="inline-start" aria-hidden="true" />
                  )}
                  下载
                </Button>
                {!demoReadOnly && !restoreHold && (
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
              </>
            )}
          />
        )}
      </SectionBlock>

      <ConfirmDialog
        open={backupConfirmOpen}
        onOpenChange={(o) => !o && !jobBusy && setBackupConfirmOpen(false)}
        title="立即创建数据库备份"
        description="将立即生成一份当前数据库的完整快照并保存到备份目录。备份期间系统保持正常服务，完成后可在下方列表中下载、恢复或删除。"
        confirmLabel="开始备份"
        pending={jobBusy}
        onConfirm={handleStartBackup}
      />

      <ConfirmDialog
        open={restoreTarget !== null}
        onOpenChange={(o) => !o && setRestoreTarget(null)}
        title="恢复数据库备份"
        description={`整库将回到北京时间 ${restoreTarget ? preciseDateTime(restoreTarget.created_at) : ""}。此后新增或修改的订单、流水、配置和通知状态都将回退。支付宝实际收款和商户已发货的商品不会撤回。`}
        confirmLabel="确认回退整库"
        destructive
        pending={jobBusy}
        onConfirm={handleConfirmRestore}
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
        onConfirm={handleConfirmDeleteBackup}
      />
    </PageShell>
  );
}
