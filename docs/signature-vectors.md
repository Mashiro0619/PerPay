<!-- SPDX-License-Identifier: MIT -->

# 原生 v2 签名测试向量

[下载固定向量 JSON](development/native-v2/signature-vectors.json) · [请求签名规则](../USAGE.md#2-请求签名) · [通知验签与履约](development/native-v2/README.md#通知验签与履约) · [独立 Node.js 实现](../examples/node-client/perpay.mjs)

文件中的密钥、时间戳、标识和随机数均为公开测试值。用于离线比对，不能直接向部署实例重放。`site.api` 用于请求，`site.wh` 和 `site.previous` 用于通知。完整密钥按 UTF-8 编码，保留前缀。

## 先验证空正文

取 `vectors` 中的 `status`。`body` 为空字符串，正文长度为零。签名原文 `material` 如下，行间为 LF，末尾没有换行。

```text
perpay:api:v2
shop_demo
0e1c5b30-c44e-49fe-87af-000000000101
1794394330
0e1c5b30-c44e-49fe-87af-000000000500
GET
/api/v2/system/status
e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
```

用 `site.api` 计算 HMAC-SHA256 后，`X-PerPay-Signature` 应为 `v2=cf150c5b64201a87791225bb46f135565c8ed7963f3713c2fa69a7971ddc0652`。

## 再验证请求和通知

1. 解析外层向量 JSON 后，直接取 `body` 字符串的 UTF-8 字节。先比对 `sha256`，再比对 `material` 与签名。不要把 `body` 解析成对象后重新序列化。
2. `create` 和 `sameJson` 表达相同的下单意图，字节与签名不同。`encodedQuery` 用来检查查询参数顺序和百分号编码。两种关单方法都签零字节正文。
3. `paid`、`retry` 和 `manual` 用来区分事件、批次和尝试序号。校验通知时固定本地时钟，核对原始头和正文的站点与事件号。轮换期间签名头可含两份签名。
4. `disputed`、`reconfirmed` 和 `test` 分别覆盖撤销、重新确认与测试通知。撤销后不能重发旧成功，重新确认不能重复履约，测试通知不能发货。

在仓库根目录运行 `node --test test/native-v2-contract.test.mjs` 可重算向量并核对接口定义。
