import { ADMIN_USERNAME, revokeStoredSessions } from "../database/identity-store.ts";
import { assertChangedOnce } from "../database/statement.ts";
import { hashPassword } from "./crypto.ts";
import { AdminRecoveryError, withOfflineRecoveryDatabase } from "./offline-recovery.ts";
import { assertNewPasswordLength } from "./service.ts";

export { AdminRecoveryError };

/** Offline only. Does not open AppDatabase, migrate, initialize keys, or run jobs. */
export async function recoverAdministratorPassword(input: {
  dataDirectory: string;
  password: string;
  confirmed: boolean;
}): Promise<{ sessionGeneration: number; revokedSessions: number }> {
  if (!input.confirmed) throw new AdminRecoveryError("未确认重设，数据库未修改。");
  assertNewPasswordLength(input.password);
  let passwordHash = "";
  const details = await withOfflineRecoveryDatabase({
    dataDirectory: input.dataDirectory,
    operation: "password",
    prepare: async () => {
      passwordHash = await hashPassword(input.password);
    },
    apply: (database, now, generation) => {
      const sessionGeneration = generation + 1;
      if (!Number.isSafeInteger(sessionGeneration)) {
        throw new AdminRecoveryError("会话版本超出有效范围，数据库未修改。");
      }
      const updated = database.prepare(`
        UPDATE admin_identity SET password_hash = ?, session_generation = ?, password_changed_at = ?, updated_at = ?
        WHERE singleton_key = 1 AND username = ?
      `).run(passwordHash, sessionGeneration, now, now, ADMIN_USERNAME);
      assertChangedOnce(updated.changes, "administrator password recovery");
      const revoked = revokeStoredSessions(database, now, "offline_password_recovery");

      // An expired owner must not resume writing after recovery.
      database.exec("DELETE FROM admin_auth_limits; DELETE FROM app_lease");
      if (database.prepare("SELECT 1 FROM admin_auth_limits UNION ALL SELECT 1 FROM app_lease LIMIT 1").get()) {
        throw new AdminRecoveryError("未能清除登录限制或旧租约，已回滚密码修改。");
      }
      return { session_generation: sessionGeneration, revoked_count: revoked };
    },
  });
  return { sessionGeneration: details.session_generation, revokedSessions: details.revoked_count };
}
