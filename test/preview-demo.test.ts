// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { describe, it } from "node:test";

import { createPreviewDemo, DEMO_QR_TEXT } from "../scripts/preview-demo.ts";
import { AppDatabase } from "../src/database/database.ts";
import { OrderService } from "../src/orders/service.ts";
import { renderCollectionCodeSvg } from "../src/http/web/collection-code.ts";
import { PRODUCTION_PROVIDER_ENDPOINT } from "../src/settings/model.ts";

const day = 86_400_000;
const midnight = Math.floor((Date.now() + 8 * 3_600_000) / day) * day - 8 * 3_600_000;

describe("isolated documentation preview", () => {
  it("seeds coherent data, blocks writes, preserves authentication and never uses fetch", async () => {
    const originalFetch = globalThis.fetch;
    let fetchAttempts = 0;
    globalThis.fetch = async () => {
      fetchAttempts++;
      throw new Error("External fetch is forbidden in the demo");
    };
    let demo: Awaited<ReturnType<typeof createPreviewDemo>> | undefined;
    try {
      demo = await createPreviewDemo({ now: midnight - day + 14 * 3_600_000 });
      const { app, stats } = demo;
      assert.equal(demo.password, "123456");
      assert.ok(stats.orders.created > 478);
      assert.ok(stats.orders.confirmed > 411);
      assert.ok(stats.orders.unpaid > 0);
      assert.ok(stats.pending.orders >= 4);
      assert.ok(stats.notifications.failed > 1);
      assert.ok(stats.notifications.pending > 1);
      assert.equal(stats.daily.filter(row => row.orders_created > 0).length, 30);
      assert.equal(stats.daily.reduce((sum, row) => sum + row.confirmed_amount_cents, 0), stats.confirmations.amount_cents);
      assert.equal(stats.daily.reduce((sum, row) => sum + row.orders_created, 0), stats.orders.created);
      assert.equal(demo.database.integrityCheck().ok, true);
      const accounts = demo.database.read(connection => connection.prepare("SELECT account_id, environment FROM alipay_accounts").all());
      assert.ok(accounts.length > 0);
      assert.ok(accounts.every(account => account.environment === "PRODUCTION"), "Preview accounts use the supported official environment");
      const accountId = String(accounts[0]!.account_id);
      const endpoints = demo.database.read(connection => connection.prepare("SELECT DISTINCT provider_endpoint FROM provider_account_bindings").all());
      assert.deepEqual(endpoints.map(binding => binding.provider_endpoint), [PRODUCTION_PROVIDER_ENDPOINT], "Current and historical fixture sources use the official gateway");
      assert.ok(Number(demo.database.read(db => db.prepare("SELECT count(DISTINCT api_client_id) AS total FROM payment_orders").get()?.total)) >= 6);
      const scenarioOrderIds = new Set([
        ...Object.values(demo.scenarios.lifecycle),
        ...Object.values(demo.scenarios.financial.orders),
        ...Object.values(demo.scenarios.notifications.orders),
      ]);
      const historyOrders = demo.database.read(connection => connection.prepare("SELECT order_id, product_name FROM payment_orders").all())
        .filter(order => !scenarioOrderIds.has(String(order.order_id)));
      const names = new Set(historyOrders.map(order => String(order.product_name)));
      assert.equal(names.size, 8, "Ordinary business history must retain all eight product categories");
      for (const name of names) assert.match(name, /^示例商品·/u);
      const payers = demo.database.read(connection => connection.prepare("SELECT DISTINCT other_account FROM ledger_entries WHERE other_account IS NOT NULL").all());
      assert.ok(payers.length >= 8, "Receipt history must include varied payer identities");
      for (const payer of payers) {
        assert.ok(String(payer.other_account).trim().length > 0);
        assert.match(String(payer.other_account), /^示例(?:付款人|收款方) \d{3}$/u);
      }
      assert.equal((await app.request("/api/admin/v1/orders")).status, 401);
      const blockedRequests = [
        ["POST", "/api/v2/orders"],
        ["PUT", "/api/admin/v1/settings/provider"],
        ["POST", "/api/admin/v1/sites"],
        ["POST", "/api/admin/v1/settings/provider/verify"],
        ["POST", "/api/admin/v1/alipay-accounts/" + accountId + "/check"],
        ["POST", "/api/admin/v1/alipay-accounts/" + accountId + "/application-key/activate"],
        ["POST", "/api/admin/v1/system/ledger/scan"],
        ["POST", "/api/admin/v1/sessions/00000000-0000-4000-8000-000000000001/revoke"],
        ["POST", "/api/admin/v1/sessions/revoke-others"],
        ["POST", "/api/admin/v1/sessions/revoke-all"],
        ["POST", "/api/admin/v1/webhooks/deliveries/example/actions/replay"],
        ["PUT", "/api/admin/v1/orders/" + demo.featured + "/refund-mark"],
        ["DELETE", "/api/admin/v1/session"],
      ] as const;
      for (const [method, path] of blockedRequests) {
        const response = await app.request(path, { method });
        assert.equal(response.status, 403);
        const error = (await response.json() as { error: { code: string; message: string } }).error;
        assert.equal(error.code, "demo_read_only");
        assert.equal(error.message, "当前操作不可用。");
      }
      const login = await app.request(demo.origin + "/api/admin/v1/session/login", {
        method: "POST", headers: { "Content-Type": "application/json", Origin: demo.origin },
        body: JSON.stringify({ password: demo.password }),
      });
      assert.equal(login.status, 200);
      const loginBody = await login.json() as { data: { csrf_token: string } };
      const cookie = login.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
      assert.equal((await app.request("/api/admin/v1/orders", { headers: { cookie } })).status, 200);
      const canonical = await app.request("/admin");
      assert.equal(canonical.status, 308);
      assert.equal(canonical.headers.get("location"), "/admin/");
      const adminHtml=await (await app.request("/admin/")).text();
      assert.match(adminHtml,/data-perpay-demo="readonly"/);
      const analytics=await app.request("/api/admin/v1/system/analytics?range=30",{headers:{cookie}});
      assert.equal((await analytics.json() as {data:{orders:{created:number}}}).data.orders.created, stats.orders.created);
      assert.match(analytics.headers.get("x-perpay-demo")!,/health=simulated/);
      const firstHtml=await (await app.request("/checkout/"+demo.checkout)).text();
      const firstTime=Number(firstHtml.match(/&quot;serverTime&quot;:(\d+)/)?.[1]);
      assert.ok(firstTime>=demo.capturedAt && firstTime<demo.capturedAt+60000);
      await new Promise(resolve=>setTimeout(resolve,25));
      const nextHtml=await (await app.request("/checkout/"+demo.checkout)).text();
      const nextTime=Number(nextHtml.match(/&quot;serverTime&quot;:(\d+)/)?.[1]);
      assert.ok(nextTime>firstTime,"demo clock must keep advancing after seeding");
      const headers = { cookie, Origin: demo.origin, "Content-Type": "application/json", "x-csrf-token": loginBody.data.csrf_token };
      const before = demo.database.read(connection => connection.prepare("SELECT * FROM payment_orders").all());
      const sessions = await app.request("/api/admin/v1/sessions", { headers });
      assert.equal(sessions.status, 200);
      const activeSessions = (await sessions.json() as { data: { session_id: string; is_current: boolean }[] }).data;
      assert.equal(activeSessions.length, 1);
      assert.equal(activeSessions[0]!.is_current, true);
      // Valid session + CSRF must not bypass the demo's read-only wrapper.
      for (const [method, path] of blockedRequests) {
        const response = await app.request(demo.origin + path, { method, headers, body: "{}" });
        assert.equal(response.status, 403);
        assert.equal((await response.json() as { error: { code: string } }).error.code, "demo_read_only");
      }
      assert.deepEqual(demo.database.read(connection => connection.prepare("SELECT * FROM payment_orders").all()), before);
      assert.equal((await app.request("/api/admin/v1/session", { headers })).status, 200,
        "blocked session operations must preserve the demo login");
      const sites = (await (await app.request("/api/admin/v1/sites", { headers })).json() as { data: { client_id: string }[] }).data;
      assert.equal(sites.length, Object.keys(demo.scenarios.sites).length);
      const clientId = demo.scenarios.sites.store;
      const base = "/api/admin/v1/sites/" + clientId;
      const overview = await (await app.request("/api/admin/v1/sites/overview?range=30", { headers })).json() as { data: { confirmed_count: number; confirmed_amount_cents: number }[] };
      assert.equal(overview.data.reduce((sum, site) => sum + site.confirmed_count, 0), stats.confirmations.count);
      assert.equal(overview.data.reduce((sum, site) => sum + site.confirmed_amount_cents, 0), stats.confirmations.amount_cents);
      const own = await (await app.request(base + "/orders", { headers })).json() as { data: { api_client_id: string; order_id: string }[] };
      assert.ok(own.data.length > 0);
      assert.ok(own.data.every(order => order.api_client_id === clientId));
      assert.equal((await app.request("/api/admin/v1/sites/" + demo.scenarios.sites.subscriptions + "/orders/" + own.data[0]!.order_id, { headers })).status, 404);
      const date = new Date(demo.capturedAt + 8 * 3600000).toISOString().slice(0, 10);
      const csv = await app.request(base + "/orders/export", { method: "POST", headers, body: JSON.stringify({ created_from: date, created_to: date }) });
      assert.equal(csv.status, 200);
      assert.match(csv.headers.get("content-type")!, /text\/csv/);
      const auditMeta = await app.request("/api/admin/v1/audit-events/meta", { headers });
      assert.equal(auditMeta.status, 200);
      const auditActions = (await auditMeta.json() as { data: { actions: { action: string }[] } }).data.actions.map(item => item.action);
      for (const action of ["orders.created", "ledger.scan", "reconciliation.sweep", "webhook.delivery", "backup.cycle", "maintenance.publication_lock.clear", "system.started"]) {
        assert.ok(auditActions.includes(action), `Preview must demonstrate ${action}`);
      }
      const summaries = await app.request("/api/admin/v1/audit-events?source=activity&action=http.request", { headers });
      assert.equal(summaries.status, 200);
      const summary = (await summaries.json() as { data: { event_count: number; first_occurred_at: string; last_occurred_at: string; source_address: string | null }[] }).data
        .find(event => event.event_count === 18);
      assert.ok(summary);
      assert.equal(summary.source_address, "203.0.113.12");
      assert.equal(Date.parse(summary.last_occurred_at) - Date.parse(summary.first_occurred_at), 25_000);
      const auditExportPath = "/api/admin/v1/audit-events/export";
      const exportBody = JSON.stringify({ created_from: date, created_to: date });
      assert.equal((await app.request(auditExportPath, { method: "POST", headers: { cookie, Origin: demo.origin, "Content-Type": "application/json" }, body: exportBody })).status, 403);
      const auditCsv = await app.request(auditExportPath, { method: "POST", headers, body: exportBody });
      assert.equal(auditCsv.status, 200);
      const auditBytes = Buffer.from(await auditCsv.arrayBuffer());
      assert.deepEqual([...auditBytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
      assert.match(auditBytes.toString("utf8"), /http.request/);
      assert.ok(demo.database.read(connection => connection.prepare("SELECT 1 FROM audit_events WHERE action = 'audit.export_generated'").get()));
      assert.deepEqual(demo.database.read(connection => connection.prepare("SELECT * FROM payment_orders").all()), before,
        "audit preview queries and exports must not mutate payment state");
      assert.equal((await app.request(base + "/test-payments", { method: "POST", headers, body: "{}" })).status, 403);
      assert.equal((await app.request("/admin/sites/" + clientId + "/orders", { headers })).status, 200);
      // A disabled offline update check is honest without emitting 503 console noise.
      const offlineUpdate = await app.request("/api/admin/v1/system/update", { headers: { cookie } });
      assert.equal(offlineUpdate.status, 200);
      const offlineUpdateBody = await offlineUpdate.json() as { data: { status: string; reason: string } };
      assert.equal(offlineUpdateBody.data.status, "disabled");
      assert.ok(offlineUpdateBody.data.reason.length > 0);
      const qr = await app.request("/api/public/v1/checkouts/" + demo.checkout + "/qr.svg");
      assert.equal(qr.status, 200);
      assert.equal(await qr.text(), renderCollectionCodeSvg(DEMO_QR_TEXT));
      assert.notEqual((await app.request("/api/public/v1/checkouts/not-a-token/qr.svg")).status, 200);
      const logout = await app.request(demo.origin + "/api/admin/v1/session/logout", { method: "POST", headers, body: "{}" });
      assert.equal(logout.status, 204);
      assert.equal((await app.request("/api/admin/v1/orders", { headers: { cookie } })).status, 401);
      // Catch even swallowed network failures, not just propagated exceptions.
      assert.equal(fetchAttempts, 0, "demo requests must not attempt external fetches");
    } finally {
      globalThis.fetch = originalFetch;
      await demo?.dispose();
    }
    assert.ok(demo);
    assert.equal(existsSync(demo.directory), false);
    await demo.dispose(); // Closing twice is safe.
  });

  it("also seeds safely just after Beijing midnight without running the order clock backwards", async () => {
    const checks: string[] = [];
    const checkedAt = new Date().toISOString();
    const expected = { status: "update_available" as const, current_version: "1.0.0-alpha.2", latest_version: "1.0.0",
      release_url: "https://github.com/Mashiro0619/PerPay/releases/tag/v1.0.0", published_at: checkedAt, checked_at: checkedAt };
    const demo = await createPreviewDemo({ now: midnight - day + 60_000, updateChecker: {
      check: async channel => { checks.push(channel ?? "prerelease"); return expected; },
    } });
    try {
      assert.equal(demo.password, "123456");
      const login = await demo.app.request(demo.origin + "/api/admin/v1/session/login", {
        method: "POST", headers: { "Content-Type": "application/json", Origin: demo.origin },
        body: JSON.stringify({ password: "123456" }),
      });
      assert.equal(login.status, 200);
      assert.ok(demo.stats.orders.created > 478);
      assert.ok(demo.stats.pending.orders >= 4);
      assert.equal(demo.database.integrityCheck().ok, true);
      const cookie = login.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
      const updated = await demo.app.request("/api/admin/v1/system/update?channel=stable", { headers: { cookie } });
      assert.equal(updated.status, 200);
      assert.deepEqual((await updated.json() as { data: unknown }).data, expected);
      assert.deepEqual(checks, ["stable"], "an explicitly supplied update checker serves the read-only metadata request");
    } finally { await demo.dispose(); }
  });

  it("edits only disposable administrator data with real guards, audit and honest offline checks", async (t) => {
    const originalFetch = globalThis.fetch;
    let fetchAttempts = 0;
    globalThis.fetch = async () => { fetchAttempts++; throw new Error("Interactive preview must stay offline"); };
    let demo: Awaited<ReturnType<typeof createPreviewDemo>> | undefined;
    try {
      demo = await createPreviewDemo({ interactive: true });
      const { app, origin } = demo;
      const network = { incoming: { socket: { remoteAddress: "127.0.0.1", remotePort: 12345, remoteFamily: "IPv4" } } };
      const loginStartedAt = Date.now();
      const login = await app.request(origin + "/api/admin/v1/session/login", {
        method: "POST", headers: { "Content-Type": "application/json", Origin: origin, "X-Forwarded-For": "203.0.113.77" }, body: JSON.stringify({ password: demo.password }),
      }, network);
      assert.equal(login.status, 200);
      const loginContext = demo.database.read(connection => connection.prepare("SELECT context.source_address, event.occurred_at FROM audit_event_context context JOIN audit_events event USING(event_id) WHERE event.action = 'admin.login' ORDER BY event.sequence DESC LIMIT 1").get());
      assert.equal(loginContext?.source_address, "127.0.0.1", "forward the real connection bindings while retaining the trusted proxy rules");
      assert.ok(Number(loginContext?.occurred_at) >= loginStartedAt && Number(loginContext?.occurred_at) <= Date.now(),
        "live administrator audit timestamps must not lag behind by the demo seeding duration");
      const { data: session } = await login.json() as { data: { csrf_token: string } };
      const cookie = login.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
      const headers = { cookie, Origin: origin, "Content-Type": "application/json", "x-csrf-token": session.csrf_token };
      const initial = await (await app.request("/api/admin/v1/settings", { headers })).json() as { data: { revision: number } };
      const body = JSON.stringify({ revision: initial.data.revision, system_name: "预览编辑验收", dashboard_chart_type: "BAR" });
      const save = (requestHeaders: Record<string, string>) => app.request(origin + "/api/admin/v1/settings/display", { method: "PUT", headers: requestHeaders, body });
      assert.equal((await save({ "Content-Type": "application/json", Origin: origin })).status, 401);
      assert.equal((await save({ cookie, "Content-Type": "application/json", Origin: origin })).status, 403);
      assert.equal((await save({ ...headers, Origin: "https://other.example" })).status, 403);
      const saved = await save(headers);
      assert.equal(saved.status, 200);
      assert.match(saved.headers.get("x-perpay-demo")!, /interactive; storage=temporary/);
      assert.equal((await saved.json() as { data: { display: { system_name: string } } }).data.display.system_name, "预览编辑验收");
      assert.equal((await save(headers)).status, 409, "the same old revision must still fail");
      const audit = await (await app.request("/api/admin/v1/audit-events?source=core&action=settings.display_updated", { headers })).json() as { data: { action: string }[] };
      assert.ok(audit.data.some(item => item.action === "settings.display_updated"));
      const accounts = await (await app.request("/api/admin/v1/alipay-accounts", { headers })).json() as { data: { id: string }[] };
      const check = await app.request("/api/admin/v1/alipay-accounts/" + accounts.data[0]!.id + "/check", { method: "POST", headers, body: "{}" });
      assert.equal(check.status, 200);
      const checked = await check.json() as { data: { ok: boolean; message: string } };
      assert.equal(checked.data.ok, false);
      assert.match(checked.data.message, /本地演示未连接支付宝/);
      assert.equal((await app.request("/api/v2/orders", { method: "POST", headers, body: "{}" })).status, 403);
      assert.equal((await app.request("/api/public/v1/checkouts/" + demo.checkout + "/check", { method: "POST", headers, body: "{}" })).status, 403);
      assert.equal(await (await app.request("/api/public/v1/checkouts/" + demo.checkout + "/qr.svg")).text(), renderCollectionCodeSvg(DEMO_QR_TEXT));
      assert.doesNotMatch(await (await app.request("/admin/")).text(), /data-perpay-demo="readonly"/);
      const id = demo.scenarios.notifications.deliveries.retrying;
      const path = "/api/admin/v1/webhooks/deliveries/" + id;
      const retry = await app.request(origin + path + "/actions/retry", { method: "POST", headers, body: "{}" });
      assert.equal(retry.status, 202);
      const result = await t.waitFor(async () => {
        const response = await app.request(origin + path + "/attempts", { headers });
        const { data } = await response.json() as {
          data: Array<{ outcome: string; response_bytes: number; response_fingerprint: string }>;
        };
        const attempt = data.find(item => item.outcome === "ACKNOWLEDGED");
        assert.ok(attempt);
        return attempt;
      }, { interval: 100, timeout: 5_000 });
      const ack = '{"ack":true}';
      assert.equal(result.response_bytes, Buffer.byteLength(ack));
      assert.equal(result.response_fingerprint, createHash("sha256").update(ack).digest("hex"));
      assert.ok(demo.database.integrityCheck().ok);
      assert.equal(fetchAttempts, 0);
    } finally {
      globalThis.fetch = originalFetch;
      await demo?.dispose();
    }
    assert.ok(demo);
    assert.equal(existsSync(demo.directory), false);
  });

  it("rolls back the whole morning if generating a later order fails", async t => {
    const create = OrderService.prototype.create;
    const close = AppDatabase.prototype.close;
    let created = 0;
    let retained: number | undefined;
    t.mock.method(OrderService.prototype, "create", function (this: OrderService, ...args: Parameters<typeof create>) {
      const result = create.apply(this, args);
      if (++created === 3) throw new Error("preview interrupted");
      return result;
    });
    t.mock.method(AppDatabase.prototype, "close", function (this: AppDatabase) {
      retained = this.read(db => Number(db.prepare("SELECT count(*) AS n FROM payment_orders").get()?.n));
      return close.call(this);
    });
    await assert.rejects(createPreviewDemo({ now: midnight }), /preview interrupted/);
    assert.equal(created, 3);
    assert.equal(retained, 0);
  });

  it("rejects invalid ports and clocks before allocating a database", async () => {
    for (const port of [0, 80, 65536, NaN]) await assert.rejects(createPreviewDemo({ port }));
    await assert.rejects(createPreviewDemo({ now: NaN }));
  });
});
