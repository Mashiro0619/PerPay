import { createHash, randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { auditChanges, auditContextAvailable, currentAuditContext } from "../audit/context.ts";
import type { DatabaseSync } from "node:sqlite";
import type { AppDatabase } from "../database/database.ts";
import { appendAuditEvent, IdentityTransaction } from "../database/identity-store.ts";
import { normalizeProviderIdentity } from "../ledger/model.ts";
import { RuntimeSecretCipher, type EncryptedSecret } from "../settings/crypto.ts";
import {
  parseProviderApplicationPrivateKey, parseProviderKeys, parsePlatformPublicKey,
  publicKeyFingerprint, providerEndpoint,
  isProductionProvider, PRODUCTION_PROVIDER_ENDPOINT,
  type ProviderApplicationKeyMaterial, type ProviderApplicationKeyChange, type ProviderSettings,
} from "../settings/model.ts";
import { SettingsError, type SettingsAuditContext } from "../settings/store.ts";
import { SettingsFieldError } from "../settings/validation.ts";
import { ALIPAY_ACCOUNT_GENERATION_PREFIX, AlipayAccountError, alipayAccountIdSchema, assertProductionAlipayEnvironment, type AlipayAccountSnapshot, type AlipayAccountView, type AlipayFixedAmountCode } from "./model.ts";
import { collectionCodeError, collectionCodeId } from "../shared/collection-code.ts";
import { verifyAlipayAccountSecrets } from "./integrity.ts";

type Int = number | bigint;
const ACCOUNT_AUDIT_FIELDS = ["name", "enabled", "code_payload", "environment", "app_id", "deleted", "private_key", "public_key", "pending_private_key", "fixed_amount_code_amounts"];
const accountAuditSnapshots = new AsyncLocalStorage<{ connection: DatabaseSync; before: Record<string, unknown> }>();
function hasFixedCodesTable(db: DatabaseSync): boolean {
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'alipay_account_fixed_codes'").get() !== undefined;
}
function normalizeFixedAmountCodes(codes: readonly AlipayFixedAmountCode[]): AlipayFixedAmountCode[] {
  return [...codes]
    .sort((left, right) => left.amount_cents - right.amount_cents)
    .map(code => ({ amount_cents: code.amount_cents, code_payload: code.code_payload }));
}
function readFixedAmountCodes(db: DatabaseSync, accountId: string): AlipayFixedAmountCode[] {
  if (!hasFixedCodesTable(db)) return [];
  const rows = db.prepare("SELECT amount_cents, code_payload FROM alipay_account_fixed_codes WHERE account_id = ? ORDER BY amount_cents, code_payload").all(accountId) as Array<{ amount_cents: Int; code_payload: string }>;
  return rows.map(row => ({ amount_cents: Number(row.amount_cents), code_payload: row.code_payload }));
}
function fixedCodeFingerprint(amountCents: number, codePayload: string): string {
  return createHash("sha256").update(`${amountCents}\0${codePayload}`, "utf8").digest("hex").slice(0, 16);
}
function fixedCodeDigest(codes: readonly AlipayFixedAmountCode[]): string {
  const hash = createHash("sha256");
  for (const code of codes) hash.update(`${code.amount_cents}\0${code.code_payload}\n`, "utf8");
  return hash.digest("hex").slice(0, 16);
}
function readFixedCodeAmountsSummary(db: DatabaseSync, accountId: string): {
  readonly count: number;
  readonly amounts: readonly number[];
  readonly fingerprints: readonly string[];
  readonly digest: string;
} {
  if (!hasFixedCodesTable(db)) return { count: 0, amounts: [], fingerprints: [], digest: fixedCodeDigest([]) };
  const rows = db.prepare("SELECT amount_cents, code_payload FROM alipay_account_fixed_codes WHERE account_id = ? ORDER BY amount_cents, code_payload").all(accountId) as Array<{ amount_cents: Int; code_payload: string }>;
  const codes = rows.map(row => ({ amount_cents: Number(row.amount_cents), code_payload: row.code_payload }));
  return {
    count: codes.length,
    amounts: codes.map(code => code.amount_cents),
    fingerprints: codes.map(code => fixedCodeFingerprint(code.amount_cents, code.code_payload)),
    digest: fixedCodeDigest(codes),
  };
}
function sameFixedAmountCodes(left: readonly AlipayFixedAmountCode[], right: readonly AlipayFixedAmountCode[]): boolean {
  return left.length === right.length && left.every((code, index) => {
    const other = right[index];
    return other !== undefined && other.amount_cents === code.amount_cents && other.code_payload === code.code_payload;
  });
}
function accountAuditView(db: DatabaseSync, id: string): Record<string, unknown> {
  const row = db.prepare("SELECT name, enabled, code_payload, environment, app_id, deleted_at FROM alipay_accounts WHERE account_id = ?").get(id);
  if (!row) return {};
  const view: Record<string, unknown> = { name: row.name, enabled: Number(row.enabled) === 1, code_payload: row.code_payload,
    environment: row.environment, app_id: row.app_id, deleted: row.deleted_at !== null, private_key: null, public_key: null,
    pending_private_key: null, fixed_amount_code_amounts: readFixedCodeAmountsSummary(db, id) };
  for (const entry of db.prepare("SELECT secret_name, secret_fingerprint FROM alipay_account_secrets WHERE account_id = ?").all(id)) {
    if (entry.secret_name === "private_key" || entry.secret_name === "public_key") view[entry.secret_name] = entry.secret_fingerprint;
  }
  view.pending_private_key = db.prepare("SELECT change_id FROM alipay_application_key_changes WHERE account_id = ? AND state = 'PENDING'").get(id)?.change_id ?? null;
  return view;
}
interface AccountRow {
  account_id:string; revision:Int; name:string; enabled:Int; code_payload:string|null;
  environment:"PRODUCTION"|"SANDBOX"; app_id:string|null; provider_account_key:string|null; created_at:Int; updated_at:Int;
}
interface SecretRow {secret_version:Int;cipher_version:Int;nonce:Uint8Array;ciphertext:Uint8Array;authentication_tag:Uint8Array;secret_fingerprint:string}
interface AccountSecretRow extends SecretRow {
  account_id: string;
  secret_name: string;
}

interface PrefetchedSnapshotData {
  readonly timing: ReturnType<AlipayAccountStore["timing"]>;
  readonly privateRow: SecretRow | null;
  readonly publicRow: SecretRow | null;
  readonly pendingRow: ChangeRow | null;
  readonly fixedAmountCodes?: readonly AlipayFixedAmountCode[] | undefined;
}

interface PrefetchedViewData {
  readonly sitesByAccount: ReadonlyMap<string, Array<{ client_id: string; name: string }>>;
  readonly checksByAccount: ReadonlyMap<string, { revision: number; ok: boolean; checked_at: number; message: string }>;
  readonly accountsWithHistory: ReadonlySet<string>;
}
interface ChangeRow {
  change_id:string;account_id:string;requested_revision:Int;base_fingerprint:string;new_fingerprint:string;
  provider_account_key:string|null;app_id:string|null;environment:"PRODUCTION"|"SANDBOX"|null;
  state:"PENDING"|"ACTIVATED"|"DISCARDED";created_at:Int;finished_revision:Int|null;
  cipher_version:Int;nonce:Uint8Array;ciphertext:Uint8Array;authentication_tag:Uint8Array;
}
export interface AccountWrite {
  readonly name:string;readonly enabled:boolean;readonly code_payload:string|null;readonly environment:"PRODUCTION"|"SANDBOX";
  readonly app_id:string|null;readonly platform_public_key?:string|null|undefined;readonly private_key?:string|undefined;
  readonly fixed_amount_codes?:readonly AlipayFixedAmountCode[]|undefined;
}
function encrypted(row: Pick<SecretRow,"cipher_version"|"nonce"|"ciphertext"|"authentication_tag">):EncryptedSecret {
  return {cipherVersion:Number(row.cipher_version) as 1,nonce:Buffer.from(row.nonce),ciphertext:Buffer.from(row.ciphertext),authenticationTag:Buffer.from(row.authentication_tag)};
}

interface CachedAccountSnapshot {
  readonly revision: number;
  readonly timingKey: string;
  readonly pendingKey: string;
  readonly privateSecret: SecretRow | null;
  readonly publicSecret: SecretRow | null;
  readonly snapshot: AlipayAccountSnapshot;
}

function sameSecretRow(a: SecretRow | null, b: SecretRow | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    Number(a.secret_version) === Number(b.secret_version) &&
    Number(a.cipher_version) === Number(b.cipher_version) &&
    a.secret_fingerprint === b.secret_fingerprint &&
    Buffer.from(a.nonce).equals(Buffer.from(b.nonce)) &&
    Buffer.from(a.ciphertext).equals(Buffer.from(b.ciphertext)) &&
    Buffer.from(a.authentication_tag).equals(Buffer.from(b.authentication_tag))
  );
}

export class AlipayAccountStore {
  readonly #database:AppDatabase;
  readonly #cipher:RuntimeSecretCipher;
  readonly #snapshotCache = new Map<string, CachedAccountSnapshot>();
  constructor(database:AppDatabase,masterKey:Uint8Array) {
    this.#database=database;
    this.#cipher=new RuntimeSecretCipher(masterKey,database.instanceId());
  }
  available():boolean { return this.#database.read(db=>Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='alipay_accounts' AND type='table'").get())); }
  #write<T>(id: string, operation: (db: DatabaseSync) => T): T {
    this.#snapshotCache.delete(id);
    try {
      return this.#database.write(db => accountAuditSnapshots.run({ connection: db, before: accountAuditView(db, id) }, () => operation(db)));
    } finally {
      this.#snapshotCache.delete(id);
    }
  }
  verifySecrets():void {this.#database.read(db=>verifyAlipayAccountSecrets(db,this.#cipher));}
  accountNames():ReadonlyMap<string,string> {
    return this.#database.read(db=>{
      const rows=db.prepare("SELECT account_id, name FROM alipay_accounts WHERE deleted_at IS NULL").all() as Array<{account_id:string;name:string}>;
      return new Map(rows.map(row=>[row.account_id,row.name]));
    });
  }
  snapshots():AlipayAccountSnapshot[] {
    return this.#database.read(db=>{
      const rows = db.prepare("SELECT * FROM alipay_accounts WHERE deleted_at IS NULL ORDER BY created_at,account_id").all() as unknown as AccountRow[];
      if (rows.length === 0) return [];
      const timing = this.#timing(db);
      const { secretsByAccount, pendingByAccount, fixedCodesByAccount } = this.#bulkSnapshotMetadata(db);
      return rows.map(row => {
        const secrets = secretsByAccount.get(row.account_id);
        return this.#snapshot(db, row, {
          timing,
          privateRow: secrets?.privateRow ?? null,
          publicRow: secrets?.publicRow ?? null,
          pendingRow: pendingByAccount.get(row.account_id) ?? null,
          fixedAmountCodes: fixedCodesByAccount.get(row.account_id) ?? [],
        });
      });
    });
  }
  snapshot(id:string):AlipayAccountSnapshot {return this.#database.read(db=>this.#snapshot(db,this.#row(db,id)));}
  snapshotById(id:string):AlipayAccountSnapshot|null {
    return this.#database.read(db=>{
      if (!alipayAccountIdSchema.safeParse(id).success) return null;
      const row = db.prepare("SELECT * FROM alipay_accounts WHERE account_id=? AND deleted_at IS NULL").get(id) as unknown as AccountRow | undefined;
      return row ? this.#snapshot(db, row) : null;
    });
  }
  keyChange(id:string,changeId:string):ProviderApplicationKeyChange|null {
    return this.#database.read(db=>{
      const row=db.prepare("SELECT * FROM alipay_application_key_changes WHERE account_id=? AND change_id=?").get(id,changeId) as unknown as ChangeRow|undefined;
      return row?this.#change(row):null;
    });
  }
  assertProviderSwitchAllowed(id:string,now=Date.now()):void {
    this.#database.read(db=>{
      if(db.prepare("SELECT 1 FROM payment_orders WHERE alipay_account_id=? AND checkout_status='OPEN' AND payment_status='UNPAID' AND expires_at>? LIMIT 1").get(id,now)) {
        throw new SettingsError("provider_switch_blocked","这个账号仍有未支付订单，请先处理这些订单再更换应用。");
      }
      if(db.prepare("SELECT 1 FROM ingest_runs AS run JOIN alipay_account_generations AS generation USING(provider_account_key) WHERE generation.account_id=? AND run.status='RUNNING' LIMIT 1").get(id)) {
        throw new SettingsError("provider_switch_blocked","这个账号正在查账，请稍后重试。");
      }
    });
  }
  list():AlipayAccountView[] {
    return this.#database.read(db=>{
      const rows = db.prepare("SELECT * FROM alipay_accounts WHERE deleted_at IS NULL ORDER BY created_at,account_id").all() as unknown as AccountRow[];
      if (rows.length === 0) return [];
      const timing = this.#timing(db);
      const { secretsByAccount, pendingByAccount, fixedCodesByAccount } = this.#bulkSnapshotMetadata(db);
      const viewData = this.#bulkViewMetadata(db);
      return rows.map(row => {
        const secrets = secretsByAccount.get(row.account_id);
        const snapshot = this.#snapshot(db, row, {
          timing,
          privateRow: secrets?.privateRow ?? null,
          publicRow: secrets?.publicRow ?? null,
          pendingRow: pendingByAccount.get(row.account_id) ?? null,
          fixedAmountCodes: fixedCodesByAccount.get(row.account_id) ?? [],
        });
        return this.#view(db, snapshot, viewData);
      });
    });
  }
  generationViews():Array<{provider_account_key:string;app_id:string;environment:"PRODUCTION"|"SANDBOX";activated_at:string;active:boolean}> {
    return this.#database.read(db=>{
      const rows=db.prepare(`SELECT generation.provider_account_key,binding.external_account_id,binding.provider_endpoint,
        generation.created_at,account.provider_account_key AS current_key FROM alipay_account_generations AS generation
        JOIN provider_account_bindings AS binding USING(provider_account_key) JOIN alipay_accounts AS account USING(account_id)
        ORDER BY generation.created_at,generation.provider_account_key`).all() as Array<{provider_account_key:string;external_account_id:string;provider_endpoint:string;created_at:Int;current_key:string|null}>;
      return rows.map(row=>({provider_account_key:row.provider_account_key,app_id:row.external_account_id,
        environment:row.provider_endpoint===providerEndpoint("SANDBOX")?"SANDBOX":"PRODUCTION",
        activated_at:new Date(Number(row.created_at)).toISOString(),active:row.current_key===row.provider_account_key&&row.provider_endpoint===PRODUCTION_PROVIDER_ENDPOINT}));
    });
  }
  view(id:string):AlipayAccountView {
    return this.#database.read(db=>this.#view(db,this.#snapshot(db,this.#row(db,id))));
  }
  #view(db:DatabaseSync,account:AlipayAccountSnapshot,prefetched?:PrefetchedViewData):AlipayAccountView {
    const id=account.id;
    const pending=account.pendingApplicationKey;
    const sites=prefetched ? (prefetched.sitesByAccount.get(id) ?? []) : this.#sites(db,id);
    const check=prefetched
      ? (() => {
          const entry = prefetched.checksByAccount.get(id);
          return entry && entry.revision === account.revision ? entry : undefined;
        })()
      : (() => {
          const row = db.prepare("SELECT ok,checked_at,message FROM alipay_account_checks WHERE account_id=? AND revision=?").get(id,account.revision) as {ok:Int;checked_at:Int;message:string}|undefined;
          return row ? { ok: Number(row.ok) === 1, checked_at: Number(row.checked_at), message: row.message } : undefined;
        })();
    const hasHistory = prefetched ? prefetched.accountsWithHistory.has(id) : this.#hasHistory(db,id);
    return {
      id,revision:account.revision,name:account.name,enabled:account.enabled,code_payload:account.codePayload,
      fixed_amount_codes:account.fixedAmountCodes,
      environment:account.environment,app_id:account.appId,platform_public_key:account.platformPublicKey,
      provider_account_key:account.providerAccountKey,configured:account.configured,
      application_public_key:account.applicationKey?.uploadPublicKey??null,application_key_fingerprint:account.applicationKey?.fingerprint??null,
      pending_application_key:pending?.key?{change_id:pending.changeId,public_key:pending.key.uploadPublicKey,fingerprint:pending.newFingerprint,
        app_id:pending.appId!,environment:pending.environment!,created_at:new Date(pending.createdAt).toISOString()}:null,
      sites,deletable:sites.length===0&&!hasHistory,
      last_check:check?{ok:check.ok,checked_at:new Date(check.checked_at).toISOString(),message:check.message}:null,
      created_at:new Date(account.createdAt).toISOString(),updated_at:new Date(account.updatedAt).toISOString(),
    };
  }
  create(input:AccountWrite & { readonly operation_id?: string | undefined },audit:SettingsAuditContext):AlipayAccountView {
    assertProductionAlipayEnvironment(input.environment);
    const id="alipay_"+(input.operation_id??randomUUID());
    const fixedCodes=normalizeFixedAmountCodes(input.fixed_amount_codes ?? []);
    // Canonical fields bind retries without retaining another copy of key material.
    const fingerprint=createHash("sha256").update(JSON.stringify({
      name:input.name,enabled:input.enabled,code_payload:input.code_payload,
      environment:input.environment,app_id:input.app_id,
      platform_public_key:input.platform_public_key??null,private_key:input.private_key??null,
      ...(fixedCodes.length>0?{fixed_amount_codes:fixedCodes}:{}),
    })).digest("hex");
    this.#write(id, db=>{
      if(input.operation_id) {
        const previous=db.prepare("SELECT details_json FROM audit_events WHERE subject_type='alipay_account' AND subject_id=? AND action='alipay_account.created' ORDER BY sequence LIMIT 1")
          .get(id) as {details_json:string}|undefined;
        if(previous) {
          if(JSON.parse(previous.details_json).creation_fingerprint!==fingerprint) throw new AlipayAccountError("alipay_account_creation_conflict","该创建操作已用于其他账号配置，请核对原请求。");
          this.#row(db,id); // A deleted account must never be recreated by a retry.
          return;
        }
      }
      this.#assertUnique(db,id,input);
      const now=Date.now();
      const providerKey=input.app_id?this.#newBinding(db,input,now):null;
      db.prepare(`INSERT INTO alipay_accounts(account_id,revision,name,enabled,code_payload,environment,app_id,provider_account_key,created_at,updated_at)
        VALUES (?,0,?,?,?,?,?,?,?,?)`).run(id,input.name,Number(input.enabled),input.code_payload,input.environment,input.app_id,providerKey,now,now);
      if(providerKey)this.#appendGeneration(db,id,providerKey,now);
      this.#saveCredentials(db,id,input,null,now);
      this.#replaceFixedCodes(db,id,fixedCodes,now);
      this.#snapshot(db,this.#row(db,id));
      this.#audit(db,id,audit,"alipay_account.created",0,{name:input.name,...(input.operation_id?{creation_fingerprint:fingerprint}:{})},now);
    });
    return this.view(id);
  }
  update(id:string,revision:number,input:AccountWrite,audit:SettingsAuditContext):AlipayAccountView {
    this.#write(id, db=>{
      const current=this.#snapshot(db,this.#revision(db,id,revision));
      assertProductionAlipayEnvironment(current.environment);
      assertProductionAlipayEnvironment(input.environment);
      this.#assertUnique(db,id,input);
      const identityChanged=current.appId!==input.app_id||current.environment!==input.environment;
      if(identityChanged&&current.pendingApplicationKey) throw new SettingsError("provider_application_key_change_pending","请先启用或放弃待启用密钥，再切换应用。");
      if(current.provider&&input.private_key&&!identityChanged&&parseProviderApplicationPrivateKey(input.private_key).fingerprint!==current.applicationKey?.fingerprint) {
        throw new SettingsError("provider_application_key_rotation_not_supported","请通过更换应用密钥流程更新正在使用的私钥。");
      }
      const now=Math.max(Date.now(),current.updatedAt);
      const providerKey=identityChanged?(input.app_id?this.#newBinding(db,input,now):null):current.providerAccountKey;
      db.prepare("UPDATE alipay_accounts SET revision=revision+1,name=?,enabled=?,code_payload=?,environment=?,app_id=?,provider_account_key=?,updated_at=? WHERE account_id=?").run(
        input.name,Number(input.enabled),input.code_payload,input.environment,input.app_id,providerKey,now,id,
      );
      if(identityChanged&&providerKey)this.#appendGeneration(db,id,providerKey,now);
      this.#saveCredentials(db,id,input,identityChanged?null:current,now);
      if(input.fixed_amount_codes!==undefined)this.#replaceFixedCodes(db,id,normalizeFixedAmountCodes(input.fixed_amount_codes),now);
      if(identityChanged&&input.platform_public_key===undefined) db.prepare("DELETE FROM alipay_account_secrets WHERE account_id=? AND secret_name='public_key'").run(id);
      this.#snapshot(db,this.#row(db,id));
      this.#audit(db,id,audit,"alipay_account.updated",revision+1,{name:input.name,enabled:input.enabled},now);
    });
    return this.view(id);
  }
  remove(id:string,revision:number,audit:SettingsAuditContext):void {
    this.#write(id, db=>{
      const current=this.#revision(db,id,revision);
      if(this.#sites(db,id).length||this.#hasHistory(db,id)) throw new AlipayAccountError("alipay_account_in_use","这个账号仍被网站或收款记录使用，不能删除。可以暂停接收新订单。");
      const now=Math.max(Date.now(),Number(current.updated_at));
      db.prepare("DELETE FROM alipay_account_checks WHERE account_id=?").run(id);
      db.prepare(`UPDATE alipay_application_key_changes SET state='DISCARDED',cipher_version=NULL,nonce=NULL,ciphertext=NULL,
        authentication_tag=NULL,finished_revision=?,finished_at=? WHERE account_id=? AND state='PENDING'`).run(revision+1,now,id);
      db.prepare("DELETE FROM alipay_account_secrets WHERE account_id=?").run(id);
      if(hasFixedCodesTable(db))db.prepare("DELETE FROM alipay_account_fixed_codes WHERE account_id=?").run(id);
      // Profiles and their provider links are immutable, including unused profiles
      // created by runtime initialization. Retain their account/generation owner.
      db.prepare(`UPDATE alipay_accounts SET revision=revision+1,enabled=0,code_payload=NULL,app_id=NULL,
        provider_account_key=NULL,updated_at=?,deleted_at=? WHERE account_id=?`).run(now,now,id);
      this.#audit(db,id,audit,"alipay_account.deleted",revision+1,{},now);
    });
  }
  saveInitialKey(id:string,revision:number,key:ProviderApplicationKeyMaterial,audit:SettingsAuditContext):AlipayAccountView {
    this.#write(id, db=>{
      const current=this.#snapshot(db,this.#revision(db,id,revision));
      assertProductionAlipayEnvironment(current.environment);
      if(current.applicationKey) throw new SettingsError("provider_application_key_change_conflict","此账号已有应用密钥，请使用更换应用密钥。");
      const now=Math.max(Date.now(),current.updatedAt);
      this.#secret(db,id,"private_key",key.privateKeyPem,key.fingerprint,now);
      this.#advance(db,id,now);
      this.#audit(db,id,audit,"alipay_account.application_key_generated",revision+1,{fingerprint:key.fingerprint},now);
    });
    return this.view(id);
  }
  prepareKeyChange(id:string,revision:number,changeId:string,baseFingerprint:string,key:ProviderApplicationKeyMaterial,audit:SettingsAuditContext):AlipayAccountView {
    this.#write(id, db=>{
      const current=this.#snapshot(db,this.#revision(db,id,revision));
      assertProductionAlipayEnvironment(current.environment);
      if(current.applicationKey?.fingerprint!==baseFingerprint) throw new SettingsError("provider_application_key_change_conflict","应用密钥已变化，请刷新后重试。");
      if(current.pendingApplicationKey) throw new SettingsError("provider_application_key_change_pending","此账号已有待启用密钥。");
      if(db.prepare("SELECT 1 FROM alipay_application_key_changes WHERE change_id=?").get(changeId)) throw new SettingsError("provider_application_key_change_conflict","这次换钥操作已经处理，请刷新后重试。");
      const now=Math.max(Date.now(),current.updatedAt);
      const active=current.provider!==null;
      const cipher=active?this.#cipher.encrypt(`alipay:${id}:key_change:${changeId}`,1,key.privateKeyPem):null;
      db.prepare("INSERT INTO alipay_application_key_changes VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(
        changeId,id,revision,baseFingerprint,key.fingerprint,current.providerAccountKey,current.appId,current.environment,active?"PENDING":"ACTIVATED",
        cipher?.cipherVersion??null,cipher?.nonce??null,cipher?.ciphertext??null,cipher?.authenticationTag??null,now,active?null:revision+1,active?null:now,
      );
      if(!active) this.#secret(db,id,"private_key",key.privateKeyPem,key.fingerprint,now);
      this.#advance(db,id,now);
      this.#audit(db,id,audit,active?"alipay_account.application_key_prepared":"alipay_account.application_key_regenerated",revision+1,{change_id:changeId,fingerprint:key.fingerprint},now);
    });
    return this.view(id);
  }
  finishKeyChange(id:string,revision:number,changeId:string,provider:ProviderSettings|null,audit:SettingsAuditContext):AlipayAccountView {
    this.#write(id, db=>{
      const current=this.#snapshot(db,this.#revision(db,id,revision));
      if(provider) assertProductionAlipayEnvironment(current.environment);
      const pending=current.pendingApplicationKey;
      if(!pending?.key||pending.changeId!==changeId||pending.providerAccountKey!==current.providerAccountKey||pending.baseFingerprint!==current.applicationKey?.fingerprint||pending.appId!==current.appId||pending.environment!==current.environment) {
        throw new SettingsError("provider_application_key_change_conflict","待启用密钥已经变化，请刷新后重试。");
      }
      if(provider&&(provider.applicationKeyFingerprint!==pending.newFingerprint||provider.appId!==current.appId||provider.environment!==current.environment)) throw new SettingsError("provider_application_key_change_conflict","验证结果与待启用密钥不匹配。");
      const now=Math.max(Date.now(),current.updatedAt);
      if(provider) {
        this.#secret(db,id,"private_key",pending.key.privateKeyPem,pending.key.fingerprint,now);
        this.#secret(db,id,"public_key",provider.publicKeyPem,provider.platformKeyFingerprint,now);
      }
      db.prepare("UPDATE alipay_application_key_changes SET state=?,cipher_version=NULL,nonce=NULL,ciphertext=NULL,authentication_tag=NULL,finished_revision=?,finished_at=? WHERE change_id=? AND account_id=?").run(provider?"ACTIVATED":"DISCARDED",revision+1,now,changeId,id);
      this.#advance(db,id,now);
      this.#audit(db,id,audit,provider?"alipay_account.application_key_activated":"alipay_account.application_key_discarded",revision+1,{change_id:changeId},now);
    });
    return this.view(id);
  }
  recordCheck(id:string,revision:number,ok:boolean,message:string,now:number):void {
    this.#write(id, db=>{
      const account=db.prepare("SELECT revision FROM alipay_accounts WHERE account_id=? AND deleted_at IS NULL").get(id) as {revision:Int}|undefined;
      if(!account||Number(account.revision)!==revision)return;
      db.prepare("INSERT INTO alipay_account_checks VALUES (?,?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET revision=excluded.revision,ok=excluded.ok,checked_at=excluded.checked_at,message=excluded.message").run(id,revision,Number(ok),now,message);
      if (auditContextAvailable(db)) {
        const scope = currentAuditContext();
        appendAuditEvent(db, { occurredAt: now, actorType: scope?.actorType ?? "SYSTEM", actorId: scope?.actorId ?? undefined,
          action: "alipay_account.checked", outcome: ok ? "SUCCESS" : "FAILURE", subjectType: "alipay_account", subjectId: id,
          context: { siteId: null, siteName: null }, details: { revision, connected: ok, reason: message } });
      }
    });
  }
  timing():Omit<Parameters<typeof parseProviderKeys>[0],"environment"|"appId"|"privateKey"|"publicKey"> {
    return this.#database.read(db=>this.#timing(db));
  }
  #timing(db:DatabaseSync) {
    const row=db.prepare("SELECT * FROM runtime_configuration WHERE singleton_key=1").get()!;
    return {timeoutMilliseconds:Number(row.provider_timeout_milliseconds),scanIntervalMilliseconds:Number(row.provider_scan_interval_milliseconds),
      activeScanIntervalMilliseconds:Number(row.provider_active_scan_interval_milliseconds),minimumScanIntervalMilliseconds:Number(row.provider_minimum_scan_interval_milliseconds),
      safetyLagMilliseconds:Number(row.provider_safety_lag_milliseconds),maximumSuccessAgeMilliseconds:Number(row.provider_maximum_success_age_milliseconds)};
  }
  #row(db:DatabaseSync,id:string):AccountRow {
    alipayAccountIdSchema.parse(id);
    const row=db.prepare("SELECT * FROM alipay_accounts WHERE account_id=? AND deleted_at IS NULL").get(id) as unknown as AccountRow|undefined;
    if(!row)throw new AlipayAccountError("alipay_account_not_found","没有找到这个支付宝账号。");
    return row;
  }
  #revision(db:DatabaseSync,id:string,revision:number):AccountRow {
    const row=this.#row(db,id);
    if(Number(row.revision)!==revision)throw new AlipayAccountError("alipay_account_revision_conflict","账号设置已变化，请刷新后重试。");
    return row;
  }
  #bulkSnapshotMetadata(db:DatabaseSync): {
    secretsByAccount: Map<string, { privateRow: SecretRow | null; publicRow: SecretRow | null }>;
    pendingByAccount: Map<string, ChangeRow>;
    fixedCodesByAccount: Map<string, AlipayFixedAmountCode[]>;
  } {
    const secretsByAccount = new Map<string, { privateRow: SecretRow | null; publicRow: SecretRow | null }>();
    const secretRows = db.prepare(
      "SELECT account_id, secret_name, secret_version, cipher_version, nonce, ciphertext, authentication_tag, secret_fingerprint FROM alipay_account_secrets",
    ).all() as unknown as AccountSecretRow[];
    for (const row of secretRows) {
      let bucket = secretsByAccount.get(row.account_id);
      if (!bucket) {
        bucket = { privateRow: null, publicRow: null };
        secretsByAccount.set(row.account_id, bucket);
      }
      if (row.secret_name === "private_key") bucket.privateRow = row;
      else if (row.secret_name === "public_key") bucket.publicRow = row;
    }
    const pendingByAccount = new Map<string, ChangeRow>();
    const pendingRows = db.prepare(
      "SELECT * FROM alipay_application_key_changes WHERE state='PENDING'",
    ).all() as unknown as ChangeRow[];
    for (const row of pendingRows) {
      pendingByAccount.set(row.account_id, row);
    }
    const fixedCodesByAccount = new Map<string, AlipayFixedAmountCode[]>();
    if (hasFixedCodesTable(db)) {
      const fixedRows = db.prepare(
        "SELECT account_id, amount_cents, code_payload FROM alipay_account_fixed_codes ORDER BY account_id, amount_cents",
      ).all() as Array<{ account_id: string; amount_cents: Int; code_payload: string }>;
      for (const row of fixedRows) {
        let list = fixedCodesByAccount.get(row.account_id);
        if (!list) {
          list = [];
          fixedCodesByAccount.set(row.account_id, list);
        }
        list.push({ amount_cents: Number(row.amount_cents), code_payload: row.code_payload });
      }
    }
    return { secretsByAccount, pendingByAccount, fixedCodesByAccount };
  }
  #bulkViewMetadata(db:DatabaseSync): PrefetchedViewData {
    const sitesByAccount = new Map<string, Array<{ client_id: string; name: string }>>();
    const siteRows = db.prepare(
      `SELECT DISTINCT json_extract(account.value,'$.account_id') AS account_id,
              site.client_id, json_extract(site.configuration,'$.name') AS name, site.created_at
         FROM sites AS site, json_each(site.configuration,'$.collection.accounts') AS account
        WHERE site.deleted_at IS NULL
        ORDER BY site.created_at, site.client_id`,
    ).all() as Array<{ account_id: string; client_id: string; name: string }>;
    for (const row of siteRows) {
      if (typeof row.account_id !== "string") continue;
      let list = sitesByAccount.get(row.account_id);
      if (!list) {
        list = [];
        sitesByAccount.set(row.account_id, list);
      }
      list.push({ client_id: row.client_id, name: row.name });
    }
    const checksByAccount = new Map<string, { revision: number; ok: boolean; checked_at: number; message: string }>();
    const checkRows = db.prepare(
      "SELECT account_id, revision, ok, checked_at, message FROM alipay_account_checks",
    ).all() as Array<{ account_id: string; revision: Int; ok: Int; checked_at: Int; message: string }>;
    for (const row of checkRows) {
      checksByAccount.set(row.account_id, {
        revision: Number(row.revision),
        ok: Number(row.ok) === 1,
        checked_at: Number(row.checked_at),
        message: row.message,
      });
    }
    const accountsWithHistory = new Set<string>();
    const hasArchivedLedger = db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'archived_ledger_keys'")
      .get() !== undefined;
    const historyRows = db.prepare(
      `SELECT DISTINCT alipay_account_id AS account_id FROM payment_orders WHERE alipay_account_id IS NOT NULL
       UNION
       SELECT DISTINCT generation.account_id AS account_id
         FROM ledger_entries AS entry
         JOIN alipay_account_generations AS generation USING(provider_account_key)` +
      (hasArchivedLedger
        ? `
       UNION
       SELECT DISTINCT generation.account_id AS account_id
         FROM archived_ledger_keys AS archived
         JOIN alipay_account_generations AS generation USING(provider_account_key)`
        : ""),
    ).all() as Array<{ account_id: string }>;
    for (const row of historyRows) {
      if (typeof row.account_id === "string") accountsWithHistory.add(row.account_id);
    }
    return { sitesByAccount, checksByAccount, accountsWithHistory };
  }
  #snapshot(db:DatabaseSync,row:AccountRow,prefetched?:PrefetchedSnapshotData):AlipayAccountSnapshot {
    const timing=prefetched?.timing??this.#timing(db);
    const timingKey=`${timing.timeoutMilliseconds}:${timing.scanIntervalMilliseconds}:${timing.activeScanIntervalMilliseconds}:${timing.minimumScanIntervalMilliseconds}:${timing.safetyLagMilliseconds}:${timing.maximumSuccessAgeMilliseconds}`;
    const privateRow=prefetched ? prefetched.privateRow : ((db.prepare("SELECT * FROM alipay_account_secrets WHERE account_id=? AND secret_name='private_key'").get(row.account_id) as unknown as SecretRow|undefined)??null);
    const publicRow=prefetched ? prefetched.publicRow : ((db.prepare("SELECT * FROM alipay_account_secrets WHERE account_id=? AND secret_name='public_key'").get(row.account_id) as unknown as SecretRow|undefined)??null);
    const pendingRow=prefetched ? prefetched.pendingRow : ((db.prepare("SELECT * FROM alipay_application_key_changes WHERE account_id=? AND state='PENDING'").get(row.account_id) as unknown as ChangeRow|undefined)??null);
    const fixedAmountCodes=prefetched?.fixedAmountCodes??readFixedAmountCodes(db,row.account_id);
    const pendingKey=pendingRow?`${pendingRow.change_id}:${pendingRow.new_fingerprint}:${Buffer.from(pendingRow.authentication_tag).toString("hex")}`:"";
    const revision=Number(row.revision);
    const cached=this.#snapshotCache.get(row.account_id);
    if (
      cached &&
      cached.revision===revision &&
      cached.timingKey===timingKey &&
      cached.pendingKey===pendingKey &&
      cached.snapshot.name===row.name &&
      cached.snapshot.enabled===(Number(row.enabled)===1) &&
      cached.snapshot.codePayload===row.code_payload &&
      sameFixedAmountCodes(cached.snapshot.fixedAmountCodes, fixedAmountCodes) &&
      cached.snapshot.environment===row.environment &&
      cached.snapshot.appId===row.app_id &&
      cached.snapshot.providerAccountKey===row.provider_account_key &&
      sameSecretRow(cached.privateSecret, privateRow) &&
      sameSecretRow(cached.publicSecret, publicRow)
    ) {
      return cached.snapshot;
    }
    const privateDecoded=privateRow?this.#decryptPrivateSecret(row.account_id,privateRow):null;
    const publicPem=publicRow?this.#decryptPublicSecret(row.account_id,publicRow):null;
    const applicationKey=privateDecoded?.key??null;
    const provider=privateDecoded&&publicPem&&row.app_id&&row.provider_account_key?parseProviderKeys({
      ...timing,environment:row.environment,appId:row.app_id,privateKey:privateDecoded.pem,publicKey:publicPem,
    }):null;
    const snapshot:AlipayAccountSnapshot={id:row.account_id,revision,name:row.name,enabled:Number(row.enabled)===1,codePayload:row.code_payload,
      fixedAmountCodes,environment:row.environment,appId:row.app_id,platformPublicKey:publicPem,providerAccountKey:row.provider_account_key,provider,
      configured:isProductionProvider(provider)&&row.code_payload!==null&&collectionCodeError(row.code_payload)===null,applicationKey,
      pendingApplicationKey:pendingRow?this.#change(pendingRow):null,
      createdAt:Number(row.created_at),updatedAt:Number(row.updated_at)};
    this.#snapshotCache.set(row.account_id, {
      revision,
      timingKey,
      pendingKey,
      privateSecret: privateRow,
      publicSecret: publicRow,
      snapshot,
    });
    return snapshot;
  }
  #change(row:ChangeRow):ProviderApplicationKeyChange {
    let key:ProviderApplicationKeyMaterial|null=null;
    if(row.state==="PENDING") {
      const plaintext=this.#cipher.decrypt(`alipay:${row.account_id}:key_change:${row.change_id}`,1,encrypted(row));
      try{key=parseProviderApplicationPrivateKey(plaintext.toString("utf8"));}finally{plaintext.fill(0);}
      if(key.fingerprint!==row.new_fingerprint)throw new Error("Alipay pending application key fingerprint is invalid");
    }
    return {changeId:row.change_id,requestedRevision:Number(row.requested_revision),baseFingerprint:row.base_fingerprint,newFingerprint:row.new_fingerprint,
      providerAccountKey:row.provider_account_key,appId:row.app_id,environment:row.environment,state:row.state,key,createdAt:Number(row.created_at),finishedRevision:row.finished_revision===null?null:Number(row.finished_revision)};
  }
  #decryptPrivateSecret(id:string,row:SecretRow):{pem:string;key:ProviderApplicationKeyMaterial} {
    const plaintext=this.#cipher.decrypt(`alipay:${id}:private_key`,Number(row.secret_version),encrypted(row));
    try {
      const pem=plaintext.toString("utf8");
      const key=parseProviderApplicationPrivateKey(pem);
      if(key.fingerprint!==row.secret_fingerprint)throw new Error("Alipay account key fingerprint is invalid");
      return {pem,key};
    }finally{plaintext.fill(0);}
  }
  #decryptPublicSecret(id:string,row:SecretRow):string {
    const plaintext=this.#cipher.decrypt(`alipay:${id}:public_key`,Number(row.secret_version),encrypted(row));
    try {
      const pem=plaintext.toString("utf8");
      const fingerprint=publicKeyFingerprint(parsePlatformPublicKey(pem).publicKey);
      if(fingerprint!==row.secret_fingerprint)throw new Error("Alipay account key fingerprint is invalid");
      return pem;
    }finally{plaintext.fill(0);}
  }
  #secret(db:DatabaseSync,id:string,purpose:"private_key"|"public_key",value:string,fingerprint:string,now:number):void {
    const current=db.prepare("SELECT secret_version FROM alipay_account_secrets WHERE account_id=? AND secret_name=?").get(id,purpose) as {secret_version:Int}|undefined;
    const version=Number(current?.secret_version??0)+1;
    const cipher=this.#cipher.encrypt(`alipay:${id}:${purpose}`,version,value);
    db.prepare(`INSERT INTO alipay_account_secrets VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(account_id,secret_name) DO UPDATE SET
      secret_version=excluded.secret_version,cipher_version=excluded.cipher_version,nonce=excluded.nonce,ciphertext=excluded.ciphertext,
      authentication_tag=excluded.authentication_tag,secret_fingerprint=excluded.secret_fingerprint,updated_at=excluded.updated_at`).run(
      id,purpose,version,cipher.cipherVersion,cipher.nonce,cipher.ciphertext,cipher.authenticationTag,fingerprint,now,
    );
  }
  #saveCredentials(db:DatabaseSync,id:string,input:AccountWrite,current:AlipayAccountSnapshot|null,now:number):void {
    if(input.private_key) {
      const key=parseProviderApplicationPrivateKey(input.private_key);
      this.#secret(db,id,"private_key",key.privateKeyPem,key.fingerprint,now);
    }
    if(input.platform_public_key===null)db.prepare("DELETE FROM alipay_account_secrets WHERE account_id=? AND secret_name='public_key'").run(id);
    else if(input.platform_public_key!==undefined) {
      const key=parsePlatformPublicKey(input.platform_public_key);
      const fingerprint=publicKeyFingerprint(key.publicKey);
      const privateRow=(db.prepare("SELECT * FROM alipay_account_secrets WHERE account_id=? AND secret_name='private_key'").get(id) as unknown as SecretRow|undefined)??null;
      const privateFingerprint=input.private_key
        ? parseProviderApplicationPrivateKey(input.private_key).fingerprint
        : current?.applicationKey?.fingerprint ?? (privateRow ? this.#decryptPrivateSecret(id,privateRow).key.fingerprint : null);
      if(privateFingerprint&&privateFingerprint===fingerprint)throw new SettingsFieldError("platform_public_key","这是应用公钥，请改填支付宝提供的支付宝公钥。","platform public key cannot be the application's public key");
      this.#secret(db,id,"public_key",key.publicKeyPem,fingerprint,now);
    }
  }
  #newBinding(db:DatabaseSync,input:AccountWrite,now:number):string {
    // Bind identity as soon as an App ID is saved; credentials may still be incomplete.
    const key=ALIPAY_ACCOUNT_GENERATION_PREFIX+randomUUID();
    const identity=normalizeProviderIdentity({providerAccountKey:key,providerKind:"alipay",endpoint:providerEndpoint(input.environment),externalAccountId:input.app_id!});
    db.prepare("INSERT INTO provider_account_bindings VALUES (?,?,?,?,?,?,?)").run(key,identity.providerKind,identity.endpoint,identity.externalAccountId,identity.identityFingerprintVersion,identity.identityFingerprint,now);
    return key;
  }
  #appendGeneration(db:DatabaseSync,id:string,key:string,now:number):void {
    const previous=db.prepare("SELECT max(created_at) AS created_at FROM alipay_account_generations WHERE account_id=?").get(id) as {created_at:Int|null};
    // This account-local logical time orders generations even within one clock
    // tick. Do not advance binding.bound_at: it defines the ledger scan window.
    const createdAt=Math.max(now,previous.created_at===null?0:Number(previous.created_at)+1);
    if(!Number.isSafeInteger(createdAt))throw new RangeError("Alipay account generation time is invalid");
    db.prepare("INSERT INTO alipay_account_generations VALUES (?,?,?)").run(key,id,createdAt);
  }
  #advance(db:DatabaseSync,id:string,now:number):void {db.prepare("UPDATE alipay_accounts SET revision=revision+1,updated_at=? WHERE account_id=?").run(now,id);}
  #replaceFixedCodes(db:DatabaseSync,id:string,codes:readonly AlipayFixedAmountCode[],now:number):void {
    if(!hasFixedCodesTable(db)) {
      if(codes.length>0)throw new Error("fixed amount codes require schema v56");
      return;
    }
    db.prepare("DELETE FROM alipay_account_fixed_codes WHERE account_id=?").run(id);
    const insert=db.prepare(`INSERT INTO alipay_account_fixed_codes(account_id,amount_cents,code_payload,created_at,updated_at)
      VALUES (?,?,?,?,?)`);
    for(const code of codes) {
      const result=insert.run(id,code.amount_cents,code.code_payload,now,now);
      if(Number(result.changes)!==1)throw new Error("fixed amount code insert changed unexpected rows");
    }
  }
  #assertUnique(db:DatabaseSync,id:string,input:AccountWrite):void {
    if(input.app_id&&db.prepare("SELECT 1 FROM alipay_accounts WHERE environment=? AND app_id=? AND account_id!=? AND deleted_at IS NULL").get(input.environment,input.app_id,id)) throw new AlipayAccountError("alipay_account_app_conflict","这个应用已用于另一个支付宝账号，请勿重复添加。");
    const fixedCodes=input.fixed_amount_codes!==undefined?normalizeFixedAmountCodes(input.fixed_amount_codes):readFixedAmountCodes(db,id);
    const codeId = input.code_payload === null ? null : collectionCodeId(input.code_payload);
    const fixedEntries=fixedCodes.map(code=>({amount_cents:code.amount_cents,id:collectionCodeId(code.code_payload)}));
    if(codeId!==null&&fixedEntries.some(entry=>entry.id===codeId)) {
      throw new SettingsFieldError("fixed_amount_codes","固定金额收款码不能与通用收款码使用同一个支付宝收款码。");
    }
    const seenFixedIds=new Set<string>();
    for(const entry of fixedEntries) {
      if(entry.id===null)continue;
      if(seenFixedIds.has(entry.id))throw new SettingsFieldError("fixed_amount_codes","同一账号内不能重复使用同一个支付宝收款码。");
      seenFixedIds.add(entry.id);
    }
    const accounts = db.prepare(`SELECT name, code_payload FROM alipay_accounts
      WHERE environment = ? AND account_id != ? AND deleted_at IS NULL AND code_payload IS NOT NULL`)
      .all(input.environment, id) as Array<{ name: string; code_payload: string }>;
    const otherFixed=hasFixedCodesTable(db)
      ? db.prepare(`SELECT account.name AS name, fixed.code_payload AS code_payload
          FROM alipay_account_fixed_codes AS fixed JOIN alipay_accounts AS account USING(account_id)
          WHERE account.environment = ? AND account.account_id != ? AND account.deleted_at IS NULL`)
          .all(input.environment, id) as Array<{ name: string; code_payload: string }>
      : [];
    if(codeId!==null) {
      const duplicate = accounts.find(account => collectionCodeId(account.code_payload) === codeId);
      if (duplicate) throw new SettingsFieldError("code_payload", `这个收款码已用于“${duplicate.name}”。更换应用请在该账号中操作。`);
      const duplicateFixed = otherFixed.find(account => collectionCodeId(account.code_payload) === codeId);
      if (duplicateFixed) throw new SettingsFieldError("code_payload", `这个收款码已用于“${duplicateFixed.name}”的固定金额收款码。更换应用请在该账号中操作。`);
    }
    for(const entry of fixedEntries) {
      if(entry.id===null)continue;
      const duplicateGeneral=accounts.find(account=>collectionCodeId(account.code_payload)===entry.id);
      if(duplicateGeneral)throw new SettingsFieldError("fixed_amount_codes",`固定金额收款码已用于“${duplicateGeneral.name}”。请更换收款码或收款账号。`);
      const duplicateFixed=otherFixed.find(account=>collectionCodeId(account.code_payload)===entry.id);
      if(duplicateFixed)throw new SettingsFieldError("fixed_amount_codes",`固定金额收款码已用于“${duplicateFixed.name}”。请更换收款码或收款账号。`);
    }
  }
  #sites(db:DatabaseSync,id:string):Array<{client_id:string;name:string}> {
    return db.prepare(`SELECT site.client_id,json_extract(site.configuration,'$.name') AS name FROM sites AS site
      WHERE site.deleted_at IS NULL AND EXISTS(SELECT 1 FROM json_each(site.configuration,'$.collection.accounts') AS account WHERE json_extract(account.value,'$.account_id')=?)
      ORDER BY site.created_at,site.client_id`).all(id) as Array<{client_id:string;name:string}>;
  }
  #hasHistory(db:DatabaseSync,id:string):boolean {
    const hasArchivedLedger = db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'archived_ledger_keys'")
      .get() !== undefined;
    if (hasArchivedLedger) {
      return Boolean(db.prepare(`SELECT 1 FROM payment_orders WHERE alipay_account_id=? UNION ALL
        SELECT 1 FROM ledger_entries AS entry JOIN alipay_account_generations AS generation USING(provider_account_key) WHERE generation.account_id=? UNION ALL
        SELECT 1 FROM archived_ledger_keys AS archived JOIN alipay_account_generations AS generation USING(provider_account_key) WHERE generation.account_id=? LIMIT 1`).get(id,id,id));
    }
    return Boolean(db.prepare(`SELECT 1 FROM payment_orders WHERE alipay_account_id=? UNION ALL
      SELECT 1 FROM ledger_entries AS entry JOIN alipay_account_generations AS generation USING(provider_account_key) WHERE generation.account_id=? LIMIT 1`).get(id,id));
  }
  #audit(db:DatabaseSync,id:string,audit:SettingsAuditContext,action:string,revision:number,details:Record<string,unknown>,now:number):void {
    const snapshot = accountAuditSnapshots.getStore();
    new IdentityTransaction(db).appendAudit({occurredAt:now,actorType:"ADMIN",actorId:audit.actorId,action,outcome:"SUCCESS",subjectType:"alipay_account",subjectId:id,
      requestId:audit.requestId,remoteAddressHash:audit.remoteAddressHash,details:{...details,revision},
      context: { siteId: null, siteName: null, changes: snapshot?.connection === db ? auditChanges(snapshot.before, accountAuditView(db, id), ACCOUNT_AUDIT_FIELDS) : [] }});
  }
}
