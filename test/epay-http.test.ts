// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { constants, createHash, randomUUID, sign } from "node:crypto";
import { test } from "node:test";
import { parseEnv } from "node:util";
import { createApp } from "../src/http/app.ts";
import { LedgerStore } from "../src/ledger/store.ts";
import { ReconciliationStore } from "../src/reconciliation/store.ts";
import { SiteWebhookProcessor } from "../src/notifications/site-processor.ts";
import { WebhookStore } from "../src/notifications/store.ts";
import { AdminTokens } from "../src/identity/admin-tokens.ts";
import { signEpayV1, signEpayV2, verifyEpayV1, verifyEpayV2, type EpayProtocol } from "../src/epay/protocol.ts";
import type { EpayCredentials } from "../src/epay/model.ts";
import type { OrderProjection } from "../src/orders/model.ts";
import { createSitePaymentFixture } from "./site-payment-fixture.ts";
import { HTTP_TEST_ADMIN_PASSWORD } from "./http-fixture.ts";
import { recordLedgerEntry } from "./reconciliation-http-fixture.ts";

const audit = { actorId: "admin" };
const merchantOrigin = "https://merchant.example.com";

async function fixture() {
  const f = await createSitePaymentFixture();
  const epay = f.settings.epayStore()!;
  function merchant(name: string) {
    let site = f.createSite(name);
    const api = f.sites.rotateSecret(site.clientId, "api_secret", site.revision, audit);
    const webhook = f.sites.rotateSecret(site.clientId, "webhook_secret", api.site.revision, audit);
    site = f.sites.update(site.clientId, { revision: webhook.site.revision, configuration: {
      ...webhook.site.configuration, notifications_enabled: true,
      notification_origin: merchantOrigin, return_origin: merchantOrigin,
    } }, audit);
    const configured = epay.get(site.clientId);
    assert.equal(configured.revision, 1);
    assert.equal(configured.v1Enabled, true);
    assert.equal(configured.v2Enabled, true);
    assert.equal(configured.v1KeyVersion, 1);
    assert.equal(configured.merchantKeyVersion, 1);
    assert.equal(configured.platformKeyVersion, 1);
    return { site, credentials: epay.credential(configured.pid)!, apiSecret: api.secret, webhookSecret: webhook.secret };
  }
  const first = merchant("HTTP 商户一");
  const second = merchant("HTTP 商户二");
  assert.notEqual(first.credentials.v1Key, second.credentials.v1Key);
  assert.notEqual(first.credentials.merchantPrivateKey, second.credentials.merchantPrivateKey);
  assert.notEqual(first.credentials.platformPrivateKey, second.credentials.platformPrivateKey);
  const health = () => ({ enabled: true, state: "healthy" as const, inFlight: false, lastAttemptAt: f.now(), lastSuccessAt: f.now(), lastErrorCode: null, consecutiveFailures: 0 });
  const app = createApp({ ...f, startedAt: new Date(f.now()), clock: f.now,
    ledgerHealth: health,
    reconciliationHealth: () => ({ ...health(), pendingOrders: 0, continuationPending: false }),
  });
  const session = await f.identity.login(HTTP_TEST_ADMIN_PASSWORD);
  const headers = { cookie: "perpay_session=" + session.sessionToken + "; perpay_csrf=" + session.csrfToken,
    "x-csrf-token": session.csrfToken, origin: f.config.publicOrigin, "content-type": "application/json" };
  function parameters(credentials: EpayCredentials, protocol: EpayProtocol, fields: Record<string, string>) {
    const result = { pid: credentials.pid, ...fields,
      ...(protocol === "epay_v2" ? { timestamp: String(Math.floor(f.now() / 1000)) } : {}), sign_type: protocol === "epay_v1" ? "MD5" : "RSA" };
    return { ...result, sign: protocol === "epay_v1" ? signEpayV1(result, credentials.v1Key!) : signEpayV2(result, credentials.merchantPrivateKey!) };
  }
  function send(path: string, values: Record<string, string>, method = "POST") {
    const encoded = new URLSearchParams(values).toString();
    return app.request(path + (method === "GET" ? "?" + encoded : ""), {
      method, ...(method === "GET" ? {} : { headers: { "content-type": "application/x-www-form-urlencoded" }, body: encoded }),
    });
  }
  function create(protocol: EpayProtocol, outTradeNo: string, credentials = first.credentials, extra: Record<string, string> = {}) {
    const body = parameters(credentials, protocol, { type: "alipay", method: "jump", out_trade_no: outTradeNo,
      name: "中文 商品 + = %26", money: "10.00", notify_url: merchantOrigin + "/notify",
      return_url: merchantOrigin + "/return?campaign=summer", param: "0", ...extra });
    return send(protocol === "epay_v1" ? "/mapi.php" : "/api/pay/create", body);
  }
  function settle(order: OrderProjection) {
    const providerTime = (timestamp: number) => new Date(timestamp + 8 * 3600_000).toISOString().slice(0, 19).replace("T", " ");
    f.setNow(f.now() + 5000);
    const entry = recordLedgerEntry(new LedgerStore(f.database), { start: providerTime(f.now() - 60_000), end: providerTime(f.now() + 60_000) },
      order.orderId + "-credit", order.payableAmountCents, f.now() - 1000, f.now(), "CREDIT", f.snapshot.activeProviderAccountKey!);
    f.setNow(f.now() + 10);
    assert.equal(new ReconciliationStore(f.database).reconcileEntry(entry.ledgerEntryId, f.now()).kind, "auto_settled");
  }
  return { ...f, epay, first, second, app, headers, parameters, send, create, settle };
}

test("epay administration protects credentials and enforces configuration versions", async () => {
  const f = await fixture();
  try {
    const path = "/api/admin/v1/sites/" + f.first.site.clientId;
    assert.equal((await f.app.request(path + "/epay")).status, 401);
    const read = await f.app.request(path + "/epay", { headers: f.headers });
    assert.equal(read.status, 200);
    assert.equal(read.headers.get("cache-control"), "no-store");
    const configuration = (await read.json() as { data: Record<string, unknown> }).data;
    assert.equal(configuration.client_id, f.first.site.clientId);
    assert.equal(configuration.pid, f.first.credentials.pid);
    assert.ok(!JSON.stringify(configuration).includes("PRIVATE KEY"));
    const body = JSON.stringify({ revision: configuration.revision, v1_enabled: false, v2_enabled: true });
    assert.equal((await f.app.request(path + "/epay", { method: "PUT", headers: { cookie: f.headers.cookie, origin: f.headers.origin, "content-type": "application/json" }, body })).status, 403);
    assert.equal((await f.app.request(path + "/epay", { method: "PUT", headers: { ...f.headers, origin: "https://other.example.com" }, body })).status, 403);
    assert.equal((await f.app.request(path + "/epay", { method: "PUT", headers: f.headers, body })).status, 200);
    assert.equal((await f.app.request(path + "/epay", { method: "PUT", headers: f.headers, body })).status, 409);
    const reveal = await f.app.request(path + "/secrets/epay_merchant/actions/view", { method: "POST", headers: f.headers, body: "{}" });
    assert.equal(reveal.status, 200);
    assert.equal(reveal.headers.get("cache-control"), "no-store");
    assert.equal((await reveal.json() as { data: { secret: string } }).data.secret, f.first.credentials.merchantPrivateKey);
    const rotateBody = JSON.stringify({ revision: f.epay.get(f.first.site.clientId).revision });
    const rotate = () => f.app.request(path + "/secrets/epay_v1/actions/rotate", { method: "POST", headers: f.headers, body: rotateBody });
    assert.equal((await rotate()).status, 200);
    assert.equal((await rotate()).status, 409);
  } finally { f.close(); }
});

test("both EasyPay versions keep the original price in lookup and notification after a shared-account decrease", async () => {
  const f = await fixture();
  try {
    const { site, credentials } = f.first;
    const configuration = structuredClone(site.configuration);
    configuration.policy.orders = { ...configuration.policy.orders, amount_offset_mode: "DECREASE",
      amount_offset_maximum_cents: 5, allow_zero_amount_offset: false };
    f.sites.update(site.clientId, { revision: site.revision, configuration }, audit);
    const webhooks = new WebhookStore(f.database);
    const portal = createApp({ ...f, webhookStore: webhooks, startedAt: new Date(), clock: f.now });
    const delegated = new AdminTokens(f.database, f.now).create({ name: "核对", scopes: ["read"],
      expires_at: f.now() + 60_000 }, audit)!;
    const sent: string[] = [];
    const processor = new SiteWebhookProcessor({ sites: f.sites, epay: f.epay, webhooks, clock: f.now,
      transport: () => ({
        async post() { throw new Error("expected an EasyPay GET"); },
        async get(input) {
          input.beforeSend?.();
          sent.push(input.targetUrl);
          const body = Buffer.from("success");
          return { body, status: 200, contentType: "text/plain", contentEncoding: null,
            responseFingerprint: createHash("sha256").update(body).digest("hex"),
            resolvedAddressesFingerprint: "f".repeat(64), connectedAddress: "192.0.2.1" };
        },
      }),
    });
    for (const protocol of ["epay_v1", "epay_v2"] as const) {
      const number = "discount-" + protocol;
      const created = await f.create(protocol, number, credentials, { money: "80.00" });
      assert.equal((await created.json() as { code: number }).code, protocol === "epay_v1" ? 1 : 0);
      const meta = f.epay.findOrder(site.clientId, { outTradeNo: number })!;
      const order = f.orders.forSite(site.clientId).get(meta.orderId);
      assert.equal(order.requestedAmountCents, 8000);
      assert.equal(order.payableAmountCents, protocol === "epay_v1" ? 7999 : 7998);
      assert.equal(f.orders.adminGet(order.orderId).origin, "EPAY");
      f.settle(order);
      const query = protocol === "epay_v1"
        ? await f.send("/api.php", { act: "order", pid: credentials.pid, key: credentials.v1Key!, trade_no: meta.tradeNo })
        : await f.send("/api/pay/query", f.parameters(credentials, protocol, { trade_no: meta.tradeNo }));
      const paid = await query.json() as Record<string, unknown>;
      assert.equal(paid.status, 1);
      assert.equal(paid.money, "80.00");
      const result = await processor.processOne();
      assert.equal(result.outcome, "ACKNOWLEDGED");
      const signed = Object.fromEntries(new URL(sent.at(-1)!).searchParams);
      assert.equal(signed.money, "80.00");
      assert.equal(signed.out_trade_no, number);
      assert.ok(protocol === "epay_v1" ? verifyEpayV1(signed, credentials.v1Key!)
        : verifyEpayV2(signed, credentials.platformPublicKey!));
      const url = "/api/admin/v1/webhooks/deliveries/" + result.deliveryId + "/attempts";
      const attempts = async (headers: Record<string, string>) => {
        const response = await portal.request(url, { headers });
        assert.equal(response.status, 200);
        return (await response.json() as { data: { request_url: string | null }[] }).data;
      };
      assert.equal((await attempts(f.headers))[0]!.request_url, sent.at(-1));
      assert.equal((await attempts({ authorization: "Bearer " + delegated.token }))[0]!.request_url, null);
    }
    assert.equal(sent.length, 2);
    assert.equal(f.database.read(db => db.prepare("SELECT count(*) n FROM native_event_log").get()!.n), 0n);
    assert.equal(f.database.integrityCheck().ok, true);
  } finally { f.close(); }
});

test("V1 and V2 normal entry points authenticate, replay once and isolate orders and original amounts", async () => {
  const f = await fixture();
  try {
    for (const protocol of ["epay_v1", "epay_v2"] as const) {
      const number = protocol + "-same";
      const responses = await Promise.all([f.create(protocol, number), f.create(protocol, number)]);
      const [first, second] = await Promise.all(responses.map(response => response.json() as Promise<Record<string, unknown>>));
      assert.equal(first!.code, protocol === "epay_v1" ? 1 : 0, JSON.stringify(first));
      assert.equal(second!.trade_no, first!.trade_no);
      if (protocol === "epay_v2") assert.equal(verifyEpayV2(first!, f.first.credentials.platformPublicKey!), true);
      assert.equal((await (await f.create(protocol, number, f.first.credentials, { money: "11.00" })).json() as { code: number }).code, -1);
      const metadata = f.epay.findOrder(f.first.site.clientId, { outTradeNo: number })!;
      assert.match(metadata.tradeNo, /^[1-9]\d*$/);
      assert.equal(metadata.param, "0");
      const query = (credentials: EpayCredentials) => protocol === "epay_v1"
        ? f.send("/api.php", { act: "order", pid: credentials.pid, key: credentials.v1Key!, trade_no: metadata.tradeNo, out_trade_no: "ignored-other-number" }, "GET")
        : f.send("/api/pay/query", f.parameters(credentials, protocol, { trade_no: metadata.tradeNo, out_trade_no: "ignored-other-number" }));
      const own = await (await query(f.first.credentials)).json() as Record<string, unknown>;
      assert.equal(own.money, "10.00");
      assert.equal(own.status, 0);
      if (protocol === "epay_v2") assert.equal(verifyEpayV2(own, f.first.credentials.platformPublicKey!), true);
      assert.equal((await (await query(f.second.credentials)).json() as { code: number }).code, -1);
      const list = await (protocol === "epay_v1"
        ? f.send("/api.php", { act: "orders", pid: f.first.credentials.pid, key: f.first.credentials.v1Key!, page: "1", limit: "50" })
        : f.send("/api/merchant/orders", f.parameters(f.first.credentials, protocol, { offset: "0", limit: "50" })));
      const catalog = await list.json() as { code: number; data: { pid: string; trade_no: string }[] };
      assert.ok(catalog.data.some(item => item.trade_no === metadata.tradeNo));
      assert.ok(catalog.data.every(item => item.pid === f.first.credentials.pid));
      if (protocol === "epay_v2") assert.equal(verifyEpayV2(catalog, f.first.credentials.platformPublicKey!), true);
      const config = f.epay.get(f.first.site.clientId);
      f.epay.update(f.first.site.clientId, { revision: config.revision, v1_enabled: false, v2_enabled: false }, audit);
      assert.equal((await (await query(f.first.credentials)).json() as { code: number }).code, protocol === "epay_v1" ? 1 : 0);
      assert.equal((await (await f.create(protocol, protocol + "-disabled")).json() as { code: number }).code, -1);
      f.epay.update(f.first.site.clientId, { revision: config.revision + 1, v1_enabled: true, v2_enabled: true }, audit);
    }
    const rows = f.epay.orders(f.first.site.clientId);
    assert.equal(rows.length, 2);
    const orders = rows.map(row => f.orders.forSite(row.siteId).get(row.orderId));
    assert.ok(orders.some(order => order.payableAmountCents > order.requestedAmountCents));
    assert.equal(f.database.integrityCheck().ok, true);
  } finally { f.close(); }
});

test("EasyPay V1 single-order lookup accepts only an exact copy of all four fields across URL and form", async () => {
  const f = await fixture();
  try {
    const outTradeNo = "SUB2-10.00";
    const { pid, v1Key } = f.first.credentials;
    const fields = { act: "order", pid, key: v1Key!, out_trade_no: outTradeNo };
    const encoded = new URLSearchParams(fields).toString();
    const post = async (query: string, body: string) => {
      const response = await f.app.request("/api.php?" + query, {
        method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body,
      });
      return response.json() as Promise<{ code: number; status?: number; money?: string; trade_no?: string }>;
    };
    const mirrored = (params: Record<string, string>) => {
      const copy = new URLSearchParams(params).toString();
      return post(copy, copy);
    };
    await f.create("epay_v1", outTradeNo);
    const metadata = f.epay.findOrder(f.first.site.clientId, { outTradeNo })!;
    const order = f.orders.forSite(metadata.siteId).get(metadata.orderId);
    assert.equal((await mirrored(fields)).status, 0);
    const split = new URLSearchParams({ pid, key: v1Key!, out_trade_no: outTradeNo });
    assert.equal((await post("act=order", split.toString())).status, 0);

    f.settle(order);
    const paid = await mirrored(fields);
    assert.equal(paid.code, 1);
    assert.equal(paid.status, 1);
    assert.equal(paid.money, "10.00");
    assert.equal(paid.trade_no, metadata.tradeNo);
    const reversed = new URLSearchParams([...new URLSearchParams(encoded)].reverse()).toString();
    assert.deepEqual(await post(encoded, reversed.replace("SUB2-", "SUB2%2D")), paid);

    // Neither source has precedence. Reject conflicts even when one copy is valid.
    for (const [name, value] of Object.entries({ act: "orders", pid: f.second.credentials.pid,
      key: "wrong", out_trade_no: "OTHER" })) {
      const changed = new URLSearchParams({ ...fields, [name]: value }).toString();
      assert.equal((await post(encoded, changed)).code, -1);
      assert.equal((await post(changed, encoded)).code, -1);
    }
    assert.equal((await post(encoded, "act=order")).code, -1);
    assert.equal((await post(encoded + "&%61ct=order", encoded)).code, -1);
    assert.equal((await post(encoded, encoded + "&pid=" + pid)).code, -1);
    assert.equal((await post(encoded + "&extra=1", encoded)).code, -1);
    assert.equal((await mirrored({ ...fields, trade_no: metadata.tradeNo })).code, -1);
    assert.equal((await mirrored({ ...fields, act: "query" })).code, -1);
    assert.equal((await mirrored({ ...fields, act: "orders" })).code, -1);
    assert.equal((await mirrored({ ...fields, key: "wrong" })).code, -1);
    assert.equal((await mirrored({ ...fields, pid: f.second.credentials.pid, key: f.second.credentials.v1Key! })).code, -1);
  } finally { f.close(); }
});

test("invalid signatures, stale timestamps, duplicate fields and conflicting native numbers create no compatibility orders", async () => {
  const f = await fixture();
  try {
    for (const path of ["/mapi.php", "/api/pay/create"]) {
      const response = await f.send(path, { param: "中".repeat(2048) });
      assert.equal(response.status, 200);
      const body = await response.json() as { code: number; msg: string };
      assert.equal(body.code, -1);
      assert.match(body.msg, /表单编码后不能超过 16 KiB/);
    }
    const signed = f.parameters(f.first.credentials, "epay_v2", { type: "alipay", method: "jump", out_trade_no: "invalid-signature", name: "item", money: "1.00", notify_url: merchantOrigin + "/notify" });
    for (const parameters of [{ ...signed, money: "2.00" }, { ...signed, timestamp: "1000000000" }]) {
      assert.equal((await (await f.send("/api/pay/create", parameters)).json() as { code: number }).code, -1);
    }
    const duplicate = await f.app.request("/api/pay/create?pid=" + f.first.credentials.pid, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(signed).toString(),
    });
    assert.equal((await duplicate.json() as { code: number }).code, -1);
    assert.equal(f.epay.orders(f.first.site.clientId).length, 0);
    f.orders.forSite(f.first.site.clientId).create({ idempotency_key: randomUUID(), merchant_order_no: "native-existing", amount_cents: 1000, product_name: "native" });
    assert.equal((await (await f.create("epay_v1", "native-existing")).json() as { code: number }).code, -1);
    assert.equal(f.epay.orders(f.first.site.clientId).length, 0);
  } finally { f.close(); }
});

test("browser-visible V2 payment signatures cannot authorize merchant reads", async () => {
  const f = await fixture();
  try {
    const privateOrder = await (await f.create("epay_v2", "other-customer-order", f.first.credentials,
      { name: "Other customer's purchase", param: "private-business-metadata" })).json() as Record<string, unknown>;
    assert.equal(privateOrder.code, 0);
    for (const method of ["GET", "POST"]) {
      const visible = f.parameters(f.first.credentials, "epay_v2", { type: "alipay",
        out_trade_no: `browser-${method}`, name: "Public checkout item", money: "10.00",
        notify_url: merchantOrigin + "/notify", return_url: merchantOrigin + "/return",
        clientip: "203.0.113.9", device: "pc", sitename: "Public Shop" });
      const submitted = await f.send("/api/pay/submit", visible, method);
      assert.equal(submitted.status, 302);
      // The customer can copy either the signed URL or the browser's hidden form.
      // Replaying those exact bytes must not expose other orders or merchant totals.
      for (const path of ["/api/pay/query", "/api/merchant/info", "/api/merchant/orders"]) {
        const rejected = await (await f.send(path, visible)).json() as Record<string, unknown>;
        assert.equal(rejected.code, -1, `${method} payment replay to ${path}`);
        assert.equal(rejected.data, undefined);
        assert.equal(rejected.order_num, undefined);
        assert.equal(rejected.out_trade_no, undefined);
        assert.equal(verifyEpayV2(rejected, f.first.credentials.platformPublicKey!), true);
      }
      const stripped = { pid: visible.pid, timestamp: visible.timestamp!, sign_type: visible.sign_type, sign: visible.sign };
      const invalid = await (await f.send("/api/merchant/orders", stripped)).json() as Record<string, unknown>;
      assert.equal(invalid.code, -1);
      assert.equal(invalid.sign, undefined, "removing the payment fields invalidates its original signature");
    }
    const own = await (await f.send("/api/pay/query", f.parameters(f.first.credentials, "epay_v2",
      { trade_no: String(privateOrder.trade_no) }))).json() as Record<string, unknown>;
    assert.equal(own.code, 0);
    assert.equal(own.out_trade_no, "other-customer-order");
    const info = await (await f.send("/api/merchant/info", f.parameters(f.first.credentials, "epay_v2", {}))).json() as Record<string, unknown>;
    assert.equal(info.code, 0);
    assert.equal(info.order_num, 3);
    const listed = await (await f.send("/api/merchant/orders", f.parameters(f.first.credentials, "epay_v2",
      { offset: "0", limit: "50", status: "0" }))).json() as { code: number; data: { out_trade_no: string; param: string }[] };
    assert.equal(listed.code, 0);
    assert.equal(listed.data.find(order => order.out_trade_no === "other-customer-order")?.param, "private-business-metadata");
    assert.equal(f.epay.orders(f.first.site.clientId).length, 3);
    assert.equal(f.database.integrityCheck().ok, true);
  } finally { f.close(); }
});

test("paid synchronous return signs the complete merchant query and uses the original order amount", async () => {
  const f = await fixture();
  try {
    for (const protocol of ["epay_v1", "epay_v2"] as const) {
      const created = await (await f.create(protocol, protocol + "-return")).json() as Record<string, unknown>;
      assert.equal(created.code, protocol === "epay_v1" ? 1 : 0, JSON.stringify(created));
      const metadata = f.epay.findOrder(f.first.site.clientId, { outTradeNo: protocol + "-return" })!;
      const order = f.orders.forSite(metadata.siteId).get(metadata.orderId);
      const target = "/api/public/v1/checkouts/" + order.checkoutToken + "/return";
      const unpaid = await f.app.request(target);
      assert.equal(unpaid.status, 302);
      assert.equal(unpaid.headers.get("location"), merchantOrigin + "/return?campaign=summer");
      f.settle(order);
      const paid = await f.app.request(target);
      assert.equal(paid.status, 302);
      const parameters = Object.fromEntries(new URL(paid.headers.get("location")!).searchParams);
      assert.equal(parameters.campaign, "summer");
      assert.equal(parameters.money, "10.00");
      assert.equal(parameters.trade_status, "TRADE_SUCCESS");
      assert.equal(protocol === "epay_v1" ? verifyEpayV1(parameters, f.first.credentials.v1Key!) : verifyEpayV2(parameters, f.first.credentials.platformPublicKey!), true);
      const updated = f.epay.rotate(metadata.siteId, protocol === "epay_v1" ? "v1_key" : "v2_platform", f.epay.get(metadata.siteId).revision, audit);
      const refreshed = Object.fromEntries(new URL((await f.app.request(target)).headers.get("location")!).searchParams);
      assert.equal(protocol === "epay_v1" ? verifyEpayV1(refreshed, updated.credentials.v1Key!) : verifyEpayV2(refreshed, updated.credentials.platformPublicKey!), true);
    }
  } finally { f.close(); }
});

test("historical paid orders retain their merchant return when callback parameters cannot be signed", async () => {
  const f = await fixture();
  try {
    for (const protocol of ["epay_v1", "epay_v2"] as const) {
      const outTradeNo = protocol + "-historical-return";
      const returnUrl = merchantOrigin + "/返回?tracking.id=%2B%2526%3D";
      const rejected = await (await f.create(protocol, outTradeNo, f.first.credentials, { return_url: returnUrl })).json() as { code: number };
      assert.equal(rejected.code, -1, "new orders must still satisfy the callback admission rules");
      const name = "Historical item";
      const notifyUrl = merchantOrigin + "/notify";
      // Persist the same transaction accepted before PHP-renamed callback names were rejected.
      const order = f.orders.forSite(f.first.site.clientId).create({
        idempotency_key: "epay:" + outTradeNo, merchant_order_no: outTradeNo, amount_cents: 1000,
        product_name: name, notify_url: notifyUrl, return_url: returnUrl,
      }, undefined, {
        siteId: f.first.site.clientId, protocol, configurationRevision: f.first.credentials.revision,
        requestFingerprint: createHash("sha256").update(JSON.stringify([protocol, outTradeNo, name, 1000, notifyUrl, returnUrl, null])).digest("hex"),
        param: null, returnUrl,
      }).order;
      const metadata = f.epay.order(order.orderId);
      const endpoint = "/api/public/v1/checkouts/" + order.checkoutToken + "/return";
      const unpaid = await f.app.request(endpoint);
      assert.equal(unpaid.status, 302);
      assert.equal(unpaid.headers.get("location"), new URL(returnUrl).href);
      f.settle(order);
      const paid = await f.app.request(endpoint);
      assert.equal(paid.status, 302);
      assert.equal(paid.headers.get("location"), new URL(returnUrl).href);
      const target = new URL(paid.headers.get("location")!);
      assert.equal(target.searchParams.get("tracking.id"), "+%26=");
      assert.deepEqual([...target.searchParams.keys()], ["tracking.id"], "fallback must not append unsigned payment claims");
      assert.deepEqual(f.epay.order(order.orderId), metadata, "returning must not rewrite historical request metadata");
      assert.equal(f.orders.forSite(f.first.site.clientId).get(order.orderId).payment.status, "CONFIRMED");
    }
    assert.equal(f.database.integrityCheck().ok, true);
  } finally { f.close(); }
});

test("unpaid returns preserve encoded query values in Unicode merchant URLs", async () => {
  const f = await fixture();
  try {
    for (const protocol of ["epay_v1", "epay_v2"] as const) {
      const returnUrl = merchantOrigin + "/返回?token=%2B%2526%3D";
      const created = await (await f.create(protocol, protocol + "-unicode-return", f.first.credentials, { return_url: returnUrl })).json() as { code: number };
      assert.equal(created.code, protocol === "epay_v1" ? 1 : 0);
      const metadata = f.epay.findOrder(f.first.site.clientId, { outTradeNo: protocol + "-unicode-return" })!;
      const order = f.orders.forSite(metadata.siteId).get(metadata.orderId);
      assert.equal(metadata.returnUrl, returnUrl, "keep the original request for existing order replay checks");
      const response = await f.app.request("/api/public/v1/checkouts/" + order.checkoutToken + "/return");
      assert.equal(response.status, 302);
      assert.equal(response.headers.get("location"), new URL(returnUrl).href);
      assert.equal(new URL(response.headers.get("location")!).searchParams.get("token"), "+%26=");
    }
  } finally { f.close(); }
});

for (const protocol of ["epay_v1", "epay_v2"] as const) test(protocol + " queries keep payment completion time after checkout expiry", async () => {
  const f = await fixture();
  try {
      const outTradeNo = protocol + "-completion-time";
      const created = await (await f.create(protocol, outTradeNo)).json() as { code: number };
      assert.equal(created.code, protocol === "epay_v1" ? 1 : 0, JSON.stringify(created));
      const metadata = f.epay.findOrder(f.first.site.clientId, { outTradeNo })!;
      const order = f.orders.forSite(metadata.siteId).get(metadata.orderId);
      const query = async () => (await (protocol === "epay_v1"
        ? f.send("/api.php", { act: "order", pid: metadata.pid, key: f.first.credentials.v1Key!, trade_no: metadata.tradeNo })
        : f.send("/api/pay/query", f.parameters(f.first.credentials, protocol, { trade_no: metadata.tradeNo })))).json() as Promise<Record<string, unknown>>;
      assert.equal((await query()).endtime, "");
      f.settle(order);
      const confirmedAt = f.now();
      const expected = new Date(confirmedAt + 8 * 3600_000).toISOString().slice(0, 19).replace("T", " ");
      assert.equal((await query()).endtime, expected);
      f.setNow(order.checkout.expiresAt + 1000);
      const expired = await query();
      assert.equal(expired.status, 1);
      assert.equal(expired.endtime, expected);
      if (protocol === "epay_v2") assert.equal(verifyEpayV2(expired, f.first.credentials.platformPublicKey!), true);
      const list = await (protocol === "epay_v1"
        ? f.send("/api.php", { act: "orders", pid: metadata.pid, key: f.first.credentials.v1Key! })
        : f.send("/api/merchant/orders", f.parameters(f.first.credentials, protocol, {})));
      const catalog = await list.json() as { data: { trade_no: string; endtime: string }[] };
      assert.equal(catalog.data.find(item => item.trade_no === metadata.tradeNo)?.endtime, expected);
      assert.ok(f.orders.forSite(metadata.siteId).get(metadata.orderId).updatedAt > confirmedAt);
  } finally { f.close(); }
});

test("V2 order lists filter payment status before applying offset and limit", async () => {
  const f = await fixture();
  try {
    const numbers = ["status-first-open", "status-paid", "status-last-open"];
    for (const number of numbers) {
      const result = await (await f.create("epay_v2", number)).json() as { code: number };
      assert.equal(result.code, 0);
      f.setNow(f.now() + 1000);
    }
    const paid = f.epay.findOrder(f.first.site.clientId, { outTradeNo: numbers[1]! })!;
    f.settle(f.orders.forSite(paid.siteId).get(paid.orderId));
    const query = async (status: string, offset: string) => {
      const response = await f.send("/api/merchant/orders", f.parameters(f.first.credentials, "epay_v2", { status, offset, limit: "1" }));
      const value = await response.json() as { code: number; data: { out_trade_no: string; status: number }[] };
      assert.equal(verifyEpayV2(value, f.first.credentials.platformPublicKey!), true);
      return value;
    };
    const successful = await query("1", "0");
    assert.equal(successful.code, 0);
    assert.deepEqual(successful.data.map(order => [order.out_trade_no, order.status]), [["status-paid", 1]]);
    const open = await query("0", "1");
    assert.equal(open.code, 0);
    assert.deepEqual(open.data.map(order => [order.out_trade_no, order.status]), [["status-first-open", 0]]);
    assert.deepEqual((await query("1", "1")).data, []);
    assert.equal((await query("2", "0")).code, -1);
  } finally { f.close(); }
});

test("EasyPay expires only the requested site's page and rolls back a partial expiry", async () => {
  const f = await fixture();
  try {
    for (const name of ["oldest", "middle", "latest"]) {
      const result = await (await f.create("epay_v2", name)).json() as { code: number };
      assert.equal(result.code, 0);
      f.setNow(f.now() + 1000);
    }
    const other = await (await f.create("epay_v1", "other", f.second.credentials)).json() as { code: number };
    assert.equal(other.code, 1);
    const page = f.epay.orders(f.first.site.clientId);
    const foreign = f.epay.orders(f.second.site.clientId)[0]!;
    const orders = f.orders.forSite(f.first.site.clientId);
    const request = async () => {
      const values = f.parameters(f.first.credentials, "epay_v2", { limit: "2" });
      const body = await (await f.send("/api/merchant/orders", values)).json() as {
        code: number; data: { out_trade_no: string }[];
      };
      assert.ok(verifyEpayV2(body, f.first.credentials.platformPublicKey!));
      return body;
    };
    const expired = () => f.database.read(db => db.prepare(`
      SELECT merchant_order_no AS number FROM payment_orders WHERE checkout_status = 'EXPIRED'
      ORDER BY merchant_order_no
    `).all().map(row => row.number));
    f.setNow(f.now() + 3_600_000);
    assert.throws(() => orders.getMany([page[0]!.orderId, foreign.orderId]), { code: "order_not_found" });
    assert.deepEqual(expired(), []);

    f.database.write(db => db.exec(`
      CREATE TEMP TRIGGER stop_expiry BEFORE INSERT ON order_events
      WHEN NEW.event_type = 'CHECKOUT_EXPIRED' AND
           NEW.order_id = (SELECT order_id FROM payment_orders WHERE merchant_order_no = 'middle')
      BEGIN SELECT RAISE(IGNORE); END
    `));
    assert.equal((await request()).code, -1);
    assert.deepEqual(expired(), []);
    f.database.write(db => db.exec("DROP TRIGGER temp.stop_expiry"));
    const response = await request();
    assert.equal(response.code, 0);
    assert.deepEqual(response.data.map(row => row.out_trade_no), ["latest", "middle"]);
    assert.deepEqual(expired(), ["latest", "middle"]);
    assert.equal(f.database.integrityCheck().ok, true);
  } finally { f.close(); }
});

test("V2 authentication failures remain unsigned while authenticated business errors are signed", async () => {
  const f = await fixture();
  try {
    const valid = f.parameters(f.first.credentials, "epay_v2", { type: "alipay", method: "unsupported", out_trade_no: "auth-failure",
      name: "item", money: "1.00", notify_url: merchantOrigin + "/notify" });
    const expired = { ...valid, timestamp: String(Math.floor(f.now() / 1000) - 301) };
    expired.sign = signEpayV2(expired, f.first.credentials.merchantPrivateKey!);
    for (const parameters of [{ ...valid, pid: "999999999" }, { ...valid, sign: "invalid" }, expired]) {
      const result = await (await f.send("/api/pay/create", parameters)).json() as Record<string, unknown>;
      assert.equal(result.code, -1);
      assert.equal(result.sign, undefined);
      assert.equal(result.sign_type, undefined);
    }
    const business = await (await f.send("/api/pay/create", valid)).json() as Record<string, unknown>;
    assert.equal(business.code, -1);
    assert.equal(verifyEpayV2(business, f.first.credentials.platformPublicKey!), true);
    assert.equal(f.epay.orders(f.first.site.clientId).length, 0);
  } finally { f.close(); }
});

test("page submit accepts an omitted type while rejecting conflicting return parameters and duplicate form names", async () => {
  const f = await fixture();
  try {
    for (const protocol of ["epay_v1", "epay_v2"] as const) {
      const path = protocol === "epay_v1" ? "/submit.php" : "/api/pay/submit";
      const base = { out_trade_no: protocol + "-page", name: "Page item", money: "3.14", notify_url: merchantOrigin + "/notify", return_url: merchantOrigin + "/return" };
      const bad = await f.send(path, f.parameters(f.first.credentials, protocol, { ...base, return_url: merchantOrigin + "/return?money=3.14" }), "GET");
      assert.equal((await bad.json() as { code: number }).code, -1);
      for (const field of ["notify_url", "return_url"] as const) {
        const renamed = await f.send(path, f.parameters(f.first.credentials, protocol, {
          ...base, [field]: merchantOrigin + "/callback?tracking%2Eid=123",
        }), "GET");
        const failure = await renamed.json() as { code: number; msg: string };
        assert.equal(failure.code, -1);
        assert.match(failure.msg, /点号/);
      }
      const signed = f.parameters(f.first.credentials, protocol, base);
      const repeated = await f.app.request(path + "?money=3.14", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(signed).toString() });
      assert.equal((await repeated.json() as { code: number }).code, -1);
      const page = await f.send(path, signed, "GET");
      assert.equal(page.status, 302, await page.clone().text());
      assert.ok(page.headers.get("location")?.startsWith(f.config.publicOrigin + "/checkout/"));
    }
    assert.equal(f.epay.orders(f.first.site.clientId).length, 2);
  } finally { f.close(); }
});

test("complete configuration downloads bind both versions, remain available while paused and exclude other website secrets", async () => {
  const f = await fixture();
  try {
    const path = "/api/admin/v1/sites/" + f.first.site.clientId + "/integration/export";
    const config = f.epay.get(f.first.site.clientId);
    f.epay.update(f.first.site.clientId, { revision: config.revision, v1_enabled: false, v2_enabled: false }, audit);
    const v1Info = await f.send("/api.php", { act: "query", pid: f.first.credentials.pid, key: f.first.credentials.v1Key! }, "GET");
    assert.equal((await v1Info.json() as { active: number }).active, 0);
    const v2Info = await f.send("/api/merchant/info", f.parameters(f.first.credentials, "epay_v2", {}));
    assert.equal((await v2Info.json() as { pay_status: number }).pay_status, 0);
    const base = { site_revision: f.first.site.revision, epay_revision: config.revision + 1, notify_url: merchantOrigin + "/notify", return_url: merchantOrigin + "/return" };
    const request = (body: object, headers = f.headers) => f.app.request(path, { method: "POST", headers, body: JSON.stringify(body) });
    for (const protocol of ["native", "epay_v1", "epay_v2"] as const) {
      const exported = await request({ ...base, protocol });
      assert.equal(exported.status, 200, await exported.clone().text());
      assert.equal(exported.headers.get("cache-control"), "no-store");
      assert.ok(exported.headers.get("content-disposition")?.includes(".env"));
      const text = await exported.text();
      const values = parseEnv(text);
      assert.equal(values.PAYMENT_PROTOCOL, protocol);
      assert.equal(values.DEMO_NOTIFY_URL, base.notify_url);
      assert.equal(values.DEMO_RETURN_URL, base.return_url);
      assert.equal(values.DEMO_DATA_DIR, "./data/" + f.first.site.clientId + "-" + protocol);
      if (protocol === "native") assert.equal(values.PERPAY_API_SECRET, f.first.apiSecret);
      else assert.equal(values.EPAY_URL, f.config.publicOrigin + "/");
      if (protocol === "epay_v1") assert.equal(values.EPAY_V1_KEY, f.first.credentials.v1Key);
      if (protocol === "epay_v2") assert.match(values.EPAY_MERCHANT_PRIVATE_KEY!, /^[A-Za-z0-9+/]+=*$/);
      assert.ok(!text.includes(f.second.apiSecret));
      assert.ok(!text.includes(f.second.credentials.v1Key!));

      const sharedPath = await request({ ...base, protocol,
        notify_url: merchantOrigin + "/cb?phase=notify", return_url: merchantOrigin + "/cb?phase=return" });
      assert.equal(sharedPath.status, protocol === "native" ? 200 : 422);
      if (protocol !== "native") {
        const response = await sharedPath.json() as { error: { fields: { return_url: string } } };
        assert.match(response.error.fields.return_url, /不同路径/);
      }
    }
    assert.equal((await request({ ...base, protocol: "epay_v1", epay_revision: config.revision })).status, 409);
    const quotedUrl = await request({ ...base, protocol: "epay_v1", notify_url: merchantOrigin + '/notify"quoted', return_url: merchantOrigin + '/return"quoted' });
    assert.equal(quotedUrl.status, 200);
    const quotedValues = parseEnv(await quotedUrl.text());
    assert.equal(quotedValues.DEMO_NOTIFY_URL, merchantOrigin + "/notify%22quoted");
    assert.equal(quotedValues.DEMO_RETURN_URL, merchantOrigin + "/return%22quoted");
    assert.equal((await request({ ...base, protocol: "epay_v1", site_revision: base.site_revision - 1 })).status, 409);
    assert.equal((await request({ ...base, protocol: "epay_v1", notify_url: "https://other.example.com/notify" })).status, 422);
    assert.equal((await request({ ...base, protocol: "epay_v2", return_url: merchantOrigin + "/return?trade_no=collision" })).status, 422);
  } finally { f.close(); }
});

test("V1 and V2 idempotent retries still return existing orders after pausing notifications or changing notification origin", async () => {
  const f = await fixture();
  try {
    const createdByProtocol = new Map<EpayProtocol, Record<string, unknown>>();
    for (const protocol of ["epay_v1", "epay_v2"] as const) {
      const outTradeNo = `${protocol}-notify-retry`;
      const created = await (await f.create(protocol, outTradeNo)).json() as Record<string, unknown>;
      assert.equal(created.code, protocol === "epay_v1" ? 1 : 0, JSON.stringify(created));
      createdByProtocol.set(protocol, created);
    }

    // 1. Pause site notifications: identical retries must return the existing orders instead of idempotency_conflict.
    let site = f.sites.get(f.first.site.clientId)!;
    site = f.sites.update(site.clientId, {
      revision: site.revision,
      configuration: { ...site.configuration, notifications_enabled: false },
    }, audit);

    for (const protocol of ["epay_v1", "epay_v2"] as const) {
      const outTradeNo = `${protocol}-notify-retry`;
      const replay = await (await f.create(protocol, outTradeNo)).json() as Record<string, unknown>;
      assert.equal(replay.code, protocol === "epay_v1" ? 1 : 0, JSON.stringify(replay));
      assert.equal(replay.trade_no, createdByProtocol.get(protocol)!.trade_no);

      // Changed notify_url on the same out_trade_no must still fail as conflict.
      const conflict = await (await f.create(protocol, outTradeNo, f.first.credentials, {
        notify_url: merchantOrigin + "/notify-other",
      })).json() as { code: number };
      assert.equal(conflict.code, -1);

      // Brand-new order with notify_url must still be rejected while notifications are paused.
      const blockedNew = await (await f.create(protocol, `${protocol}-blocked-new`)).json() as { code: number };
      assert.equal(blockedNew.code, -1);
    }

    // 2. Re-enable notifications with a new allowed origin: identical historical retries must still succeed.
    f.sites.update(site.clientId, {
      revision: site.revision,
      configuration: {
        ...site.configuration,
        notifications_enabled: true,
        notification_origin: "https://new-merchant.example.com",
      },
    }, audit);

    for (const protocol of ["epay_v1", "epay_v2"] as const) {
      const outTradeNo = `${protocol}-notify-retry`;
      const replay = await (await f.create(protocol, outTradeNo)).json() as Record<string, unknown>;
      assert.equal(replay.code, protocol === "epay_v1" ? 1 : 0, JSON.stringify(replay));
      assert.equal(replay.trade_no, createdByProtocol.get(protocol)!.trade_no);

      const conflict = await (await f.create(protocol, outTradeNo, f.first.credentials, {
        notify_url: "https://new-merchant.example.com/notify",
      })).json() as { code: number };
      assert.equal(conflict.code, -1);
    }
  } finally { f.close(); }
});

test("multi-query callback URLs and Sub2API-style return_url work end-to-end while blocking parameter smuggling", async () => {
  const f = await fixture();
  const signRaw = (credentials: EpayCredentials, protocol: EpayProtocol, fields: Record<string, string>) => {
    const body: Record<string, string> = {
      pid: credentials.pid, ...fields,
      ...(protocol === "epay_v2" ? { timestamp: String(Math.floor(f.now() / 1000)) } : {}),
      sign_type: protocol === "epay_v1" ? "MD5" : "RSA",
    };
    const content = Object.keys(body)
      .filter(key => key !== "sign" && key !== "sign_type" && body[key] !== "")
      .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
      .map(key => `${key}=${body[key]}`)
      .join("&");
    const signature = protocol === "epay_v1"
      ? createHash("md5").update(content + credentials.v1Key!, "utf8").digest("hex")
      : sign("RSA-SHA256", Buffer.from(content), {
          key: credentials.merchantPrivateKey!,
          padding: constants.RSA_PKCS1_PADDING,
        }).toString("base64");
    return { ...body, sign: signature };
  };
  try {
    for (const protocol of ["epay_v1", "epay_v2"] as const) {
      const submitPath = protocol === "epay_v1" ? "/submit.php" : "/api/pay/submit";
      const outTradeNo = `${protocol}-sub2api`;
      const notifyUrl = `${merchantOrigin}/api/v1/payment/webhook/easypay?instance_id=42&channel=alipay`;
      const returnUrl = `${merchantOrigin}/payment/result?order_id=99&out_trade_no=${outTradeNo}&resume_token=tok_abc&status=success`;
      const signed = f.parameters(f.first.credentials, protocol, {
        type: "alipay",
        out_trade_no: outTradeNo,
        name: "Sub2API 10.00 CNY",
        money: "10.00",
        notify_url: notifyUrl,
        return_url: returnUrl,
      });

      // 1. Splitting `&status=success` out of return_url into a top-level query param keeps the exact same signature
      //    string (`return_url < status < timestamp/type`), and MUST be rejected by the standard parameter allowlist.
      const splitAttack = {
        ...signed,
        return_url: `${merchantOrigin}/payment/result?order_id=99&out_trade_no=${outTradeNo}&resume_token=tok_abc`,
        status: "success",
      };
      const splitResponse = await (await f.send(submitPath, splitAttack, "GET")).json() as { code: number; msg: string };
      assert.equal(splitResponse.code, -1);
      assert.match(splitResponse.msg, /不支持的参数/);

      // 2. Merging top-level `sitename` into return_url keeps the exact same signature string, and MUST be rejected.
      const withSiteName = f.parameters(f.first.credentials, protocol, {
        type: "alipay",
        out_trade_no: `${outTradeNo}-merge`,
        name: "Sub2API 10.00 CNY",
        money: "10.00",
        notify_url: notifyUrl,
        return_url: `${merchantOrigin}/payment/result?order_id=99`,
        sitename: "Sub2API",
      });
      const mergeAttack: Record<string, string> = {
        ...withSiteName,
        return_url: `${merchantOrigin}/payment/result?order_id=99&sitename=Sub2API`,
      };
      delete mergeAttack.sitename;
      const mergeResponse = await (await f.send(submitPath, mergeAttack, "GET")).json() as { code: number };
      assert.equal(mergeResponse.code, -1);

      // 3. Smuggling `trade_status=TRADE_SUCCESS`, mismatched `out_trade_no`, `&` in non-URL fields, or unknown fields MUST be rejected.
      const badOutTradeNo = `${outTradeNo}-bad`;
      const badBaseReturnUrl = `${merchantOrigin}/payment/result?order_id=99&out_trade_no=${badOutTradeNo}&resume_token=tok_abc&status=success`;
      const badCases: Record<string, string>[] = [
        { return_url: `${merchantOrigin}/payment/result?order_id=99&trade_status=TRADE_SUCCESS` },
        { return_url: `${merchantOrigin}/payment/result?order_id=99&out_trade_no=OTHER-ORDER` },
        { notify_url: `${merchantOrigin}/webhook?instance_id=42&out_trade_no=${badOutTradeNo}` },
        { name: "Sub2API & Pro" },
        { custom_extension: "blocked" },
      ];
      for (const badFields of badCases) {
        const payload = {
          type: "alipay",
          out_trade_no: badOutTradeNo,
          name: "Sub2API 10.00 CNY",
          money: "10.00",
          notify_url: notifyUrl,
          return_url: badBaseReturnUrl,
          ...badFields,
        };
        const tampered = signRaw(f.first.credentials, protocol, payload);
        const badResponse = await (await f.send(submitPath, tampered, "GET")).json() as { code: number };
        assert.equal(badResponse.code, -1, `${protocol} should reject ${JSON.stringify(badFields)}`);
      }
      assert.equal(f.epay.orders(f.first.site.clientId).length, protocol === "epay_v1" ? 0 : 1);

      // 4. Legitimate Sub2API submit succeeds, settles, and returns with deduplicated out_trade_no and valid signature.
      const page = await f.send(submitPath, signed, "GET");
      assert.equal(page.status, 302, await page.clone().text());
      const metadata = f.epay.findOrder(f.first.site.clientId, { outTradeNo })!;
      const order = f.orders.forSite(metadata.siteId).get(metadata.orderId);
      assert.equal(order.notification.notifyUrl, notifyUrl);
      assert.equal(metadata.returnUrl, returnUrl);

      const returnEndpoint = `/api/public/v1/checkouts/${order.checkoutToken}/return`;
      const unpaidReturn = await f.app.request(returnEndpoint);
      assert.equal(unpaidReturn.status, 302);
      assert.equal(unpaidReturn.headers.get("location"), returnUrl);

      f.settle(order);
      const paidReturn = await f.app.request(returnEndpoint);
      assert.equal(paidReturn.status, 302);
      const paidLocation = new URL(paidReturn.headers.get("location")!);
      assert.deepEqual(paidLocation.searchParams.getAll("out_trade_no"), [outTradeNo]);
      const delivered = Object.fromEntries(paidLocation.searchParams);
      assert.equal(delivered.order_id, "99");
      assert.equal(delivered.resume_token, "tok_abc");
      assert.equal(delivered.status, "success");
      assert.equal(delivered.money, "10.00");
      assert.equal(delivered.trade_status, "TRADE_SUCCESS");
      assert.equal(
        protocol === "epay_v1"
          ? verifyEpayV1(delivered, f.first.credentials.v1Key!)
          : verifyEpayV2(delivered, f.first.credentials.platformPublicKey!),
        true,
      );
    }
    const invalidSite = await f.app.request("/api/admin/v1/sites/bad%20client%20id/epay", {
      headers: { cookie: f.headers.cookie },
    });
    assert.equal(invalidSite.status, 404);
    assert.equal(((await invalidSite.json()) as { error: { code: string } }).error.code, "site_not_found");
    assert.equal(f.database.integrityCheck().ok, true);
  } finally { f.close(); }
});
