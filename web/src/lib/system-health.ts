import type { SystemStatus } from "@/api/client";

export interface SystemHealthBadgeState {
  readonly waitingFirstBackup: boolean;
  readonly impaired: boolean;
  readonly failedAccountsCount: number;
  readonly badgeLabel: "关注" | null;
}

export function serviceFacts({ backup, alipay_accounts }: SystemStatus) {
  const waitingFirstBackup = Boolean(
    backup.status === "unhealthy" &&
      (!backup.source_status || backup.source_status === "ready") &&
      !backup.last_error_stage &&
      !backup.backup_required &&
      !backup.last_success_at &&
      !backup.last_error_at &&
      !backup.recovery_required &&
      !backup.clock_moved_backwards &&
      !backup.configuration_mismatch,
  );
  const backupReady = backup.status === "healthy" || backup.status === "disabled";
  const failedAccountsCount = alipay_accounts?.filter(
    a => a.enabled && a.configured && a.last_check && !a.last_check.ok,
  ).length ?? 0;
  return { waitingFirstBackup, backupReady, failedAccountsCount };
}

/** Navigation suppresses attention badges until the instance is configured. */
export function getSystemHealthBadges(status: SystemStatus | null | undefined): SystemHealthBadgeState {
  if (!status) return { waitingFirstBackup: false, impaired: false, failedAccountsCount: 0, badgeLabel: null };
  const { waitingFirstBackup, backupReady, failedAccountsCount } = serviceFacts(status);
  const impaired = Boolean(status.configured && (
    !status.database.ok ||
    status.status === "not_ready" ||
    [status.ledger, status.reconciliation, status.webhook].some(
      service => service.state === "degraded" || service.state === "stopped",
    ) ||
    failedAccountsCount > 0 ||
    (!backupReady && !waitingFirstBackup)
  ));
  return {
    waitingFirstBackup,
    impaired,
    failedAccountsCount: status.configured ? failedAccountsCount : 0,
    badgeLabel: impaired ? "关注" : null,
  };
}
