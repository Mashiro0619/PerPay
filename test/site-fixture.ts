import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { BASELINE_V53_SQL } from "../src/database/baseline-v53.ts";
import { SiteStore } from "../src/sites/store.ts";

export function createSiteFixture() {
  const connection = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true, readBigInts: true });
  connection.exec(BASELINE_V53_SQL);
  connection.exec(`
    INSERT INTO alipay_accounts (
      account_id, revision, name, enabled, code_payload, environment, app_id,
      provider_account_key, created_at, updated_at, deleted_at
    ) VALUES (
      'default', 0, '默认收款账号', 1, 'https://qr.alipay.com/default-site-fixture',
      'PRODUCTION', NULL, NULL, 0, 0, NULL
    );
  `);
  const instanceId = (connection.prepare("SELECT value FROM system_metadata WHERE key = 'instance_id'").get() as { value: string }).value;
  const masterKey = randomBytes(32);
  const owner = {
    instanceId: () => instanceId,
    read<T>(callback: (database: DatabaseSync) => T): T { return callback(connection); },
    write<T>(callback: (database: DatabaseSync) => T): T {
      connection.exec("BEGIN IMMEDIATE");
      try { const result = callback(connection); connection.exec("COMMIT"); return result; }
      catch (error) { if (connection.isTransaction) connection.exec("ROLLBACK"); throw error; }
    },
  };
  return {
    connection,
    masterKey,
    instanceId,
    owner,
    migrate: (_key?: Uint8Array) => undefined,
    store: () => new SiteStore(owner, masterKey),
    close: () => connection.close(),
  };
}
