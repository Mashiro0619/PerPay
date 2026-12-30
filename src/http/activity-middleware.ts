// SPDX-License-Identifier: MIT
import type { Context, Env, MiddlewareHandler } from "hono";
import { routePath } from "hono/route";
import type { AppDatabase } from "../database/database.ts";
import { statementFor } from "../database/statement.ts";
import type { ActivityRecorder } from "../audit/activity.ts";
import { createAuditContext, runWithAuditContext, type AuditScope } from "../audit/context.ts";

const committedEvents = statementFor(`
  SELECT context.event_id, context.site_id, context.site_name, event.subject_type, event.subject_id
    FROM audit_event_context context JOIN audit_events event USING(event_id)
   WHERE context.activity_id = ?
`);
const orderSite = statementFor(`
  SELECT o.api_client_id AS site_id, json_extract(s.configuration, '$.name') AS site_name
    FROM payment_orders o LEFT JOIN sites s ON s.client_id = o.api_client_id
   WHERE o.order_id = ?
`);
const site = statementFor("SELECT client_id AS site_id, json_extract(configuration, '$.name') AS site_name FROM sites WHERE client_id = ?");

export function httpActivityMiddleware<E extends Env>(options: {
  database: Pick<AppDatabase, "read">;
  recorder?: ActivityRecorder | undefined;
  sourceAddress: (context: Context<E>) => string;
  requestId: (context: Context<E>) => string;
  isStaticAsset?: ((path: string) => boolean) | undefined;
  clock?: (() => number) | undefined;
}): MiddlewareHandler<E> {
  const clock = options.clock ?? Date.now;

  function linkEvents(scope: AuditScope, context: Context<E>) {
    if (scope.coreEventIds.length) {
      // Use only committed events. Several writes can refer to the same site or subject.
      const rows = options.database.read(db => committedEvents(db).all(scope.activityId));
      const websites = new Map<string, unknown>();
      const subjects = new Map<string, typeof rows[number]>();
      const ids: string[] = [];
      for (const row of rows) {
        ids.push(String(row.event_id));
        if (typeof row.site_id === "string") websites.set(row.site_id, row.site_name);
        if (typeof row.subject_id === "string") subjects.set(`${row.subject_type}:${row.subject_id}`, row);
      }
      if (websites.size === 1) {
        const [id, name] = websites.entries().next().value!;
        scope.siteId = id;
        scope.siteName = typeof name === "string" ? name : null;
      } else if (websites.size > 1) {
        scope.siteId = scope.siteName = null;
      }
      if (subjects.size === 1) {
        const subject = subjects.values().next().value!;
        scope.subjectType = typeof subject.subject_type === "string" ? subject.subject_type : null;
        scope.subjectId = String(subject.subject_id);
      }
      return ids;
    }

    if (scope.actorType !== "ANONYMOUS" && context.res.status < 400) {
      const orderId = context.req.param("orderId");
      const id = orderId || context.req.param("clientId");
      if (!id) return [];
      const lookup = orderId ? orderSite : site;
      const row = options.database.read(db => lookup(db).get(id));
      if (row) {
        scope.siteId = String(row.site_id);
        scope.siteName = typeof row.site_name === "string" ? row.site_name : null;
        scope.subjectType = orderId ? "order" : "website";
        scope.subjectId = id;
      }
    }
    return [];
  }

  return async (context, next) => {
    let address: string | null = null;
    try { address = options.sourceAddress(context); } catch { /* The owning route reports malformed forwarded headers. */ }
    const scope = createAuditContext({ requestId: options.requestId(context), sourceAddress: address,
      userAgent: context.req.header("user-agent"), actorType: "ANONYMOUS" });
    const startedAt = clock(), started = performance.now();
    const recorder = options.recorder;
    if (!recorder || options.isStaticAsset?.(context.req.path)) return runWithAuditContext(scope, next);

    await runWithAuditContext(scope, async () => {
      try {
        await next();
      } finally {
        let coreIds: string[] = [];
        try { coreIds = linkEvents(scope, context); } catch { /* Observer failures must not reject a committed operation. */ }
        let route = "/unmatched";
        try {
          const matched = routePath(context, -1);
          if (matched && matched !== "*" && matched !== "/*") route = matched;
        } catch { /* Unmatched routes contain no safe identifiers. */ }
        const status = context.res.status;
        const failed = status >= 400 || scope.errorCode !== null;
        const method = context.req.method;
        recorder.record({
          action: "http.request", sourceType: "HTTP", occurredAt: startedAt,
          activityId: scope.activityId, requestId: scope.requestId, actorType: scope.actorType, actorId: scope.actorId,
          siteId: scope.siteId, siteName: scope.siteName, sourceAddress: scope.sourceAddress, userAgent: scope.userAgent,
          subjectType: scope.subjectType, subjectId: scope.subjectId,
          httpMethod: method, route, httpStatus: status, durationMs: Math.max(0, Math.round(performance.now() - started)),
          outcome: failed ? "FAILURE" : "SUCCESS",
          aggregate: !coreIds.length && (method === "GET" || method === "HEAD" || (scope.actorType === "ANONYMOUS" && failed)),
          details: scope.errorCode ? { error_code: scope.errorCode } : {},
          coreEventIds: coreIds,
        });
      }
    });
  };
}
