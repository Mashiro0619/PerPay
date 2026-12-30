import assert from "node:assert/strict";
import fs, { mkdtempSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { searchRows } from "../src/database/search.ts";
import { AppDatabase, DatabaseLeaseUnavailable } from "../src/database/database.ts";
import { acquireDatabaseMaintenanceLock } from "../src/database/maintenance-lock.ts";

async function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "perpay-runtime-lease-"));
  const path = join(directory, "db.sqlite3");
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const lost = t.mock.fn(() => {});
  const db = await AppDatabase.open(path, { onLeaseLost: lost });
  const other = new DatabaseSync(path);
  t.after(() => {
    other.close();
    db.close();
    t.mock.timers.reset();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const lease = () => other.prepare("SELECT owner_token, expires_at FROM app_lease WHERE lease_key = 1").get();
  const expire = () => other.prepare("UPDATE app_lease SET expires_at = ? WHERE lease_key = 1").run(Date.now() - 100);
  return { path, db, other, lost, lease, expire };
}

describe("runtime database lease", () => {
  for (const first of ["read", "write", "heartbeat"] as const) {
    it(`renews only the original owner's expired lease when ${first} runs first`, async t => {
      const { db, lost, lease, expire } = await fixture(t);
      const owner = lease()!.owner_token;
      expire();
      assert.equal(db.probeHealth().result, "database_lease_lost");
      assert.ok(Number(lease()!.expires_at) <= Date.now(), "health probes must not write");
      if (first === "heartbeat") t.mock.timers.tick(10_000);
      else db[first](() => assert.ok(Number(lease()!.expires_at) > Date.now()));
      assert.equal(lease()!.owner_token, owner);
      assert.equal(db.health().ok, true);
      assert.equal(lost.mock.callCount(), 0);
    });
  }

  it("does not renew or admit work under maintenance, then rechecks ownership", async t => {
    const { db, path, lease, expire, lost } = await fixture(t);
    expire();
    const previous = lease();
    const lock = acquireDatabaseMaintenanceLock(path, "test", Date.now());
    try {
      t.mock.timers.tick(10_000);
      assert.throws(() => db.write(() => assert.fail()), /maintenance is in progress/);
      assert.deepEqual(lease(), previous);
      assert.equal(db.probeHealth().result, "database_maintenance_in_progress");
    } finally { lock.release(); }
    assert.equal(db.read(() => true), true);
    assert.equal(db.health().ok, true);
    assert.equal(lost.mock.callCount(), 0);
  });

  it("does not overwrite a takeover between the initial read and the SQLite write lock", async t => {
    const { db, other, expire, lease, lost } = await fixture(t);
    const connection = db.read(c => c);
    const exec = connection.exec.bind(connection);
    expire();
    let intercepted = false;
    t.mock.method(connection, "exec", (sql: string) => {
      if (!intercepted && sql === "BEGIN IMMEDIATE") {
        intercepted = true;
        other.exec("UPDATE app_lease SET owner_token = 'replacement' WHERE lease_key = 1");
      }
      exec(sql);
    });
    assert.throws(() => db.write(() => assert.fail()), /database lease lost/);
    assert.equal(intercepted, true);
    assert.equal(connection.isTransaction, false);
    assert.throws(() => db.read(() => assert.fail()), /database lease lost/);
    t.mock.timers.tick(30_000);
    assert.equal(lost.mock.callCount(), 1);
    db.close();
    assert.equal(lease()!.owner_token, "replacement");
    assert.ok(Number(lease()!.expires_at) <= Date.now());
  });

  it("withholds a completed background read if the database path can no longer be verified", async t => {
    const { db, path, lost } = await fixture(t);
    const stop = db.retainReader();
    const stat = fs.statSync;
    let checks = 0;
    const hook = t.mock.method(fs, "statSync", (...args: Parameters<typeof stat>) => {
      if (args[0] === path && ++checks === 2) throw Object.assign(new Error("path is gone"), { code: "ENOENT" });
      return stat(...args);
    });
    syncBuiltinESMExports();
    try {
      await assert.rejects(db.read(c => searchRows(c, "SELECT 1", [], new AbortController().signal)),
        DatabaseLeaseUnavailable);
      assert.equal(checks, 2);
      assert.equal(lost.mock.callCount(), 1);
      assert.throws(() => db.write(() => assert.fail()), /database lease lost/);
    } finally {
      hook.mock.restore();
      syncBuiltinESMExports();
      await stop();
    }
  });

  it("never recreates a missing lease at runtime", async t => {
    const { db, other, lease, lost } = await fixture(t);
    other.exec("DELETE FROM app_lease");
    t.mock.timers.tick(10_000);
    assert.equal(lost.mock.callCount(), 1);
    assert.throws(() => db.write(() => assert.fail()), /database lease lost/);
    assert.equal(lease(), undefined);
  });

  it("keeps a live lease on contention and retries an expired lease outside the request", async t => {
    const { db, other, lost, expire } = await fixture(t);
    const connection = db.read(c => c);
    other.exec("BEGIN IMMEDIATE");
    t.mock.timers.tick(10_000);
    assert.equal(db.probeHealth().ok, true);
    other.exec("ROLLBACK");
    expire();
    other.exec("BEGIN IMMEDIATE");
    assert.throws(() => db.read(() => assert.fail()), /could not be verified/);
    assert.equal(Number(connection.prepare("PRAGMA busy_timeout").get()!.timeout), 5000);
    assert.throws(() => db.write(() => assert.fail()), /renewal pending/);
    other.exec("ROLLBACK");
    t.mock.timers.tick(1_000);
    assert.equal(db.health().ok, true);
    assert.equal(lost.mock.callCount(), 0);
  });

  it("bounds expired retries and never resumes a fenced process", async t => {
    const { db, other, lost, expire } = await fixture(t);
    expire();
    other.exec("BEGIN IMMEDIATE");
    assert.throws(() => db.read(() => assert.fail()), /could not be verified/);
    for (const ms of [1_000, 2_000, 4_000]) {
      assert.equal(lost.mock.callCount(), 0);
      t.mock.timers.tick(ms);
    }
    other.exec("ROLLBACK");
    assert.equal(lost.mock.callCount(), 1);
    t.mock.timers.tick(30_000);
    assert.throws(() => db.read(() => assert.fail()), /database lease lost/);
    assert.equal(lost.mock.callCount(), 1);
  });
});
