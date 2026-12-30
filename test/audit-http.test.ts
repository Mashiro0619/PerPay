import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { describe, it } from "node:test";
import { Hono } from "hono";
import { createApp } from "../src/http/app.ts";
import { mountAuditRoutes } from "../src/http/audit-routes.ts";
import { auditExportSchema, type RawAuditCaptureState } from "../src/audit/query.ts";
import { ActivityRecorder } from "../src/audit/activity.ts";
import { appendAuditEvent } from "../src/database/identity-store.ts";
import { MaintenanceController } from "../src/maintenance/controller.ts";
import { beijingDate } from "../src/shared/created-dates.ts";
import type { AuditEventDetail, AuditEventPage, AuditMetadata } from "../src/shared/audit.ts";
import { createConfiguredHttpServices, HTTP_TEST_ADMIN_PASSWORD } from "./http-fixture.ts";
import { AUDIT_TEST_NOW, auditQueryFixture } from "./audit-query-fixture.ts";

async function fixture(demoMode = false) {
  const temporaryRoot = realpathSync(tmpdir());
  const directory = mkdtempSync(join(temporaryRoot, "perpay-audit-http-"));
  const services = await createConfiguredHttpServices({ directory, apiSecret: null,
    collectionCodePayload: "https://qr.alipay.com/audit-test", environment: { PERPAY_TRUSTED_PROXY_CIDRS: "127.0.0.1/32" } });
  const now = Date.now();
  const app = createApp({ ...services, clock: () => now, startedAt: new Date(now), demoMode });
  const network = { incoming: { socket: { remoteAddress: "127.0.0.1", remotePort: 12345, remoteFamily: "IPv4" } } };
  async function login() {
    const response = await app.request("/api/admin/v1/session/login", { method: "POST", headers: {
      origin: services.config.publicOrigin, "content-type": "application/json", "user-agent": "Audit HTTP test", "x-forwarded-for": "198.51.100.15",
    }, body: JSON.stringify({ password: HTTP_TEST_ADMIN_PASSWORD }) }, network);
    assert.equal(response.status, 200);
    const body = await response.json() as { data: { csrf_token: string } };
    const cookie = response.headers.getSetCookie().map(value => value.split(";", 1)[0]).join("; ");
    return { cookie, headers: { cookie, origin: services.config.publicOrigin, "content-type": "application/json", "x-csrf-token": body.data.csrf_token, "user-agent": "Audit HTTP test", "x-forwarded-for": "198.51.100.15" } };
  }
  return { ...services, app, now, network, login, exportBody: { created_from: beijingDate(now), created_to: beijingDate(now) },
    close() {
      services.database.close();
      const target = realpathSync(directory);
      assert.equal(dirname(target), temporaryRoot);
      assert.ok(basename(target).startsWith("perpay-audit-http-"));
      rmSync(target, { recursive: true, force: true });
    } };
}

describe("administrator audit HTTP", () => {
  it("protects list, metadata and detail with the real administrator session and returns no-store projections", async () => {
    const test = await fixture();
    try {
      const seeded = test.database.write(db => appendAuditEvent(db, { occurredAt: test.now, actorType: "ADMIN", actorId: "admin", action: "settings.display_updated", outcome: "SUCCESS",
        context: { sourceAddress: "198.51.100.9", userAgent: "Recorded UA", changes: [{ field: "system_name", kind: "value", before: "旧", after: "新" }] } }));
      for (const path of ["/api/admin/v1/audit-events", "/api/admin/v1/audit-events/meta", `/api/admin/v1/audit-events/core/${seeded.eventId}`]) {
        assert.equal((await test.app.request(path, {}, test.network)).status, 401, path);
      }
      const session = await test.login();
      const listed = await test.app.request("/api/admin/v1/audit-events?limit=20", { headers: { cookie: session.cookie } }, test.network);
      assert.equal(listed.status, 200);
      assert.equal(listed.headers.get("cache-control"), "no-store");
      const body = await listed.json() as AuditEventPage;
      assert.ok(body.data.some(row => row.event_id === seeded.eventId));
      const detail = await test.app.request(`/api/admin/v1/audit-events/core/${seeded.eventId}`, { headers: { cookie: session.cookie } }, test.network);
      const payload = await detail.json() as { data: AuditEventDetail };
      assert.equal(detail.status, 200);
      assert.equal(payload.data.source_address, "198.51.100.9");
      assert.equal(payload.data.user_agent, "Recorded UA");
      assert.equal(payload.data.changes[0]?.after, "新");
      const metadata = await test.app.request("/api/admin/v1/audit-events/meta", { headers: { cookie: session.cookie } }, test.network);
      assert.equal(metadata.status, 200);
      assert.equal(((await metadata.json()) as { data: AuditMetadata }).data.retention.core, "indefinite");
      assert.equal((await test.app.request("/api/admin/v1/audit-events/meta?limit=1", { headers: { cookie: session.cookie } }, test.network)).status, 422);
      assert.equal((await test.app.request("/api/admin/v1/audit-events/invalid/missing", { headers: { cookie: session.cookie } }, test.network)).status, 404);
    } finally { test.close(); }
  });

  it("retains administrator IP policy and revocation checks for audit reads", async () => {
    const test = await fixture();
    try {
      const session = await test.login();
      const settings = test.settingsStore.instanceSnapshot();
      test.settingsStore.saveAdminAccess({ revision: settings.revision, enabled: true, cidrs: ["198.51.100.0/24"] }, { actorId: "admin" });
      assert.equal((await test.app.request("/api/admin/v1/audit-events", { headers: { cookie: session.cookie, "x-forwarded-for": "203.0.113.1" } }, test.network)).status, 403);
      assert.equal((await test.app.request("/api/admin/v1/audit-events", { headers: { cookie: session.cookie, "x-forwarded-for": "198.51.100.15" } }, test.network)).status, 200);
      const logout = await test.app.request("/api/admin/v1/session/logout", { method: "POST", headers: session.headers, body: "{}" }, test.network);
      assert.equal(logout.status, 204);
      assert.equal((await test.app.request("/api/admin/v1/audit-events", { headers: session.headers }, test.network)).status, 401);
    } finally { test.close(); }
  });

  it("requires same-origin, CSRF, bounded strict JSON and valid date filters for export", async () => {
    const test = await fixture();
    try {
      const session = await test.login();
      const path = "/api/admin/v1/audit-events/export";
      const body = JSON.stringify(test.exportBody);
      assert.equal((await test.app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body }, test.network)).status, 401);
      const { "x-csrf-token": _csrf, ...withoutCsrf } = session.headers;
      assert.equal((await test.app.request(path, { method: "POST", headers: withoutCsrf, body }, test.network)).status, 403);
      assert.equal((await test.app.request(path, { method: "POST", headers: { ...session.headers, origin: "https://untrusted.example" }, body }, test.network)).status, 403);
      assert.equal((await test.app.request(path, { method: "POST", headers: { ...session.headers, "content-type": "text/plain" }, body }, test.network)).status, 415);
      assert.equal((await test.app.request(path, { method: "POST", headers: session.headers, body: '{"created_from":"2026-11-01","created_from":"2026-11-02","created_to":"2026-11-03"}' }, test.network)).status, 400);
      assert.equal((await test.app.request(path, { method: "POST", headers: session.headers, body: JSON.stringify({ ...test.exportBody, q: "x".repeat(17_000) }) }, test.network)).status, 413);
      assert.equal((await test.app.request(path, { method: "POST", headers: session.headers, body: JSON.stringify({ created_from: "2025-01-01", created_to: "2026-11-01" }) }, test.network)).status, 422);
      assert.equal((await test.app.request(path + "?q=ignored", { method: "POST", headers: session.headers, body }, test.network)).status, 422);
    } finally { test.close(); }
  });

  it("records completed CSV generation once, excludes its own audit event and suppresses CSV if core auditing fails", async () => {
    const test = await fixture();
    try {
      const source = test.database.write(db => appendAuditEvent(db, { occurredAt: test.now, actorType: "ADMIN", actorId: "admin", action: "audit.test_source", outcome: "SUCCESS" }));
      const session = await test.login();
      const exportInput = { ...test.exportBody, q: source.eventId };
      const response = await test.app.request("/api/admin/v1/audit-events/export", { method: "POST", headers: session.headers, body: JSON.stringify(exportInput) }, test.network);
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type")!, /^text\/csv/);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.match(response.headers.get("content-disposition")!, /perpay-audit\.csv/);
      const csv = await response.text();
      assert.ok(csv.includes(source.eventId));
      assert.equal(csv.includes("audit.export_generated"), false);
      const exports = test.database.read(db => db.prepare("SELECT event_id,details_json FROM audit_events WHERE action = 'audit.export_generated'").all());
      assert.equal(exports.length, 1);
      const metadata = JSON.parse(String(exports[0]!.details_json)) as { row_count: number; filters: { q_fingerprint: string; q?: string } };
      assert.equal(metadata.row_count, 1);
      assert.equal(metadata.filters.q, undefined);
      assert.match(metadata.filters.q_fingerprint, /^[a-f0-9]{64}$/);
      test.database.write(db => db.exec("CREATE TEMP TRIGGER fail_audit_export BEFORE INSERT ON audit_events WHEN NEW.action = 'audit.export_generated' BEGIN SELECT RAISE(ABORT, 'injected export audit failure'); END"));
      const rejected = await test.app.request("/api/admin/v1/audit-events/export", { method: "POST", headers: session.headers, body: JSON.stringify(exportInput) }, test.network);
      assert.ok(rejected.status >= 500);
      assert.match(rejected.headers.get("content-type")!, /^application\/json/);
      assert.equal((await rejected.text()).includes(source.eventId), false);
      assert.equal(test.database.read(db => Number(db.prepare("SELECT count(*) AS n FROM audit_events WHERE action = 'audit.export_generated'").get()?.n)), 1);
    } finally { test.close(); }
  });

  it("withholds queued audit reads and their export receipt after logout", async t => {
    const test = await fixture();
    const stop = test.database.retainReader();
    try {
      const post = Worker.prototype.postMessage;
      let revoke: () => void;
      t.mock.method(Worker.prototype, "postMessage", function (this: Worker, job: unknown) {
        post.call(this, job);
        if (job && typeof job === "object" && "kind" in job && String(job.kind).startsWith("audit-")) revoke();
      });
      for (const exportCsv of [false, true]) {
        const { headers, cookie } = await test.login();
        const session = test.identity.authenticate(cookie.match(/perpay_session=([^;]+)/)![1]!)!;
        revoke = () => test.identity.logout(session);
        const response = exportCsv
          ? await test.app.request("/api/admin/v1/audit-events/export", {
            headers, method: "POST", body: JSON.stringify(test.exportBody),
          }, test.network)
          : await test.app.request("/api/admin/v1/audit-events", { headers }, test.network);
        assert.equal(response.status, 401);
        assert.equal(response.headers.get("cache-control"), "no-store");
        const body = await response.json() as { error: { code: string } };
        assert.equal(body.error.code, "session_invalid");
      }
      const receipt = test.database.read(db =>
        db.prepare("SELECT 1 FROM audit_events WHERE action = 'audit.export_generated'").get());
      assert.equal(receipt, undefined);
    } finally {
      await stop();
      test.close();
    }
  });

  it("allows generated CSV reads in the isolated demo while keeping the export audit hook", async () => {
    const test = await fixture(true);
    try {
      const session = await test.login();
      const response = await test.app.request("/api/admin/v1/audit-events/export", { method: "POST", headers: session.headers, body: JSON.stringify(test.exportBody) }, test.network);
      assert.equal(response.status, 200);
      assert.equal(test.database.read(db => Number(db.prepare("SELECT count(*) AS n FROM audit_events WHERE action = 'audit.export_generated'").get()?.n)), 1);
    } finally { test.close(); }
  });

  it("captures template routes and error codes without retaining checkout tokens, query strings, credentials or bodies", async () => {
    const test = await fixture();
    const recorder = new ActivityRecorder({ database: test.database, clock: () => test.now });
    try {
      const app = createApp({ config: test.config, database: test.database, identity: test.identity, settings: test.settings,
        orders: test.orders, sites: test.sites, startedAt: new Date(test.now), clock: () => test.now, activity: recorder });
      const headers = { "x-forwarded-for": "198.51.100.15", "user-agent": "Audit route observer", authorization: "Bearer DO_NOT_LOG_AUTHORIZATION" };
      const checkout = await app.request("/api/public/v1/checkouts/pct1_DO_NOT_LOG_CHECKOUT?secret=DO_NOT_LOG_QUERY", { headers }, test.network);
      assert.equal(checkout.status, 404);
      const invalidToken = await app.request("/api/admin/v1/sites", { headers }, test.network);
      assert.equal(invalidToken.status, 401);
      const login = await app.request("/api/admin/v1/session/login", { method: "POST", headers: {
        "x-forwarded-for": headers["x-forwarded-for"], origin: test.config.publicOrigin,
        "content-type": "application/json", cookie: "unrelated=DO_NOT_LOG_COOKIE" },
        body: JSON.stringify({ password: "DO_NOT_LOG_PASSWORD_BODY" }) }, test.network);
      assert.equal(login.status, 401);
      recorder.flush();
      const rows = test.database.read(db => db.prepare("SELECT route,source_address,user_agent,http_status,details_json FROM activity_events ORDER BY sequence").all());
      assert.equal(rows.length, 3);
      assert.equal(rows[0]?.route, "/api/public/v1/checkouts/:token");
      assert.equal(rows[0]?.source_address, "198.51.100.15");
      assert.equal(rows[0]?.user_agent, "Audit route observer");
      assert.equal(Number(rows[0]?.http_status), 404);
      assert.equal(JSON.parse(String(rows[0]?.details_json)).error_code, "checkout_not_found");
      assert.equal(JSON.parse(String(rows[1]?.details_json)).error_code, "admin_token_invalid");
      assert.equal(JSON.parse(String(rows[2]?.details_json)).error_code, "invalid_credentials");
      assert.equal(rows.some(row => Object.values(row).some(value => String(value).includes("DO_NOT_LOG"))), false);
    } finally { recorder.stop(); test.close(); }
  });

  it("reads current capture failures from the live hook rather than a persisted successful snapshot", async () => {
    const test = auditQueryFixture();
    try {
      let capture: RawAuditCaptureState = { state: "healthy", bufferedEvents: 0, droppedEvents: 0, writeFailures: 0, lastFlushAt: AUDIT_TEST_NOW, lastErrorCode: null };
      const app = new Hono();
      mountAuditRoutes(app, { database: test.database, adminSession: async (_context, next) => { await next(); }, exportGuard: async (_context, next) => { await next(); },
        readExportBody: async context => auditExportSchema.parse(await context.req.json()), onExportGenerated: () => {}, captureState: () => capture, clock: () => AUDIT_TEST_NOW });
      assert.equal(((await (await app.request("/api/admin/v1/audit-events/meta")).json()) as { data: AuditMetadata }).data.capture.state, "healthy");
      capture = { ...capture, state: "degraded", bufferedEvents: 4, writeFailures: 1, lastErrorCode: "activity_write_failed" };
      const response = await app.request("/api/admin/v1/audit-events/meta");
      const payload = await response.json() as { data: AuditMetadata };
      assert.equal(response.status, 200);
      assert.equal(payload.data.capture.state, "degraded");
      assert.equal(payload.data.capture.buffered_events, 4);
      assert.equal(payload.data.capture.write_failures, 1);
    } finally { test.close(); }
  });

  it("flushes pending activity immediately on read without repeating flush on cursor pagination", async () => {
    const test = await fixture();
    const recorder = new ActivityRecorder({ database: test.database, clock: () => test.now });
    try {
      const app = createApp({
        config: test.config, database: test.database, identity: test.identity, settings: test.settings,
        orders: test.orders, sites: test.sites, startedAt: new Date(test.now), clock: () => test.now,
        activity: recorder,
      });
      const loginResponse = await app.request("/api/admin/v1/session/login", {
        method: "POST",
        headers: { origin: test.config.publicOrigin, "content-type": "application/json", "x-forwarded-for": "198.51.100.15" },
        body: JSON.stringify({ password: HTTP_TEST_ADMIN_PASSWORD }),
      }, test.network);
      assert.equal(loginResponse.status, 200);
      const cookie = loginResponse.headers.getSetCookie().map(value => value.split(";", 1)[0]).join("; ");
      assert.equal((await app.request("/api/admin/v1/session", { headers: { cookie } }, test.network)).status, 200);
      // Without waiting for the 5s timer or calling recorder.flush(), the just-completed request is already queryable.
      const listed = await app.request("/api/admin/v1/audit-events?source=activity&category=requests&limit=1", { headers: { cookie } }, test.network);
      assert.equal(listed.status, 200);
      const page = await listed.json() as AuditEventPage;
      assert.equal(page.data.length, 1);
      assert.ok(page.page.next_cursor);
      assert.equal(recorder.status().bufferedEvents, 1, "only the audit list request itself remains buffered until the next flush");
      // Cursor-pinned pagination reads historical snapshot without repeating flush.
      const next = await app.request(
        `/api/admin/v1/audit-events?source=activity&category=requests&limit=1&cursor=${encodeURIComponent(page.page.next_cursor)}`,
        { headers: { cookie } },
        test.network,
      );
      assert.equal(next.status, 200);
      const all = await app.request("/api/admin/v1/audit-events?source=activity&category=requests", { headers: { cookie } }, test.network);
      assert.ok(((await all.json()) as AuditEventPage).data.some(row => row.route === "/api/admin/v1/session"));
    } finally { recorder.stop(); test.close(); }
  });

  it("records maintenance job submissions once in core audit under maintenance category", async t => {
    const test = await fixture();
    const recorder = new ActivityRecorder({ database: test.database, clock: () => test.now });
    const maintenance = new MaintenanceController({
      pause: async () => {},
      resume: async () => {},
      run: async () => ({ backup_name: "perpay-manual.sqlite3" }),
    });
    try {
      const app = createApp({
        config: test.config, database: test.database, identity: test.identity, settings: test.settings,
        orders: test.orders, sites: test.sites, maintenance, activity: recorder, startedAt: new Date(test.now), clock: () => test.now,
      });
      const loginResponse = await app.request("/api/admin/v1/session/login", {
        method: "POST",
        headers: { origin: test.config.publicOrigin, "content-type": "application/json", "x-forwarded-for": "198.51.100.15" },
        body: JSON.stringify({ password: HTTP_TEST_ADMIN_PASSWORD }),
      }, test.network);
      assert.equal(loginResponse.status, 200);
      const csrf = ((await loginResponse.json()) as { data: { csrf_token: string } }).data.csrf_token;
      const cookie = loginResponse.headers.getSetCookie().map(value => value.split(";", 1)[0]).join("; ");
      const headers = { cookie, origin: test.config.publicOrigin, "content-type": "application/json", "x-csrf-token": csrf };
      const operationId = randomUUID();
      const body = JSON.stringify({ operation_id: operationId, kind: "BACKUP" });
      assert.equal((await app.request("/api/admin/v1/maintenance/jobs", { method: "POST", headers, body }, test.network)).status, 202);
      // Even after >50 unrelated core audit events, replaying the same operation_id must still deduplicate.
      test.database.write(db => {
        for (let index = 0; index < 55; index += 1) {
          appendAuditEvent(db, {
            occurredAt: test.now + index + 1,
            actorType: "API_CLIENT",
            actorId: "default",
            action: "orders.created",
            outcome: "SUCCESS",
            subjectType: "order",
            subjectId: `order-${index}`,
          });
        }
      });
      assert.equal((await app.request("/api/admin/v1/maintenance/jobs", { method: "POST", headers, body }, test.network)).status, 202);
      await maintenance.settled();
      const listed = await app.request("/api/admin/v1/audit-events?source=core&category=maintenance&action=maintenance.requested", { headers: { cookie } }, test.network);
      assert.equal(listed.status, 200);
      const page = await listed.json() as AuditEventPage;
      assert.equal(page.data.length, 1);
      assert.equal(page.data[0]!.actor_type, "ADMIN");
      assert.equal(page.data[0]!.actor_id, "admin");
      assert.equal(page.data[0]!.subject_id, operationId);
      const detail = await app.request(`/api/admin/v1/audit-events/core/${encodeURIComponent(page.data[0]!.event_id)}`, { headers: { cookie } }, test.network);
      assert.equal(detail.status, 200);
      assert.deepEqual(((await detail.json()) as { data: AuditEventDetail }).data.details, { kind: "BACKUP" });

      // Post-admission core audit failure must not turn an already started maintenance job into HTTP 500.
      t.mock.method(console, "error", () => {});
      test.database.write(db => db.exec("CREATE TEMP TRIGGER fail_maint_audit BEFORE INSERT ON audit_events WHEN NEW.action = 'maintenance.requested' BEGIN SELECT RAISE(ABORT, 'injected maintenance audit failure'); END"));
      const fallbackOperationId = randomUUID();
      const degraded = await app.request("/api/admin/v1/maintenance/jobs", {
        method: "POST",
        headers,
        body: JSON.stringify({ operation_id: fallbackOperationId, kind: "BACKUP" }),
      }, test.network);
      assert.equal(degraded.status, 202);
      assert.equal(((await degraded.json()) as { data: { id: string } }).data.id, fallbackOperationId);
      await maintenance.settled();
      test.database.write(db => db.exec("DROP TRIGGER fail_maint_audit"));
      const fallbackPage = await app.request("/api/admin/v1/audit-events?source=activity&category=maintenance&action=maintenance.requested", { headers: { cookie } }, test.network);
      assert.equal(fallbackPage.status, 200);
      assert.ok(((await fallbackPage.json()) as AuditEventPage).data.some(row => row.subject_id === fallbackOperationId));

      // When maintenance is idle, malformed trusted X-Forwarded-For must not fail before httpActivityMiddleware or break /healthz.
      const health = await app.request("/healthz", { headers: { "x-forwarded-for": "not-an-ip" } }, test.network);
      assert.equal(health.status, 200);
      const malformedLogin = await app.request("/api/admin/v1/session/login", {
        method: "POST",
        headers: { origin: test.config.publicOrigin, "content-type": "application/json", "x-forwarded-for": "not-an-ip" },
        body: JSON.stringify({ password: HTTP_TEST_ADMIN_PASSWORD }),
      }, test.network);
      assert.equal(malformedLogin.status, 400);
      recorder.flush();
      const invalidFwd = await app.request("/api/admin/v1/audit-events?source=activity&action=http.request&outcome=FAILURE", { headers: { cookie } }, test.network);
      assert.equal(invalidFwd.status, 200);
      assert.ok(((await invalidFwd.json()) as AuditEventPage).data.some(row => row.route === "/api/admin/v1/session/login" && row.http_status === 400));
    } finally { recorder.stop(); test.close(); }
  });
});
