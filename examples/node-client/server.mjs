// SPDX-License-Identifier: MIT
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DemoError, MERCHANT_NO, PerPayClient, checkKey, validateKeyId, validateSiteId, orderSnapshot, perpayOrigin, needsPaymentReview, validateClientId, verifyWebhook } from './perpay.mjs';
import { DemoStore } from './store.mjs';
import { EpayClient, readEpayConfig, verifyEpayNotification } from './epay.mjs';

const directory = fileURLToPath(new URL('.', import.meta.url));
export function readConfig(env = process.env) {
  const protocol = env.PAYMENT_PROTOCOL ?? 'native';
  if (!['native', 'epay_v1', 'epay_v2'].includes(protocol)) throw new Error('PAYMENT_PROTOCOL 必须是 native、epay_v1 或 epay_v2。');
  const port = Number(env.DEMO_PORT ?? '6196');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('DEMO_PORT 必须是 1–65535 的整数。');
  const returnUrl = demoEndpoint(env.DEMO_RETURN_URL, '/return', 'DEMO_RETURN_URL', false);
  if (protocol !== 'native') {
    const connection = readEpayConfig(env, protocol);
    const notifyUrl = demoEndpoint(env.DEMO_NOTIFY_URL, '/webhooks/perpay', 'DEMO_NOTIFY_URL', true);
    if (returnUrl && new URL(notifyUrl).pathname === new URL(returnUrl).pathname) throw new Error('易支付的通知和回跳请使用不同路径，便于分别核实。');
    const queryTimeout = Number(env.DEMO_EPAY_QUERY_TIMEOUT_MS ?? 750);
    if (!Number.isInteger(queryTimeout) || queryTimeout < 1 || queryTimeout > 29000) throw new Error('DEMO_EPAY_QUERY_TIMEOUT_MS 应为 1–29000 毫秒，且小于网站回调超时。');
    return { ...connection, port, returnUrl, notifyUrl, queryTimeout,
      database: join(resolve(directory, env.DEMO_DATA_DIR ?? `data-${connection.pid}-${protocol}`), 'demo.sqlite3') };
  }
  const url = perpayOrigin(env.PERPAY_URL ?? 'http://localhost:6190');
  const clientId = validateClientId(env.PERPAY_CLIENT_ID);
  const siteId = validateSiteId(env.PERPAY_SITE_ID);
  const keyId = validateKeyId(env.PERPAY_API_KEY_ID);
  const secret = checkKey(env.PERPAY_API_SECRET, 'PERPAY_API_SECRET');
  const notifyUrl = env.DEMO_NOTIFY_URL;
  demoEndpoint(notifyUrl, '/webhooks/perpay', 'DEMO_NOTIFY_URL', true);
  const webhookSecret = checkKey(env.PERPAY_WEBHOOK_SECRET, 'PERPAY_WEBHOOK_SECRET');
  return { protocol, port, url, clientId, siteId, keyId, secret, notifyUrl, returnUrl, webhookSecret,
    database: join(resolve(directory, env.DEMO_DATA_DIR ?? 'data'), 'demo.sqlite3') };
}
function demoEndpoint(value, path, label, required) {
  if (!value && !required) return undefined;
  let url;
  try { url = new URL(value); } catch { throw new Error(`${label} 必须为完整 HTTPS 地址。`); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || value.includes('#')) throw new Error(`${label} 必须使用公开 HTTPS 地址，可使用 ${path} 路径。`);
  if (Math.max(Buffer.byteLength(value), Buffer.byteLength(url.href)) > 4096) throw new Error(`${label} 不得超过 4096 个 UTF-8 字节。`);
  const seen = new Set();
  for (const key of url.searchParams.keys()) {
    if (seen.has(key)) throw new Error(`${label} 查询参数名不能重复。`);
    seen.add(key);
  }
  return url.href;
}
function matchesEndpoint(target, configured, fallback) {
  const endpoint = new URL(configured ?? fallback, 'http://localhost');
  if (target.pathname !== endpoint.pathname) return false;
  for (const [key, value] of endpoint.searchParams) {
    if (target.searchParams.getAll(key).length !== 1 || target.searchParams.get(key) !== value) return false;
  }
  return true;
}
export function createDemoClient(config) { return config.protocol && config.protocol !== 'native' ? new EpayClient(config) : new PerPayClient(config); }
function json(response, status, data) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}
async function bodyBytes(request, maxBytes = 65536) {
  if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] ?? '')) throw new DemoError(415, '请求必须使用 application/json。');
  if (request.headers['content-encoding'] && request.headers['content-encoding'] !== 'identity') throw new DemoError(415, '请发送未压缩的原始 JSON。');
  if (Number(request.headers['content-length'] ?? 0) > maxBytes) throw new DemoError(413, '请求体过大。');
  const chunks = []; let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new DemoError(413, '请求体过大。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function parseJson(bytes) {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new DemoError(400, '请求不是有效的 UTF-8 JSON。'); }
}
export function orderPayload(input, config) {
  if (!input || Array.isArray(input) || typeof input !== 'object' || Object.keys(input).some(key => !['merchant_order_no', 'amount', 'product_name', 'note', 'confirm_real_payment'].includes(key))) throw new DemoError(400, '订单字段不正确。');
  if (input.confirm_real_payment !== true) throw new DemoError(400, '请先确认会创建真实收款订单。');
  if (typeof input.merchant_order_no !== 'string' || !MERCHANT_NO.test(input.merchant_order_no)) throw new DemoError(400, '业务单号限 1–64 位字母、数字、点、下划线或短横线，以字母或数字开头。');
  if (typeof input.amount !== 'string' || !/^(0|[1-9][0-9]{0,2})(\.[0-9]{1,2})?$/.test(input.amount)) throw new DemoError(400, '金额最多两位小数，示例范围为 0.01–100.00 元。');
  const [whole, fraction = ''] = input.amount.split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (cents < 1 || cents > 10000) throw new DemoError(400, '示例订单金额必须在 0.01–100.00 元之间。');
  const product = typeof input.product_name === 'string' ? input.product_name.trim() : '';
  const note = typeof input.note === 'string' ? input.note.trim() : '';
  if (!product || Array.from(product).length > 200 || !product.isWellFormed() || /\p{Cc}/u.test(product) || Array.from(note).length > 500 || !note.isWellFormed() || /\p{Cc}/u.test(note)) throw new DemoError(400, '商品名或备注无效。商品名最多 200 字，备注最多 500 字，不含控制字符。');
  return { idempotency_key: 'demo:' + input.merchant_order_no, merchant_order_no: input.merchant_order_no, amount_cents: cents, product_name: product, ...(note ? { note } : {}), notify_url: config.notifyUrl, ...(config.returnUrl ? { return_url: config.returnUrl } : {}) };
}
async function checkConnection(config, client) {
  if (config.protocol && config.protocol !== 'native') return client.status();
  const status = await client.status();
  if (status.client_id !== config.clientId || status.site_id !== config.siteId) throw new DemoError(502, 'PerPay 返回的网站身份与接入配置不一致。');
  const siteId = status.site_id;
  return { siteId, accepting: status.status === 'ready' ? status.accepting_orders !== false : status.status === 'not_ready' ? false : null,
    notifications: status.notifications_enabled ?? null, code: status.code ?? null };
}
export async function openDemoStore(config, client) {
  const readiness = await checkConnection(config, client);
  const store = new DemoStore(config.database, config.url, readiness.siteId, config.protocol);
  store.readiness = readiness;
  return store;
}

function describeFailure(error) {
  const parts = [error.message];
  if (error.errorCode === 'no_eligible_amount') parts.push('仅减价时原价至少为 0.02 元。修改原价后请更换商户单号。');
  if (error.upstreamStatus && !error.errorCode) parts.push('HTTP ' + error.upstreamStatus);
  if (error.retryAfter) parts.push(/^\d+$/.test(error.retryAfter) ? '请在 ' + error.retryAfter + ' 秒后重试' : 'Retry-After ' + error.retryAfter);
  if (error.requestId) parts.push('请求编号 ' + error.requestId);
  for (const [key, value] of Object.entries(error.fields ?? {})) {
    if (typeof value === 'string') parts.push(key + '：' + value);
  }
  return parts.join(' · ').slice(0, 500);
}

export function createDemoServer({ config, client = createDemoClient(config), store = new DemoStore(config.database, config.url, config.siteId ?? config.clientId, config.protocol) }) {
  const csrf = randomBytes(32).toString('base64url');
  const epay = config.protocol && config.protocol !== 'native';
  const pending = new Map();
  const confirmations = new Map();
  function verifyTrade(tradeNo, version) {
    // Do not wait behind a slow manual lookup. Share this short lookup across
    // simultaneous returns and notifications for the same trade.
    if (!confirmations.has(tradeNo)) {
      const signal = AbortSignal.timeout(config.queryTimeout);
      const lookup = client.getOrder(tradeNo, signal)
        .then(snapshot => ({ snapshot, version }))
        .catch(() => { throw new DemoError(503, '暂时无法核实收款，请稍后重试。'); })
        .finally(() => confirmations.delete(tradeNo));
      confirmations.set(tradeNo, lookup);
    }
    return confirmations.get(tradeNo);
  }
  async function perform(no, action, form) {
    if (pending.has(no)) return pending.get(no).operation;
    const context = { superseded: false };
    context.operation = (async () => {
      const row = store.get(no);
      if (!row) throw new DemoError(404, '本地没有这个业务订单。');
      try {
        const savedUrl = row.checkout_url ?? row.snapshot?.checkout_url;
        // A lost post-create lookup can resume directly from the durable checkout.
        const create = action !== 'refresh' && !(epay && savedUrl);
        const recovery = epay && action !== 'create' && !savedUrl
          ? await client.queryWithParam(row.order_id ? { trade_no: row.order_id } : { out_trade_no: no },
            { allowMissing: create && !row.order_id })
          : null;
        if (context.superseded) return { merchant_order_no: no, disposition: 'ignored_older_version' };
        const apply = async (result, initial) => {
          if (!epay && needsPaymentReview(result)) {
            if (result.merchant_order_no !== no || result.payment_channel !== 'alipay' || result.currency !== 'CNY') {
              throw new DemoError(502, '无法核对订单、支付渠道或币种。');
            }
            return store.transaction(() => store.reviewInsideTransaction(result));
          }
          const snapshot = epay ? result : orderSnapshot(result, config.url, config.siteId);
          if (snapshot.merchant_order_no !== no) throw new DemoError(502, 'PerPay 返回了另一笔业务订单。');
          if (context.superseded) return 'ignored_older_version';
          if (!epay) return store.apply(snapshot, 'api', undefined, create ? null : initial.review_version);
          const url = savedUrl ?? snapshot.checkout_url;
          if ((!create || recovery) && snapshot.payment_status === 'UNPAID' && url &&
              !['CONFIRMED', 'DISPUTED'].includes(initial.snapshot?.payment_status)) {
            Object.assign(snapshot, await client.checkoutState(url, snapshot));
            if (context.superseded) return 'ignored_older_version';
          }
          return store.apply(snapshot, 'api', initial.snapshot?.version ?? 0);
        };
        const createRemote = prepared => client.createOrder(row.request, epay ? created => store.saveCheckout(no, created) : undefined, prepared);
        const result = recovery?.snapshot ?? (create ? await createRemote(form)
          : row.order_id ? await client.getOrder(row.order_id) : await client.getByMerchantNo(no));
        const disposition = await apply(result, row);
        const current = store.get(no);
        if (recovery && !context.superseded && current.snapshot.payment_status === 'UNPAID' &&
            !['CLOSED', 'EXPIRED'].includes(current.snapshot.checkout_status)) {
          // Older demos sent the note as param. Replay only the value verified by this lookup.
          try {
            const { param } = recovery;
            if (typeof param !== 'string' || (param && param !== row.request.note)) {
              throw new DemoError(409, '无法核对原下单参数，请在 PerPay 后台查看该订单。');
            }
            await apply(await createRemote(client.prepareOrder(row.request, param)), current);
          } catch (error) {
            if (context.superseded) return { merchant_order_no: no, disposition: 'ignored_older_version' };
            const warning = '已查到订单，但未能恢复收银台链接。' +
              (error instanceof DemoError ? describeFailure(error) : '请稍后手动查单。');
            store.failure(no, warning);
            return { merchant_order_no: no, disposition, checkout_warning: warning };
          }
        }
        return { merchant_order_no: no, disposition };
      } catch (error) {
        if (context.superseded) return { merchant_order_no: no, disposition: 'ignored_older_version' };
        const failure = error instanceof DemoError ? error : new DemoError(502, '订单处理失败，请保留原业务单号重试。');
        store.failure(no, describeFailure(failure));
        throw failure;
      }
    })();
    pending.set(no, context);
    try { return await context.operation; } finally { pending.delete(no); }
  }
  const server = createServer(async (request, response) => {
    response.setHeader('cache-control', 'no-store');
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('referrer-policy', 'no-referrer');
    response.setHeader('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      const target = new URL(request.url, 'http://localhost');
      const notificationEndpoint = matchesEndpoint(target, config.notifyUrl, '/webhooks/perpay');
      const returnEndpoint = (!epay || config.returnUrl) && matchesEndpoint(target, config.returnUrl, '/return');
      if (epay && request.method === 'GET' && (notificationEndpoint || returnEndpoint)) {
        if (returnEndpoint && !target.searchParams.has('sign')) {
          response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
          response.end('已返回业务网站。请在本机 Demo 页面查看订单或手动查单。'); return;
        }
        const verified = verifyEpayNotification(target.search, config);
        const no = verified.parameters.out_trade_no;
        const local = store.get(no);
        const tradeNo = verified.parameters.trade_no;
        if (!local) throw new DemoError(503, '暂未找到本机订单，请稍后重试。');
        if (local.request.amount_cents !== verified.moneyCents || (local.order_id && local.order_id !== tradeNo)) throw new DemoError(409, '通知与本机业务订单不一致。');
        const { snapshot, version } = await verifyTrade(tradeNo, local.snapshot?.version ?? 0);
        if (snapshot.order_id !== tradeNo || snapshot.merchant_order_no !== no || snapshot.payment_status !== 'CONFIRMED' || snapshot.requested_amount_cents !== verified.moneyCents) throw new DemoError(409, '服务端查询未确认这笔付款。');
        store.transaction(() => {
          const latest = store.get(no).snapshot;
          if ((latest?.version ?? 0) !== version && latest?.payment_status !== 'CONFIRMED') {
            throw new DemoError(503, '核实期间订单状态已变化，请稍后重试。');
          }
          if (returnEndpoint) store.applyInsideTransaction(snapshot, 'return');
          else store.receiveInsideTransaction({
            digest: verified.digest, snapshot,
            event: { event_id: verified.eventId, event_type: 'PAYMENT_CONFIRMED' },
          }, 'webhook');
        });
        // Even a repeated success can supersede a slow status=0 projection
        // when a reversal and reconfirmation occurred between manual reads.
        const manual = pending.get(no);
        if (manual) manual.superseded = true;
        response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        response.end(notificationEndpoint ? 'success' : '付款已确认，可返回本机 Demo 页面查看记录。'); return;
      }
      if (!epay && returnEndpoint && request.method === 'GET') {
        response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        response.end('已返回业务网站。请在本机 Demo 页面查看已验签通知或手动查单。'); return;
      }
      if (!epay && notificationEndpoint && request.method === 'POST') {
        const keys = config.webhookSecret;
        if (!keys) throw new DemoError(404, '通知接收未启用。');
        const bytes = await bodyBytes(request, 256 * 1024);
        const headers = new Headers();
        for (const [key, value] of Object.entries(request.headers)) if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(',') : value);
        const verified = verifyWebhook(headers, bytes, keys, config.siteId);
        if (!verified.test) store.receive(verified);
        json(response, 200, { ack: true });
        return;
      }
      const port = request.socket.localPort;
      if (!['127.0.0.1:' + port, 'localhost:' + port].includes(request.headers.host)) throw new DemoError(403, '示例页面仅允许从本机访问。');
      const allowedOrigin = 'http://' + request.headers.host;
      if (request.method === 'POST' && (request.headers.origin !== allowedOrigin || request.headers['x-demo-csrf'] !== csrf)) throw new DemoError(403, '请从本机演示页面发起操作。');
      const assets = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'] };
      if (request.method === 'GET' && Object.hasOwn(assets, request.url)) {
        const [name, type] = assets[request.url];
        const bytes = await readFile(join(directory, 'public', name));
        response.writeHead(200, { 'content-type': type }); response.end(bytes); return;
      }
      if (request.method === 'GET' && request.url === '/demo/state') {
        json(response, 200, { csrf, perpay_url: config.url, protocol: config.protocol ?? 'native', readiness: store.readiness,
          recovering: !epay && Boolean(store.recovery()), pulling: !epay && store.pulling(),
          notifications: Boolean(config.notifyUrl), orders: store.list(), events: store.events() }); return;
      }
      if (request.method === 'POST' && request.url === '/demo/status') {
        const readiness = await checkConnection(config, client);
        if (store.readiness && store.readiness.siteId !== readiness.siteId) throw new DemoError(409, '网站身份变更，请重启示例并检查数据目录。');
        store.readiness = readiness;
        json(response, 200, { readiness }); return;
      }
      if (!epay && request.method === 'POST' && request.url === '/demo/events') {
        const cursor = store.cursor();
        try {
          const anchor = store.recovery() === 'start' ? (await client.listEvents({ start: 'now' })).page.next_cursor : null;
          const page = await client.listEvents({ cursor });
          json(response, 200, store.receivePage(page, cursor, anchor));
        } catch (error) {
          if (!cursor || error.upstreamStatus !== 410 || error.errorCode !== 'cursor_expired') throw error;
          store.expireCursor(cursor);
          throw new DemoError(410, '同步进度已失效。请点「恢复同步」核对历史收款，已完成的任务会保留。');
        }
        return;
      }
      if (request.method === 'POST' && request.url === '/demo/orders') {
        const payload = orderPayload(parseJson(await bodyBytes(request)), config);
        const form = epay ? client.prepareOrder(payload) : undefined;
        if (store.readiness?.accepting === false || store.readiness?.notifications === false) {
          throw new DemoError(409, '网站暂未就绪，请核对接单和通知配置后重新检查接口。');
        }
        const retry = epay && store.get(payload.merchant_order_no);
        store.prepare(payload); // Persist immutable parameters BEFORE a network request.
        json(response, 200, await perform(payload.merchant_order_no, retry ? 'retry' : 'create', form)); return;
      }
      const action = /^\/demo\/orders\/([A-Za-z0-9._-]+)\/(retry|refresh)$/.exec(request.url ?? '');
      if (request.method === 'POST' && action) {
        const payload = parseJson(await bodyBytes(request));
        if (!payload || Array.isArray(payload) || Object.keys(payload).length) throw new DemoError(400, '此操作不接受修改订单参数。');
        json(response, 200, await perform(action[1], action[2])); return;
      }
      throw new DemoError(404, '页面或操作不存在。');
    } catch (error) {
      if (!response.headersSent && !response.destroyed) json(response, error instanceof DemoError ? error.status : 500, { error: error instanceof DemoError ? describeFailure(error) : '示例服务处理失败，请检查本机配置和数据目录。' });
      else response.destroy();
    }
  });
  server.requestTimeout = 15000; server.headersTimeout = 10000;
  return { server, store };
}
if (import.meta.main) {
  try {
    const config = readConfig();
    const client = createDemoClient(config);
    const store = await openDemoStore(config, client);
    const { server } = createDemoServer({ config, client, store });
    server.on('error', error => { console.error(error.code === 'EADDRINUSE' ? '端口已被占用，请修改 DEMO_PORT。' : '示例服务无法启动。'); store.close(); process.exitCode = 1; });
    server.listen(config.port, '127.0.0.1', () => {
      console.log('PerPay 调用端 Demo：http://127.0.0.1:' + config.port);
      console.log('付款后由回调通知更新状态，手动查单仅用于补偿。');
      console.log('创建的是真实收款订单。API 密钥仅保留在后端；示例不会自动付款或发货。');
    });
    let closing = false;
    const close = () => { if (closing) return; closing = true; server.close(() => store.close()); };
    process.on('SIGINT', close); process.on('SIGTERM', close);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
