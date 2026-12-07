import type { SystemStatus } from "@/api/client";

export interface SystemHealthBadgeState {
  readonly waitingFirstBackup: boolean;
  readonly impaired: boolean;
  readonly failedAccountsCount: number;
  readonly badgeLabel: "关注" | "待备份" | null;
}

/** Single source of truth for desktop sidebar and mobile bottom-nav system health indicators. */
export function getSystemHealthBadges(status: SystemStatus | null | undefined): SystemHealthBadgeState {
  if (!status || !status.configured) {
    return {
      waitingFirstBackup: false,
      impaired: false,
      failedAccountsCount: 0,
      badgeLabel: null,
    };
  }
  const failedAccountsCount = (status.alipay_accounts ?? []).filter(
    (a) => a.enabled && a.configured && a.last_check && !a.last_check.ok,
  ).length;
  const waitingFirstBackup = Boolean(
    status.backup.status !== "healthy" &&
      status.backup.status !== "disabled" &&
      !status.backup.last_success_at &&
      !status.backup.last_error_at &&
      !status.backup.recovery_required &&
      !status.backup.clock_moved_backwards &&
      !status.backup.configuration_mismatch,
  );
  const impaired = Boolean(
    !status.database.ok ||
      status.status === "not_ready" ||
      status.ledger.state === "degraded" ||
      status.ledger.state === "stopped" ||
      status.reconciliation.state === "degraded" ||
      status.reconciliation.state === "stopped" ||
      status.webhook.state === "degraded" ||
      status.webhook.state === "stopped" ||
      failedAccountsCount > 0 ||
      (status.backup.status !== "healthy" &&
        status.backup.status !== "disabled" &&
        !waitingFirstBackup),
  );
  return {
    waitingFirstBackup,
    impaired,
    failedAccountsCount,
    badgeLabel: impaired ? "关注" : waitingFirstBackup ? "待备份" : null,
  };
}
