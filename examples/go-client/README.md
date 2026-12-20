<!-- SPDX-License-Identifier: MIT -->

# PerPay 原生 v2 示例（Go）

零外部依赖的 PerPay Native v2 参考客户端与 Webhook 验签工具，仅使用 Go 标准库（要求 Go 1.22+）。

## 包含内容

- [perpay.go](perpay.go)：
  - `SignRequest()`：按原始请求路径、查询串与 UTF-8 正文字节生成 `v2=` HMAC-SHA256 签名头（JSON 序列化关闭 HTML 转义）。
  - `VerifyWebhook()`：按原始请求体使用 `hmac.Equal` 恒定时间验签（支持宽限期双签 `v2=...,v2=...`），拒绝缺失/重复头、超过 300 秒的时钟偏差及重复 JSON 键，并区分 `WEBHOOK_TEST`、`PAYMENT_CONFIRMED`、`PAYMENT_DISPUTED` 与未来事件。
  - `Client`：封装 Native v2 全部 9 个接口，禁用自动重定向、限制响应大小并核对 `site_id`。
- [perpay_test.go](perpay_test.go)：直接读取仓库 [`docs/development/native-v2/signature-vectors.json`](../../docs/development/native-v2/signature-vectors.json) 逐字节核对全部 17 份公开测试向量，并使用 `httptest.Server` 验证全部 9 个接口、错误解析与禁止重定向。

## 运行测试

```sh
cd examples/go-client
go test -v ./...
```

## 最小接入示例

```go
client, err := perpay.NewClient(
    "https://pay.example.com",
    "site_demo",
    "shop_demo",
    "0e1c5b30-c44e-49fe-87af-000000000101",
    "pp_api_...",
)
if err != nil {
    panic(err)
}
order, err := client.CreateOrder(ctx, map[string]any{
    "merchant_order_no": "ORDER-2026-001",
    "idempotency_key":   "ORDER-2026-001",
    "amount_cents":      8000,
    "product_name":      "月度订阅",
    "notify_url":        "https://shop.example.com/hooks/perpay",
})
```

生产环境请自行补齐事务收件去重、`order_version` 乱序保护与履约幂等，详见 [Native v2 协议说明](../../docs/development/native-v2/README.md)。
