import type { DatabaseSync } from "node:sqlite";
import { alipayAccountIdSchema, MAX_FIXED_AMOUNT_CODES } from "./model.ts";
import { collectionCodeError, collectionCodeId } from "../shared/collection-code.ts";
import { RuntimeSecretCipher, type AlipayCipherSecretName } from "../settings/crypto.ts";
import { parseProviderApplicationPrivateKey, parsePlatformPublicKey, publicKeyFingerprint } from "../settings/model.ts";

/** Verify encrypted account material before startup or accepting a restore. */
export function verifyAlipayAccountSecrets(connection: DatabaseSync, cipher: RuntimeSecretCipher): void {
  if (!connection.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='alipay_accounts'").get()) return;
  type Row = {account_id:string;secret_name:string;secret_version:number|bigint;cipher_version:number|bigint;nonce:Uint8Array;ciphertext:Uint8Array;authentication_tag:Uint8Array;secret_fingerprint:string};
  const rows = connection.prepare(`SELECT account_id,secret_name,secret_version,cipher_version,nonce,ciphertext,authentication_tag,secret_fingerprint FROM alipay_account_secrets
    UNION ALL SELECT account_id,'key_change:'||change_id,1,cipher_version,nonce,ciphertext,authentication_tag,new_fingerprint FROM alipay_application_key_changes WHERE state='PENDING'`).all() as unknown as Row[];
  for (const row of rows) {
    const plaintext = cipher.decrypt(`alipay:${row.account_id}:${row.secret_name}` as AlipayCipherSecretName, Number(row.secret_version), {
      cipherVersion:Number(row.cipher_version) as 1,nonce:Buffer.from(row.nonce),ciphertext:Buffer.from(row.ciphertext),authenticationTag:Buffer.from(row.authentication_tag),
    });
    try {
      const pem = plaintext.toString("utf8");
      const fingerprint = row.secret_name === "public_key" ? publicKeyFingerprint(parsePlatformPublicKey(pem).publicKey) : parseProviderApplicationPrivateKey(pem).fingerprint;
      if (fingerprint !== row.secret_fingerprint) throw new Error("Alipay account key fingerprint is invalid");
    } finally { plaintext.fill(0); }
  }
}

export function countAlipayAccountDomainViolations(connection: DatabaseSync): number {
  if (!connection.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='alipay_accounts'").get()) return 0;
  let violations = 0;
  for (const account of connection.prepare("SELECT account_id,code_payload FROM alipay_accounts").all() as Array<{account_id:string;code_payload:string|null}>) {
    if (!alipayAccountIdSchema.safeParse(account.account_id).success) violations++;
  }
  const count = (sql: string) => Number((connection.prepare(sql).get() as {total:number|bigint}).total);
  violations += count(`SELECT count(*) AS total FROM alipay_accounts AS account WHERE account.provider_account_key IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM alipay_account_generations AS generation JOIN provider_account_bindings AS binding USING(provider_account_key)
    WHERE generation.account_id=account.account_id AND generation.provider_account_key=account.provider_account_key
    AND binding.external_account_id=account.app_id AND binding.provider_endpoint=CASE account.environment WHEN 'PRODUCTION' THEN 'https://openapi.alipay.com' ELSE 'https://openapi-sandbox.dl.alipaydev.com' END)`);
  violations += count(`SELECT count(*) AS total FROM alipay_application_key_changes AS change WHERE change.state='PENDING' AND NOT EXISTS (
    SELECT 1 FROM alipay_accounts AS account JOIN alipay_account_secrets AS secret ON secret.account_id=account.account_id AND secret.secret_name='private_key'
    WHERE account.account_id=change.account_id AND account.provider_account_key=change.provider_account_key AND account.app_id=change.app_id
    AND account.environment=change.environment AND secret.secret_fingerprint=change.base_fingerprint AND account.revision>change.requested_revision)`);
  violations += count(`SELECT CASE WHEN (EXISTS(SELECT 1 FROM alipay_account_secrets) OR EXISTS(SELECT 1 FROM alipay_application_key_changes WHERE state='PENDING'))
    AND NOT EXISTS(SELECT 1 FROM runtime_master_key_guard WHERE singleton_key=1) THEN 1 ELSE 0 END AS total`);
  violations += count(`SELECT count(*) AS total FROM payment_orders AS orders JOIN collection_profiles AS profile ON profile.profile_id=orders.collection_profile_id
    JOIN amount_slots AS slot ON slot.order_id=orders.order_id WHERE orders.alipay_account_id != profile.alipay_account_id OR slot.alipay_account_id != orders.alipay_account_id`);
  if (connection.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='alipay_account_fixed_codes'").get()) {
    type FixedCodeRow = { account_id: string; code_payload: string };
    type AccountCodeRow = { account_id: string; environment: string; code_payload: string | null; deleted_at: number | bigint | null };
    const fixedRows = connection.prepare("SELECT account_id, code_payload FROM alipay_account_fixed_codes").all() as unknown as FixedCodeRow[];
    const accounts = connection.prepare("SELECT account_id, environment, code_payload, deleted_at FROM alipay_accounts").all() as unknown as AccountCodeRow[];
    const accountsById = new Map(accounts.map(account => [account.account_id, account]));
    const fixedCounts = new Map<string, number>();
    const fixedIdsByAccount = new Map<string, Set<string>>();
    const codeHolders = new Map<string, { general: Set<string>; fixed: Set<string> }>();
    const holder = (environment: string, codeId: string) => {
      const key = `${environment}\u0000${codeId}`;
      let entry = codeHolders.get(key);
      if (!entry) { entry = { general: new Set(), fixed: new Set() }; codeHolders.set(key, entry); }
      return entry;
    };
    for (const account of accounts) {
      if (account.deleted_at !== null || account.code_payload === null) continue;
      const codeId = collectionCodeId(account.code_payload);
      if (codeId !== null) holder(account.environment, codeId).general.add(account.account_id);
    }
    for (const code of fixedRows) {
      const payload = String(code.code_payload);
      if (collectionCodeError(payload) !== null) violations++;
      fixedCounts.set(code.account_id, (fixedCounts.get(code.account_id) ?? 0) + 1);
      const account = accountsById.get(code.account_id);
      if (!account || account.deleted_at !== null) violations++;
      const codeId = collectionCodeId(payload);
      if (codeId === null) continue;
      let seen = fixedIdsByAccount.get(code.account_id);
      if (!seen) { seen = new Set(); fixedIdsByAccount.set(code.account_id, seen); }
      if (seen.has(codeId)) violations++;
      else seen.add(codeId);
      if (account && account.code_payload !== null && collectionCodeId(account.code_payload) === codeId) violations++;
      if (account && account.deleted_at === null) holder(account.environment, codeId).fixed.add(code.account_id);
    }
    for (const total of fixedCounts.values()) {
      if (total > MAX_FIXED_AMOUNT_CODES) violations++;
    }
    for (const entry of codeHolders.values()) {
      if (entry.fixed.size === 0) continue;
      const participants = new Set([...entry.general, ...entry.fixed]);
      if (participants.size > 1) violations += participants.size - 1;
    }
    if (connection.prepare("PRAGMA table_info(payment_orders)").all().some(column => column.name === "collection_code_fixed_amount_cents")) {
      violations += count(`SELECT count(*) AS total FROM payment_orders
        WHERE collection_code_fixed_amount_cents IS NOT NULL
          AND collection_code_fixed_amount_cents != payable_amount_cents`);
    }
  }
  if (connection.prepare("PRAGMA table_info(alipay_accounts)").all().some(column => column.name === "deleted_at")) {
    const hasArchivedLedger = connection.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='archived_ledger_keys'").get() !== undefined;
    violations += count(`SELECT count(*) AS total FROM alipay_accounts AS account WHERE account.deleted_at IS NOT NULL AND (
      EXISTS(SELECT 1 FROM alipay_account_secrets AS secret WHERE secret.account_id=account.account_id)
      OR EXISTS(SELECT 1 FROM alipay_application_key_changes AS change WHERE change.account_id=account.account_id AND change.state='PENDING')
      OR EXISTS(SELECT 1 FROM alipay_account_checks AS checks WHERE checks.account_id=account.account_id)
      OR EXISTS(SELECT 1 FROM payment_orders AS orders WHERE orders.alipay_account_id=account.account_id)
      OR EXISTS(SELECT 1 FROM ledger_entries AS entry JOIN alipay_account_generations AS generation USING(provider_account_key)
        WHERE generation.account_id=account.account_id)
      ${hasArchivedLedger ? `OR EXISTS(SELECT 1 FROM archived_ledger_keys AS archived JOIN alipay_account_generations AS generation USING(provider_account_key)
        WHERE generation.account_id=account.account_id)` : ""})`);
  }
  return violations;
}
