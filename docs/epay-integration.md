<!-- SPDX-License-Identifier: MIT -->

# 易支付 V1 / V2 接入指南

PerPay 支持易支付 V1 / V2 的支付宝跳转收款。先确认插件能打开外部收银台、接收签名的 GET 通知并回复纯文本 `success`。需要其他支付方式、直接返回二维码、关闭订单、退款、代付或结算接口的插件，无法仅靠更换网关完成全部操作。

> 相关文档：[文档目录](README.md) · [支付宝配置指南](alipay-setup.md) · [原生 API 快速接入](integration-quickstart.md) · [Node.js 示例](../examples/node-client/README.md)

---

## 1. 插件配置步骤

1. 在 **业务网站** 新建网站，绑定可用的支付宝收款账号与收款码。
2. 进入 **接入与设置 → 接口接入**，选择插件对应的 V1 或 V2，核对协议开关，复制网关地址和 PID，点凭据旁的「查看」。按下表配置插件。
3. 在 **基本信息** 填写「回调通知域名」，打开「启用回调通知」并保存。插件会发送 `return_url` 时，还要填「付款回跳域名」。两处都只填公网 HTTPS 来源，如 `https://shop.example.com`，不带路径。用插件发起一笔[小额实付验证](#可选示例与验证)。

| 插件常见配置项 | 易支付 V1（MD5） | 易支付 V2（RSA） |
| --- | --- | --- |
| 网关 / 接口地址 | `https://你的PerPay域名/`（末尾带 `/`） | 同左 |
| 商户 ID / PID | 网站固定数字 PID | 同左 |
| 商户密钥 / 商户私钥 | V1 商户密钥（用于签名与验签） | V2 商户私钥（用于签名发往 PerPay 的请求） |
| 平台公钥 | 无需配置 | V2 平台公钥（用于验签 PerPay 响应与回调） |
| API 下单成功 | `code=1`，跳转 `payurl` | `code=0`，按 `pay_type=jump` 跳转 `pay_info` |
| 通知验签 | 商户密钥，MD5 | 平台公钥，RSA-SHA256 |

- 新建网站默认启用 V1 / V2 并自动生成凭据，使用易支付无需生成原生 API 密钥。更换原生 API 的客户端 ID 不会改变商户 PID。
- 修改协议开关后须先保存配置，再管理或轮换密钥。
- 关闭某一协议的接单开关仅拦截新下单，历史订单的查单、通知与同步返回不受影响。

---

## 2. 接口路径与参数参考

POST 请求均使用 UTF-8 编码的 `application/x-www-form-urlencoded` 表单。页面下单成功返回 `302` 跳转至 PerPay 收银台；API 接口返回 HTTP `200` 与 JSON（V1 成功 `code=1`，V2 成功 `code=0`，失败均为 `code=-1` 并附 `msg`）。

### 接口列表

| 功能 | V1 | V2 |
| --- | --- | --- |
| 页面下单（跳转收银台） | `GET/POST /submit.php` | `GET/POST /api/pay/submit` |
| API 下单（返回收银台链接） | `POST /mapi.php`（字段 `payurl`） | `POST /api/pay/create`（字段 `pay_info`，`pay_type=jump`） |
| 单笔查询 | `GET/POST /api.php?act=order` | `POST /api/pay/query` |
| 商户信息 | `GET/POST /api.php?act=query` | `POST /api/merchant/info` |
| 订单列表 | `GET/POST /api.php?act=orders` | `POST /api/merchant/orders` |

查询商户信息时，V1 的 `active` 和 V2 的 `pay_status` 为 `1` 表示网站与对应协议允许接单。查账和回调是否正常，还要用订单验证。直收模式下商户余额固定返回 `0.00`。

V2 的 `order_money_today`、`order_money_lastday` 分别统计北京时间今天、昨天**创建且当前已确认的易支付订单原价合计**。昨天创建、今天确认的订单计入昨天，撤销确认后会从合计里扣除。核对到账请在[支付宝流水](../USAGE.md#支付宝流水与人工对账)按入账时间和实收金额查账，外部退款另看[退款登记](../USAGE.md#管理员退款标记)。

### 下单参数

| 参数 | 说明 |
| --- | --- |
| `pid` | 固定商户 PID（字符串） |
| `out_trade_no` | 商户订单号，1–64 位，以英文字母或数字开头，后续可用英文字母、数字和 `._-` |
| `name` | 商品名称（最长保留 127 个 UTF-8 字节，按完整字符截断） |
| `money` | 商品原价（单位元，最多两位小数，如 `10.00`） |
| `notify_url` | 必填，完整 HTTPS 异步通知地址，例如 `https://shop.example.com/pay/notify`，须匹配「回调通知域名」 |
| `return_url` | V1 页面下单必填，其余方式可选，须匹配「付款回跳域名」 |
| `type` | API 下单必填 `alipay`；页面下单可省略 |
| `method` | V2 API 下单必填 `web` 或 `jump` |
| `param` | 可选透传参数（最长 4096 UTF-8 字节，不含控制字符），会出现在 GET 通知和成功回跳的 URL 中，建议只传不含个人信息的短业务编号 |
| `timestamp` | V2 必填，当前 Unix 秒时间戳（允许 ±300 秒偏差） |
| `sign` / `sign_type` | `sign` 填签名结果，`sign_type` 在 V1 填 `MD5`，V2 填 `RSA` |

`notify_url` 和 `return_url` 各自最多 4096 个 UTF-8 字节。两者都可以带固定查询参数，如 `?instance_id=1&source=epay`，这些参数也参与回调签名。参数名不能含点号、不能重复，也不能与易支付保留字段重名。唯一例外是 `return_url` 可以带与当前订单一致的 `out_trade_no`，回跳时会复用它。

除单个字段的限制外，URL 编码后的 POST 表单正文和拼好业务参数与签名的通知 URL **各自最多 16 KiB**。收到「表单编码后不能超过 16 KiB」时，检查发送前的完整表单。收到「通知地址与支付参数组合后过长」时，缩短 `notify_url` 中的固定参数和 `param`。中文经 URL 编码后会变长，原样重试不能解决长度问题。

同一网站重复提交相同的 `out_trade_no` 及完全一致的订单载荷时，返回原订单（V2 重试须更新 `timestamp` 并重新签名）。同单号但金额或业务参数变更将返回冲突错误。**下单超时先按原单号查单**，确认未创建再重试。收到 HTTP `200` 仍要检查 `code`。若 `code=-1` 且提示稍后重试，先降低查询频率并检查请求大小。

### 查询参数与签名规则

- **V1 查询**：公共参数为 `pid`、`key`、`act`。建议将这三个参数放进 POST 表单，避免密钥出现在 URL 和访问日志中。单笔查单传 `trade_no` 或 `out_trade_no`，订单列表传 `page`（从 `1` 开始）、`limit`（默认 `20`，最大 `50`）及可选 `status=0|1`。
- **V2 查询**：公共参数为 `pid`、`timestamp`、`sign`、`sign_type`（须用商户私钥单独签名，不得复用下单签名）；单笔查单传 `trade_no` 或 `out_trade_no`；订单列表传 `offset`（从 `0` 开始）、`limit`（默认 `20`，最大 `50`）及可选 `status=0|1`。
- **支付状态**：`status=1` 表示当前已确认收款。`status=0` 只说明当前未确认，无法区分待付、已关闭、已过期或确认后又被撤销。不要据此判断旧收银台仍可付款。
- **签名计算**：
  1. 对表单执行一次 URL 解码，按参数名 UTF-8 字节序升序排列，拼接为 `key=value&...`（签名原文的值不做二次 URL 编码）。
  2. **V1（MD5）**：排除 `sign`、`sign_type` 与空字符串 `""`（保留 `"0"` 与纯空格），末尾直接拼接商户密钥后计算小写 MD5。
  3. **V2（RSA）**：排除 `sign`、`sign_type`、空值与纯空白值（保留 `"0"`），使用 RSA-SHA256（PKCS#1 v1.5，≥2048 位）签名并 Base64 编码；验签响应时跳过数组和对象字段（如列表响应的 `data`）。
  4. 发送 HTTP 表单时再进行 URL 编码（字面量 `+` 编码为 `%2B`）；下单仅接受易支付 V1/V2 标准字段，禁止同名重复字段和数组参数。除 `notify_url` 与 `return_url` 的查询串（`?a=1&b=2`）外，参数值不得包含字面量 `&`（子查询参数值中同样不得含解码后的 `&`，且不得使用易支付保留字段名）。

---

<a id="付款通知与返回"></a>

## 3. 付款通知与同步返回

收款确认后，PerPay 向 `notify_url` 发起 `GET` 请求，携带 `pid`、`trade_no`、`out_trade_no`、`type=alipay`、`trade_status=TRADE_SUCCESS`、`name`、`money`、可选 `param` 与签名。V2 由平台私钥签名并附带 `timestamp`。

1. 用对应协议验签，再核对 PID、交易号、商户单号、支付方式、成功状态和订单原价。查单和通知中的 `money` 始终为商品原价。例如原价 `10.00` 元、应付 `10.03` 元，`money` 仍为 `10.00`。管理员接受差额并确认收款后也会发成功通知，易支付不提供实收金额和确认方式。
2. 保存订单状态，同一订单只发货或充值一次。事务提交后回复 **HTTP `200` 和纯文本 `success`**。重复送达也要回复。PerPay 接受正文去掉首尾空白后恰好为小写 `success` 的 `2xx` 响应。原生 JSON 回执和空白响应都会判为失败。
3. 买家返回 `return_url` 时，已确认订单会带签名成功参数，未确认订单跳转原地址。返回页由业务后端查单，再展示最新状态。同步返回、主动查单和异步通知共用同一订单的履约记录。

### 回调失败怎么办

若接收端会在回复 `success` 前向 PerPay 查单，请给查单设置比回调超时更短的时限，留出保存结果和返回回执的时间。官方示例默认等待 750 毫秒，可用 `DEMO_EPAY_QUERY_TIMEOUT_MS` 调整。超时未核实的订单返回 `503`，不发货。

临时故障可返回 `503`。收到 `2xx` 但回执错误、`3xx`、部分 `4xx` 或 `5xx` 时，PerPay 按[重试规则](integration-errors.md#与通知投递区分)处理。`400`、`405` 和 `410` 会停止自动重试。先修复原通知路径的接收逻辑，确认支持 GET，再打开后台 **回调通知**，找到该订单最新的失败投递，在详情点「新建补发」。

### 确认后又撤销怎么办

管理员撤销确认后，旧成功通知停止投递，也不能补发。**易支付只发成功通知，已收到成功通知的商户收不到撤销通知。** 管理员应联系商户核对原单和发货记录。商户若查到已成功订单变为 `status=0`，先重新查单并和管理员核实，避免把迟到的旧查单结果当成撤销。

重新确认收款会产生新的成功通知，商户仍应更新订单状态。若原单已发货或充值，不能重复执行。

---

<a id="可选示例与验证"></a>

## 4. 示例程序与联调验证

使用 [Node.js 调用端示例](../examples/node-client/README.md) 时，从 **接入与设置 → 接口接入** 导出 `.env`，对应协议为 `epay_v1` 或 `epay_v2`。示例用不同路径区分异步通知和浏览器回跳，例如 `DEMO_NOTIFY_URL=https://shop.example.com/webhooks/perpay`、`DEMO_RETURN_URL=https://shop.example.com/return`。升级时沿用原来的 `DEMO_DATA_DIR`，切换网站或协议时另选目录。

把文件保存到示例目录，在该目录运行以下命令查询商户 PID 和接单开关，不会创建订单。

```sh
node --env-file=.env --input-type=module -e "import { createDemoClient, readConfig } from './server.mjs'; console.log(await createDemoClient(readConfig()).status())"
```

输出里的 `siteId` 是 PID，`accepting` 表示接单开关。易支付商户信息不提供通知就绪状态，因此 `notifications` 为 `null`。调整配置后，可在示例页面点「重新检查接口」。

要验证插件，用插件自身发起小额订单。要验证示例，用示例页面下单。示例的易支付备注保存在本机，不放进 `param`。后台「测试收款」会真实收款，但不带 `notify_url`，无法验证商户回调。

按收银台显示的金额实付后，确认查单 `status=1`，后台「回调通知」对应记录为「已送达」，商户服务端确实收到 `notify_url` 的 GET 请求并保存了状态。浏览器返回 `return_url` 只说明买家已回到商户页面，异步通知要单独核对。

手动查到易支付订单未付款时，示例会读取同一 PerPay 实例的收银台状态，决定是否继续显示付款入口。已关单、已过期或无法核实时会隐藏链接。确认收款仍依据商户查单结果，不能根据付款链接是否存在来发货。

PHP V1.3 / V2.0 SDK 与 `go-epay` 互操作测试见 [易支付兼容验证](../scripts/validation/epay/README.md)。
