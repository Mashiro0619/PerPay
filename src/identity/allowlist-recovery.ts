import { assertChangedOnce } from "../database/statement.ts";
import { AdminRecoveryError, withOfflineRecoveryDatabase } from "./offline-recovery.ts";

/** Offline only. Does not open AppDatabase, migrate, initialize keys, or run jobs. */
export async function disableAdministratorAllowlist(input: {
  dataDirectory: string;
  confirmed: boolean;
}): Promise<void> {
  if (!input.confirmed) {
    throw new AdminRecoveryError("未确认关闭白名单，数据库未修改。");
  }
  await withOfflineRecoveryDatabase({
    dataDirectory: input.dataDirectory,
    operation: "allowlist",
    apply: (database, now) => {
      // The integrity check already validated the legacy rules. Keep the stored CIDRs verbatim.
      const row = database.prepare("SELECT admin_access FROM runtime_configuration WHERE singleton_key = 1").get()!;
      const access = JSON.parse(String(row.admin_access));
      const result = database.prepare(`
        UPDATE runtime_configuration SET admin_access = ?, revision = revision + 1, updated_at = max(updated_at, ?)
        WHERE singleton_key = 1
      `).run(JSON.stringify({ ...access, enabled: false }), now);
      assertChangedOnce(result.changes, "administrator allowlist recovery");
      return { enabled: false };
    },
  });
}
