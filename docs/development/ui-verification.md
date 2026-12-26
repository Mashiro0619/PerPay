<!-- SPDX-License-Identifier: MIT -->

# 开发验证

日常改动以对应维度的类型检查、构建与人工核对为主，自动化套件按需或在 CI 中执行。命令均在仓库根目录运行；环境要求见[开始开发](README.md#开始开发)，前端交互不变量见[后台交互约束](../../web/README.md#后台交互约束)。

## 本地预览

```sh
npm run build
npm run demo:preview -- --interactive
```

打开 `http://127.0.0.1:6192/admin/`（密码 `123456`）。预览进程仅监听 loopback，每次启动创建独立临时 SQLite 库、随机主密钥与演示数据（二维码不可真实付款，健康/查账/通知均由本地 mock 驱动），按 `Ctrl+C` 退出时自动清理临时库。

| 参数（置于 `--` 后） | 行为 |
| --- | --- |
| 无参数 | 只读预览：支持登录/登出，写接口拒绝，导出仍走鉴权 |
| `--interactive` | 允许管理 API 修改临时库，用于验证保存、校验、乐观锁冲突与删除 |
| `--official-updates` | 实际请求 GitHub Releases 检查更新，替代本地 mock |
| `--port <port>` | 指定监听端口（默认 `6192`） |

- **定位预置场景**：启动日志输出 `featured`（含完整收款与通知链路的示例订单）及 `scenarios.lifecycle` / `financial` / `ledger` / `notifications` ID 映射。重启后必须重新读取日志 ID 并重新登录（新临时库首次登录回到全部网站总览，同一实例再次登录保留原路径）。
- **代码更新流程**：停旧预览 → 重新构建 → 原端口启动，避免静态资源清单与服务端版本错位。需要前端 HMR 时按[开发与构建](../../web/README.md#开发与构建)挂接 Vite。

## 日常手工核对

执行完对应的 `typecheck` 与 `build` 后，按改动域对照检查：

| 改动域 | 核对清单 |
| --- | --- |
| 布局 / 文案 / 样式 | 桌面与窄屏、明暗主题、200% 字号缩放、矮视口下的可读性与滚动；纯键盘可达性 |
| 表单与配置 | 保存/取消/字段报错；切换编辑分组保留草稿；刷新失败、`revision` 冲突、请求超时/结果未知时的恢复路径 |
| 列表与详情抽屉 | 筛选/排序/分页；打开与关闭详情保留列表状态；详情直链刷新与浏览器前进/后退；关闭后焦点归位 |
| 多站点边界 | 请求 `client_id` 准确；全局视图与单站视图严格隔离；切换或删除网站后缓存、选中态与表单草稿不串站 |
| 账务与通知展示 | 下单/应付/实收金额区分、付款截止、收款确认状态、通知回执与重试原因；展开“核对凭据”/“支付宝交易编号”核对完整编号、来源标签与复制按钮 |
| 公开收银台 | SSR 首屏 HTML、Hydration 接管、禁用 JS 刷新降级、二维码展示、到期/关闭/争议终态、返回商家跳转 |

记录提交号、构建版本、浏览器版本、脱敏后的页面地址、操作步骤与实际结果。模拟数据、支付宝实付、真实商户回调和真机结果分开记录。

## 收银台工坊

从「系统设置 → 查账与默认」和单站「收银台」分别进入工坊。编辑器应占满浏览器窗口，手机可切换配置和预览。打开 1:1 预览后按 Esc 应返回编辑器。

进入前先改一项网站设置，保留草稿。修改外观后分别用返回按钮和浏览器后退，核对继续编辑、放弃、保存失败及保存成功的去向。工坊只提交外观，返回原设置页后先前的修改应仍未提交。

1. 在可编辑预览中准备两个网站，给它们设置不同的客服码、兑换链接和付款后跳转。记录买家页原貌，便于对照放弃、保存和跨站套用主题的结果。
2. 分别检查[版式与预设](../../src/shared/checkout-display.ts)。`CHECKOUT_DESKTOP_LAYOUTS` 定义全部可选版式（可在「版式」面板逐一核对），`CHECKOUT_STYLE_PRESETS` 定义精选整套预设。逐个套用预设，确认原有文案、图片、区块顺序和自定义 CSS 得到保留。选中二维码后拖动快捷栏，核对画布的位置和缩放比例不变。
3. 按[预览框](../../web/src/features/checkout-studio/checkout-preview-frame.tsx)检查桌面、平板和手机。当前手机内页为 390 × 844，设备边框和画布缩放另计。分别从手机、平板进入全屏，记录实际视口是否保持。另开真实买家路由，在窄屏核对长标题、应付差额、码图、倒计时和按钮。
4. 修改版式，选择客服码，在图片预览中取消，再放弃草稿。检查没有写入请求，刷新原订单确认图片未变。随后明确发布，刷新原订单并打开客服码核对。移除时也需确认。
5. 两个窗口先后打开同一图片的发布或移除确认框。第一处换图后，第二处仍用旧版本提交，应返回 `409`，买家页继续显示新图。
6. 另存主题并勾选复制横幅和背景。乙站套用后检查自己的客服码、公告、兑换和回跳。更新主题后先打开同步清单，再从另一窗口修改乙站。旧清单提交应返回 `409`，两站都不变。重新预览并确认后对照两站外观与业务配置。把实际结果记到[当前版本交接文档](handoff-and-roadmap.md)。

## README 截图

1. **视口与主题规格**：`1440×1000` CSS 视口、DPR `1`、浅色主题、100% 缩放；展开侧栏“业务网站”确保示例网站完整可见，再核对筛选条件与当前站点范围。
2. **数据脱敏与就绪时机**：使用全新只读预览（严禁导入真实库/账号/账单），网站/商品/付款人带“示例”标识，单号/流水号统一 `DEMO_` 前缀；等字体、接口数据、图表渲染完毕且骨架屏与动效结束后再截图。
3. **单屏截取**：仅截当前可见视口，保持原始比例；长页面选关键首屏分张截取，禁止整页长图缩放充当单屏图。
4. **成图质检**：核对数字、标签、边界与图表完整，无残留 tooltip/popover/loading/误选文本；按 README 实际展示宽度仍清晰可读。
5. **排版约定**：README 采用一行两列 HTML 表格（每列 `50%`，图片 `width="100%"`），保留原图尺寸并外包原图链接。

定稿存入 README 引用的素材目录；候选题材、参数和复核日志放独立工作目录，重拍时沿用相同规格与取景以便前后比对。

## 浏览器回归

基于 Playwright 的端到端测试（真实 Hono + SQLite + 签名与业务服务，仅 mock 支付宝与通知接收端，保留 CSP、站点/账号租户检查与财务幂等校验）。运行期间禁止并发重建或清理产物目录：

```sh
npx playwright install chromium
npm run build
npm run test:ui -- --project core
```

| 命令 | 作用 |
| --- | --- |
| `npm run test:ui` | 运行全部核心业务流、CSP 与无障碍回归 |
| `npm run test:ui -- ui-tests/admin-core-flows.spec.ts` | 运行单个 spec 文件 |
| `npm run test:ui -- ui-tests/admin-narrow.spec.ts` | 检查手机分类和按钮文字、第三页翻页、大字订单详情、工坊主题及失效链接。界面越界时从报告附件核对文字位置与截图 |
| `npm run typecheck:ui` | 检查 `ui-tests/` 及测试夹具类型 |
| `node scripts/summarize-ui-run.mjs <输出目录>` | 汇总单次运行结果（含失败 trace、截图及 axe 人工复核项） |

环境变量（见 [playwright.config.ts](../../playwright.config.ts)）：`PLAYWRIGHT_BROWSERS_PATH` 指定浏览器缓存；`PERPAY_UI_OUTPUT_DIR` 指定完整输出路径，未设置时默认写入 `.ui-audit/runs/<PERPAY_UI_RUN>/`。

<a id="现有-ci-与专项入口"></a>

## CI 与专项验证入口

| 入口 | 覆盖范围 |
| --- | --- |
| [ci.yml](../../.github/workflows/ci.yml) | `npm run check`、依赖审计、分片 Chromium `core` |
| [release.yml](../../.github/workflows/release.yml) | 版本号、OpenAPI、类型、单测、构建、依赖审计、Chromium `core`、双架构候选镜像的升级恢复与发布 |
| [container-validation.yml](../../.github/workflows/container-validation.yml) | 手动运行 Linux `amd64`/`arm64` 镜像扫描、1.2.0 和 1.2.1 升级与回退、1.2.0 大库检查、进程中断恢复、租约恢复及 Compose 备份还原，不发布镜像 |
| [支付宝 SDK 验证](../../scripts/validation/alipay-sdk/README.md) | SDK 适配器签名、验签、原始响应保存与传输限制（已纳入常规 Node 测试） |
| [易支付兼容验证](../../scripts/validation/epay/README.md) | 独立环境下用固定版本 PHP/Go SDK 与 New API 实测交互 |
| [调用端 Demo](../../examples/node-client/README.md) | 原生 / V1 / V2 端到端联调与接收端验签 |
| 查询基准脚本 | `scripts/benchmark-admin-queries.ts`、`scripts/benchmark-manual-candidates.ts`（通过 `node --experimental-strip-types` 运行） |

## 原生 v2 跨版本回归

日常 `npm run check` 会核对[旧请求和历史通知](../../test/native-v2-contract.test.mjs)、[旧游标和中断的商户补拉](../../test/client-demo.test.mjs)。本地不指定旧包时，商户两端都使用当前源码，额外模拟服务端增加展示字段。

GitHub 的 CI、发布检查和手动容器验收都通过[固定版本的商户示例](../../.github/actions/native-v2-baseline/action.yml)验证旧客户端。手动验收在 AMD64、ARM64 上分别运行。基线来自独立检出的提交，缺少任一模块或指向被测客户端自身时检查失败。更新基线时使用已核对的完整提交号，避免跟随移动的分支。

本机复测其他版本时，将可信的旧版 v2 `demo.zip` 解压到独立目录，指定包含 `perpay.mjs` 和 `store.mjs` 的路径。测试会加载其中的 JavaScript，使用临时数据库和合成凭据。不要指向商户生产目录。

```sh
PERPAY_PREVIOUS_V2_DEMO=/path/to/perpay-client-demo node --experimental-strip-types --test test/client-demo.test.mjs test/native-v2-contract.test.mjs
```

Windows PowerShell 中先用 `$env:PERPAY_PREVIOUS_V2_DEMO` 指定目录，再单独执行上面的 `node` 命令。在首个 v2 公开版本发布前，可用内部基线 `9db08295` 的 `examples/node-client`。发布后分别用首发版和上一稳定版验证，记录客户端来源和候选提交。

旧客户端需能验签当前服务发出的确认、撤销及换钥重试通知。旧程序下单后记录一笔已发货订单，另一笔补拉到第一页时关闭。新客户端打开同一份商户库，重试创建不改订单号、应付或有效期。续读到撤销后任务仍暂停。重读历史不重复登记，已发货的记录保持完成。另按[升级兼容规则](native-v2/README.md#2x-升级兼容)核对真实部署的回调、查单及履约端。

## Linux 升级与进程恢复

[run-linux-validation.mjs](../../scripts/validation/run-linux-validation.mjs) 针对预构建的本地 Linux 镜像执行升级、备份恢复与故障注入测试。宿主机需具备支持版本的 Node.js 与同架构 Docker，镜像须携带版本与 40 位 Commit SHA 的 OCI 标签。

- **升级基线**默认为 `1.2.0`（v54，`6f950cb4`）。复测补丁版时同时指定 `--baseline-version=1.2.1` 和 `--baseline-image=ghcr.io/mashiro0619/perpay:1.2.1`。脚本会核对镜像版本和提交号（1.2.1 为 `90ea8eb4`）。目标取自 [DATABASE_COMPATIBILITY.maximum](../../src/version.ts)。

```sh
node scripts/validation/run-linux-validation.mjs \
  --phase=all \
  --baseline-image=ghcr.io/mashiro0619/perpay:1.2.0 \
  --candidate-image=perpay-validation:candidate \
  --output=./.scratch/linux-validation
```

| 参数 | 覆盖内容 |
| --- | --- |
| `--phase=all` | 依次运行升级、崩溃恢复与存储专项 |
| `--phase=upgrade` | 升级 1.2.0，校验网站、换钥、订单来源和审计记录，验证旧事件按 v2 手动补发，新增业务并备份，在独立卷恢复新快照，再核对升级前的原版备份 |
| `--phase=recovery` | `SIGKILL` 故障注入恢复验证（可省略 `--baseline-image`） |
| `--phase=storage` | 容器存储权限专项（与容器 CI 对齐） |
| `--scenarios=...` | 逗号分隔指定恢复场景（可选值见脚本内 `scenarios` 定义） |

**隔离与故障注入机制**：

- 每次运行生成唯一 Run ID、临时主密钥与独立数据卷，容器启用 `--network none`、只读根文件系统与受限权限，绝不触碰生产卷；通过后自动清理资源，失败时保留资源供排障。
- 故障注入在**付款事务落库**、**通知任务 claim（租约）**、**通知 ACK 处理**等断点精确发送 `SIGKILL`，重启后校验租约回收与数据一致性（记录结果时须写明具体注入点）。
- 输出产物：`result.json`（断言结果）、`resources.json`（创建的容器/卷清单）、`private-run.json`（含临时密钥，仅留本地）。
- `result.json` 的 `images.candidate` 和 `images.baseline` 记录传入的镜像引用 `reference` 和实际运行的镜像配置 ID `id`。用 `仓库@sha256:…` 指定镜像时，脚本核对本地 `RepoDigests`，将指定摘要写入 `manifestDigest`。只传标签或配置 ID 时，该字段为 `null`。发布验收时，逐架构比对候选的 `manifestDigest` 与正式镜像清单中的平台摘要。

**补充验证运行中租约过期**　使用独立演练卷和模拟账号。在服务正常时记录应用容器的重启次数，暂停该容器超过 30 秒后再恢复。确认日志出现 `database_lease_recovered`、重启次数不变、`/healthz` 恢复 200。再核对查账时间、订单和通知记录。手动容器工作流在 Compose 步骤中暂停应用 35 秒，检查恢复日志、启动时间、重启次数和健康探针。`--phase=recovery` 单独验证进程终止后的恢复。

### 发布顺序与失败处理

签名标签有独立于提交的对象 ID。工作流按事件提交检出完整历史，分别核对远端标签对象和它指向的提交。发布前用 `git verify-tag v1.2.0` 核验签名，用 `git rev-parse refs/tags/v1.2.0` 读取标签对象 ID。其他版本替换命令中的版本号。

如果标签内的工作流本身有误，重跑原任务仍会使用旧流程。可在 `main` 修复 `release.yml`、`test/release-scripts.test.mjs`、`ui-tests/admin-core-flows.spec.ts` 和本页，待 CI 通过后从 `main` 手动运行 Release，在 `tag_object` 填入原附注标签对象 ID。仅限当前版本，其他文件有差异或对象不符会停止。工作流会切回原标签提交，重新执行全部检查。运行页面显示的是流程修复提交，核对发布产物时以原标签提交和两个平台的验收摘要为准。

后台只读取所选通道目标 GitHub Release 的正文。用 `## 升级前必读` 列出升级前必须完成的操作，详细步骤另起普通章节。

只有本版新增不兼容行为时才写 `## 破坏性变更`。旧版客户端会把这个标题当作警告标记，即使正文写着“没有新增破坏性变更”。补丁版需保留旧版跨级升级的提醒时，改用 `## 从 1.0.0 或 1.1.x 直接升级` 这样的来源版本标题。

发布前用上一稳定版检查公告。普通补丁应能直接查看升级命令，跨主版本或有破坏性变更时必须先确认。展开长公告和命令后，核对桌面端服务状态和备份列表的位置保持不变。

1. [发布流程](../../.github/workflows/release.yml)按提交构建两个无版本标签的平台镜像，记录各自摘要并扫描。原生 amd64、arm64 运行器分别拉取对应摘要，分别从 1.2.0 和 1.2.1 升级、备份、恢复，再用原版本核验回退。大库启动和恢复沿用 1.2.0 样本。随后在每个平台用同一候选镜像执行 `--phase=recovery`，检查四个强制退出场景。归档只上传各阶段的 `result.json`。
2. 上述检查通过后生成附件，校验三个服务的目标镜像，在 amd64 上用候选摘要覆盖附件中的镜像并演练 Compose 初始化、备份、恢复与重启。此前任一步失败，均不创建正式版本标签。
3. 重新核对 Git 标签对象与提交，按原平台摘要创建固定版本镜像，逐架构核对清单和公开摘要。稳定版从已验收的完整索引更新 `latest`，预发布跳过此步。最后发布 GitHub Release 和附件。
4. 三个公开步骤无法同时完成。中断时先核对固定标签、`latest` 和 Release 各自的状态。固定标签已存在时，重跑只接受两个平台摘要均与新构建一致的镜像。若 `latest` 已更新且缺少 Release，重跑会核对相同版本的索引摘要后跳过重复推广。若仅推广失败，先排查网络和权限，[恢复流程](../../.github/workflows/release-recovery.yml)只处理满足其前置条件的损坏索引。摘要不符时停止，不覆盖固定版本。
