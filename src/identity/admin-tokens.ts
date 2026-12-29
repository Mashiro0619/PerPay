// SPDX-License-Identifier: MIT
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import type { AppDatabase } from "../database/database.ts";
import { assertChangedOnce, statementFor } from "../database/statement.ts";
import { appendAuditEvent } from "../database/identity-store.ts";
import type { SettingsAuditContext } from "../settings/store.ts";

export const adminScopes = ["read", "operate", "secrets"] as const;
export const nativeTokenSecrets = ["api_secret", "webhook_secret"] as const;
export const epayTokenSecrets = ["epay_v1", "epay_merchant", "epay_platform"] as const;
export type AdminScope = typeof adminScopes[number];
export interface AdminPrincipal {
  readonly tokenId: string;
  readonly actorId: string;
  readonly scopes: readonly AdminScope[];
}

// No implicit permission for new endpoints, even with all three scopes.
// The OpenAPI parity test checks every entry and its required scope.
export const adminTokenRoutes: Record<AdminScope, readonly string[]> = {
  read: [
    "GET /system/status",
    "GET /settings/site-defaults",
    "GET /alipay-accounts",
    "GET /sites",
    "GET /sites/overview",
    "GET /sites/{clientId}",
    "GET /sites/{clientId}/epay",
    "GET /work-items/summary",
    "GET /orders",
    "GET /orders/{orderId}",
    "GET /webhooks/deliveries",
    "GET /webhooks/deliveries/{deliveryId}",
    "GET /webhooks/deliveries/{deliveryId}/attempts",
    "GET /sites/{clientId}/orders",
    "GET /sites/{clientId}/orders/{orderId}",
    "GET /sites/{clientId}/webhooks/deliveries",
    "GET /sites/{clientId}/webhooks/deliveries/{deliveryId}",
    "GET /sites/{clientId}/work-items/summary",
  ],
  operate: [
    "POST /sites",
    "PUT /sites/{clientId}",
    "PUT /sites/{clientId}/epay",
    "POST /sites/{clientId}/webhooks/actions/test",
    "POST /webhooks/deliveries/{deliveryId}/actions/retry",
    "POST /sites/{clientId}/webhooks/deliveries/{deliveryId}/actions/retry",
  ],
  secrets: [
    "POST /sites/{clientId}/integration/export",
    ...nativeTokenSecrets.flatMap(purpose => secretRoutes(purpose, ["view", "rotate", "revoke-previous"])),
    ...epayTokenSecrets.flatMap(purpose => secretRoutes(purpose, ["view", "rotate"])),
  ],
};

function secretRoutes(purpose: string, actions: readonly string[]) {
  return actions.map(action => `POST /sites/{clientId}/secrets/${purpose}/actions/${action}`);
}

function routeSegment(segment: string) {
  if (segment === "{clientId}") return "[A-Za-z0-9][A-Za-z0-9._-]{2,63}";
  if (segment === "{orderId}" || segment === "{deliveryId}") {
    return "[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}";
  }
  return segment.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&");
}

const routeMatchers = adminScopes.map(scope => {
  const paths = adminTokenRoutes[scope].map(route => route.split("/").map(routeSegment).join("/"));
  return { scope, pattern: new RegExp("^(?:" + paths.join("|") + ")$") };
});

export function adminScopeFor(method: string, path: string) {
  if (!path.startsWith("/api/admin/v1/")) return null;
  const target = method + " " + path.slice("/api/admin/v1".length);
  for (const rule of routeMatchers) if (rule.pattern.test(target)) return rule.scope;
  return null;
}

export const createAdminTokenSchema = z.object({
  name: z.string().trim().min(1).max(64).refine(name => name.isWellFormed() && !/\p{Cc}/u.test(name)),
  scopes: z.array(z.enum(adminScopes)).min(1).max(3)
    .refine(scopes => new Set(scopes).size === scopes.length)
    .transform(scopes => adminScopes.filter(scope => scopes.includes(scope))),
  expires_at: z.iso.datetime({ offset: true }).transform(value => Date.parse(value)).pipe(z.int().positive()),
}).strict();

const tokenDigest = (raw: string) => createHash("sha256").update(raw).digest("hex");
const activeWindow = "revoked_at IS NULL AND created_at <= ? AND expires_at > ?";
const findToken = statementFor(`
  SELECT token_id, scopes, last_used_at, last_ip_hash FROM admin_api_tokens
  WHERE token_hash = ? AND ${activeWindow}`);
const activeToken = statementFor(`SELECT 1 FROM admin_api_tokens WHERE token_id = ? AND ${activeWindow}`);
const recordUse = statementFor(`
  UPDATE admin_api_tokens SET last_used_at = ?, last_ip_hash = ?
  WHERE token_id = ? AND ${activeWindow}`);

const fields = "token_id,name,prefix,scopes,created_by,created_at,expires_at,revoked_at,last_used_at";
type Row = {
  token_id: string;
  name: string;
  prefix: string;
  scopes: string;
  created_by: string;
  created_at: bigint;
  expires_at: bigint;
  revoked_at: bigint | null;
  last_used_at: bigint | null;
};

function view(row: Row) {
  const iso = (t: bigint | null) => t === null ? null : new Date(Number(t)).toISOString();
  return { ...row, scopes: JSON.parse(row.scopes) as AdminScope[],
    created_at: iso(row.created_at), expires_at: iso(row.expires_at),
    revoked_at: iso(row.revoked_at), last_used_at: iso(row.last_used_at) };
}

export class AdminTokens {
  readonly #db: AppDatabase;
  readonly #clock: () => number;

  constructor(database: AppDatabase, clock = Date.now) {
    this.#db = database;
    this.#clock = clock;
  }

  list() {
    return this.#db.read(db => {
      const rows = db.prepare(`SELECT ${fields} FROM admin_api_tokens ORDER BY created_at DESC, token_id`).all() as unknown as Row[];
      return rows.map(view);
    });
  }

  create(input: z.infer<typeof createAdminTokenSchema>, audit: SettingsAuditContext) {
    const now = this.#clock();
    if (input.expires_at <= now) return null;
    const token = "pp_adm_" + randomBytes(32).toString("base64url");
    const id = randomUUID();
    return this.#db.write(db => {
      const row = db.prepare(`INSERT INTO admin_api_tokens
        (token_id,token_hash,name,prefix,scopes,created_by,created_at,expires_at)
        VALUES (?,?,?,?,?,?,?,?) RETURNING ${fields}`)
        .get(id, tokenDigest(token), input.name, token.slice(0, 15), JSON.stringify(input.scopes),
          audit.actorId, now, input.expires_at) as Row | undefined;
      if (!row) throw new Error("administrator token was not created");
      appendAuditEvent(db, { ...audit, actorType: "ADMIN", action: "admin_token.created", outcome: "SUCCESS",
        occurredAt: now, subjectType: "admin_token", subjectId: id,
        details: { scopes: input.scopes, expires_at: input.expires_at } });
      return { token, record: view(row) };
    });
  }

  revoke(id: string, audit: SettingsAuditContext): boolean {
    const now = this.#clock();
    return this.#db.write(db => {
      const result = db.prepare("UPDATE admin_api_tokens SET revoked_at=max(created_at,?) WHERE token_id=? AND revoked_at IS NULL")
        .run(now, id);
      if (Number(result.changes) === 0) {
        const prior = db.prepare("SELECT revoked_at FROM admin_api_tokens WHERE token_id=?").get(id);
        if (!prior) return false;
        if (prior.revoked_at === null) throw new Error("administrator token revocation was not recorded");
        return true;
      }
      appendAuditEvent(db, { ...audit, actorType: "ADMIN", action: "admin_token.revoked", outcome: "SUCCESS",
        occurredAt: now, subjectType: "admin_token", subjectId: id, details: {} });
      return true;
    });
  }

  authenticate(header: string, ipHash: string): AdminPrincipal | null {
    const match = /^Bearer (pp_adm_[A-Za-z0-9_-]{43})$/i.exec(header);
    if (!match) return null;
    const now = this.#clock();
    const row = this.#db.read(db => findToken(db).get(tokenDigest(match[1]!), now, now));
    if (!row) return null;
    const tokenId = String(row.token_id);
    if (row.last_ip_hash !== ipHash || row.last_used_at == null || Number(row.last_used_at) + 60_000 <= now) {
      this.#db.write(db => {
        const result = recordUse(db).run(now, ipHash, tokenId, now, now);
        assertChangedOnce(result.changes, "administrator token usage");
      });
    }
    return { tokenId, actorId: "token:" + tokenId, scopes: JSON.parse(String(row.scopes)) as AdminScope[] };
  }

  // Recheck directly before a mutation after an asynchronous body read.
  active(id: string): boolean {
    const now = this.#clock();
    return this.#db.read(db => activeToken(db).get(id, now, now) !== undefined);
  }
}
