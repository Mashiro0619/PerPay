import type { AlipayAccount, LedgerManualScanStatus } from "@/api/client";
import { labelTable } from "./label-table";
import { canCollect } from "./site-collection";

export const MANUAL_SCAN_UNAVAILABLE_LABEL: Record<string, string> = labelTable({
  demo_read_only: "本地演示环境未连接支付宝，暂不支持手动查账",
  not_configured: "尚未完成收款账号密钥配置",
  account_disabled: "该收款账号已停用",
  transitioning: "查账服务正在启动或切换状态，请稍候",
  stopped: "查账服务已停止",
  stopping: "系统正在停止，暂不可查账",
  storage_unavailable: "存储暂不可用，无法执行查账",
  database_unavailable: "数据库暂不可用，无法执行查账",
  in_progress: "已有查账任务正在执行",
  maintenance: "系统维护期间暂停查账",
  unavailable: "支付宝查账服务暂不可用",
});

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
  const missingSelection = accountId !== null && !selected && reason === "not_configured";
  if (missingSelection || (accountId === "" && target)) {
    return { target: null, running, reason: "unavailable", message: "所选收款账号不可用，请重新选择" };
  }
  if (reason === "not_configured" && accounts.filter(canCollect).length > 1) {
    return { target, running, reason: "unavailable", message: "所有收款账号当前暂不可手动查账" };
  }
  const message = reason ? MANUAL_SCAN_UNAVAILABLE_LABEL[reason] ?? reason : undefined;
  return { target, running, reason, message };
}
