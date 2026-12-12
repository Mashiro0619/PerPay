// SPDX-License-Identifier: MIT
const form = document.querySelector('#order-form');
const create = document.querySelector('#create');
const feedback = document.querySelector('#feedback');
let csrf = null;
let busy = false;
let ordersSignature = '';
let eventsSignature = '';
let refreshId = 0;
const protocolNames = { native: '原生 API', epay_v1: '易支付 V1', epay_v2: '易支付 V2' };
const statusHints = {
  site_paused: '网站已暂停接单，请在「基本信息」恢复接单。',
  alipay_accounts_unavailable: '收款账号暂不可用，请检查最近一次查账结果。',
  reconciliation_not_ready: '对账尚未就绪，请稍后再检查。',
};
const labels = { UNPAID: '未确认付款', CONFIRMED: '已确认付款', DISPUTED: '付款存在争议', NONE: '无退款', PARTIAL: '部分退款已登记', FULL: '全额退款已登记', OPEN: '收银台开放', CLOSED: '收银台已关闭', EXPIRED: '收银台已过期', PAYMENT_CONFIRMED: '付款确认', PAYMENT_DISPUTED: '付款争议', REFUND_UPDATED: '退款记录更新', updated: '已更新', same_version: '同版本', ignored_older_version: '已忽略旧版本', ignored_unknown_order: '非本机订单，未处理', ignored_future_event: '已忽略未来事件类型' };
const money = cents => cents == null ? '未知' : new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' }).format(cents / 100);
function element(tag, text, className) { const node = document.createElement(tag); node.textContent = text; if (className) node.className = className; return node; }
function report(text, error = false) { feedback.textContent = text; feedback.classList.toggle('is-error', error); feedback.setAttribute('role', error ? 'alert' : 'status'); }
function newNumber() { document.querySelector('#merchant-no').value = 'DEMO-' + crypto.randomUUID().replaceAll('-', ''); }
async function request(path, payload) {
  const response = await fetch(path, { cache: 'no-store', ...(payload === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'x-demo-csrf': csrf }, body: JSON.stringify(payload) }) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? '操作失败。');
  return data;
}
function orderAction(no, action, text) {
  const button = element('button', text); button.type = 'button'; button.dataset.order = no; button.dataset.action = action;
  button.addEventListener('click', () => operate(async () => {
    const result = await request('/demo/orders/' + encodeURIComponent(no) + '/' + action, {});
    if (result.checkout_warning) report(result.checkout_warning, true);
    else if (result.disposition === 'ignored_older_version') report('查询期间订单已更新，已保留新状态。');
    else report(action === 'retry' ? '已用原单号和原参数重试。' : '已向 PerPay 查询当前状态。');
  }));
  return button;
}
function renderOrders(orders, origin) {
  const container = document.querySelector('#orders');
  const active = document.activeElement;
  const focus = active?.dataset.order ? { no: active.dataset.order, action: active.dataset.action } : null;
  container.replaceChildren();
  if (!orders.length) container.append(element('p', '本机还没有订单记录。', 'empty'));
  for (const order of orders) {
    const item = element('article', '', 'order');
    item.append(element('h3', order.product_name), element('p', order.merchant_order_no, 'id'));
    const snapshot = order.snapshot;
    item.append(element('p', '请求金额 ' + money(order.amount_cents) + (snapshot ? snapshot.payment_protocol ? ' · 实际应付以收银台为准' : ' · 实际应付 ' + money(snapshot.payable_amount_cents) : ' · 尚未取得订单响应')));
    if (snapshot) {
      const epay = Boolean(snapshot.payment_protocol);
      const status = labels[snapshot.payment_status] ?? snapshot.payment_status;
      const amount = !epay && snapshot.received_amount_cents != null ? ' · 实收 ' + money(snapshot.received_amount_cents) : '';
      const refund = snapshot.refund_status && snapshot.refund_status !== 'NONE' ? ' · ' + labels[snapshot.refund_status] : '';
      item.append(element('p', status + amount + refund + (epay ? ' · 本地版本 ' : ' · 版本 ') + snapshot.version));
      const source = snapshot.source === 'return' ? '浏览器回跳后查单'
        : snapshot.source === 'webhook' ? (epay && !snapshot.notification_received_at ? '旧版记录，未区分回跳与通知' : '已验签通知')
        : 'PerPay 服务端响应';
      item.append(element('p', '来源：' + source, 'muted'));
      if (snapshot.return_received_at) item.append(element('p', '浏览器回跳 ' + new Date(snapshot.return_received_at).toLocaleString(), 'muted'));
      if (snapshot.notification_received_at) item.append(element('p', '收到异步通知 ' + new Date(snapshot.notification_received_at).toLocaleString(), 'muted'));
      else if (snapshot.return_received_at) item.append(element('p', '尚未收到异步通知，请核对通知地址。', 'muted'));
      if (snapshot.payment_status === 'UNPAID' && snapshot.checkout_status !== 'OPEN') {
        item.append(element('p', labels[snapshot.checkout_status] ?? '收银台状态暂时未知，请稍后手动查单。', 'muted'));
      } else if (snapshot.payment_status === 'UNPAID' && snapshot.expires_at && Date.parse(snapshot.expires_at) <= Date.now()) {
        item.append(element('p', labels.EXPIRED, 'muted'));
      }
    }
    if (order.note) item.append(element('p', '备注 ' + order.note, 'muted'));
    if (!order.notifications) item.append(element('p', '此旧订单没有回调地址，需手动查单；新订单会使用当前回调配置。', 'muted'));
    if (order.last_error) item.append(element('p', order.last_error, 'error'));
    const actions = element('div', '', 'actions');
    if (snapshot?.checkout_url && snapshot.payment_status === 'UNPAID' && snapshot.checkout_status === 'OPEN' && (!snapshot.expires_at || Date.parse(snapshot.expires_at) > Date.now())) {
      const url = new URL(snapshot.checkout_url);
      if (url.origin === origin && url.pathname.startsWith('/checkout/')) {
        const link = element('a', '打开收银台'); link.href = url.href; link.target = '_blank'; link.rel = 'noreferrer'; actions.append(link);
      }
    }
    if (!snapshot) {
      actions.append(orderAction(order.merchant_order_no, 'retry', '按原参数重试创建'));
    }
    actions.append(orderAction(order.merchant_order_no, 'refresh', '手动查单'));
    item.append(actions); container.append(item);
  }
  if (focus) Array.from(container.querySelectorAll('button')).find(button => button.dataset.order === focus.no && button.dataset.action === focus.action)?.focus();
}
async function refresh() {
  const id = ++refreshId;
  const state = await request('/demo/state');
  if (id !== refreshId) return;
  csrf = state.csrf;
  const ready = state.readiness;
  const epay = state.protocol && state.protocol !== 'native';
  document.querySelector('#connection').textContent = (protocolNames[state.protocol] ?? '原生 API') + ' · ' + state.perpay_url +
    (ready ? ' · 身份验证通过' : '');
  document.querySelector('#note-label').textContent = epay ? '本机备注（可选，不发送给 PerPay）' : '订单备注（可选，发送给 PerPay）';
  document.querySelector('#notification-hint').textContent = epay
    ? '易支付只提供接单开关。回调地址已填，实际送达请用业务订单验证。'
    : ready?.notifications === false ? '网站通知未就绪，请配置回调域名、通知密钥并启用通知。'
    : ready?.notifications ? '网站已启用通知。收到付款通知并验签后，订单状态自动更新。'
    : '收到付款通知并验签后，订单状态自动更新。请用业务订单核对回调。';
  if (epay) document.querySelector('#lookup-hint').textContent = '每 5 秒刷新本地记录。易支付只通知成功，撤销后须手动查单，已交付的订单请联系站长核对。';
  const blocked = ready?.accepting === false || ready?.notifications === false;
  const status = document.querySelector('#readiness');
  status.classList.toggle('error', Boolean(blocked));
  status.textContent = blocked ? ((ready.accepting ? '' : statusHints[ready.code] ?? '网站暂未就绪。') + '调整后请重新检查接口，已有订单仍可查单。')
    : ready?.accepting === true ? (epay ? '网站接单开关已开启。' : '网站可接单。') : '未取得网站接单状态。';
  // Unchanged polling must not replace focused controls. No upstream polling is automatic.
  const signature = JSON.stringify(state.orders) + state.orders.map(order => Date.parse(order.snapshot?.expires_at) > Date.now()).join();
  if (signature !== ordersSignature) { renderOrders(state.orders, state.perpay_url); ordersSignature = signature; }
  if (JSON.stringify(state.events) !== eventsSignature) {
    const list = document.querySelector('#events'); list.replaceChildren();
    for (const event of state.events) list.append(element('li', (labels[event.event_type] ?? event.event_type) + ' · ' + event.merchant_order_no + ' · 版本 ' + event.order_version + ' · ' + (event.disposition === 'reconfirmed' ? '争议后已重新确认' : labels[event.disposition] ?? event.disposition)));
    if (!state.events.length) list.append(element('li', '尚未接到通知。', 'muted'));
    eventsSignature = JSON.stringify(state.events);
  }
  create.disabled = busy || Boolean(blocked);
}
async function operate(action) {
  if (busy) return;
  busy = true; create.disabled = true;
  document.querySelector('#new-order').disabled = true;
  try { await action(); } catch (error) { report(error.message, true); }
  finally {
    busy = false; document.querySelector('#new-order').disabled = false;
    try { await refresh(); } catch { report('本机示例服务暂时不可用，请确认终端仍在运行。', true); }
  }
}
form.addEventListener('submit', event => {
  event.preventDefault(); const data = new FormData(form);
  void operate(async () => {
    await request('/demo/orders', { merchant_order_no: data.get('merchant_order_no'), product_name: data.get('product_name'), amount: data.get('amount'), note: data.get('note'), confirm_real_payment: data.has('confirm_real_payment') });
    report('订单已创建。打开收银台付款，收到回调后这里会自动更新。');
  });
});
document.querySelector('#new-order').addEventListener('click', () => { newNumber(); form.elements.confirm_real_payment.checked = false; report('已更换业务单号。之前的订单仍在本机记录中，重试请使用原订单的按钮。'); });
document.querySelector('#reload').addEventListener('click', () => operate(async () => {
  await request('/demo/status', {});
  report('已更新网站接单和通知配置。');
}));
newNumber(); void refresh().catch(() => report('无法连接本机示例服务，请确认终端仍在运行。', true));
setInterval(() => { if (!document.hidden && !busy) void refresh().catch(() => {}); }, 5000);
