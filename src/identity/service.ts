import { createHash, randomUUID } from "node:crypto";
import { normalizeAuditAddress, normalizeAuditUserAgent, redactedAuditChange } from "../audit/context.ts";

import type { AppDatabase } from "../database/database.ts";
import { aggregateRateLimitSource } from "../infrastructure/network/rate-limit-source.ts";
import {
  ADMIN_USERNAME,
  AUTH_FAILURE_THRESHOLD,
  AUTH_WINDOW_MS,
  API_SIGNATURE_SKEW_MS,
  IdentityStore,
  REMEMBER_SESSION_TTL_MS,
  SESSION_ABSOLUTE_TTL_MS,
  SESSION_IDLE_TTL_MS,
  type AdminSession,
  type ApiNonceConsumeOutcome,
  type IdentityReadTransaction,
} from "../database/identity-store.ts";
import {
  PasswordInputError,
  digestToken,
  hashPassword,
  issueCsrfToken,
  issueSessionToken,
  tokenMatchesDigest,
  verifyPassword,
} from "./crypto.ts";

const PASSWORD_WORK_QUEUE_LIMIT = 2;
const PASSWORD_WORK_TOTAL_LIMIT = PASSWORD_WORK_QUEUE_LIMIT + 1;
const PASSWORD_WORK_ANONYMOUS_LIMIT = 1;
const SESSION_TOUCH_INTERVAL_MS = 60 * 1000;
const SOURCE_MAX_LENGTH = 256;
export const MIN_ADMIN_PASSWORD_CHARACTERS = 6;

export function assertNewPasswordLength(password: string): void {
  if (typeof password !== "string" || Array.from(password).length < MIN_ADMIN_PASSWORD_CHARACTERS) {
    throw new PasswordInputError(`Password must contain at least ${MIN_ADMIN_PASSWORD_CHARACTERS} Unicode characters.`);
  }
}

export type IdentityErrorCode =
  | "identity_not_initialized"
  | "identity_already_initialized"
  | "invalid_credentials"
  | "auth_rate_limited"
  | "password_work_busy"
  | "session_invalid"
  | "csrf_invalid"
  | "password_unchanged"
  | "current_password_incorrect"
  | "api_client_invalid"
  | "api_nonce_replayed";

export class IdentityError extends Error {
  readonly code: IdentityErrorCode;
  readonly retryAfterSeconds: number | undefined;

  constructor(code: IdentityErrorCode, message: string, retryAfterSeconds?: number) {
    super(message);
    this.name = "IdentityError";
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface IdentityContext {
  readonly requestId?: string;
  readonly sourceAddress?: string;
  readonly userAgent?: string | undefined;
}

export interface AdminSessionSummary {
  readonly sessionId: string;
  readonly isCurrent: boolean;
  readonly userAgent: string | null;
  readonly ipAddress: string | null;
  readonly authMethod: "password";
  readonly lastSeenAt: number;
  readonly expiresAt: number;
}

export interface LoginResult {
  readonly sessionToken: string;
  readonly csrfToken: string;
  readonly username: string;
  readonly createdAt: number;
  readonly idleExpiresAt: number;
  readonly absoluteExpiresAt: number;
}

export interface SetupAdminResult {
  readonly username: typeof ADMIN_USERNAME;
  readonly initializedAt: number;
}

export interface AuthenticatedSession {
  readonly session: AdminSession;
  readonly token: string;
}

export interface ApiClientAuthentication {
  readonly clientId: string;
  readonly keyVersion: number;
  readonly secretFingerprint: string;
}

export interface ApiAuditInput {
  readonly clientId: string;
  readonly siteId?: string | null | undefined;
  readonly action: string;
  readonly outcome: "SUCCESS" | "FAILURE";
  readonly requestId?: string | undefined;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
}

export class IdentityService {
  readonly #store: IdentityStore;
  readonly #clock: () => number;
  #passwordTail = Promise.resolve();
  #passwordJobs = 0;
  #anonymousJobs = 0;

  constructor(
    database: AppDatabase,
    clockOrLegacyConfig: (() => number) | unknown = Date.now,
    legacyClock?: (() => number) | undefined,
  ) {
    this.#store = new IdentityStore(database);
    this.#clock = typeof clockOrLegacyConfig === "function"
      ? clockOrLegacyConfig as () => number
      : legacyClock ?? Date.now;
  }

  get store(): IdentityStore {
    return this.#store;
  }

  /** Verifies persisted identity state without requiring first-run setup to be complete. */
  async initialize(): Promise<void> {
    const existing = this.#store.read((transaction) => transaction.adminIdentity());
    if (existing && existing.username !== ADMIN_USERNAME) {
      throw new Error("initialized administrator username is invalid");
    }
  }

  isInitialized(): boolean {
    return this.#store.read((transaction) => transaction.adminIdentity() !== undefined);
  }

  async setupAdmin(
    password: string,
    context: IdentityContext = {},
  ): Promise<SetupAdminResult> {
    if (this.isInitialized()) throw identityAlreadyInitialized();
    assertNewPasswordLength(password);

    const { authSourceHash, sourceHash } = this.#passwordSources(context.sourceAddress);
    const attemptedAt = this.#clock();
    const setupAttempt = this.#store.transaction((tx) => {
      this.#checkLimits(tx, authSourceHash, sourceHash, attemptedAt);
      return tx.recordAuthFailure(authSourceHash, attemptedAt);
    });
    try {
      // Another process may have completed setup after the initial fast-path
      // check. Preserve this request's persisted attempt, but avoid needless
      // password work once an administrator now exists.
      if (this.isInitialized()) throw identityAlreadyInitialized();

      const passwordHash = await this.#runPasswordWork(
        "anonymous",
        () => hashPassword(password),
      );
      const initializedAt = this.#clock();
      this.#store.transaction((transaction) => {
        if (!transaction.initializeAdmin(passwordHash, initializedAt)) {
          throw identityAlreadyInitialized();
        }
        transaction.resetAuthLimitThrough(authSourceHash, setupAttempt, initializedAt);
        transaction.appendAudit({
          occurredAt: initializedAt,
          actorType: "ANONYMOUS",
          action: "admin.initialized",
          context: { ...context, changes: [redactedAuditChange("password", false, true)] },
          outcome: "SUCCESS",
          subjectType: "admin_identity",
          subjectId: ADMIN_USERNAME,
          requestId: context.requestId,
          remoteAddressHash: sourceHash,
          details: { session_generation: 1 },
        });
      });
      return { username: ADMIN_USERNAME, initializedAt };
    } catch (error) {
      // The attempt was committed before hashing. A successful competing
      // setup from the same source can clear that row while this request is
      // still running, so restore one persisted attempt for the loser without
      // double-counting ordinary hash or transaction failures.
      try {
        this.#retainSetupAttempt(authSourceHash, this.#clock());
      } catch {
        // Preserve the setup failure. The original attempt normally remains;
        // this fallback is only needed when a competing success cleared it.
      }
      throw error;
    }
  }

  async login(
    password: string,
    context: IdentityContext = {},
    options: { remember?: boolean } = {},
  ): Promise<LoginResult> {
    const { identity, sourceHash, authSourceHash } = await this.#verifyAdministrator(password, context);

    const sessionToken = issueSessionToken();
    const csrfToken = issueCsrfToken();
    const sessionId = randomUUID();
    const authenticatedAt = this.#clock();
    const idleExpiresAt = authenticatedAt + (options.remember ? REMEMBER_SESSION_TTL_MS : SESSION_IDLE_TTL_MS);
    const absoluteExpiresAt = authenticatedAt + (options.remember ? REMEMBER_SESSION_TTL_MS : SESSION_ABSOLUTE_TTL_MS);
    this.#store.transaction((transaction) => {
      const currentIdentity = transaction.adminIdentity();
      if (
        !currentIdentity ||
        currentIdentity.username !== identity.username ||
        currentIdentity.passwordHash !== identity.passwordHash ||
        currentIdentity.sessionGeneration !== identity.sessionGeneration
      ) {
        throw new IdentityError("invalid_credentials", "管理员凭据已发生变化，请重新登录");
      }
      transaction.pruneIdentityState(authenticatedAt);
      transaction.resetAuthLimit(authSourceHash);
      if (sourceHash !== authSourceHash) transaction.resetAuthLimit(sourceHash);
      transaction.createSession({
        sessionId,
        tokenDigest: sessionToken.digest,
        csrfDigest: csrfToken.digest,
        generation: identity.sessionGeneration,
        createdAt: authenticatedAt,
        idleExpiresAt,
        absoluteExpiresAt,
        userAgent: normalizeAuditUserAgent(context.userAgent),
        sourceAddress: normalizeAuditAddress(context.sourceAddress),
      });
      transaction.appendAudit({
        occurredAt: authenticatedAt,
        actorType: "ADMIN",
        actorId: identity.username,
        action: "admin.login",
        outcome: "SUCCESS",
        context,
        subjectType: "admin_session",
        subjectId: sessionId,
        requestId: context.requestId,
        remoteAddressHash: sourceHash,
        details: { generation: identity.sessionGeneration },
      });
    });

    return {
      sessionToken: sessionToken.token,
      csrfToken: csrfToken.token,
      username: identity.username,
      createdAt: authenticatedAt,
      idleExpiresAt,
      absoluteExpiresAt,
    };
  }

  /**
   * `touch: false` checks the session without extending its idle expiry. Reads
   * the browser sends on its own timers use it, so only the administrator's
   * own activity keeps a session alive.
   */
  authenticate(token: string, options: { touch?: boolean } = {}): AuthenticatedSession | undefined {
    const sessionDigest = sessionTokenDigest(token);
    if (!sessionDigest) return undefined;
    const now = this.#clock();
    let session = this.#store.read((transaction) => transaction.activeSession(sessionDigest, now));
    if (!session) return undefined;

    if (options.touch !== false && now - session.lastSeenAt >= SESSION_TOUCH_INTERVAL_MS) {
      this.#store.transaction((transaction) => transaction.touchActiveSession(sessionDigest, now));
      session = this.#store.read((transaction) => transaction.activeSession(sessionDigest, now));
      if (!session) return undefined;
    }
    return { session, token };
  }

  verifyCsrf(session: AuthenticatedSession, csrfToken: string | undefined): boolean {
    if (csrfToken === undefined) return false;
    const current = this.#currentSession(session, this.#clock());
    return current !== undefined && tokenMatchesDigest(csrfToken, current.csrfDigest);
  }

  logout(session: AuthenticatedSession, context: IdentityContext = {}): void {
    const now = this.#clock();
    this.#store.transaction((transaction) => {
      const revoked = transaction.revokeSession(session.session.sessionId, "logout", now);
      if (revoked) {
        transaction.appendAudit({
          occurredAt: now,
          actorType: "ADMIN",
          actorId: session.session.username,
          action: "admin.logout",
          context,
          outcome: "SUCCESS",
          subjectType: "admin_session",
          subjectId: session.session.sessionId,
          requestId: context.requestId,
        });
      }
    });
  }

  listSessions(session: AuthenticatedSession): AdminSessionSummary[] {
    const now = this.#clock();
    return this.#store.read((transaction) => {
      const current = this.#requireCurrentSession(transaction, session, now);
      return transaction.activeSessions(current.sessionId, now).map((entry) => ({
        sessionId: entry.sessionId,
        isCurrent: entry.sessionId === current.sessionId,
        userAgent: entry.userAgent,
        ipAddress: entry.sourceAddress,
        authMethod: "password",
        lastSeenAt: entry.lastSeenAt,
        expiresAt: Math.min(entry.idleExpiresAt, entry.absoluteExpiresAt),
      }));
    });
  }

  revokeSession(
    session: AuthenticatedSession,
    targetSessionId: string,
    context: IdentityContext = {},
  ): void {
    const now = this.#clock();
    this.#store.transaction((transaction) => {
      const current = this.#requireCurrentSession(transaction, session, now);
      if (!transaction.revokeActiveSession(targetSessionId, now)) return;
      transaction.appendAudit({
        occurredAt: now,
        actorType: "ADMIN",
        actorId: current.username,
        action: "admin.session_revoked",
        context,
        outcome: "SUCCESS",
        subjectType: "admin_session",
        subjectId: targetSessionId,
        requestId: context.requestId,
        remoteAddressHash: this.sourceHash(context.sourceAddress),
      });
    });
  }

  revokeOtherSessions(session: AuthenticatedSession, context: IdentityContext = {}): number {
    const now = this.#clock();
    return this.#store.transaction((transaction) => {
      const current = this.#requireCurrentSession(transaction, session, now);
      const count = transaction.revokeOtherSessions(current.sessionId, now);
      transaction.appendAudit({
        occurredAt: now,
        actorType: "ADMIN",
        actorId: current.username,
        action: "admin.sessions_revoke_others",
        context,
        outcome: "SUCCESS",
        subjectType: "admin_sessions",
        requestId: context.requestId,
        remoteAddressHash: this.sourceHash(context.sourceAddress),
        details: { revoked_count: count },
      });
      return count;
    });
  }

  revokeAllSessions(session: AuthenticatedSession, context: IdentityContext = {}): number {
    const now = this.#clock();
    return this.#store.transaction((transaction) => {
      const count = transaction.revokeAllSessions({
        reason: "admin_requested",
        now,
        sessionId: session.session.sessionId,
        tokenDigest: session.session.tokenDigest,
      });
      if (count === undefined) {
        throw new IdentityError("session_invalid", "会话不存在或已过期");
      }
      transaction.appendAudit({
        occurredAt: now,
        actorType: "ADMIN",
        actorId: session.session.username,
        action: "admin.sessions_revoke_all",
        context,
        outcome: "SUCCESS",
        subjectType: "admin_sessions",
        requestId: context.requestId,
        details: { revoked_count: count },
      });
      return count;
    });
  }

  /**
   * A signed-in browser is not enough to replace the password: the caller must
   * also know the current one. Wrong guesses count against the same per-source
   * limit as failed logins.
   */
  async changePassword(
    session: AuthenticatedSession,
    currentPassword: string,
    nextPassword: string,
    context: IdentityContext = {},
  ): Promise<void> {
    const { identity, sourceHash } = await this.#verifyAdministrator(currentPassword, context, {
      session,
      nextPassword,
    });
    if (currentPassword === nextPassword) {
      throw new IdentityError("password_unchanged", "新密码不能与当前密码相同");
    }
    const nextHash = await this.#runPasswordWork(
      "authenticated",
      () => hashPassword(nextPassword),
    );
    const changedAt = this.#clock();
    this.#store.transaction((transaction) => {
      const generation = transaction.updatePassword({
        passwordHash: nextHash,
        expectedPasswordHash: identity.passwordHash,
        expectedGeneration: identity.sessionGeneration,
        sessionId: session.session.sessionId,
        tokenDigest: session.session.tokenDigest,
        now: changedAt,
      });
      if (generation === undefined) {
        throw new IdentityError("session_invalid", "会话或管理员凭据已发生变化");
      }
      transaction.appendAudit({
        occurredAt: changedAt,
        actorType: "ADMIN",
        actorId: identity.username,
        action: "admin.password_changed",
        context: { ...context, changes: [redactedAuditChange("password")] },
        outcome: "SUCCESS",
        subjectType: "admin_identity",
        requestId: context.requestId,
        remoteAddressHash: sourceHash,
        details: { session_generation: generation },
      });
    });
  }

  apiClient(clientId: string): ApiClientAuthentication | undefined {
    const configured = this.#store.read((transaction) => transaction.activeApiClient(clientId));
    if (!configured || !configured.enabled) return undefined;
    return {
      clientId: configured.clientId,
      keyVersion: configured.keyVersion,
      secretFingerprint: configured.secretFingerprint,
    };
  }

  consumeApiNonce(
    clientId: string,
    nonce: string,
    timestampSeconds: number,
    expectedKeyVersion: number,
    expectedSecretFingerprint: string,
    verifiedAt = this.#clock(),
    expectedApiClientId?: string,
  ): boolean {
    return (
      this.consumeApiNonceWithStatus(
        clientId,
        nonce,
        timestampSeconds,
        expectedKeyVersion,
        expectedSecretFingerprint,
        verifiedAt,
        expectedApiClientId,
      ) === "accepted"
    );
  }

  consumeApiNonceWithStatus(
    clientId: string,
    nonce: string,
    timestampSeconds: number,
    expectedKeyVersion: number,
    expectedSecretFingerprint: string,
    verifiedAt = this.#clock(),
    expectedApiClientId?: string,
  ): ApiNonceConsumeOutcome {
    return this.#store.transaction((transaction) => {
      // The public identity can change while the request body is being read.
      // Verify it again under the same write lock that consumes the nonce.
      if (expectedApiClientId !== undefined && !transaction.isCurrentSiteApiClientId(clientId, expectedApiClientId)) {
        throw new IdentityError("api_client_invalid", "API 客户端身份已变更");
      }
      return transaction.consumeApiNonceWithStatus(
        clientId,
        nonce,
        timestampSeconds,
        expectedKeyVersion,
        expectedSecretFingerprint,
        verifiedAt,
      );
    });
  }

  auditApi(input: ApiAuditInput): void {
    const now = this.#clock();
    const siteId = input.siteId !== undefined
      ? input.siteId
      : (input.outcome === "SUCCESS" ? input.clientId : null);
    this.#store.transaction((transaction) => {
      transaction.appendAudit({
        occurredAt: now,
        actorType: input.outcome === "SUCCESS" ? "API_CLIENT" : "ANONYMOUS",
        actorId: input.outcome === "SUCCESS" ? input.clientId : undefined,
        action: input.action,
        context: { siteId },
        outcome: input.outcome,
        subjectType: "api_client",
        subjectId: input.clientId,
        requestId: input.requestId,
        details: input.details,
      });
    });
  }

  sourceHash(sourceAddress: string | undefined): string {
    return hashSource(this.#store.instanceSalt(), normalizeSource(sourceAddress));
  }

  authSourceHash(sourceAddress: string | undefined): string {
    return this.#passwordSources(sourceAddress).authSourceHash;
  }

  #passwordSources(sourceAddress: string | undefined) {
    const address = normalizeSource(sourceAddress);
    const bucket = normalizeSource(aggregateRateLimitSource(address));
    const salt = this.#store.instanceSalt();
    const sourceHash = hashSource(salt, address);
    return { sourceHash, authSourceHash: bucket === address ? sourceHash : hashSource(salt, bucket) };
  }

  #checkLimits(tx: IdentityReadTransaction, bucket: string, address: string, now: number): void {
    // Check the shared budget first. Older /128 bans apply until they expire.
    for (const key of bucket === address ? [bucket] : [bucket, address]) {
      const limit = tx.authLimit(key);
      if (limit && limit.blockedUntil > now) {
        throw rateLimited(Math.max(1, Math.ceil((limit.blockedUntil - now) / 1000)));
      }
    }
  }

  #retainSetupAttempt(sourceHash: string, now: number): void {
    this.#store.transaction((transaction) => {
      if (transaction.authLimit(sourceHash) === undefined) {
        transaction.recordAuthFailure(sourceHash, now);
      }
    });
  }

  #currentSession(
    session: AuthenticatedSession,
    now: number,
    transaction?: IdentityReadTransaction,
  ): AdminSession | undefined {
    const digest = sessionTokenDigest(session.token);
    if (!digest || digest !== session.session.tokenDigest) return undefined;
    const read = (tx: IdentityReadTransaction) => tx.activeSession(digest, now);
    const current = transaction ? read(transaction) : this.#store.read(read);
    return current?.sessionId === session.session.sessionId ? current : undefined;
  }

  #requireCurrentSession(
    transaction: IdentityReadTransaction,
    session: AuthenticatedSession,
    now: number,
  ): AdminSession {
    const current = this.#currentSession(session, now, transaction);
    if (!current) throw new IdentityError("session_invalid", "会话不存在或已过期");
    return current;
  }

  async #verifyAdministrator(
    password: string,
    context: IdentityContext,
    change?: { session: AuthenticatedSession; nextPassword: string },
  ) {
    const now = this.#clock();
    const { authSourceHash, sourceHash } = this.#passwordSources(context.sourceAddress);
    const identity = this.#store.read((tx) => {
      this.#checkLimits(tx, authSourceHash, sourceHash, now);
      if (change) {
        this.#requireCurrentSession(tx, change.session, now);
        assertNewPasswordLength(change.nextPassword);
      }
      return tx.adminIdentity();
    });
    if (!identity) throw new IdentityError("identity_not_initialized", "管理员身份尚未初始化");

    try {
      const valid = await this.#runPasswordWork(change ? "authenticated" : "anonymous", () =>
        verifyPassword(password, identity.passwordHash),
      );
      if (valid) return { identity, authSourceHash, sourceHash };
    } catch (error) {
      if (!(error instanceof PasswordInputError)) throw error;
    }

    const failureAt = this.#clock();
    const reason = change ? "current_password_incorrect" : "invalid_credentials";
    this.#store.transaction((tx) => {
      if (change) this.#requireCurrentSession(tx, change.session, failureAt);
      const next = tx.recordAuthFailure(authSourceHash, failureAt);
      tx.appendAudit({
        occurredAt: failureAt,
        actorType: change ? "ADMIN" : "ANONYMOUS",
        actorId: change ? identity.username : undefined,
        action: change ? "admin.password_changed" : "admin.login",
        outcome: "FAILURE",
        context,
        subjectType: "admin_identity",
        requestId: context.requestId,
        remoteAddressHash: sourceHash,
        details: { reason: next.failureCount >= AUTH_FAILURE_THRESHOLD ? "throttled" : reason },
      });
    });
    throw new IdentityError(reason, change ? "当前密码不正确" : "用户名或密码错误");
  }

  async #runPasswordWork<T>(lane: "authenticated" | "anonymous", operation: () => Promise<T>): Promise<T> {
    const anonymous = lane === "anonymous";
    if (
      this.#passwordJobs >= PASSWORD_WORK_TOTAL_LIMIT ||
      (anonymous && this.#anonymousJobs >= PASSWORD_WORK_ANONYMOUS_LIMIT)
    ) {
      throw new IdentityError("password_work_busy", "密码验证服务当前繁忙，请稍后重试", 1);
    }
    const previous = this.#passwordTail;
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#passwordTail = promise;
    this.#passwordJobs++;
    if (anonymous) this.#anonymousJobs++;
    await previous;
    try {
      if (anonymous) {
        const delay = this.#store.transaction((tx) => tx.takeAnonymousPasswordBudget(this.#clock()));
        if (delay !== undefined) throw rateLimited(delay);
      }
      return await operation();
    } finally {
      this.#passwordJobs--;
      if (anonymous) this.#anonymousJobs--;
      resolve();
    }
  }
}

export function fingerprintApiSecret(secret: string): string {
  return createHash("sha256")
    .update("perpay-api-secret-v1\0", "utf8")
    .update(Buffer.from(secret, "base64url"))
    .digest("hex");
}

function identityAlreadyInitialized(): IdentityError {
  return new IdentityError(
    "identity_already_initialized",
    "administrator setup has already been completed",
  );
}

function sessionTokenDigest(token: string): string | undefined {
  try {
    return digestToken(token);
  } catch {
    return undefined;
  }
}

function normalizeSource(sourceAddress: string | undefined): string {
  if (typeof sourceAddress !== "string" || sourceAddress.length === 0) return "unknown";
  const normalized = sourceAddress.trim();
  if (normalized.length === 0) return "unknown";
  return normalized.slice(0, SOURCE_MAX_LENGTH);
}

function hashSource(salt: string, address: string): string {
  return createHash("sha256")
    .update(salt, "utf8")
    .update("\0", "ascii")
    .update(address, "utf8")
    .digest("hex");
}

function rateLimited(seconds: number): IdentityError {
  return new IdentityError("auth_rate_limited", "密码验证请求过于频繁，请稍后重试", seconds);
}

export const IDENTITY_LIMITS = Object.freeze({
  sessionIdleMs: SESSION_IDLE_TTL_MS,
  sessionAbsoluteMs: SESSION_ABSOLUTE_TTL_MS,
  rememberSessionMs: REMEMBER_SESSION_TTL_MS,
  authWindowMs: AUTH_WINDOW_MS,
  apiSignatureSkewMs: API_SIGNATURE_SKEW_MS,
});
