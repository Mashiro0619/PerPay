<!-- SPDX-License-Identifier: MIT -->

# 原生 API 快速接入

适用于 PerPay 2.0 的 Native v2 和 Webhook v2。使用 1.2.x 请看[对应版本指南](https://github.com/Mashiro0619/PerPay/blob/v1.2.1/docs/integration-quickstart.md)。已有易支付插件可直接看[易支付接入](epay-integration.md)。

## 1. 准备网站

进入 **业务网站 → 接入与设置**。以下示例需要接收付款通知。

1. 在「接口接入 → 原生 API」查看当前的 API 签名密钥和回调通知密钥，缺少时再生成。从 1.2.x 升级后请重新下载 v2 配置，同时更新调用端和通知接收端，旧凭据已失效。
2. 在「基本信息」填写回调通知域名（如 `https://shop.example.com`），打开「启用回调通知」并保存。需要浏览器回跳时再登记付款回跳域名。
3. 回到「接口接入」，展开「私有配置（含密钥）」，填入带路径的异步通知 URL，下载配置并保存到商户后端。

也可以直接[启动 Node 示例](../examples/node-client/README.md)。示例会使用该网站的收款码，真实付款不会自动退款。

| 后端变量 | 对应内容 |
| --- | --- |
| `PERPAY_URL` | PerPay 来源，如 `https://pay.example.com` |
| `PERPAY_SITE_ID` | 固定网站编号，用于核对站点归属 |
| `PERPAY_CLIENT_ID` | 当前接入标识。初始值可能和网站编号相同 |
| `PERPAY_API_KEY_ID`、`PERPAY_API_SECRET` | API 密钥编号和完整的 `pp_api_` 密钥 |
| `PERPAY_WEBHOOK_SECRET` | 完整的 `pp_wh_` 通知密钥，仅接收端使用 |
| `DEMO_NOTIFY_URL` | 下单时传入的完整通知地址，如 `https://shop.example.com/webhooks/perpay`。省略时该笔订单不会发送回调 |

不要把私有配置放进前端、公开目录或聊天记录。需要分享字段格式时下载脱敏模板。

## 2. 核对身份

使用 Node.js 24.15+（24.x）。从与服务端同版本的[商户示例](../examples/node-client/README.md#获取示例文件)取出 [perpay.mjs](../examples/node-client/perpay.mjs)，把本节代码保存为同目录的 `check.mjs`。只需这两个文件和后台下载的原生配置，无需安装依赖。其他语言先用[固定向量](signature-vectors.md)核对签名。

```js
import { PerPayClient } from './perpay.mjs';

const env = process.env;
const client = new PerPayClient({
  url: env.PERPAY_URL,
  siteId: env.PERPAY_SITE_ID,
  clientId: env.PERPAY_CLIENT_ID,
  keyId: env.PERPAY_API_KEY_ID,
  secret: env.PERPAY_API_SECRET,
});
const status = await client.status();
if (status.client_id !== env.PERPAY_CLIENT_ID) throw Error('接入标识不一致');
if (status.status !== 'ready' && status.code !== 'site_paused') {
  throw Error(status.code ?? '网站未就绪');
}
console.log('网站身份已核对', status.status, status.code);
```

进入这两个文件所在的目录，把配置路径换成实际路径后运行。

```sh
node --env-file="/安全目录/下载的配置.env" check.mjs
```

客户端会核对 `site_id`。升级时保持暂停接单，看到 `not_ready / site_paused` 属于预期。先查一笔能识别来源的原生订单，按第 5 节验证通知，在第 6 节保存补拉起点，再恢复接单。恢复后重新运行身份检查，确认输出为 `ready` 才能下单。

核对 1.2.x 旧单时，易支付订单仍走易支付。其他旧单有原生通知地址或付款回跳地址时，所属网站能用 v2 查到。两者都没有的旧单只在后台核对。

## 3. 创建并打开收银台

确认可以接单后，再将以下片段接到上面的代码后运行。下面的两个标识代表一笔固定的示例订单。正式接入时，在请求前把商户单号、幂等键和全部参数存入本地业务库。

```js
if (status.status !== 'ready') throw Error(status.code ?? '网站未就绪');
if (!status.notifications_enabled) throw Error('请在基本信息中启用回调通知');
if (!env.DEMO_NOTIFY_URL?.trim()) throw Error('请配置完整的 DEMO_NOTIFY_URL');
const request = {
  merchant_order_no: 'SHOP.801-001',
  idempotency_key: 'pay.SHOP.801-001',
  product_name: '月度订阅',
  amount_cents: 8000,
  notify_url: env.DEMO_NOTIFY_URL,
  metadata: { plan: 'monthly' },
};
const order = await client.createOrder(request);
if (order.payment_status === 'UNPAID' && order.checkout.status === 'OPEN'
    && order.checkout.checkout_url) {
  console.log('应付金额（分）', order.payable_amount_cents);
  // 仅把这个地址返回给这笔订单的买家。
  const checkoutUrl = order.checkout.checkout_url;
}
```

原价 80 元对应 8000 分。站点减 1 分后，`payable_amount_cents` 为 7999。买家按 79.99 元付款。查单或回调中的 `received_amount_cents` 是实际认领的钱，管理员可按凭证[确认差额](../USAGE.md#支付宝流水与人工对账)。

## 4. 查单与关单

- 请求超时先用 `await client.getByMerchantNo(request.merchant_order_no)` 查单。确认没有创建后，用原参数重试。每次请求由客户端重新签名。
- 拿到 PerPay 订单编号后可用 `await client.getOrder(order.order_id)` 查证当前状态。浏览器回跳只引导买家返回，不能据此发货。
- 仍未付款时可调用 `client.closeOrder(order.order_id)` 或 `client.closeByMerchantNo(request.merchant_order_no)` 关闭付款入口。若提示已收款或有争议，重新查单。
- 查历史订单用 `client.listOrders({ limit: 50 })`，按创建时间分页。查单个事件用 `client.getEvent(eventId)`。收款变化用下面的事件补拉。

## 5. 验签与回复 ACK

接收端使用 POST 原始正文和原始请求头。限制正文为 128 KiB，拒绝重复的签名相关头，再把 HTTP 头转成 `Headers`。不要先经过 JSON 中间件。下面的 `store` 使用已登记业务订单的 [DemoStore](../examples/node-client/store.mjs)，完整 HTTP 实现见 [server.mjs](../examples/node-client/server.mjs)。

```js
import { verifyWebhook } from './perpay.mjs';

function receive(headers, rawBytes, store) {
  const verified = verifyWebhook(headers, rawBytes, process.env.PERPAY_WEBHOOK_SECRET,
    process.env.PERPAY_SITE_ID);
  if (!verified.test) store.receive(verified);
  return Response.json({ ack: true }, { status: 200 });
}
```

让公网 HTTPS 接收路径能处理 POST 后，在「接口接入 → 测试通知」填写与 `DEMO_NOTIFY_URL` 相同的地址。确认接收端用当前密钥验签成功、后台显示签收。`WEBHOOK_TEST` 不涉及真实订单。

对业务消息，事务内核对订单、原价、币种和版本，按实例、固定网站编号和事件号去重。确认时创建唯一履约任务，争议时暂停未执行的任务，已完成的权益不能因重新确认再次发放。未知事件先可靠保存，交给人工核对。

事务成功后才回复 HTTP 200 和 `{"ack":true}`。重复事件也要签收。数据库暂不可用时返回 `503`，验签失败不能签收。详见[回调验签、密钥轮换和乱序处理](development/native-v2/README.md#通知验签与履约)。

## 6. 补拉漏掉的通知

新接入或从 1.2.x 切换到 v2 时，在开始接单前取一次同步起点。已有有效游标时继续使用它，不要重新取起点。

```js
const start = await client.listEvents({ start: 'now' });
const cursor = start.page.next_cursor;
```

把 `cursor` 存入商户数据库，保留已有收件和履约记录。核对本地未结单后，用 `await client.listEvents({ cursor })` 追赶新增事件。

Node 示例为方便核对历史，首次补拉时不传参数，从可见历史开始。读到历史事件时仍须按已有记录去重。

整页事件和新游标在同一事务提交。`page.has_more` 为真时继续读。空页也保存事件游标。收到 `410 cursor_expired` 后另存新起点，核对断点期间的订单，保留旧进度和收件记录。不要从头重放发货任务。

### 已接入 v2 后升级 PerPay

保留商户单号、幂等键、收件记录、已发货记录和补拉游标。升级后用原凭据核对身份，查一笔升级前的订单，从保存的游标继续补拉。创建结果不明时先按原商户单号查证。不要重新取 `start=now`，否则会跳过停机期间未处理的事件。

可以忽略新增的展示字段。收到陌生的付款、退款状态或确认依据时，暂停该单的自动发货，核对后再恢复。遇到同一版本的金额或付款结论冲突，保留原记录并暂停处理。详见[升级兼容规则](development/native-v2/README.md#2x-升级兼容)。

[所有字段和限制](development/native-v2/README.md) · [错误码与重试](integration-errors.md) · [OpenAPI](../openapi.yaml) · [工具接入](agent-integration.md)
