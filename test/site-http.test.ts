import type { InstanceSettingsView } from "../src/settings/service.ts";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { IdentityTransaction } from "../src/database/identity-store.ts";
import { createApp } from "../src/http/app.ts";
import { signApiRequest } from "../src/security/api-signature.ts";
import { createOrderRequestSchema } from "../src/orders/model.ts";
import { HTTP_TEST_ADMIN_PASSWORD } from "./http-fixture.ts";
import { createSitePaymentFixture } from "./site-payment-fixture.ts";

async function fixture() {
  const f = await createSitePaymentFixture();
  const app = createApp({ ...f, startedAt: new Date() });
  const session = await f.identity.login(HTTP_TEST_ADMIN_PASSWORD);
  const headers = { cookie: "perpay_session=" + session.sessionToken + "; perpay_csrf=" + session.csrfToken, "x-csrf-token": session.csrfToken, origin: f.config.publicOrigin, "content-type": "application/json" };
  return { ...f, app, session, headers };
}
function apiHeaders(clientId: string, secret: string, target: string) {
  const signed = signApiRequest({ clientId, secret: Buffer.from(secret, "base64url"), method: "GET", target, body: Buffer.alloc(0), timestamp: String(Math.floor(Date.now() / 1000)), nonce: randomBytes(32).toString("base64url") });
  return { "x-perpay-signature-version": signed.version, "x-perpay-client-id": signed.clientId, "x-perpay-timestamp": signed.timestamp, "x-perpay-nonce": signed.nonce, "x-perpay-signature": signed.signature };
}
describe("business website HTTP boundaries", () => {
  it("creates and replays a custom case-sensitive ID through the normal administrator and signed API routes", async () => {
    const f = await fixture();
    try {
      const configuration = { name: "Custom HTTP", accepting_orders: true, notifications_enabled: false,
        notification_origin: null, return_origin: null, policy: f.sites.defaults().policy };
      const input = { operation_id: randomUUID(), client_id: "Shop.One-2_A", configuration };
      const create = (body: object) => f.app.request("/api/admin/v1/sites", { method: "POST", headers: f.headers, body: JSON.stringify(body) });
      const response = await create(input);
      assert.equal(response.status, 201, await response.clone().text());
      const created = await response.json() as { data: { client_id: string; revision: number; secrets: { api_secret: boolean; webhook_secret: boolean } } };
      assert.equal(created.data.client_id, input.client_id);
      assert.deepEqual(created.data.secrets, { api_secret: false, webhook_secret: false });
      const replay = await create(input);
      assert.equal(replay.status, 201);
      assert.deepEqual(await replay.json(), created);
      const changed = await create({ ...input, client_id: "Shop.Other" });
      assert.equal(changed.status, 409);
      assert.equal((await changed.json() as { error: { code: string } }).error.code, "site_operation_conflict");
      const rename = await f.app.request("/api/admin/v1/sites/" + input.client_id, { method: "PUT", headers: f.headers,
        body: JSON.stringify({ revision: 0, configuration, client_id: "Shop.Renamed" }) });
      assert.equal(rename.status, 422);

      const key = f.sites.rotateSecret(input.client_id, "api_secret", created.data.revision, { actorId: "admin" });
      const siteResponse = await f.app.request("/api/admin/v1/sites/" + input.client_id, { headers: f.headers });
      const siteSnapshot = await siteResponse.json() as typeof created;
      assert.deepEqual(siteSnapshot.data.secrets, { api_secret: true, webhook_secret: false });
      assert.equal(JSON.stringify(siteSnapshot).includes(key.secret), false);
      const order = f.orders.forSite(input.client_id).create(createOrderRequestSchema.parse({
        merchant_order_no: "custom-identity", idempotency_key: "custom-identity", amount_cents: 100, product_name: "自定义网站订单",
      })).order;
      const target = "/api/v1/orders/" + order.orderId;
      const read = await f.app.request(target, { headers: apiHeaders(input.client_id, key.secret, target) });
      assert.equal(read.status, 200);
      assert.equal((await read.json() as { data: { order_id: string } }).data.order_id, order.orderId);
      assert.equal((await f.app.request(target, { headers: apiHeaders(input.client_id.toLowerCase(), key.secret, target) })).status, 401);
      assert.equal(f.database.integrityCheck().ok, true);
    } finally { f.close(); }
  });
  it("returns a correctable client ID conflict for competing creates and retained tombstones", async () => {
    const f = await fixture();
    try {
      const configuration = { name: "Concurrent HTTP", accepting_orders: true, notifications_enabled: false,
        notification_origin: null, return_origin: null, policy: f.sites.defaults().policy };
      const create = (body: object) => f.app.request("/api/admin/v1/sites", { method: "POST", headers: f.headers, body: JSON.stringify(body) });
      const inputs = [0, 1].map(() => ({ operation_id: randomUUID(), client_id: "Concurrent.Shop", configuration }));
      const responses = await Promise.all(inputs.map(create));
      assert.deepEqual(responses.map(response => response.status).sort(), [201, 409]);
      const rejectedIndex = responses.findIndex(response => response.status === 409);
      const conflict = await responses[rejectedIndex]!.json() as { error: { code: string; fields: Record<string, string> } };
      assert.equal(conflict.error.code, "site_client_id_conflict");
      assert.equal(conflict.error.fields.client_id, "该网站 ID 已被使用，请换一个。");
      assert.equal(f.database.read(connection => connection.prepare("SELECT count(*) AS total FROM site_creation_requests WHERE client_id='Concurrent.Shop'").get()?.total), 1n);
      const removal = await f.app.request("/api/admin/v1/sites/Concurrent.Shop", { method: "DELETE", headers: f.headers,
        body: JSON.stringify({ revision: 0 }) });
      assert.equal(removal.status, 204);
      const tombstone = await create(inputs[rejectedIndex]!);
      assert.equal(tombstone.status, 409);
      assert.equal((await tombstone.json() as { error: { code: string } }).error.code, "site_client_id_conflict");
      const corrected = await create({ ...inputs[rejectedIndex], client_id: "Corrected.Shop" });
      assert.equal(corrected.status, 201);
      assert.equal((await corrected.json() as { data: { client_id: string } }).data.client_id, "Corrected.Shop");
      assert.equal(f.database.integrityCheck().ok, true);
    } finally { f.close(); }
  });
  it("returns creation ID field errors for malformed and reserved names", async () => {
    const f = await fixture();
    try {
      const configuration = { name: "Validation HTTP", accepting_orders: true, notifications_enabled: false,
        notification_origin: null, return_origin: null, policy: f.sites.defaults().policy };
      for (const client_id of ["", "ab", "a/b", " Site", ...["default", "new", "defaults", "overview"].flatMap(value => [value, value.toUpperCase()])]) {
        const response = await f.app.request("/api/admin/v1/sites", { method: "POST", headers: f.headers,
          body: JSON.stringify({ operation_id: randomUUID(), client_id, configuration }) });
        assert.equal(response.status, 422, client_id);
        const body = await response.json() as { error: { code: string; fields: Record<string, string> } };
        assert.equal(body.error.code, "settings_validation_failed");
        assert.ok(body.error.fields.client_id);
      }
      assert.equal(f.sites.list().length, 1, "only the fixture's original default site exists");
      assert.equal(f.database.integrityCheck().ok, true);
    } finally { f.close(); }
  });
  it("returns only instance configuration without consulting the legacy website view", async t => {
    const f = await fixture();
    try {
      t.mock.method(f.settings, "view", () => { throw new Error("legacy view must not be read"); });
      t.mock.method(f.settings, "snapshot", () => { throw new Error("legacy snapshot must not be read"); });
      const response = await f.app.request("/api/admin/v1/settings", { headers: f.headers });
      assert.equal(response.status, 200);
      const { data } = await response.json() as { data: InstanceSettingsView };
      assert.equal(data.site_mode, true);
      assert.ok(data.collection); assert.ok(data.provider);
      assert.equal("notifications" in data, false);
      assert.deepEqual(Object.keys(data.collection), ["code_payload"]);
      assert.deepEqual(Object.keys(data.secrets).sort(), ["provider_private_key", "provider_public_key"]);
      assert.deepEqual(Object.keys(data.display).sort(), ["checkout_not_found_detail", "dashboard_chart_type", "dashboard_sections", "dashboard_work_items_layout", "system_name"]);
      assert.equal("scan_interval_seconds" in data.provider, false);
      const before = f.sites.get("default");
      const saved = await f.app.request("/api/admin/v1/settings/display", { method: "PUT", headers: f.headers,
        body: JSON.stringify({ revision: data.revision, system_name: "实例后台", dashboard_chart_type: "BAR" }) });
      assert.equal(saved.status, 200);
      const result = (await saved.json() as { data: InstanceSettingsView }).data;
      assert.equal(result.payment_revision, data.payment_revision);
      assert.equal(result.revision, data.revision + 1);
      assert.deepEqual(f.sites.get("default"), before);
      const mixed = await f.app.request("/api/admin/v1/settings/display", { method: "PUT", headers: f.headers,
        body: JSON.stringify({ revision: result.revision, dashboard_chart_type: "AREA", checkout_show_product_name: false }) });
      assert.equal(mixed.status, 422);
      let revision = result.revision;
      const changes: Array<[string, object]> = [
        ["collection-policy", { ...data.collection_policy, scan_interval_seconds: 30, maximum_success_age_seconds: 60 }],
        ["advanced", data.advanced],
        ["backup", data.backup],
      ];
      for (const [section, fields] of changes) {
        const updated = await f.app.request("/api/admin/v1/settings/" + section, { method: "PUT", headers: f.headers, body: JSON.stringify({ ...fields, revision }) });
        assert.equal(updated.status, 200, section);
        const value = (await updated.json() as { data: { revision: number; site_mode: boolean; notifications?: unknown; secrets: object } }).data;
        assert.equal(value.site_mode, true);
        assert.equal(value.notifications, undefined);
        assert.deepEqual(Object.keys(value.secrets).sort(), ["provider_private_key", "provider_public_key"]);
        revision = value.revision;
      }
      assert.deepEqual(f.sites.get("default"), before);
    } finally { f.close(); }
  });
  it("requires admin authentication and CSRF for creating a website", async () => {
    const f = await fixture();
    try {
      const body = JSON.stringify({ operation_id: randomUUID(), configuration: { name: "HTTP", accepting_orders: true, notifications_enabled: false, notification_origin: null, return_origin: null, policy: f.sites.defaults().policy } });
      assert.equal((await f.app.request("/api/admin/v1/sites", { method: "POST", body, headers: { "content-type": "application/json" } })).status, 401);
      const missing = { ...f.headers }; delete (missing as Record<string, string>)["x-csrf-token"];
      assert.equal((await f.app.request("/api/admin/v1/sites", { method: "POST", body, headers: missing })).status, 403);
      const response = await f.app.request("/api/admin/v1/sites", { method: "POST", body, headers: f.headers });
      assert.equal(response.status, 201); assert.equal(response.headers.get("cache-control"), "no-store");
      const created = await response.json() as { data: { client_id: string } }; assert.ok(created.data.client_id.startsWith("site_"));
      const replay = await f.app.request("/api/admin/v1/sites", { method: "POST", body, headers: f.headers });
      assert.equal((await replay.json() as { data: { client_id: string } }).data.client_id, created.data.client_id);
    } finally { f.close(); }
  });
  it("scopes signed order queries and does not let A authenticate as B", async () => {
    const f = await fixture();
    try {
      const a = f.createSite("A"), b = f.createSite("B");
      const ka = f.sites.rotateSecret(a.clientId, "api_secret", 0, { actorId: "admin" });
      const kb = f.sites.rotateSecret(b.clientId, "api_secret", 0, { actorId: "admin" });
      const request = createOrderRequestSchema.parse({ merchant_order_no: "same", idempotency_key: "same", amount_cents: 10000, product_name: "HTTP" });
      const oa = f.orders.forSite(a.clientId).create(request).order;
      const ob = f.orders.forSite(b.clientId).create(request).order;
      const aPath = "/api/v1/orders/" + oa.orderId, bPath = "/api/v1/orders/" + ob.orderId;
      assert.equal((await f.app.request(aPath, { headers: apiHeaders(a.clientId, ka.secret, aPath) })).status, 200);
      assert.equal((await f.app.request(bPath, { headers: apiHeaders(a.clientId, ka.secret, bPath) })).status, 404);
      assert.equal((await f.app.request(bPath, { headers: apiHeaders(b.clientId, ka.secret, bPath) })).status, 401);
      assert.equal((await f.app.request(bPath, { headers: apiHeaders(b.clientId, kb.secret, bPath) })).status, 200);
      const target = "/api/v1/orders/by-merchant-no/same";
      const result = await f.app.request(target, { headers: apiHeaders(b.clientId, kb.secret, target) });
      assert.equal((await result.json() as { data: { order_id: string } }).data.order_id, ob.orderId);
      const adminTarget = "/api/admin/v1/orders/by-merchant-no/same";
      assert.equal((await f.app.request(adminTarget, { headers: f.headers })).status, 422);
      for (const [site, order] of [[a, oa], [b, ob]] as const) {
        const lookup = await f.app.request(adminTarget + "?api_client_id=" + site.clientId, { headers: f.headers });
        assert.equal(lookup.status, 200);
        assert.equal((await lookup.json() as { data: { order_id: string } }).data.order_id, order.orderId);
      }
    } finally { f.close(); }
  });
  it("returns only the authenticated website's readiness, not instance diagnostics", async () => {
    const f = await fixture();
    try {
      const a = f.createSite("A"); const key = f.sites.rotateSecret(a.clientId, "api_secret", 0, { actorId: "admin" });
      const target = "/api/v1/system/status";
      const response = await f.app.request(target, { headers: apiHeaders(a.clientId, key.secret, target) });
      assert.equal(response.status, 200);
      const body = await response.json() as { data: Record<string, unknown> };
      assert.deepEqual(Object.keys(body.data).sort(), ["accepting_orders", "client_id", "code", "notifications_enabled", "site_id", "status"]);
      assert.equal(body.data.client_id, a.clientId);
      assert.equal(body.data.site_id, a.clientId);
    } finally { f.close(); }
  });
  it("rejects stale site updates, invalidates deleted credentials and blocks demo writes", async () => {
    const f = await fixture();
    try {
      const a = f.createSite("A"); const key = f.sites.rotateSecret(a.clientId, "api_secret", 0, { actorId: "admin" });
      const path = "/api/admin/v1/sites/" + a.clientId;
      const stale = await f.app.request(path, { method: "PUT", headers: f.headers, body: JSON.stringify({ revision: 0, configuration: a.configuration }) });
      assert.equal(stale.status, 409);
      const demo = createApp({ ...f, startedAt: new Date(), demoMode: true });
      assert.equal((await demo.request(path, { method: "DELETE", headers: f.headers, body: JSON.stringify({ revision: 1 }) })).status, 403);
      assert.equal((await f.app.request(path, { method: "DELETE", headers: f.headers, body: JSON.stringify({ revision: 1 }) })).status, 204);
      const target = "/api/v1/system/status";
      assert.equal((await f.app.request(target, { headers: apiHeaders(a.clientId, key.secret, target) })).status, 401);
    } finally { f.close(); }
  });
});

it("filters admin orders and exports by website and binds pagination to that filter", async () => {
  const f = await fixture();
  try {
    const a = f.createSite("网站 A"), b = f.createSite("网站 B");
    const make = (id: string, no: string) => f.orders.forSite(id).create(createOrderRequestSchema.parse({ merchant_order_no: no, idempotency_key: no, amount_cents: 500, product_name: no })).order;
    const aa = make(a.clientId, "a-one"), ab = make(a.clientId, "a-two"), bb = make(b.clientId, "b-one");
    const path = "/api/admin/v1/orders?limit=1&api_client_id=" + a.clientId;
    const first = await f.app.request(path, { headers: f.headers });
    assert.equal(first.status, 200);
    const page = await first.json() as { data: { order_id: string }[]; page: { next_cursor: string } };
    assert.equal(page.data.length, 1); assert.ok(page.page.next_cursor);
    const next = await f.app.request(path + "&cursor=" + encodeURIComponent(page.page.next_cursor), { headers: f.headers });
    const nextPage = await next.json() as { data: { order_id: string }[] };
    assert.deepEqual(new Set([...page.data, ...nextPage.data].map(row => row.order_id)), new Set([aa.orderId, ab.orderId]));
    assert.equal((await f.app.request("/api/admin/v1/orders?limit=1&api_client_id=" + b.clientId + "&cursor=" + encodeURIComponent(page.page.next_cursor), { headers: f.headers })).status, 422);
    assert.equal((await f.app.request(path + "&api_client_id=" + b.clientId, { headers: f.headers })).status, 422);
    const day = new Date(f.now() + 8 * 3600000).toISOString().slice(0, 10);
    const exported = await f.app.request("/api/admin/v1/orders/export", { method: "POST", headers: f.headers, body: JSON.stringify({ api_client_id: a.clientId, created_from: day, created_to: day }) });
    assert.equal(exported.status, 200);
    const csv = await exported.text();
    assert.ok(csv.includes(aa.orderId) && csv.includes(ab.orderId));
    assert.ok(csv.includes(a.clientId) && csv.includes("网站 A"));
    assert.ok(!csv.includes(bb.orderId) && !csv.includes(b.clientId));
  } finally { f.close(); }
});

it("retires global business settings without changing website credentials or revisions", async () => {
  const f = await fixture();
  try {
    const before = f.sites.get("default")!;
    for (const [method, path, body] of [
      ["PUT", "/api/admin/v1/settings/notifications", {}],
      ["POST", "/api/admin/v1/settings/api-key/actions/rotate", { revision: 0 }],
      ["POST", "/api/admin/v1/settings/notification-key/actions/rotate", { revision: 0 }],
      ["POST", "/api/admin/v1/settings/secrets/api_secret/actions/reveal", {}],
      ["POST", "/api/admin/v1/settings/secrets/webhook_secret/actions/reveal", {}],
    ] as const) {
      const response = await f.app.request(path, { method, headers: f.headers, body: JSON.stringify(body) });
      assert.equal(response.status, 410, path);
      assert.equal((await response.json() as { error: { code: string } }).error.code, "site_settings_moved");
    }
    assert.deepEqual(f.sites.get("default"), before);
  } finally { f.close(); }
});

it("keeps website analytics scoped and leaves shared conflicts unallocated", async () => {
  const f = await fixture();
  try {
    const a = f.createSite("A"), b = f.createSite("B");
    for (const clientId of [a.clientId, a.clientId, b.clientId]) {
      f.orders.forSite(clientId).create(createOrderRequestSchema.parse({ merchant_order_no: randomUUID(), idempotency_key: randomUUID(), amount_cents: 100, product_name: "统计" }));
    }
    const get = async (suffix: string) => {
      const response = await f.app.request("/api/admin/v1/system/analytics?range=7" + suffix, { headers: f.headers });
      assert.equal(response.status, 200);
      return (await response.json() as { data: { orders: { created: number }; pending: { orders: number; conflicts: number | null }; daily: { orders_created: number }[] } }).data;
    };
    const global = await get(""); const aa = await get("&api_client_id=" + a.clientId); const bb = await get("&api_client_id=" + b.clientId);
    assert.equal(global.orders.created, 3); assert.equal(aa.orders.created, 2); assert.equal(bb.orders.created, 1);
    assert.equal(aa.pending.orders, 2); assert.equal(bb.pending.orders, 1);
    assert.equal(aa.pending.conflicts, null); assert.equal(global.pending.conflicts, 0);
    assert.equal(aa.daily.reduce((sum, day) => sum + day.orders_created, 0), 2);
    assert.equal((await f.app.request("/api/admin/v1/system/analytics?api_client_id=" + a.clientId + "&api_client_id=" + b.clientId, { headers: f.headers })).status, 422);
  } finally { f.close(); }
});

it("returns precise website and template field errors without writing invalid drafts", async () => {
  const f = await fixture();
  try {
    const site = f.createSite("表单校验");
    for (const [field, value] of [["name", ""], ["notification_origin", "http://unsafe.example"], ["return_origin", "http://unsafe.example"], ["policy.orders.pending_order_limit", 0], ["policy.display.checkout_name", ""], ["policy.display.checkout_help_url", "javascript:alert(1)"]] as const) {
      const configuration = structuredClone(site.configuration);
      const keys = field.split("."); let target: any = configuration;
      for (const key of keys.slice(0, -1)) target = target[key];
      target[keys.at(-1)!] = value;
      const response = await f.app.request("/api/admin/v1/sites/" + site.clientId, { method: "PUT", headers: f.headers, body: JSON.stringify({ revision: site.revision, configuration }) });
      assert.equal(response.status, 422);
      const body = await response.json() as { error: { fields: Record<string, string> } };
      assert.ok(body.error.fields["configuration." + field]);
      assert.deepEqual(f.sites.get(site.clientId), site);
    }
    const defaults = f.sites.defaults();
    const response = await f.app.request("/api/admin/v1/settings/site-defaults", { method: "PUT", headers: f.headers, body: JSON.stringify({ ...defaults, policy: { ...defaults.policy, display: { ...defaults.policy.display, checkout_help_url: "javascript:bad" } } }) });
    assert.equal(response.status, 422);
    assert.ok((await response.json() as { error: { fields: Record<string, string> } }).error.fields["policy.display.checkout_help_url"]);
    assert.deepEqual(f.sites.defaults(), defaults);
  } finally { f.close(); }
});

it("replays persisted v1.0.0 site creation requests through POST /api/admin/v1/sites while enforcing conflict and duplicate-key checks", async () => {
  const f = await fixture();
  try {
    const defaults = f.sites.defaults().policy;
    const legacyDisplay = {
      checkout_name: "旧版收银台",
      checkout_help_url: null,
      checkout_help_label: null,
      checkout_show_product_name: true,
      checkout_show_merchant_order_no: true,
      checkout_show_countdown: true,
      checkout_show_amount_adjustment: true,
      checkout_show_qr_tools: false,
      checkout_show_alipay_launch: true,
      checkout_show_theme_toggle: true,
      checkout_payment_instructions: null,
      checkout_adjustment_hint: null,
      checkout_notice: null,
      checkout_confirmed_detail: null,
      checkout_expired_detail: null,
      checkout_disputed_detail: null,
      checkout_closed_detail: null,
    };
    const { amount_offset_direction: _direction, ...orders } = defaults.orders;
    const legacyConfiguration = {
      name: "升级前建站",
      accepting_orders: true,
      notifications_enabled: false,
      notification_origin: null,
      return_origin: null,
      policy: {
        orders,
        display: legacyDisplay,
        notification_delivery: defaults.notification_delivery,
      },
    };
    const seedLegacy = (operationId: string, clientId: string, customClientId?: string) => {
      const fingerprint = createHash("sha256")
        .update(JSON.stringify(customClientId === undefined ? legacyConfiguration : { client_id: customClientId, configuration: legacyConfiguration }))
        .digest("hex");
      f.database.write(connection => {
        new IdentityTransaction(connection).ensureApiClientIdentity(clientId, 1000);
        connection.prepare("INSERT INTO sites(client_id, revision, configuration, created_at, updated_at, deleted_at) VALUES (?, 0, ?, 1000, 1000, NULL)")
          .run(clientId, JSON.stringify(legacyConfiguration));
        connection.prepare("INSERT INTO site_api_client_ids(api_client_id, client_id, is_current, created_at) VALUES (?, ?, 1, 1000)")
          .run(clientId, clientId);
        connection.prepare("INSERT INTO site_creation_requests(operation_id, request_fingerprint, client_id, created_at) VALUES (?, ?, ?, 1000)")
          .run(operationId, fingerprint, clientId);
      });
    };

    const autoOp = randomUUID();
    seedLegacy(autoOp, "site_http_legacy_auto");
    const autoReplay = await f.app.request("/api/admin/v1/sites", {
      method: "POST",
      headers: f.headers,
      body: JSON.stringify({ operation_id: autoOp, configuration: legacyConfiguration }),
    });
    assert.equal(autoReplay.status, 201, await autoReplay.clone().text());
    assert.equal(autoReplay.headers.get("location"), "/api/admin/v1/sites/site_http_legacy_auto");
    assert.equal(((await autoReplay.json()) as { data: { client_id: string } }).data.client_id, "site_http_legacy_auto");

    const customOp = randomUUID();
    seedLegacy(customOp, "Http.Legacy-1", "Http.Legacy-1");
    const customReplay = await f.app.request("/api/admin/v1/sites", {
      method: "POST",
      headers: f.headers,
      body: JSON.stringify({ operation_id: customOp, client_id: "Http.Legacy-1", configuration: legacyConfiguration }),
    });
    assert.equal(customReplay.status, 201, await customReplay.clone().text());
    assert.equal(((await customReplay.json()) as { data: { client_id: string } }).data.client_id, "Http.Legacy-1");

    // Flipping checkout_show_qr_tools or adding a v1.1 display field under the same operation_id must still 409.
    const flippedQr = await f.app.request("/api/admin/v1/sites", {
      method: "POST",
      headers: f.headers,
      body: JSON.stringify({
        operation_id: autoOp,
        configuration: {
          ...legacyConfiguration,
          policy: { ...legacyConfiguration.policy, display: { ...legacyDisplay, checkout_show_qr_tools: true } },
        },
      }),
    });
    assert.equal(flippedQr.status, 409);
    assert.equal(((await flippedQr.json()) as { error: { code: string } }).error.code, "site_operation_conflict");

    const addedV11Field = await f.app.request("/api/admin/v1/sites", {
      method: "POST",
      headers: f.headers,
      body: JSON.stringify({
        operation_id: autoOp,
        configuration: {
          ...legacyConfiguration,
          policy: { ...legacyConfiguration.policy, display: { ...legacyDisplay, checkout_brand_accent: "emerald" } },
        },
      }),
    });
    assert.equal(addedV11Field.status, 409);
    assert.equal(((await addedV11Field.json()) as { error: { code: string } }).error.code, "site_operation_conflict");

    // Duplicate JSON keys must still be rejected with 400 duplicate_json_key before processing.
    const dupKey = await f.app.request("/api/admin/v1/sites", {
      method: "POST",
      headers: f.headers,
      body: `{"operation_id":"${autoOp}","operation_id":"${autoOp}","configuration":${JSON.stringify(legacyConfiguration)}}`,
    });
    assert.equal(dupKey.status, 400);
    assert.equal(((await dupKey.json()) as { error: { code: string } }).error.code, "duplicate_json_key");
  } finally { f.close(); }
});
