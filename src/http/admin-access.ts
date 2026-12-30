// SPDX-License-Identifier: MIT
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { currentAuditContext } from "../audit/context.ts";
import { AdminTokens, adminScopeFor } from "../identity/admin-tokens.ts";
import type { AuthenticatedSession, IdentityService } from "../identity/service.ts";
import type { AppDependencies, AppEnvironment } from "./app.ts";
import { HttpApiError } from "./errors.ts";
import { PublicCheckoutRateLimiter } from "./public-checkout-rate-limit.ts";

const SESSION_COOKIE = "perpay_session";
const SECURE_SESSION_COOKIE = "__Host-perpay_session";
const CSRF_COOKIE = "perpay_csrf";
const SECURE_CSRF_COOKIE = "__Host-perpay_csrf";
const SESSION_COOKIE_MAX_AGE_SECONDS = 12 * 60 * 60;

type AdminContext = Context<AppEnvironment>;

export function createAdminAccess(dependencies: AppDependencies, remoteAddress: (context: AdminContext) => string) {
  const adminSession = requireAdminSession(dependencies.identity, dependencies.config.secureCookies);
  const adminTokens = new AdminTokens(dependencies.database, dependencies.clock);
  const tokenBudget = new PublicCheckoutRateLimiter({
    sourceBurst: 60, sourceRequestsPerSecond: 10, globalBurst: 300, globalRequestsPerSecond: 80,
  });

  const bearerAuth: MiddlewareHandler<AppEnvironment> = async (context, next) => {
    const mcp = context.req.path === "/mcp";
    const authorization = context.req.header("authorization");
    if (!mcp && authorization === undefined) return next();
    if (dependencies.demoMode) throw new HttpApiError(403, "demo_read_only", "演示环境不支持管理令牌。");
    if (context.req.header("origin") !== undefined) requireSameOrigin(context, dependencies.config.publicOrigin);
    const ip = remoteAddress(context);
    if (!tokenBudget.take(ip)) throw new HttpApiError(429, "api_rate_limited", "管理请求过于频繁，请稍后重试。", 1);
    const principal = adminTokens.authenticate(authorization ?? "", dependencies.identity.sourceHash(ip));
    if (!principal) {
      context.header("www-authenticate", 'Bearer realm="PerPay"');
      throw new HttpApiError(401, "admin_token_invalid", "管理令牌无效或已过期。");
    }
    const auditScope = currentAuditContext();
    if (auditScope) { auditScope.actorType = "ADMIN"; auditScope.actorId = principal.actorId; }
    if (!mcp) {
      const required = adminScopeFor(context.req.method, context.req.path);
      if (!required || !principal.scopes.includes(required)) {
        throw new HttpApiError(403, "admin_token_forbidden", "管理令牌无权执行此操作。");
      }
    }
    context.set("adminToken", { ...principal, active: () => adminTokens.active(principal.tokenId) });
    return next();
  };

  function requireSessionWrite(context: Context<AppEnvironment>) {
    requireJsonContentType(context);
    requireSameOrigin(context, dependencies.config.publicOrigin);
    requireCsrf(context, dependencies.identity, dependencies.config.secureCookies);
  }

  // Both delegated and browser reads can outlive the authority that admitted
  // them. A post-read check never extends an idle browser session.
  function actor(context: AdminContext, touch: boolean) {
    const token = context.get("adminToken");
    if (!token) return requireCurrentSession(context, dependencies.identity, touch).session.username;
    if (!token.active()) throw new HttpApiError(401, "admin_token_invalid", "管理令牌无效或已过期。");
    return token.actorId;
  }

  function afterAdminRead(context: AdminContext) {
    actor(context, false);
  }

  // This check includes revocations while the body was being uploaded.
  function adminAudit(context: Context<AppEnvironment>) {
    return {
      actorId: actor(context, true),
      expectedClientId: context.get("adminSiteId"),
      requestId: context.get("requestId"),
      remoteAddressHash: dependencies.identity.sourceHash(
        remoteAddress(context),
      ),
    };
  }

  return {
    adminSession, bearerAuth, adminTokens, adminAudit, afterAdminRead, requireSessionWrite,
    financialWrite: requireFinancialWrite(dependencies.identity, dependencies.config.publicOrigin, dependencies.config.secureCookies),
  };
}

function requireAdminSession(identity: IdentityService, secureCookies: boolean): MiddlewareHandler<AppEnvironment> {
  return async (context, next) => {
    if (context.get("adminToken")) return next();
    const token = getCookie(context, sessionCookieName(secureCookies));
    // The console marks reads made without recent input, such as status polling.
    // They are served but do not postpone the idle expiry. Omitting the header
    // only restores the default, so it grants nothing to a caller.
    const unattended = ["GET", "HEAD"].includes(context.req.method) && context.req.header("x-perpay-unattended") === "1";
    const authenticated = token ? identity.authenticate(token, { touch: !unattended }) : undefined;
    if (!authenticated) throw new HttpApiError(401, "session_invalid", "会话不存在或已过期");
    context.set("adminSession", authenticated);
    const auditScope = currentAuditContext();
    if (auditScope) { auditScope.actorType = "ADMIN"; auditScope.actorId = authenticated.session.username; }
    await next();
  };
}

function requireFinancialWrite(
  identity: IdentityService,
  publicOrigin: string,
  secureCookies: boolean,
): MiddlewareHandler<AppEnvironment> {
  return async (context, next) => {
    if (!context.get("adminToken")) {
      requireSameOrigin(context, publicOrigin);
      requireCsrf(context, identity, secureCookies);
    }
    requireJsonContentType(context);
    await next();
  };
}

export function requireCurrentSession(
  context: Context<AppEnvironment>,
  identity: IdentityService,
  touch = true,
): AuthenticatedSession {
  const current = identity.authenticate(context.get("adminSession").token, { touch });
  if (!current) throw new HttpApiError(401, "session_invalid", "会话不存在或已过期");
  context.set("adminSession", current);
  return current;
}

export function requireSameOrigin(context: Context<AppEnvironment>, expectedOrigin: string): void {
  const origin = context.req.header("origin");
  if (origin !== expectedOrigin) {
    throw new HttpApiError(403, "origin_not_allowed", "请求来源不受信任");
  }
  const fetchSite = context.req.header("sec-fetch-site");
  if (fetchSite !== undefined && fetchSite !== "same-origin" && fetchSite !== "none") {
    throw new HttpApiError(403, "origin_not_allowed", "请求来源不受信任");
  }
}

export function requireCsrf(
  context: Context<AppEnvironment>,
  identity: IdentityService,
  secureCookies: boolean,
): void {
  const csrf = context.req.header("x-csrf-token");
  const csrfCookie = getCookie(context, csrfCookieName(secureCookies));
  if (
    csrf === undefined ||
    csrfCookie === undefined ||
    csrf !== csrfCookie ||
    !identity.verifyCsrf(context.get("adminSession"), csrf)
  ) {
    throw new HttpApiError(403, "csrf_invalid", "CSRF 令牌无效");
  }
}

export function requireJsonContentType(context: Context<AppEnvironment>): void {
  const contentType = context.req.header("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    throw new HttpApiError(415, "unsupported_media_type", "请求必须使用 application/json");
  }
}

export function setAuthenticationCookies(
  context: Context<AppEnvironment>,
  sessionToken: string,
  csrfToken: string,
  secure: boolean,
  maxAgeSeconds = SESSION_COOKIE_MAX_AGE_SECONDS,
): void {
  setCookie(context, sessionCookieName(secure), sessionToken, {
    path: "/",
    httpOnly: true,
    secure,
    sameSite: "Strict",
    maxAge: maxAgeSeconds,
    priority: "High",
  });
  setCookie(context, csrfCookieName(secure), csrfToken, {
    path: "/",
    httpOnly: false,
    secure,
    sameSite: "Strict",
    maxAge: maxAgeSeconds,
    priority: "High",
  });
}

export function clearAuthenticationCookies(context: Context<AppEnvironment>, secure: boolean): void {
  context.header("clear-site-data", '"cookies", "cache"');
  deleteCookie(context, sessionCookieName(secure), {
    path: "/",
    secure,
    sameSite: "Strict",
  });
  deleteCookie(context, csrfCookieName(secure), {
    path: "/",
    secure,
    sameSite: "Strict",
  });
}

function sessionCookieName(secure: boolean): string {
  return secure ? SECURE_SESSION_COOKIE : SESSION_COOKIE;
}

function csrfCookieName(secure: boolean): string {
  return secure ? SECURE_CSRF_COOKIE : CSRF_COOKIE;
}
