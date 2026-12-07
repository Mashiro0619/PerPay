import { ADMIN_USERNAME, IdentityReadTransaction, appendAuditEvent } from "../database/identity-store.ts";
import { hashPassword } from "./crypto.ts";
import { AdminRecoveryError, withOfflineRecoveryDatabase } from "./offline-recovery.ts";
import { assertNewPasswordLength } from "./service.ts";

export { AdminRecoveryError, assertRecoverable, assertSameFile, inspectFile } from "./offline-recovery.ts";

/** Offline only. Does not open AppDatabase, migrate, initialize keys, or run jobs. */
export async function recoverAdministratorPassword(input: {
  dataDirectory: string;
  password: string;
  confirmed: boolean;
}): Promise<{ sessionGeneration: number; revokedSessions: number }> {
  if (!input.confirmed) throw new AdminRecoveryError("未确认重设，数据库未修改。");
  assertNewPasswordLength(input.password);
  let passwordHash = "";
  return withOfflineRecoveryDatabase({
    dataDirectory: input.dataDirectory,
    lockOperation: "admin-password-recovery",
    integrityFailureMessage: "恢复后的完整性检查失败，已回滚密码修改。",
    prepare: async () => {
      passwordHash = await hashPassword(input.password);
    },
    apply: (database, now) => {
      const admin = new IdentityReadTransaction(database).adminIdentity()!;
      const sessionGeneration = admin.sessionGeneration + 1;
      if (!Number.isSafeInteger(sessionGeneration)) {
        throw new AdminRecoveryError("会话版本超出有效范围，数据库未修改。");
      }
      database.prepare(
        `UPDATE admin_identity SET password_hash = ?, session_generation = ?, password_changed_at = ?, updated_at = ?
          WHERE singleton_key = 1 AND username = ?`,
      ).run(passwordHash, sessionGeneration, now, now, ADMIN_USERNAME);
      const revoked = database.prepare(
        "UPDATE admin_sessions SET revoked_at = ?, revoke_reason = 'offline_password_recovery' WHERE revoked_at IS NULL",
      ).run(now);
      database.exec("DELETE FROM admin_auth_limits");
      // Invalidate an expired owner's token as well; it must not resume writing.
      database.exec("DELETE FROM app_lease");
      appendAuditEvent(database, {
        occurredAt: now, actorType: "SYSTEM", actorId: "offline-recovery",
        action: "admin.password_recover", outcome: "SUCCESS", subjectType: "administrator", subjectId: ADMIN_USERNAME,
        details: { session_generation: sessionGeneration, revoked_count: Number(revoked.changes) },
      });
      return { sessionGeneration, revokedSessions: Number(revoked.changes) };
    },
  });
}
