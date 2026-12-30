// SPDX-License-Identifier: MIT
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { z } from "zod";
import { currentAuditContext } from "../audit/context.ts";
import { adminScopes, adminTokenRoutes, type AdminScope } from "../identity/admin-tokens.ts";
import {
  assertSiteLedger, assertSiteOrder, assertSiteResource, siteHasLedgerEvidence,
  SITE_ADMIN_ROUTES, type SiteResource,
} from "../sites/admin-scope.ts";
import { siteClientIdSchema } from "../sites/model.ts";
import type { AppDependencies, AppEnvironment } from "./app.ts";
import type { createAdminAccess } from "./admin-access.ts";
import { HttpApiError } from "./errors.ts";

// A bare path is session-only. Each website variant opts in independently.
type Owner = SiteResource | "ledger";
type Endpoint<Path extends string> = Path | ({
  path: Path;
  token?: AdminScope;
} & ({ site?: never; siteToken?: never } | { site: true | Owner; siteToken?: AdminScope }));

type Method = "GET" | "POST" | "PUT" | "DELETE";
type AdminContext = Context<AppEnvironment>;
type AdminHandlers<Path extends string = string> = [
  ...MiddlewareHandler<AppEnvironment>[],
  (context: Context<AppEnvironment, Path>) => Response | Promise<Response>,
];
export type JsonIssues = "firstField" | "collectionPolicy" | "cidrs" | "order";
export type JsonOptions<Input> = {
  maximumBytes?: number;
  issues?: JsonIssues;
  bindSite?: "api_client_id" extends keyof Input ? true : never;
};

export type AdminWrite<Key = void> = <Input>(
  method: "POST" | "PUT" | "DELETE",
  endpoint: Endpoint<string>,
  schema: z.ZodType<Input>,
  handle: (context: AdminContext, input: Input, key: Key) => Response | Promise<Response>,
  options?: JsonOptions<Input>,
) => void;

export type RegisterAdmin = <Path extends string>(
  method: Method, endpoint: Endpoint<Path>, ...handlers: AdminHandlers<Path>
) => void;

const base = "/api/admin/v1";
const sitePrefix = "/sites/:clientId";
const grantByRoute = new Map<string, AdminScope>();
for (const scope of adminScopes) {
  for (const route of adminTokenRoutes[scope]) {
    if (grantByRoute.has(route)) throw new Error("duplicate management token grant: " + route);
    grantByRoute.set(route, scope);
  }
}

const resourceKeys = {
  order: "orderId", delivery: "deliveryId", match: "paymentMatchId",
  candidate: "candidateId", exception: "exceptionId", ledger: "ledgerEntryId",
} as const satisfies Record<Owner, string>;

function siteScope(
  { sites, database, demoMode }: AppDependencies, owner: true | Owner,
): MiddlewareHandler<AppEnvironment> {
  return async (context, next) => {
    const clientId = context.req.param("clientId")!;
    const site = siteClientIdSchema.safeParse(clientId).success && sites?.get(clientId);
    if (!site) throw new HttpApiError(404, "site_not_found", "业务网站不存在");
    const values = new URL(context.req.url).searchParams;
    if (values.has("api_client_id")) throw new HttpApiError(422, "validation_failed", "网站身份只能由路径指定");
    if (demoMode && !["GET", "HEAD"].includes(context.req.method) && !context.req.path.endsWith("/orders/export")) {
      throw new HttpApiError(403, "demo_read_only", "当前操作不可用。");
    }
    context.set("adminSiteId", clientId);
    const audit = currentAuditContext();
    if (audit) {
      audit.siteId = clientId;
      audit.siteName = site.configuration.name;
    }
    database.read(db => {
      if (owner !== true && owner !== "ledger") {
        assertSiteResource(db, clientId, owner, context.req.param(resourceKeys[owner])!);
      }
      const order = values.get("order_id");
      if (order) assertSiteOrder(db, clientId, order);
      if (owner === "ledger") {
        const ledger = context.req.param(resourceKeys.ledger)!;
        assertSiteLedger(db, clientId, ledger);
        if (!order && !siteHasLedgerEvidence(db, clientId, ledger)) {
          throw new HttpApiError(404, "ledger_entry_not_found", "请从本站订单选择共享流水");
        }
      }
    });
    await next();
  };
}

export function createAdminRoutes(
  app: Hono<AppEnvironment>, dependencies: AppDependencies,
  access: ReturnType<typeof createAdminAccess>,
  readJson: <Input>(context: AdminContext, schema: z.ZodType<Input>, options?: JsonOptions<Input>) => Promise<Input>,
) {
  const { adminSession: session, requireSessionWrite, requireAdminWrite } = access;
  const registered = new Set<string>();
  const scoped = new Map<string, { owner: true | Owner; handlers: AdminHandlers }>();

  // Check both directions against the separate bearer allowlist. Identity is
  // still checked before routing, including on unknown paths and wrong methods.
  function verify(method: Method, path: string, token?: AdminScope) {
    const key = method + " " + path.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
    if (registered.has(key)) throw new Error("duplicate admin operation: " + key);
    if (grantByRoute.get(key) !== token) throw new Error("management token grant mismatch: " + key);
    registered.add(key);
  }

  const admin: RegisterAdmin = (method, endpoint, ...handlers) => {
    const operation = typeof endpoint === "string" ? { path: endpoint } : endpoint;
    const { path, token, site, siteToken } = operation;
    verify(method, path, token);
    app.on(method, base + path, session, ...handlers);
    if (site === undefined) return;

    verify(method, sitePrefix + path, siteToken);
    const segments = path.split("/");
    const owner = Object.entries(resourceKeys).find(([, param]) => segments.includes(":" + param));
    if ((owner?.[0] ?? true) !== site) throw new Error("website ownership mismatch: " + path);
    scoped.set(method + " " + path, { owner: site, handlers });
  };

  // Keep the original registration precedence. No website route can be
  // exposed solely by adding a handler or solely by editing the allowlist.
  function mountSites() {
    for (const [method, suffix] of SITE_ADMIN_ROUTES) {
      const key = method + " " + suffix;
      const entry = scoped.get(key);
      if (!entry) throw new Error("missing website operation: " + key);
      scoped.delete(key);
      if (dependencies.sites) {
        app.on(method, base + sitePrefix + suffix, session, siteScope(dependencies, entry.owner), ...entry.handlers);
      }
    }
    if (scoped.size) throw new Error("unexpected website operation: " + scoped.keys().next().value);
  }

  // Resolve a path resource before reading a body. Authentication and audit
  // for the actual write still run after the await, in the operation handler.
  function writes<Key>(
    prefix: string, resolve: (context: AdminContext) => Key, mode: "admin" | "session" = "admin",
  ): AdminWrite<Key> {
    const check = mode === "session" ? requireSessionWrite : requireAdminWrite;
    return (method, endpoint, schema, handle, options) => {
      const target = typeof endpoint === "string" ? prefix + endpoint : { ...endpoint, path: prefix + endpoint.path };
      admin(method, target, async context => {
        check(context);
        const key = resolve(context);
        const input = await readJson(context, schema, options);
        return handle(context, input, key);
      });
    };
  }

  return {
    admin, writes, mountSites,
    write: writes<void>("", () => undefined),
    sessionWrite: writes<void>("", () => undefined, "session"),
  };
}
