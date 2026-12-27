import { randomUUID } from "node:crypto";
import { API_NONCE_PATTERN } from "../security/api-signature.ts";
import type { DatabaseSync } from "node:sqlite";

import type { AppDatabase } from "./database.ts";
import { assertChangedOnce, statementFor } from "./statement.ts";
import { currentAuditContext, serializeAuditContext, type AuditContextInput } from "../audit/context.ts";

const MAX_AUDIT_DETAILS_BYTES = 8 * 1024;

export const ADMIN_USERNAME = "admin" as const;

export const SESSION_IDLE_TTL_MS = 30 * 60 * 1000;
export const SESSION_ABSOLUTE_TTL_MS = 12 * 60 * 60 * 1000;
export const REMEMBER_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const AUTH_WINDOW_MS = 15 * 60 * 1000;
export const AUTH_FAILURE_THRESHOLD = 5;
export const ANONYMOUS_PASSWORD_BURST = 10;
export const ANONYMOUS_PASSWORD_INTERVAL_MS = 5_000;
export const API_SIGNATURE_SKEW_MS = 5 * 60 * 1000;
const SESSION_RECORD_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

type DatabaseOwner = Pick<AppDatabase, "read" | "write" | "instanceId">;

export type ApiNonceConsumeOutcome = "accepted" | "replayed" | "credential_mismatch";

export interface AdminIdentity {
  readonly username: string;
  readonly passwordHash: string;
  readonly sessionGeneration: number;
}

export interface AdminSession {
  readonly sessionId: string;
  readonly tokenDigest: string;
  readonly csrfDigest: string;
  readonly generation: number;
  readonly createdAt: number;
  readonly lastSeenAt: number;
  readonly idleExpiresAt: number;
  readonly absoluteExpiresAt: number;
  readonly username: string;
}

export interface ActiveAdminSession {
  readonly sessionId: string;
  readonly userAgent: string | null;
  readonly sourceAddress: string | null;
  readonly lastSeenAt: number;
  readonly idleExpiresAt: number;
  readonly absoluteExpiresAt: number;
}

export interface ApiClientKey {
  readonly clientId: string;
  readonly keyVersion: number;
  readonly secretFingerprint: string;
  readonly enabled: boolean;
}

export interface AuthLimit {
  readonly failureCount: number;
  readonly blockedUntil: number;
  readonly windowStartedAt: number;
}

export interface AuditInput {
  readonly occurredAt: number;
  readonly actorType: "SYSTEM" | "ANONYMOUS" | "ADMIN" | "API_CLIENT";
  readonly actorId?: string | undefined;
  readonly action: string;
  readonly outcome: "SUCCESS" | "FAILURE";
  readonly subjectType?: string | undefined;
  readonly subjectId?: string | undefined;
  readonly requestId?: string | undefined;
  readonly remoteAddressHash?: string | undefined;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
  readonly context?: AuditContextInput | undefined;
}

export interface AuditEvent {
  readonly sequence: number;
  readonly eventId: string;
}

export class IdentityStore {
  readonly #database: DatabaseOwner;

  constructor(database: DatabaseOwner) {
    this.#database = database;
  }

  read<T>(operation: (transaction: IdentityReadTransaction) => T): T {
    return this.#database.read((connection) => operation(new IdentityReadTransaction(connection)));
  }

  transaction<T>(operation: (transaction: IdentityTransaction) => T): T {
    return this.#database.write((connection) => operation(new IdentityTransaction(connection)));
  }

  instanceSalt(): string {
    return this.#database.instanceId();
  }
}

export class IdentityReadTransaction {
  protected readonly connection: DatabaseSync;

  constructor(connection: DatabaseSync) {
    this.connection = connection;
  }

  isCurrentSiteApiClientId(clientId: string, apiClientId: string): boolean {
    const mapped = this.connection.prepare(
      "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'site_api_client_ids'",
    ).get();
    if (!mapped) return clientId === apiClientId;
    return this.connection.prepare(`
      SELECT 1 FROM site_api_client_ids AS identity
        JOIN sites AS site ON site.client_id = identity.client_id
       WHERE identity.api_client_id = ? AND identity.client_id = ?
         AND identity.retired_at IS NULL AND site.deleted_at IS NULL
    `).get(apiClientId, clientId) !== undefined;
  }

  adminIdentity(): AdminIdentity | undefined {
    const row = this.connection
      .prepare(
        "SELECT username, password_hash, session_generation FROM admin_identity WHERE singleton_key = 1",
      )
      .get() as
      | { username: string; password_hash: string; session_generation: bigint | number }
      | undefined;
    if (!row) return undefined;
    return {
      username: row.username,
      passwordHash: row.password_hash,
      sessionGeneration: Number(row.session_generation),
    };
  }

  activeSession(tokenDigest: string, now: number): AdminSession | undefined {
    const row = this.connection
      .prepare(
        `SELECT s.session_id, s.token_digest, s.csrf_digest, s.generation,
                s.created_at, s.last_seen_at, s.idle_expires_at,
                s.absolute_expires_at, a.username
           FROM admin_sessions AS s
           JOIN admin_identity AS a ON a.singleton_key = 1
          WHERE s.token_digest = ?
            AND s.revoked_at IS NULL
            AND s.generation = a.session_generation
            AND s.idle_expires_at > ?
            AND s.absolute_expires_at > ?`,
      )
      .get(tokenDigest, now, now) as
      | {
          session_id: string;
          token_digest: string;
          csrf_digest: string;
          generation: bigint | number;
          created_at: bigint | number;
          last_seen_at: bigint | number;
          idle_expires_at: bigint | number;
          absolute_expires_at: bigint | number;
          username: string;
        }
      | undefined;
    return row ? mapSession(row) : undefined;
  }

  activeSessions(currentSessionId: string, now: number): ActiveAdminSession[] {
    const rows = this.connection.prepare(
      `SELECT s.session_id, s.user_agent, s.source_address,
              s.last_seen_at, s.idle_expires_at, s.absolute_expires_at
         FROM admin_sessions AS s
         JOIN admin_identity AS a ON a.singleton_key = s.admin_key
        WHERE s.revoked_at IS NULL
          AND s.generation = a.session_generation
          AND s.idle_expires_at > ?
          AND s.absolute_expires_at > ?
        ORDER BY (s.session_id = ?) DESC, s.last_seen_at DESC,
                 s.created_at DESC, s.session_id ASC`,
    ).all(now, now, currentSessionId) as Array<{
      session_id: string;
      user_agent: string | null;
      source_address: string | null;
      last_seen_at: bigint | number;
      idle_expires_at: bigint | number;
      absolute_expires_at: bigint | number;
    }>;
    return rows.map((row) => ({
      sessionId: row.session_id,
      userAgent: row.user_agent,
      sourceAddress: row.source_address,
      lastSeenAt: Number(row.last_seen_at),
      idleExpiresAt: Number(row.idle_expires_at),
      absoluteExpiresAt: Number(row.absolute_expires_at),
    }));
  }

  activeApiClient(clientId: string): ApiClientKey | undefined {
    const row = this.connection
      .prepare(
        `SELECT client_id, enabled, key_version, secret_fingerprint
           FROM api_client_config
          WHERE client_id = ? AND key_version IS NOT NULL`,
      )
      .get(clientId) as
      | {
          client_id: string;
          enabled: number | bigint;
          key_version: number | bigint;
          secret_fingerprint: string;
        }
      | undefined;
    if (!row) return undefined;
    return {
      clientId: row.client_id,
      keyVersion: Number(row.key_version),
      secretFingerprint: row.secret_fingerprint,
      enabled: Number(row.enabled) === 1,
    };
  }

  authLimit(sourceHash: string): AuthLimit | undefined {
    const row = this.connection
      .prepare(
        "SELECT failure_count, blocked_until, window_started_at FROM admin_auth_limits WHERE source_hash = ?",
      )
      .get(sourceHash) as
      | { failure_count: number | bigint; blocked_until: number | bigint; window_started_at: number | bigint }
      | undefined;
    if (!row) return undefined;
    return {
      failureCount: Number(row.failure_count),
      blockedUntil: Number(row.blocked_until),
      windowStartedAt: Number(row.window_started_at),
    };
  }

  auditEvents(): readonly AuditEvent[] {
    const rows = this.connection
      .prepare("SELECT sequence, event_id FROM audit_events ORDER BY sequence")
      .all() as Array<{
      sequence: number | bigint;
      event_id: string;
    }>;
    return rows.map((row) => ({
      sequence: Number(row.sequence),
      eventId: row.event_id,
    }));
  }
}

export class IdentityTransaction extends IdentityReadTransaction {
  /** GCRA budget, persisted so a restart cannot restore the anonymous burst. */
  takeAnonymousPasswordBudget(now: number): number | undefined {
    if (!Number.isSafeInteger(now) || now < 0) {
      throw new RangeError("anonymous password budget time is invalid");
    }
    const row = this.connection.prepare(
      "SELECT theoretical_arrival_at, updated_at FROM anonymous_password_budget WHERE singleton_key = 1",
    ).get() as { theoretical_arrival_at: bigint | number; updated_at: bigint | number } | undefined;
    if (!row) throw new Error("anonymous password budget is missing");
    const previousArrival = Number(row.theoretical_arrival_at);
    const previousTime = Number(row.updated_at);
    if (!Number.isSafeInteger(previousArrival) || !Number.isSafeInteger(previousTime)) {
      throw new Error("anonymous password budget is outside the safe integer range");
    }
    const effectiveNow = Math.max(now, previousTime);
    const allowedAt = previousArrival - (ANONYMOUS_PASSWORD_BURST - 1) * ANONYMOUS_PASSWORD_INTERVAL_MS;
    if (effectiveNow < allowedAt) {
      return Math.max(1, Math.ceil((allowedAt - now) / 1_000));
    }
    const nextArrival = Math.max(previousArrival, effectiveNow) + ANONYMOUS_PASSWORD_INTERVAL_MS;
    if (!Number.isSafeInteger(nextArrival)) {
      throw new RangeError("anonymous password budget time is outside the safe integer range");
    }
    const { changes } = this.connection.prepare(
      "UPDATE anonymous_password_budget SET theoretical_arrival_at = ?, updated_at = ? WHERE singleton_key = 1",
    ).run(nextArrival, effectiveNow);
    assertChangedOnce(changes, "anonymous password budget update");
    return undefined;
  }

  initializeAdmin(passwordHash: string, now: number): boolean {
    const existing = this.adminIdentity();
    if (existing) {
      if (existing.username !== ADMIN_USERNAME) {
        throw new Error("initialized administrator username is invalid");
      }
      return false;
    }

    const { changes } = this.connection
      .prepare(
        `INSERT INTO admin_identity(
           singleton_key, username, password_hash, session_generation,
           password_changed_at, created_at, updated_at
         ) VALUES (1, ?, ?, 1, ?, ?, ?)`,
      )
      .run(ADMIN_USERNAME, passwordHash, now, now, now);
    assertChangedOnce(changes, "administrator setup");
    return true;
  }

  updatePassword(input: {
    readonly passwordHash: string;
    readonly expectedPasswordHash: string;
    readonly expectedGeneration: number;
    readonly sessionId: string;
    readonly tokenDigest: string;
    readonly now: number;
  }): number | undefined {
    const row = this.connection
      .prepare("SELECT password_hash, session_generation FROM admin_identity WHERE singleton_key = 1")
      .get() as { password_hash: string; session_generation: number | bigint } | undefined;
    if (!row) throw new Error("administrator identity has not been initialized");
    if (
      row.password_hash !== input.expectedPasswordHash ||
      Number(row.session_generation) !== input.expectedGeneration
    ) {
      return undefined;
    }
    const current = this.activeSession(input.tokenDigest, input.now);
    if (
      !current ||
      current.sessionId !== input.sessionId ||
      current.generation !== input.expectedGeneration
    ) {
      return undefined;
    }
    const nextGeneration = Number(row.session_generation) + 1;
    const updated = this.connection
      .prepare(
        `UPDATE admin_identity
            SET password_hash = ?, session_generation = ?,
                password_changed_at = ?, updated_at = ?
          WHERE singleton_key = 1`,
      )
      .run(input.passwordHash, nextGeneration, input.now, input.now);
    if (Number(updated.changes) !== 1) throw new Error("administrator password was not updated");
    this.connection
      .prepare(
        `UPDATE admin_sessions
            SET revoked_at = ?, revoke_reason = 'password_changed'
          WHERE revoked_at IS NULL`,
      )
      .run(input.now);
    return nextGeneration;
  }

  createSession(input: {
    readonly sessionId: string;
    readonly tokenDigest: string;
    readonly csrfDigest: string;
    readonly generation: number;
    readonly createdAt: number;
    readonly idleExpiresAt: number;
    readonly absoluteExpiresAt: number;
    readonly userAgent: string | null;
    readonly sourceAddress: string | null;
  }): void {
    const { changes } = this.connection
      .prepare(
        `INSERT INTO admin_sessions(
           session_id, token_digest, csrf_digest, generation, created_at,
           last_seen_at, idle_expires_at, absolute_expires_at, user_agent, source_address
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.sessionId,
        input.tokenDigest,
        input.csrfDigest,
        input.generation,
        input.createdAt,
        input.createdAt,
        input.idleExpiresAt,
        input.absoluteExpiresAt,
        input.userAgent,
        input.sourceAddress,
      );
    assertChangedOnce(changes, "session creation");
  }

  touchSession(sessionId: string, now: number): void {
    this.connection
      .prepare(
        `UPDATE admin_sessions
            SET last_seen_at = ?,
                idle_expires_at = min(absolute_expires_at, max(idle_expires_at, ?))
          WHERE session_id = ?
            AND revoked_at IS NULL
            AND idle_expires_at > ?
            AND absolute_expires_at > ?`,
      )
      .run(now, now + SESSION_IDLE_TTL_MS, sessionId, now, now);
  }

  revokeSession(sessionId: string, reason: string, now: number): boolean {
    const result = this.connection
      .prepare(
        `UPDATE admin_sessions
            SET revoked_at = ?, revoke_reason = ?
          WHERE session_id = ? AND revoked_at IS NULL`,
      )
      .run(now, reason, sessionId);
    return Number(result.changes) === 1;
  }

  revokeActiveSession(sessionId: string, now: number): boolean {
    const result = this.connection.prepare(
      `UPDATE admin_sessions
          SET revoked_at = ?, revoke_reason = 'admin_requested'
        WHERE session_id = ? AND revoked_at IS NULL
          AND generation = (SELECT session_generation FROM admin_identity WHERE singleton_key = 1)
          AND idle_expires_at > ? AND absolute_expires_at > ?`,
    ).run(now, sessionId, now, now);
    return Number(result.changes) === 1;
  }

  revokeOtherSessions(currentSessionId: string, now: number): number {
    const result = this.connection.prepare(
      `UPDATE admin_sessions
          SET revoked_at = ?, revoke_reason = 'admin_requested'
        WHERE session_id != ? AND revoked_at IS NULL
          AND generation = (SELECT session_generation FROM admin_identity WHERE singleton_key = 1)
          AND idle_expires_at > ? AND absolute_expires_at > ?`,
    ).run(now, currentSessionId, now, now);
    return Number(result.changes);
  }

  revokeAllSessions(input: {
    readonly reason: string;
    readonly now: number;
    readonly sessionId: string;
    readonly tokenDigest: string;
  }): number | undefined {
    const session = this.activeSession(input.tokenDigest, input.now);
    if (!session || session.sessionId !== input.sessionId) {
      return undefined;
    }
    const identity = this.adminIdentity();
    if (!identity) throw new Error("administrator identity has not been initialized");
    const nextGeneration = identity.sessionGeneration + 1;
    const { changes } = this.connection
      .prepare(
        "UPDATE admin_identity SET session_generation = ?, updated_at = ? WHERE singleton_key = 1",
      )
      .run(nextGeneration, input.now);
    assertChangedOnce(changes, "session generation");
    const result = this.connection
      .prepare(
        `UPDATE admin_sessions
            SET revoked_at = ?, revoke_reason = ?
          WHERE revoked_at IS NULL`,
      )
      .run(input.now, input.reason);
    return Number(result.changes);
  }

  recordAuthFailure(sourceHash: string, now: number): AuthLimit {
    this.pruneIdentityState(now);
    const existing = this.authLimit(sourceHash);
    const inWindow = existing !== undefined && now - existing.windowStartedAt < AUTH_WINDOW_MS;
    const failureCount = inWindow ? existing.failureCount + 1 : 1;
    const windowStartedAt = inWindow ? existing.windowStartedAt : now;
    const delay = authFailureDelay(failureCount);
    const blockedUntil = now + delay;
    const { changes } = this.connection
      .prepare(
        `INSERT INTO admin_auth_limits(
           source_hash, window_started_at, failure_count, blocked_until, updated_at
         ) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(source_hash) DO UPDATE SET
           window_started_at = excluded.window_started_at,
           failure_count = excluded.failure_count,
           blocked_until = excluded.blocked_until,
           updated_at = excluded.updated_at`,
      )
      .run(sourceHash, windowStartedAt, failureCount, blockedUntil, now);
    assertChangedOnce(changes, "authentication failure record");
    return { failureCount, blockedUntil, windowStartedAt };
  }

  resetAuthLimit(sourceHash: string): void {
    this.connection.prepare("DELETE FROM admin_auth_limits WHERE source_hash = ?").run(sourceHash);
  }

  resetAuthLimitThrough(sourceHash: string, observed: AuthLimit, now: number): AuthLimit | undefined {
    const current = this.authLimit(sourceHash);
    if (
      current === undefined ||
      current.windowStartedAt !== observed.windowStartedAt ||
      current.failureCount < observed.failureCount
    ) {
      return current;
    }
    const remaining = current.failureCount - observed.failureCount;
    if (remaining === 0) {
      this.resetAuthLimit(sourceHash);
      return undefined;
    }
    const blockedUntil = now + authFailureDelay(remaining);
    const { changes } = this.connection.prepare(
      `UPDATE admin_auth_limits
          SET window_started_at = ?, failure_count = ?, blocked_until = ?, updated_at = ?
        WHERE source_hash = ?`,
    ).run(now, remaining, blockedUntil, now, sourceHash);
    assertChangedOnce(changes, "authentication failure reset");
    return { failureCount: remaining, blockedUntil, windowStartedAt: now };
  }

  pruneIdentityState(now: number): void {
    this.connection
      .prepare(
        `DELETE FROM admin_sessions
          WHERE max(absolute_expires_at, coalesce(revoked_at, 0)) <= ?`,
      )
      .run(now - SESSION_RECORD_RETENTION_MS);
    this.connection
      .prepare(
        `DELETE FROM admin_auth_limits
          WHERE updated_at <= ? AND blocked_until <= ?`,
      )
      .run(now - AUTH_WINDOW_MS, now);
  }

  // Orders need an owner even before the administrator issues an API credential.
  // This record is disabled and has neither a secret nor a key-history entry.
  ensureApiClientIdentity(clientId: string, now: number): void {
    if (this.connection.prepare("SELECT 1 FROM api_client_config WHERE client_id = ?").get(clientId)) return;
    this.connection.prepare(
      `INSERT INTO api_client_config(
         client_id, secret_fingerprint, key_version,
         enabled, created_at, updated_at
        ) VALUES (?, NULL, NULL, 0, ?, ?)
       ON CONFLICT(client_id) DO NOTHING`,
    ).run(clientId, now, now);
    const row = this.connection.prepare(
      "SELECT client_id FROM api_client_config WHERE client_id = ?",
    ).get(clientId) as { client_id: string };
    if (row.client_id !== clientId) {
      throw new Error("configured API client ID does not match the initialized client");
    }
  }

  syncApiClient(clientId: string, fingerprint: string, now: number): ApiClientKey {
    const row = this.connection
      .prepare(
        `SELECT client_id, enabled, key_version, secret_fingerprint, created_at
           FROM api_client_config
          WHERE client_id = ?`,
      )
      .get(clientId) as
      | {
          client_id: string;
          created_at: number | bigint;
          enabled: number | bigint;
          key_version: number | bigint | null;
          secret_fingerprint: string | null;
        }
      | undefined;
    if (row && row.client_id !== clientId) {
      throw new Error("configured API client ID does not match the initialized client");
    }
    const existing = row && row.key_version !== null && row.secret_fingerprint !== null
      ? {
          clientId: row.client_id,
          keyVersion: Number(row.key_version),
          secretFingerprint: row.secret_fingerprint,
          enabled: Number(row.enabled) === 1,
        }
      : undefined;
    if (!existing) {
      const activatedAt = Math.max(now, Number(row?.created_at ?? now));
      this.ensureApiClientIdentity(clientId, activatedAt);
      this.connection
        .prepare(
          `INSERT INTO api_client_keys(
             client_id, key_version, secret_fingerprint, activated_at, retired_at
           ) VALUES (?, 1, ?, ?, NULL)`,
        )
        .run(clientId, fingerprint, activatedAt);
      this.connection.prepare(
        `UPDATE api_client_config
            SET secret_fingerprint = ?, key_version = 1, enabled = 1, updated_at = ?
          WHERE client_id = ?`,
      ).run(fingerprint, activatedAt, clientId);
      return { clientId, keyVersion: 1, secretFingerprint: fingerprint, enabled: true };
    }

    if (existing.secretFingerprint === fingerprint) {
      const active = this.connection
        .prepare(
          `SELECT 1
             FROM api_client_keys
            WHERE client_id = ? AND key_version = ?
              AND secret_fingerprint = ? AND retired_at IS NULL`,
        )
        .get(clientId, existing.keyVersion, fingerprint);
      if (!active) throw new Error("active API client key history is inconsistent");
      this.connection
        .prepare("UPDATE api_client_config SET enabled = 1, updated_at = ? WHERE client_id = ?")
        .run(now, clientId);
      return { ...existing, enabled: true };
    }

    const historical = this.connection
      .prepare("SELECT key_version FROM api_client_keys WHERE secret_fingerprint = ?")
      .get(fingerprint) as { key_version: bigint | number } | undefined;
    if (historical) {
      throw new Error("configured API secret was previously retired and cannot be reused");
    }
    const active = this.connection
      .prepare(
        `SELECT activated_at
           FROM api_client_keys
          WHERE client_id = ? AND key_version = ?
            AND secret_fingerprint = ? AND retired_at IS NULL`,
      )
      .get(clientId, existing.keyVersion, existing.secretFingerprint) as
      | { activated_at: bigint | number }
      | undefined;
    if (!active) throw new Error("active API client key history is inconsistent");
    const activatedAt = Math.max(now, Number(active.activated_at));
    const retired = this.connection
      .prepare(
        `UPDATE api_client_keys
            SET retired_at = ?
          WHERE client_id = ? AND key_version = ? AND retired_at IS NULL`,
      )
      .run(activatedAt, clientId, existing.keyVersion);
    if (Number(retired.changes) !== 1) {
      throw new Error("active API client key could not be retired");
    }
    const keyVersion = existing.keyVersion + 1;
    this.connection
      .prepare(
        `INSERT INTO api_client_keys(
           client_id, key_version, secret_fingerprint, activated_at, retired_at
         ) VALUES (?, ?, ?, ?, NULL)`,
      )
      .run(clientId, keyVersion, fingerprint, activatedAt);
    this.connection
      .prepare(
        `UPDATE api_client_config
            SET secret_fingerprint = ?, key_version = ?, enabled = 1, updated_at = ?
          WHERE client_id = ?`,
      )
      .run(fingerprint, keyVersion, activatedAt, clientId);
    return { clientId, keyVersion, secretFingerprint: fingerprint, enabled: true };
  }

  consumeApiNonce(
    clientId: string,
    nonce: string,
    requestTimestamp: number,
    expectedKeyVersion: number,
    expectedSecretFingerprint: string,
    now: number,
  ): boolean {
    return (
      this.consumeApiNonceWithStatus(
        clientId,
        nonce,
        requestTimestamp,
        expectedKeyVersion,
        expectedSecretFingerprint,
        now,
      ) === "accepted"
    );
  }

  consumeApiNonceWithStatus(
    clientId: string,
    nonce: string,
    requestTimestamp: number,
    expectedKeyVersion: number,
    expectedSecretFingerprint: string,
    now: number,
  ): ApiNonceConsumeOutcome {
    if (
      !Number.isSafeInteger(requestTimestamp) ||
      requestTimestamp < 1 ||
      !Number.isSafeInteger(now) ||
      now < 0 ||
      !API_NONCE_PATTERN.test(nonce)
    ) {
      return "credential_mismatch";
    }
    const nowSeconds = Math.floor(now / 1000);
    if (Math.abs(nowSeconds - requestTimestamp) > API_SIGNATURE_SKEW_MS / 1000) {
      return "credential_mismatch";
    }
    const client = this.activeApiClient(clientId);
    if (!client || !client.enabled) return "credential_mismatch";
    if (
      client.keyVersion !== expectedKeyVersion ||
      client.secretFingerprint !== expectedSecretFingerprint
    ) {
      // A request read under the previous key may finish during rotation. Re-check
      // key identity and expiry while holding the same write lock as nonce insertion.
      if (!this.connection.prepare(
        `SELECT 1 FROM site_secret_grace WHERE client_id=? AND secret_name='api_secret'
          AND key_version=? AND secret_fingerprint=? AND expires_at > ?`,
      ).get(clientId, expectedKeyVersion, expectedSecretFingerprint, now)) return "credential_mismatch";
    }
    this.connection
      .prepare(
        `DELETE FROM api_nonces
          WHERE rowid IN (
            SELECT rowid FROM api_nonces WHERE expires_at <= ? LIMIT 256
          )`,
      )
      .run(now);
    const result = this.connection
      .prepare(
        `INSERT INTO api_nonces(
           client_id, key_version, nonce, request_timestamp_seconds, expires_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(client_id, nonce) DO NOTHING`,
      )
      .run(
        clientId,
        expectedKeyVersion,
        nonce,
        requestTimestamp,
        (requestTimestamp * 1000) + API_SIGNATURE_SKEW_MS + 1000,
        now,
      );
    return Number(result.changes) === 1 ? "accepted" : "replayed";
  }

  appendAudit(input: AuditInput): AuditEvent {
    return appendAuditEvent(this.connection, input);
  }
}

const writeAuditContext = statementFor(`
  INSERT INTO audit_event_context(
    event_id, activity_id, source_address, user_agent, site_id, site_name,
    context_json, context_fingerprint
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`);
const writeAuditEvent = statementFor(`
  INSERT INTO audit_events(
    event_id, occurred_at, actor_type, actor_id, action, outcome,
    subject_type, subject_id, request_id, remote_address_hash, details_json
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

/**
 * Appends one core audit entry inside an existing database transaction.
 * Domain stores use this helper when their state change and its audit fact
 * must commit or roll back together.
 */
export function appendAuditEvent(
  connection: DatabaseSync,
  input: AuditInput,
): AuditEvent {
  validateAuditInput(input);
  const scope = currentAuditContext();
  const requestId = input.requestId ?? scope?.requestId ?? undefined;
  const context = serializeAuditContext({
    ...input.context,
    requestId: input.context?.requestId ?? requestId,
  });
  const detailsJson = serializeAuditDetails({ ...input.details, context_fingerprint: context.fingerprint });
  // All writable schemas require a context. Prepare it before inserting the event.
  const insertContext = writeAuditContext(connection);
  const eventId = randomUUID();
  const result = writeAuditEvent(connection).run(
    eventId,
    input.occurredAt,
    input.actorType,
    input.actorId ?? null,
    input.action,
    input.outcome,
    input.subjectType ?? null,
    input.subjectId ?? null,
    requestId ?? null,
    input.remoteAddressHash ?? null,
    detailsJson,
  );
  if (Number(result.changes) !== 1) throw new Error("audit event was not appended");
  const { value } = context;
  const inserted = insertContext.run(
    eventId, value.activity_id, value.source_address, value.user_agent, value.site_id, value.site_name,
    context.json, context.fingerprint,
  );
  if (Number(inserted.changes) !== 1) throw new Error("audit context was not appended");
  scope?.coreEventIds.push(eventId);
  const sequence = Number(result.lastInsertRowid);
  return { sequence, eventId };
}

function authFailureDelay(failureCount: number): number {
  const exponent = Math.max(0, failureCount - AUTH_FAILURE_THRESHOLD);
  return failureCount >= AUTH_FAILURE_THRESHOLD
    ? Math.min(AUTH_WINDOW_MS, 30_000 * 2 ** Math.min(exponent, 5))
    : 0;
}

function validateAuditInput(input: AuditInput): void {
  if (!Number.isSafeInteger(input.occurredAt) || input.occurredAt < 0) {
    throw new Error("audit timestamp is invalid");
  }
  if (!/^[a-z][a-z0-9._-]{0,99}$/.test(input.action)) {
    throw new Error("audit action is invalid");
  }
  for (const [name, value] of [
    ["actor_id", input.actorId],
    ["subject_type", input.subjectType],
    ["subject_id", input.subjectId],
    ["request_id", input.requestId],
  ] as const) {
    if (value !== undefined && (value.length === 0 || value.length > 128 || /[\u0000-\u001f\u007f]/.test(value))) {
      throw new Error(`audit ${name} is invalid`);
    }
  }
  if (
    input.remoteAddressHash !== undefined &&
    !/^[0-9a-f]{64}$/.test(input.remoteAddressHash)
  ) {
    throw new Error("audit remote address hash is invalid");
  }
}

function mapSession(row: {
  session_id: string;
  token_digest: string;
  csrf_digest: string;
  generation: bigint | number;
  created_at: bigint | number;
  last_seen_at: bigint | number;
  idle_expires_at: bigint | number;
  absolute_expires_at: bigint | number;
  username: string;
}): AdminSession {
  return {
    sessionId: row.session_id,
    tokenDigest: row.token_digest,
    csrfDigest: row.csrf_digest,
    generation: Number(row.generation),
    createdAt: Number(row.created_at),
    lastSeenAt: Number(row.last_seen_at),
    idleExpiresAt: Number(row.idle_expires_at),
    absoluteExpiresAt: Number(row.absolute_expires_at),
    username: row.username,
  };
}

function serializeAuditDetails(details: Readonly<Record<string, unknown>>): string {
  const canonical = canonicalizeAuditValue(details, 0);
  const serialized = JSON.stringify(canonical);
  if (serialized === undefined || Buffer.byteLength(serialized, "utf8") > MAX_AUDIT_DETAILS_BYTES) {
    throw new Error("audit details exceed the allowed size");
  }
  return serialized;
}

function canonicalizeAuditValue(value: unknown, depth: number): unknown {
  if (depth > 6) throw new Error("audit details are too deeply nested");
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("audit details contain a non-finite number");
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => canonicalizeAuditValue(item, depth + 1));
  if (typeof value !== "object") throw new Error("audit details contain an unsupported value");

  const output: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    if (/(password|secret|token|cookie|private|credential|authorization)/i.test(key)) {
      throw new Error("audit details contain a sensitive field");
    }
    output[key] = canonicalizeAuditValue((value as Record<string, unknown>)[key], depth + 1);
  }
  return output;
}
