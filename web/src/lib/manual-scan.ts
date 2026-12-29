import type { AlipayAccount, LedgerManualScanStatus } from "@/api/client";
import { MANUAL_SCAN_UNAVAILABLE_LABEL } from "./labels";
import { canCollect } from "./site-collection";

type ScanStatus = LedgerManualScanStatus | undefined;

export function manualScanStatus(global: ScanStatus, local: ScanStatus) {
  if (global && !global.available &&
      (global.unavailable_reason === "demo_read_only" || global.unavailable_reason === "database_unavailable")) {
    return global;
  }
  return local ?? global;
}

export function scanInFlight(status: ScanStatus) {
  const state = status?.request?.state;
  return state === "WAITING" || state === "RUNNING";
}

export type ScanTarget = { accountId: string | null } | { accounts: readonly AlipayAccount[] };

export function planManualScan(global: ScanStatus, accounts: readonly AlipayAccount[], accountId: string | null = null) {
  // An absent account can be a stale filter. Only an unscoped request may fan out.
  const selected = accountId === null ? undefined : accounts.find((a) => a.id === accountId);
  const status = manualScanStatus(global, selected?.manual_scan);
  const batch = accountId === null && status?.unavailable_reason === "not_configured"
    ? accounts.filter((a) => a.enabled && a.configured && a.manual_scan?.available)
    : [];
  const target: ScanTarget | null = batch.length ? { accounts: batch }
    : !status || status.available ? { accountId } : null;
  const running = scanInFlight(status) || batch.some((a) => scanInFlight(a.manual_scan));
  const reason = target ? null : status?.unavailable_reason;
  if (reason === "not_configured" && accounts.filter(canCollect).length > 1) {
    return { target, running, reason: "unavailable", message: "所有收款账号当前暂不可手动查账" };
  }
  const message = reason ? MANUAL_SCAN_UNAVAILABLE_LABEL[reason] ?? reason : undefined;
  return { target, running, reason, message };
}
