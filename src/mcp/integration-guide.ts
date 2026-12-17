// SPDX-License-Identifier: MIT
import { APP_VERSION } from "../version.ts";

const docs = "https://github.com/Mashiro0619/PerPay/blob/v" + APP_VERSION;
const references = APP_VERSION.includes("-")
  ? "开发版请使用随源码提供的 USAGE.md、openapi.yaml、examples/node-client 和 docs/epay-integration.md。"
  : `- [原生 API 与通知](${docs}/USAGE.md)
- [接口契约](${docs}/openapi.yaml)
- [Node.js 示例](${docs}/examples/node-client/README.md)
- [易支付 V1/V2](${docs}/docs/epay-integration.md)`;
export const integrationIndex = `# PerPay ${APP_VERSION}

> 自部署的支付宝个人收款系统。商户从后端接入，收银台由 PerPay 提供。

- [本实例接入指南](/llms-full.txt)
${references}

只使用网站管理员提供的后端凭据。不要将密钥发给模型、写入前端或提交到仓库。
`;

export const integrationGuide = integrationIndex + `
## Native v2

业务后端配置 PERPAY_URL、PERPAY_SITE_ID（固定）、PERPAY_CLIENT_ID（可改）、
PERPAY_API_KEY_ID、PERPAY_API_SECRET 和 PERPAY_WEBHOOK_SECRET。
密钥使用包含 pp_api_ 或 pp_wh_ 前缀的完整 UTF-8 字符串。两者不可互换。
请求只访问配置好的实例来源，不跟随重定向。

- GET /api/v2/system/status 先核对 data.site_id 和 data.client_id。
- POST /api/v2/orders 发送 JSON。先在本地保存商户单号、幂等键和原价。
  示例 {"merchant_order_no":"ORDER-801","idempotency_key":"ORDER-801","product_name":"月度订阅","amount_cents":8000}
  推送需添加 notify_url，浏览器回跳用 return_url，分别匹配后台允许的 HTTPS 来源。
  可选 channel 为 alipay，expires_in_seconds 为 60 至 1800 的整数。metadata 最多 20 对字符串，合计 4096 字节。
- GET /api/v2/orders/{orderId} 或 GET /api/v2/orders/by-merchant-no/{merchantOrderNo} 查单。
  给上述任一路径追加 /actions/close 并发送空正文 POST 可关闭未付订单。
- GET /api/v2/orders 按创建时间倒序，GET /api/v2/events 按事件写入顺序，两者用 limit、cursor 翻页。
  GET /api/v2/events/{eventId} 查事件。
- 每个商户订单绑定一个稳定的业务单号和幂等键。超时先查单，重试沿用原参数，重新签名。
  为收银台分配的价格可能比原价高或低。所有金额为整数分。签名用 Unix 秒，业务时间用 Unix 毫秒。
  只有 payment_status=UNPAID 且 checkout.status=OPEN 时才展示 checkout.checkout_url。
  应付看 payable_amount_cents，实收看 received_amount_cents。商品原价用 requested_amount_cents 核对。

## 签名与验签

按顺序用单个 LF 连接各行，末尾不加 LF。正文摘要为原始字节的 SHA-256 小写十六进制。
签名为 v2= 加 HMAC-SHA256 小写十六进制。签名时间前后允许 300 秒。

API 用 PERPAY_API_SECRET。下面的 X-PerPay-* 都要作为请求头发送，签名原文只取头部的值。
1. perpay:api:v2
2. X-PerPay-Client-Id
3. X-PerPay-Key-Id
4. X-PerPay-Timestamp
5. X-PerPay-Nonce，每次生成新的 UUIDv4
6. 大写方法
7. 最终路径和原始查询串，保留顺序和转义
8. 正文摘要，GET 和关单使用零字节

将签名写入 X-PerPay-Signature。请求错误读取 error.code、error.hint、error.retryable 和顶层 request_id。

通知用 PERPAY_WEBHOOK_SECRET。以下请求头均有 X-PerPay-Webhook- 前缀。
1. perpay:webhook:v2
2. Site-Id
3. Timestamp
4. Delivery-Id
5. Event-Id
6. Attempt
7. 正文摘要

先用原始字节验签，通过后再解析。Signature 可包含一到两个逗号分隔的 v2= 签名，
与本地密钥计算出的值恒定时间比较，任一匹配即可。核对配置、请求头和事件中的网站 ID 及事件号。
WEBHOOK_TEST 只签收，不创建交易。业务事件使用 perpay:event:v2。
在同一事务保存事件、更新订单和创建唯一履约任务，然后以 HTTP 200、application/json 回复 {"ack":true}。
同一网站按 event_id 去重，重复成功接收仍签收。查单和通知按 order_version 合并，旧版本不能覆盖当前状态。
PAYMENT_CONFIRMED 仅在状态为 CONFIRMED，确认号 confirmed_by_operation_id 等于 financial_operation_id，
且网站、单号、订单 ID、CNY 币种和原价都与本地一致时才可履约。切勿用浏览器回跳作为付款依据。
PAYMENT_DISPUTED 暂停未完成任务，已履约的交由商户核对。重新确认也不得重复履约。
未知订单、类型或状态先保存待核对。

## 补拉与验收

首次用 GET /api/v2/events?start=now 保存起点，核对本地未结单，再用 cursor 追赶。
每页事件与 page.next_cursor 一起提交。page.has_more 为真则继续，否则保存游标供下次使用。
410 时保留旧进度并核对缺口，不直接跳过。无参数从历史开始，不按历史成功逐条发货。
联调覆盖减价、签名失败、丢回执、旧通知晚到、撤销再确认、密钥轮换与关单竞争。

## 易支付与运维

易支付 V1/V2 使用各自的密钥、签名和回执，money 仍是商品原价。
管理员 MCP 使用 POST /mcp 和专用 Bearer 管理令牌，商户凭据不能访问管理工具。
`;
