// SPDX-License-Identifier: MIT
// All credentials, orders and provider health here are isolated test fixtures.
import { configureTestSiteNotifications } from './site-notification-fixture.ts';
import { createServer, request as forwardRequest } from 'node:http';
import { parseEnv } from 'node:util';
import { serve } from '@hono/node-server';
import '../examples/node-client/test/demo.test.mjs';
import '../examples/node-client/test/webhook-rotation.test.mjs';
import '../examples/node-client/test/epay.test.mjs';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createApp } from '../src/http/app.ts';
import { AppDatabase } from '../src/database/database.ts';
import { AdminTokens } from '../src/identity/admin-tokens.ts';
import { createOperationalBackup, restoreOperationalBackup } from '../src/database/maintenance.ts';
import { nativeEvents } from '../src/orders/native.ts';
import { WebhookStore } from '../src/notifications/store.ts';
import { SiteWebhookProcessor } from '../src/notifications/site-processor.ts';
import { WebhookTransportError } from '../src/notifications/transport.ts';
import { ReconciliationStore } from '../src/reconciliation/store.ts';
import { LedgerStore } from '../src/ledger/store.ts';
import { recordLedgerEntry } from './reconciliation-http-fixture.ts';
import { fingerprintApiSecret } from '../src/identity/service.ts';
import { apiKeyId, signApiRequest } from '../src/security/api-signature.ts';
import { PerPayClient, orderSnapshot, signRequest, verifyWebhook } from '../examples/node-client/perpay.mjs';
import { createDemoServer, openDemoStore, orderPayload, readConfig } from '../examples/node-client/server.mjs';
import { DemoStore } from '../examples/node-client/store.mjs';
import { listenForFetch } from '../examples/node-client/test/http-server.mjs';
import { createConfiguredHttpServices, HTTP_TEST_ADMIN_PASSWORD } from './http-fixture.ts';

const seed = Buffer.alloc(32, 0x54).toString('base64url');
const origin = 'http://127.0.0.1:6190';
const config = { siteId: 'default', clientId: 'default', keyId: apiKeyId(fingerprintApiSecret(seed)), url: origin, secret: 'pp_api_' + seed, database: ':memory:', notifyUrl: 'https://shop.example.com/webhooks/perpay' };
const input = { merchant_order_no: 'DEMO-integration-001', amount: '0.29', product_name: '中文商品 🍵', note: '逐字节签名', confirm_real_payment: true };

// CI pins a previous merchant checkout. Local runs can also use a trusted
// extracted demo. A missing or misdirected configured baseline must fail.
const previous = process.env.PERPAY_PREVIOUS_V2_DEMO;
const previousModule = file => import(previous ? pathToFileURL(resolve(previous, file)).href : '../examples/node-client/' + file);

async function fixture(t, publicUrl = origin, apiSecret = seed) {
  const directory = mkdtempSync(join(tmpdir(), 'perpay-client-demo-'));
  let services;
  t.after(() => {
    services?.database.close();
    if (dirname(resolve(directory)) !== resolve(tmpdir()) || !basename(directory).startsWith('perpay-client-demo-')) throw new Error('unsafe cleanup');
    rmSync(directory, { recursive: true, force: true });
  });
  services = await createConfiguredHttpServices({ directory, apiSecret, collectionCodePayload: 'https://qr.alipay.com/demo-isolated-fixture', publicUrl });
  configureTestSiteNotifications(services.sites, 'default', { enabled: true, allowed_origin: 'https://shop.example.com' });
  const demoConfig = { ...config, webhookSecret: services.sites.notificationSecret('default') };
  const health = () => ({ enabled: true, state: 'healthy', inFlight: false, lastAttemptAt: Date.now(), lastSuccessAt: Date.now(), lastErrorCode: null, consecutiveFailures: 0 });
  const app = createApp({ ...services, startedAt: new Date(), ledgerHealth: health, reconciliationHealth: () => ({ ...health(), pendingOrders: 0, continuationPending: false }) });
  const requests = [];
  // Exercise the real Hono router and authentication without any provider transport.
  const client = new PerPayClient({ ...config, fetchImpl: async (url, options) => {
    const response = await app.request(url, options);
    requests.push({ url, options, status: response.status });
    return response;
  } });
  return { ...services, app, client, requests, demoConfig, directory };
}

// Stream the original request target and bytes through a loopback HTTP proxy.
async function proxiedMerchant(t) {
  const ready = Promise.withResolvers();
  const proxy = createServer((req, res) => {
    if (req.method === 'HEAD') return res.writeHead(204).end();
    void ready.promise.then(port => {
      const forward = forwardRequest({ hostname: '127.0.0.1', port, path: req.url, method: req.method,
        headers: req.headers }, upstream => {
        res.writeHead(upstream.statusCode, upstream.headers);
        upstream.pipe(res);
      });
      forward.on('error', () => res.destroy());
      req.pipe(forward);
    });
  });
  const publicUrl = await listenForFetch(proxy);
  t.after(() => new Promise(done => proxy.close(done)));
  const f = await fixture(t, publicUrl);
  const server = serve({ fetch: f.app.fetch, hostname: '127.0.0.1', port: 0 }, info => ready.resolve(info.port));
  t.after(() => new Promise(done => server.close(done)));
  const headers = { origin: publicUrl, 'content-type': 'application/json' };
  const login = await fetch(publicUrl + '/api/admin/v1/session/login', {
    method: 'POST', headers, body: JSON.stringify({ password: HTTP_TEST_ADMIN_PASSWORD }),
  });
  assert.equal(login.status, 200);
  const response = await fetch(publicUrl + '/api/admin/v1/sites/default/integration/export', {
    method: 'POST', headers: { ...headers, 'x-csrf-token': (await login.json()).data.csrf_token,
      cookie: login.headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; ') },
    body: JSON.stringify({ protocol: 'native', site_revision: f.sites.get('default').revision,
      epay_revision: f.settings.epayStore().get('default').revision, notify_url: config.notifyUrl }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const demoConfig = { ...readConfig(parseEnv(await response.text())), database: ':memory:' };
  assert.equal(demoConfig.url, publicUrl);
  return { ...f, demoConfig, client: new PerPayClient(demoConfig) };
}

describe('caller demo compatibility with PerPay', () => {
  it('matches the server signer for UTF-8 order bodies and empty GET bodies', () => {
    for (const [method, target, bytes] of [
      ['POST', '/api/v2/orders', Buffer.from(JSON.stringify(orderPayload(input, config)))],
      ['GET', '/api/v2/orders/by-merchant-no/' + input.merchant_order_no, Buffer.alloc(0)],
      ['GET', '/api/v2/system/status', Buffer.alloc(0)],
      ['GET', '/api/v2/orders?limit=3&payment_status=CONFIRMED', Buffer.alloc(0)],
    ]) {
      const headers = signRequest(config, method, target, bytes);
      const server = signApiRequest({ secret: config.secret, keyId: config.keyId, method, target, body: bytes, clientId: 'default', timestamp: headers['x-perpay-timestamp'], nonce: headers['x-perpay-nonce'] });
      assert.equal(headers['x-perpay-signature'], server.signature);
      assert.equal(headers['x-perpay-key-id'], server.keyId);
    }
  });

  it('creates, retries and queries the same actual order without changing business parameters', async t => {
    const { client, requests, app } = await fixture(t);
    const payload = orderPayload(input, config);
    const created = await client.createOrder(payload);
    assert.equal(requests[0].status, 201);
    assert.equal(created.requested_amount_cents, 29);
    assert.equal(created.product_name, input.product_name);
    assert.equal(JSON.stringify(created).includes(config.notifyUrl), false);
    assert.equal(orderSnapshot(created, origin, config.siteId).checkout_status, 'OPEN');
    assert.equal(created.payment_channel, 'alipay');
    assert.equal((await client.createOrder({ ...payload, channel: 'alipay' })).order_id, created.order_id);
    assert.equal(requests[1].status, 200);
    assert.notEqual(requests[0].options.headers['x-perpay-nonce'], requests[1].options.headers['x-perpay-nonce']);
    assert.equal((await client.getOrder(created.order_id)).order_id, created.order_id);
    assert.equal((await client.getByMerchantNo(input.merchant_order_no)).order_id, created.order_id);
    await assert.rejects(client.createOrder({ ...payload, channel: 'future_channel' }), error => error.upstreamStatus === 422);
    await assert.rejects(client.createOrder({ ...payload, currency: 'USDT' }), error => error.upstreamStatus === 422);
    await assert.rejects(client.createOrder({ ...payload, amount_cents: 30 }), /409/);
    // The server must reject the demo's signature if the transmitted bytes change.
    const bytes = Buffer.from(JSON.stringify(payload));
    const tampered = await app.request('/api/v2/orders', { method: 'POST', headers: signRequest(config, 'POST', '/api/v2/orders', bytes), body: Buffer.concat([bytes, Buffer.from(' ')]) });
    assert.equal(tampered.status, 401);
  });

  it('recovers a lost create response by business number and safely retries the original request', async t => {
    const { app, client } = await fixture(t);
    let loseResponse = true;
    const lossyClient = new PerPayClient({ ...config, fetchImpl: async (url, options) => {
      const response = await app.request(url, options);
      if (loseResponse) { loseResponse = false; throw new Error('synthetic connection loss after commit'); }
      return response;
    } });
    const store = new DemoStore(':memory:', origin, config.clientId);
    t.after(() => store.close());
    store.prepare(orderPayload(input, config));
    await assert.rejects(lossyClient.createOrder(store.get(input.merchant_order_no).request));
    const found = await client.getByMerchantNo(input.merchant_order_no);
    store.apply(orderSnapshot(found, origin, config.siteId), 'api');
    const retried = await lossyClient.createOrder(store.get(input.merchant_order_no).request);
    assert.equal(retried.order_id, found.order_id);
    assert.equal(store.list().length, 1);
  });

  it('reconnects through a changed client ID and retries the original order under the stable website', async t => {
    const { app, client, sites } = await fixture(t);
    const payload = orderPayload(input, config);
    const created = await client.createOrder(payload);
    const site = sites.get('default');
    sites.changeClientId(site.clientId, { operation_id: randomUUID(), revision: site.revision, client_id: 'Renamed.Shop' }, { actorId: 'admin' });
    const renamed = { ...config, clientId: 'Renamed.Shop' };
    const currentClient = new PerPayClient({ ...renamed, fetchImpl: (url, options) => app.request(url, options) });
    const store = await openDemoStore(renamed, currentClient);
    try {
      assert.equal(store.db.prepare("SELECT value FROM meta WHERE name = 'perpay_client_id'").get().value, 'default');
      store.prepare(payload);
      const retried = await currentClient.createOrder(store.get(input.merchant_order_no).request);
      assert.equal(retried.order_id, created.order_id);
      store.apply(orderSnapshot(retried, origin, config.siteId), 'api');
      assert.equal(store.list().length, 1);
      assert.equal((await currentClient.getByMerchantNo(input.merchant_order_no)).order_id, created.order_id);
      await assert.rejects(client.getOrder(created.order_id), /401/);
    } finally { store.close(); }
  });

  it('collects ¥79.99 for a ¥80 order, handles lost ACKs, reversals and pulls without duplicating fulfillment', async t => {
    const old = await previousModule('perpay.mjs');
    const f = await proxiedMerchant(t);
    const { sites, client, demoConfig, database } = f;
    const site = sites.get('default');
    const policy = structuredClone(site.configuration);
    policy.policy.orders.amount_offset_mode = 'DECREASE';
    sites.update('default', { revision: site.revision, configuration: policy }, { actorId: 'admin' });
    const store = await openDemoStore(demoConfig, client);
    const { server } = createDemoServer({ config: demoConfig, client, store });
    const base = await listenForFetch(server);
    t.after(async () => { await new Promise(done => server.close(done)); store.close(); });

    const order = { ...orderPayload({ ...input, amount: '80.00' }, demoConfig), expires_in_seconds: 180, metadata: { plan: '订阅', period: '1' } };
    store.prepare(order);
    const start = await client.listEvents({ start: 'now' });
    assert.deepEqual(start.data, []);
    store.receivePage(start, null);
    const created = await client.createOrder(order);
    const snap = orderSnapshot(created, demoConfig.url, demoConfig.siteId);
    store.apply(snap, 'api');
    assert.equal(created.requested_amount_cents, 8000);
    assert.equal(created.payable_amount_cents, 7999);
    assert.equal(created.checkout.expires_at_ms - created.created_at_ms, 180000);
    assert.deepEqual(created.metadata, order.metadata);
    const token = new URL(snap.checkout_url).pathname.split('/').at(-1);
    const checkout = await fetch(demoConfig.url + '/api/public/v1/checkouts/' + token);
    assert.equal((await checkout.json()).data.payment_instructions.payable_amount_cents, 7999);
    assert.equal((await client.createOrder({ ...order, metadata: { period: '1', plan: '订阅' } })).order_id, created.order_id);
    await assert.rejects(client.createOrder({ ...order, expires_in_seconds: 120 }), error => error.upstreamStatus === 409);
    const settled = settle(f, created);
    const current = await client.getOrder(created.order_id);
    assert.equal(current.payment_status, 'CONFIRMED');
    assert.equal(current.payment_channel, 'alipay');
    assert.equal((await client.listOrders({ payment_status: 'CONFIRMED' })).data[0].payment_channel, current.payment_channel);
    assert.equal(current.received_amount_cents, 7999);
    assert.equal(current.checkout.checkout_url, null);
    assert.equal(current.confirmed_by_operation_id, settled.operationId);
    await assert.rejects(client.closeByMerchantNo(order.merchant_order_no), error => error.upstreamStatus === 409);

    let now = settled.at + 100, lose = true;
    const webhooks = new WebhookStore(database);
    const outbound = [];
    const processor = new SiteWebhookProcessor({ sites, webhooks, clock: () => now,
      transport: () => ({ async post(request) {
        assert.equal(request.targetUrl, config.notifyUrl);
        request.beforeSend?.();
        const headers = new Headers({ ...request.headers, 'content-type': 'application/json' });
        const receipt = verifyWebhook(headers, request.body, demoConfig.webhookSecret, config.siteId, now);
        const legacy = old.verifyWebhook(headers, request.body, demoConfig.webhookSecret, config.siteId, now);
        assert.equal(legacy.event.event_id, receipt.event.event_id);
        assert.equal(legacy.snapshot.payment_status, receipt.snapshot.payment_status);
        assert.equal(receipt.event.payment_channel, current.payment_channel);
        outbound.push({ ...receipt, raw: request.body, headers });
        const response = await fetch(base + '/webhooks/perpay', { method: 'POST', headers, body: request.body });
        assert.equal(response.status, 200);
        const body = Buffer.from(await response.arrayBuffer());
        if (lose) {
          lose = false;
          throw new WebhookTransportError({ code: 'transport_timeout', message: 'lost ACK', retryable: true });
        }
        return { status: response.status, contentType: response.headers.get('content-type'), contentEncoding: null, body,
          responseFingerprint: createHash('sha256').update(body).digest('hex'),
          resolvedAddressesFingerprint: '1'.repeat(64), connectedAddress: '8.8.8.8' };
      } }),
    });
    const jobs = () => store.db.prepare('SELECT state FROM fulfillment_jobs').all().map(row => row.state);
    await processor.processOne();
    assert.deepEqual(jobs(), ['PENDING']);
    assert.equal(store.events().length, 1);
    const first = outbound[0];
    assert.deepEqual(await client.getEvent(first.event.event_id), first.event);
    assert.equal(first.event.financial_operation_id, settled.operationId);
    assert.deepEqual(first.event.metadata, order.metadata);
    const page = await client.listEvents({ cursor: store.cursor() });
    assert.deepEqual(page.data, [first.event]);
    store.receivePage(page, store.cursor());
    assert.equal(store.events().length, 1);
    const retry = webhooks.delivery(first.deliveryId);
    assert.equal(retry.delivery.status, 'RETRY_WAIT');
    assert.equal(retry.attempts[0].nativeVersion, 2);
    assert.equal(retry.attempts[0].previousKeyId, null);
    now = retry.delivery.nextAttemptAt;
    const rotated = sites.rotateSecret('default', 'webhook_secret', sites.get('default').revision, { actorId: 'admin' }, now, 120);
    await processor.processOne();
    const afterRotation = webhooks.delivery(first.deliveryId);
    assert.equal(afterRotation.delivery.status, 'ACKNOWLEDGED');
    assert.equal(afterRotation.attempts[1].nativeVersion, 2);
    assert.equal(afterRotation.attempts[1].previousKeyId, retry.attempts[0].keyId);
    assert.notEqual(afterRotation.attempts[1].keyId, retry.attempts[0].keyId);
    assert.equal(outbound[1].event.event_id, first.event.event_id);
    assert.equal(outbound[1].deliveryId, first.deliveryId);
    assert.equal(outbound[1].headers.get('x-perpay-webhook-attempt'), '2');
    verifyWebhook(outbound[1].headers, outbound[1].raw, rotated.secret, config.siteId, now);
    assert.equal(store.events().length, 1);
    assert.deepEqual(jobs(), ['PENDING']);

    const reversalId = randomUUID();
    const reversed = settled.reconciliation.reverseSettlement({ paymentMatchId: settled.result.paymentMatch.paymentMatchId,
      financialOperationId: reversalId, actorId: 'admin', reason: 'internal-only-reversal-reason', now: ++now });
    lose = true;
    await processor.processOne();
    assert.deepEqual(jobs(), ['HELD']);
    const dispute = outbound[2].event;
    assert.equal(dispute.event_type, 'PAYMENT_DISPUTED');
    assert.equal(dispute.reverses_operation_id, settled.operationId);
    assert.equal(dispute.confirmed_by_operation_id, null);
    assert.equal(dispute.received_amount_cents, 7999);
    assert.ok(!JSON.stringify(dispute).includes('internal-only-reversal-reason'));
    const confirmation = randomUUID();
    settled.reconciliation.settleManually({ financialOperationId: confirmation, orderId: created.order_id,
      ledgerEntryId: settled.entry.ledgerEntryId, actorId: 'admin', reason: '重新核对过付款凭据', now: ++now,
      reviewed: { orderVersion: reversed.orderVersion, ledgerMatchCount: 1, previousRefundOrderIds: [] } });
    const confirmed = await client.getByMerchantNo(order.merchant_order_no);
    assert.equal(confirmed.confirmed_by_operation_id, confirmation);
    store.apply(orderSnapshot(confirmed, demoConfig.url, demoConfig.siteId), 'api');
    assert.deepEqual(jobs(), ['PENDING']);
    store.db.exec("UPDATE fulfillment_jobs SET state='DONE'");
    // Both the older dispute retry and a newer confirmation are now due. Deliver by order version.
    now = webhooks.delivery(outbound[2].deliveryId).delivery.nextAttemptAt;
    await processor.processOne();
    assert.equal(outbound[3].event.event_id, dispute.event_id);
    assert.deepEqual(jobs(), ['DONE']);
    await processor.processOne();
    assert.equal(outbound[4].event.financial_operation_id, confirmation);
    assert.deepEqual(jobs(), ['DONE']);
    const history = await client.listEvents({ order_id: created.order_id });
    assert.ok(history.data.every(event => event.payment_channel === current.payment_channel));
    assert.deepEqual(history.data.map(item => item.financial_operation_id), [settled.operationId, reversalId, confirmation]);
    assert.equal(store.events().length, 3);
    assert.equal(store.receive(first), 'duplicate');
    assert.equal(store.get(order.merchant_order_no).snapshot.confirmed_by_operation_id, confirmation);
    assert.throws(() => webhooks.replay({ deliveryId: first.deliveryId, redeliveryId: randomUUID(), reason: '复核已撤销的事件',
      actorId: 'admin', now: ++now, activeAllowedOrigin: 'https://shop.example.com' }), error => error.code === 'webhook_payment_confirmation_revoked');
    assert.equal(database.integrityCheck().ok, true);
  });
});

describe('Native v2 reading and synchronization', () => {
  const audit = { actorId: 'admin' };
  const create = (client, name, extra = {}) => client.createOrder({
    amount_cents: 1200, product_name: '补拉联调', idempotency_key: name, merchant_order_no: name, ...extra,
  });
  const statusIs = status => error => error.upstreamStatus === status;

  it('isolates merchant data, closes by both identifiers and authenticates the final query string', async t => {
    const f = await fixture(t);
    const { app, client, sites } = f;
    const order = await create(client, 'Alpha');
    const second = await create(client, 'Beta');
    const internal = f.orders.create({ merchant_order_no: 'Internal', idempotency_key: 'Internal',
      product_name: '后台测试', amount_cents: 1299 }, undefined, 'ADMIN_TEST').order;
    await assert.rejects(client.getByMerchantNo('Internal'), statusIs(404));
    await assert.rejects(client.getOrder(internal.orderId), statusIs(404));
    await assert.rejects(client.closeOrder(internal.orderId), statusIs(404));
    const first = await client.listOrders({ payment_status: 'UNPAID', limit: 1 });
    assert.equal(first.data.length, 1);
    assert.equal(first.page.has_more, true);
    assert.ok(!('checkout' in first.data[0]));
    const cursor = first.page.next_cursor;
    const last = await client.listOrders({ cursor, payment_status: 'UNPAID', limit: 10 });
    assert.equal(last.page.next_cursor, null);
    assert.deepEqual([...first.data, ...last.data].map(o => o.merchant_order_no).sort(), ['Alpha', 'Beta']);
    assert.ok([...first.data, ...last.data].every(row => row.payment_channel === 'alipay'));
    assert.deepEqual((await client.listOrders({ created_before_ms: order.created_at_ms })).data, []);
    await assert.rejects(client.listEvents({ cursor }), statusIs(400));
    await assert.rejects(client.listOrders({ cursor }), statusIs(400));
    await assert.rejects(client.listOrders({ payment_status: 'UNPAID', cursor: cursor + 'a' }), statusIs(400));

    const other = sites.create({ operation_id: randomUUID(), configuration: { ...sites.get('default').configuration,
      name: '另一个商户', notifications_enabled: false, notification_origin: null } }, audit);
    const issued = sites.rotateSecret(other.clientId, 'api_secret', 0, audit);
    const otherClient = new PerPayClient({ url: origin, siteId: other.clientId, clientId: other.clientId,
      keyId: issued.keyId, secret: issued.secret, fetchImpl: (url, options) => app.request(url, options) });
    await assert.rejects(otherClient.closeOrder(second.order_id), statusIs(404));
    await assert.rejects(otherClient.listOrders({ payment_status: 'UNPAID', cursor }), statusIs(400));
    const sameName = await create(otherClient, 'Alpha');
    assert.notEqual(order.order_id, sameName.order_id);
    assert.notEqual(order.payable_amount_cents, sameName.payable_amount_cents);
    assert.equal((await client.closeByMerchantNo('Alpha')).checkout.status, 'CLOSED');
    assert.equal((await client.closeOrder(order.order_id)).checkout.status, 'CLOSED');
    assert.equal((await client.closeOrder(second.order_id)).checkout.checkout_url, null);
    assert.equal((await otherClient.getByMerchantNo('Alpha')).checkout.status, 'OPEN');
    const target = '/api/v2/orders?limit=3&payment_status=UNPAID';
    const headers = signRequest(config, 'GET', target, Buffer.alloc(0));
    assert.equal((await app.request('/api/v2/orders?payment_status=UNPAID&limit=3', { headers })).status, 401);
    assert.equal((await app.request(target, { headers })).status, 200);
    await assert.rejects(client.request('GET', '/api/v2/events?limit=1&%6cimit=2'), statusIs(400));
    assert.equal((await app.request('/api/v1/orders')).status, 404);
  });

  it('reads the saved v2 cursor issued by 9db08295 after a normal upgrade', async t => {
    const f = await fixture(t);
    const generation = '0123456789abcdef0123456789abcdef';
    // Opaque token generated by that build, never recomputed by the decoder under test.
    const cursor = 'WyIwMTIzNDU2Nzg5YWJjZGVmMDEyMzQ1Njc4OWFiY2RlZiIsMCxudWxsXQ_0e5bed38e40fb5372885ec4774c634f89d8227fc2647f0d3dbf2d59b1364885a';
    f.database.write(db => db.prepare("UPDATE system_metadata SET value=? WHERE key='native_cursor_generation'").run(generation));
    const first = settle(f, await create(f.client, 'after-upgrade'));
    const page = f.database.read(db => nativeEvents(db, 'default', Buffer.alloc(32, 0x59), { cursor, limit: 1 }));
    assert.deepEqual(page.data.map(e => e.financial_operation_id), [first.operationId]);
    assert.equal(page.page.has_more, false);
  });

  it('preserves a v2 merchant database and partial pull across a client upgrade', async t => {
    const f = await fixture(t);
    const old = await previousModule('perpay.mjs');
    const { DemoStore: PreviousStore } = await previousModule('store.mjs');
    if (previous) {
      assert.notEqual(old.PerPayClient, PerPayClient, 'expected an independent merchant client');
      assert.notEqual(PreviousStore, DemoStore, 'expected an independent merchant store');
    }
    const previousClient = new old.PerPayClient({ ...f.demoConfig, fetchImpl: async (url, options) => {
      const response = await f.app.request(url, options);
      assert.ok(response.ok);
      const body = await response.json();
      const items = Array.isArray(body.data) ? body.data : [body.data];
      for (const item of items) item.future_display = { text: '展示字段' };
      return Response.json({ ...body, extra: true }, { status: response.status });
    } });
    const file = join(f.directory, 'merchant.sqlite3');
    let store = new PreviousStore(file, origin, config.siteId);
    const payload = { ...orderPayload(input, config), metadata: { plan: 'A', text: '中文' } };
    const no = payload.merchant_order_no;
    const done = { ...payload, merchant_order_no: 'DEMO-done', idempotency_key: 'paid-before-upgrade' };
    let first, created, start;
    try {
      store.prepare(payload);
      store.prepare(done);
      const completed = await previousClient.createOrder(done);
      settle(f, completed);
      store.apply(old.orderSnapshot(await previousClient.getOrder(completed.order_id), origin, config.siteId), 'api');
      store.db.prepare("UPDATE fulfillment_jobs SET state='DONE' WHERE merchant_order_no=?").run(done.merchant_order_no);
      start = await previousClient.listEvents({ start: 'now' });
      store.receivePage(start, null);
      created = await previousClient.createOrder(payload);
      store.apply(old.orderSnapshot(created, origin, config.siteId), 'api');
      const paid = settle(f, created, 1000);
      paid.reconciliation.reverseSettlement({ paymentMatchId: paid.result.paymentMatch.paymentMatchId,
        financialOperationId: randomUUID(), actorId: 'admin', reason: '升级期间撤销', now: paid.at + 1 });
      first = await previousClient.listEvents({ cursor: store.cursor(), limit: 1 });
      assert.equal(first.page.has_more, true);
      store.receivePage(first, store.cursor());
      assert.equal(store.get(no).job_state, 'SYNCING');
    } finally { store.close(); }

    store = new DemoStore(file, origin, config.siteId);
    try {
      assert.equal(store.cursor(), first.page.next_cursor);
      assert.equal(store.pulling(), true);
      const retry = await f.client.createOrder({ ...payload, channel: 'alipay', metadata: { text: '中文', plan: 'A' } });
      assert.equal(retry.order_id, created.order_id);
      assert.equal(retry.payable_amount_cents, created.payable_amount_cents);
      assert.equal(retry.checkout.expires_at_ms, created.checkout.expires_at_ms);
      const tail = await f.client.listEvents({ cursor: store.cursor() });
      assert.equal(tail.data[0].event_type, 'PAYMENT_DISPUTED');
      store.receivePage(tail, store.cursor());
      assert.equal(store.get(no).job_state, 'HELD');
      // Reread both events without the display field from the old installation.
      const replay = await f.client.listEvents({ cursor: start.page.next_cursor });
      assert.equal(first.data[0].future_display.text, '展示字段');
      store.receivePage(replay, store.cursor());
      assert.equal(store.get(done.merchant_order_no).job_state, 'DONE');
      assert.equal(store.events().length, 2);
      assert.equal(store.get(no).snapshot.payment_status, 'DISPUTED');
    } finally { store.close(); }
  });

  it('pins event page boundaries and persists cursor with events even without a webhook URL', async t => {
    const f = await fixture(t);
    const { client, database } = f;
    const store = new DemoStore(':memory:', origin, config.siteId);
    t.after(() => store.close());
    const start = await client.listEvents({ start: 'now' });
    store.receivePage(start, null);
    const saved = store.cursor();
    async function add(n) {
      const name = 'sync-' + n;
      store.prepare({ merchant_order_no: name, amount_cents: 1200 });
      const order = await create(client, name);
      return settle(f, order, n * 1000).operationId;
    }
    const one = await add(1), two = await add(2);
    const first = await client.listEvents({ cursor: saved, limit: 1 });
    assert.equal(first.page.has_more, true);
    assert.equal(first.data[0].financial_operation_id, one);
    const three = await add(3);
    const last = await client.listEvents({ cursor: first.page.next_cursor });
    assert.equal(last.page.has_more, false);
    assert.deepEqual(last.data.map(e => e.financial_operation_id), [two]);
    assert.throws(() => store.receivePage({ data: [...first.data, { ...last.data[0], requested_amount_cents: 1 }], page: last.page }, saved));
    assert.equal(store.cursor(), saved);
    assert.deepEqual(store.events(), []);
    store.receivePage(first, saved);
    store.receivePage(last, store.cursor());
    assert.throws(() => store.receivePage(first, saved));
    const next = await client.listEvents({ cursor: store.cursor() });
    assert.deepEqual(next.data.map(e => e.financial_operation_id), [three]);
    store.receivePage(next, store.cursor());
    assert.equal(store.events().length, 3);
    assert.equal(new WebhookStore(database).counts().pending, 0);
    await assert.rejects(client.listEvents({ order_id: next.data[0].order_id, cursor: saved }), statusIs(400));
    const page = await client.listEvents({ cursor: store.cursor() });
    assert.deepEqual(page.data, []);
    assert.ok(page.page.next_cursor);
    assert.equal(database.integrityCheck().ok, true);
  });

  it('keeps UTF-8 metadata intact when the event page hits the byte limit before its item limit', async t => {
    const f = await fixture(t);
    const metadata = Object.fromEntries(['a', 'b', 'c', 'd'].map(key => [key, '🍵'.repeat(250)]));
    metadata.extra = '';
    metadata.extra = 'x'.repeat(4096 - Buffer.byteLength(JSON.stringify(metadata)));
    const one = await create(f.client, 'max-metadata', { metadata });
    assert.deepEqual(one.metadata, metadata);
    await assert.rejects(create(f.client, 'excess', { metadata: { ...metadata, extra: metadata.extra + 'x' } }), statusIs(422));
    await assert.rejects(create(f.client, 'excess-keys', {
      metadata: Object.fromEntries(Array.from({ length: 21 }, (_, i) => ['id' + i, ''])),
    }), statusIs(422));
    const operations = [settle(f, one).operationId];
    for (let i = 1; i < 60; i++) {
      const id = 'snapshot-' + i;
      const { order } = f.orders.create({ merchant_order_no: id, idempotency_key: id,
        amount_cents: 8000 + i * 100, product_name: '大页', metadata });
      operations.push(settle(f, { order_id: order.orderId, payable_amount_cents: order.payableAmountCents,
        created_at_ms: order.createdAt }).operationId);
    }
    const first = await f.client.listEvents({ limit: 100 });
    assert.equal(first.page.has_more, true);
    assert.ok(first.data.length < 60 && first.data.length > 0);
    assert.ok(Buffer.byteLength(JSON.stringify(first)) <= 256 * 1024);
    const second = await f.client.listEvents({ limit: 100, cursor: first.page.next_cursor });
    assert.equal(second.page.has_more, false);
    const all = [...first.data, ...second.data];
    assert.deepEqual(all.map(event => event.financial_operation_id), operations);
    for (const event of all) assert.deepEqual(event.metadata, metadata);
  });

  it('detects a missing merchant feed entry even when the original payment has no delivery target', async t => {
    const f = await fixture(t);
    const one = await create(f.client, 'feed-integrity');
    settle(f, one);
    assert.equal(f.database.integrityCheck().ok, true);
    f.database.write(db => {
      const trigger = db.prepare("SELECT sql FROM sqlite_schema WHERE name='native_event_no_delete'").get().sql;
      db.exec("DROP TRIGGER native_event_no_delete");
      db.prepare("DELETE FROM native_event_log WHERE order_id=?").run(one.order_id);
      db.exec(trigger);
    });
    const check = f.database.integrityCheck();
    assert.equal(check.schema, 'ok');
    assert.equal(check.foreignKeyViolations, 0);
    assert.ok(check.domainViolations > 0);
    assert.equal(check.ok, false);
  });

  it('invalidates cursors even when the restored backup predates the first API key', async t => {
    const f = await fixture(t, origin, null);
    const { masterKey, databasePath } = f.config;
    assert.equal(f.database.read(db => db.prepare('SELECT 1 FROM api_client_keys LIMIT 1').get()), undefined);
    const backup = await createOperationalBackup({ dataDirectory: dirname(databasePath) });
    f.sites.rotateSecret('default', 'api_secret', f.sites.get('default').revision, audit);
    const cursor = f.database.read(db => nativeEvents(db, 'default', masterKey, { start: 'now', limit: 10 })).page.next_cursor;
    const dataDirectory = join(f.directory, 'recovered');
    mkdirSync(dataDirectory);
    restoreOperationalBackup({ dataDirectory, backupDirectory: dirname(databasePath),
      backupName: backup.name, expectedSha256: backup.sha256, confirmReplaceCurrentDatabase: true, masterKey });
    const restored = await AppDatabase.open(join(dataDirectory, 'perpay.sqlite3'), { masterKey });
    try {
      assert.throws(() => restored.read(db => nativeEvents(db, 'default', masterKey, { cursor, limit: 10 })),
        error => error.expired === true);
    } finally { restored.close(); }
  });

  it('invalidates old merchant cursors and admin tokens after a CLI restore without browser sessions', async t => {
    const f = await fixture(t);
    const cursor = (await f.client.listEvents({ start: 'now' })).page.next_cursor;
    const tokens = new AdminTokens(f.database);
    const active = tokens.create({ name: '恢复演练', scopes: ['read'], expires_at: Date.now() + 3600_000 }, audit);
    const authorization = 'Bearer ' + active.token;
    const ipHash = '8'.repeat(64);
    assert.ok(tokens.authenticate(authorization, ipHash));
    const backup = await createOperationalBackup({ dataDirectory: dirname(f.config.databasePath) });
    const restoredDir = join(f.directory, 'recovered');
    mkdirSync(restoredDir);
    const masterKey = f.config.masterKey;
    restoreOperationalBackup({ dataDirectory: restoredDir, backupDirectory: dirname(f.config.databasePath),
      backupName: backup.name, expectedSha256: backup.sha256, confirmReplaceCurrentDatabase: true, masterKey });
    const restored = await AppDatabase.open(join(restoredDir, 'perpay.sqlite3'), { masterKey });
    try {
      const restoredTokens = new AdminTokens(restored);
      assert.equal(restoredTokens.authenticate(authorization, ipHash), null);
      assert.ok(restoredTokens.list().find(item => item.token_id === active.record.token_id).revoked_at);
      assert.ok(tokens.authenticate(authorization, ipHash));
      assert.throws(() => restored.read(db => nativeEvents(db, 'default', masterKey, { cursor, limit: 10 })),
        error => error.expired === true);
      assert.deepEqual(restored.read(db => nativeEvents(db, 'default', masterKey, { start: 'now', limit: 10 })).data, []);
    } finally { restored.close(); }
  });

  it('rechecks a previous API key when its grace expires between authentication and admission', async t => {
    const f = await fixture(t);
    const path = '/api/v2/system/status';
    const rotation = f.sites.rotateSecret('default', 'api_secret', f.sites.get('default').revision, audit, Date.now(), 60);
    const end = rotation.site.apiPreviousExpiresAt;
    const seen = Promise.withResolvers();
    let now = end - 1;
    const lookup = f.sites.credential.bind(f.sites);
    t.mock.method(f.sites, 'credential', (...args) => {
      const result = lookup(...args);
      seen.resolve(Boolean(result));
      return result;
    });
    const app = createApp({ ...f, startedAt: new Date(), apiClock: () => now });
    const nonce = randomUUID();
    const read = key => app.request(path, { headers: signRequest(key, 'GET', path, Buffer.alloc(0), now, nonce) });
    const old = read(config);
    assert.equal(await seen.promise, true);
    now = end;
    assert.equal((await old).status, 401);
    assert.equal((await read({ ...config, keyId: rotation.keyId, secret: rotation.secret })).status, 200);
  });

  it('keeps the nonce scope stable through grace, revocation and expiration', async t => {
    const { app, client, sites } = await fixture(t);
    const path = '/api/v2/system/status';
    const nonce = randomUUID();
    const request = credentials => app.request(path, { headers: signRequest(credentials, 'GET', path, Buffer.alloc(0), Date.now(), nonce) });
    assert.equal((await request(config)).status, 200);
    const rotate = (time, seconds) => sites.rotateSecret('default', 'api_secret', sites.get('default').revision, audit, time, seconds);
    const issued = rotate(Date.now(), 60);
    const fresh = { ...config, keyId: issued.keyId, secret: issued.secret };
    assert.equal((await request(fresh)).status, 409);
    assert.equal((await client.status()).site_id, config.siteId);
    sites.revokePrevious('default', 'api_secret', issued.site.revision, audit);
    await assert.rejects(client.status(), statusIs(401));
    const next = rotate(Date.now(), 60);
    const end = next.site.apiPreviousExpiresAt;
    assert.ok(sites.credential('default', issued.keyId, end - 1));
    assert.equal(sites.credential('default', issued.keyId, end), null);
  });
});

function settle(f, order, offset = 0) {
  const ledger = new LedgerStore(f.database);
  const reconciliation = new ReconciliationStore(f.database);
  const at = order.created_at_ms + 2500 + offset;
  const time = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
  const entry = recordLedgerEntry(ledger, { start: time(at - 60000), end: time(at + 60000) },
    randomUUID(), order.payable_amount_cents, at - 1000, at - 10, 'CREDIT', f.settings.instanceSnapshot().activeProviderAccountKey);
  const operationId = randomUUID();
  const result = reconciliation.settleManually({ financialOperationId: operationId, orderId: order.order_id, ledgerEntryId: entry.ledgerEntryId, actorId: 'admin', now: at });
  return { entry, result, operationId, reconciliation, at };
}
