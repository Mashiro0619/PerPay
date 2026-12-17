<!-- SPDX-License-Identifier: MIT -->

# 业务错误码与重试规范

调用原生业务接口 `/api/v2/*` 失败时，记录操作、商户单号、HTTP 状态码、`error.code`、`error.hint`、`error.retryable` 和响应头 `X-Request-Id`、`Retry-After`。下单结果不明先查单，查单本身失败就重试查询。一次查单失败不能说明下单失败。

> 相关文档：[原生 API 快速接入](integration-quickstart.md) · [使用与接口参考](../USAGE.md) · [OpenAPI 规范](../openapi.yaml)

---

## 1. 重试基本规则

1. **业务参数保持不变**：同笔下单重试时，必须保留原 `merchant_order_no`、`idempotency_key` 与全部业务字段。
2. **每次重试重新签名**：通过认证后，即使后续业务校验失败，`nonce` 也已使用。重试时重新生成时间戳、`nonce` 与签名。
3. **结果不确定时先查单**：遇到超时、连接中断或 `500` 时，订单可能已在服务端创建成功。应先按原 `merchant_order_no` 查单，确认不存在后再重试；若需换单重付，须先确认旧单收银台已关闭或过期且未付款。

---

## 2. 错误码分类表

### 客户端请求错误（修正请求，不应直接重试）

| HTTP | `error.code` | 原因与处理 |
| --- | --- | --- |
| `400` | `invalid_json`、`duplicate_json_key`、`invalid_content_length` | JSON 语法错误、存在重复键或 `Content-Length` 与实际长度不符 |
| `401` | `api_authentication_failed` | 认证失败：检查客户端 ID、API 密钥编号和对应 API 密钥（勿混用通知密钥）、系统时钟（±5 分钟）、原始正文 SHA-256 及 [请求路径原文](../USAGE.md#2-请求签名)，可使用 [签名测试向量](signature-vectors.md) 验证 |
| `404` | `route_not_found` | 请求路径或 HTTP 方法错误 |
| `404` | `order_not_found`、`event_not_found` | 记录不存在或不属于当前网站（下单超时后查无此单可继续重试原下单） |
| `409` | `idempotency_conflict` / `merchant_order_no_conflict` | 同一 `idempotency_key` 或 `merchant_order_no` 提交了不同业务载荷，先查询原订单核对 |
| `400` | `cursor_invalid` | 重新传入原筛选条件与完整游标。不能同时传入 `start` 和 `cursor` |
| `409` | `order_close_not_allowed` | 已收款或有争议，查单核对最新收款状态 |
| `410` | `cursor_expired` | 恢复备份后原同步进度失效。保留旧记录，另存新起点，查单核对断点期间的订单，再继续追赶 |
| `413` | `request_body_too_large` | 下单正文最多 64 KiB。GET 和关单使用零字节正文 |
| `422` | `no_eligible_amount` | 当前原价和调价方式无法得到合法金额，例如 1 分订单只能减价。检查网站的收款策略 |
| `415` | `unsupported_media_type` | JSON 接口缺少 `Content-Type: application/json` |
| `422` | `validation_failed` | 参数校验不通过（如金额非整数分或含未知字段），根据 `error.fields` 修正 |
| `422` | `webhook_disabled` / `webhook_target_invalid` / `webhook_target_not_allowed` | 在「接入与设置 → 基本信息」检查「启用回调通知」和「回调通知域名」。后台填 `https://shop.example.com`，下单的 `notify_url` 填完整地址，如 `https://shop.example.com/webhooks/perpay` |
| `422` | `return_url_invalid` / `return_url_not_allowed` | 检查 `return_url` 格式和后台「付款回跳域名」是否匹配 |

### 临时故障与并发冲突（等待后可有限重试）

| HTTP | `error.code` | 原因与处理 |
| --- | --- | --- |
| `400` | `request_body_unreadable` | 请求体传输中断，可有限重试原请求 |
| `409` | `api_nonce_replayed` | `nonce` 重复使用，重新生成 `nonce` 与签名后重试（若频繁出现需排查并发逻辑） |
| `409` | `site_revision_conflict` | 下单同时管理员更新了站点配置，直接重试原请求 |
| `429` | `api_rate_limited` | 触发 `/api/v2/*` 请求限流（IP 预认证或站点级令牌桶），按 `Retry-After` 等待后重新签名重试 |
| `503` | `amount_slots_exhausted` / `site_order_limit_exceeded` | 该标价的可用应付金额槽位耗尽，或站点待付款订单数达上限；按 `Retry-After` 等待后重试 |
| `503` | `alipay_accounts_unavailable` / `system_not_ready` / `reconciliation_not_ready` / `order_clock_unavailable` | 收款账号暂不可用、查账未就绪或时钟异常；按 `Retry-After` 等待并检查后台「运行状态」 |
| `503` | `site_paused` / `system_not_configured` | 网站已暂停接单或尚未完成基础配置，需管理员在后台处理 |
| `503` | `webhook_unavailable` | 事件查询服务暂不可用，恢复后以原事件 ID 重新查询 |
| `500` | `internal_error` | 服务端内部错误：先查询原单确认状态，再决定有限重试，并提供 `X-Request-Id` 供排查 |

若收到非 JSON 格式的 `403`、`429` 或 `502`，先检查 Nginx、CDN 或 WAF 日志，有 `Retry-After` 时按提示等待。易支付接口另有[业务码和重试规则](epay-integration.md#2-接口路径与参数参考)。

**接口返回成功却无法收款或收不到通知时**，按顺序检查以下三处。

1. 调用 `GET /api/v2/system/status`。返回 `200` 后，看 `data.status` 是否为 `ready`，`not_ready` 时按 `data.code` 定位原因。
2. 看 `data.notifications_enabled`。若为 `false`，分别核对网站回调开关、回调通知域名和原生回调通知密钥。
3. 打开原订单详情。若显示「未配置回调地址」，该单没有通知可补发，需主动查单。用业务端创建带 `notify_url` 的订单联调，后台「测试收款」不带通知地址。

---

<a id="与通知投递区分"></a>

## 3. 回调通知接收端响应规范

上述错误码适用于“业务后端调用 PerPay”。当 PerPay 向业务网站推送回调通知时，业务端应按以下规则返回状态码：

| 接收端响应 | PerPay 如何处理 |
| --- | --- |
| 原生 `200` 与[JSON 回执 `{"ack":true}`](integration-quickstart.md#5-验签与回复-ack)，或易支付 `2xx` 与纯文本 `success` | 记为「已送达」。这表示商户已回执，发货结果由商户系统记录 |
| 原生 `200` 但回执无效、`201–204`，或易支付 `2xx` 但回执无效 | 按网站策略重试。先核对响应正文、格式和压缩配置 |
| `3xx`、`401 / 403 / 404 / 408 / 409 / 419 / 422 / 425 / 429`、`5xx` | 在重试次数内退避重试，不跟随重定向。`3xx`、`429`、`503` 支持 `Retry-After`。临时故障可返回 `503` |
| 其他 `4xx`，如 `400 / 405 / 410`，以及原生 `205–299` | 停止自动重试。若为 `405`，先确认原生接收 POST、易支付接收 GET |

修复后，在后台 **回调通知** 中找到该订单最新的失败投递，打开详情点「补发通知」。原生补发保留 `event_id`，会生成新的 `delivery_id`。原收款确认被撤销后，旧成功通知不能重试或补发。

完整重试分类规则见 [回调通知](../USAGE.md#5-回调通知)。
