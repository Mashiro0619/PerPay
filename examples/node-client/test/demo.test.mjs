// SPDX-License-Identifier: MIT
// Synthetic keys and orders below are test vectors, never live credentials.
import assert from 'node:assert/strict';
import { createHmac, createHash, randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { DemoError, PerPayClient, checkKey, orderSnapshot, perpayOrigin, responseBytes, signRequest, verifyWebhook } from '../perpay.mjs';
import { DemoStore } from '../store.mjs';
import { createDemoServer, openDemoStore, orderPayload, readConfig } from '../server.mjs';
import { beforeNextTransaction, listenForFetch } from './http-server.mjs';

const secret = 'pp_wh_' + Buffer.alloc(32, 0x51).toString('base64url');
const operationId = randomUUID();
const origin = 'http://127.0.0.1:6190';
const orderId = '11111111-1111-4111-8111-111111111111';
const keyId = '22222222-2222-4222-8222-222222222222';
const no = 'DEMO-test-001';
const input = { merchant_order_no: no, amount: '0.01', product_name: '示例商品', note: '', confirm_real_payment: true };
const config = { siteId: 'default', clientId: 'default', keyId, url: origin, secret: 'pp_api_' + Buffer.alloc(32, 0x53).toString('base64url'), port: 6196, database: ':memory:', notifyUrl: 'https://shop.example.com/webhooks/perpay', webhookSecret: secret };
const payload = () => orderPayload(input, config);
const snapshot = (version = 1, status = 'UNPAID') => ({ site_id: 'default', payment_channel: 'alipay', order_version: version, confirmed_by_operation_id: status === 'CONFIRMED' ? operationId : null, order_id: orderId, merchant_order_no: no, requested_amount_cents: 1, payable_amount_cents: 2, received_amount_cents: status === 'UNPAID' ? null : 2, currency: 'CNY', payment_status: status, refund_status: 'NONE', version });
function webhook({ eventId = randomUUID(), deliveryId = randomUUID(), version = 2, status = 'CONFIRMED', timestamp = Math.floor(Date.now() / 1000), extra = {} } = {}) {
  const data = snapshot(version, status);
  const event = { schema: 'perpay:event:v2', occurred_at_ms: Date.now(), financial_operation_id: status === 'DISPUTED' ? randomUUID() : operationId,
    ...(status === 'DISPUTED' ? { reverses_operation_id: operationId, reason: 'MATCH_REVERSED' } : {}), event_id: eventId, event_type: status === 'DISPUTED' ? 'PAYMENT_DISPUTED' : 'PAYMENT_CONFIRMED', ...data, order_version: version, ...extra };
  const bytes = Buffer.from(JSON.stringify(event));
  const digest = createHash('sha256').update(bytes).digest('hex');
  const signature = 'v2=' + createHmac('sha256', secret).update(['perpay:webhook:v2', config.siteId, timestamp, deliveryId, eventId, 1, digest].join('\n')).digest('hex');
  const headers = new Headers({ 'content-type': 'application/json', 'x-perpay-webhook-site-id': config.siteId, 'x-perpay-webhook-timestamp': String(timestamp), 'x-perpay-webhook-delivery-id': deliveryId, 'x-perpay-webhook-event-id': eventId, 'x-perpay-webhook-attempt': '1', 'x-perpay-webhook-signature': signature });
  return { bytes, headers, event };
}
async function serverFixture(t, overrides = {}) {
  const store = new DemoStore(':memory:', origin, config.clientId);
  const client = overrides.client ?? { createOrder: async () => { throw new DemoError(502, 'synthetic network failure'); } };
  const app = createDemoServer({ config: { ...config, ...overrides }, store, client });
  const base = await listenForFetch(app.server);
  t.after(async () => { await new Promise(resolveClose => app.server.close(resolveClose)); store.close(); });
  const state = await fetch(base + '/demo/state').then(response => response.json());
  return { ...app, base, csrf: state.csrf, headers: { origin: base, 'content-type': 'application/json', 'x-demo-csrf': state.csrf } };
}

describe('standalone PerPay caller demo', () => {
  it('signs exact UTF-8 bytes with second timestamps and fresh nonces', () => {
    const body = Buffer.from(JSON.stringify(payload()));
    const first = signRequest(config, 'POST', '/api/v2/orders', body, 2000000000123);
    const second = signRequest(config, 'POST', '/api/v2/orders', body, 2000000000123);
    const text = ['perpay:api:v2', 'default', keyId, '2000000000', first['x-perpay-nonce'], 'POST', '/api/v2/orders', createHash('sha256').update(body).digest('hex')].join('\n');
    assert.equal(first['x-perpay-signature'], 'v2=' + createHmac('sha256', config.secret).update(text).digest('hex'));
    assert.notEqual(first['x-perpay-nonce'], second['x-perpay-nonce']);
    assert.equal(Buffer.from(first['x-perpay-nonce'], 'base64url').length, 24);
  });
  it('requires an explicit website and includes it in signature material', () => {
    assert.throws(() => new PerPayClient({ ...config, clientId: undefined }), /PERPAY_CLIENT_ID/);
    const first = signRequest({ ...config, clientId: 'site_first' }, 'GET', '/api/v2/orders/test', Buffer.alloc(0), 2000000000123, 'fixed_nonce_123456');
    const second = signRequest({ ...config, clientId: 'site_second' }, 'GET', '/api/v2/orders/test', Buffer.alloc(0), 2000000000123, 'fixed_nonce_123456');
    assert.equal(first['x-perpay-client-id'], 'site_first');
    assert.notEqual(first['x-perpay-signature'], second['x-perpay-signature']);
  });
  it('rejects placeholder keys, unsafe URLs and arbitrary request targets', () => {
    assert.throws(() => checkKey('replace-me', 'API'));
    for (const url of ['http://remote.example', 'https://user:pass@example.com', 'https://example.com/admin', 'https://example.com/?x=1']) assert.throws(() => perpayOrigin(url));
    assert.equal(perpayOrigin(origin), origin);
    assert.throws(() => signRequest(config, 'GET', 'https://evil.example', Buffer.alloc(0)));
  });
  it('requires explicit real-order confirmation and parses decimal amounts without floats', () => {
    assert.throws(() => orderPayload({ ...input, confirm_real_payment: false }, config));
    assert.equal(orderPayload({ ...input, amount: '0.29' }, config).amount_cents, 29);
    for (const amount of ['0', '1e2', '1.001', '100.01', '-1']) assert.throws(() => orderPayload({ ...input, amount }, config));
  });
  it('requires callbacks by default rather than silently switching to manual queries', () => {
    const env = { PERPAY_CLIENT_ID: config.clientId, PERPAY_SITE_ID: config.siteId, PERPAY_API_KEY_ID: keyId, PERPAY_URL: origin, PERPAY_API_SECRET: config.secret };
    for (const incomplete of [env, { ...env, DEMO_NOTIFY_URL: config.notifyUrl }, { ...env, PERPAY_WEBHOOK_SECRET: secret }]) {
      assert.throws(() => readConfig(incomplete), /DEMO_NOTIFY_URL|PERPAY_WEBHOOK_SECRET/);
    }
    const configured = readConfig({ ...env, DEMO_NOTIFY_URL: config.notifyUrl, PERPAY_WEBHOOK_SECRET: secret });
    assert.equal(configured.notifyUrl, config.notifyUrl); assert.deepEqual(configured.webhookSecret, secret);
    assert.equal(orderPayload(input, configured).notify_url, config.notifyUrl);
    for (const notifyUrl of ['http://127.0.0.1/webhooks/perpay', 'https://shop.example.com:8443/webhooks/perpay', 'https://user:secret@shop.example.com/webhooks/perpay', 'https://shop.example.com/webhooks/perpay#fragment']) {
      assert.throws(() => readConfig({ ...env, DEMO_NOTIFY_URL: notifyUrl, PERPAY_WEBHOOK_SECRET: secret }));
    }
    const prefixed = 'https://shop.example.com/payments/notify?source=demo';
    assert.equal(readConfig({ ...env, DEMO_NOTIFY_URL: prefixed, PERPAY_WEBHOOK_SECRET: secret }).notifyUrl, prefixed);
  });
  it('defaults to the server localhost origin and still accepts an explicit loopback IP', () => {
    const env = { PERPAY_CLIENT_ID: config.clientId, PERPAY_SITE_ID: config.siteId, PERPAY_API_KEY_ID: keyId, PERPAY_API_SECRET: config.secret, DEMO_NOTIFY_URL: config.notifyUrl, PERPAY_WEBHOOK_SECRET: secret };
    const configured = readConfig(env);
    assert.equal(configured.url, 'http://localhost:6190');
    assert.equal(readConfig({ ...env, PERPAY_URL: origin }).url, origin);
    const current = snapshot();
    const checkoutUrl = 'http://localhost:6190/checkout/pct1_' + 'a'.repeat(43);
    const order = { ...current, payment: { status: current.payment_status }, refund: { status: current.refund_status }, checkout: { checkout_url: checkoutUrl, status: 'OPEN' } };
    assert.equal(orderSnapshot(order, configured.url, config.siteId).checkout_url, checkoutUrl);
  });
  it('keeps the original bytes across reused fragments and enforces the actual response length', async () => {
    const body = async function* () {
      const byte = new Uint8Array(1);
      for (const value of [0, 255, 193, 19]) {
        byte[0] = value;
        yield byte;
      }
    };
    for (const length of ['1', '4', '9000000']) {
      const headers = new Headers({ 'content-length': length });
      assert.deepEqual(await responseBytes({ headers, body: body() }, 4), Buffer.from([0, 255, 193, 19]));
      await assert.rejects(responseBytes({ headers, body: body() }, 3), { status: 502, message: 'PerPay 响应过大。' });
    }
  });
  it('disables redirects and signs exactly the body passed to fetch', async () => {
    let observed;
    const client = new PerPayClient({ ...config, fetchImpl: async (url, options) => { observed = { url, options }; return Response.json({ data: { site_id: config.siteId, ok: true } }); } });
    await client.createOrder(payload());
    assert.equal(observed.url, origin + '/api/v2/orders');
    assert.equal(observed.options.redirect, 'error');
    assert.equal(observed.options.body.toString(), JSON.stringify(payload()));
    assert.equal(observed.options.headers['x-perpay-client-id'], 'default');
  });
  it('requires a site identity, a matching API key ID and the two distinct key purposes', () => {
    const env = { PERPAY_CLIENT_ID: config.clientId, PERPAY_SITE_ID: config.siteId, PERPAY_API_KEY_ID: keyId,
      PERPAY_URL: origin, PERPAY_API_SECRET: config.secret, DEMO_NOTIFY_URL: config.notifyUrl, PERPAY_WEBHOOK_SECRET: secret };
    for (const field of ['PERPAY_SITE_ID', 'PERPAY_API_KEY_ID', 'PERPAY_API_SECRET', 'PERPAY_WEBHOOK_SECRET']) {
      assert.throws(() => readConfig({ ...env, [field]: '' }), new RegExp(field));
    }
    assert.throws(() => readConfig({ ...env, PERPAY_API_SECRET: secret }), /PERPAY_API_SECRET/);
    assert.throws(() => readConfig({ ...env, PERPAY_WEBHOOK_SECRET: config.secret }), /PERPAY_WEBHOOK_SECRET/);
  });
  it('rejects other sites and clock skew without applying an event', async t => {
    const { base, store } = await serverFixture(t);
    store.prepare(payload());
    const signed = webhook();
    const bad = new Headers(signed.headers);
    bad.set('x-perpay-webhook-site-id', 'another-site');
    const unknown = await fetch(base + '/webhooks/perpay', { method: 'POST', headers: bad, body: signed.bytes });
    assert.equal(unknown.status, 401);
    assert.equal(store.events().length, 0);
    assert.equal(store.get(no).snapshot, null);
    const old = webhook({ timestamp: Math.floor(Date.now() / 1000) - 301 });
    const skewed = await fetch(base + '/webhooks/perpay', { method: 'POST', headers: old.headers, body: old.bytes });
    assert.equal(skewed.status, 503);
    assert.equal(store.events().length, 0);
    const accepted = await fetch(base + '/webhooks/perpay', { method: 'POST', headers: signed.headers, body: signed.bytes });
    assert.equal(accepted.status, 200);
    assert.equal(store.events().length, 1);
    assert.equal(store.get(no).snapshot.payment_status, 'CONFIRMED');
  });
  it('keeps network exceptions and key material out of public errors', async () => {
    const client = new PerPayClient({ ...config, fetchImpl: async () => { throw new Error(config.secret); } });
    await assert.rejects(client.createOrder(payload()), error => error instanceof DemoError && !error.message.includes(config.secret));
  });
  it('persists immutable parameters before retries and rejects changes to the same business number', () => {
    const store = new DemoStore(':memory:', origin, config.clientId);
    try { store.prepare(payload()); assert.deepEqual(store.prepare(payload()).request, payload()); assert.throws(() => store.prepare({ ...payload(), amount_cents: 99 })); assert.equal(store.list().length, 1); }
    finally { store.close(); }
  });
  it('keeps the latest 30 orders in creation order when old orders change', t => {
    const store = new DemoStore(':memory:', origin, config.clientId);
    t.after(() => store.close());
    let tick = Date.now();
    t.mock.method(Date, 'now', () => ++tick);
    const numbers = Array.from({ length: 32 }, (_, i) => 'DEMO-' + i);
    for (const merchant_order_no of numbers) {
      store.prepare(orderPayload({ ...input, merchant_order_no }, config));
    }
    store.failure(numbers[0], '需要重新查单');
    store.apply({ ...snapshot(2, 'CONFIRMED'), merchant_order_no: numbers[2] }, 'api');
    const rows = store.list();
    assert.deepEqual(rows.map(row => row.merchant_order_no), numbers.slice(2).reverse());
    assert.deepEqual(rows.at(-1).snapshot, store.get(numbers[2]).snapshot);
    assert.equal(rows.at(-1).needs_review, false);
    assert.equal(rows[0].snapshot, null);
  });

  it('accepts signed raw bytes but rejects tampering, stale seconds and header/body ID mismatch', () => {
    const signed = webhook(); assert.equal(verifyWebhook(signed.headers, signed.bytes, secret, config.siteId).event.event_id, signed.event.event_id);
    assert.throws(() => verifyWebhook(signed.headers, Buffer.concat([signed.bytes, Buffer.from(' ')]), secret, config.siteId));
    const seconds = webhook({ timestamp: Date.now() }); assert.throws(() => verifyWebhook(seconds.headers, seconds.bytes, secret, config.siteId));
    const old = webhook({ timestamp: Math.floor(Date.now() / 1000) - 301 }); assert.throws(() => verifyWebhook(old.headers, old.bytes, secret, config.siteId));
    const mismatch = webhook({ extra: { event_id: randomUUID() } }); assert.throws(() => verifyWebhook(mismatch.headers, mismatch.bytes, secret, config.siteId));
  });
  it('distinguishes future facts from contradictions in a known payment event', () => {
    for (const extra of [
      { payment_status: 'UNPAID' }, { payment_status: null }, { merchant_order_no: undefined },
      { received_amount_cents: 10_000_000_000 }, { event_type: 'PAYMENT_DISPUTED' },
    ]) {
      const signed = webhook({ extra });
      assert.throws(() => verifyWebhook(signed.headers, signed.bytes, secret, config.siteId), { status: 422 });
    }
    for (const extra of [{ payment_status: 'FUTURE_STATUS' }, { event_type: 'FUTURE_EVENT' }]) {
      const signed = webhook({ extra });
      const receipt = verifyWebhook(signed.headers, signed.bytes, secret, config.siteId);
      assert.equal(receipt.needsReview, true);
      assert.equal(receipt.snapshot, null);
    }
  });
  it('keeps unknown payment changes isolated when the last page would release a confirmation', () => {
    for (const split of [false, true]) {
      const store = new DemoStore(':memory:', origin, config.siteId);
      try {
        const other = webhook({ extra: { merchant_order_no: 'other', order_id: randomUUID() } }).event;
        for (const id of [no, 'other']) store.prepare({ ...payload(), merchant_order_no: id });
        const paid = webhook({ extra: { display_hint: 'extra' } }).event;
        const unknown = webhook({ version: 3, extra: split ? { payment_status: 'REVIEWING' } : { event_type: 'FUTURE_PAYMENT' } }).event;
        const state = id => store.db.prepare('SELECT state FROM fulfillment_jobs WHERE merchant_order_no=?').get(id).state;
        if (split) store.receivePage({ data: [paid], page: { has_more: true, next_cursor: 'mid' } }, null);
        const page = { data: [...(split ? [] : [paid]), unknown, other], page: { has_more: false, next_cursor: 'end' } };
        assert.equal(store.receivePage(page, split ? 'mid' : null).review, 1);
        assert.equal(store.cursor(), 'end');
        assert.equal(state(no), 'HELD');
        assert.equal(state('other'), 'PENDING');
        assert.equal(store.events().find(e => e.event_id === unknown.event_id).disposition, 'needs_review');
        assert.match(store.get(no).last_error, /查单/);
        assert.equal(store.apply(snapshot(2, 'CONFIRMED'), 'api'), 'ignored_older_version');
        assert.equal(state(no), 'HELD');
        store.apply(snapshot(4, 'CONFIRMED'), 'api');
        assert.equal(state(no), 'PENDING');
        assert.equal(store.get(no).last_error, null);
      } finally { store.close(); }
    }
  });
  it('keeps an early unknown payment on file through restart, retries and delayed confirmations', t => {
    const directory = mkdtempSync(join(tmpdir(), 'perpay-review-'));
    const open = () => new DemoStore(join(directory, 'orders.sqlite'), origin, config.siteId);
    let store = open();
    t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
    const receive = signed => store.receive(verifyWebhook(signed.headers, signed.bytes, secret, config.siteId));
    const state = () => store.db.prepare('SELECT state FROM fulfillment_jobs').get()?.state;
    store.prepare(payload());
    const pending = webhook({ version: 4, extra: { payment_status: 'UNDER_REVIEW' } });
    assert.equal(receive(pending), 'needs_review');
    store.close();
    store = open();
    assert.equal(receive(pending), 'duplicate');
    assert.equal(receive(webhook()), 'ignored_older_version');
    assert.equal(state(), undefined);
    assert.equal(store.list()[0].needs_review, true);
    assert.equal(receive(webhook({ version: 5 })), 'needs_review');
    assert.equal(store.apply(snapshot(4, 'CONFIRMED'), 'api'), 'ignored_older_version');
    assert.equal(state(), undefined);
    store.apply(snapshot(5, 'CONFIRMED'), 'api');
    assert.equal(state(), 'PENDING');
    assert.equal(receive(pending), 'duplicate');
    assert.equal(receive(webhook({ version: 4, extra: { event_type: 'FUTURE_EVENT' } })), 'ignored_older_version');
    assert.equal(state(), 'PENDING');
    store.db.exec("UPDATE fulfillment_jobs SET state='DONE'");
    assert.equal(receive(webhook({ version: 6, extra: { event_type: 'FUTURE_EVENT' } })), 'needs_review');
    store.apply(snapshot(6, 'CONFIRMED'), 'api');
    assert.equal(state(), 'DONE');
  });
  it('cannot release the first confirmation during a review between two pages', () => {
    const store = new DemoStore(':memory:', origin, config.siteId);
    try {
      store.prepare(payload());
      const state = () => store.db.prepare('SELECT state FROM fulfillment_jobs').get()?.state;
      const pending = webhook({ extra: { event_type: 'FUTURE_EVENT' } }).event;
      store.receivePage({ data: [pending], page: { next_cursor: 'mid', has_more: true } }, null);
      store.apply(snapshot(3, 'CONFIRMED'), 'api');
      assert.equal(state(), 'SYNCING');
      const dispute = webhook({ version: 4, status: 'DISPUTED' }).event;
      store.receivePage({ data: [dispute], page: { next_cursor: 'end', has_more: false } }, 'mid');
      assert.equal(state(), 'HELD');
    } finally { store.close(); }
  });
  it('keeps a recovery hold when a review is followed by the original confirmation', () => {
    const store = new DemoStore(':memory:', origin, config.siteId);
    try {
      store.prepare(payload());
      const empty = next_cursor => ({ data: [], page: { next_cursor, has_more: false } });
      store.apply(snapshot(2, 'CONFIRMED'), 'api');
      store.receivePage(empty('old'), null);
      const unknown = webhook({ version: 3, extra: { payment_status: 'REVIEWING' } });
      store.receive(verifyWebhook(unknown.headers, unknown.bytes, secret, config.siteId));
      store.expireCursor('old');
      store.receivePage(empty('history'), null, 'anchor');
      store.receivePage(empty('new'), 'anchor');
      store.apply(snapshot(4, 'CONFIRMED'), 'api');
      assert.equal(store.db.prepare('SELECT state FROM fulfillment_jobs').get().state, 'HELD');
      assert.match(store.get(no).last_error, /恢复后/);
    } finally { store.close(); }
  });
  it('does not clear an unknown status through an earlier lookup, a retry, or a failed refresh', async t => {
    const waiting = Promise.withResolvers();
    const started = Promise.withResolvers();
    const current = snapshot(3, 'CONFIRMED');
    const replies = [waiting.promise, { ...current, payment_status: 'UNDER_REVIEW' }, snapshot(4), current];
    const { store, base, headers } = await serverFixture(t, { client: {
      getOrder() { started.resolve(); return replies.shift(); }, createOrder: async () => current,
    } });
    const query = (action = 'refresh') => fetch(base + '/demo/orders/' + no + '/' + action, { method: 'POST', headers, body: '{}' });
    const state = () => store.db.prepare('SELECT state FROM fulfillment_jobs').get().state;
    store.prepare(payload());
    store.apply(snapshot(2, 'CONFIRMED'), 'api');
    const late = query();
    await started.promise;
    const signed = webhook({ version: 3, extra: { event_type: 'FUTURE_EVENT' } });
    const notify = () => fetch(base + '/webhooks/perpay', { method: 'POST', headers: signed.headers, body: signed.bytes });
    assert.deepEqual(await (await notify()).json(), { ack: true });
    waiting.resolve(current);
    assert.equal((await (await late).json()).disposition, 'needs_review');
    assert.equal((await (await query('retry')).json()).disposition, 'needs_review');
    assert.equal((await (await query()).json()).disposition, 'needs_review');
    assert.equal((await query()).status, 409);
    assert.equal(state(), 'HELD');
    assert.equal((await query()).status, 200);
    assert.equal((await notify()).status, 200);
    assert.equal(state(), 'PENDING');
  });
  it('requires a fresh lookup when a review starts just before the write transaction', async t => {
    const { store, base, headers } = await serverFixture(t, { client: { getOrder: async () => snapshot(4, 'CONFIRMED') } });
    store.prepare(payload());
    store.apply(snapshot(2, 'CONFIRMED'), 'api');
    const signed = webhook({ version: 3, extra: { event_type: 'FUTURE_EVENT' } });
    beforeNextTransaction(store, () => store.receive(verifyWebhook(signed.headers, signed.bytes, secret, config.siteId)));
    const lookup = () => fetch(base + '/demo/orders/' + no + '/refresh', { method: 'POST', headers, body: '{}' });
    assert.equal((await (await lookup()).json()).disposition, 'needs_review');
    assert.equal(store.get(no).job_state, 'HELD');
    assert.equal(store.get(no).review_version, 3);
    assert.equal((await (await lookup()).json()).disposition, 'updated');
    assert.equal(store.get(no).job_state, 'PENDING');
  });
  it('pauses only the affected order on a contradictory lookup, signed callback or event page', () => {
    for (const source of ['api', 'webhook', 'sync', 'price']) {
      const store = new DemoStore(':memory:', origin, config.siteId);
      try {
        store.prepare(payload());
        store.prepare({ ...payload(), merchant_order_no: 'other' });
        const confirmed = snapshot(2, 'CONFIRMED');
        store.apply(confirmed, 'api');
        const wrong = webhook({ extra: { received_amount_cents: 1 } });
        const other = webhook({ extra: { merchant_order_no: 'other', order_id: randomUUID() } }).event;
        const receipt = verifyWebhook(wrong.headers, wrong.bytes, secret, config.siteId);
        const run = () => source === 'price' ? store.apply({ ...confirmed, requested_amount_cents: 2 }, 'api')
          : source === 'api' ? store.apply(receipt.snapshot, 'api')
          : source === 'webhook' ? store.receive(receipt)
          : store.receivePage({ data: [other, wrong.event], page: { has_more: false, next_cursor: 'end' } }, null);
        assert.throws(run, { status: 409 });
        assert.equal(store.get(no).snapshot.received_amount_cents, 2);
        assert.equal(store.get(no).job_state, 'HELD');
        assert.equal(store.get(no).review_version, 2);
        assert.equal(store.get('other').snapshot, null);
        assert.equal(store.events().length, 0);
        assert.equal(store.cursor(), null);
        assert.equal(store.apply(snapshot(), 'api'), 'ignored_older_version');
        assert.equal(store.get(no).job_state, 'HELD');
        assert.equal(store.apply(confirmed, 'api'), 'same_version');
        assert.equal(store.get(no).job_state, 'PENDING');
      } finally { store.close(); }
    }
  });
  it('holds unfamiliar settlement or refund states across upgrades and accepts added display fields', () => {
    for (const extra of [{ refund_status: 'UNDER_REVIEW' }, { payment_basis: 'FUTURE_BASIS' }]) {
      const store = new DemoStore(':memory:', origin, config.siteId);
      try {
        store.prepare(payload());
        store.prepare({ ...payload(), merchant_order_no: 'other' });
        const paid = webhook().event;
        const change = webhook({ version: 3, extra }).event;
        const other = webhook({ extra: { merchant_order_no: 'other', order_id: randomUUID() } }).event;
        const page = (data, next_cursor) => ({ data, page: { has_more: false, next_cursor } });
        store.receivePage(page([paid], 'first'), null);
        const result = store.receivePage(page([{ ...paid, display_label: 'paid' }, change, other], 'end'), 'first');
        assert.equal(result.review, 1);
        assert.equal(store.cursor(), 'end');
        assert.equal(store.get(no).job_state, 'HELD');
        assert.equal(store.get('other').job_state, 'PENDING');
        assert.equal(store.events().length, 3);
        store.apply(snapshot(3, 'CONFIRMED'), 'api');
        assert.equal(store.get(no).job_state, 'PENDING');
      } finally { store.close(); }
    }
  });
  it('requires a new lookup after a future payment basis or refund status is returned', async t => {
    const current = snapshot(3, 'CONFIRMED');
    const replies = [{ ...current, refund_status: 'NEW_REFUND' }, { ...current, payment_basis: 'NEW_BASIS' }, current];
    const { store, base, headers } = await serverFixture(t, { client: { getOrder: async () => replies.shift() } });
    const refresh = () => fetch(base + '/demo/orders/' + no + '/refresh', { method: 'POST', headers, body: '{}' });
    store.prepare(payload());
    store.apply(snapshot(2, 'CONFIRMED'), 'api');
    for (let i = 0; i < 2; i++) {
      assert.equal((await (await refresh()).json()).disposition, 'needs_review');
      assert.equal(store.get(no).job_state, 'HELD');
    }
    assert.equal((await refresh()).status, 200);
    assert.equal(store.get(no).job_state, 'PENDING');
  });
  it('checks payment basis on replay without invalidating historical receipts or display additions', () => {
    const store = new DemoStore(':memory:', origin, config.siteId);
    try {
      store.prepare(payload());
      const eventId = randomUUID();
      const send = extra => {
        const signed = webhook({ eventId, extra });
        return store.receive(verifyWebhook(signed.headers, signed.bytes, secret, config.siteId));
      };
      assert.equal(send({ payment_basis: 'MANUAL' }), 'updated');
      assert.equal(send({ payment_basis: 'MANUAL', display_hint: 'new' }), 'duplicate');
      assert.equal(store.get(no).job_state, 'PENDING');
      for (const basis of ['FUTURE_BASIS', 'INFERRED']) {
        assert.throws(() => send({ payment_basis: basis }), { status: 409 });
        assert.equal(store.get(no).job_state, 'HELD');
        assert.throws(() => store.apply({ ...snapshot(2, 'CONFIRMED'), payment_basis: 'INFERRED' }, 'api'), { status: 409 });
        assert.equal(store.get(no).job_state, 'HELD');
        store.apply({ ...snapshot(2, 'CONFIRMED'), payment_basis: 'MANUAL' }, 'api');
        assert.equal(store.get(no).job_state, 'PENDING');
      }
      assert.equal(store.events().length, 1);
    } finally { store.close(); }
  });
  it('rejects incompatible pages before a cursor can be persisted', async () => {
    const list = (body) => new PerPayClient({ ...config, fetchImpl: async () => Response.json(body) });
    for (const page of [
      { has_more: true, next_cursor: 'loop' }, { has_more: false, next_cursor: 1 },
      { has_more: false, next_cursor: ' '.repeat(5) }, { has_more: false, next_cursor: 'x'.repeat(513) },
    ]) await assert.rejects(list({ data: [], page }).listEvents(), { status: 502 });
    await assert.rejects(list({ data: { site_id: 'default' } }).listEvents(), { status: 502 });
    await assert.rejects(list({ data: [], page: { has_more: false, next_cursor: 'wrong' } }).listOrders(), { status: 502 });
    const next = await list({ data: [], page: { has_more: false, next_cursor: 'here', extra: 1 } }).listEvents();
    assert.equal(next.page.next_cursor, 'here');
    const store = new DemoStore(':memory:', origin, config.siteId);
    try {
      store.receivePage(next, null);
      const stale = { data: [webhook().event], page: { has_more: true, next_cursor: 'here' } };
      assert.throws(() => store.receivePage(stale, 'here'), { status: 502 });
      assert.equal(store.cursor(), 'here');
      assert.equal(store.events().length, 0);
      store.receivePage(next, 'here'); // An idle feed may return the same cursor.
    } finally { store.close(); }
  });
  it('keeps merchant event pages atomic and refuses unsupported payment channels and currencies', () => {
    const store = new DemoStore(':memory:', origin, config.siteId);
    try {
      store.prepare(payload());
      const pending = webhook({ version: 3, extra: { event_type: 'FUTURE' } }).event;
      for (const extra of [{ payment_channel: 'other' }, { currency: 'USDT' }, { requested_amount_cents: 77 }, { order_id: randomUUID() }]) {
        assert.throws(() => store.receivePage({
          data: [webhook().event, pending, webhook({ version: 4, extra }).event], page: { next_cursor: 'next', has_more: false },
        }, null));
        assert.equal(store.cursor(), null);
        assert.equal(store.events().length, 0);
        assert.equal(store.list()[0].needs_review, false);
      }
    } finally { store.close(); }
  });
  it('does not acknowledge a signed payment until the order, event and fulfillment job are all saved', async t => {
    const { base, store } = await serverFixture(t);
    store.prepare(payload());
    const signed = webhook();
    const send = () => fetch(base + '/webhooks/perpay', { method: 'POST', headers: signed.headers, body: signed.bytes });
    for (const write of ['UPDATE ON orders', 'INSERT ON fulfillment_jobs', 'INSERT ON event_facts', 'INSERT ON received_events']) {
      store.db.exec(`CREATE TRIGGER skip_write BEFORE ${write} BEGIN SELECT RAISE(IGNORE); END`);
      assert.equal((await send()).status, 503, write);
      assert.equal(store.get(no).snapshot, null);
      assert.equal(store.get(no).job_state, null);
      assert.equal(store.events().length, 0);
      store.db.exec('DROP TRIGGER skip_write');
    }
    assert.equal((await send()).status, 200);
    assert.equal(store.get(no).job_state, 'PENDING');
    assert.equal(store.events().length, 1);
  });
  it('rolls back a skipped job transition or cursor write and permits the same page to be retried', () => {
    const store = new DemoStore(':memory:', origin, config.siteId);
    try {
      store.prepare(payload());
      const page = { data: [webhook().event], page: { next_cursor: 'next', has_more: false } };
      for (const write of ['UPDATE ON fulfillment_jobs', 'INSERT ON meta']) {
        store.db.exec(`CREATE TRIGGER skip_write BEFORE ${write} BEGIN SELECT RAISE(IGNORE); END`);
        assert.throws(() => store.receivePage(page, null), { status: 503 });
        assert.equal(store.cursor(), null);
        assert.equal(store.events().length, 0);
        assert.equal(store.get(no).job_state, null);
        store.db.exec('DROP TRIGGER skip_write');
      }
      store.receivePage(page, null);
      assert.equal(store.cursor(), 'next');
      assert.equal(store.get(no).job_state, 'PENDING');
    } finally { store.close(); }
  });
  it('deduplicates events, rejects conflicting event bodies and ignores lower versions', () => {
    const store = new DemoStore(':memory:', origin, config.clientId);
    try {
      store.prepare(payload()); const signed = webhook(); const verified = verifyWebhook(signed.headers, signed.bytes, secret, config.siteId);
      assert.equal(store.receive(verified), 'updated'); assert.equal(store.receive(verified), 'duplicate');
      assert.equal(store.receive({ ...verified, digest: '0'.repeat(64) }), 'duplicate');
      assert.throws(() => store.receive({ ...verified, event: { ...verified.event, payable_amount_cents: 4 } }));
      assert.equal(store.get(no).job_state, 'HELD');
      store.apply(snapshot(2, 'CONFIRMED'), 'api');
      assert.equal(store.get(no).job_state, 'PENDING');
      const newer = webhook({ version: 3, status: 'DISPUTED' }); store.receive(verifyWebhook(newer.headers, newer.bytes, secret, config.siteId));
      const older = webhook({ version: 2 }); assert.equal(store.receive(verifyWebhook(older.headers, older.bytes, secret, config.siteId)), 'ignored_older_version');
      assert.equal(store.get(no).snapshot.payment_status, 'DISPUTED'); assert.equal(store.events().length, 3);
    } finally { store.close(); }
  });
  it('records the first signed receipt after a pull without releasing or duplicating work', async t => {
    const { base, store } = await serverFixture(t);
    store.prepare(payload());
    const signed = webhook();
    store.receivePage({ data: [signed.event], page: { has_more: true, next_cursor: 'next' } }, null);
    const send = () => fetch(base + '/webhooks/perpay', { method: 'POST', headers: signed.headers, body: signed.bytes });
    assert.equal(store.get(no).snapshot.notification_received_at, undefined);
    store.apply({ ...snapshot(3, 'CONFIRMED'), checkout_status: 'EXPIRED' }, 'api');
    assert.equal((await send()).status, 200);
    const at = store.get(no).snapshot.notification_received_at;
    assert.ok(at);
    assert.equal(store.get(no).snapshot.source, 'webhook');
    assert.equal(store.get(no).snapshot.checkout_status, 'EXPIRED');
    assert.equal(store.get(no).snapshot.version, 3);
    assert.equal((await send()).status, 200);
    assert.equal(store.get(no).snapshot.notification_received_at, at);
    assert.equal(store.events().length, 1);
    assert.equal(store.db.prepare('SELECT state FROM fulfillment_jobs').get().state, 'SYNCING');
    store.receivePage({ data: [webhook({ version: 4, status: 'DISPUTED' }).event],
      page: { has_more: false, next_cursor: 'end' } }, 'next');
    assert.equal((await send()).status, 200);
    assert.equal(store.get(no).snapshot.notification_received_at, undefined);
    assert.equal(store.get(no).snapshot.payment_status, 'DISPUTED');
  });
  it('recovers from a lost cursor without releasing missing, reversed or completed payments', async t => {
    const first = webhook().event;
    const missing = webhook({ extra: { merchant_order_no: 'missing', order_id: randomUUID() } }).event;
    const done = webhook({ extra: { merchant_order_no: 'done', order_id: randomUUID() } }).event;
    const active = webhook({ extra: { merchant_order_no: 'active', order_id: randomUUID() } }).event;
    const dispute = webhook({ version: 3, status: 'DISPUTED' }).event;
    const page = (data, next_cursor, has_more = false) => ({ data, page: { next_cursor, has_more } });
    const requests = [];
    const pages = [page([], 'anchor'), page([first], 'p2', true), page([done, active], 'end'), page([dispute], 'caught-up')];
    const { store, base, headers } = await serverFixture(t, { client: { async listEvents(query) {
      requests.push(query);
      if (query.cursor === 'expired') throw new DemoError(502, 'expired', { upstreamStatus: 410, errorCode: 'cursor_expired' });
      return pages.shift();
    } } });
    for (const event of [first, missing, done, active]) store.prepare({ ...payload(), merchant_order_no: event.merchant_order_no });
    store.receivePage(page([first, missing, done, active], 'expired', true), null);
    store.db.prepare("UPDATE fulfillment_jobs SET state='DONE' WHERE merchant_order_no='done'").run();
    const state = id => store.db.prepare('SELECT state FROM fulfillment_jobs WHERE merchant_order_no=?').get(id).state;
    const pull = () => fetch(base + '/demo/events', { method: 'POST', headers, body: '{}' });
    assert.equal((await pull()).status, 410);
    assert.equal(store.db.prepare("SELECT value FROM meta WHERE name='events_previous_cursor'").get().value, 'expired');
    const demoState = async () => (await fetch(base + '/demo/state')).json();
    const recovering = await demoState();
    assert.equal(recovering.recovering, true);
    assert.equal(recovering.orders.find(order => order.merchant_order_no === 'missing').needs_review, true);
    assert.equal((await (await pull()).json()).more, true);
    assert.equal(state(no), 'SYNCING');
    assert.equal((await (await pull()).json()).more, true);
    assert.equal(store.cursor(), 'anchor');
    assert.equal(state('active'), 'SYNCING');
    assert.equal(state('done'), 'DONE');
    assert.deepEqual(await (await pull()).json(), { count: 1, more: false, review: 1 });
    assert.deepEqual(requests, [{ cursor: 'expired' }, { start: 'now' }, { cursor: null }, { cursor: 'p2' }, { cursor: 'anchor' }]);
    assert.equal(store.cursor(), 'caught-up');
    assert.equal(store.recovery(), null);
    assert.equal(state(no), 'HELD');
    assert.equal(state('missing'), 'HELD');
    assert.equal(state('done'), 'DONE');
    assert.equal(state('active'), 'PENDING');
    const orders = (await demoState()).orders;
    assert.deepEqual(orders.filter(order => order.needs_review).map(order => order.merchant_order_no), ['missing']);
    assert.equal(store.events().length, 5);
  });
  it('keeps an unverified payment on hold after recovery despite late lookups or a delayed signed receipt', () => {
    const store = new DemoStore(':memory:', origin, config.siteId);
    try {
      const state = () => store.db.prepare('SELECT state FROM fulfillment_jobs').get().state;
      const empty = next_cursor => ({ data: [], page: { has_more: false, next_cursor } });
      store.prepare(payload());
      const saved = snapshot(2, 'CONFIRMED');
      store.apply(saved, 'api');
      store.receivePage(empty('old'), null);
      store.expireCursor('old');
      store.receivePage(empty('history'), null, 'anchor');
      assert.equal(store.receivePage(empty('current'), 'anchor').review, 1);
      assert.equal(state(), 'HELD');
      assert.equal(store.list()[0].needs_review, true);
      assert.equal(store.receivePage(empty('current'), 'current').review, 1);
      store.failure(no, '查单失败');
      assert.equal(store.list()[0].needs_review, true);
      assert.match(store.list()[0].last_error, /恢复后/);
      store.apply(saved, 'api');
      assert.equal(state(), 'HELD');
      const late = webhook();
      store.receive(verifyWebhook(late.headers, late.bytes, secret, config.siteId));
      assert.ok(store.get(no).snapshot.notification_received_at);
      assert.equal(state(), 'HELD');
      store.apply(snapshot(3, 'CONFIRMED'), 'api');
      assert.equal(state(), 'HELD');
      assert.match(store.get(no).last_error, /人工核对/);
      const id = randomUUID();
      const replacement = webhook({ version: 5, extra: { financial_operation_id: id, confirmed_by_operation_id: id } });
      store.receivePage({ data: [webhook({ version: 4, status: 'DISPUTED' }).event, replacement.event],
        page: { has_more: false, next_cursor: 'updated' } }, 'current');
      assert.equal(state(), 'PENDING');
      assert.equal(store.list()[0].needs_review, false);
      assert.equal(store.receivePage(empty('next'), 'updated').review, 0);
      assert.equal(store.get(no).last_error, null);
    } finally { store.close(); }
  });
  it('does not release an entitlement between a confirmation page and a later dispute page', () => {
    const store = new DemoStore(':memory:', origin, config.siteId);
    try {
      store.prepare(payload());
      const state = () => store.db.prepare('SELECT state FROM fulfillment_jobs').get()?.state;
      const first = webhook();
      store.receivePage({ data: [first.event], page: { has_more: true, next_cursor: 'page-2' } }, null);
      assert.equal(state(), 'SYNCING');
      // A query started before the reversal can still return the same confirmation.
      assert.equal(store.apply(snapshot(2, 'CONFIRMED'), 'api'), 'same_version');
      assert.equal(state(), 'SYNCING');
      const dispute = webhook({ version: 3, status: 'DISPUTED' }).event;
      assert.throws(() => store.receivePage({
        data: [dispute, { ...dispute, event_id: 'broken' }], page: { has_more: false, next_cursor: 'end' },
      }, 'page-2'));
      assert.equal(state(), 'SYNCING');
      assert.equal(store.cursor(), 'page-2');
      store.receivePage({ data: [dispute], page: { has_more: false, next_cursor: 'end' } }, 'page-2');
      assert.equal(state(), 'HELD');
      const newId = randomUUID();
      const next = webhook({ version: 4, extra: { financial_operation_id: newId, confirmed_by_operation_id: newId } });
      store.receivePage({ data: [next.event], page: { has_more: false, next_cursor: 'complete' } }, 'end');
      assert.equal(state(), 'PENDING');
      assert.equal(store.events().length, 3);
    } finally { store.close(); }
  });
  it('keeps the entire pull paused across restart, live reconfirmation, lookup and a failed last page', t => {
    const dir = mkdtempSync(join(tmpdir(), 'perpay-batch-'));
    const open = () => new DemoStore(join(dir, 'orders.sqlite'), origin, config.siteId);
    let store = open();
    t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
    const state = id => store.db.prepare('SELECT state FROM fulfillment_jobs WHERE merchant_order_no=?').get(id).state;
    const other = { ...snapshot(2, 'CONFIRMED'), merchant_order_no: 'other', order_id: randomUUID() };
    const fresh = { ...other, merchant_order_no: 'fresh', order_id: randomUUID() };
    for (const id of [no, 'other', 'fresh']) store.prepare({ ...payload(), merchant_order_no: id });
    store.apply(other, 'api');
    const first = webhook().event;
    const reversal = webhook({ version: 3, status: 'DISPUTED' }).event;
    store.receivePage({ data: [first, reversal], page: { next_cursor: 'mid', has_more: true } }, null);
    store.close();
    store = open();
    assert.equal(state(no), 'HELD');
    assert.equal(state('other'), 'SYNCING');
    store.apply(fresh, 'api');
    assert.equal(state('fresh'), 'SYNCING');
    const id = randomUUID();
    const paid = webhook({ version: 4, extra: { confirmed_by_operation_id: id, financial_operation_id: id } });
    store.receive(verifyWebhook(paid.headers, paid.bytes, secret, config.siteId));
    assert.equal(state(no), 'SYNCING');
    store.apply({ ...snapshot(4, 'CONFIRMED'), confirmed_by_operation_id: id }, 'api');
    const revoked = webhook({ version: 5, status: 'DISPUTED', extra: { reverses_operation_id: id } }).event;
    const page = { next_cursor: 'end', has_more: false };
    assert.throws(() => store.receivePage({ data: [revoked, {}], page }, 'mid'));
    assert.equal(state(no), 'SYNCING');
    assert.equal(store.cursor(), 'mid');
    store.receivePage({ data: [paid.event, revoked], page }, 'mid');
    assert.equal(state(no), 'HELD');
    assert.equal(state('other'), 'PENDING');
    assert.equal(state('fresh'), 'PENDING');
  });
  it('flags a dispute after fulfillment once, without resurrecting a completed job', () => {
    const store = new DemoStore(':memory:', origin, config.siteId);
    try {
      store.prepare(payload());
      store.apply(snapshot(2, 'CONFIRMED'), 'api');
      store.db.exec("UPDATE fulfillment_jobs SET state='DONE'");
      const revoked = webhook({ version: 3, status: 'DISPUTED' }).event;
      const page = { data: [revoked], page: { has_more: false, next_cursor: 'end' } };
      assert.deepEqual(store.receivePage(page, null), { count: 1, more: false, review: 1, fulfilled_disputes: 1 });
      assert.equal(store.receivePage(page, 'end').fulfilled_disputes, 1);
      assert.equal(store.list()[0].needs_review, true);
      assert.match(store.list()[0].last_error, /已发货/);
      store.apply({ ...snapshot(4, 'CONFIRMED'), confirmed_by_operation_id: randomUUID() }, 'api');
      assert.equal(store.list()[0].needs_review, false);
      assert.equal(store.db.prepare('SELECT state FROM fulfillment_jobs').get().state, 'DONE');
    } finally { store.close(); }
  });
  it('checks the newest known facts while reviewing an unknown payment change', () => {
    const store = new DemoStore(':memory:', origin, config.siteId);
    try {
      store.prepare(payload());
      const unknown = webhook({ version: 3, extra: { event_type: 'FUTURE' } }).event;
      const dispute = webhook({ version: 5, status: 'DISPUTED' }).event;
      store.receivePage({ data: [webhook().event, unknown, dispute], page: { has_more: false, next_cursor: 'end' } }, null);
      assert.throws(() => store.apply(snapshot(5, 'CONFIRMED'), 'api'), { status: 409 });
      assert.equal(store.list()[0].needs_review, true);
      assert.equal(store.db.prepare('SELECT state FROM fulfillment_jobs').get().state, 'HELD');
      store.apply(snapshot(5, 'DISPUTED'), 'api');
      assert.equal(store.list()[0].needs_review, false);
      assert.equal(store.db.prepare('SELECT state FROM fulfillment_jobs').get().state, 'HELD');
    } finally { store.close(); }
  });
  it('does not create a new fulfillment for an existing confirmed order when refreshing its evidence', () => {
    const store = new DemoStore(':memory:', origin, config.siteId);
    try {
      store.prepare(payload());
      const saved = snapshot(2, 'CONFIRMED');
      delete saved.confirmed_by_operation_id;
      store.db.prepare('UPDATE orders SET order_id=?,snapshot_json=? WHERE merchant_order_no=?')
        .run(orderId, JSON.stringify(saved), no);
      assert.equal(store.apply(snapshot(2, 'CONFIRMED'), 'api'), 'same_version');
      assert.equal(store.get(no).snapshot.confirmed_by_operation_id, operationId);
      assert.throws(() => store.apply({ ...snapshot(2, 'CONFIRMED'), confirmed_by_operation_id: randomUUID() }, 'api'));
      assert.equal(store.db.prepare('SELECT count(*) AS n FROM fulfillment_jobs').get().n, 0);
    } finally { store.close(); }
  });
  it('does not apply a valid signature to an order with a mismatched amount', () => {
    const store = new DemoStore(':memory:', origin, config.clientId);
    try { store.prepare(payload()); const signed = webhook({ extra: { requested_amount_cents: 2 } }); assert.throws(() => store.receive(verifyWebhook(signed.headers, signed.bytes, secret, config.siteId))); assert.equal(store.events().length, 0); assert.equal(store.get(no).snapshot, null); }
    finally { store.close(); }
  });
  it('preserves receipt deduplication and pending orders after a restart', () => {
    const directory = mkdtempSync(join(tmpdir(), 'perpay-demo-test-'));
    let store = new DemoStore(join(directory, 'demo.sqlite3'), origin, config.clientId);
    try {
      store.prepare(payload()); const signed = webhook(); const verified = verifyWebhook(signed.headers, signed.bytes, secret, config.siteId); store.receive(verified); store.close();
      store = new DemoStore(join(directory, 'demo.sqlite3'), origin, config.clientId);
      assert.equal(store.receive(verified), 'duplicate'); assert.equal(store.get(no).snapshot.version, 2);
      assert.throws(() => new DemoStore(join(directory, 'demo.sqlite3'), 'https://other.example', config.clientId));
      assert.throws(() => new DemoStore(join(directory, 'demo.sqlite3'), origin, 'site_other'));
    } finally { store.close(); if (dirname(resolve(directory)) !== resolve(tmpdir()) || !basename(directory).startsWith('perpay-demo-test-')) throw new Error('unsafe cleanup'); rmSync(directory, { recursive: true }); }
  });
  it('rejects off-origin checkout URLs', () => {
    assert.throws(() => orderSnapshot({ ...snapshot(), checkout: { status: 'OPEN', checkout_url: 'https://evil.example/checkout/pct1_' + 'a'.repeat(43) } }, origin, config.siteId),
      error => error instanceof DemoError && error.status === 502 && error.message.includes('PERPAY_URL') && !error.message.includes('PERPAY_PUBLIC_URL'));
  });
  it('binds a renamed public client ID to the existing website database', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'perpay-demo-test-'));
    const database = join(directory, 'demo.sqlite3');
    let store = new DemoStore(database, origin, 'default');
    try {
      store.prepare(payload());
      store.close();
      store = null;
      const renamed = { ...config, database, clientId: 'Shop.Renamed' };
      const client = new PerPayClient({ ...renamed, fetchImpl: async (url, options) => {
        assert.equal(url, origin + '/api/v2/system/status');
        assert.equal(options.headers['x-perpay-client-id'], renamed.clientId);
        return Response.json({ data: { site_id: 'default', client_id: renamed.clientId, status: 'ready' } });
      } });
      store = await openDemoStore(renamed, client);
      assert.deepEqual(store.get(no).request, payload());
      assert.equal(store.db.prepare("SELECT value FROM meta WHERE name = 'perpay_client_id'").get().value, 'default');
      await assert.rejects(openDemoStore(renamed, { status: async () => ({ site_id: 'another-site', client_id: renamed.clientId }) }), /身份与接入配置不一致/);
    } finally {
      store?.close();
      if (dirname(resolve(directory)) !== resolve(tmpdir()) || !basename(directory).startsWith('perpay-demo-test-')) throw new Error('unsafe cleanup');
      rmSync(directory, { recursive: true });
    }
  });
  it('rejects incomplete status responses and mismatched public identity before opening storage', async () => {
    await assert.rejects(openDemoStore(config, { status: async () => ({ client_id: config.clientId }) }), /身份与接入配置不一致/);
    await assert.rejects(openDemoStore(config, { status: async () => ({ client_id: 'another-site', site_id: 'default' }) }), /身份与接入配置不一致/);
  });
  it('requires local host, same origin and an anti-CSRF token for order creation', async t => {
    const { base, headers, store } = await serverFixture(t);
    const denied = await fetch(base + '/demo/orders', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) }); assert.equal(denied.status, 403);
    // Undici controls Host itself; use node:http to actually send a foreign Host.
    const foreignStatus = await new Promise((resolveStatus, reject) => {
      const request = httpRequest(base + '/demo/state', { headers: { host: 'evil.example' } }, response => {
        response.resume(); resolveStatus(response.statusCode);
      });
      request.on('error', reject); request.end();
    });
    assert.equal(foreignStatus, 403);
    const submitted = await fetch(base + '/demo/orders', { method: 'POST', headers, body: JSON.stringify(input) }); assert.equal(submitted.status, 502);
    assert.deepEqual(store.get(no).request, payload());
    const state = await fetch(base + '/demo/state').then(response => response.text()); assert.equal(state.includes(config.secret), false);
    const hidden = await fetch(base + '/.env'); assert.equal(hidden.status, 404);
  });
  it('updates local state from a verified callback without querying PerPay', async t => {
    const requests = [];
    const created = { ...snapshot(), checkout: { status: 'OPEN', checkout_url: origin + '/checkout/pct1_' + 'a'.repeat(43), expires_at_ms: Date.now() + 60_000 } };
    const { base, headers } = await serverFixture(t, { client: {
      createOrder: async request => { requests.push(request); return created; },
      getOrder: async () => { throw new Error('automatic upstream query is forbidden'); },
      getByMerchantNo: async () => { throw new Error('automatic upstream query is forbidden'); },
    } });
    const submitted = await fetch(base + '/demo/orders', { method: 'POST', headers, body: JSON.stringify(input) });
    assert.equal(submitted.status, 200); assert.equal(requests[0].notify_url, config.notifyUrl);
    const before = await fetch(base + '/demo/state').then(response => response.json());
    assert.equal(before.notifications, true); assert.equal(before.orders[0].notifications, true); assert.equal(before.orders[0].snapshot.payment_status, 'UNPAID');
    const signed = webhook();
    const rejected = await fetch(base + '/webhooks/perpay', { method: 'POST', headers: signed.headers, body: Buffer.concat([signed.bytes, Buffer.from(' ')]) });
    assert.equal(rejected.status, 401);
    const stillWaiting = await fetch(base + '/demo/state').then(response => response.json()); assert.equal(stillWaiting.orders[0].snapshot.payment_status, 'UNPAID');
    const received = await fetch(base + '/webhooks/perpay', { method: 'POST', headers: signed.headers, body: signed.bytes });
    assert.equal(received.status, 200);
    const after = await fetch(base + '/demo/state').then(response => response.json());
    assert.equal(after.orders[0].snapshot.payment_status, 'CONFIRMED'); assert.equal(after.orders[0].snapshot.source, 'webhook'); assert.equal(after.events.length, 1);
    assert.equal(requests.length, 1);
  });
  it('keeps the original callback parameters when retrying an old order', async t => {
    const requests = [];
    const { base, headers, store } = await serverFixture(t, { client: { createOrder: async request => { requests.push(request); throw new DemoError(502, 'synthetic failure'); } } });
    const { notify_url: _notify, ...original } = payload(); store.prepare(original);
    const result = await fetch(base + '/demo/orders/' + no + '/retry', { method: 'POST', headers, body: '{}' });
    assert.equal(result.status, 502); assert.deepEqual(requests, [original]); assert.equal(store.list()[0].notifications, false);
  });
  it('returns the exact protocol ACK after durable receipt, including duplicate deliveries', async t => {
    const { base, store } = await serverFixture(t); store.prepare(payload());
    const signed = webhook();
    for (let index = 0; index < 2; index += 1) {
      const response = await fetch(base + '/webhooks/perpay', { method: 'POST', headers: signed.headers, body: signed.bytes });
      assert.equal(response.status, 200); assert.deepEqual(await response.json(), { ack: true });
    }
    assert.equal(store.events().length, 1);
  });
});
