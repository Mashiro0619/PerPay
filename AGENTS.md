<!-- SPDX-License-Identifier: MIT -->

# AGENTS.md — PerPay 工程协作与交接指南

面向接手 PerPay 开发、审查与维护的 AI Agent 及开发者。修改代码前请先阅读本文件与[项目交接状态与 2.0 路线图](docs/development/handoff-and-roadmap.md)。

## 1. 项目概览与当前状态

- **定位**：单进程 Node.js（Hono + 内置 SQLite + React/Vite/shadcn `base-nova`）自部署支付宝个人收款系统；支持多网站、多收款账号、1:1 自定义收银台与主题库、原生 HMAC API、易支付 V1/V2 兼容、自动查账对账与备份恢复。
- **运行环境**：Node.js `>=24.15.0 <25`（见 [package.json](package.json)）。
- **当前活跃分支与版本**：
  - `dev/1.2.0`：当前 `1.2.0` 发布候选分支（数据库 Schema `v54`，兼容范围 `51—54`，已合并 `v1.1.1` 发布历史，已完成收银台工坊/管理端重写/后端精简/发布前审计修复/原生 v1 协议安全与可靠性加固及两轮对抗性审查）。
  - `main`：线上最新已发布基线 `v1.1.1`（Schema `v52`）。
- **版本推进策略（已确认）**：先完成 `1.2.0` 验收并发布（零额外 Schema 变更、100% 兼容现有 Native v1 线上商户），随后直接推进 **`2.0.0`**（彻底移除 Native v1 切换到 Native v2、宽限期双密钥、按站并发隔离 Webhook 调度器与完整 Agent 生态）。详见[交接状态与 2.0 路线图](docs/development/handoff-and-roadmap.md)。

## 2. 必读工程文档

| 文档 | 内容 |
| --- | --- |
| [docs/development/handoff-and-roadmap.md](docs/development/handoff-and-roadmap.md) | 当前分支/发布清单、已完成里程碑、已确认的 `2.0.0` 架构决策与待定产品特性 |
| [docs/development/README.md](docs/development/README.md) | 源码模块导航、核心数据流、改动验证矩阵与契约约束 |
| [web/README.md](web/README.md) | 前端目录结构、Vite 联调、shadcn/Base UI 规范与后台交互安全不变量 |
| [docs/development/ui-verification.md](docs/development/ui-verification.md) | 本地预览、手工核对、Playwright E2E 与 Linux 容器升级/故障注入验收 |
| [docs/development/integration-epay-plan.md](docs/development/integration-epay-plan.md) | 支付宝 SDK 适配与易支付 V1/V2 协议不变量 |
| [USAGE.md](USAGE.md) · [openapi.yaml](openapi.yaml) | 原生协议与管理 API 契约（OpenAPI 为前后端类型单一事实来源） |

## 3. 不可破坏的核心不变量

1. **Git 操作纪律**：严禁在未经用户明确指示的情况下执行 `git push`、打 tag 或强推改写远端历史。
2. **数据库迁移不可变**：严禁修改已发布迁移及其校验和；新增 Schema 变更须在 [src/database/migrations.ts](src/database/migrations.ts) 追加新迁移、同步 [src/version.ts](src/version.ts) 与升级文档并通过 `npm run check:version`；`1.2.0` 发布前保持 Schema `v54` 不变。
3. **OpenAPI 单一事实来源**：任何接口或响应字段变更须先改 [openapi.yaml](openapi.yaml)，再执行 `npm run api:types` 生成 `web/src/api/generated/`，严禁手改生成目录。
4. **财务原子性与三线状态分离**：下单幂等、应付金额槽位分配与冷却、账本采集、对账确认与撤销必须在事务与多租户边界内执行；**收款确认状态**、**通知回执状态**与**外部退款标记**三条状态线严禁混用；已被撤销的 `PAYMENT_CONFIRMED` 严禁重试或补发（无论原生还是易支付）。
5. **安全与出站边界**：`/api/v1/*` 严禁出现 `client_id` 枚举预言机（先限流/格式校验/限长读体再查库解密）；密钥明文仅允许显式查看后短期驻留内存，不得进入常规查询缓存；所有出站 Webhook 必须经过公开地址校验、DNS 门控、严格 HTTP 状态码与有界响应/解压限制。
6. **文档与脚本校验**：`test/documentation.test.ts` 与 `test/maintenance-docs.test.ts` 会严格校验所有 Markdown 相对链接、标题锚点、版本号、Schema 兼容范围，以及文档中出现的每一个 `npm run <script>` 是否真实存在于 `package.json` 且不含本机绝对路径。

## 4. 常用开发与验证命令

```sh
# 完整发布级检查（版本、OpenAPI、三端类型检查、前后端构建与全部单测、服务端编译）
npm run check

# 单独运行 Node 调用端示例测试（58 项，不包含在 npm run check 中）
node --test examples/node-client/test/*.test.mjs

# 仅更新 OpenAPI 生成客户端
npm run api:types

# 全量构建并启动本地可编辑预览（默认 http://127.0.0.1:6192/admin/，密码 123456）
npm run build
npm run demo:preview -- --interactive

# Playwright 核心浏览器 E2E 回归
npm run test:ui -- --project core
```

> **Windows 提示**：在 Windows PowerShell 5.1 环境下避免使用 `&&` / `||` 链接命令（使用 `;` 并检查 `$LASTEXITCODE`）。
