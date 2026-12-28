// SPDX-License-Identifier: MIT
const form = document.querySelector('#order-form');
const create = document.querySelector('#create');
const feedback = document.querySelector('#feedback');
const newOrder = document.querySelector('#new-order');
const lookupHint = document.querySelector('#lookup-hint');
const defaultLookup = lookupHint.textContent;
let csrf = null;
let operation = null;
const orderKeys = [];
let eventsSignature = '';
let requested = 0;
let settled = 0;
const protocolNames = { native: '原生 API', epay_v1: '易支付 V1', epay_v2: '易支付 V2' };
const statusHints = {
  site_paused: '网站已暂停接单，请在「基本信息」恢复接单。',
  alipay_accounts_unavailable: '收款账号暂不可用，请检查最近一次查账结果。',
  reconciliation_not_ready: '对账尚未就绪，请稍后再检查。',
};
const labels = { UNPAID: '未确认付款', CONFIRMED: '已确认付款', DISPUTED: '付款存在争议', NONE: '无退款', PARTIAL: '部分退款已登记', FULL: '全额退款已登记', OPEN: '收银台开放', CLOSED: '收银台已关闭', EXPIRED: '收银台已过期', PAYMENT_CONFIRMED: '付款确认', PAYMENT_DISPUTED: '付款争议', REFUND_UPDATED: '退款记录更新', updated: '已更新', same_version: '同版本', ignored_older_version: '已忽略旧版本', ignored_unknown_order: '非本机订单，未处理', ignored_future_event: '已保存未知事件', needs_review: '收款待核对' };
const yuan = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
const money = cents => cents == null ? '未知' : yuan.format(cents / 100);
function element(tag, text, className) { const node = document.createElement(tag); node.textContent = text; if (className) node.className = className; return node; }
let feedbackOrder = null;
function placeFeedback(anchor, order = null) {
  feedbackOrder = order;
  feedback.textContent = '';
  anchor.after(feedback);
}
function report(text, error = false) {
  feedback.classList.toggle('is-error', error);
  feedback.setAttribute('role', error ? 'alert' : 'status');
  feedback.textContent = text;
  feedback.scrollIntoView({ block: 'nearest' });
}
const merchantNo = document.querySelector('#merchant-no');
function validateNumber() {
  merchantNo.setCustomValidity(/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(merchantNo.value)
    ? '' : '请以字母或数字开头，只使用字母、数字、点、下划线和连字符。');
}
merchantNo.addEventListener('input', validateNumber);
function newNumber() {
  merchantNo.value = 'DEMO-' + crypto.randomUUID().replaceAll('-', '');
  validateNumber();
}
async function request(path, payload) {
  const response = await fetch(path, { cache: 'no-store', ...(payload === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'x-demo-csrf': csrf }, body: JSON.stringify(payload) }) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? '操作失败。');
  return data;
}
function orderAction(no, action, text) {
  const button = element('button', text); button.type = 'button'; button.dataset.order = no; button.dataset.action = action;
  button.addEventListener('click', () => operate(button.parentElement, async () => {
    const result = await request('/demo/orders/' + encodeURIComponent(no) + '/' + action, {});
    if (result.checkout_warning) report(result.checkout_warning, true);
    else if (result.disposition === 'needs_review') report('暂时无法确认付款，请核对 PerPay 后台的收款记录。', true);
    else if (result.disposition === 'ignored_older_version') report('查询期间订单已更新，已保留新状态。');
    else report(action === 'retry' ? '已用原单号和原参数重试。' : '已向 PerPay 查询当前状态。');
  }, no));
  return button;
}
function checkoutLink(href, origin) {
  let url;
  try { url = new URL(href); } catch { return null; }
  if (url.username || url.password || url.origin !== origin || !url.pathname.startsWith('/checkout/')) return null;
  const link = element('a', '打开收银台');
  link.href = url.href;
  link.target = '_blank';
  link.rel = 'noreferrer';
  return link;
}
function orderCard(order, origin, expires, now) {
  const item = element('article', '', 'order');
  item.id = 'order-' + order.merchant_order_no;
  item.tabIndex = -1;
  // The saved snapshot predates a pending review and may still show a payment link.
  const snapshot = order.needs_review ? null : order.snapshot;
  const epay = Boolean(snapshot?.payment_protocol);
  const head = element('div', '', 'order-head');
  head.append(element('h3', order.product_name));
  const statuses = element('div', '', 'order-statuses');
  if (order.needs_review) {
    statuses.append(element('span', order.fulfilled_dispute ? '已发货 · 有争议' : '待核对', 'order-status is-pending'));
  } else if (snapshot) {
    const status = labels[snapshot.payment_status] ?? snapshot.payment_status;
    const statusTone = snapshot.payment_status === 'CONFIRMED' ? 'is-confirmed'
      : snapshot.payment_status === 'DISPUTED' ? 'is-disputed'
      : snapshot.payment_status === 'UNPAID' ? 'is-unpaid'
      : 'is-pending';
    statuses.append(element('span', status, 'order-status ' + statusTone));
    if (snapshot.refund_status && snapshot.refund_status !== 'NONE') {
      statuses.append(element('span', labels[snapshot.refund_status] ?? snapshot.refund_status, 'order-status is-refund'));
    }
  } else {
    statuses.append(element('span', '尚未收到下单结果', 'order-status is-pending'));
  }
  head.append(statuses);
  item.append(head);

  const moneyRow = element('div', '', 'order-money');
  if (snapshot) {
    const received = !epay && snapshot.received_amount_cents != null;
    const amount = element('p', '', 'order-amount');
    amount.append(
      element('span', epay ? '原价 ' : received ? '实收 ' : '应付 ', 'order-amount-label'),
      element('strong', money(epay ? order.amount_cents : snapshot.received_amount_cents ?? snapshot.payable_amount_cents), 'order-amount-value'),
    );
    moneyRow.append(amount);
    if (received) moneyRow.append(element('p', '应付 ' + money(snapshot.payable_amount_cents), 'order-amount-sub'));
  }
  if (!epay) moneyRow.append(element('p', '原价 ' + money(order.amount_cents), 'order-amount-sub'));
  item.append(moneyRow);

  const meta = element('div', '', 'order-meta');
  const identity = element('div', '', 'order-meta-row');
  const idWrap = element('p', '', 'order-id-wrap');
  idWrap.append(element('span', '单号 ', 'order-meta-label'), element('span', order.merchant_order_no, 'id'));
  identity.append(idWrap);
  if (snapshot) identity.append(element('p', (epay ? '本地版本 ' : '版本 ') + snapshot.version, 'order-version'));
  meta.append(identity);
  if (snapshot) {
    const source = snapshot.source === 'sync' ? '补拉收款事件'
      : snapshot.source === 'return' ? '浏览器回跳后查单'
      : snapshot.source === 'webhook' ? (epay && !snapshot.notification_received_at ? '旧版记录，未区分回跳与通知' : '已验签通知')
      : 'PerPay 服务端响应';
    const provenance = element('div', '', 'order-meta-row order-provenance');
    provenance.append(element('p', '来源：' + source, 'order-source'));
    if (snapshot.return_received_at) provenance.append(element('p', '浏览器回跳 ' + new Date(snapshot.return_received_at).toLocaleString(), 'order-time muted'));
    if (snapshot.notification_received_at) provenance.append(element('p', '收到异步通知 ' + new Date(snapshot.notification_received_at).toLocaleString(), 'order-time muted'));
    meta.append(provenance);
  }
  item.append(meta);

  if (snapshot) {
    if (!snapshot.notification_received_at && snapshot.return_received_at) {
      item.append(element('p', '尚未收到异步通知，请核对通知地址。', 'order-note is-warn'));
    }
    if (snapshot.payment_status === 'UNPAID' && snapshot.checkout_status !== 'OPEN') {
      item.append(element('p', labels[snapshot.checkout_status] ?? '收银台状态暂时未知，请稍后手动查单。', 'order-note muted'));
    } else if (snapshot.payment_status === 'UNPAID' && snapshot.expires_at && expires <= now) {
      item.append(element('p', labels.EXPIRED, 'order-note muted'));
    }
  }
  if (order.note) item.append(element('p', '备注 ' + order.note, 'order-note muted'));
  if (!order.notifications) item.append(element('p', '此旧订单没有回调地址，需手动查单。', 'order-note muted'));
  if (order.last_error) item.append(element('p', order.last_error, 'error'));
  const actions = element('div', '', 'actions');
  if (snapshot?.checkout_url && snapshot.payment_status === 'UNPAID' && snapshot.checkout_status === 'OPEN' && (!snapshot.expires_at || expires > now)) {
    const link = checkoutLink(snapshot.checkout_url, origin);
    if (link) actions.append(link);
  }
  const lookup = orderAction(order.merchant_order_no, 'refresh', '手动查单');
  actions.append(lookup);
  if (!snapshot && !order.needs_review) {
    lookup.classList.add('primary');
    actions.append(orderAction(order.merchant_order_no, 'retry', '按原参数重试'));
  }
  item.append(actions);
  if (feedbackOrder === order.merchant_order_no) item.append(feedback);
  return item;
}
function renderOrders(orders, origin) {
  const container = document.querySelector('#orders');
  const active = document.activeElement;
  const focused = active?.closest('.order');
  const now = Date.now();
  // Compare each of the 30 positions independently. Expiry may change without a new snapshot.
  orders.forEach((order, index) => {
    const expires = Date.parse(order.snapshot?.expires_at);
    const key = JSON.stringify([origin, order, expires > now]);
    if (orderKeys[index] === key) return;
    const item = orderCard(order, origin, expires, now);
    const previous = container.children[index];
    if (previous) previous.replaceWith(item);
    else container.append(item);
    orderKeys[index] = key;
  });
  if (orders.length < orderKeys.length) {
    while (container.childElementCount > orders.length) container.lastElementChild.remove();
    if (!orders.length) container.append(element('p', '暂无订单。', 'empty'));
    orderKeys.length = orders.length;
  }
  if (feedbackOrder && !feedback.isConnected) lookupHint.after(feedback);
  if (!focused || active.isConnected) return;
  const item = document.getElementById(focused.id);
  if (active === focused) item?.focus({ preventScroll: true });
  else if (active.tagName === 'A') item?.querySelector('a')?.focus();
  else item?.querySelector(`[data-action="${active.dataset.action}"]`)?.focus();
}
function renderState(state, completed) {
  csrf = state.csrf;
  const ready = state.readiness;
  const epay = state.protocol && state.protocol !== 'native';
  const syncHint = document.querySelector('#sync-hint');
  document.querySelector('#sync').hidden = Boolean(epay);
  if (syncHint) syncHint.hidden = Boolean(epay);
  document.querySelector('#sync').textContent = state.recovering ? '恢复同步' : state.pulling ? '继续补拉' : '补拉事件';
  if (syncHint && !epay) {
    syncHint.dataset.idle ??= syncHint.textContent;
    syncHint.textContent = state.pulling ? '本轮尚未同步完，发货任务已暂停。请继续同步。' : syncHint.dataset.idle;
  }
  document.querySelector('#connection').textContent = (protocolNames[state.protocol] ?? '原生 API') + ' · ' + state.perpay_url +
    (ready ? ' · 身份验证通过' : '');
  document.querySelector('#note-label').textContent = epay ? '备注（可选，仅本机）' : '订单备注（可选，发送给 PerPay）';
  document.querySelector('#notification-hint').textContent = epay
    ? '易支付返回订单原价。实收金额请在 PerPay 后台核对。'
    : ready?.notifications === false ? '请配置回调域名和通知密钥，并开启回调通知。'
    : ready?.notifications ? '回调已启用。收到付款通知并验签后，订单状态自动更新。'
    : '收到付款通知并验签后，订单状态自动更新。';
  lookupHint.textContent = epay
    ? '每 5 秒刷新本机记录。易支付仅通知收款成功，撤销后须手动查单。已发货请联系站长核对。'
    : defaultLookup;
  const blocked = ready?.accepting === false || ready?.notifications === false;
  const status = document.querySelector('#readiness');
  status.classList.toggle('error', Boolean(blocked));
  status.textContent = blocked ? ((ready.accepting ? '' : statusHints[ready.code] ?? '网站暂未就绪。') + '修正后请重新检查接口。已有订单仍可查单。')
    : ready?.accepting === true ? (epay ? '接单开关已开启。' : '网站可接单。') : '未取得网站接单状态。';
  renderOrders(state.orders, state.perpay_url);
  const signature = JSON.stringify(state.events);
  if (signature !== eventsSignature) {
    const list = document.querySelector('#events');
    const empty = document.querySelector('#events-empty');
    list.replaceChildren();
    for (const event of state.events) list.append(element('li', (labels[event.event_type] ?? event.event_type) + ' · ' + event.merchant_order_no + ' · 版本 ' + event.order_version + ' · ' + (event.disposition === 'reconfirmed' ? '争议后已重新确认' : labels[event.disposition] ?? event.disposition)));
    list.hidden = !state.events.length;
    if (empty) empty.hidden = Boolean(state.events.length);
    eventsSignature = signature;
  }
  create.disabled = Boolean(operation) || blocked;
  if (completed?.revealOrder) {
    const order = document.getElementById('order-' + completed.revealOrder);
    if (!order) {
      report('这笔订单不在最近 30 笔记录中，请用商户单号在 PerPay 后台查看。');
    } else if (document.activeElement === completed.focus) {
      order.focus({ preventScroll: true });
      order.scrollIntoView({ block: 'nearest' });
    }
  }
}
async function refresh(quiet = false) {
  const id = ++requested;
  const state = await request('/demo/state').catch(() => null);
  // Even slow polls may finish an action. Never roll back a newer result or its feedback.
  if (id <= settled) return;
  settled = id;
  const completed = operation?.done ? operation : null;
  if (completed) {
    operation = null;
    newOrder.disabled = false;
  }
  if (state) renderState(state, completed);
  else if (completed || (!quiet && !operation)) {
    create.disabled = true;
    report('无法连接本机示例服务，请检查运行状态。', true);
  }
}
async function operate(anchor, action, order = null) {
  if (operation) return;
  placeFeedback(anchor, order);
  create.disabled = newOrder.disabled = true;
  operation = { focus: document.activeElement, done: false };
  try {
    const result = await action();
    operation.revealOrder = result?.merchant_order_no;
  } catch (error) {
    report(error.message, true);
  }
  // Only a state request started after the action may show its result.
  settled = requested;
  operation.done = true;
  await refresh();
}
form.addEventListener('submit', event => {
  event.preventDefault(); const data = new FormData(form);
  void operate(create, () => request('/demo/orders', {
    merchant_order_no: data.get('merchant_order_no'), product_name: data.get('product_name'),
    amount: data.get('amount'), note: data.get('note'), confirm_real_payment: data.has('confirm_real_payment'),
  }));
});
newOrder.addEventListener('click', event => {
  newNumber();
  form.elements.confirm_real_payment.checked = false;
  placeFeedback(event.currentTarget);
  report('已更换商户单号。重试请在原订单下操作。');
});
document.querySelector('#reload').addEventListener('click', () => operate(document.querySelector('#readiness'), async () => {
  await request('/demo/status', {});
  report('已重新检查接口。');
}));
document.querySelector('#sync').addEventListener('click', event => operate(event.currentTarget, async () => {
  const result = await request('/demo/events', {});
  report(`本次核对 ${result.count} 条事件。` + (result.review ? `有 ${result.review} 笔收款需要人工核对。` : '')
    + (result.fulfilled_disputes ? `其中 ${result.fulfilled_disputes} 笔已发货后发生争议。` : '')
    + (result.more ? '请继续同步，直到核对完成。' : '已核对到本轮末尾。'), Boolean(result.review));
}));
newNumber();
void refresh();
setInterval(() => {
  if (!document.hidden && (!operation || operation.done)) void refresh(true);
}, 5000);
