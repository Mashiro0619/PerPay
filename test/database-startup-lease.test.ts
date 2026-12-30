import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { StartupLeaseHeartbeat } from "../src/database/startup-lease-heartbeat.ts";

describe("database startup lease heartbeat", () => {
  it("reports the first successful renewal after a temporary write lock", async () => {
    const directory = mkdtempSync(join(tmpdir(), "perpay-startup-busy-"));
    const databasePath = join(directory, "lease.sqlite3");
    const connection = new DatabaseSync(databasePath);
    let unlock: NodeJS.Timeout | undefined;
    try {
      connection.exec(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE app_lease (lease_key INTEGER PRIMARY KEY, owner_token TEXT, expires_at INTEGER) STRICT;
        INSERT INTO app_lease VALUES (1, 'startup', 0);
        BEGIN IMMEDIATE;
      `);
      unlock = setTimeout(() => connection.exec("COMMIT"), 350);
      const heartbeat = await StartupLeaseHeartbeat.start({
        databasePath,
        leaseKey: 1,
        leaseToken: "startup",
        leaseTtlMilliseconds: 30_000,
        intervalMilliseconds: 10_000,
        sqliteTimeoutMilliseconds: 20,
      });
      try {
        heartbeat.assertHealthy();
        const row = connection.prepare("SELECT * FROM app_lease WHERE lease_key = 1").get();
        assert.equal(row?.owner_token, "startup");
        assert.ok(Number(row?.expires_at) > Date.now());
      } finally {
        await heartbeat.stop(true);
      }
    } finally {
      clearTimeout(unlock);
      connection.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("marks cleanup immediately and keeps handoff failures with their callers", async t => {
    const directory = mkdtempSync(join(tmpdir(), "perpay-startup-cleanup-"));
    const databasePath = join(directory, "lease.sqlite3");
    const connection = new DatabaseSync(databasePath);
    const start = (intervalMilliseconds = 10_000) => StartupLeaseHeartbeat.start({
      databasePath,
      leaseKey: 1,
      leaseToken: "startup",
      leaseTtlMilliseconds: 30_000,
      intervalMilliseconds,
      sqliteTimeoutMilliseconds: 50,
    });
    try {
      connection.exec(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE app_lease (lease_key INTEGER PRIMARY KEY, owner_token TEXT, expires_at INTEGER) STRICT;
        INSERT INTO app_lease VALUES (1, 'startup', 0);
      `);
      const first = await start();
      const cleanup = first.stop(false);
      try {
        assert.throws(() => first.assertHealthy(), /already stopped/);
      } finally {
        await cleanup;
      }

      const second = await start();
      connection.exec("UPDATE app_lease SET owner_token = 'replacement', expires_at = 0");
      await Promise.all([
        assert.rejects(second.stop(true), /ownership changed/),
        second.stop(false),
      ]);
      assert.equal(connection.prepare("SELECT expires_at FROM app_lease").get()?.expires_at, 0);

      connection.exec("UPDATE app_lease SET owner_token = 'startup'");
      const lost = await start(25);
      try {
        connection.exec("UPDATE app_lease SET owner_token = 'replacement', expires_at = 0");
        const failure = /database lease was lost during startup/;
        await t.waitFor(() => assert.throws(() => lost.assertHealthy(), failure));
        await Promise.all([
          assert.rejects(lost.stop(true), failure),
          assert.rejects(lost.stop(true), failure),
        ]);
        await assert.rejects(lost.stop(true), failure);
        assert.equal(connection.prepare("SELECT expires_at FROM app_lease").get()?.expires_at, 0);
      } finally {
        await lost.stop(false);
      }
    } finally {
      connection.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("renews from a worker while the main thread is blocked", async () => {
    const directory = mkdtempSync(join(tmpdir(), "perpay-startup-lease-"));
    const databasePath = join(directory, "database.sqlite3");
    const connection = new DatabaseSync(databasePath, {
      readBigInts: true,
      timeout: 1_000,
    });
    const leaseToken = "startup-lease-test";
    try {
      connection.exec("PRAGMA journal_mode = WAL;");
      connection.exec(`
        CREATE TABLE app_lease (
          lease_key INTEGER PRIMARY KEY,
          owner_token TEXT NOT NULL,
          expires_at INTEGER NOT NULL
        ) STRICT;
      `);
      connection.prepare(
        "INSERT INTO app_lease(lease_key, owner_token, expires_at) VALUES (1, ?, ?)",
      ).run(leaseToken, Date.now() + 150);

      const heartbeat = await StartupLeaseHeartbeat.start({
        databasePath,
        leaseKey: 1,
        leaseToken,
        leaseTtlMilliseconds: 150,
        intervalMilliseconds: 25,
        sqliteTimeoutMilliseconds: 50,
      });
      try {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
        heartbeat.assertHealthy();
        const takeover = connection.prepare(
          `UPDATE app_lease
              SET owner_token = 'other'
            WHERE lease_key = 1 AND expires_at <= ?`,
        ).run(Date.now());
        assert.equal(Number(takeover.changes), 0);
      } finally {
        await heartbeat.stop(true);
      }

      const row = connection.prepare(
        "SELECT owner_token, expires_at FROM app_lease WHERE lease_key = 1",
      ).get() as { owner_token: string; expires_at: bigint | number };
      assert.equal(row.owner_token, leaseToken);
      assert.ok(Number(row.expires_at) > Date.now());
    } finally {
      connection.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
