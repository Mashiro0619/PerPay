<!-- SPDX-License-Identifier: MIT -->

# PerPay 开发与交接指南

PerPay 面向自部署的个人站长。一个 Node.js 进程用 Hono 和 SQLite 处理下单、查账、对账、通知及网页请求，定时备份由独立进程负责。后台和公开收银台使用 React 与 Vite。运行环境以 [package.json](package.json) 的 `engines.node` 为准。

动手前先看[当前开发任务和版本边界](docs/development/handoff-and-roadmap.md)，再核对当前提交、分支和本地改动。版本进度、待定方案和验收结果统一记在交接文档。

## 产品取舍

- 买家按页面应付金额付款。自行输错金额、扫旧码或重复转账，由买家联系管理员处理。保留现有查账和人工核对功能，不为这些情况猜测付款意图、限制相邻金额或增加审批。
- 两次真实转账是两笔钱。同一笔真实入账即使被不同账号配置重复采集，同时也只能有一次有效确认。改动时一起检查自动匹配、人工认款、撤销、重新确认与历史归档。
- 管理员可以凭实际凭证确认差额收款。界面应讲清应付、实收、差额和确认后对商户的影响。调整认款条件或回调金额含义前先确认业务规则。
- 先复现问题，再做能解决它的最小改动。性能改动用同一批数据比较付款等待、任务积压和结果正确性。SQLite 同步操作占用主线程时，其他网站的收款也会等待。

## 工程约束

1. **账务**　下单幂等、应付金额分配与冷却、流水入库、收款确认及撤销都要在各自事务内核对网站和账号归属。收款确认、通知回执、外部退款标记分别记录。原生和易支付都不得重试或补发已撤销的 `PAYMENT_CONFIRMED`。
2. **接口**　变更接口或响应先改 [openapi.yaml](openapi.yaml)，运行 `npm run api:types` 更新客户端。不要手改 `web/src/api/generated/`。现行商户契约见 [USAGE.md](USAGE.md) 和[易支付接入](docs/epay-integration.md)。
3. **数据库**　已发布的迁移和校验和保持不变。获准变更结构时在 [migrations.ts](src/database/migrations.ts) 追加迁移，同步 [version.ts](src/version.ts) 和升级说明，再运行 `npm run check:version`。
4. **鉴权和通知**　原生请求先限流、校验格式、限长读体，再查库解密。鉴权失败时不暴露 `client_id` 是否存在。明文密钥按需短时展示，不写入常规查询缓存。出站回调要检查目标地址和 DNS 解析结果，限制响应与解压大小，按协议判断 HTTP 状态和回执。
5. **交付**　保留已有工作区改动。合并、推送、打标签、改写远端历史和正式发布均按明确授权执行。开发时按改动范围手工核对，交接时记录候选提交、环境、实际结果和剩余工作。

## 按任务查文档

| 要做的事 | 入口 |
| --- | --- |
| 找模块、看数据流和改动影响 | [开发导航](docs/development/README.md) |
| 改后台、工坊或收银台 | [前端开发](web/README.md) |
| 对接支付宝或易支付 | [协议设计](docs/development/integration-epay-plan.md) · [接入指南](docs/integration-quickstart.md) |
| 做本地预览、浏览器回归或升级演练 | [开发验证](docs/development/ui-verification.md) · [维护指南](docs/maintenance.md) |

## 常用命令

在仓库根目录执行。Windows PowerShell 5.1 下逐条运行并检查 `$LASTEXITCODE`。本机临时测试文件放在 F 盘，预览前将 `TEMP` 和 `TMP` 指向独立临时目录。

```sh
npm run build
npm run demo:preview -- --interactive
```

预览地址为 `http://127.0.0.1:6192/admin/`，密码为 `123456`。预览使用临时库和模拟查账、通知。

- 发布检查用 `npm run check`。其中的 [Node 测试入口](test/client-demo.test.mjs) 已引入商户示例测试。单独核对示例可运行 `node --test examples/node-client/test/*.test.mjs`。
- 核心浏览器回归单独运行 `npm run test:ui -- --project core`。
- 文档改动核对相对链接、标题锚点、脚本名、版本和数据库兼容范围。用户指南只写当前可用的行为，计划放在交接文档。
