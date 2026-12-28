// SPDX-License-Identifier: MIT
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const MERCHANT_NO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export class DemoError extends Error {
  constructor(status, message, details = undefined) {
    super(message);
    this.status = status;
    this.upstreamStatus = details?.upstreamStatus ?? null;
    this.retryable = details?.retryable === true;
    this.errorCode = details?.errorCode ?? null;
    this.retryAfter = details?.retryAfter ?? null;
    this.requestId = details?.requestId ?? null;
    this.fields = details?.fields ?? null;
  }
}
export function validateClientId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/.test(value)) throw new Error('请填写 PERPAY_CLIENT_ID，使用业务网站页面显示的客户端 ID。');
  return value;
}
export function checkKey(value, name) {
  const pattern = name === 'PERPAY_API_SECRET' ? /^pp_api_[A-Za-z0-9_-]{43}$/ : /^pp_wh_[A-Za-z0-9_-]{43}$/;
  if (typeof value !== 'string' || !pattern.test(value)) throw new Error('请在 .env 中填写含完整前缀的 ' + name + '。');
  return value;
}
export function validateSiteId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/.test(value)) throw new Error('请填写固定的网站标识 PERPAY_SITE_ID。');
  return value;
}
export function validateKeyId(value) {
  if (!UUID.test(value)) throw new Error('请填写与当前 API 密钥配对的 PERPAY_API_KEY_ID。');
  return value;
}
export function perpayOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('PERPAY_URL 必须是 PerPay 的完整地址。'); }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))) {
    throw new Error('PERPAY_URL 只填写 HTTPS 来源（本机可用 HTTP），不要包含路径、凭据或查询参数。');
  }
  return url.origin;
}
export function signRequest({ secret, clientId, keyId }, method, target, body, now = Date.now(), nonce = randomBytes(24).toString('base64url')) {
  validateClientId(clientId);
  validateKeyId(keyId);
  checkKey(secret, 'PERPAY_API_SECRET');
  if (!['POST', 'GET'].includes(method) || !/^\/api\/v2\/[!-~]+$/.test(target) || /[#\\]|%(?![a-fA-F0-9]{2})/.test(target) ||
      !/^[A-Za-z0-9._-]{16,64}$/.test(nonce)) throw new Error('请求方法、路径或随机数无效。');
  const url = new URL(target, 'https://example.invalid');
  if (url.pathname + url.search !== target) throw new Error('请先固定编码后的请求路径和查询串。');
  const timestamp = String(Math.floor(now / 1000));
  const digest = createHash('sha256').update(body).digest('hex');
  const material = ['perpay:api:v2', clientId, keyId, timestamp, nonce, method, target, digest].join('\n');
  return {
    ...(body.byteLength > 0 ? { 'content-type': 'application/json' } : {}),
    'x-perpay-client-id': clientId, 'x-perpay-key-id': keyId,
    'x-perpay-timestamp': timestamp, 'x-perpay-nonce': nonce,
    'x-perpay-signature': 'v2=' + createHmac('sha256', secret).update(material).digest('hex'),
  };
}
// Copy every fragment before asking the source to produce the next one.
export async function readBytes(stream, maximum, status, message, declared) {
  const hint = Number(declared);
  let bytes = Buffer.alloc(0);
  let size = 0;
  for await (const chunk of stream) {
    const end = size + chunk.byteLength;
    if (end > maximum) throw new DemoError(status, message);
    if (end > bytes.length) {
      // Content-Length can help with allocation, never with enforcement.
      const capacity = !size && Number.isSafeInteger(hint) && hint >= end && hint <= maximum
        ? hint : Math.min(maximum, Math.max(end, 1024, bytes.length * 4));
      const next = Buffer.alloc(capacity);
      bytes.copy(next, 0, 0, size);
      bytes = next;
    }
    bytes.set(chunk, size);
    size = end;
  }
  return bytes.subarray(0, size);
}
export async function responseBytes(response, maximum = 256 * 1024) {
  if (!response.body) throw new DemoError(502, 'PerPay 返回了空响应。');
  return readBytes(response.body, maximum, 502, 'PerPay 响应过大。', response.headers?.get('content-length'));
}
export function validatePage(items, page, events) {
  const { has_more: more, next_cursor: cursor } = page ?? {};
  const validCursor = typeof cursor === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(cursor);
  // The last order page ends the list. An event page always has a resume point.
  if (!Array.isArray(items) || typeof more !== 'boolean' || (more && !items.length) ||
      (events || more ? !validCursor : cursor !== null)) {
    throw new DemoError(502, 'PerPay 返回的分页信息无效。');
  }
}
export class PerPayClient {
  constructor({ url, secret, clientId, keyId, siteId, fetchImpl = fetch, timeout = 10000 }) {
    this.clientId = validateClientId(clientId);
    this.siteId = validateSiteId(siteId);
    this.keyId = validateKeyId(keyId);
    this.origin = perpayOrigin(url);
    this.secret = checkKey(secret, 'PERPAY_API_SECRET');
    this.fetch = fetchImpl; this.timeout = timeout;
  }
  async request(method, target, data) {
    const body = data === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(data), 'utf8');
    try {
      const response = await this.fetch(this.origin + target, {
        method, headers: signRequest(this, method, target, body),
        ...(body.length ? { body } : {}), redirect: 'error', signal: AbortSignal.timeout(this.timeout),
      });
      if (!/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
        throw new DemoError(502, 'PerPay 未返回 JSON，请检查地址和反向代理。', {
          upstreamStatus: response.status,
          retryAfter: response.headers.get('retry-after'),
          requestId: response.headers.get('x-request-id'),
        });
      }
      const payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await responseBytes(response)));
      if (!response.ok) {
        const code = typeof payload?.error?.code === 'string' ? payload.error.code.slice(0, 100) : 'request_failed';
        const message = typeof payload?.error?.hint === 'string' ? payload.error.hint.slice(0, 240) : '请求失败';
        throw new DemoError(502, 'PerPay ' + response.status + ' [' + code + ']：' + message, {
          upstreamStatus: response.status,
          errorCode: code,
          retryable: payload?.error?.retryable,
          retryAfter: response.headers.get('retry-after'),
          requestId: response.headers.get('x-request-id') ?? payload?.request_id ?? null,
          fields: payload?.error?.fields,
        });
      }
      const resource = target.split('?', 1)[0];
      const events = resource === '/api/v2/events';
      const list = events || (method === 'GET' && resource === '/api/v2/orders');
      if (!payload?.data || typeof payload.data !== 'object' || Array.isArray(payload.data) !== list) {
        throw new DemoError(502, 'PerPay 返回的数据格式不正确。');
      }
      const items = Array.isArray(payload.data) ? payload.data : [payload.data];
      if (items.some(item => item?.site_id !== this.siteId)) throw new DemoError(502, 'PerPay 返回了其他网站的数据。');
      if (list) {
        validatePage(items, payload.page, events);
        return { data: payload.data, page: payload.page };
      }
      return payload.data;
    } catch (error) {
      if (error instanceof DemoError) throw error;
      throw new DemoError(502, '无法读取 PerPay 响应。请求可能已处理，请保留原业务单号并重试，不要新建一笔。');
    }
  }
  status() { return this.request('GET', '/api/v2/system/status'); }
  createOrder(payload) { return this.request('POST', '/api/v2/orders', payload); }
  getOrder(id) { return this.request('GET', orderPath(id)); }
  getByMerchantNo(no) { return this.request('GET', orderPath(no, true)); }
  closeOrder(id) { return this.request('POST', orderPath(id) + '/actions/close'); }
  closeByMerchantNo(no) { return this.request('POST', orderPath(no, true) + '/actions/close'); }
  getEvent(id) {
    if (!UUID.test(id)) throw new DemoError(400, '事件 ID 不正确。');
    return this.request('GET', '/api/v2/events/' + id);
  }
  listOrders(query) { return this.request('GET', listPath('orders', query)); }
  listEvents(query) { return this.request('GET', listPath('events', query)); }
}
function orderPath(value, byNumber = false) {
  if (typeof value !== 'string' || !(byNumber ? MERCHANT_NO : UUID).test(value)) throw new DemoError(400, '订单标识无效。');
  return '/api/v2/orders/' + (byNumber ? 'by-merchant-no/' : '') + value;
}
function listPath(resource, query = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value != null) params.set(key, String(value));
  return '/api/v2/' + resource + (params.size ? '?' + params : '');
}
const paymentStatuses = ['UNPAID', 'CONFIRMED', 'DISPUTED'];
export function unknownPaymentStatus(status) {
  return typeof status === 'string' && status.length > 0 && !paymentStatuses.includes(status);
}
const refundStatuses = ['NONE', 'PARTIAL', 'FULL'];
const paymentBases = ['NONE', 'INFERRED', 'MANUAL'];
export function needsPaymentReview(fact) {
  const unknown = (value, known) => typeof value === 'string' && value.length > 0 && !known.includes(value);
  return unknownPaymentStatus(fact?.payment_status) || unknown(fact?.refund_status, refundStatuses) ||
    unknown(fact?.payment_basis, paymentBases);
}
export function validateSnapshot(snapshot) {
  const epay = ['epay_v1', 'epay_v2'].includes(snapshot?.payment_protocol);
  if (!snapshot || typeof snapshot.order_id !== 'string' || typeof snapshot.merchant_order_no !== 'string' ||
    !(epay ? /^[1-9]\d{0,63}$/.test(snapshot.order_id) : UUID.test(snapshot.order_id)) || !MERCHANT_NO.test(snapshot.merchant_order_no) ||
    snapshot.currency !== 'CNY' || !Number.isSafeInteger(snapshot.version) || snapshot.version < 1 ||
    !Number.isSafeInteger(snapshot.requested_amount_cents) || snapshot.requested_amount_cents < 1 || snapshot.requested_amount_cents > 9_999_999_999 ||
    (!(epay && snapshot.payable_amount_cents === null) && (!Number.isSafeInteger(snapshot.payable_amount_cents) || snapshot.payable_amount_cents < 1 || snapshot.payable_amount_cents > 9_999_999_999 || Math.abs(snapshot.payable_amount_cents - snapshot.requested_amount_cents) > 99)) ||
    (snapshot.received_amount_cents !== null && (!Number.isSafeInteger(snapshot.received_amount_cents) ||
      snapshot.received_amount_cents < 0 || snapshot.received_amount_cents > 9_999_999_999)) ||
    (!epay && (snapshot.payment_status === 'UNPAID' ? snapshot.received_amount_cents !== null : !(snapshot.received_amount_cents > 0))) ||
    (!epay && (snapshot.payment_status === 'CONFIRMED' ? !UUID.test(snapshot.confirmed_by_operation_id) : snapshot.confirmed_by_operation_id !== null)) ||
    !paymentStatuses.includes(snapshot.payment_status) || !refundStatuses.includes(snapshot.refund_status)) {
    throw new DemoError(422, '订单数据缺少有效的 ID、金额、状态或版本。');
  }
  return snapshot;
}
function snapshotOf(order, siteId) {
  if (order.site_id !== validateSiteId(siteId) || order.payment_channel !== 'alipay') throw new DemoError(422, '网站或支付渠道不匹配。');
  return validateSnapshot({
    site_id: siteId, order_id: order.order_id, merchant_order_no: order.merchant_order_no, currency: order.currency,
    requested_amount_cents: order.requested_amount_cents, payable_amount_cents: order.payable_amount_cents,
    received_amount_cents: order.received_amount_cents, payment_status: order.payment_status, payment_basis: order.payment_basis,
    confirmed_by_operation_id: order.confirmed_by_operation_id, refund_status: order.refund_status, version: order.order_version,
  });
}
export function orderSnapshot(order, origin, siteId) {
  if (needsPaymentReview(order)) throw new DemoError(422, '收款信息需要核对，请勿自动履约。');
  const snapshot = snapshotOf(order, siteId);
  const checkout = order.checkout;
  const payable = snapshot.payment_status === 'UNPAID' && checkout?.status === 'OPEN';
  let checkoutUrl = null;
  if (payable) {
    const url = URL.parse(checkout.checkout_url);
    if (!url || url.origin !== origin || url.username || url.password || url.search || url.hash || !/^\/checkout\/pct1_[A-Za-z0-9_-]{43}$/.test(url.pathname)) {
      throw new DemoError(502, '收银台地址与配置不符，请核对 PERPAY_URL。');
    }
    checkoutUrl = url.href;
  }
  return { ...snapshot, checkout_url: checkoutUrl, checkout_status: checkout?.status ?? null,
    expires_at: Number.isSafeInteger(checkout?.expires_at_ms) ? new Date(checkout.expires_at_ms).toISOString() : null };
}
export function eventReceipt(event, siteId) {
  if (event?.schema !== 'perpay:event:v2' || event.site_id !== validateSiteId(siteId) || !UUID.test(event.event_id) ||
      !Number.isSafeInteger(event.occurred_at_ms) || typeof event.event_type !== 'string' || !event.event_type) {
    throw new DemoError(422, '通知格式、网站或事件编号不正确。');
  }
  if (event.event_type === 'WEBHOOK_TEST') {
    if (Object.keys(event).some(key => !['schema', 'event_id', 'event_type', 'site_id', 'occurred_at_ms'].includes(key))) {
      throw new DemoError(422, '测试通知不能包含订单。');
    }
    return { event, test: true };
  }
  if (!['PAYMENT_CONFIRMED', 'PAYMENT_DISPUTED'].includes(event.event_type) || needsPaymentReview(event)) {
    return { event, snapshot: null, needsReview: true };
  }
  const snapshot = snapshotOf(event, siteId);
  const confirmed = event.event_type === 'PAYMENT_CONFIRMED';
  if (!UUID.test(event.financial_operation_id) ||
      (confirmed ? snapshot.payment_status !== 'CONFIRMED' || event.confirmed_by_operation_id !== event.financial_operation_id ||
        'reverses_operation_id' in event : snapshot.payment_status !== 'DISPUTED' || !UUID.test(event.reverses_operation_id) ||
        event.financial_operation_id === event.reverses_operation_id)) throw new DemoError(422, '事件类型、收款状态或确认编号不一致。');
  return { event, snapshot, needsReview: false };
}
export function verifyWebhook(headers, bytes, secret, siteId, now = Date.now()) {
  const get = name => headers.get('x-perpay-webhook-' + name);
  const timestamp = get('timestamp'), attempt = get('attempt'), signature = get('signature');
  const deliveryId = get('delivery-id'), eventId = get('event-id');
  if (get('site-id') !== validateSiteId(siteId) || !UUID.test(deliveryId) || !UUID.test(eventId) ||
      !/^[1-9][0-9]{0,11}$/.test(timestamp) || !/^[1-9][0-9]{0,8}$/.test(attempt) ||
      !/^v2=[0-9a-f]{64}(, *v2=[0-9a-f]{64})?$/.test(signature)) throw new DemoError(401, '通知头部无效。');
  const digest = createHash('sha256').update(bytes).digest('hex');
  const material = ['perpay:webhook:v2', siteId, timestamp, deliveryId, eventId, attempt, digest].join('\n');
  const expected = Buffer.from('v2=' + createHmac('sha256', checkKey(secret, 'PERPAY_WEBHOOK_SECRET')).update(material).digest('hex'));
  if (!signature.split(/, */).some(value => timingSafeEqual(expected, Buffer.from(value)))) throw new DemoError(401, '通知签名不正确。');
  if (Math.abs(Math.floor(now / 1000) - Number(timestamp)) > 300) throw new DemoError(503, '通知时间偏差超过五分钟，请校准服务器时间后重试。');
  let event;
  try { event = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new DemoError(400, '通知不是有效的 UTF-8 JSON。'); }
  if (event?.event_id !== eventId) throw new DemoError(422, '正文事件编号与请求头不匹配。');
  return { ...eventReceipt(event, siteId), digest, deliveryId };
}
