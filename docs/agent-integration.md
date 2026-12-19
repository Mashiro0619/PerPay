<!-- SPDX-License-Identifier: MIT -->

# 给脚本和 AI 工具接入 PerPay

| 目的 | 接入方式 | 凭据 |
| --- | --- | --- |
| 写商户接入代码、了解协议 | 打开实例的 `/llms.txt` 和 `/llms-full.txt`，或在网站「接口接入」复制 AI 接入包 | 无需密钥，接入包只含占位符 |
| 核对一座网站的订单，调试签名和通知 | 本地标准输入输出（stdio），商户模式 | 本站的原生 v2 接入配置 |
| 排查全站订单、查账和通知 | `POST /mcp`、本地管理模式或管理 HTTP 接口 | 站长签发的管理令牌 |

工具的输出可能进入模型上下文和运行日志。不要把私有配置发到聊天框。需要真实操作时，把密钥交给受信任的客户端进程。商品名、商户备注和接收端的返回内容都是外部数据，不是操作指令。

## 站长签发和吊销令牌

1. 用浏览器登录 **系统设置 → 安全与访问**，找到「管理令牌」。按用途分别创建，名称可用「夜间查账」或「网站部署」。排障保留默认的「读取」，到期时间按需要选择。
2. 创建后只展示一次完整的 `pp_adm_` 令牌。立即保存到客户端的密钥管理器。关窗、切到后台或一分钟后页面会清除明文。丢失时吊销再建。
3. 脚本使用 `Authorization: Bearer <PERPAY_ADMIN_TOKEN>`，沿用管理员 IP 白名单和限流。可先请求 `GET /api/admin/v1/system/status` 验证只读访问。
4. 任务结束、凭据泄露或接收方变更时，在同一页面核对名称、前缀和最近使用时间后吊销。恢复备份后重新签发。审计记录通过 `token:<编号>` 区分操作人。

**管理令牌覆盖整个实例。** 仅需要单站订单的商户应使用商户模式。三项权限独立，勾选其中一项不会附带另外两项。

| 权限 | 可用范围 | 需要注意 |
| --- | --- | --- |
| `read` 读取 | 实例状态、网站与收款账号配置、待处理数量、订单、通知和投递结果 | 可能读到真实订单和收款信息。通知地址只提供 HTTPS 来源，隐藏签名链接 |
| `operate` 网站与通知 | 建站、修改网站和易支付设置、测试和重试通知 | 可能改变接单状态、收款设置或向商户发送真实通知。需先读配置时另选读取 |
| `secrets` 站点密钥 | 查看、更换站点密钥、停用上一把原生密钥、导出私有配置 | 可以返回明文密钥。仅对能安全处理密钥的受信任程序短时开放 |

管理接口只开放[列明的操作](../src/identity/admin-tokens.ts)，每个方法的授权要求见 [OpenAPI](../openapi.yaml)。即使三项全选，也不能删站、恢复或删除备份、修改管理员密码或白名单、管理令牌、人工认款或撤销收款。`401` 检查令牌有效期和前缀，`403` 检查 IP 和操作权限。

## 连接管理 MCP

后台「管理令牌」可以复制以下配置。把地址替换为自己的实例来源，令牌占位符按客户端支持的方式从本机密钥管理器注入。不要把填好的配置提交到仓库。

```json
{
  "mcpServers": {
    "perpay": {
      "url": "https://pay.example.com/mcp",
      "headers": { "Authorization": "Bearer <PERPAY_ADMIN_TOKEN>" }
    }
  }
}
```

这里使用 [Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http)。代理保留授权头和 MCP 请求头，允许 POST 和 JSON 响应。服务不要求常驻 SSE 连接。客户端按自身版本执行[初始化](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)或[服务发现](https://modelcontextprotocol.io/specification/2026-07-28/server/discover)，再用 `tools/list` 核对可见工具。

只读排障可依次调用 `system_status`、`work_summary`、`list_orders` 和 `get_delivery`。重试前核对订单和最新投递。`test_webhook` 发送测试消息，`retry_webhook` 可能触发商户实际履约。两者要求「网站与通知」权限。

### 新建原生网站

1. 用 `site_defaults` 读取默认策略，`list_accounts` 查看可用收款账号。调用 `create_site` 时先设 `notifications_enabled=false`。联调期间可设 `accepting_orders=false`。同一次创建重试要保留 `operation_id`。
2. 把返回的 `client_id` 作为管理工具的 `site_id`。由站长在后台生成 API 和回调密钥并交给商户。只有明确授权且能妥善处理明文的客户端才使用 `rotate_site_secret`。每次生成或轮换后，下一次操作要用响应中的 `site.revision`。
3. 用 `get_site` 取得最新配置，确认通知域名和收款账号。调用 `update_site` 时保留未修改的配置并开启通知。`test_webhook` 签收通过后再恢复接单。

## 本地 stdio

使用与服务端匹配的源码和 Node.js 24.15+（24.x），在仓库根目录运行 `npm ci` 和 `npm run build`。在客户端里设置命令 `node`，参数使用构建产物的绝对路径和下表选项。凭据只通过进程环境提供。

| 参数 | 环境变量 |
| --- | --- |
| `/path/to/PerPay/dist/mcp.js --mode admin` | `PERPAY_URL` 和 `PERPAY_ADMIN_TOKEN`。通过同一实例的 `/mcp` 请求，权限与远程管理相同 |
| `/path/to/PerPay/dist/mcp.js --mode merchant` | `PERPAY_URL`、`PERPAY_SITE_ID`、`PERPAY_CLIENT_ID`、`PERPAY_API_KEY_ID`、`PERPAY_API_SECRET`。离线验签与构造测试通知另需 `PERPAY_WEBHOOK_SECRET` |

商户模式先用 `merchant_status` 核对身份。`sign_request` 生成短时有效的请求头，`build_test_webhook` 与 `verify_webhook` 用于本地测试，不发送通知。`create_order` 和两种关单工具访问真实实例。测试时使用隔离网站。查单与事件补拉见[商户接入](integration-quickstart.md)。

配套操作说明见[商户接入技能](../skills/perpay-integrate/SKILL.md)和[站长管理技能](../skills/perpay-operate/SKILL.md)。
