import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearchParams } from "react-router";
import {
  AlertTriangleIcon,
  ArchiveIcon,
  ArrowUpCircleIcon,
  CheckCircle2Icon,
  CopyIcon,
  DatabaseBackupIcon,
  DatabaseIcon,
  DownloadIcon,
  ExternalLinkIcon,
  MoreHorizontalIcon,
  RefreshCwIcon,
  RocketIcon,
  RotateCcwIcon,
  ScaleIcon,
  SendIcon,
  Trash2Icon,
} from "lucide-react";
import { cn } from "cn";
import {
  api,
  queryClient,
  refreshOperationalData,
  result,
  setRestoreSessionHold,
} from "@/api/client";
import {
  deleteHistoryArchive,
  downloadHistoryArchive,
  historyArchivesKey,
  listHistoryArchives,
  type HistoryArchiveSummary,
} from "@/api/history-archives";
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
import {
  applySelfUpdate,
  buildOneLineUpgradeCommand,
  clearActiveSelfUpdateHint,
  getSelfUpdateStatus,
  readActiveSelfUpdateHint,
  SELF_UPDATE_DOCS_URL,
  selfUpdateStatusKey,
  UPDATER_ENABLE_COMMAND,
  writeActiveSelfUpdateHint,
  type SelfUpdateStatus,
} from "@/api/self-update";
import { useSystemName } from "@/branding";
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
import { Checkbox } from "@/components/ui/checkbox";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/ui/code-block";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { toast } from "@/components/ui/toast";
import { useAuth } from "@/context/auth";
import { statusKey, useWorkspace } from "@/context/workspace";
import { triggerBlobDownload } from "@/lib/download";
import { backupIntervalLabel, compactDateTime, count, dateTime, shortId } from "@/lib/format";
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
  SELF_UPDATE_UNAVAILABLE_LABEL,
  UPDATE_STAGE_LABEL,
} from "@/lib/labels";
import { createdDatePreset } from "../../../src/shared/created-dates";

type SystemLegacyTab = "status" | "backups" | "archives" | "update";
type DataTab = "backups" | "archives";

function parseDataTab(raw: string | null, defaultTab: SystemLegacyTab): DataTab {
  if (raw === "archives") return "archives";
  if (raw === "backups") return "backups";
  return defaultTab === "archives" ? "archives" : "backups";
}

export function SystemPage({ defaultTab = "status" }: { defaultTab?: SystemLegacyTab }) {
  const systemName = useSystemName();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const dataTab = parseDataTab(searchParams.get("tab"), defaultTab);
  const { demoReadOnly, restoreHold, forceSignedOut } = useAuth();
  const { status, statusError, refetchStatus } = useWorkspace();
  const getOpKey = useOperationKey();

  const [trackedJobId, setTrackedJobId] = useState<string | null>(null);
  const [trackedJob, setTrackedJob] = useState<MaintenanceJob | null>(null);
  const prevServerActiveRef = useRef<MaintenanceJob | null>(null);
  const [jobBusy, setJobBusy] = useState(false);
  const [downloadingBackup, setDownloadingBackup] = useState<string | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<ManagedBackupFile | null>(null);
  const [deleteBackupTarget, setDeleteBackupTarget] = useState<ManagedBackupFile | null>(null);

  const [archiveDialogOpen, setArchiveDialogOpen] = useState(false);
  const [archiveBefore, setArchiveBefore] = useState(() => createdDatePreset(90).from);
  const [deleteArchiveTarget, setDeleteArchiveTarget] = useState<HistoryArchiveSummary | null>(
    null,
  );
  const [downloadingArchive, setDownloadingArchive] = useState<string | null>(null);

  const [updateChannel, setUpdateChannel] = useState<"stable" | "prerelease">("stable");
  const [refreshingUpdate, setRefreshingUpdate] = useState(false);
  const [applyOpen, setApplyOpen] = useState(false);
  const [backupBeforeUpdate, setBackupBeforeUpdate] = useState(true);
  const [applyingUpdate, setApplyingUpdate] = useState(false);
  const [updateHint, setUpdateHint] = useState(() => readActiveSelfUpdateHint());

  const setDataTab = (next: string) => {
    const t: DataTab = next === "archives" ? "archives" : "backups";
    if (defaultTab === "archives" && t === "backups") {
      void navigate("/system?tab=backups", { replace: true });
      return;
    }
    const params = new URLSearchParams(searchParams);
    params.set("tab", t);
    setSearchParams(params, { replace: true });
  };

  const maintenanceQuery = useQuery<MaintenanceState>({
    queryKey: maintenanceKey,
    refetchInterval: (q) => (q.state.data?.active ? 1500 : false),
    queryFn: ({ signal }) => getMaintenanceState(signal),
  });

  const backupsQuery = useQuery({
    queryKey: ["backup-files"],
    enabled: dataTab === "backups" && !restoreHold,
    queryFn: ({ signal }) => listManagedBackupFiles(signal),
  });

  const archivesQuery = useQuery({
    queryKey: historyArchivesKey,
    enabled: dataTab === "archives" && !restoreHold,
    queryFn: ({ signal }) => listHistoryArchives(signal),
  });

  const officialUpdateQuery = useQuery({
    queryKey: ["official-update", updateChannel],
    enabled: !restoreHold,
    staleTime: 5 * 60_000,
    queryFn: ({ signal }) =>
      result(api.checkOfficialUpdate({ query: { channel: updateChannel, refresh: false }, signal })),
  });

  const selfUpdateQuery = useQuery<SelfUpdateStatus>({
    queryKey: selfUpdateStatusKey,
    enabled: !restoreHold,
    refetchInterval: (q) => (q.state.data?.active_job || updateHint ? 2000 : false),
    queryFn: ({ signal }) => getSelfUpdateStatus(signal),
  });

  useEffect(() => {
    if (!trackedJobId) return;
    let alive = true;
    let inFlight = false;
    let activeController: AbortController | null = null;
    const poll = async () => {
      if (inFlight || !alive) return;
      inFlight = true;
      activeController = new AbortController();
      try {
        const job = await getMaintenanceJob(trackedJobId, activeController.signal);
        if (!alive) return;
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
              queryClient.invalidateQueries({ queryKey: historyArchivesKey }),
              queryClient.invalidateQueries({ queryKey: statusKey }),
              ...(job.kind === "ARCHIVE" ? [refreshOperationalData()] : []),
            ]);
          }
        }
      } catch {
        // Transient restart / network pause while maintenance runs.
      } finally {
        inFlight = false;
      }
    };
    const timer = window.setInterval(() => void poll(), 1500);
    return () => {
      alive = false;
      activeController?.abort();
      window.clearInterval(timer);
    };
  }, [trackedJobId]);

  useEffect(() => {
    const su = selfUpdateQuery.data;
    if (updateHint && su && !su.active_job) {
      if (su.latest_job?.id === updateHint.id || su.current_version === updateHint.target_version) {
        clearActiveSelfUpdateHint();
        setUpdateHint(null);
      }
    }
  }, [selfUpdateQuery.data, updateHint]);

  const serverActiveJob = maintenanceQuery.data?.active ?? null;
  const serverLatestJob = maintenanceQuery.data?.latest ?? null;

  // When a pre-existing server maintenance job finishes (e.g. opened page mid-run), refresh caches.
  useEffect(() => {
    const prev = prevServerActiveRef.current;
    prevServerActiveRef.current = serverActiveJob;
    if (!prev || serverActiveJob?.id === prev.id) return;
    if (trackedJobId === prev.id) return;
    if (serverLatestJob && maintenanceJobRequiresLogin(serverLatestJob)) return;
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: ["backup-files"] }),
      queryClient.invalidateQueries({ queryKey: historyArchivesKey }),
      queryClient.invalidateQueries({ queryKey: statusKey }),
      ...(prev.kind === "ARCHIVE" ? [refreshOperationalData()] : []),
    ]);
  }, [serverActiveJob, serverLatestJob, trackedJobId]);

  const activeJob =
    (trackedJob?.status === "RUNNING" ? trackedJob : null) ??
    serverActiveJob ??
    (trackedJob &&
    (!serverLatestJob ||
      serverLatestJob.id === trackedJob.id ||
      maintenanceJobRequiresLogin(trackedJob))
      ? trackedJob
      : serverLatestJob) ??
    null;
  const requiresRelogin = maintenanceJobRequiresLogin(activeJob);

  const handleStartBackup = async () => {
    setJobBusy(true);
    try {
      const controller = new AbortController();
      const opId = getOpKey({ kind: "BACKUP" });
      const job = await startMaintenance({ operation_id: opId, kind: "BACKUP" }, controller.signal);
      getOpKey.reset();
      setTrackedJob(job);
      setTrackedJobId(job.id);
      toast.add({ title: "已启动即时备份任务", type: "info" });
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
    if (!restoreTarget?.sha256) return;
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
      setTrackedJobId(job.id);
      setDeleteBackupTarget(null);
      toast.add({ title: "已提交删除备份任务", type: "info" });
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

  const handleStartArchive = async () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(archiveBefore)) {
      toast.add({ title: "请选择有效的归档截止日期", type: "warning" });
      return;
    }
    setJobBusy(true);
    try {
      const controller = new AbortController();
      const opId = getOpKey({ kind: "ARCHIVE", before: archiveBefore });
      const job = await startMaintenance(
        { operation_id: opId, kind: "ARCHIVE", before: archiveBefore },
        controller.signal,
      );
      getOpKey.reset();
      setTrackedJob(job);
      setTrackedJobId(job.id);
      setArchiveDialogOpen(false);
      toast.add({ title: "历史归档任务已启动", type: "info" });
    } catch (err) {
      toast.add({
        title: "启动归档失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setJobBusy(false);
    }
  };

  const handleDownloadArchive = async (a: HistoryArchiveSummary) => {
    setDownloadingArchive(a.archive_id);
    try {
      const controller = new AbortController();
      const blob = await downloadHistoryArchive(a.archive_id, controller.signal);
      triggerBlobDownload(blob, `perpay-archive-${a.archive_id.slice(0, 8)}.sqlite3`);
      toast.add({ title: "归档下载已开始", type: "success" });
    } catch (err) {
      toast.add({
        title: "下载失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setDownloadingArchive(null);
    }
  };

  const handleDeleteArchive = async () => {
    if (!deleteArchiveTarget) return;
    setJobBusy(true);
    try {
      const controller = new AbortController();
      await deleteHistoryArchive(deleteArchiveTarget, controller.signal);
      toast.add({ title: "归档已删除", type: "success" });
      setDeleteArchiveTarget(null);
      await archivesQuery.refetch();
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

  const handleForceCheckUpdate = async () => {
    setRefreshingUpdate(true);
    try {
      const res = await result(
        api.checkOfficialUpdate({ query: { channel: updateChannel, refresh: true } }),
      );
      queryClient.setQueryData(["official-update", updateChannel], res);
      toast.add({ title: "已完成版本检查", type: "success" });
    } catch (err) {
      toast.add({
        title: "检查更新失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setRefreshingUpdate(false);
    }
  };

  const official = officialUpdateQuery.data?.data;
  const selfUpdate = selfUpdateQuery.data;

  const handleApplySelfUpdate = async () => {
    if (!official || official.status === "disabled") return;
    const createBackup = Boolean(selfUpdate?.can_backup && backupBeforeUpdate);
    setApplyingUpdate(true);
    try {
      const opId = getOpKey({
        kind: "self-update",
        target: official.latest_version,
        backup: createBackup,
      });
      const job = await applySelfUpdate({
        operation_id: opId,
        target_version: official.latest_version,
        create_backup: createBackup,
      });
      getOpKey.reset();
      const hint = {
        id: job.id,
        target_version: job.target_version,
        previous_version: job.previous_version,
        create_backup: createBackup,
      };
      writeActiveSelfUpdateHint(hint);
      setUpdateHint(hint);
      setApplyOpen(false);
      toast.add({ title: `已开始更新至 ${job.target_version}`, type: "info" });
      await selfUpdateQuery.refetch();
    } catch (err) {
      toast.add({
        title: "启动更新失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setApplyingUpdate(false);
    }
  };

  const manualUpgradeCmd = useMemo(() => {
    if (!official || official.status === "disabled") return null;
    try {
      return buildOneLineUpgradeCommand(official.latest_version);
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
    const dbBackupOk =
      status.database.ok &&
      (status.backup.status === "healthy" || status.backup.status === "disabled");
    const waitingFirstBackup =
      status.database.ok &&
      status.backup.status !== "healthy" &&
      status.backup.status !== "disabled" &&
      status.backup.last_success_at === null &&
      status.backup.last_error_at === null;
    const dbMeta = !status.database.ok
      ? { label: "数据库异常", tone: "danger" as const }
      : status.backup.status === "healthy" || status.backup.status === "disabled"
        ? { label: "正常", tone: "success" as const }
        : waitingFirstBackup
          ? { label: "待首次备份", tone: "warning" as const }
          : { label: "备份异常", tone: "warning" as const };

    const backupFlags: string[] = [];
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
        summary: `最近同步 ${formatRelativeAge(status.ledger.last_success_age_milliseconds)} · 连续失败 ${status.ledger.consecutive_failures} 次`,
        link:
          ledgerConflicts > 0
            ? { to: "/ledger?tab=conflicts", label: `冲突 ${count(ledgerConflicts)}` }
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
        summary: `最近运行 ${formatRelativeAge(status.reconciliation.last_success_age_milliseconds)} · 待付订单 ${count(status.reconciliation.pending_orders)}`,
        link:
          financialExceptions > 0
            ? { to: "/ledger?tab=exceptions", label: `异常 ${count(financialExceptions)}` }
            : { to: "/orders?tab=pending", label: "待付订单" },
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
        summary:
          status.webhook.dead_letters > 0
            ? `待投递 ${count(status.webhook.pending_deliveries)} · 连续错误 ${status.webhook.consecutive_failures} 次`
            : `待投递 ${count(status.webhook.pending_deliveries)} · 活跃死信 0 · 连续错误 ${status.webhook.consecutive_failures} 次`,
        link:
          status.webhook.dead_letters > 0
            ? {
                to: "/notifications?status=DEAD_LETTER",
                label: `活跃死信 ${count(status.webhook.dead_letters)}`,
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
        summary: `${status.database.ok ? "数据库正常" : "数据库连接失败"}${status.backup.status === "disabled" ? " · 自动备份未启用" : status.backup_policy ? ` · ${backupIntervalLabel(status.backup_policy.interval_seconds)}（保留 ${status.backup_policy.keep_count} 份）` : ""}${status.backup.retained_count !== null ? ` · 现存 ${status.backup.retained_count} 份` : ""}`,
        link: { to: "/settings/backup", label: "备份策略" },
        error: backupErrorParts.length > 0 ? backupErrorParts.join(" · ") : null,
      },
    ];
  }, [status]);

  const healthyCount = serviceRows.filter((s) => s.ok).length;

  const backupCols = useMemo<ColumnDef<ManagedBackupFile>[]>(
    () => [
      {
        id: "name",
        header: "备份文件",
        cell: (f) => (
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
                          disabled={jobBusy}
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
                            disabled={jobBusy}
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
    [downloadingBackup, demoReadOnly, restoreHold, jobBusy],
  );

  const archiveCols = useMemo<ColumnDef<HistoryArchiveSummary>[]>(
    () => [
      {
        id: "id",
        header: "归档编号",
        cell: (a) => <span className="font-mono text-xs font-medium">{shortId(a.archive_id)}</span>,
      },
      {
        id: "before",
        header: "数据截止",
        align: "right",
        className: "w-[120px]",
        cell: (a) => <span className="text-xs tabular-nums">{dateTime(a.before).slice(0, 10)}</span>,
      },
      {
        id: "counts",
        header: "订单 / 流水",
        align: "right",
        className: "w-[126px]",
        cell: (a) => (
          <span className="text-xs text-muted-foreground tabular-nums">
            {count(a.order_count)} / {count(a.ledger_count)}
          </span>
        ),
      },
      {
        id: "size",
        header: "大小",
        align: "right",
        className: "w-[92px]",
        cell: (a) => (
          <span className="text-xs text-muted-foreground tabular-nums">
            {formatBytes(a.size_bytes)}
          </span>
        ),
      },
      {
        id: "status",
        header: "状态",
        className: "w-[92px]",
        cell: (a) => (
          <StatusPill
            label={a.status === "AVAILABLE" ? "可用" : "已删除"}
            tone={a.status === "AVAILABLE" ? "success" : "muted"}
            size="xs"
          />
        ),
      },
      {
        id: "actions",
        header: "",
        align: "right",
        className: "w-[136px]",
        cell: (a) =>
          a.status === "AVAILABLE" ? (
            <div className="flex items-center justify-end gap-1">
              <Button
                variant="ghost"
                size="xs"
                render={<Link to={`/archives/${encodeURIComponent(a.archive_id)}`} />}
                nativeButton={false}
              >
                浏览
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`下载归档 ${shortId(a.archive_id)}`}
                disabled={downloadingArchive === a.archive_id}
                onClick={() => void handleDownloadArchive(a)}
              >
                {downloadingArchive === a.archive_id ? (
                  <Spinner aria-hidden="true" />
                ) : (
                  <DownloadIcon aria-hidden="true" />
                )}
              </Button>
              {!demoReadOnly && !restoreHold && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`删除归档 ${shortId(a.archive_id)}`}
                  className="text-muted-foreground hover:bg-danger/50 hover:text-danger-foreground"
                  disabled={jobBusy}
                  onClick={() => setDeleteArchiveTarget(a)}
                >
                  <Trash2Icon aria-hidden="true" />
                </Button>
              )}
            </div>
          ) : null,
      },
    ],
    [downloadingArchive, demoReadOnly, restoreHold, jobBusy],
  );

  const backupItems = backupsQuery.data?.data.items ?? [];
  const archiveItems = archivesQuery.data ?? [];
  const backupTotalBytes = useMemo(
    () => backupItems.reduce((sum, f) => sum + (f.size_bytes ?? 0), 0),
    [backupItems],
  );
  const archiveTotalBytes = useMemo(
    () =>
      archiveItems
        .filter((a) => a.status === "AVAILABLE")
        .reduce((sum, a) => sum + (a.size_bytes ?? 0), 0),
    [archiveItems],
  );
  const criticalBackupAlerts = Boolean(
    status &&
      (status.backup.recovery_required ||
        status.backup.clock_moved_backwards ||
        status.backup.configuration_mismatch),
  );

  return (
    <PageShell width="xl">
      {/* Compact health hero summary strip */}
      {status && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3 shadow-xs sm:px-5">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
            <div className="flex items-center gap-2">
              <StatusPill
                label={`${healthyCount}/${serviceRows.length} 项服务正常`}
                tone={
                  !status.database.ok
                    ? "danger"
                    : healthyCount === serviceRows.length
                      ? "success"
                      : "warning"
                }
                size="xs"
              />
              <Badge variant="outline" className="h-5 font-mono text-[11px] tabular-nums">
                {official?.current_version ?? status.version}
              </Badge>
            </div>
            <span className="text-muted-foreground tabular-nums">
              实例 <span className="font-mono">{shortId(status.instance_id)}</span>
            </span>
            {status.backup.retained_count !== null && (
              <span className="text-muted-foreground tabular-nums">
                现存备份 {count(status.backup.retained_count)} 份
                {status.backup.backup_size_bytes !== null
                  ? ` · 最新 ${formatBytes(status.backup.backup_size_bytes)}`
                  : ""}
              </span>
            )}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="text-muted-foreground hover:text-foreground"
            onClick={() => void refetchStatus()}
          >
            <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
            刷新状态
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
      {activeJob && (activeJob.status === "RUNNING" || activeJob.status === "FAILED" || requiresRelogin) && (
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
                  forceSignedOut("数据库恢复已完成，请重新登录。");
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
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <span className="text-sm font-medium text-foreground">{svc.name}</span>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
                            <span>{svc.summary}</span>
                            {svc.link && (
                              <>
                                <span
                                  aria-hidden="true"
                                  className="hidden size-0.5 shrink-0 rounded-full bg-muted-foreground/60 sm:inline-block"
                                />
                                <Link
                                  to={svc.link.to}
                                  className="whitespace-nowrap text-foreground/80 underline-offset-4 hover:text-foreground hover:underline"
                                >
                                  {svc.link.label}
                                </Link>
                              </>
                            )}
                          </div>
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
          <SectionBlock
            title="版本与更新"
            className="flex-1"
            action={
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
                <ToggleGroupItem value="stable" className="h-7 px-2.5 text-xs">
                  稳定版
                </ToggleGroupItem>
                <ToggleGroupItem value="prerelease" className="h-7 px-2.5 text-xs">
                  预览版
                </ToggleGroupItem>
              </ToggleGroup>
            }
          >
            <div className="flex flex-1 flex-col gap-3.5 rounded-lg border bg-card p-4 sm:p-5">
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-xs text-muted-foreground">当前版本</span>
                  <span className="font-mono text-lg font-semibold tracking-tight text-foreground wrap-anywhere tabular-nums">
                    {official?.current_version ?? status?.version ?? "—"}
                  </span>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={refreshingUpdate || Boolean(restoreHold)}
                  onClick={() => void handleForceCheckUpdate()}
                >
                  {refreshingUpdate ? (
                    <Spinner data-icon="inline-start" aria-hidden="true" />
                  ) : (
                    <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
                  )}
                  检查
                </Button>
              </div>

              {officialUpdateQuery.isPending ? (
                <Skeleton className="h-14 w-full rounded-lg" />
              ) : officialUpdateQuery.error ? (
                <p className="text-xs text-muted-foreground">
                  暂无法获取官方发布信息，可稍后点击检查重试。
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
                    {official.status === "update_available" &&
                      selfUpdate?.enabled &&
                      !demoReadOnly &&
                      !restoreHold && (
                        <Button
                          type="button"
                          size="xs"
                          disabled={Boolean(selfUpdate.active_job)}
                          onClick={() => setApplyOpen(true)}
                        >
                          <RocketIcon data-icon="inline-start" aria-hidden="true" />
                          一键更新
                        </Button>
                      )}
                  </div>
                </div>
              ) : null}

              {(selfUpdate?.active_job || selfUpdate?.latest_job) && (
                <div className="flex flex-col gap-1 rounded-lg border border-border/75 p-3 text-xs">
                  {(() => {
                    const job = selfUpdate.active_job ?? selfUpdate.latest_job!;
                    return (
                      <>
                        <div className="flex items-center justify-between gap-2">
                          <span className="min-w-0 font-mono font-medium wrap-anywhere">
                            {job.previous_version} → {job.target_version}
                          </span>
                          <StatusPill
                            spec={
                              MAINTENANCE_STATUS_META[job.status] ?? {
                                label: job.status,
                                tone: "muted",
                              }
                            }
                            size="xs"
                          />
                        </div>
                        <span className="text-muted-foreground wrap-anywhere">
                          {UPDATE_STAGE_LABEL[job.stage] ?? job.stage} · {job.message}
                        </span>
                        {job.error && (
                          <span className="text-danger-foreground wrap-anywhere">{job.error}</span>
                        )}
                      </>
                    );
                  })()}
                </div>
              )}

              {selfUpdate &&
                !selfUpdate.enabled &&
                selfUpdate.unavailable_reason && (
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {SELF_UPDATE_UNAVAILABLE_LABEL[selfUpdate.unavailable_reason] ??
                      "在线自动更新当前不可用。"}
                  </p>
                )}

              {((manualUpgradeCmd && official?.status === "update_available") ||
                (selfUpdate &&
                  !selfUpdate.enabled &&
                  selfUpdate.unavailable_reason !== "demo_read_only")) && (
                <Disclosure label="Docker 升级命令">
                  <div className="flex flex-col gap-3">
                    {manualUpgradeCmd && official?.status === "update_available" && (
                      <CodeBlock size="sm">
                        <CodeBlockHeader>
                          <CodeBlockTitle>手动升级</CodeBlockTitle>
                          <CodeBlockActions>
                            <CodeBlockCopyButton value={manualUpgradeCmd} />
                          </CodeBlockActions>
                        </CodeBlockHeader>
                        <CodeBlockContent wrap>{manualUpgradeCmd}</CodeBlockContent>
                      </CodeBlock>
                    )}
                    {selfUpdate &&
                      !selfUpdate.enabled &&
                      selfUpdate.unavailable_reason !== "demo_read_only" && (
                        <div className="flex flex-col gap-1.5 text-xs text-muted-foreground">
                          <div className="flex items-center justify-between">
                            <span>启用在线自动更新服务</span>
                            <a
                              href={SELF_UPDATE_DOCS_URL}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="underline underline-offset-4 hover:text-foreground"
                            >
                              文档
                            </a>
                          </div>
                          <CodeBlock size="sm">
                            <CodeBlockHeader>
                              <CodeBlockTitle>docker compose</CodeBlockTitle>
                              <CodeBlockActions>
                                <CodeBlockCopyButton value={UPDATER_ENABLE_COMMAND} />
                              </CodeBlockActions>
                            </CodeBlockHeader>
                            <CodeBlockContent wrap>{UPDATER_ENABLE_COMMAND}</CodeBlockContent>
                          </CodeBlock>
                        </div>
                      )}
                  </div>
                </Disclosure>
              )}
            </div>
          </SectionBlock>
        </div>
      </div>

      {/* Bottom 2-tab data management: 备份文件 | 历史归档 */}
      <Tabs value={dataTab} onValueChange={setDataTab} className="pt-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabsList className="admin-scroll-fade flex-nowrap overflow-x-auto">
            <TabsTrigger value="backups" className="gap-1.5">
              备份文件
              {backupsQuery.data && (
                <Badge
                  variant="outline"
                  className={cn(
                    "h-4 min-w-4 rounded-full px-1 text-[11px] font-medium tabular-nums",
                    dataTab === "backups"
                      ? "bg-background text-foreground"
                      : "border-transparent bg-muted text-muted-foreground",
                  )}
                >
                  {count(backupItems.length)}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="archives" className="gap-1.5">
              历史归档
              {archivesQuery.data && (
                <Badge
                  variant="outline"
                  className={cn(
                    "h-4 min-w-4 rounded-full px-1 text-[11px] font-medium tabular-nums",
                    dataTab === "archives"
                      ? "bg-background text-foreground"
                      : "border-transparent bg-muted text-muted-foreground",
                  )}
                >
                  {count(archiveItems.length)}
                </Badge>
              )}
            </TabsTrigger>
          </TabsList>
          <div className="flex shrink-0 items-center gap-2">
            {dataTab === "backups" && !demoReadOnly && !restoreHold && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={jobBusy}
                onClick={() => void handleStartBackup()}
              >
                {jobBusy ? (
                  <Spinner data-icon="inline-start" aria-hidden="true" />
                ) : (
                  <DatabaseBackupIcon data-icon="inline-start" aria-hidden="true" />
                )}
                立即备份
              </Button>
            )}
            {dataTab === "archives" && !demoReadOnly && !restoreHold && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={jobBusy}
                onClick={() => setArchiveDialogOpen(true)}
              >
                <ArchiveIcon data-icon="inline-start" aria-hidden="true" />
                创建归档
              </Button>
            )}
          </div>
        </div>

        <TabsContent value="backups" className="pt-3">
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
              emptyDescription="恢复前系统会自动保存安全快照；可随时点击右上角创建即时备份。"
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
                        disabled={!f.sha256 || jobBusy}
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
                        disabled={!f.sha256 || jobBusy}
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
        </TabsContent>

        <TabsContent value="archives" className="pt-3">
          {archivesQuery.error && (
            <ErrorState error={archivesQuery.error} onRetry={() => void archivesQuery.refetch()} />
          )}
          {(!archivesQuery.error || archiveItems.length > 0) && (
            <DataTable
              tableLabel="历史归档列表"
              rows={archiveItems}
              columns={archiveCols}
              getRowId={(a) => a.archive_id}
              loading={archivesQuery.isPending && !restoreHold}
              footerSummary={
                archiveItems.length > 0 ? (
                  <span className="tabular-nums">可用总计 {formatBytes(archiveTotalBytes)}</span>
                ) : undefined
              }
              isRowClickable={(a) => a.status === "AVAILABLE"}
              onRowClick={(a) =>
                a.status === "AVAILABLE" &&
                void navigate(`/archives/${encodeURIComponent(a.archive_id)}`)
              }
              emptyTitle="暂无历史归档"
              emptyDescription="将指定日期前的已完结订单与流水迁入只读归档，保持主库轻快。"
              renderMobileCard={(a) => (
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-xs font-medium">
                      {shortId(a.archive_id)}
                    </span>
                    <StatusPill
                      label={a.status === "AVAILABLE" ? "可用" : "已删除"}
                      tone={a.status === "AVAILABLE" ? "success" : "muted"}
                      size="xs"
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
                    <span>截止 {dateTime(a.before).slice(0, 10)}</span>
                    <span>
                      {count(a.order_count)} 订单 · {count(a.ledger_count)} 流水 ·{" "}
                      {formatBytes(a.size_bytes)}
                    </span>
                  </div>
                </div>
              )}
              renderMobileActions={(a) =>
                a.status === "AVAILABLE" ? (
                  <>
                    <Button
                      variant="outline"
                      size="xs"
                      render={<Link to={`/archives/${encodeURIComponent(a.archive_id)}`} />}
                      nativeButton={false}
                    >
                      浏览
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={downloadingArchive === a.archive_id}
                      onClick={() => void handleDownloadArchive(a)}
                    >
                      {downloadingArchive === a.archive_id ? (
                        <Spinner data-icon="inline-start" aria-hidden="true" />
                      ) : (
                        <DownloadIcon data-icon="inline-start" aria-hidden="true" />
                      )}
                      下载
                    </Button>
                    {!demoReadOnly && !restoreHold && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="ml-auto text-danger-foreground hover:bg-danger/50 hover:text-danger-foreground"
                        disabled={jobBusy}
                        onClick={() => setDeleteArchiveTarget(a)}
                      >
                        <Trash2Icon data-icon="inline-start" aria-hidden="true" />
                        删除
                      </Button>
                    )}
                  </>
                ) : null
              }
            />
          )}
        </TabsContent>
      </Tabs>

      <ConfirmDialog
        open={restoreTarget !== null}
        onOpenChange={(o) => !o && setRestoreTarget(null)}
        title="恢复数据库备份"
        description={`将把当前数据库替换为 ${restoreTarget?.name ?? ""}。系统会先自动保存一份安全快照；恢复完成后需重新登录。`}
        confirmLabel="确认恢复"
        destructive
        pending={jobBusy}
        onConfirm={handleConfirmRestore}
      />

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

      <ConfirmDialog
        open={deleteArchiveTarget !== null}
        onOpenChange={(o) => !o && setDeleteArchiveTarget(null)}
        title="删除历史归档"
        description="确认永久删除该归档文件？删除后不可恢复。"
        confirmLabel="确认删除"
        destructive
        pending={jobBusy}
        onConfirm={handleDeleteArchive}
      />

      <Dialog open={archiveDialogOpen} onOpenChange={(o) => !jobBusy && setArchiveDialogOpen(o)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader className="min-w-0 pr-8">
            <DialogTitle className="leading-snug">创建历史归档</DialogTitle>
            <DialogDescription>
              将此日期之前的已完结订单与流水移入独立只读归档文件。
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void handleStartArchive();
            }}
            className="flex flex-col gap-4"
          >
            <Field>
              <FieldLabel htmlFor="arch-before">截止日期（YYYY-MM-DD）</FieldLabel>
              <Input
                id="arch-before"
                type="date"
                value={archiveBefore}
                disabled={jobBusy}
                className="font-mono"
                onChange={(e) => setArchiveBefore(e.target.value)}
              />
              <div className="flex flex-wrap gap-1.5 pt-1">
                {(
                  [
                    { days: 90, label: "90 天前" },
                    { days: 180, label: "180 天前" },
                    { days: 365, label: "1 年前" },
                  ] as const
                ).map((preset) => {
                  const targetDate = createdDatePreset(preset.days).from;
                  const active = archiveBefore === targetDate;
                  return (
                    <Button
                      key={preset.days}
                      type="button"
                      size="xs"
                      variant="outline"
                      aria-pressed={active}
                      disabled={jobBusy}
                      className={cn(
                        active && "border-foreground bg-accent font-medium text-accent-foreground",
                      )}
                      onClick={() => setArchiveBefore(targetDate)}
                    >
                      {preset.label}
                    </Button>
                  );
                })}
              </div>
              <FieldDescription>未终结的待付款或争议订单不会被移出主库。</FieldDescription>
            </Field>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={jobBusy}
                onClick={() => setArchiveDialogOpen(false)}
              >
                取消
              </Button>
              <Button type="submit" disabled={jobBusy}>
                {jobBusy && <Spinner data-icon="inline-start" aria-hidden="true" />}
                开始归档
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={applyOpen} onOpenChange={(o) => !applyingUpdate && setApplyOpen(o)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader className="min-w-0 pr-8">
            <DialogTitle className="leading-snug">确认在线更新</DialogTitle>
            <DialogDescription>
              将把 {systemName} 从 {official?.current_version} 更新至{" "}
              {official && official.status !== "disabled" ? official.latest_version : ""}
              ，期间服务会短暂重启；若健康检查失败将自动回滚。
            </DialogDescription>
          </DialogHeader>
          {selfUpdate?.can_backup && (
            <div className="flex items-center gap-2">
              <Checkbox
                id="upd-backup"
                checked={backupBeforeUpdate}
                disabled={applyingUpdate}
                onCheckedChange={(c) => setBackupBeforeUpdate(Boolean(c))}
              />
              <Label htmlFor="upd-backup" className="cursor-pointer font-normal">
                更新前自动创建数据库备份（推荐）
              </Label>
            </div>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={applyingUpdate}
              onClick={() => setApplyOpen(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              disabled={applyingUpdate}
              onClick={() => void handleApplySelfUpdate()}
            >
              {applyingUpdate && <Spinner data-icon="inline-start" aria-hidden="true" />}
              开始更新
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
