import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { startApplication, type RunningApplication } from "../src/application.ts";
import { loadConfig } from "../src/config.ts";
import { createBackupCatalogProvider } from "../src/backup/catalog.ts";
import { createAsyncBackupHealthProvider, preflightRestore } from "../src/backup/health.ts";
import { createLocalBackup, listLocalBackupArtifacts } from "../src/backup/repository.ts";
import {
  inspectBackupHealth, inspectSchedulerProbe, recordSchedulerProbe, runBackupCommand, runTrackedCycle,
} from "../src/backup/runner.ts";
import { createApplicationHost } from "../src/maintenance/host.ts";
import { MaintenanceController } from "../src/maintenance/controller.ts";
import type { MaintenanceJob, MaintenanceState } from "../src/maintenance/model.ts";

const password = "local-only-restore-test";
function storage(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "perpay-backup-readiness-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const config = loadConfig({
    PERPAY_PUBLIC_URL: "http://localhost:6190",
    PERPAY_SETUP_TOKEN_ENABLED: "false",
    PERPAY_DATA_DIR: join(directory, "data"),
    PERPAY_BACKUP_DIR: join(directory, "backups"),
    PERPAY_SECRETS_DIR: join(directory, "keys"),
  });
  const backup = {
    dataDirectory: config.dataDir, backupDirectory: config.backupDir, masterKey: config.masterKey,
    intervalMilliseconds: 86_400_000, keepCount: 7,
  };
  return { config, backup, directory };
}

it("times first backup waiting from administrator setup even after restarting the application", async t => {
  const { config, backup } = storage(t);
  const app = await startApplication(config);
  try { await app.identity.setupAdmin(password); } finally { await app.close(); }
  const now = Date.now();
  assert.equal(inspectBackupHealth(backup, now).source_status, "ready");
  assert.equal(inspectBackupHealth(backup, now + 16 * 60_000).source_status, "first_backup_overdue");
});

it("does not count an empty instance, missing volume or stale scheduler receipt as protection", async t => {
  const { config, backup, directory } = storage(t);
  const app = await startApplication(config);
  try {
    assert.equal(inspectBackupHealth(backup, Date.now()).source_status, "uninitialized");
    await assert.rejects(runTrackedCycle(backup), /database_backup/);
    assert.equal(inspectBackupHealth(backup, Date.now()).last_success_at, null);
    const blank = await createLocalBackup(backup);
    await app.identity.setupAdmin(password);
    const verified = await runTrackedCycle(backup);
    const catalog = await createBackupCatalogProvider(config.backupDir, app.database.instanceId())();
    assert.equal(catalog.items.find(item => item.name === blank.name)?.restore_status, "uninitialized");
    assert.equal(catalog.items.find(item => item.name === verified.backup.name)?.restore_status, "candidate");
    const health = await createAsyncBackupHealthProvider(backup)();
    assert.equal(health.ok, true);
    const now = Date.now();
    assert.equal(inspectSchedulerProbe(backup, now).ok, false);
    recordSchedulerProbe(backup, health, now);
    assert.equal(inspectSchedulerProbe(backup, now).ok, true);
    assert.equal(inspectSchedulerProbe(backup, now + 301_000).ok, false);
    const other = { ...backup, dataDirectory: join(directory, "empty") };
    mkdirSync(other.dataDirectory);
    assert.equal(inspectSchedulerProbe(other, now).source_status, "missing");
    assert.equal(inspectSchedulerProbe(other, now).ok, false);
    writeFileSync(join(other.dataDirectory, "perpay.sqlite3"), "");
    assert.equal(inspectSchedulerProbe(other, now).source_status, "empty");
    assert.equal(inspectSchedulerProbe(other, now).ok, false);
    const environment = {
      PERPAY_DATA_DIR: config.dataDir, PERPAY_BACKUP_DIR: config.backupDir,
      PERPAY_MASTER_KEY: config.masterKey.toString("hex"),
    };
    assert.equal(await runBackupCommand(["check-restore", verified.backup.name, verified.backup.sha256], environment), 0);
    await assert.rejects(runBackupCommand(["check-restore", blank.name, blank.sha256], environment), /预检未通过/);
    await assert.rejects(preflightRestore(config.backupDir, verified.backup.name, verified.backup.sha256,
      app.database.instanceId(), Buffer.alloc(32, 42)), /预检未通过/);
  } finally { await app.close(); }
});

it("rejects pre-setup snapshots in the CLI even when preflight was skipped", async t => {
  const { config, backup } = storage(t);
  const app = await startApplication(config);
  const blank = await createLocalBackup(backup);
  try {
    await app.identity.setupAdmin(password);
    await runTrackedCycle(backup);
  } finally { await app.close(); }
  const environment = {
    PERPAY_DATA_DIR: config.dataDir, PERPAY_BACKUP_DIR: config.backupDir,
    PERPAY_MASTER_KEY: config.masterKey.toString("hex"),
  };
  const original = readFileSync(config.databasePath);
  const statePath = join(config.backupDir, "perpay-local-backup-state.json");
  const state = readFileSync(statePath);
  await assert.rejects(runBackupCommand([
    "restore", blank.name, blank.sha256, "--confirm-replace-current-database", "--rebuild-state",
  ], environment), error => error instanceof Error && error.cause instanceof Error &&
    /no administrator/.test(error.cause.message));
  assert.deepEqual(readFileSync(config.databasePath), original);
  assert.deepEqual(readFileSync(statePath), state);
  const listed = listLocalBackupArtifacts(config.backupDir).find(item => item.name === blank.name);
  assert.equal(listed?.status, "invalid");
  assert.match(listed?.error ?? "", /no administrator/);
});

it("drains a request that submits maintenance during shutdown before closing the database", async t => {
  const { config } = storage(t);
  const closed: Array<string | undefined> = [];
  const admit = Promise.withResolvers<void>();
  const host = await createApplicationHost(config, async maintenance => {
    const current = await startApplication(config, maintenance);
    await current.identity.setupAdmin(password);
    const login = await current.identity.login(password);
    const session = current.identity.authenticate(login.sessionToken)!;
    return {
      ...current,
      app: {
        async fetch() {
          await admit.promise;
          maintenance.start({ kind: "BACKUP", operation_id: randomUUID() }, { session, address: "127.0.0.1" });
          return new Response(null, { status: 202 });
        },
      },
      close() {
        closed.push(maintenance.state().latest?.status);
        return current.close();
      },
    };
  });
  const pending = host.fetch(new Request("http://localhost:6190/api/admin/v1/maintenance/jobs"));
  const first = host.close();
  const second = host.close();
  await new Promise<void>(resolve => setImmediate(resolve));
  admit.resolve();
  assert.equal((await pending).status, 202);
  await second;
  await host.maintenance.settled();
  assert.deepEqual(closed, ["SUCCEEDED"]);
  await first;
});

it("requires complete session invalidation and treats an empty worker rejection as failure", async t => {
  const { config } = storage(t);
  const app = await startApplication(config);
  try {
    await app.identity.setupAdmin(password);
    const login = await app.identity.login(password);
    const session = app.identity.authenticate(login.sessionToken)!;
    const observer = { session, address: "127.0.0.1" };
    const maintenance = new MaintenanceController({
      pause: async () => {},
      resume: async () => {},
      run: request => request.kind === "RESTORE" ? Promise.resolve({ requires_login: true }) : Promise.reject(),
    });
    const failed = maintenance.start({ kind: "BACKUP", operation_id: randomUUID() }, observer);
    await maintenance.settled();
    assert.equal(failed.status, "FAILED");

    maintenance.start({ kind: "RESTORE", operation_id: randomUUID(), name: "test", expected_sha256: "0".repeat(64) }, observer);
    await maintenance.settled();
    const db = app.database;
    db.write(connection => connection.exec(`CREATE TEMP TRIGGER skip BEFORE UPDATE OF revoked_at ON admin_sessions
      BEGIN SELECT RAISE(IGNORE); END`));
    assert.throws(() => maintenance.prepareDatabase(db));
    assert.ok(app.identity.authenticate(login.sessionToken));
    db.write(connection => connection.exec("DROP TRIGGER temp.skip"));
    maintenance.prepareDatabase(db);
    assert.equal(app.identity.authenticate(login.sessionToken), undefined);
  } finally { await app.close(); }
});

it("binds worker progress and the old session receipt to the restore that issued them", async t => {
  const { config } = storage(t);
  const app = await startApplication(config);
  try {
    await app.identity.setupAdmin(password);
    const { sessionToken } = await app.identity.login(password);
    const session = app.identity.authenticate(sessionToken)!;
    const observer = { session, address: "127.0.0.1" };
    let late: () => void;
    const controller = new MaintenanceController({
      pause: async () => {},
      run: async (request, progress) => {
        if (request.kind === "RESTORE") {
          late = () => progress("copying", "unexpected");
          throw Object.assign(new Error("restore failed"), { result: { requires_login: true } });
        }
        return { requires_login: true };
      },
      resume: async (): Promise<void> => {
        late();
        assert.equal(controller.state().latest?.stage, "resuming");
        assert.equal(controller.state().latest?.result?.requires_login, true);
      },
    });
    const jobs = new Request(config.publicOrigin + "/api/admin/v1/maintenance/jobs", {
      headers: { cookie: "perpay_session=" + sessionToken },
    });
    const receipt = () => controller.receiptResponse(jobs, () => observer.address, false);
    const restore = controller.start({
      kind: "RESTORE", operation_id: randomUUID(), name: "test", expected_sha256: "0".repeat(64),
    }, observer);
    await controller.settled();
    late!();
    assert.equal(restore.stage, "failed");
    assert.equal(restore.error, "restore failed");
    assert.equal(receipt()?.status, 200);
    controller.start({ kind: "BACKUP", operation_id: randomUUID() }, observer);
    await controller.settled();
    assert.equal(receipt(), null);
  } finally { await app.close(); }
});

for (const failReopen of [false, true]) {
  it(`keeps checkout online during preflight and reports ${failReopen ? "failed reopen" : "a new session after restore"}`, async t => {
    const { config, backup } = storage(t);
    let current: RunningApplication | undefined;
    let starts = 0;
    const host = await createApplicationHost(config, async maintenance => {
      if (++starts > 1 && failReopen) throw new Error("synthetic reopen failure");
      current = await startApplication(config, maintenance);
      return current;
    });
    try {
      assert.ok(current);
      await current.identity.setupAdmin(password);
      const snapshot = (await runTrackedCycle(backup)).backup;
      const jobs = "/api/admin/v1/maintenance/jobs";
      const login = async () => {
        const session = await current!.identity.login(password);
        return {
          origin: config.publicOrigin,
          "content-type": "application/json",
          "x-csrf-token": session.csrfToken,
          cookie: `perpay_session=${session.sessionToken}; perpay_csrf=${session.csrfToken}`,
        };
      };
      const headers = await login();
      const get = (path: string, auth?: Record<string, string>) => host.fetch(
        new Request(config.publicOrigin + path, auth ? { headers: auth } : {}),
      );
      const restore = async (digest: string) => {
        const response = await host.fetch(new Request(config.publicOrigin + jobs, {
          method: "POST", headers,
          body: JSON.stringify({ kind: "RESTORE", name: snapshot.name, expected_sha256: digest, operation_id: randomUUID() }),
        }));
        assert.equal(response.status, 202, await response.text());
        assert.equal(host.maintenance.paused, false);
        assert.equal((await get("/healthz")).status, 200);
        await host.maintenance.settled();
        return host.maintenance.state().latest!;
      };
      assert.equal((await restore("0".repeat(64))).status, "FAILED");
      assert.equal(starts, 1);
      assert.equal(host.maintenance.paused, false);
      const job = await restore(snapshot.sha256);
      assert.ok(job.result?.safety_backup_name, job.error ?? "missing safety snapshot");
      assert.equal(starts, 2);
      const receipt = await get(`${jobs}/${job.id}`, headers);
      assert.equal(receipt.status, 200);
      assert.equal((await receipt.json() as { data: MaintenanceJob }).data.result?.requires_login, true);
      if (failReopen) {
        assert.equal(job.stage, "recovery_required");
        for (const path of ["/healthz", "/readyz"]) {
          const response = await get(path);
          assert.equal(response.status, 503);
          assert.deepEqual(await response.json(), { status: "maintenance_failed", operation: "RESTORE" });
        }
        assert.equal((await get("/admin/")).status, 503);
      } else {
        assert.equal(job.status, "SUCCEEDED");
        assert.equal((await get("/healthz")).status, 200);
        const fresh = await login();
        const state = await (await get(jobs, fresh)).json() as { data: MaintenanceState };
        const detail = await (await get(`${jobs}/${job.id}`, fresh)).json() as { data: MaintenanceJob };
        assert.equal(state.data.latest?.result?.requires_login, false);
        assert.equal(detail.data.result?.requires_login, false);
      }
    } finally { await host.close(); }
  });
}

it("avoids opening a backup when a WAL appears while CLI health is hashing it", async t => {
  const { config, backup } = storage(t);
  const app = await startApplication(config);
  try { await app.identity.setupAdmin(password); } finally { await app.close(); }
  const { backup: snapshot } = await runTrackedCycle(backup);
  const path = join(config.backupDir, snapshot.name);
  const original = fs.createReadStream;
  fs.createReadStream = (file, options) => {
    const stream = original(file, options);
    if (file === path) stream.once("end", () => writeFileSync(path + "-wal", "pending"));
    return stream;
  };
  syncBuiltinESMExports();
  try {
    const code = await runBackupCommand(["health"], {
      PERPAY_DATA_DIR: config.dataDir,
      PERPAY_BACKUP_DIR: config.backupDir,
    });
    assert.equal(code, 1);
    assert.equal(readFileSync(path + "-wal", "utf8"), "pending");
    assert.equal(existsSync(path + "-shm"), false);
  } finally {
    fs.createReadStream = original;
    syncBuiltinESMExports();
  }
});

it("does not publish a healthy probe for a replacement made after verification", async t => {
  const { config, backup } = storage(t);
  const app = await startApplication(config);
  try {
    await app.identity.setupAdmin(password);
    const { backup: snapshot } = await runTrackedCycle(backup);
    const verified = await createAsyncBackupHealthProvider(backup)();
    assert.equal(verified.ok, true);
    const now = Date.now();
    assert.deepEqual(JSON.parse(JSON.stringify(verified)), {
      ...inspectBackupHealth(backup, now), content_verified_at: verified.content_verified_at,
    });

    // Same path and size, but different bytes and inode.
    const path = join(config.backupDir, snapshot.name);
    const replacement = path + ".replacement";
    const bytes = readFileSync(path);
    bytes.writeUInt8(bytes.readUInt8(bytes.length - 1) ^ 1, bytes.length - 1);
    writeFileSync(replacement, bytes, { mode: 0o600 });
    renameSync(replacement, path);
    recordSchedulerProbe(backup, verified, now);
    assert.equal(inspectSchedulerProbe(backup, now).ok, false);
  } finally { await app.close(); }
});
