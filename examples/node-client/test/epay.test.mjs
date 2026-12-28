// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { EpayClient, epayContent, readEpayConfig, signEpay, verifyEpay, verifyEpayNotification } from '../epay.mjs';
import { readConfig, createDemoServer, orderPayload } from '../server.mjs';
import { DemoStore } from '../store.mjs';
import { beforeNextTransaction, listenForFetch } from './http-server.mjs';

const merchant = generateKeyPairSync('rsa', { modulusLength: 2048 });
const platform = generateKeyPairSync('rsa', { modulusLength: 2048 });
const env = { EPAY_URL: 'https://pay.example/', EPAY_PID: '1001', EPAY_V1_KEY: 'synthetic-epay-key',
  EPAY_MERCHANT_PRIVATE_KEY: merchant.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
  EPAY_PLATFORM_PUBLIC_KEY: platform.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
  DEMO_NOTIFY_URL: 'https://shop.example/webhooks/perpay', DEMO_RETURN_URL: 'https://shop.example/return' };
const payload = { merchant_order_no: 'SHOP-1', amount_cents: 1000, product_name: '商品 +=%26', notify_url: env.DEMO_NOTIFY_URL, return_url: env.DEMO_RETURN_URL };
function platformSigned(fields, config) {
  const values = { ...fields };
  if (config.protocol === 'epay_v2') {
    values.timestamp = String(Math.floor(Date.now() / 1000)); values.sign_type = 'RSA';
    values.sign = sign('RSA-SHA256', Buffer.from(epayContent(values, config.protocol)), platform.privateKey).toString('base64');
  } else { values.sign_type = 'MD5'; values.sign = signEpay(values, config); }
  return values;
}

async function orderServerFixture(t, protocol, persistent = false) {
  const config = readConfig({ ...env, PAYMENT_PROTOCOL: protocol });
  const state = { status: 1, param: '', acceptingOrders: true, failingQueries: 0, failNextCreatedQuery: false, createRequests: [] };
  const client = new EpayClient(config, async (url, options) => {
    if (url.startsWith(config.url + '/api/public/v1/checkouts/')) {
      state.checkoutQueries = (state.checkoutQueries ?? 0) + 1;
      if (state.checkoutUnavailable) return new Response(null, { status: 503 });
      return Response.json({ data: {
        merchant_order_no: 'SHOP-1', requested_amount_cents: 1000,
        checkout: { status: state.checkoutStatus ?? 'OPEN', expires_at: new Date(Date.now() + 60000).toISOString() },
        payment: { status: 'UNPAID' },
      } });
    }
    const creating = url.endsWith('/mapi.php') || url.endsWith('/api/pay/create');
    if (creating) {
      const parameters = new URLSearchParams(options.body);
      for (const key of ['sign', 'sign_type', 'timestamp']) parameters.delete(key);
      state.createRequests.push(Object.fromEntries(parameters));
      if (state.failNextCreatedQuery) {
        state.failNextCreatedQuery = false;
        state.failingQueries++;
      }
      if (!state.acceptingOrders) return Response.json({ code: -1, msg: 'new orders paused' });
    } else if (state.failingQueries > 0) {
      state.failingQueries--;
      throw new Error('synthetic query outage');
    }
    if (!creating && state.lookupFailure) {
      const failure = { code: -1, msg: state.lookupFailure };
      state.lookupFailure = null;
      return Response.json(protocol === 'epay_v2' && !state.unsigned ? platformSigned(failure, config) : failure);
    }
    const checkout = 'https://pay.example/checkout/pct1_' + 'a'.repeat(43);
    const fields = creating
      ? { code: protocol === 'epay_v1' ? 1 : 0, trade_no: '202611070001', payurl: checkout, pay_type: 'jump', pay_info: checkout }
      : { code: protocol === 'epay_v1' ? 1 : 0, pid: '1001', trade_no: '202611070001', out_trade_no: 'SHOP-1', status: state.status, money: '10.00', param: state.param };
    return Response.json(protocol === 'epay_v2' ? platformSigned(fields, config) : fields);
  });
  const directory = persistent ? mkdtempSync(join(tmpdir(), 'perpay-epay-demo-test-')) : null;
  let store, server, base, csrf;
  const start = async () => {
    store = new DemoStore(directory ? join(directory, 'demo.sqlite3') : ':memory:', config.url, config.pid, protocol);
    ({ server } = createDemoServer({ config, client, store }));
    base = await listenForFetch(server);
    csrf = (await (await fetch(base + '/demo/state')).json()).csrf;
  };
  const stop = async () => { await new Promise(resolve => server.close(resolve)); store.close(); };
  t.after(async () => {
    await stop();
    if (directory) {
      assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
      assert.ok(basename(directory).startsWith('perpay-epay-demo-test-'));
      rmSync(directory, { recursive: true });
    }
  });
  await start();
  const post = (path, body = {}) => fetch(base + path, { method: 'POST',
    headers: { origin: base, 'content-type': 'application/json', 'x-demo-csrf': csrf }, body: JSON.stringify(body) });
  const callback = () => {
    const fields = platformSigned({ pid: '1001', trade_no: '202611070001', out_trade_no: 'SHOP-1', money: '10.00',
      type: 'alipay', trade_status: 'TRADE_SUCCESS' }, config);
    return fetch(base + '/webhooks/perpay?' + new URLSearchParams(fields));
  };
  return { get store() { return store; }, state, post, client, callback,
    restart: async () => { assert.ok(directory); await stop(); await start(); },
    create: () => post('/demo/orders', { merchant_order_no: 'SHOP-1', amount: '10.00',
      product_name: payload.product_name, confirm_real_payment: true }),
    action: name => post('/demo/orders/SHOP-1/' + name),
  };
}

for (const protocol of ['epay_v1', 'epay_v2']) {
  test(protocol + ' checks parameters before binding a number and keeps local notes off the wire', async t => {
    const f = await orderServerFixture(t, protocol);
    const input = { merchant_order_no: 'SHOP-1', amount: '10.00', product_name: 'A&B', note: 'private & local', confirm_real_payment: true };
    assert.equal((await f.post('/demo/orders', input)).status, 400);
    assert.equal(f.store.get('SHOP-1'), null);
    assert.equal((await f.post('/demo/orders', { ...input, product_name: 'A 和 B' })).status, 200);
    assert.equal(f.state.createRequests[0].param, '');
    assert.equal(f.store.list()[0].note, input.note);
  });

  test(protocol + ' hides a closed or unavailable checkout without recreating it', async t => {
    const f = await orderServerFixture(t, protocol);
    f.state.status = 0;
    await f.create();
    assert.equal(f.state.checkoutQueries, undefined);
    for (const status of ['UNKNOWN', 'CLOSED']) {
      f.state.checkoutUnavailable = status === 'UNKNOWN';
      f.state.checkoutStatus = status;
      assert.equal((await f.action('refresh')).status, 200);
      const snapshot = f.store.get('SHOP-1').snapshot;
      assert.equal(snapshot.checkout_status, status);
      assert.equal(snapshot.checkout_url, null);
    }
    assert.equal(f.state.createRequests.length, 1);
    assert.equal((await f.action('retry')).status, 200);
    assert.equal(f.store.get('SHOP-1').snapshot.checkout_status, 'CLOSED');
    assert.equal(f.store.get('SHOP-1').snapshot.checkout_url, null);
  });

  test(protocol + ' refuses a stale confirmation when a dispute commits just before the callback write', async t => {
    const f = await orderServerFixture(t, protocol);
    await f.create();
    const paid = f.store.get('SHOP-1').snapshot;
    assert.equal(paid.payment_status, 'CONFIRMED');
    beforeNextTransaction(f.store, () => f.store.apply({ ...paid, payment_status: 'UNPAID' }, 'api'));
    assert.equal((await f.callback()).status, 503);
    assert.equal(f.store.get('SHOP-1').snapshot.payment_status, 'DISPUTED');
    assert.equal(f.store.events().length, 0);
    assert.equal(await (await f.callback()).text(), 'success');
    assert.equal(f.store.get('SHOP-1').snapshot.payment_status, 'CONFIRMED');
    assert.equal(f.store.events().length, 1);
  });

  test(protocol + ' discards a late unpaid response and reprojects verified reconfirmations once', async t => {
    const f = await orderServerFixture(t, protocol);
    f.state.status = 0;
    await f.create();
    const old = f.client.getOrder.bind(f.client);
    const slow = Promise.withResolvers();
    const started = Promise.withResolvers();
    f.client.getOrder = async (id, signal) => {
      if (signal) return old(id, signal);
      const stale = await old(id);
      started.resolve();
      await slow.promise;
      return stale;
    };
    const refresh = f.action('refresh');
    await started.promise;
    f.state.status = 1;
    assert.equal(await (await f.callback()).text(), 'success');
    slow.resolve();
    assert.equal((await (await refresh).json()).disposition, 'ignored_older_version');
    assert.equal(f.store.get('SHOP-1').snapshot.payment_status, 'CONFIRMED');
    f.state.status = 0;
    await f.action('refresh');
    assert.equal(f.store.get('SHOP-1').snapshot.payment_status, 'DISPUTED');
    f.state.status = 1;
    for (let i = 0; i < 2; i++) assert.equal(await (await f.callback()).text(), 'success');
    assert.equal(f.store.get('SHOP-1').snapshot.payment_status, 'CONFIRMED');
    assert.equal(f.store.events().length, 1);
    assert.equal(f.store.events()[0].disposition, 'reconfirmed');
    assert.equal(f.store.events()[0].order_version, 4);
  });

  test(protocol + ' loads exported configuration, creates and queries through the correct protocol', async () => {
    const config = readConfig({ ...env, PAYMENT_PROTOCOL: protocol });
    assert.equal(config.returnUrl, env.DEMO_RETURN_URL);
    assert.match(config.database, new RegExp('1001-' + protocol));
    const requests = [];
    const client = new EpayClient(config, async (url, options) => {
      requests.push({ url, values: Object.fromEntries(new URLSearchParams(options.body)) });
      const fields = url.endsWith('/mapi.php') || url.endsWith('/api/pay/create')
        ? { code: protocol === 'epay_v1' ? 1 : 0, trade_no: '202611070001', payurl: 'https://pay.example/checkout/pct1_' + 'a'.repeat(43), pay_type: 'jump', pay_info: 'https://pay.example/checkout/pct1_' + 'a'.repeat(43) }
        : { code: protocol === 'epay_v1' ? 1 : 0, pid: '1001', trade_no: '202611070001', out_trade_no: 'SHOP-1', status: 1, money: '10.00' };
      return Response.json(protocol === 'epay_v2' ? platformSigned(fields, config) : fields);
    });
    const created = await client.createOrder(payload);
    assert.equal(created.checkout_status, 'OPEN');
    assert.equal(created.payment_status, 'CONFIRMED');
    assert.equal(requests[1].values.trade_no, created.order_id);
    assert.equal((await client.getByMerchantNo('SHOP-1')).payment_status, 'CONFIRMED');
    assert.equal(requests[0].values.money, '10.00');
    assert.equal(requests[0].values.name, payload.product_name);
    if (protocol === 'epay_v1') assert.equal(requests[1].values.key, env.EPAY_V1_KEY);
    else assert.equal(requests[0].values.method, 'jump');
  });

  test(protocol + ' awaits durable creation metadata before querying and stops on storage failure', async () => {
    const config = readConfig({ ...env, PAYMENT_PROTOCOL: protocol });
    const store = new DemoStore(':memory:', config.url, config.pid, protocol);
    store.prepare(payload);
    let saved = false;
    let queries = 0;
    const client = new EpayClient(config, async url => {
      const creating = url.endsWith('/mapi.php') || url.endsWith('/api/pay/create');
      if (!creating) { queries++; assert.equal(saved, true); }
      const fields = creating
        ? { code: protocol === 'epay_v1' ? 1 : 0, trade_no: '202611070001', payurl: 'https://pay.example/checkout/pct1_' + 'a'.repeat(43), pay_type: 'jump', pay_info: 'https://pay.example/checkout/pct1_' + 'a'.repeat(43) }
        : { code: protocol === 'epay_v1' ? 1 : 0, pid: '1001', trade_no: '202611070001', out_trade_no: 'SHOP-1', status: 1, money: '10.00' };
      return Response.json(protocol === 'epay_v2' ? platformSigned(fields, config) : fields);
    });
    try {
      const snapshot = await client.createOrder(payload, async created => {
        await Promise.resolve();
        store.saveCheckout('SHOP-1', created);
        assert.equal(store.get('SHOP-1').snapshot, null);
        saved = true;
      });
      assert.equal(queries, 1);
      store.apply(snapshot, 'api');
      const paid = store.get('SHOP-1');
      const created = { order_id: paid.order_id, checkout_url: paid.checkout_url };
      store.saveCheckout('SHOP-1', created);
      assert.deepEqual(store.get('SHOP-1').snapshot, paid.snapshot);
      assert.throws(() => store.saveCheckout('SHOP-1', { ...created, order_id: '202611070002' }), /订单 ID/);
      assert.equal(store.get('SHOP-1').order_id, paid.order_id);
      assert.throws(() => store.apply({ ...snapshot, order_id: '202611070002' }, 'api'), /订单 ID/);
      await assert.rejects(client.createOrder(payload, async () => { throw new Error('synthetic storage failure'); }), /storage failure/);
      assert.equal(queries, 1);
      assert.deepEqual(store.get('SHOP-1').snapshot, paid.snapshot);
    } finally { store.close(); }
  });

  test(protocol + ' keeps paid status when the UI retries creation after a failed refresh', async t => {
    const f = await orderServerFixture(t, protocol);
    assert.equal((await f.create()).status, 200);
    const paid = f.store.get('SHOP-1').snapshot;
    assert.equal(paid.payment_status, 'CONFIRMED');
    f.state.failingQueries = 1;
    assert.equal((await f.action('refresh')).status, 502);
    assert.ok(f.store.get('SHOP-1').last_error);
    assert.equal((await f.action('retry')).status, 200);
    assert.deepEqual(f.store.get('SHOP-1').snapshot, paid);
    assert.equal(f.store.get('SHOP-1').last_error, null);
    assert.equal(f.store.list().length, 1);
    assert.equal(f.state.createRequests.length, 1);
  });

  test(protocol + ' recovers the original order when its post-create query fails', async t => {
    const f = await orderServerFixture(t, protocol);
    f.state.status = 0;
    f.state.failingQueries = 1;
    assert.equal((await f.create()).status, 502);
    const saved = f.store.get('SHOP-1');
    assert.ok(saved.last_error);
    assert.equal(saved.snapshot, null);
    f.state.status = 1;
    assert.equal((await f.action('retry')).status, 200);
    assert.equal(f.store.get('SHOP-1').snapshot.payment_status, 'CONFIRMED');
    assert.equal(f.store.get('SHOP-1').request_json, saved.request_json);
    assert.equal(f.store.list().length, 1);
    assert.equal(f.state.createRequests.length, 1);
    const paid = f.store.get('SHOP-1').snapshot;
    f.state.failingQueries = 1;
    assert.equal((await f.action('retry')).status, 502);
    assert.deepEqual(f.store.get('SHOP-1').snapshot, paid);
    assert.equal((await f.action('refresh')).status, 200);
    assert.equal(f.store.get('SHOP-1').last_error, null);
  });

  test(protocol + ' retains a dispute across unpaid refreshes until a new confirmation', async t => {
    const f = await orderServerFixture(t, protocol);
    assert.equal((await f.create()).status, 200);
    f.state.status = 0;
    assert.equal((await f.action('refresh')).status, 200);
    const disputed = f.store.get('SHOP-1').snapshot;
    assert.equal(disputed.payment_status, 'DISPUTED');
    assert.equal((await f.action('refresh')).status, 200);
    assert.deepEqual(f.store.get('SHOP-1').snapshot, disputed);
    f.state.status = 1;
    assert.equal((await f.action('refresh')).status, 200);
    assert.equal(f.store.get('SHOP-1').snapshot.payment_status, 'CONFIRMED');
    assert.equal(f.store.get('SHOP-1').snapshot.version, disputed.version + 1);
  });

  test(protocol + ' restores checkout during refresh after a failed post-create query', async t => {
    const f = await orderServerFixture(t, protocol);
    f.state.status = 0;
    f.state.failingQueries = 1;
    assert.equal((await f.create()).status, 502);
    const request = f.store.get('SHOP-1').request_json;
    assert.equal((await f.action('refresh')).status, 200);
    const restored = f.store.get('SHOP-1');
    assert.equal(restored.snapshot.payment_status, 'UNPAID');
    assert.match(restored.snapshot.checkout_url, /\/checkout\/pct1_/);
    assert.equal(restored.snapshot.checkout_status, 'OPEN');
    assert.equal(restored.last_error, null);
    assert.equal(restored.request_json, request);
    assert.equal(f.store.list().length, 1);
    assert.equal(f.state.createRequests.length, 1);
    assert.equal((await f.action('refresh')).status, 200);
    assert.equal(f.state.createRequests.length, 1);
  });

  for (const historical of [false, true]) test(protocol + ' restores checkout after restart from ' + (historical ? 'a historical snapshot without checkout' : 'a failed creation'), async t => {
    const f = await orderServerFixture(t, protocol, true);
    f.state.status = 0;
    f.state.failingQueries = 1;
    assert.equal((await f.create()).status, 502);
    const request = f.store.get('SHOP-1').request_json;
    if (historical) {
      // Reproduce the old refresh behavior that saved an unpaid snapshot and cleared its error.
      f.store.db.prepare('UPDATE orders SET checkout_url = NULL').run();
      f.store.apply(await f.client.getByMerchantNo('SHOP-1'), 'api');
      assert.equal(f.store.get('SHOP-1').last_error, null);
      // Reopen the pre-upgrade schema to verify the nullable-column migration as well.
      f.store.db.exec('ALTER TABLE orders DROP COLUMN checkout_url');
    } else {
      f.state.acceptingOrders = false;
    }
    assert.equal(f.store.get('SHOP-1').snapshot?.checkout_url, undefined);
    await f.restart();
    assert.equal(f.store.get('SHOP-1').request_json, request);
    assert.equal((await f.action('refresh')).status, 200);
    const restored = f.store.get('SHOP-1');
    assert.equal(restored.snapshot.payment_status, 'UNPAID');
    assert.match(restored.snapshot.checkout_url, /\/checkout\/pct1_/);
    assert.equal(restored.last_error, null);
    assert.equal(f.state.createRequests.length, historical ? 2 : 1);
    if (historical) assert.deepEqual(f.state.createRequests[1], f.state.createRequests[0]);
  });

  test(protocol + ' recovers a lost creation response using only the verified original param', async t => {
    const f = await orderServerFixture(t, protocol);
    f.state.status = 0;
    f.store.prepare({ ...payload, note: 'historical note' });
    for (const param of [undefined, 'unrelated']) {
      f.state.param = param;
      const response = await f.action('refresh');
      assert.equal(response.status, 200);
      assert.match((await response.json()).checkout_warning, /无法核对原下单参数/);
      assert.equal(f.store.get('SHOP-1').snapshot.payment_status, 'UNPAID');
      assert.equal(f.state.createRequests.length, 0);
    }
    f.state.param = 'historical note';
    assert.equal((await f.action('refresh')).status, 200);
    assert.equal(f.state.createRequests[0].param, f.state.param);
    assert.match(f.store.get('SHOP-1').snapshot.checkout_url, /\/checkout\/pct1_/);
    assert.equal(f.store.get('SHOP-1').last_error, null);
  });

  test(protocol + ' checks the original param before directly retrying a lost creation', async t => {
    const f = await orderServerFixture(t, protocol);
    f.state.status = 0;
    f.state.param = 'old note';
    f.store.prepare({ ...payload, note: f.state.param });
    assert.equal((await f.action('retry')).status, 200);
    assert.deepEqual(f.state.createRequests.map(order => order.param), ['old note']);
    assert.equal(f.state.checkoutQueries, 1);
    assert.match(f.store.get('SHOP-1').snapshot.checkout_url, /\/checkout\/pct1_/);
  });

  test(protocol + ' directly retries a lost lookup without resending a saved legacy checkout', async t => {
    const f = await orderServerFixture(t, protocol);
    f.state.status = 0;
    f.store.prepare({ ...payload, note: 'old note' });
    const url = env.EPAY_URL + 'checkout/pct1_' + 'a'.repeat(43);
    f.store.saveCheckout('SHOP-1', { order_id: '202611070001', checkout_url: url });
    assert.equal((await f.action('retry')).status, 200);
    assert.equal(f.state.createRequests.length, 0);
    assert.equal(f.store.get('SHOP-1').snapshot.checkout_url, url);
    assert.equal(f.state.checkoutQueries, 1);
  });

  test(protocol + ' retries with an empty param only after an explicit order-not-found lookup', async t => {
    const f = await orderServerFixture(t, protocol);
    f.state.status = 0;
    f.store.prepare({ ...payload, note: 'local & private' });
    f.state.failingQueries = 1;
    assert.equal((await f.action('retry')).status, 502);
    f.state.lookupFailure = 'temporary failure';
    assert.equal((await f.action('retry')).status, 502);
    if (protocol === 'epay_v2') {
      f.state.unsigned = true;
      f.state.lookupFailure = '订单不存在。';
      assert.equal((await f.action('retry')).status, 503);
      f.state.unsigned = false;
    }
    assert.equal(f.state.createRequests.length, 0);
    f.state.lookupFailure = '订单不存在。';
    assert.equal((await f.action('retry')).status, 200);
    assert.deepEqual(f.state.createRequests.map(order => order.param), ['']);
  });

  test(protocol + ' treats a number bound just before the write lock as a retry', async t => {
    const f = await orderServerFixture(t, protocol);
    const input = { merchant_order_no: 'SHOP-1', amount: '10.00', product_name: payload.product_name, confirm_real_payment: true };
    beforeNextTransaction(f.store, () => f.store.prepare(orderPayload(input, f.client.config)));
    const response = await f.post('/demo/orders', input);
    assert.equal(response.status, 200);
    assert.equal(f.store.get('SHOP-1').snapshot.payment_status, 'CONFIRMED');
    assert.equal(f.state.createRequests.length, 0);
  });

  test(protocol + ' never recreates after a callback overtakes a retry lookup', async t => {
    const f = await orderServerFixture(t, protocol);
    f.store.prepare(payload);
    const pending = Promise.withResolvers();
    const started = Promise.withResolvers();
    const lookup = f.client.queryWithParam.bind(f.client);
    f.client.queryWithParam = (parameters, options) => {
      if (!options?.allowMissing) return lookup(parameters, options);
      started.resolve();
      return pending.promise;
    };
    const retry = f.action('retry');
    await started.promise;
    assert.equal(await (await f.callback()).text(), 'success');
    pending.resolve(null);
    assert.equal((await (await retry).json()).disposition, 'ignored_older_version');
    assert.equal(f.state.createRequests.length, 0);
    assert.equal(f.store.get('SHOP-1').snapshot.payment_status, 'CONFIRMED');
  });

  test(protocol + ' keeps a new local note private when recovering a missing checkout', async t => {
    const f = await orderServerFixture(t, protocol);
    f.state.status = 0;
    f.store.prepare({ ...payload, note: 'local & private' });
    assert.equal((await f.action('refresh')).status, 200);
    assert.equal(f.state.createRequests[0].param, '');
  });

  test(protocol + ' preserves a recoverable error when checkout recovery fails again', async t => {
    const f = await orderServerFixture(t, protocol, true);
    f.state.status = 0;
    f.state.failingQueries = 1;
    assert.equal((await f.create()).status, 502);
    const request = f.store.get('SHOP-1').request_json;
    // Legacy rows have no saved creation metadata and must recover it once.
    f.store.db.prepare('UPDATE orders SET checkout_url = NULL').run();
    f.state.failNextCreatedQuery = true;
    const response = await f.action('refresh');
    assert.equal(response.status, 200);
    assert.match((await response.json()).checkout_warning, /已查到订单/);
    const failed = f.store.get('SHOP-1');
    assert.equal(failed.snapshot.payment_status, 'UNPAID');
    assert.equal(failed.snapshot.checkout_url, undefined);
    assert.ok(failed.last_error);
    assert.equal(failed.request_json, request);
    assert.match(failed.checkout_url, /\/checkout\/pct1_/);
    f.state.acceptingOrders = false;
    await f.restart();
    assert.ok(f.store.get('SHOP-1').last_error);
    assert.equal((await f.action('refresh')).status, 200);
    const restored = f.store.get('SHOP-1');
    assert.equal(restored.snapshot.payment_status, 'UNPAID');
    assert.match(restored.snapshot.checkout_url, /\/checkout\/pct1_/);
    assert.equal(restored.last_error, null);
    assert.equal(restored.request_json, request);
    assert.equal(f.state.createRequests.length, 2);
    assert.deepEqual(f.state.createRequests[1], f.state.createRequests[0]);
  });

  test(protocol + ' does not recreate paid or disputed orders without a checkout', async t => {
    const f = await orderServerFixture(t, protocol);
    f.state.failingQueries = 1;
    assert.equal((await f.create()).status, 502);
    f.store.db.prepare('UPDATE orders SET checkout_url = NULL').run();
    assert.equal((await f.action('refresh')).status, 200);
    assert.equal(f.store.get('SHOP-1').snapshot.payment_status, 'CONFIRMED');
    assert.equal(f.store.get('SHOP-1').snapshot.checkout_url, undefined);
    f.state.status = 0;
    assert.equal((await f.action('refresh')).status, 200);
    const disputed = f.store.get('SHOP-1').snapshot;
    assert.equal(disputed.payment_status, 'DISPUTED');
    assert.equal((await f.action('refresh')).status, 200);
    assert.deepEqual(f.store.get('SHOP-1').snapshot, disputed);
    assert.equal(f.state.createRequests.length, 1);
  });

  test(protocol + ' keeps legacy checkout recovery retryable while new orders are paused', async t => {
    const f = await orderServerFixture(t, protocol);
    f.state.status = 0;
    f.state.failingQueries = 1;
    assert.equal((await f.create()).status, 502);
    f.store.db.prepare('UPDATE orders SET checkout_url = NULL').run();
    f.state.acceptingOrders = false;
    const response = await f.action('refresh');
    assert.equal(response.status, 200);
    assert.match((await response.json()).checkout_warning, /已查到订单/);
    assert.equal(f.store.get('SHOP-1').snapshot.payment_status, 'UNPAID');
    assert.ok(f.store.get('SHOP-1').last_error);
    f.state.acceptingOrders = true;
    assert.equal((await f.action('refresh')).status, 200);
    assert.match(f.store.get('SHOP-1').snapshot.checkout_url, /\/checkout\/pct1_/);
    assert.equal(f.store.get('SHOP-1').last_error, null);
    assert.deepEqual(f.state.createRequests[2], f.state.createRequests[0]);
  });

  for (const first of ['return', 'notify']) test(protocol + ' deduplicates ' + first + '-first delivery on configured callback paths', async t => {
    const config = readConfig({ ...env, PAYMENT_PROTOCOL: protocol,
      DEMO_NOTIFY_URL: 'https://shop.example/proxy/callback?source=demo%2B%3D%2526',
      DEMO_RETURN_URL: 'https://shop.example/proxy/complete?source=demo%2B%3D%2526' });
    const store = new DemoStore(':memory:', config.url, config.pid, protocol);
    store.prepare(payload);
    const client = new EpayClient(config);
    client.getOrder = async () => client.snapshot({ pid: '1001', trade_no: '202611070001', out_trade_no: 'SHOP-1', status: 1, money: '10.00' });
    const { server } = createDemoServer({ config, client, store });
    const base = await listenForFetch(server);
    t.after(async () => { await new Promise(resolve => server.close(resolve)); store.close(); });
    const fields = platformSigned({ source: 'demo+=%26', pid: '1001', trade_no: '202611070001', out_trade_no: 'SHOP-1', name: payload.product_name, money: '10.00', type: 'alipay', trade_status: 'TRADE_SUCCESS' }, config);
    const query = new URLSearchParams(fields);
    const receiveReturn = async () => assert.match(await (await fetch(base + '/proxy/complete?' + query)).text(), /付款已确认/);
    const receiveNotify = async () => assert.equal(await (await fetch(base + '/proxy/callback?' + query)).text(), 'success');
    if (first === 'return') {
      await receiveReturn();
      assert.equal(store.get('SHOP-1').snapshot.source, 'return');
      assert.equal(store.events().length, 0);
      await receiveNotify();
    }
    else { await receiveNotify(); await receiveReturn(); }
    assert.ok(store.get('SHOP-1').snapshot.return_received_at);
    assert.ok(store.get('SHOP-1').snapshot.notification_received_at);
    assert.equal(store.events().length, 1);
    assert.equal(store.get('SHOP-1').snapshot.payment_status, 'CONFIRMED');
    fields.money = '11.00';
    assert.equal((await fetch(base + '/proxy/callback?' + new URLSearchParams(fields))).status, 401);
    assert.notEqual(await (await fetch(base + '/proxy/callback?' + query.toString().replace('demo%2B%3D%2526', 'wrong'))).text(), 'success');
    assert.throws(() => verifyEpayNotification(query + '&pid=1001', config));
  });
}

test('V2 responses require platform signature and timestamp, and stores retain protocol identity', () => {
  const config = readEpayConfig(env, 'epay_v2');
  const fields = platformSigned({ code: 0, pid: '1001' }, config);
  verifyEpay(fields, config);
  assert.throws(() => verifyEpay({ ...fields, timestamp: '1000000000' }, config));
  assert.throws(() => verifyEpay({ ...fields, pid: '1002' }, config));
  const store = new DemoStore(':memory:', config.url, config.pid, config.protocol);
  assert.equal(store.db.prepare("SELECT value FROM meta WHERE name='payment_protocol'").get().value, 'epay_v2');
  store.close();
});
