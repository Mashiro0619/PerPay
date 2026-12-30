// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { Worker } from "node:worker_threads";
import { parse } from "yaml";
import { createApp } from "../src/http/app.ts";
import { AdminTokens, adminScopes, adminTokenRoutes, type AdminScope } from "../src/identity/admin-tokens.ts";
import { login, withHttpFixture } from "./reconciliation-http-fixture.ts";
import { configureTestSiteNotifications } from "./site-notification-fixture.ts";
import { createSitePaymentFixture } from "./site-payment-fixture.ts";
import { HTTP_TEST_ADMIN_PASSWORD } from "./http-fixture.ts";

const base = "/api/admin/v1";
const tokens = base + "/tokens";
async function fixture() {
  const f = await createSitePaymentFixture();
  const app = createApp({ ...f, startedAt: new Date(), clock: f.now });
  const session = await f.identity.login(HTTP_TEST_ADMIN_PASSWORD);
  const browser = { origin: f.config.publicOrigin, "content-type": "application/json", "x-csrf-token": session.csrfToken,
    cookie: `perpay_session=${session.sessionToken}; perpay_csrf=${session.csrfToken}` };
  const issue = async (scopes: readonly AdminScope[], expiry = f.now() + 60_000) => {
    const response = await app.request(tokens, { method: "POST", headers: browser,
      body: JSON.stringify({ name: "验收", scopes, expires_at: new Date(expiry).toISOString() }) });
    assert.equal(response.status, 201);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const { data } = await response.json() as { data: { token: string; record: { prefix: string; token_id: string } } };
    assert.match(data.token, /^pp_adm_[A-Za-z0-9_-]{43}$/);
    assert.equal(data.token.slice(0, 15), data.record.prefix);
    return { ...data, headers: { authorization: "Bearer " + data.token, "content-type": "application/json" } };
  };
  return { ...f, app, browser, issue };
}

describe("scoped administrator credentials", () => {
  it("keeps callback paths and query parameters out of delegated order and delivery records", async () => {
    await withHttpFixture(async f => {
      const origin = "https://merchant.example.com";
      const target = origin + "/private-hook?code=merchant-only";
      configureTestSiteNotifications(f.services.sites, "default", { enabled: true, allowed_origin: origin });
      const { order } = f.createSettlement("token-urls", 8000, target);
      const delivery = f.webhooks.listDeliveries({ limit: 1, cursor: null }).deliveries[0]!;
      const token = new AdminTokens(f.database, () => f.baseTime).create({
        name: "排障", scopes: ["read"], expires_at: f.baseTime + 60_000,
      }, { actorId: "admin" })!;
      const { cookie } = await login(f.app);
      for (const prefix of ["", "/sites/default"]) {
        for (const path of ["/orders/" + order.orderId, "/webhooks/deliveries",
          "/webhooks/deliveries/" + delivery.delivery.deliveryId]) {
          const url = base + prefix + path;
          const session = await f.app.request(url, { headers: { cookie } });
          assert.equal(session.status, 200);
          assert.ok((await session.text()).includes(target));
          const delegated = await f.app.request(url, { headers: { authorization: "Bearer " + token.token } });
          assert.equal(delegated.status, 200);
          const result = await delegated.text();
          assert.ok(result.includes(origin));
          assert.doesNotMatch(result, /private-hook|merchant-only/);
        }
      }
    });
  });

  it("requires browser, origin, CSRF and future expiry, stores only a digest and supports immediate revocation", async () => {
    const f = await fixture();
    try {
      const expires_at = new Date(f.now() + 60_000).toISOString();
      const input = { name: "查看订单", scopes: ["read"], expires_at };
      const submit = (body: object, headers: Record<string, string> = f.browser) =>
        f.app.request(tokens, { method: "POST", headers, body: JSON.stringify(body) });
      for (const item of [{ ...input, scopes: [] }, { ...input, scopes: ["read", "read"] }, { ...input, scopes: ["admin"] },
        { ...input, expires_at: new Date(f.now()).toISOString() }, { name: "no-time", scopes: ["read"] }]) {
        assert.equal((await submit(item)).status, 422);
      }
      assert.equal((await submit(input, { ...f.browser, "x-csrf-token": "" })).status, 403);
      assert.equal((await submit(input, { ...f.browser, origin: "https://other.example" })).status, 403);
      const active = await f.issue(["read"]);
      assert.ok(!f.database.read(db => Object.values(db.prepare("SELECT * FROM admin_api_tokens").get()!).includes(active.token)));
      assert.equal((await f.app.request(base + "/orders", { headers: active.headers })).status, 200);
      const list = await f.app.request(tokens, { headers: f.browser });
      const text = await list.text();
      assert.doesNotMatch(text, /token_hash|last_ip_hash/);
      assert.ok(!text.includes(active.token));
      assert.ok(JSON.parse(text).data[0].last_used_at);
      assert.equal((await f.app.request(tokens, { headers: { ...f.browser, ...active.headers } })).status, 403);
      const revoke = () => f.app.request(`${tokens}/${active.record.token_id}/actions/revoke`, {
        method: "POST", headers: f.browser, body: "{}",
      });
      assert.equal((await revoke()).status, 204);
      assert.equal((await revoke()).status, 204);
      assert.equal((await f.app.request(base + "/orders", { headers: { ...f.browser, ...active.headers } })).status, 401);
      const expiring = await f.issue(["read"], f.now() + 1);
      f.setNow(f.now() + 1);
      assert.equal((await f.app.request(base + "/orders", { headers: expiring.headers })).status, 401);
      const events = f.database.read(db => db.prepare("SELECT action, details_json FROM audit_events WHERE subject_type='admin_token'").all());
      assert.equal(events.length, 3);
      assert.ok(!JSON.stringify(events).includes(active.token));
      assert.equal(f.database.integrityCheck().ok, true);
    } finally { f.close(); }
  });

  it("never reports a suppressed revocation or usage update as successful", async () => {
    const f = await fixture();
    try {
      const tokens = new AdminTokens(f.database, f.now);
      const { headers, record } = await f.issue(["read"]);
      const admin = { actorId: "admin" };
      f.database.write(db => db.exec(`
        CREATE TEMP TRIGGER suppress_token_change BEFORE UPDATE ON main.admin_api_tokens
        BEGIN SELECT RAISE(IGNORE); END;
      `));
      assert.throws(() => tokens.revoke(record.token_id, admin), /revocation/);
      assert.equal(tokens.active(record.token_id), true);
      assert.throws(() => tokens.authenticate(headers.authorization, "a".repeat(64)), /usage/);
      assert.equal(tokens.list()[0]?.last_used_at, null);
      f.database.write(db => db.exec("DROP TRIGGER temp.suppress_token_change"));
      assert.ok(tokens.authenticate(headers.authorization, "a".repeat(64)));
      assert.equal(tokens.revoke(record.token_id, admin), true);
      assert.equal(tokens.revoke(record.token_id, admin), true);
      assert.equal(tokens.revoke(randomUUID(), admin), false);
      assert.equal(tokens.active(record.token_id), false);
      const count = f.database.read(db => db.prepare(
        "SELECT COUNT(*) AS total FROM audit_events WHERE action = 'admin_token.revoked'",
      ).get()?.total);
      assert.equal(Number(count), 1);
    } finally { f.close(); }
  });

  it("keeps all three scopes independent and attributes changes to the token ID", async () => {
    const f = await fixture();
    try {
      const read = await f.issue(["read"]), ops = await f.issue(["operate"]), secrets = await f.issue(["secrets"]);
      const create = (headers: Record<string, string>) => f.app.request(base + "/sites", { method: "POST", headers,
        body: JSON.stringify({ operation_id: randomUUID(), configuration: { name: "管理令牌建站", accepting_orders: false,
          notifications_enabled: false, notification_origin: null, return_origin: null, policy: f.sites.defaults().policy } }) });
      assert.equal((await create(read.headers)).status, 403);
      assert.equal((await create(secrets.headers)).status, 403);
      const created = await create(ops.headers);
      assert.equal(created.status, 201);
      const body = await created.text();
      assert.doesNotMatch(body, /pp_(api|wh|adm)_|PRIVATE KEY/);
      const siteId = JSON.parse(body).data.client_id;
      const path = base + "/sites/" + siteId;
      assert.equal((await f.app.request(path, { headers: ops.headers })).status, 403);
      assert.equal((await f.app.request(path, { headers: read.headers })).status, 200);
      const post = (suffix: string, headers: Record<string, string>, body = "{}") =>
        f.app.request(path + suffix, { method: "POST", headers, body });
      const rotate = "/secrets/api_secret/actions/rotate";
      assert.equal((await post(rotate, ops.headers)).status, 403);
      assert.equal((await post("/integration/export", ops.headers)).status, 403);
      assert.equal((await post("/secrets/webhook_secret/actions/view", read.headers)).status, 403);
      const result = await post(rotate, secrets.headers, '{"revision":0}');
      assert.equal(result.status, 200);
      assert.match(await result.text(), /pp_api_/);
      assert.equal((await post("/secrets/api_secret/actions/view", secrets.headers)).status, 200);
      const actors = f.database.read(db => db.prepare(
        "SELECT actor_id FROM audit_events WHERE subject_id=? AND action IN ('site.created','site.secret_rotated','site.secret_viewed') ORDER BY sequence",
      ).all(siteId).map(row => row.actor_id));
      assert.deepEqual(actors, [ops, secrets, secrets].map(value => "token:" + value.record.token_id));
    } finally { f.close(); }
  });

  it("denies nondelegable operations, browser fallback, disallowed origins and source IPs even with every scope", async () => {
    const f = await fixture();
    try {
      const { headers } = await f.issue(adminScopes);
      for (const [method, suffix] of [
        ["DELETE", "/sites/default"], ["GET", "/tokens"], ["POST", "/tokens"],
        ["POST", "/tokens/" + randomUUID() + "/actions/revoke"], ["PUT", "/settings/admin-access"],
        ["POST", "/password"], ["POST", "/maintenance/jobs"], ["GET", "/system/backups"],
        ["POST", "/sessions/revoke-all"], ["POST", "/reconciliation/settlements/manual"],
        ["POST", "/reconciliation/payment-matches/" + randomUUID() + "/actions/reverse"],
        ["GET", "/orders/" + randomUUID() + "/checkout"], ["PUT", "/orders/" + randomUUID() + "/refund-mark"],
      ] as const) {
        const response = await f.app.request(base + suffix, { method, headers: { ...f.browser, ...headers } });
        assert.equal(response.status, 403, method + " " + suffix);
      }
      assert.equal((await f.app.request(base + "/sites", { headers: { ...headers, origin: "https://foreign.example" } })).status, 403);
      assert.equal((await f.app.request(base + "/sites", { headers: { ...f.browser, authorization: "Bearer unknown" } })).status, 401);
      for (let i = 0; i < 60; i++) await f.app.request(base + "/sites", { headers: { authorization: "Bearer invalid" } });
      assert.equal((await f.app.request(base + "/sites", { headers })).status, 429);
      f.settingsStore.saveAdminAccess({ revision: f.settings.instanceView().revision, enabled: true, cidrs: ["192.0.2.1"] }, { actorId: "admin" });
      for (const path of [base + "/sites", "/mcp"]) {
        assert.equal((await f.app.request(path, { method: "POST", headers })).status, 403);
      }
    } finally { f.close(); }
  });

  it("withholds notification searches if the delegated token or browser session is revoked in flight", async t => {
    await withHttpFixture(async f => {
      const auth = await login(f.app);
      const session = f.services.identity.authenticate(auth.cookie.match(/perpay_session=([^;]+)/)![1]!)!;
      const tokens = new AdminTokens(f.database, () => f.baseTime);
      const issued = tokens.create({
        name: "read", scopes: ["read"], expires_at: f.baseTime + 60_000,
      }, { actorId: "admin" });
      assert.ok(issued);
      const stop = f.database.retainReader();
      try {
        const post = Worker.prototype.postMessage;
        let revoke = () => { tokens.revoke(issued.record.token_id, { actorId: "admin" }); };
        t.mock.method(Worker.prototype, "postMessage", function (this: Worker, job: unknown) {
          post.call(this, job);
          if (job && typeof job === "object" && "kind" in job && job.kind === "sql") revoke();
        });
        const lookup = (headers: Record<string, string>) =>
          f.app.request(base + "/webhooks/deliveries?q=queued", { headers });
        const delegated = await lookup({ authorization: "Bearer " + issued.token });
        assert.equal(delegated.status, 401);
        assert.equal((await delegated.json() as { error: { code: string } }).error.code, "admin_token_invalid");
        revoke = () => { f.services.identity.logout(session); };
        const browser = await lookup({ cookie: auth.cookie });
        assert.equal(browser.status, 401);
        assert.equal((await browser.json() as { error: { code: string } }).error.code, "session_invalid");
      } finally { await stop(); }
    });
  });

  it("mounts every delegated operation in the full application", async () => {
    const f = await fixture();
    try {
      const registered = new Set(f.app.routes.filter(route => route.path.startsWith(base + "/")).map(route =>
        route.method + " " + route.path.slice(base.length).replace(/:([A-Za-z0-9_]+)/g, "{$1}"),
      ));
      for (const scope of adminScopes) {
        for (const grant of adminTokenRoutes[scope]) assert.ok(registered.has(grant), grant);
      }
    } finally { f.close(); }
  });

  it("keeps the documented scope and the exact endpoint allowlist in sync", () => {
    const { paths } = parse(readFileSync(new URL("../openapi.yaml", import.meta.url), "utf8"));
    const documented: string[] = [];
    for (const path of Object.keys(paths).filter(path => path.startsWith(base + "/"))) {
      for (const method of Object.keys(paths[path])) {
        const operation = paths[path][method];
        if (!operation.security?.some((s: object) => "AdminBearer" in s)) continue;
        documented.push([operation["x-perpay-token-scope"], method.toUpperCase(), path.slice(base.length)].join(" "));
      }
    }
    assert.deepEqual(documented.sort(), adminScopes.flatMap(s => adminTokenRoutes[s].map(r => s + " " + r)).sort());
  });
});
