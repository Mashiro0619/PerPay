<!-- SPDX-License-Identifier: MIT -->

# PerPay 使用与接口参考

第一次部署从[初始化](README.md#初始化)开始。已收款但订单没更新，先看[支付宝流水与人工对账](#支付宝流水与人工对账)。订单已确认但业务网站没发货，先查[回调通知](#5-回调通知)。

- 部署与基础配置：[快速部署](README.md#部署) · [支付宝配置指南](docs/alipay-setup.md)
- 易支付协议接入：[易支付 V1/V2 接入指南](docs/epay-integration.md)
- 原生 API 速览与示例：[原生 API 快速接入](docs/integration-quickstart.md) · [Node.js 示例](examples/node-client/README.md)
- 错误码与 Schema：[业务错误码与重试](docs/integration-errors.md) · [openapi.yaml](openapi.yaml)

---

## 工作机制与边界

买家扫描的是静态收款码，码里没有这笔订单的编号。PerPay 定时读取支付宝流水，根据 **收款账号、完整应付金额、付款时间** 推断订单归属。比如原价 `10.00` 元，页面显示应付 `10.03` 元，买家就要在有效期内付 `10.03` 元。

买家如果输错金额、扫旧码或重复转账，款项可能没有匹配到订单，也可能恰好匹配到另一单。请买家联系管理员核对订单号和支付宝付款凭证。排查时直接查流水，不能只看「待处理」。

| 想知道什么 | 查看哪里 | 含义 |
| --- | --- | --- |
| 订单是否已收款 | 订单详情或服务端查单的 `payment.status` | `CONFIRMED` 表示自动匹配或管理员确认了收款 |
| 商户是否回复了通知 | 回调通知 | 「已送达」表示收到了合规回执，实际发货或充值结果要到业务网站核对 |
| 是否登记了退款 | 订单详情里的「人工退款登记」 | 管理员在外部退款后登记。PerPay 不转账，也不因此改变收款状态 |

---

## 1. 准备配置

1. 在 `/admin/` 初始化管理员，按[支付宝配置指南](docs/alipay-setup.md)保存收款码和查账凭据，确认账号已有成功同步记录。
2. 在 **业务网站** 创建网站并选中收款账号。新网站默认关闭回调通知。进入该网站的 **接入与设置 → 接口接入**，可先点 **发起测试收款**。后台测试单是真实收款，不会发送商户回调或自动退款。
3. 接入原生 API 时，在「接口接入」生成 API 签名密钥，需要通知时再生成回调通知密钥。接入易支付时，使用建站时自动生成的对应协议凭据。
4. 要接收通知，在 **接入与设置 → 基本信息** 填写「回调通知域名」并打开「启用回调通知」。例如这里填 `https://shop.example.com`，业务网站下单时传完整的 `notify_url`，如 `https://shop.example.com/webhooks/perpay`。需要同步返回时，另填「付款回跳域名」并在下单时传 `return_url`。

联调时按用途选择下载内容。给易支付示例配置回跳时，请使用与通知不同的路径。仅修改查询参数无法区分两个入口。

- **给别人看配置格式**　打开「接口速查与配置模板」，点「下载脱敏模板」。文件使用占位符，可以分享。
- **给自己的业务后端使用**　打开「私有配置（含密钥）」，点「下载含密钥的私有配置」。文件含本站有效凭据，请勿转发、放进网站公开目录或提交到代码仓库。

密钥弹窗关闭、页面切到后台、会话失效或查看满一分钟时，后台会清除页面上的明文。需要时请重新点「查看」。这不会删除已下载的文件。

### 界面显示与收银台

- **系统设置 → 常规与品牌**　修改登录页和后台显示的系统名称（1–40 字符，默认 `PerPay`），选择总览图表样式。
- **选中网站 → 收银台**　在工坊中设置收银台名称、商品名显隐和 HTTPS 帮助链接，预览各付款状态并保存。已有订单也会使用更新后的外观，金额、有效期与收款码保持不变。隐藏商品名或商户单号只改变页面展示，公开状态接口仍会返回这些字段。
- **发布图片**　Logo、文案和样式随草稿保存。横幅、背景和客服二维码单独发布。选图后先看预览，取消不会更改买家页。点击「立即发布」或「立即移除」后，放弃草稿也不会撤回。如果另一页面已改过这张图，请先核对最新图片再操作。
- **跨站复用**　主题只共享外观。另存新主题时可复制横幅和背景，更新已有主题时保留原图。本站图片优先，移除后可能重新显示主题图片。各站保留自己的客服码、兑换地址和自动跳转设置。需要发布到多个网站时，点「同步绑定站」核对将覆盖哪些网站的哪些设置，再确认。
- **返回商家**　订单有合法的 `return_url` 时，确认收款后可以点击「返回商家」。若在工坊开启「付款成功后自动返回商家」，倒计时结束后会跳转。关闭、过期或有争议的订单显示「返回商家处理」。业务网站应按验签后的付款通知或服务端查单结果履约。

<a id="收银台结束后查询期"></a>

- **系统设置 → 备份与高级 → 高级参数**　`checkout_terminal_observation_seconds` 决定收银台关闭或过期后公开链接仍可查询状态的时长，默认 `86400` 秒（24 小时），不影响付款截止时间与后台对账。

### 通过管理 API 初始化（可选）

初始化和登录使用同源 JSON 请求。登录后保留会话 Cookie，管理写请求还需提交与 CSRF Cookie 一致的 `X-CSRF-Token`。完整定义见 [openapi.yaml](openapi.yaml)。

1. **创建管理员并登录**：`POST /api/admin/v1/setup`（`PERPAY_SETUP_TOKEN_ENABLED=true` 时须附带启动日志 `administrator_setup_required` 中的 `setup_token`）→ `POST /api/admin/v1/session/login`。
2. **配置支付宝账号与密钥**：`POST /api/admin/v1/alipay-accounts` → `POST .../application-key` 生成密钥 → `PUT .../alipay-accounts/:accountId` 保存配置与收款码 → `POST .../check` 测试连接。已上线账号换钥采用三步切换：`POST .../application-key/regenerate` → 上传公钥至支付宝 → `POST .../application-key/activate`（查账验签通过后生效；取消使用 `POST .../discard`）。
3. **创建网站**　`GET /api/admin/v1/settings/site-defaults` 读取默认策略，再用 `POST /api/admin/v1/sites` 创建网站，`configuration.notifications_enabled` 必须为 `false`。
4. **配置原生凭据**　首次生成用 `POST /api/admin/v1/sites/:clientId/secrets/api_secret/actions/rotate` 和 `POST /api/admin/v1/sites/:clientId/secrets/webhook_secret/actions/rotate`。再次调用将更换密钥。查看已有通知密钥用 `POST /api/admin/v1/sites/:clientId/secrets/webhook_secret/actions/view`。
5. **启用回调**　用 `PUT /api/admin/v1/sites/:clientId` 保存 `notification_origin`、`notifications_enabled` 和可选的 `return_origin`。使用最新的 `revision`，路径中的 `:clientId` 取[稳定网站编号](docs/multi-site.md#创建与接入)。

当前最新数据库结构版本（schema）为 54，升级与回滚规则见 [维护、升级与恢复](docs/maintenance.md#固定版本与回滚)。

---

<a id="账本采集节奏"></a>

## 查账节奏

在 **系统设置 → 查账与默认 → 支付宝查账节奏** 调整查账策略。管理接口为 `PUT /api/admin/v1/settings/collection-policy`。各账号独立计时。下表列出新安装时的默认值，选用页面预设后以保存的参数为准。

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| 常规间隔（`scan_interval_seconds`） | `60` 秒 | 无待付款订单且已过订单收尾期时的查账间隔 |
| 活跃间隔（`active_scan_interval_seconds`） | `8` 秒 | 存在开放中未付款订单，或刚结束未付款订单仍处于收尾期时的查账间隔 |
| 最小间隔（`minimum_scan_interval_seconds`） | `8` 秒 | 收银台「我已付款，查询状态」触发提前查账时须满足的最小间隔（后台「立即查账」不受此限） |
| 回看延迟（`safety_lag_seconds`） | `10` 秒 | 暂缓采集最近数秒流水，等待支付宝账单数据稳定 |
| 成功有效时限（`maximum_success_age_seconds`） | `120` 秒 | 超过此时限未完成有效正常查账（或持续报错）时，暂停该账号接收新订单 |

- 三个间隔参数取值范围均为 `5–3600` 秒，须满足 `最小间隔 ≤ 活跃间隔 ≤ 常规间隔`；成功有效时限不得小于常规间隔的 2 倍。
- 订单过期或关闭时若仍未付款，自动维持 `max(60 秒, 查账延迟 + 活跃间隔)` 的收尾期，确保覆盖临近截止时间的付款。
- 更换某账号 App ID 前，须等待该账号旧未付款订单完成收尾复核查账。

查账间隔决定多久查一次。以默认 10 秒回看延迟为例，买家刚付款就点核实，第一轮可能只查到付款前的账单。PerPay 会等待同一收款账号的后续扫描，覆盖本次请求时间并核对完候选流水后，才会提示本次未匹配。付款结果以订单收款状态为准。

### 金额复用冷却与付款截止

在 **接入与设置 → 收款与策略** 中配置 `amount_reuse_cooldown_seconds`（默认 `600` 秒，范围 `60–3600` 秒）。

- **作用**：订单结束后，该订单占用的完整应付金额（如 `10.03` 元）在冷却期内不会分配给新订单，以降低迟付错配风险。
- **原价支付**　默认从加 1 分起，按金额从低到高选择可用金额。开启「优先按原价收款」后会先尝试原价。若同时将最大加价设为 0，同一账号的同一价格只有一个可用金额。
- **计算方式**：主动关闭自关闭时间起算，自然过期自到期时间起算；已付款订单不提前释放；换码或重启不清空；冷却状态按**支付宝收款账号**共享。
- **并发容量**：冷却时长决定同标价的持续接单上限。例如存在 99 个可用加价槽位、收银台有效期 5 分钟、冷却 10 分钟时，同标价持续峰值约为 `99 ÷ (5 + 10) ≈ 6.6` 单/分钟。槽位耗尽时返回 `503 / amount_slots_exhausted` 及 `Retry-After`。
- **截止时间**　系统按流水中的付款时间判断。截止前付的款，即使稍后才查到，仍有机会自动确认。冷却期只控制金额何时可以再用，不延长原订单的付款时间。

### 管理员登录限流

普通登录空闲 30 分钟后失效，最长 12 小时。在个人设备勾选「保持登录」后，最长可用 30 天，空闲 30 分钟不会退出。可在系统设置的安全页面查看设备会话和到期时间。

- 连续 5 次密码错误触发短暂锁定（同 IPv6 `/64` 共享计数，仅采信已配置的可信代理 IP）。
- 未登录认证接口共享全局令牌桶（最大突发 10 次，每 5 秒补充 1 次，跨重启持久），超限返回 `429 / auth_rate_limited`。

---

## 2. 请求签名

所有原生业务接口 `/api/v1/*` 使用 **HMAC-SHA256** 签名认证：将网站 API 密钥从 base64url 解码为 32 字节，对以下 8 行 UTF-8 文本（LF 分隔，末尾无换行）计算 HMAC-SHA256，输出 64 位小写十六进制：

```text
PERPAY-HMAC-SHA256
v1
大写 HTTP 方法
规范化 origin-form 路径与查询串
Unix 秒时间戳
32 字节随机 base64url nonce
当前网站的客户端 ID
原始请求体的小写 SHA-256
```

请求头要求：

| 请求头 | 值 |
| --- | --- |
| `X-PerPay-Client-Id` | 当前网站客户端 ID（更换后同步更新） |
| `X-PerPay-Timestamp` | Unix **秒**时间戳（允许 ±300 秒偏差） |
| `X-PerPay-Nonce` | 每次全新生成的 32 字节无填充 base64url（43 字符） |
| `X-PerPay-Signature-Version` | `v1` |
| `X-PerPay-Signature` | 64 位小写十六进制 HMAC |

`GET` 必须发送零字节空正文（其 SHA-256 固定为 `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`）；关闭订单 `POST` 推荐发送零字节空正文，也兼容带 `Content-Type: application/json` 的 `{}`（签名始终基于实际发送的原始请求体字节）。每次重试均须更换新 `nonce` 并重新签名，重复 `nonce` 返回 `409 / api_nonce_replayed`。

### 请求目标规范化规则

1. 仅包含路径与查询串（不含协议、主机名与 `#fragment`），以单个 `/` 开头，长度上限 8192 字节；非 ASCII 字符须为 NFC 规范化的 UTF-8 百分号编码。
2. 路径中不得包含空段、`.`、`..` 或百分号编码的 `/`；除根路径外不得以 `/` 结尾。
3. 百分号编码须先按 UTF-8 解码校验（拒绝非法编码、控制字符与非 NFC），再按路径/查询字符集重编码；十六进制使用大写，非保留字符 `A-Z a-z 0-9 - . _ ~` 须还原为原字符。
4. 查询参数每项为 `name=value`（名称非空、不重复、最多 128 项），按编码后的名称字典序升序排列并以 `&` 连接；空格编码为 `%20`，字面量 `+` 编码为 `%2B`；无查询参数时省略 `?`。
5. 多语言实现请对照 [签名测试向量](docs/signature-vectors.md) 核验；Node.js 可参考 [perpay.mjs](examples/node-client/perpay.mjs)。

---

## 3. 创建订单

`POST /api/v1/orders`（JSON，上限 16 KiB）。首次创建返回 `201`，相同参数重复提交返回 `200` 与原订单；包含未定义字段时拒绝请求。

```json
{
  "idempotency_key": "shop-SHOP-1001",
  "merchant_order_no": "SHOP-1001",
  "amount_cents": 1000,
  "product_name": "商品名称",
  "note": "可选的商户备注",
  "notify_url": "https://shop.example.com/webhooks/perpay",
  "return_url": "https://shop.example.com/orders/result"
}
```

### 请求字段

| 字段 | 必填 | 约束 |
| --- | --- | --- |
| `idempotency_key` | 是 | 1–256 UTF-8 字节，无首尾空白与控制字符；同单重试保持不变 |
| `merchant_order_no` | 是 | 1–64 位 ASCII（字母/数字开头，可含 `._-`），单站内唯一 |
| `amount_cents` | 是 | `1–9,999,999,998` 整数分（`1000` = `10.00` 元） |
| `product_name` | 是 | 去除首尾空白后 1–200 字符，不含控制字符 |
| `note` | 否 | 最多 500 字符，空白或 `null` 存为 `null` |
| `notify_url` | 否 | ≤4096 字节完整 HTTPS 地址，须开启本站通知且匹配 `notification_origin` |
| `return_url` | 否 | ≤4096 字节完整 HTTPS 地址，须匹配 `return_origin` |

### 响应字段与状态

响应主体位于 `data`：

- **标识与版本**：`order_id`（PerPay UUID）、`merchant_order_no`、`version`（用于防止旧状态覆盖新状态）。
- **金额字段**（单位均为整数分，币种 `CNY`）：
  - `requested_amount_cents`：下单原价（业务端商品金额核对依据）
  - `payable_amount_cents`：收银台要求付款人支付的金额，可能含加价
  - `received_amount_cents`：实际关联的流水金额，首次确认前为 `null`。管理员可[人工确认差额收款](#支付宝流水与人工对账)，实收可能与应付不同
- **收银台（`checkout`）**：`status`（`OPEN` / `EXPIRED` / `CLOSED`）、`checkout_url`、`state_url`、`token`、`expires_at`、`closed_at`。仅 `OPEN` 且 `UNPAID` 时引导付款人进入 `checkout_url`。
- **付款状态（`payment`）**：`status`（`UNPAID` / `CONFIRMED` / `DISPUTED`）与 `basis`（`NONE` / `INFERRED` 自动推断 / `MANUAL` 人工确认）。

<a id="幂等与结果未知时恢复"></a>

> **超时与幂等恢复**：下单超时或结果不确定时，先按原 `merchant_order_no` 查单；确认未创建再以原单号、原 `idempotency_key` 与原载荷重新签名提交。若旧收银台已结束且未付款，重新发起支付应使用新的商户单号与 `idempotency_key`。详见 [业务错误码与重试](docs/integration-errors.md)。

---

## 4. 查询订单

以下接口使用相同的 HMAC 认证，按网站隔离。GET 使用零字节空正文，跨站查单返回 `404`。

| 接口 | 用途 |
| --- | --- |
| `GET /api/v1/orders/{order_id}` | 按 PerPay 内部订单 ID 查询订单 |
| `GET /api/v1/orders/by-merchant-no/{merchant_order_no}` | 按商户订单号查询订单（用于下单超时恢复） |
| `POST /api/v1/orders/{order_id}/actions/close` | 关闭开放中的收银台（支持空正文或 `{}`；不影响迟到流水处理） |
| `GET /api/v1/events/{event_id}` | 查询历史通知事件发生时的订单快照 |
| `GET /api/v1/system/status` | 查询本站接单与原生通知有效就绪状态（`status: ready/not_ready`、`notifications_enabled` 需已开启通知且配置 `notification_origin` 与 `webhook_secret`、`site_id`、`client_id`） |

---

## 5. 回调通知

PerPay 向订单的 `notify_url` 发送带签名的 `POST` JSON 请求。回调可能出现重复、延迟或乱序，接收端须实现验签、幂等去重与版本校验。

### 签名头与验签

请求头：`X-PerPay-Webhook-Version`（`1`）、`X-PerPay-Webhook-Key-Id`、`X-PerPay-Webhook-Timestamp`（Unix **毫秒**）、`X-PerPay-Webhook-Delivery-Id`、`X-PerPay-Webhook-Event-Id`、`X-PerPay-Webhook-Attempt`、`X-PerPay-Webhook-Signature`（`v1=<64位小写hex>`）。

将通知密钥从 base64url 解码，对以下 7 行文本（LF 连接，末尾无换行）计算 HMAC-SHA256，并与签名做恒定时间比对（必须使用未经改动的原始请求体计算 SHA-256）：

```text
perpay:webhook:v1
key-id
Unix 毫秒时间戳
delivery-id
event-id
attempt
原始通知正文的小写 SHA-256
```

### 事件载荷示例（`perpay:outbox-event:v2`）

当前事件类型为 `PAYMENT_CONFIRMED` 与 `PAYMENT_DISPUTED`（历史 `REFUND_UPDATED` 继续兼容，新的退款标记不发送通知；解析时应忽略未知扩展字段）：

```json
{
  "schema": "perpay:outbox-event:v2",
  "event_id": "11111111-1111-4111-8111-111111111111",
  "event_type": "PAYMENT_CONFIRMED",
  "financial_operation_id": "55555555-5555-4555-8555-555555555555",
  "order_id": "22222222-2222-4222-8222-222222222222",
  "merchant_order_no": "SHOP-1001",
  "product_name": "商品名称",
  "note": null,
  "requested_amount_cents": 1000,
  "payable_amount_cents": 1003,
  "received_amount_cents": 1003,
  "currency": "CNY",
  "payment_status": "CONFIRMED",
  "payment_basis": "INFERRED",
  "refund_status": "NONE",
  "event_details": {
    "payment_match_id": "44444444-4444-4444-8444-444444444444",
    "evidence_type": "AMOUNT_INFERRED"
  },
  "order_version": 2,
  "occurred_at": 1794394320000
}
```

`occurred_at` 为 PerPay 记录该事件的 Unix 毫秒时间戳，并非支付宝交易时间。

<a id="持久化与-ack"></a>

### 持久化与 ACK 回执

在同一数据库事务内完成「订单核对 → `event_id` 去重 → `order_version` 单调更新 → 对 `CONFIRMED` 创建唯一履约任务」，事务提交后返回 **HTTP `200`**、`Content-Type: application/json` 及 4 字段 JSON 回执：

```json
{
  "schema": "perpay:webhook-ack:v1",
  "ack": true,
  "event_id": "11111111-1111-4111-8111-111111111111",
  "delivery_id": "33333333-3333-4333-8333-333333333333"
}
```

### 重试策略与后台重发

| 接收端响应 | PerPay 处理 |
| --- | --- |
| 原生 `200` + 4 字段 ACK，或易支付 `2xx` + `success` | 标记为「已送达」。支持 `gzip`/`deflate`/`br`/`zstd` 有界解压（≤16 KiB） |
| 原生 `200` 但 ACK 无效、原生 `201–204`、易支付 `2xx` 但回执无效 | 按网站策略退避重试。核对响应格式和压缩设置 |
| 网络或 TLS 连接故障、`3xx`、`5xx`、`401/403/404/408/409/419/422/425/429` | 按网站策略退避重试。`429`/`503`/`3xx` 支持 `Retry-After`，不跟随重定向 |
| 其他 `4xx`、原生 `205–299`、目标地址违规、原收款确认已撤销 | 停止自动重试并记录失败 |

重试次数与退避间隔在 **接入与设置 → 收款与策略** 调整。订单已确认但业务网站仍未处理时，按以下顺序排查。

1. 打开订单详情，确认下单时传了 `notify_url`。没有通知地址的订单可由业务后端主动查单。
2. 在 **回调通知** 打开最新一次投递。已送达时，按商户单号核对业务网站的处理记录。等待重试时，修复接收端后可点 **立即重试**。投递已结束且允许补发时，点 **补发通知**。原生补发会生成新的 `delivery_id`，保留原 `event_id`。
3. 如果原收款确认已撤销，原生和易支付都不能重试或补发该笔成功通知。配置过通知地址的原生订单会生成 `PAYMENT_DISPUTED` 争议通知。易支付不发送争议通知，需联系业务方核对已发货或充值的订单。

---

## 6. 后台操作与外观

### 支付宝流水与人工对账

1. 向买家核对商户订单号和支付宝付款凭证。在 **订单** 查出对应网站、收款账号和应付金额。若订单已确认但没有发货，转查[回调通知](#重试策略与后台重发)。
2. 进入 **流水对账 → 支付宝流水**，按流水号查找，或按收款账号、交易日期（北京时间）和实付金额缩小范围。打开流水详情核对付款时间、金额和关联订单。若查不到，先看 **收款账号** 的最近同步时间和查账状态。
3. 流水尚未关联时，在 **订单详情 → 人工确认收款** 选择核实过的收入流水。若流水已关联到错误订单，先在原订单 **撤销收款关联**，填写原因，再关联到正确订单。撤销会让原订单进入争议状态，已发货或已充值的部分需另行与业务方处理。

**管理员可以接受差额。** 例如商品原价 `10.00` 元，应付 `10.03` 元，实际只收到 `9.99` 元。核对凭证后若决定认款，订单会变为 `CONFIRMED`，确认依据为 `MANUAL`。有通知地址的订单会产生成功通知，业务网站可能据此自动发货。原生接口的 `received_amount_cents` 为实收的 `999` 分，易支付的 `money` 仍按下单原价返回 `10.00` 元。

- **找流水**　「推荐候选」只列金额相同、付款时间落在有效时段内的记录。差额或时段外的款项请在「全部可选」中按流水号、付款方、备注或金额查找。同一收款账号更换 App ID 后，同一支付宝环境下的新流水仍可人工关联到旧订单。
- **改认另一单**　争议订单重新确认，或所选流水以前关联的订单仍登记了外部退款时，须填写核对理由。把流水改认到新订单后，原订单仍保留争议和退款登记。若保存时提示记录已变化，请重新打开订单核对。
- **查历史重复关联**　在「全部网站」的支付宝流水中筛选「多次关联」。同一笔入账被多个来源重复采集时会合并展示。若升级前已经确认给多张订单，请核对每张订单和业务网站的发货记录，再决定撤销哪一笔关联。
- **查账本冲突**　同一流水号的付款方显示或备注有差异时，在「待处理」核对两份凭证，确认后可保留原流水。两份已经入账的记录相互矛盾时，系统保留双方记录并暂停关联。金额为负数却标为收入的记录会被隔离。

### 待处理提醒与批量忽略

- **待处理**汇总三类事项：**账务异常**、**账本冲突**与**通知失败**（普通支出流水不再生成收入异常提醒）。
- 可以勾选个别事项，也可以点 **忽略当前筛选的全部提醒**，后者覆盖所有分页。忽略只隐藏提醒，订单、流水和通知重试保持原状。尚未完结的提醒可在「已忽略」中恢复。

### 管理员退款标记

- 在支付宝完成实际退款后，可在 **订单详情 → 更多操作 → 标记已退款** 登记备注（支持撤销）。
- 仅对存在实收金额的 `CONFIRMED` / `DISPUTED` 订单可用；该标记仅作后台声明，不修改收款状态、不递增业务订单版本、不发送业务通知。

<a id="外观"></a>

### 外观、安全与订单导出

- **主题切换**　后台顶栏可切换浅色、深色或跟随系统。收银台工坊可控制是否向买家显示主题切换按钮。
- **密码与会话**　在 **系统设置 → 安全与访问** 修改管理员密码，保存后全部会话失效。也可以在「活跃设备」里选择「全部退出（含当前）」。
- **订单 CSV 导出**　全站和单站都沿用列表中的收款账号、网站、关键词和状态筛选。核对导出日期后下载，每次最多 10,000 条，跨度最多 366 天。文件采用 UTF-8 BOM 编码，不含密钥、订单备注或收银台令牌。
- **按下单时间核对**　在总览点击「本期订单实收」，可查看所选期间创建且目前仍已确认的订单。导出后合计实收金额列即可核对。此数未扣除另行登记的线下退款。
- **按收款时间核对**　「收款金额趋势」按每次收款确认的时间统计。昨晚下单、今天确认的款项，趋势图计入今天，「本期订单实收」归到昨天。后来转入争议的订单在趋势图中保留历史确认记录，「本期订单实收」会排除这笔订单。

### 相关管理接口与公开核实接口

完整请求与响应字段见 [openapi.yaml](openapi.yaml)。

| 接口 | 用途 |
| --- | --- |
| `GET /api/admin/v1/ledger/entries[/:id]` | 查询支付宝流水列表与详情（`occurred_from/to`、`min/max_amount_cents`）。详情中的 `manual_settlement_allowed` 表示本次查询的来源流水能否进入人工核对，目标订单仍需从候选中选择 |
| `POST /api/admin/v1/reconciliation/settlements/manual` | 人工认款。提交 `financial_operation_id`、订单与流水 ID，并原样带上所选候选 `recommendation` 的 `order_version`、`ledger_match_count` 和存在时的 `previous_refund_order_ids`。争议单或原单仍有退款登记时须填 `reason` |
| `PUT /api/admin/v1/orders/{orderId}/refund-mark` | 登记或撤销外部退款。提交 `operation_id`、`marked`、退款标记的 `version`、订单的 `order_version` 和最近一次 `PAYMENT_CONFIRMED` 事件中的 `payment_match_id` |
| `GET /api/admin/v1/work-items`、`POST .../actions/ignore-all`、`POST .../{type}/{id}/actions/restore` | 查询、按分类忽略与恢复待处理提醒 |
| `POST /api/admin/v1/orders/export`、`POST /api/admin/v1/sites/{clientId}/orders/export` | 导出订单 CSV。必填 `created_from`、`created_to`，可传 `alipay_account_id` 限定收款账号 |
| `POST /api/public/v1/checkouts/{token}/check` | 公开收银台同源手动申请核实（返回 `202` 排队 / `200` 无需等待 / `429` 限流 / `503` 不可用；付款结果仍以 `payment.status` 为准） |

核实进度在 `verification` 中。`WAITING` 表示排队或等待账单同步，`SCANNING` 表示查账中，`RECONCILING` 表示正在匹配订单。`covered_until` 有值时表示已完成的正常查账窗口截止时间。`COMPLETED` 表示本次核实结束，`FAILED` 表示本次核实未成功。买家已付款时请继续查单，避免重复转账。

遇到 `409 match_state_conflict` 或 `409 refund_mark_version_conflict`，重新读取订单和流水，核对变化后再操作。若只是未收到响应，使用原操作编号和原请求重试，已成功的操作会返回原结果。

---

## 7. 上线检查清单

正式对外收款前，建议逐项核对：

- API 密钥、通知签名密钥与易支付商户私钥仅保存在业务后端，不暴露给前端。
- 已从业务网站发起一笔带 `notify_url` 的订单并实付，确认业务网站已处理订单，后台回调显示「已送达」。
- 原生回调能读取未经修改的 POST 请求体与签名头。易支付插件能接收并验证签名的 GET 通知，处理后回复纯文本 `success`。
- 业务端按下单原价核对商品价格，能按约定处理管理员接受差额的订单。
- 下单超时时先按原商户订单号查单，重试不会产生重复订单。
- 原生回调按「验签 → 事务内去重与 `order_version` 校验 → 提交后回复 ACK」处理。重复或乱序通知不会重复履约。
- 已配置并验证 [自动备份与主密钥异地保存](docs/maintenance.md#启用与验证备份)。
