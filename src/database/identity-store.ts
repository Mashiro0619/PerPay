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

export type SessionRevocation = "others" | "all" | { sessionId: string };

export interface AdminSessionSummary {
  readonly sessionId: string;
  readonly isCurrent: boolean;
  readonly userAgent: string | null;
  readonly ipAddress: string | null;
  readonly authMethod: "password";
  readonly lastSeenAt: number;
  readonly expiresAt: number;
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

const administrator = statementFor(`
  SELECT username, password_hash, session_generation FROM admin_identity WHERE singleton_key = 1
`);

// A session can expire or be revoked between the initial read and a write.
const activeSessionPredicate = `
  s.admin_key = 1 AND s.revoked_at IS NULL
  AND s.idle_expires_at > $now AND s.absolute_expires_at > $now
  AND s.generation = (SELECT session_generation FROM admin_identity WHERE singleton_key = 1)
`;
const sessionByDigest = statementFor(`
  SELECT s.session_id, s.token_digest, s.csrf_digest, s.generation,
         s.created_at, s.last_seen_at, s.idle_expires_at, s.absolute_expires_at,
         (SELECT username FROM admin_identity WHERE singleton_key = 1) AS username
    FROM admin_sessions AS s
   WHERE s.token_digest = $digest AND ${activeSessionPredicate}
`);
const sessionList = statementFor(`
  SELECT s.session_id, s.user_agent, s.source_address,
         s.last_seen_at, min(s.idle_expires_at, s.absolute_expires_at)
    FROM admin_sessions AS s WHERE ${activeSessionPredicate}
   ORDER BY (s.session_id = $current) DESC, s.last_seen_at DESC, s.created_at DESC, s.session_id
`);
const touchActive = statementFor(`
  UPDATE admin_sessions AS s
     SET last_seen_at = $now,
         idle_expires_at = min(s.absolute_expires_at, max(s.idle_expires_at, $expires))
   WHERE s.token_digest = $digest AND ${activeSessionPredicate}
`);
// A matched row skipped by a trigger is not an idempotent repeat. Recheck
// the same scope before acknowledging even a nonzero batch update.
function sessionRevocation(predicate: string) {
  const revoke = statementFor(`
    UPDATE admin_sessions AS s SET revoked_at = $at, revoke_reason = $reason WHERE ${predicate}
  `);
  const pending = statementFor(`SELECT 1 FROM admin_sessions AS s WHERE ${predicate} LIMIT 1`);
  return (db: DatabaseSync, now: number, reason: string, scope: Record<string, string | number> = {}) => {
    const result = revoke(db).run({ $at: now, $reason: reason, ...scope });
    if (pending(db).get(scope)) throw new Error("session revocation is incomplete");
    return Number(result.changes);
  };
}

const advanceGeneration = statementFor(`
  UPDATE admin_identity SET session_generation = session_generation + 1, updated_at = ?
   WHERE singleton_key = 1 AND session_generation = ?
`);

const logout = sessionRevocation("s.revoked_at IS NULL AND s.session_id = $id AND s.token_digest = $digest");
const revokeOne = sessionRevocation(`${activeSessionPredicate} AND s.session_id = $id`);
const revokeOthers = sessionRevocation(`${activeSessionPredicate} AND s.session_id != $id`);
export const revokeStoredSessions = sessionRevocation("s.revoked_at IS NULL");

interface ClientRow {
  client_id: string;
  created_at: number | bigint;
  enabled: number | bigint;
  key_version: number | bigint | null;
  secret_fingerprint: string | null;
}

const clientIdsTable = statementFor("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'site_api_client_ids'");
const currentClientId = statementFor(`
  SELECT 1 FROM site_api_client_ids AS identity
    JOIN sites AS site ON site.client_id = identity.client_id
   WHERE identity.api_client_id = ? AND identity.client_id = ?
     AND identity.retired_at IS NULL AND site.deleted_at IS NULL
`);
const clientOwner = statementFor("SELECT client_id FROM api_client_config WHERE client_id = ?");
const clientConfig = statementFor(`
  SELECT client_id, enabled, key_version, secret_fingerprint, created_at
    FROM api_client_config WHERE client_id = ?
`);

function configuredKey(row: ClientRow | undefined): ApiClientKey | undefined {
  if (!row || row.key_version === null || row.secret_fingerprint === null) return undefined;
  return {
    clientId: row.client_id,
    keyVersion: Number(row.key_version),
    secretFingerprint: row.secret_fingerprint,
    enabled: Number(row.enabled) === 1,
  };
}

export class IdentityReadTransaction {
  protected readonly connection: DatabaseSync;

  constructor(connection: DatabaseSync) {
    this.connection = connection;
  }

  isCurrentSiteApiClientId(clientId: string, apiClientId: string): boolean {
    if (!clientIdsTable(this.connection).get()) return clientId === apiClientId;
    return currentClientId(this.connection).get(apiClientId, clientId) !== undefined;
  }

  adminIdentity(): AdminIdentity | undefined {
    const row = administrator(this.connection).get() as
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
    const row = sessionByDigest(this.connection).get({ $digest: tokenDigest, $now: now }) as SessionRow | undefined;
    if (!row) return undefined;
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

  sessionSummaries(currentSessionId: string, now: number): AdminSessionSummary[] {
    const statement = sessionList(this.connection);
    statement.setReturnArrays(true);
    const rows = statement.all({ $now: now, $current: currentSessionId }) as unknown as Array<
      [string, string | null, string | null, number | bigint, number | bigint]
    >;
    return rows.map(([sessionId, userAgent, ipAddress, seen, expires]) => ({
      sessionId,
      isCurrent: sessionId === currentSessionId,
      userAgent,
      ipAddress,
      authMethod: "password",
      lastSeenAt: Number(seen),
      expiresAt: Number(expires),
    }));
  }

  activeApiClient(clientId: string): ApiClientKey | undefined {
    return configuredKey(clientConfig(this.connection).get(clientId) as ClientRow | undefined);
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

const previousApiKey = statementFor(`
  SELECT 1 FROM site_secret_grace
   WHERE client_id = ? AND secret_name = 'api_secret'
     AND key_version = ? AND secret_fingerprint = ? AND expires_at > ?
`);
const pruneNonces = statementFor(`
  DELETE FROM api_nonces
   WHERE rowid IN (SELECT rowid FROM api_nonces WHERE expires_at <= ? LIMIT 256)
`);
const insertNonce = statementFor(`
  INSERT INTO api_nonces(
    client_id, key_version, nonce, request_timestamp_seconds, expires_at, created_at
  ) VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(client_id, nonce) DO NOTHING
`);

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
    const row = this.adminIdentity();
    if (!row) throw new Error("administrator identity has not been initialized");
    if (
      row.passwordHash !== input.expectedPasswordHash ||
      row.sessionGeneration !== input.expectedGeneration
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
    const nextGeneration = row.sessionGeneration + 1;
    const updated = this.connection
      .prepare(
        `UPDATE admin_identity
            SET password_hash = ?, session_generation = ?,
                password_changed_at = ?, updated_at = ?
          WHERE singleton_key = 1`,
      )
      .run(input.passwordHash, nextGeneration, input.now, input.now);
    if (Number(updated.changes) !== 1) throw new Error("administrator password was not updated");
    revokeStoredSessions(this.connection, input.now, "password_changed");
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

  touchActiveSession(tokenDigest: string, now: number): void {
    touchActive(this.connection).run({ $digest: tokenDigest, $now: now, $expires: now + SESSION_IDLE_TTL_MS });
  }

  logout(session: AdminSession, now: number): boolean {
    return logout(this.connection, now, "logout", { $id: session.sessionId, $digest: session.tokenDigest }) === 1;
  }

  revokeSessions(current: AdminSession, target: SessionRevocation, now: number): number {
    if (target !== "all") {
      const revoke = target === "others" ? revokeOthers : revokeOne;
      const id = target === "others" ? current.sessionId : target.sessionId;
      return revoke(this.connection, now, "admin_requested", { $id: id, $now: now });
    }
    const result = advanceGeneration(this.connection).run(now, current.generation);
    assertChangedOnce(result.changes, "session generation");
    return revokeStoredSessions(this.connection, now, "admin_requested");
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
    const lookup = clientOwner(this.connection);
    if (lookup.get(clientId)) return;
    this.connection.prepare(`
      INSERT INTO api_client_config(
        client_id, secret_fingerprint, key_version, enabled, created_at, updated_at
      ) VALUES (?, NULL, NULL, 0, ?, ?)
      ON CONFLICT(client_id) DO NOTHING
    `).run(clientId, now, now);
    if (lookup.get(clientId)?.client_id !== clientId) {
      throw new Error("configured API client ID does not match the initialized client");
    }
  }

  syncApiClient(clientId: string, fingerprint: string, now: number): ApiClientKey {
    const db = this.connection;
    const row = clientConfig(db).get(clientId) as ClientRow | undefined;
    if (row && row.client_id !== clientId) {
      throw new Error("configured API client ID does not match the initialized client");
    }
    if (!row) this.ensureApiClientIdentity(clientId, now);
    const existing = configuredKey(row);
    let activatedAt = Math.max(now, Number(row?.created_at ?? now));
    if (existing) {
      const rotating = existing.secretFingerprint !== fingerprint;
      if (rotating && db.prepare("SELECT 1 FROM api_client_keys WHERE secret_fingerprint = ?").get(fingerprint)) {
        throw new Error("configured API secret was previously retired and cannot be reused");
      }
      const active = db.prepare(`
        SELECT activated_at FROM api_client_keys
         WHERE client_id = ? AND key_version = ? AND secret_fingerprint = ? AND retired_at IS NULL
      `).get(clientId, existing.keyVersion, existing.secretFingerprint);
      if (!active) throw new Error("active API client key history is inconsistent");
      if (!rotating) {
        const { changes } = db.prepare("UPDATE api_client_config SET enabled = 1, updated_at = ? WHERE client_id = ?")
          .run(now, clientId);
        assertChangedOnce(changes, "API client activation");
        return { ...existing, enabled: true };
      }
      activatedAt = Math.max(now, Number(active.activated_at));
      const retired = db.prepare(`
        UPDATE api_client_keys SET retired_at = ?
         WHERE client_id = ? AND key_version = ? AND retired_at IS NULL
      `).run(activatedAt, clientId, existing.keyVersion);
      if (Number(retired.changes) !== 1) throw new Error("active API client key could not be retired");
    }

    const keyVersion = (existing?.keyVersion ?? 0) + 1;
    const inserted = db.prepare(`
      INSERT INTO api_client_keys(
        client_id, key_version, secret_fingerprint, activated_at, retired_at
      ) VALUES (?, ?, ?, ?, NULL)
    `).run(clientId, keyVersion, fingerprint, activatedAt);
    assertChangedOnce(inserted.changes, "API key activation");
    const updated = db.prepare(`
      UPDATE api_client_config
         SET secret_fingerprint = ?, key_version = ?, enabled = 1, updated_at = ?
       WHERE client_id = ?
    `).run(fingerprint, keyVersion, activatedAt, clientId);
    assertChangedOnce(updated.changes, "API client key assignment");
    return { clientId, keyVersion, secretFingerprint: fingerprint, enabled: true };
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
      const previous = previousApiKey(this.connection)
        .get(clientId, expectedKeyVersion, expectedSecretFingerprint, now);
      if (!previous) return "credential_mismatch";
    }
    pruneNonces(this.connection).run(now);
    const result = insertNonce(this.connection).run(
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

interface SessionRow {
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
