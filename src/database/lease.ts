// SPDX-License-Identifier: MIT
import type { DatabaseSync } from "node:sqlite";
import { immediateTransaction, tableExists } from "./connection.ts";
import { assertChangedOnce, statementFor } from "./statement.ts";

export const LEASE_KEY = 1;
export const LEASE_TTL_MS = 30_000;
const MAINTENANCE_TTL_MS = 24 * 60 * 60 * 1_000;
export class LeaseOwnershipChanged extends Error {}

export function ensureLeaseTable(connection: DatabaseSync): void {
  connection.exec(`
    CREATE TABLE IF NOT EXISTS app_lease (
      lease_key INTEGER PRIMARY KEY CHECK (lease_key = 1),
      owner_token TEXT NOT NULL,
      owner_pid INTEGER NOT NULL,
      owner_host TEXT NOT NULL,
      acquired_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    ) STRICT;
  `);
}

const selectLease = statementFor("SELECT owner_token, expires_at FROM app_lease WHERE lease_key = ?");
const extendLease = statementFor("UPDATE app_lease SET expires_at = ? WHERE lease_key = ? AND owner_token = ?");

export function readLease(database: DatabaseSync) {
  return selectLease(database).get(LEASE_KEY) as { owner_token: string; expires_at: bigint | number } | undefined;
}

export function hasLiveLease(database: DatabaseSync, now: number): boolean {
  if (!tableExists(database, "app_lease")) return false;
  const row = database
    .prepare("SELECT expires_at FROM app_lease WHERE lease_key = 1")
    .get() as { expires_at: bigint | number } | undefined;
  return row !== undefined && Number(row.expires_at) > now;
}

export function maintenanceLeaseToken(lockToken: string): string {
  return `maintenance:${lockToken}`;
}

/** Only startup and stopped-service maintenance may take over an expired lease.
 * Heartbeats and business transactions must renew the existing owner instead. */
export function acquireLease(
  database: DatabaseSync,
  token: string,
  maintenance?: { now: number; operation: string },
): void {
  immediateTransaction(database, () => {
    const existing = readLease(database);
    const now = maintenance?.now ?? Date.now();
    if (existing && Number(existing.expires_at) > now) {
      if (maintenance) {
        throw new Error(`application database is still owned; stop the app service before ${maintenance.operation}`);
      }
      if (existing.owner_token !== token) throw new Error("another process already owns the database lease");
    }
    const expiresAt = now + (maintenance ? MAINTENANCE_TTL_MS : LEASE_TTL_MS);
    if (!Number.isSafeInteger(expiresAt)) {
      throw new RangeError(`${maintenance ? "maintenance" : "application"} lease expiration is outside the safe integer range`);
    }
    const host = maintenance ? "maintenance" : process.platform;
    const claim = existing
      ? database.prepare(`UPDATE app_lease SET owner_token = ?, owner_pid = ?, owner_host = ?,
            acquired_at = ?, expires_at = ? WHERE lease_key = ?`)
      : database.prepare(`INSERT INTO app_lease(owner_token, owner_pid, owner_host, acquired_at, expires_at, lease_key)
          VALUES (?, ?, ?, ?, ?, ?)`);
    const result = claim.run(token, process.pid, host, now, expiresAt, LEASE_KEY);
    assertChangedOnce(result.changes, "database lease acquisition");
  });
}

export function renewLease(database: DatabaseSync, token: string): number {
  const expiresAt = Date.now() + LEASE_TTL_MS;
  const result = extendLease(database).run(expiresAt, LEASE_KEY, token);
  if (Number(result.changes) !== 1) throw new LeaseOwnershipChanged("owner_changed");
  return expiresAt;
}

export function releaseLease(database: DatabaseSync, token: string, requireOwner = false): void {
  if (!requireOwner && !database.isOpen) return;
  immediateTransaction(database, () => {
    const result = database.prepare("DELETE FROM app_lease WHERE lease_key = ? AND owner_token = ?")
      .run(LEASE_KEY, token);
    // Closing the app after ownership loss must leave any replacement alone.
    if (requireOwner && Number(result.changes) !== 1) {
      throw new Error("database maintenance lease ownership changed before it was released");
    }
  });
}
