import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { AppDatabase } from "../src/database/database.ts";
import { RuntimeSettingsService, RuntimeSettingsStore, SettingsError } from "../src/settings/index.ts";
import { AlipayAccountStore, AlipayAccountService, AlipayAccountError, type AlipayAccountView } from "../src/alipay-accounts/index.ts";
import { IdentityService } from "../src/identity/service.ts";
import { createLocalBackup, restoreLocalBackup } from "../src/backup/repository.ts";
import { OrderService } from "../src/orders/service.ts";
import { keyMaster, privatePem, platformPem, nextPlatformPem, keyAudit } from "./application-key-fixture.ts";
import { seedHistoricalSandboxAccount } from "./historical-sandbox-fixture.ts";

const code="https://qr.alipay.com/account_test";
const edit=(account:AlipayAccountView,patch:Record<string,unknown>={})=>({
  revision:account.revision,name:account.name,enabled:account.enabled,code_payload:account.code_payload,
  environment:"PRODUCTION" as const,app_id:account.app_id,...patch,
});
async function withAccounts(test:(context:{db:AppDatabase;store:AlipayAccountStore;service:AlipayAccountService;directory:string})=>Promise<void>) {
  const directory=mkdtempSync(join(tmpdir(),"perpay-alipay-accounts-"));
  const db=await AppDatabase.open(join(directory,"state.sqlite3"));
  new RuntimeSettingsStore(db,keyMaster).initialize();
  const store=new AlipayAccountStore(db,keyMaster);
  const service=new AlipayAccountService({store,verifyProviderApplicationKey:async()=>undefined});
  try{await test({db,store,service,directory});}
  finally{db.close();assert.ok(resolve(directory).startsWith(resolve(tmpdir())));rmSync(directory,{recursive:true,force:true});}
}
const configured=(service:AlipayAccountService,name:string,appId:string)=>service.create({
  name,app_id:appId,code_payload:`https://qr.alipay.com/account_${appId}`,private_key:privatePem,platform_public_key:platformPem,
},keyAudit());

describe("Alipay account configuration",()=>{
  it("starts empty and keeps an unfinished account without making it available for orders",async()=>{
    await withAccounts(async({db,store,service})=>{
      assert.deepEqual(service.list(),[]);
      let account=await service.create({name:"工作室"},keyAudit());
      assert.equal(account.environment,"PRODUCTION");
      assert.equal(account.configured,false);
      assert.equal(account.application_public_key,null);
      account=await service.generateApplicationKey(account.id,{revision:account.revision},keyAudit());
      assert.ok(account.application_public_key);
      assert.equal(account.configured,false);
      account=await service.update(account.id,edit(account,{app_id:"studio",platform_public_key:platformPem,code_payload:code}),keyAudit());
      assert.equal(account.configured,true);
      assert.equal(store.snapshot(account.id).provider!.appId,"studio");
      assert.equal(JSON.stringify(account).includes("PRIVATE KEY"),false);
      assert.equal(db.integrityCheck().ok,true);
    });
  });
  it("keeps revisions, pause state, keys, and duplicate application checks local to each account",async()=>{
    await withAccounts(async({db,store,service})=>{
      const first=await configured(service,"主账号","app-a");
      const second=await configured(service,"备用","app-b");
      const updated=await service.update(first.id,edit(first,{enabled:false,name:"暂停账号"}),keyAudit());
      assert.equal(updated.revision,first.revision+1);
      assert.equal(updated.enabled,false);
      assert.ok(store.snapshot(first.id).provider);
      assert.deepEqual(service.get(second.id),second);
      await assert.rejects(service.update(first.id,edit(first),keyAudit()),error=>error instanceof AlipayAccountError&&error.code==="alipay_account_revision_conflict");
      await assert.rejects(configured(service,"重复","app-b"),error=>error instanceof AlipayAccountError&&error.code==="alipay_account_app_conflict");
      await assert.rejects(service.create({name:"沙箱",environment:"SANDBOX" as never,app_id:"app-b"},keyAudit()),/不支持沙箱接入/);
      const generations=store.generationViews();
      assert.equal(generations.length,2);
      assert.equal(generations.filter(generation=>generation.active).length,2);
      assert.ok(generations.some(generation=>generation.provider_account_key===second.provider_account_key));
      assert.equal(db.integrityCheck().ok,true);
    });
  });
  it("authenticates encrypted keys against the account identity",async()=>{
    await withAccounts(async({db,store,service})=>{
      const first=await configured(service,"A","cipher-a");
      const second=await configured(service,"B","cipher-b");
      db.write(connection=>{
        const encrypted=connection.prepare("SELECT * FROM alipay_account_secrets WHERE account_id=? AND secret_name='private_key'").get(first.id)!;
        connection.prepare("UPDATE alipay_account_secrets SET nonce=?,ciphertext=?,authentication_tag=? WHERE account_id=? AND secret_name='private_key'").run(encrypted.nonce!,encrypted.ciphertext!,encrypted.authentication_tag!,second.id);
      });
      assert.throws(()=>store.snapshot(second.id));
      assert.throws(()=>new RuntimeSettingsStore(db,keyMaster).initialize());
      assert.ok(store.snapshot(first.id).provider);
    });
  });
  it("rechecks key metadata even when the encrypted bytes and account revision stay the same", async () => {
    await withAccounts(async ({ db, store, service }) => {
      const { id } = await configured(service, "指纹", "metadata-check");
      const before = store.snapshot(id);
      for (const key of ["private_key", "public_key"]) {
        assert.throws(() => db.write(connection => {
          connection.prepare(`
            UPDATE alipay_account_secrets SET secret_fingerprint = ?
             WHERE account_id = ? AND secret_name = ?
          `).run("0".repeat(64), id, key);
          store.snapshots();
        }), /fingerprint is invalid/);
        assert.equal(store.snapshot(id), before);
      }
    });
  });

  it("refreshes collection timing without replacing the verified account key", async () => {
    await withAccounts(async ({ db, store, service }) => {
      const account = await configured(service, "计时", "updated-policy");
      const before = store.snapshot(account.id);
      const settings = new RuntimeSettingsStore(db, keyMaster);
      const policy = settings.collectionPolicy();
      const timeout = policy.timeout_milliseconds === 8_000 ? 9_000 : 8_000;
      settings.saveCollectionPolicy({ ...policy, timeout_milliseconds: timeout }, keyAudit());

      const after = store.snapshots().find(row => row.id === account.id)!;
      assert.equal(after.provider?.timeoutMilliseconds, timeout);
      assert.equal(before.provider?.timeoutMilliseconds, policy.timeout_milliseconds);
      assert.equal(after.revision, before.revision);
      assert.equal(after.applicationKey, before.applicationKey);
      assert.equal(store.snapshotById(account.id), after);
    });
  });

  it("revalidates a pending key when its stored ciphertext changes after a cache hit", async () => {
    await withAccounts(async ({ db, store, service }) => {
      const account = await configured(service, "待换钥", "pending-check");
      await service.regenerateApplicationKey(account.id, {
        revision: account.revision,
        change_id: randomUUID(),
        base_fingerprint: account.application_key_fingerprint!,
      }, keyAudit());
      assert.ok(store.snapshot(account.id).pendingApplicationKey);
      db.write(connection => connection.prepare(`
        UPDATE alipay_application_key_changes SET ciphertext = zeroblob(length(ciphertext))
        WHERE account_id = ? AND state = 'PENDING'
      `).run(account.id));
      assert.throws(() => store.snapshot(account.id), /could not be decrypted/);
      assert.throws(() => store.list(), /could not be decrypted/);
    });
  });

  it("keeps historical sandbox accounts readable without allowing checks, key changes or silent conversion",async()=>{
    await withAccounts(async({db,store,service})=>{
      const account=await configured(service,"历史账号","historic-app");
      await service.regenerateApplicationKey(account.id,{revision:account.revision,change_id:randomUUID(),base_fingerprint:account.application_key_fingerprint!},keyAudit());
      seedHistoricalSandboxAccount(db,account.id);
      const before=service.get(account.id);
      assert.equal(before.environment,"SANDBOX");
      assert.equal(before.configured,false);
      assert.ok(before.pending_application_key);
      let verifications=0;
      const guarded=new AlipayAccountService({store,verifyProviderApplicationKey:async()=>{verifications++;}});
      const unsupported=(error:unknown)=>error instanceof AlipayAccountError&&error.code==="alipay_account_not_configured"&&error.message.includes("已上线");
      await assert.rejects(guarded.update(account.id,edit(before),keyAudit()),unsupported);
      await assert.rejects(guarded.update(account.id,{...edit(before),environment:"SANDBOX" as never},keyAudit()),/不支持沙箱接入/);
      assert.throws(()=>store.update(account.id,before.revision,edit(before),keyAudit()),unsupported);
      await assert.rejects(guarded.generateApplicationKey(account.id,{revision:before.revision},keyAudit()),unsupported);
      await assert.rejects(guarded.regenerateApplicationKey(account.id,{revision:before.revision,change_id:randomUUID(),base_fingerprint:before.application_key_fingerprint!},keyAudit()),unsupported);
      await assert.rejects(guarded.activateApplicationKey(account.id,{revision:before.revision,change_id:before.pending_application_key!.change_id,platform_public_key:nextPlatformPem},keyAudit()),unsupported);
      assert.deepEqual(guarded.get(account.id),before);
      const check=await guarded.check(account.id);
      assert.equal(check.ok,false);
      assert.match(check.message,/已上线/);
      const checkAudit=db.read(connection=>connection.prepare("SELECT details_json FROM audit_events WHERE action='alipay_account.checked' AND subject_id=? ORDER BY sequence DESC LIMIT 1").get(account.id));
      assert.equal(JSON.parse(String(checkAudit?.details_json)).reason,check.message);
      assert.equal(verifications,0);
      assert.equal(store.snapshot(account.id).provider!.endpoint,"https://openapi-sandbox.dl.alipaydev.com");
      assert.equal(store.snapshot(account.id).providerAccountKey,before.provider_account_key);
      const settings=new RuntimeSettingsService({store:new RuntimeSettingsStore(db,keyMaster),alipayAccounts:guarded});
      assert.equal(settings.status().complete,false);
      assert.equal(settings.status().providerConfigured,false);
      assert.ok(store.generationViews().every(generation=>!generation.active));
      await guarded.discardApplicationKey(account.id,{revision:before.revision,change_id:before.pending_application_key!.change_id},keyAudit());
      assert.equal(guarded.get(account.id).pending_application_key,null);
      assert.equal(guarded.get(account.id).application_key_fingerprint,before.application_key_fingerprint);
      assert.equal(db.integrityCheck().ok,true);
    });
  });
  it("saves a configuration despite a failed check and records a retry result",async()=>{
    await withAccounts(async({db,store,service})=>{
      const account=await configured(service,"查询账号","check-app");
      const failing=new AlipayAccountService({store,verifyProviderApplicationKey:async()=>{throw new SettingsError("provider_application_key_verification_failed","连接失败。 当前密钥未更换。");}});
      const result=await failing.check(account.id);
      assert.equal(result.ok,false);
      assert.equal(result.message,"连接失败。");
      assert.equal(failing.get(account.id).configured,true);
      assert.deepEqual(failing.get(account.id).last_check,result);
      assert.equal((await service.check(account.id)).ok,true);
      const updated=await service.update(account.id,edit(account,{name:"重新命名"}),keyAudit());
      assert.equal(updated.last_check,null);
      assert.equal(db.integrityCheck().ok,true);
    });
  });
  it("retains active credentials while independently rotating two accounts",async()=>{
    await withAccounts(async({db,store,service})=>{
      const first=await configured(service,"A","rotate-a");
      const second=await configured(service,"B","rotate-b");
      const pendingA=await service.regenerateApplicationKey(first.id,{revision:first.revision,change_id:randomUUID(),base_fingerprint:first.application_key_fingerprint!},keyAudit());
      const pendingB=await service.regenerateApplicationKey(second.id,{revision:second.revision,change_id:randomUUID(),base_fingerprint:second.application_key_fingerprint!},keyAudit());
      assert.equal(pendingA.application_key_fingerprint,first.application_key_fingerprint);
      assert.notEqual(pendingA.pending_application_key!.fingerprint,pendingB.pending_application_key!.fingerprint);
      assert.deepEqual(await service.regenerateApplicationKey(first.id,{revision:first.revision,change_id:pendingA.pending_application_key!.change_id,base_fingerprint:first.application_key_fingerprint!},keyAudit()),pendingA);
      const failing=new AlipayAccountService({store,verifyProviderApplicationKey:async()=>{throw new SettingsError("provider_application_key_verification_failed","尚未生效");}});
      await assert.rejects(failing.activateApplicationKey(first.id,{revision:pendingA.revision,change_id:pendingA.pending_application_key!.change_id,platform_public_key:nextPlatformPem},keyAudit()));
      assert.deepEqual(service.get(first.id),pendingA);
      const activated=await service.activateApplicationKey(first.id,{revision:pendingA.revision,change_id:pendingA.pending_application_key!.change_id,platform_public_key:nextPlatformPem},keyAudit());
      assert.equal(activated.application_key_fingerprint,pendingA.pending_application_key!.fingerprint);
      assert.equal(activated.pending_application_key,null);
      assert.deepEqual(service.get(second.id),pendingB);
      await service.discardApplicationKey(second.id,{revision:pendingB.revision,change_id:pendingB.pending_application_key!.change_id},keyAudit());
      assert.equal(service.get(second.id).application_key_fingerprint,second.application_key_fingerprint);
      assert.equal(db.integrityCheck().ok,true);
    });
  });
  it("does not allow bypassing active-key rotation or saving an application key as the platform key",async()=>{
    await withAccounts(async({service})=>{
      const account=await configured(service,"A","safe-key-app");
      const draft=await service.create({name:"草稿"},keyAudit());
      const generated=await service.generateApplicationKey(draft.id,{revision:draft.revision},keyAudit());
      await assert.rejects(service.update(account.id,edit(account,{platform_public_key:account.application_public_key}),keyAudit()));
      assert.deepEqual(service.get(account.id),account);
      assert.ok(generated.application_public_key);
    });
  });
  it("deletes unused accounts while retaining immutable provider identity evidence",async()=>{
    await withAccounts(async({db,service})=>{
      const settings=new RuntimeSettingsService({store:new RuntimeSettingsStore(db,keyMaster),alipayAccounts:service});
      const account=await configured(service,"临时","delete-app");
      assert.equal(account.deletable,true);
      await service.remove(account.id,{revision:account.revision},keyAudit());
      assert.deepEqual(service.list(),[]);
      assert.equal(settings.status().complete,false);
      assert.equal(db.integrityCheck().ok,true);
    });
  });
  it("retains accounts used by sites or orders and blocks application changes while orders are unpaid",async()=>{
    await withAccounts(async({db,store,service})=>{
      const settings=new RuntimeSettingsStore(db,keyMaster);
      const account=await configured(service,"使用中的账号","used-app");
      const sites=settings.siteStore()!;
      const site=sites.create({operation_id:randomUUID(),configuration:{name:"测试网站",accepting_orders:true,notifications_enabled:false,
        notification_origin:null,return_origin:null,collection:{mode:"FIXED",accounts:[{account_id:account.id,weight:1}]},policy:sites.defaults().policy}},keyAudit());
      assert.equal(service.get(account.id).deletable,false);
      await assert.rejects(service.remove(account.id,{revision:account.revision},keyAudit()),error=>error instanceof AlipayAccountError&&error.code==="alipay_account_in_use");
      const orders=new OrderService(db,()=>settings.instanceSnapshot(),undefined,sites,undefined,{accounts:()=>store.snapshots()});
      orders.forSite(site.clientId).create({merchant_order_no:"account-guard",idempotency_key:"account-guard",amount_cents:1000,product_name:"账号保护测试"});
      await assert.rejects(service.update(account.id,edit(account,{app_id:"replacement-app"}),keyAudit()),error=>error instanceof SettingsError&&error.code==="provider_switch_blocked");
      const paused=await service.update(account.id,edit(account,{enabled:false}),keyAudit());
      assert.equal(paused.enabled,false);
      assert.ok(store.snapshot(account.id).provider);
      assert.equal(db.integrityCheck().ok,true);
    });
  });
  it("restores the account runtime when entering a configuration change fails",async()=>{
    await withAccounts(async({store,service})=>{
      const account=await configured(service,"A","pause-error-app");
      const restored:string[]=[];
      const failed=new AlipayAccountService({store,onMutationStarted:()=>{throw new Error("pause failed");},onApplied:id=>{restored.push(id);}});
      await assert.rejects(failed.update(account.id,edit(account,{name:"changed"}),keyAudit()),/pause failed/);
      assert.deepEqual(restored,[account.id]);
      assert.deepEqual(service.get(account.id),account);
    });
  });
  it("reports completion only when one enabled account has all required settings",async()=>{
    await withAccounts(async({db,service})=>{
      const settings=new RuntimeSettingsService({store:new RuntimeSettingsStore(db,keyMaster),alipayAccounts:service});
      await service.create({name:"只有二维码",code_payload:code},keyAudit());
      let account=await service.create({name:"只有应用",app_id:"partial",private_key:privatePem,platform_public_key:platformPem},keyAudit());
      assert.equal(settings.status().collectionConfigured,true);
      assert.equal(settings.status().providerConfigured,true);
      assert.equal(settings.status().complete,false);
      account=await service.update(account.id,edit(account,{code_payload:"https://qr.alipay.com/complete_account"}),keyAudit());
      assert.equal(settings.status().complete,true);
      await service.update(account.id,edit(account,{enabled:false}),keyAudit());
      assert.equal(settings.status().complete,false);
    });
  });
  it("restores account-scoped pending and active keys through the real backup workflow",async()=>{
    const directory=mkdtempSync(join(tmpdir(),"perpay-alipay-backup-"));
    const dataDirectory=join(directory,"data"),backupDirectory=join(directory,"backups");
    mkdirSync(dataDirectory);mkdirSync(backupDirectory);
    const path=join(dataDirectory,"perpay.sqlite3");
    let db:AppDatabase|null=await AppDatabase.open(path);
    try {
      new RuntimeSettingsStore(db,keyMaster).initialize();
      const service=new AlipayAccountService({store:new AlipayAccountStore(db,keyMaster)});
      const account=await configured(service,"备份账号","backup-app");
      const pending=await service.regenerateApplicationKey(account.id,{revision:account.revision,change_id:randomUUID(),base_fingerprint:account.application_key_fingerprint!},keyAudit());
      await new IdentityService(db).setupAdmin("a-test-only-backup-password");
      const config={dataDirectory,backupDirectory,intervalMilliseconds:86_400_000,keepCount:7,masterKey:keyMaster};
      const backup=await createLocalBackup(config);
      db.close();db=null;
      restoreLocalBackup(config,backup.name,backup.sha256,backup.instanceId);
      db=await AppDatabase.open(path,{masterKey:keyMaster});
      new RuntimeSettingsStore(db,keyMaster).initialize();
      assert.deepEqual(new AlipayAccountStore(db,keyMaster).view(account.id),pending);
      assert.equal(db.integrityCheck().ok,true);
    }finally{db?.close();assert.ok(resolve(directory).startsWith(resolve(tmpdir())));rmSync(directory,{recursive:true,force:true});}
  });
});
