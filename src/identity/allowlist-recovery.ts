import type { DatabaseSync } from "node:sqlite";

import { ADMIN_USERNAME, appendAuditEvent } from "../database/identity-store.ts";
import { readRecoverableAdminAccess } from "../settings/admin-access.ts";
import {
  AdminRecoveryError,
  assertRecoverable,
  withOfflineRecoveryDatabase,
} from "./offline-recovery.ts";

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
    lockOperation: "admin-allowlist-recovery",
    integrityFailureMessage: "恢复后的完整性检查失败，已回滚白名单修改。",
    validate: assertAllowlistRecoverable,
    apply: (database, now) => {
      const row = database
        .prepare("SELECT admin_access FROM runtime_configuration WHERE singleton_key = 1")
        .get() as { admin_access: string };
      const access = JSON.parse(row.admin_access);
      database
        .prepare(
          "UPDATE runtime_configuration SET admin_access = ?, revision = revision + 1, updated_at = max(updated_at, ?) WHERE singleton_key = 1",
        )
        .run(JSON.stringify({ ...access, enabled: false }), now);
      appendAuditEvent(database, {
        occurredAt: now,
        actorType: "SYSTEM",
        actorId: "offline-recovery",
        action: "admin.allowlist_disabled",
        outcome: "SUCCESS",
        subjectType: "administrator",
        subjectId: ADMIN_USERNAME,
        details: { enabled: false },
      });
    },
  });
}

function assertAllowlistRecoverable(database: DatabaseSync): void {
  assertRecoverable(database, { allowRecoverableAdminAccess: true });
  try {
    readRecoverableAdminAccess(database);
  } catch {
    throw new AdminRecoveryError(
      "白名单配置无效或数据库版本不支持白名单。请使用匹配实例的镜像版本，未作修改。",
    );
  }
}
