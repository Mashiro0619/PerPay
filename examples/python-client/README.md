<!-- SPDX-License-Identifier: MIT -->

# PerPay 原生 v2 示例（Python）

零外部依赖的 PerPay Native v2 参考客户端与 Webhook 验签工具，仅使用 Python 标准库（要求 Python 3.10+）。

## 包含内容

- [perpay.py](perpay.py)：
  - `sign_request()`：按原始请求路径、查询串与 UTF-8 正文字节生成 `v2=` HMAC-SHA256 签名头。
  - `verify_webhook()`：按原始请求体恒定时间验签（支持宽限期双签 `v2=...,v2=...`），拒绝重复头、超过 300 秒的时钟偏差及重复 JSON 键，并区分 `WEBHOOK_TEST`、`PAYMENT_CONFIRMED`、`PAYMENT_DISPUTED` 与未来事件。
  - `PerPayClient`：封装 Native v2 全部 9 个接口（`status`、`create_order`、`get_order`、`get_by_merchant_no`、`close_order`、`close_by_merchant_no`、`list_orders`、`list_events`、`get_event`），禁用自动重定向、限制响应大小并核对 `site_id`。
- [test_perpay.py](test_perpay.py)：直接读取仓库 [`docs/development/native-v2/signature-vectors.json`](../../docs/development/native-v2/signature-vectors.json) 逐字节核对全部 17 份公开测试向量，并在本机回环 HTTP 服务上验证全部 9 个接口、错误解析与禁止重定向。

## 运行测试

```sh
cd examples/python-client
python3 -m unittest -v
```

## 最小接入示例

```python
from perpay import PerPayClient, PerPayError, verify_webhook

client = PerPayClient(
    url="https://pay.example.com",
    site_id="site_demo",
    client_id="shop_demo",
    key_id="0e1c5b30-c44e-49fe-87af-000000000101",
    secret="pp_api_...",
)

order = client.create_order({
    "merchant_order_no": "ORDER-2026-001",
    "idempotency_key": "ORDER-2026-001",
    "amount_cents": 8000,
    "product_name": "月度订阅",
    "notify_url": "https://shop.example.com/hooks/perpay",
})

# 收到 Webhook 时传入原始请求头与原始 bytes 请求体：
# result = verify_webhook(headers=request.headers, body=raw_body, secret="pp_wh_...", site_id="site_demo")
# 在事务中幂等保存事件与订单更新后返回 HTTP 200 和 {"ack":true}
```

生产环境请自行补齐事务收件去重、`order_version` 乱序保护与履约幂等，详见 [Native v2 协议说明](../../docs/development/native-v2/README.md)。
