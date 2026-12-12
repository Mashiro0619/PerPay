<!-- SPDX-License-Identifier: MIT -->

# 项目交接状态与 2.0.0 路线图

本文档记录 PerPay 在 **`1.2.0` 发布前夕** 的代码状态、分支布局、待完成发布验收项，以及已与项目负责人确认的 **`2.0.0` 下一代原生协议与 Agent 生态规划**，用于不同开发者或 AI Agent 无缝接手后续推进。

相关工程文档：[AGENTS.md](../../AGENTS.md) · [开发导航](README.md) · [前端开发](../../web/README.md) · [开发验证](ui-verification.md)

---

## 1. 当前版本状态（`1.2.0` 发布候选）

- **活跃分支**：`dev/1.2.0`（纯本地开发分支，尚未合入 `main`，尚未推送远端）。
- **线上已发布基线**：`main` = `origin/main` = `v1.1.1`（Schema `v52`）。
- **源码与数据库版本**：`APP_VERSION = "1.2.0"`，Schema **`v54`**，兼容范围 **`51—54`**（支持从 `1.0.0` / `1.1.x` 自动备份并无损升级；`< 51` 需先升级至 `1.1.1`）。
- **最近一次完整验证结果**（均已通过，0 失败）：
  - `npm run check`：版本一致性（`1.2.0`）、OpenAPI 生成同步校验、三端 TypeScript 类型检查（`server` / `admin` / `ui`）、后台与收银台/SSR 构建、服务端编译、Node 后端测试（`1,626` 通过、`0` 失败、`3` 平台跳过）、React 管理端测试（`27` 文件 `420` 通过、`0` 失败）。
  - `node --test examples/node-client/test/*.test.mjs`：`58` 通过、`0` 失败。

### `dev/1.2.0` 已完成的主要里程碑

1. **自定义收银台 1:1 设计器与主题库（Schema `v54`）**：
   - 同源鉴权预览 `/admin/checkout-preview` 直接渲染真实买家端 `CheckoutApp`，支持桌面/平板/375px 手机/全屏与点击热区联动；
   - 新增 `checkout_themes` 与 `checkout_assets` 表，支持多站复用主题、JSON 导入导出、PNG/WebP 横幅/背景/客服二维码托管、5 套桌面版式、安全作用域 CSS 沙箱、自动 WCAG AA 品牌色校准与可调序内容积木。
2. **管理端前端重写与交互打磨**：
   - 基于 shadcn `base-nova` + Base UI 重写后台 SPA，支持桌面/移动双端、浅深色主题、侧边栏图标收缩、总览/设置累计图、统一审计日志（含 HTTP 上下文与按需低噪声活动流）、多站点筛选、双月日期选择器与轮询预设优化。
3. **后端架构精简与发布前审计全量修复**：
   - 移除 Docker 在线自更新伴生器、历史分库归档子系统、单账号旧站兼容层、审计无密钥哈希链与支付宝原始报文落盘层；
   - 合并 `v1—v51` 历史迁移为基线，完整保留 `v51`/`v52` 到 `v54` 的升级与恢复不变量；
   - 解决全部四轮发布前审查发现（归档幂等、付款归属、恢复清锁、会话作废、旧白名单升级、后台写操作版本绑定、备份健康与双架构验收基线）。
4. **原生协议（`/api/v1/*` 与异步通知）1.2.0 兼容加固**：
   - **零数据库迁移**（保持 `v54`）且 **100% 兼容线上 Native v1 商户**；
   - 完成两轮对抗性代码审查并清零全部 P0/P1/P2 问题（`client_id` 枚举消除、IP 预认证 + 站点验签后双层限流 `429 api_rate_limited`、密钥轮换竞态 `401` vs Nonce 重放 `409`、`422 error.fields`、`actions/close` 兼容空体/`{}` 与惰性过期刷新、有界 `gzip`/`deflate`/`br`/`zstd` ACK 解压、RFC 9110 `charset` 与严格 `Retry-After` 解析、超长非 200 错误页保留重试、停机前取消不耗重试额度、原生已撤销 `PAYMENT_CONFIRMED` 拦截、切换 `notification_origin` 隔离旧域名队列、全链路暴露 `webhook_key_id`、`examples/node-client` 同步加固）。

---

## 2. `1.2.0` 正式发布前剩余动作清单

在将 `dev/1.2.0` 合入 `main` 并发布 `v1.2.0` 前，接手方建议按顺序核对以下收尾项（均需用户确认后再执行推送或发版）：

1. **浏览器 E2E 回归**：运行 `npm run test:ui -- --project core`，确认全部核心流、CSP 与无障碍断言通过（当前仅在 CI/手工阶段跑，未包含在 `npm run check` 中）。
2. **README 截图复核（可选）**：如认为 `1.2.0` 新版界面与现有 `docs/screenshots/` 差异较大，可按[README 截图规范](ui-verification.md#readme-截图)重拍更新。
3. **Linux 容器升级与崩溃恢复验收（推荐）**：按[Linux 升级与进程恢复](ui-verification.md#linux-升级与进程恢复)对 `1.2.0` 候选镜像执行 `v1.1.0`/`v1.1.1`（`v52`）→ `1.2.0`（`v54`）升级与 `SIGKILL` 恢复验证。
4. **合并与发版（须经用户明确确认）**：将 `dev/1.2.0` 合并（推荐 Fast-Forward 或清晰合并）至 `main`，推送 `main` 并推送 `v1.2.0` 标签触发 `.github/workflows/release.yml`。

---

## 3. 仓库分支现状说明

接手时注意区分本地分支职责，避免误切旧历史分支：

| 分支 | 状态与说明 |
| --- | --- |
| `dev/1.2.0` | **当前主开发/发布候选分支**（所有最新工作都在此分支） |
| `main` | 与 `origin/main` 同步，停留在已发布的 `v1.1.1`（`5b36f1aa`） |
| `refactor/backend-slim`、`refactor/shadcn-admin-ui`、`feat/1.0.0`、`fix/review-*`、`rewrite/candidate*` | 早期阶段遗留的本地参考分支，其有效工作均已合入或取代，待 `1.2.0` 发布后可由用户决定是否清理 |

---

## 4. 已确认的 `2.0.0` 架构路线图

产品版本策略已明确：**`1.2.0` 发布后直接进入 `2.0.0`**。`2.0.0` 作为大版本更新，**直接移除 Native v1 协议**（不背双版本兼容包袱；易支付 V1/V2 保持不变），一次性交付面向长期演进的 Native v2 协议、高可靠异步调度架构与完整 AI Agent 生态。

> 以下规格基于前期深度方案评审与需求对齐沉淀；正式动手开发 `2.0.0` 前建议基于 `main`（`v1.2.0` 发布后）新建 `dev/2.0.0` 分支，并按阶段拆解实施。

### 4.1 原生协议 v2（直接替换 v1，防未来 v3）

- **稳定路径与简化签名**：
  - HTTP 路径保持 `/api/v1/*`（或按最终评审决定是否升级路径，但签名头统一为 `v2`）；
  - 入站与出站统一使用 **Unix 秒**、密钥直接取 **UTF-8 字节**计算 HMAC-SHA256（去除 `base64url` 解码门槛）、签名统一 `v2=<64-lowercase-hex>`；
  - 入站 Nonce 放宽为 `16–64` 位 `[A-Za-z0-9._-]`（直接兼容 UUIDv4）；入站签名直接拼接原始 `origin-form path + query`（去除 v1 复杂的路径/查询重编码规范化规则）；
  - 自识别密钥前缀：`pp_api_`（API 密钥）、`pp_wh_`（回调密钥）、`pp_adm_`（管理 API Token）。
- **Webhook v2 契约**：
  - 固定 `User-Agent: PerPay-Webhook/2.0`；
  - ACK 简化为 HTTP `200` + `application/json` + 严格 `{"ack": true}`（沿用 `1.2.0` 已落地的有界解压与 `charset` 兼容）；
  - 载荷增量字段：`site_id`、`payment_channel`（默认 `"alipay"`）、`metadata`、`alipay_order_no`、`paid_at`、`paid_at_precision`，以及 `PAYMENT_DISPUTED` 的 `reverses_operation_id` / `reason`；
  - 移除未实现的僵尸事件 `REFUND_UPDATED`（后台「外部退款标记」明确为内部对账备注）；
  - 在 `src/notifications/model.ts` 同步导出官方 `verifyWebhookSignature()`（支持宽限期多签名拆分验签）。
- **新增商户业务能力与扩展位**：
  - 下单 `POST /api/v1/orders` 支持可选 `metadata`（Stripe 风格扁平 `string -> string`，≤20 键、键 1–64 ASCII、值 ≤256 字符、总计 ≤4 KiB，纳入幂等指纹并透传至订单与 Webhook）、可选 `channel`（默认 `"alipay"`）、可选 `expires_in_seconds`（受站点上下限约束）；
  - 新增列表与便捷接口：`GET /api/v1/orders`（游标分页 + 过滤）、`GET /api/v1/events`（游标分页 + 过滤）、`POST /api/v1/orders/by-merchant-no/{merchantOrderNo}/actions/close`；
  - 统一错误体增强 `error.retryable: boolean` 与安全 `error.hint`（鉴权 `401` 严禁借 `hint` 泄露站点是否存在或具体子原因）；
  - `actions/close` 对已付款/有争议订单统一明确返回 `409 order_close_not_allowed`；
  - 新增后台实时测试回调接口 `POST /api/admin/v1/sites/:clientId/webhooks/actions/test`（发送不落库的合成事件 `WEBHOOK_TEST`，返回 DNS/TLS/HTTP/耗时/ACK 完整诊断报告）。

### 4.2 零停机双密钥宽限期与按站并发隔离调度

- **24 小时自动宽限期双密钥轮换**：
  - 轮换 API/Webhook 密钥后保留旧密钥 24 小时（支持配置宽限小时数与随时手动提前作废 `revoke-previous`）；
  - 宽限期内入站 API 同时接受新旧密钥，出站 Webhook v2 自动附带双签名 `v2=<active>,v2=<previous>`，商户单密钥即可无感平滑切换。
- **按站并发隔离 Webhook 调度器与健康隔离**：
  - 调度池升级为全局并发上限 8、单站最多 1 个在途 worker（保证单站/单订单有序的同时避免慢站拖垮健康站）；
  - 单站商户回调持续故障仅标记该站通知健康降级，**不再把整机 `/readyz` 打成 `degraded`**（仅调度引擎自身故障时整机降级）；
  - 同步优化热路径与空闲轮询（`insertOutboxEvent` 同事务同步物化第 1 代投递，消除高频扫表）。

### 4.3 数据库 Schema `v55` 规划（零重建核心资金表）

1. `payment_orders` 新增 `metadata_json TEXT`（带 JSON 对象与 `<= 4096` 字节 `CHECK` 约束）。
2. 新增 `site_secret_grace` 表（`PRIMARY KEY (client_id, secret_name)`，存加密旧密钥、版本、`key_id`、指纹与 `expires_at`）。
3. 新增 `admin_api_tokens` 表（`token_id`、`name`、`token_prefix`、`token_hash` 唯一索引、`scopes_json`、`expires_at`、`last_used_at`、`last_used_ip_hash`、`revoked_at`、`created_at`、`created_by`）。
4. 新增针对性部分/覆盖索引：`webhook_deliveries(lease_expires_at) WHERE status = 'LEASED'`、`webhook_deliveries(status, target_id)` 活跃状态部分索引、`payment_orders(api_client_id, created_at DESC, order_id DESC)`、`outbox_events(aggregate_id, created_at DESC, outbox_event_id DESC)`、`admin_api_tokens(revoked_at, expires_at)`。

### 4.4 面向 AI Agent 的官方生态套件

- **受限管理端 API Token（`pp_adm_`）**：
  - 仅允许浏览器登录的管理员创建/列表/吊销，库内仅存 SHA-256 哈希、强制有效期、受管理员 IP 白名单与限流保护，审计归因 `actor_type = 'ADMIN'`、`actor_id = 'token:<id>'`；
  - 三级作用域：`read`（只读排障）、`operate`（建站/改配置/测回调/重试通知）、`secrets`（查看与轮换站点密钥，默认不勾选）；
  - **硬编码永久禁区**：禁止 Token/MCP 执行删站、备份恢复/删除、修改管理员密码/白名单/管理其他 Token、人工确认或撤销收款。
- **零依赖内置 MCP Server（`src/mcp/`）**：
  - 通道 1：服务端内置 Streamable HTTP `POST /mcp`（站长运维模式，校验 IP 白名单 + Bearer `pp_adm_` + 作用域）；
  - 通道 2：本地 stdio CLI（`dist/mcp.js`），支持 `--mode admin`（站长运维）与 `--mode merchant`（商户 Native v2 接口调用 + 离线签名/验签/构造测试回调调试工具）。
- **官方 Skills 与发现入口**：
  - 仓库内置 `skills/perpay-integrate/`（业务接入与端到端联调）与 `skills/perpay-operate/`（部署、升级与故障排查）；
  - 实例暴露公开只读 `GET /llms.txt` 与 `GET /llms-full.txt`（零站点与密钥信息泄露）；
  - 后台「接口接入」提供「复制 AI 接入包」按钮（带脱敏站点配置与 `.env` 模板，绝不含明文密钥），安全设置页提供 API Token 管理与一键复制 MCP 客户端 JSON。

---

## 5. 产品特性候选池（后续版本评估项）

以下为此前与项目负责人讨论过、尚未排期立项的业务功能候选，可在 `2.0.0` 或后续小版本按优先级推进：

1. **站长消息推送**：异常告警、停单告警、每日营收/到账提醒（如 Webhook / Telegram / Bark / 企微等）。
2. **收款风控与分流增强**：收款账号日/月收款限额、均衡/主备分流策略、业务网站单笔金额上下限。
3. **可选「随机小额立减」**：替代固定微额加价以提升买家付款接受度（涉及核心应付金额分配与对账逻辑，需独立设计并充分验证）。
4. **多语言原生接入代码片段**：后台「接口接入」提供 Node.js / Python / Go / PHP 可复制接入片段（结合 `2.0.0` 测试回调与 AI 接入包统一落地）。
5. **进阶安全与运维特性**：管理员两步验证（2FA / TOTP）与 Passkey 一键登录、免开发独立收款链接（打赏页/单品页/临时码）、自动云端异地备份（S3/WebDAV 等对象存储）。
