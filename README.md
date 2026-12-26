<!-- SPDX-License-Identifier: MIT -->

<p align="center">
  <img src="web/src/assets/favicon.svg" alt="PerPay" width="64" height="64">
</p>
<h1 align="center">PerPay</h1>
<p align="center"><strong>面向个人开发者、可自部署的支付宝个人收款系统</strong></p>
<p align="center">静态收款码收银台 · 自动查账对账 · 多网站与多账号 · 原生 API 与易支付 V1/V2</p>

<p align="center">
  <a href="https://github.com/Mashiro0619/PerPay/releases"><img src="https://img.shields.io/github/v/release/Mashiro0619/PerPay?include_prereleases&label=Release" alt="最新发布"></a>
  <a href="https://github.com/Mashiro0619/PerPay/pkgs/container/perpay"><img src="https://img.shields.io/badge/GHCR-amd64%20%7C%20arm64-2496ED?logo=docker&logoColor=white" alt="Docker：amd64 和 arm64"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Mashiro0619/PerPay" alt="MIT License"></a>
</p>

<p align="center">
  <a href="#部署">快速部署</a> ·
  <a href="docs/alipay-setup.md">支付宝配置</a> ·
  <a href="docs/epay-integration.md">易支付接入</a> ·
  <a href="docs/integration-quickstart.md">原生 API 接入</a> ·
  <a href="docs/README.md">文档目录</a> ·
  <a href="CHANGELOG.md">更新日志</a>
</p>

---

> 当前源码为 **2.0.0-alpha.1 内部版本**，仅供隔离联调，不对外发布。正式部署请使用 [1.2.1 的说明和接入文档](https://github.com/Mashiro0619/PerPay/tree/v1.2.1)。下方的稳定版部署命令不会安装未发布的功能。

## 工作方式

PerPay 在服务器上查账，手机无需运行监听程序。

1. 业务网站创建订单。每站可选加价、减价或双向调价，也可优先按原价收款。比如一件 80 元的商品，收银台显示 **79.99 元**，买家就付 79.99 元。
2. 买家扫描静态收款码付款。PerPay 定时读取支付宝流水，根据收款账号、实际到账金额和付款时间推断对应的订单。
3. 配置通知后，PerPay 会向订单指定的地址发送签名通知。业务网站也可以主动查单。发货前核对收款状态、订单号和金额，人工确认的实收可能与应付不同。

静态码没有订单号。买家输错金额、扫旧码或重复付款时，款项可能找不到对应订单，也可能匹配到另一单。遇到这种情况，请买家提供订单号和支付宝付款凭证，由管理员[核对流水并处理](USAGE.md#支付宝流水与人工对账)。

## 主要功能

| 类别 | 说明 |
| --- | --- |
| 支付协议与收银台 | 支持 Native v2、Webhook v2 和易支付 V1 / V2，可在收银台工坊预览外观、保存主题并跨网站复用 |
| 多网站与多账号 | 单实例支持多个业务网站与多个支付宝收款账号，支持固定、随机及按权重分配 |
| 查账与回调通知 | 服务端定时查账，自动发送签名通知并支持退避重试与后台手动重发 |
| 对账与异常处理 | 自动关联流水与订单；异常、冲突和通知失败集中处理，支持人工关联与争议撤销 |
| 统计与导出 | 今日指标、7/30/90 天趋势、按网站汇总、订单筛选与 CSV 导出 |
| 运维与备份 | Docker 部署、定时自动备份、网页/命令行恢复与版本更新 |

## 界面预览

以下截图基于内置演示数据生成：

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>全部网站总览</h3>
      <p>查看今日核心指标、收款趋势与待处理数量。</p>
      <a href="docs/screenshots/dashboard-light.png"><img src="docs/screenshots/dashboard-light.png" alt="PerPay 全部网站总览：今日指标、收款趋势与待处理数量" width="100%"></a>
    </td>
    <td width="50%" valign="top">
      <h3>单网站工作台</h3>
      <p>切换到单个业务网站，管理所属订单、金额与状态。</p>
      <a href="docs/screenshots/workspace-site.png"><img src="docs/screenshots/workspace-site.png" alt="PerPay 单网站订单：商品、金额与付款状态" width="100%"></a>
    </td>
  </tr>
</table>

## 前置条件

1. **运行环境**：已安装 Docker 与 Docker Compose v2 的服务器（支持 `amd64` / `arm64`，Windows 可使用 WSL2）。
2. **域名与 HTTPS**：正式收款需要公网域名、HTTPS 证书及反向代理（如 Nginx）；仅本机试用可使用 `http://localhost:6190`。
3. **支付宝收款码与开放平台应用**：需准备支付宝收款码或经营码，以及一个**已上线**且已开通「账务明细查询」权限的支付宝开放平台应用，详见 [支付宝配置指南](docs/alipay-setup.md)。

> **免责声明**：PerPay 是独立开源的自部署软件，并非支付宝官方产品。在法律允许范围内，因使用本项目导致的账号风控、受限、收付款异常或资金损失均由使用者自行承担，详见 [DISCLAIMER.md](DISCLAIMER.md)。

---

## 部署

<a id="1-下载配置"></a>

### 1. 下载配置

下列命令下载的是 `main` 分支的 Compose 模板，默认使用最新稳定版镜像 `latest`。要部署指定版本，请下载[对应 Release](https://github.com/Mashiro0619/PerPay/releases) 附带的 Compose 文件，并按该版本的文档操作。

```sh
mkdir -p perpay
cd perpay
curl -fsSLo docker-compose.yml https://raw.githubusercontent.com/Mashiro0619/PerPay/main/docker-compose.yml
```

<a id="2-修改配置"></a>

### 2. 修改配置

编辑 `docker-compose.yml` 顶部变量：

| 配置项 | 说明 |
| --- | --- |
| `x-perpay-public-url` | **必填**。外部访问地址，如 `https://pay.example.com`（不含路径）。本机试用填 `http://localhost:6190`。 |
| `x-perpay-trusted-proxy-cidrs` | HTTPS 反代部署必填。填写容器实际看到的代理来源 IP 或网段。本机直连时留空。 |
| `x-perpay-host-port` | 默认 `127.0.0.1:6190:6190`（仅监听本机供反代转发）；端口冲突时修改宿主机端口。 |
| `x-perpay-image` | 默认 `ghcr.io/mashiro0619/perpay:latest`。 |
| `x-perpay-setup-token-enabled` | 默认 `"true"`，首次创建管理员需输入启动日志中的一次性口令，建议保持开启。 |

正式部署需通过反向代理提供 HTTPS 并转发至 `http://127.0.0.1:6190`，配置示例与代理 IP 获取方法见 [反向代理部署](docs/reverse-proxy.md)。

<a id="3-启动"></a>

### 3. 启动服务

```sh
docker compose config --quiet
docker compose up -d
docker compose ps
```

若启动异常，可执行 `docker compose logs --tail=100 app backup` 查看日志。

---

## 初始化

### 配好收款账号和网站

1. 打开 `https://你的域名/admin/`（本机试用访问 [http://localhost:6190/admin/](http://localhost:6190/admin/)）。执行 `docker compose logs --tail=100 app`，在最新一条 `administrator_setup_required` 日志中找到 `setup_token`，填入「初始化口令」，设置至少 6 个字符的管理员密码。
2. 进入 **收款账号**，按[支付宝配置指南](docs/alipay-setup.md)填写 App ID、交换公钥并上传收款码。保存后点击 **测试连接**，等账号显示「最近同步」时间。
3. 在 **业务网站** 新建网站，填写名称并选中刚配置的收款账号。保持「创建后立即接收新订单」开启，点击 **创建网站**。新网站默认关闭回调通知，回调和回跳域名可以稍后再填。

### 先试收款，再验证回调

- **确认能收钱**　建站后会自动打开 **接入与设置 → 接口接入**。点击 **发起测试收款**，创建一笔小额订单。**这是实际转账，不会自动退款，也不会通知业务网站。** 打开收银台，按完整应付金额扫码付款。收款确认后，打开订单详情核对确认方式和实收金额。
- **确认业务网站能收到通知**　按[易支付 V1/V2](docs/epay-integration.md)或[原生 API](docs/integration-quickstart.md)配置凭据，在 **接入与设置 → 基本信息** 填写回调通知域名并启用回调。再从业务网站发起带通知地址的订单并付款，到 **回调通知** 查看「已送达」，同时核对业务网站是否已正确处理订单。

---

## 更新

2.0 只接受从 1.2.0 或 1.2.1 的 v54 直接升级。原生商户须同时切换下单端、通知接收端和密钥。确认没有待付订单和待投递通知后再停机，具体见[切换说明](docs/releases/v2.0.0-alpha.1.md)。易支付 V1/V2 保留。

升级到 1.2.1 前，请先读[升级提示和旧版注意事项](docs/releases/v1.2.1.md#升级前必读)。启用过一键更新的实例须先[停用旧更新服务](docs/maintenance.md#停用旧版一键更新)。

在 **系统运维 → 版本与更新** 查看当前版本。升级前先暂停新订单，备份数据库并单独保存原主密钥。按[更新与回滚](docs/maintenance.md#固定版本与回滚)核对目标镜像、切换版本并检查查账和通知。

---

## 数据与备份

默认 Compose 会创建 3 个持久化数据卷。切勿执行 `docker compose down --volumes`，否则会删除全部数据与密钥：

| 数据卷 | 用途 |
| --- | --- |
| `perpay-data` | 核心数据库（订单、流水、配置、审计日志） |
| `perpay-backups` | 自动与手动生成的数据库备份 |
| `perpay-secrets` | 自动生成的主密钥（恢复加密配置时必需） |

- **定时备份**：默认每 24 小时备份一次，保留最近 7 份；可在后台 **系统运维 → 备份文件** 执行手动备份与恢复。
- **异地保存**：请定期将数据库备份与原主密钥加密导出并分开异地保存，操作步骤见 [维护与恢复](docs/maintenance.md#启用与验证备份)。
- **账号恢复**：[重置管理员密码](docs/maintenance.md#忘记管理员密码) · [关闭管理员 IP 白名单](docs/maintenance.md#管理员-ip-白名单与离线恢复)。

---

## 文档索引

| 主题 | 文档 |
| --- | --- |
| 支付宝与反代配置 | [支付宝配置指南](docs/alipay-setup.md) · [反向代理部署](docs/reverse-proxy.md) |
| 业务对接 | [易支付 V1/V2 接入](docs/epay-integration.md) · [原生 API 快速接入](docs/integration-quickstart.md) · [Node.js 示例](examples/node-client/README.md) · [管理令牌与 MCP](docs/agent-integration.md) |
| 接口与错误参考 | [使用与接口参考](USAGE.md) · [业务错误码与重试](docs/integration-errors.md) · [OpenAPI 规范](openapi.yaml) |
| 多网站与运维 | [多网站与多账号管理](docs/multi-site.md) · [维护、升级与恢复](docs/maintenance.md) · [数据与隐私](docs/privacy.md) |
| 二次开发 | [开发导航](docs/development/README.md) · [前端开发](web/README.md) · [开发验证](docs/development/ui-verification.md#本地预览) |

完整目录见 [docs/README.md](docs/README.md)，版本变更见 [CHANGELOG.md](CHANGELOG.md)。技术栈：Node.js 24 · TypeScript · Hono · SQLite · React · Vite · shadcn/ui。

## 反馈与贡献

欢迎在 [Issues](https://github.com/Mashiro0619/PerPay/issues) 提问、反馈问题或提出功能建议。外部 PR 仅接受小范围的缺陷修复、兼容性修复和文档纠错。新功能由维护者评估和开发，详见[贡献指南](CONTRIBUTING.md)。

## 许可证与友链

- 开源协议：[MIT License](LICENSE) · [免责声明](DISCLAIMER.md) · [第三方声明](NOTICE) · [安全报告](SECURITY.md)
- 友链：[Linux Do](https://linux.do/)
