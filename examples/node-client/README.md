<!-- SPDX-License-Identifier: MIT -->

# PerPay 调用端示例（Node.js）

用这个示例可以跑通原生 API、易支付 V1 或易支付 V2 的下单、收银台、回调验签和主动查单。**收银台使用真实收款码，付款后不会自动退款。** 示例只记录订单与通知，不会发货或充值。

- **运行环境**：Node.js 24.15+（24.x），无需执行 `npm install`。
- **本地存储**：订单与已验签通知持久化于本地 SQLite，重启不丢失。

---

## 1. 配置与启动

### 获取示例文件

- 从对应版本的 [GitHub Releases](https://github.com/Mashiro0619/PerPay/releases) 下载 `demo.zip` 解压并进入 `perpay-client-demo`；
- 或直接使用仓库中的 `examples/node-client` 目录。

### 配置 `.env`

1. 在 PerPay 完成[支付宝配置](https://github.com/Mashiro0619/PerPay/blob/main/docs/alipay-setup.md)。新建业务网站，绑定收款账号并保存。
2. 进入该网站的 **接入与设置 → 接口接入**，选择要验证的协议。使用原生 API 时，先生成「API 签名密钥」和「回调通知密钥」。易支付使用建站时自动生成的凭据。
3. 在 **基本信息** 填写「回调通知域名」，例如 `https://shop.example.com`，打开「启用回调通知」并保存。如需回跳，再填「付款回跳域名」。这里都不填路径。
4. 回到 **接口接入**，展开所选协议的「私有配置（含密钥）」，填写带完整路径的异步通知 URL 和可选的同步回跳 URL。点「下载含密钥的私有配置」，把下载的文件改名为 `.env` 并放在示例目录。请勿分享这个文件。要给他人看字段格式，可在「接口速查与配置模板」下载脱敏模板。

也可以在示例目录手动复制模板，再按下表填写对应协议的凭据。已使用后台导出文件时跳过复制。

```sh
# Linux / macOS
cp .env.example .env

# Windows PowerShell
Copy-Item .env.example .env
```

| `PAYMENT_PROTOCOL` | 必填凭据变量 |
| --- | --- |
| `native`（默认，原生 v2） | `PERPAY_URL`、`PERPAY_SITE_ID`、`PERPAY_CLIENT_ID`、`PERPAY_API_KEY_ID`、`PERPAY_API_SECRET`、`PERPAY_WEBHOOK_SECRET` |
| `epay_v1` | `EPAY_URL`（末尾带 `/`）、`EPAY_PID`、`EPAY_V1_KEY` |
| `epay_v2` | `EPAY_URL`（末尾带 `/`）、`EPAY_PID`、`EPAY_MERCHANT_PRIVATE_KEY`、`EPAY_PLATFORM_PUBLIC_KEY` |

三种协议都要设置公网 HTTPS 回调地址 `DEMO_NOTIFY_URL`。同步回跳地址 `DEMO_RETURN_URL` 可选。易支付的通知与回跳要使用不同路径。切换网站或协议前请核对[数据目录](#其他)。以下是原生模式的配置示例。

```dotenv
PAYMENT_PROTOCOL=native
PERPAY_URL=https://pay.example.com
PERPAY_SITE_ID=固定网站编号
PERPAY_CLIENT_ID=当前接入标识
PERPAY_API_KEY_ID=当前API密钥编号
PERPAY_API_SECRET=含pp_api_前缀的密钥
PERPAY_WEBHOOK_SECRET=含pp_wh_前缀的密钥
DEMO_NOTIFY_URL=https://shop.example.com/webhooks/perpay
DEMO_RETURN_URL=https://shop.example.com/return
DEMO_PORT=6196
DEMO_DATA_DIR=data-shop
```

### 配置公网回调转发

示例进程默认只监听本机 `127.0.0.1:6196`。以下示例假设 Nginx 和示例进程在同一台主机。只转发通知和回跳路径，保留请求方法、查询串、原始请求体和签名头。使用自定义路径或端口时同步修改配置。

```nginx
location = /webhooks/perpay {
    proxy_pass http://127.0.0.1:6196;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto https;
    # PerPay 支持解压 gzip/deflate/br/zstd（≤16 KiB），对极小 JSON 回执建议关闭压缩以降低延迟
    gzip off;
}

# 配置了 DEMO_RETURN_URL 时添加
location = /return {
    proxy_pass http://127.0.0.1:6196;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto https;
}
```

易支付的商品名、商户单号、签名和透传参数 `param` 会出现在通知及成功回跳的 URL 中。新订单的易支付备注只保存在本机。旧版订单丢失付款链接时，点「手动查单」或「按原参数重试创建」。示例先查原订单，有已保存的链接就直接核实。若需取回链接，只有查单返回的 `param` 为空或与本机旧备注一致时，才按原参数重试。无法核对时仍显示已查到的状态，不要换单号重下。仅在重试创建且服务端明确告知订单不存在时，才按新单规则创建。建议这两个路径的访问日志省略查询串。

### 启动与测试流程

```sh
npm start
```

访问 [http://127.0.0.1:6196](http://127.0.0.1:6196)。在远端服务器运行时，可用 `ssh -N -L 6196:127.0.0.1:6196 user@server` 转发到本机。

启动时示例向 PerPay 核对网站身份。原生模式会检查接单状态和通知配置。易支付商户信息只提供接单开关，实际查账和回调要通过订单验证。网站暂停接单时仍可核对历史订单。调整配置后点「重新检查接口」。

1. 填写商品名与金额（`0.01–100.00` 元）创建订单。易支付的商品名不能含 `&`。后台「测试收款」创建的订单不带通知地址，请直接在示例里下单。 网站只允许减价且不优先使用原价时，最低测试原价为 0.02 元。
2. 打开收银台，按页面显示的完整应付金额实付。原价与应付金额可能相差几分。
3. 在示例「已验签通知」中找到商户单号，再到 PerPay 后台 **回调通知** 核对「已送达」。原生接收 POST，易支付接收 GET。浏览器成功回跳会单独显示，不算异步通知。旧版易支付示例无法区分这两者，升级后请在 PerPay 后台核对历史投递。
4. 点「手动查单」核对当前收款状态。页面每 5 秒刷新的是本地记录。易支付只发送成功通知，站长撤销确认后请通知商户主动查单，已发货或充值的订单由双方核对。
5. 原生模式点「补拉事件」，每次核对一页。首次从本站可查的历史开始。收件和游标同事务保存，重复事件不会创建第二份履约任务。从补拉得到的确认在整批完成前保持 `SYNCING`。后续撤销会把任务改为 `HELD`。只有 `PENDING` 可交给发货程序，示例本身不执行发货。

管理员可以确认差额收款。原生实收看 `received_amount_cents`，易支付的 `money` 仍为订单原价。易支付 V2 的 `order_money_today` 按当天创建且目前已确认的订单原价汇总。核对到账金额请查支付宝流水。

易支付 V1 和 V2 示例只实现支付宝跳转收银台、查单、回调验签和回跳。自定义 `param` 时请用简短的业务编号。单个 `param` 最多 4096 个 UTF-8 字节，编码后的 POST 表单和拼好签名参数的通知地址分别最多 16 KiB。

易支付回调会先验签再向 PerPay 查单。示例默认给这次查单 750 毫秒，可通过 `DEMO_EPAY_QUERY_TIMEOUT_MS` 调整。设置值需短于网站的回调超时，并为网络传输和本地保存留出时间。查单超时返回 `503`，等下次投递。核实并写入成功后回复纯文本 `success`。同一交易号重新确认会更新原收据，商户自己的发货或充值任务也应以网站和商户单号去重。

### 联调遇到问题时

| 现象 | 怎么处理 |
| --- | --- |
| 能启动但下单失败 | 先看该网站是否接单、对应协议是否启用、收款账号能否查账、回调开关和域名是否正确。原生接口可查 `GET /api/v2/system/status`，分别看 `data.status`、`data.code` 和 `data.notifications_enabled` |
| 创建超时或页面提示「按原参数重试创建」 | 先「手动查单」。确认原单不存在后再按原参数重试。发出请求前已保存的订单参数不能更换。本地输入校验没有通过时，可直接改正后按原单号提交 |
| 已收款但回调失败 | 打开后台投递详情，核对路径、方法与回执。`503` 会按策略重试。`400`、`405`、`410` 会停止自动重试，修复后可在最新失败记录中点「补发通知」。原生回复HTTP 200 和 `{"ack":true}`，易支付回复纯文本 `success` |
| 易支付状态与后台不一致 | 先点「手动查单」。曾经确认的订单变为未确认时，示例标为「付款存在争议」。重新确认后，已验签通知或主动查单可更新状态。易支付页面的版本号只表示本机状态变化 |
| 示例没有显示收银台链接 | 易支付查单只返回是否已确认。对未付订单，手动查单还会读取同一实例的公开收银台状态。已关闭、已过期或无法核实开放状态时隐藏付款入口。稍后可再次手动查单 |

---

<a id="通知密钥轮换与可重试错误"></a>

## 2. 原生密钥轮换与错误响应

从 1.2.0 切换时，须更新调用端和通知接收端，重新下载 v2 凭据。保留旧收件、订单与已履约记录。以下宽限期只适用于 v2 密钥之间的切换。

1. 在网站「接口接入」更换密钥，按部署需要保留旧钥一段时间。默认 24 小时。若怀疑泄露，立即作废旧钥。
2. 更换 API 密钥时，一起更新 `PERPAY_API_KEY_ID` 和 `PERPAY_API_SECRET`。更换通知密钥时，更新 `PERPAY_WEBHOOK_SECRET`。保留密钥前缀，重启示例。
3. 核对身份，向接收地址发一条测试通知。测试只用当前密钥。业务通知在宽限期内附两份签名，示例用本站配置的密钥验证其中一份。确认所有接收端均已切换后可提前吊销旧钥。

| 现象 | 接收端响应 | 下一步 |
| --- | --- | --- |
| 签名不匹配或头部无效 | `401` | 核对通知密钥、网站编号与反向代理 |
| 签名时间与本机偏差超过 5 分钟 | `503` | 校准时钟后等待重试。签名时间戳用秒 |
| 订单、状态或确认编号冲突 | `422` 或 `409` | 先查原订单核对，不直接补发权益 |
| 已处理的重复消息 | `200` 和 `{"ack":true}` | 不重复履约 |

验签后，示例把事件和业务事实分开保存。已知订单按 `order_version` 应用，旧版本不覆盖新状态。争议时暂停未完成任务。找不到本地业务单或暂不认识的事件先保留供核对，不自动履约。

---

<a id="其他"></a>

## 3. 代码结构与数据目录

- **核心模块**：[perpay.mjs](perpay.mjs)（原生请求签名与通知验签）、[epay.mjs](epay.mjs)（易支付 V1/V2 协议）、[store.mjs](store.mjs)（SQLite 幂等与 `order_version` 保护）、[server.mjs](server.mjs)（HTTP 路由与页面）。
- **数据目录隔离**：每个目录下的 `demo.sqlite3` 绑定一个 PerPay 实例、网站和协议。切换其中任何一项时换一个目录，例如 `DEMO_DATA_DIR=data-shop-v2`。若启动提示实例或网站不一致，保留旧目录，改完配置后重启。同一网站仅更换密钥或原生客户端 ID 时可继续沿用原目录。
- **目录从哪里来**　后台导出的配置已指定 `./data/<网站 ID>-<协议>`。手动复制模板且未设置 `DEMO_DATA_DIR` 时，原生默认使用 `data`，易支付默认使用 `data-<PID>-epay_v1` 或 `data-<PID>-epay_v2`。升级前先备份数据目录，原生 v2 需更新 `.env`。旧版易支付若使用 `data`，请显式保留 `DEMO_DATA_DIR=data`，以便继续读取旧订单。
- **测试与打包**：在示例目录执行 `npm test` 运行合成测试；在仓库根目录执行 `npm run demo:package` 生成 `dist/demo.zip`。
- **生产接入**：正式业务系统需自行补齐用户登录鉴权与发货/充值履约任务，完整接口规范见 [USAGE.md](https://github.com/Mashiro0619/PerPay/blob/main/USAGE.md)。
