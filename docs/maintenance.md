<!-- SPDX-License-Identifier: MIT -->

# 维护、升级与恢复

> 相关文档：[文档目录](README.md) · [快速部署](../README.md#部署) · [反向代理部署](reverse-proxy.md)

以下示例使用 Linux 服务器和默认的 `docker-compose.yml`。在原部署目录执行，沿用部署时的项目名、配置文件和环境变量。若用过 `-p` 或 `-f`，每条命令都要带上对应参数，包括脚本中的命令。先执行 `docker compose ps` 核对正在运行的实例。若列表意外为空，先检查项目名和挂载，避免在新卷上启动空实例。

## 目录索引

| 运维场景 | 章节 |
| --- | --- |
| 版本更新、固定版本与回滚 | [更新与回滚](#固定版本与回滚) · [预发布版本与更新通道](#预发布版本与更新通道) |
| 数据库备份、恢复与迁移 | [备份与恢复](#启用与验证备份) · [恢复数据库](#恢复数据库) · [异地保存与新服务器恢复](#主密钥与备份的异地保存) |
| 管理员账号与访问恢复 | [忘记管理员密码](#忘记管理员密码) · [管理员 IP 白名单与离线恢复](#管理员-ip-白名单与离线恢复) |
| 查账异常排查与核实 | [采集持续失败](#采集持续失败) · [收银台手动核实](#收银台手动核实) |
| 运行监控、空间维护与审计 | [状态与外部监控](#查看状态) · [数据库空间与压实](#数据库空间与压实) · [审计日志](#审计日志与采集状态) |
| 异常中断后的维护锁处理 | [清理遗留维护锁](#清理遗留维护锁) |

---

<a id="固定版本与回滚"></a>

## 1. 更新与回滚

先查看 `docker-compose.yml` 顶部的 `x-perpay-image`。仓库模板使用 `ghcr.io/mashiro0619/perpay:latest`，跟随稳定版。GitHub Release 附件固定到当次版本，直接执行 `pull` 仍会拉取同一版本。以实际配置为准。

### 停用旧版一键更新

仅启用过 `docker-compose.updater.yml` 或自行配置过 `updater` 的实例需要这一步。1.2.0 已移除一键更新服务。旧版后台无法展示新版的破坏性变更提示。请先暂停下单，确认没有正在执行的更新，保存原配置、[完整备份和历史归档](#历史重复收款关联的升级检查)及对应的主密钥，再手动切换。

在原部署目录使用原项目名和全部旧配置核对容器。下面以默认项目名和两个配置文件为例。若项目名、服务名或文件不同，请按实际部署调整。确认列出的 `app`、`backup` 和 `updater` 属于目标实例，列表不符时先停止操作。

```bash
export COMPOSE_PROJECT_NAME=perpay
old_compose() {
  docker compose -f docker-compose.yml -f docker-compose.updater.yml "$@"
}
old_compose ps -a
```

只停止并删除旧更新容器。最后一条命令应没有输出。不要删除卷，也不要执行 `down -v`。

```bash
old_compose stop updater
old_compose rm -f updater
docker ps -a --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME" \
  --filter "label=com.docker.compose.service=updater" --format '{{.Names}}'
```

从启动命令、`COMPOSE_FILE`、部署面板及计划任务中移除旧 updater 覆盖文件，保留其余配置。若以前已将它合并到主文件，移除 `updater` 服务、应用中的 `PERPAY_UPDATER_URL` 和 `PERPAY_UPDATER_TOKEN_FILE`，以及仅供更新用的 `perpay-updater-secrets` 挂载和 `perpay-updater` 网络配置。保留原数据、备份和主密钥挂载。

按下方步骤核对镜像并重建应用和备份服务。若旧更新器已切换过镜像，先用 `docker compose ps` 和后台核实实际版本、实例 ID 和迁移结果。对齐配置和运行版本，切勿用旧镜像打开已经迁移的库。

### 标准手动更新

1. 在 **系统运维 → 版本与更新** 记下运行版本，阅读[版本说明](releases/README.md)。启用过一键更新的实例先[停用旧更新服务](#停用旧版一键更新)。从旧版升级前先看[旧库、旧备份与历史归档](#历史重复收款关联的升级检查)。保留原 Compose 文件和当前镜像版本，尤其是使用 `latest` 时。
2. 在维护窗口暂停业务网站下单，等在途订单处理完。用原版本[备份并核对文件](#启用与验证备份)，单独保存原主密钥。记下备份的实例 ID、时间、文件名和摘要。
3. 在原目录用 Bash 准备候选配置。以下示例假设原文件为 `docker-compose.yml`，使用单一配置文件。自定义项目名请先执行 `export COMPOSE_PROJECT_NAME=实际项目名`。多文件部署须对照原 `-f` 参数保留仍在用的覆盖文件，检查合并后的配置。先确认 `ps` 显示的是要升级的实例。

   ```bash
   docker compose ps
   cp -ip docker-compose.yml docker-compose.next.yml
   ```

   只编辑 `docker-compose.next.yml`，将 `x-perpay-image` 改为 [Releases](https://github.com/Mashiro0619/PerPay/releases) 中选定的固定版本，保留 `&perpay-image`。若从 1.1.x 或更早版本升级到 1.2.x，还需对照该版模板，将 `backup.healthcheck.test` 最后的 `health` 换成 `probe`，避免容器反复深检整个备份。不要覆盖本机域名、代理、密钥来源和挂载。

4. 预览目标并下载。把下面的 `1.2.1` 换为实际目标版本。若下载或校验失败，原配置和运行服务不变，**不要执行停服步骤**。

   ```bash
   (
     set -eu
     target=ghcr.io/mashiro0619/perpay:1.2.1
     preview() { docker compose -f docker-compose.next.yml --profile maintenance "$@"; }
     images="$(preview config --images app backup maintenance)"
     printf '%s\n' "$images"
     test "$images" = "$(printf '%s\n' "$target" "$target" "$target")"
     preview pull app backup maintenance
   )
   ```

   确认三个服务都指向同一目标版本且下载成功后，再执行下列命令。启动失败时保留日志及新旧配置，先检查数据库是否已迁移，再按下方回滚说明处理。

   ```bash
   (
     set -eu
     previous="$(mktemp docker-compose.yml.previous.XXXXXXXX)"
     cp -p docker-compose.yml "$previous"
     printf '原配置保留在 %s\n' "$previous"
     docker compose stop app backup
     mv docker-compose.next.yml docker-compose.yml
     docker compose up -d --pull never --wait --wait-timeout 900 app backup
     docker compose ps
     docker compose logs --tail=100 app backup
   )
   ```

5. 首次启动会按需迁移数据库。核对后台版本、网站、收款账号和最近订单，检查[就绪状态](#查看状态)、各账号查账与回调通知。创建一份新备份，确认实例 ID 没变、数据库版本符合预期后再恢复下单。原实例若突然出现初始化页，先停服核对数据卷。

### 固定版本、预发布版本与回滚

- **固定版本或使用预发布版本**：在 [GitHub Releases](https://github.com/Mashiro0619/PerPay/releases) 获取目标版本号（镜像标签**不含**前缀 `v`，如 `1.0.0` 或 `1.0.0-rc.5`），修改 `docker-compose.yml` 顶部的 `x-perpay-image` 后执行上述升级命令。如需恢复跟随稳定版，改回 `ghcr.io/mashiro0619/perpay:latest`。
- **回滚**。先暂停下单，保留当前数据库、备份卷和原主密钥。只有旧版本支持当前数据库结构时，才可直接切回旧镜像。从结构版本 54 回退到 `1.1.x` 或 `1.0.0`，请在独立数据卷中用旧镜像、升级前备份和原主密钥[恢复](#全新服务器恢复)。核对升级后的收款与发货记录，再切换流量。两个实例不能同时查账和发送通知。

### 预发布版本与更新通道

**系统运维 → 版本与更新** 默认显示稳定版，可切到预览版。后端查询 GitHub Releases，成功结果按通道缓存 5 分钟。手动刷新失败时仍显示上次检查结果，暂时隐藏升级命令。切换通道不会更改部署的镜像。

发现新版后，后台会直接显示目标版本在 GitHub 发布说明中标注的破坏性变更和升级须知。跨主版本时，即使发布说明没单列破坏性变更，也会提醒你核对兼容性。这两种情况都要先勾选确认，才能查看和复制升级命令。摘要只来自目标版本，跳过多个版本时请一并核对[中间版本的发布说明](https://github.com/Mashiro0619/PerPay/releases)。

页面的 **Docker 升级命令** 适用于按标准模板部署的单文件项目。在原部署目录用 Bash 执行，自定义项目名和路径可先设置 `export COMPOSE_PROJECT_NAME=shop` 和 `export COMPOSE_FILE=shop.yml`。脚本核对正在运行的应用、配置路径、唯一的标准镜像行和三个目标镜像。确认已完成独立备份后输入目标版本号，脚本先拉取，再保存旧配置并停服切换。它不会替你备份数据或回退已迁移的数据库。需要合并新版模板其他变化时，请按[标准手动更新](#标准手动更新)操作。

<a id="历史重复收款关联的升级检查"></a>

### 旧版本升级注意事项（0.3.2 / RC1–RC5）

- **重复收款关联检查**。同一笔支付宝付款只能有一次有效确认。若旧版本更换过 App ID 或重建过收款账号，升级后在「全部网站 → 流水对账 → 支付宝流水」筛选「多次关联」。逐笔核对订单和发货记录，再决定是否撤销关联。
- **旧版沙箱账号**：升级后仅保留历史查询能力，无法继续收款；请新建正式已上线应用的收款账号并切换站点绑定。
- **数据库兼容范围**　2.0.0-alpha.1 的数据库结构版本为 56，兼容的结构版本为 54—56。开发版仅用于隔离验证。支持从 [1.2.0](releases/v1.2.0.md) 或 [1.2.1](releases/v1.2.1.md) 的 v54 以及 v55 直接升级。结构版本 51—53 先升至 1.2.1 并核对 v54 备份。结构版本 24—50 要先用 1.1.1 升到 52。更早的库先查对应[版本说明](releases/README.md)。
- **升级到 2.0 前**　暂停接单，确认没有进行中的订单，完成查账并处理完通知。商户准备好新版调用端与接收端。保留匹配的主密钥、配置、旧镜像和已验证的升级前备份。回退到原来的 1.2 版本时在独立目录恢复 v54 备份，不能用旧镜像直接打开 v56。若已恢复接单，先保留新库并核对新增收款和发货。
- **交接网站凭据**　升级时对已配置的原生凭据执行一次换钥。原生商户从后台「接口接入」取得 v2 配置，核对身份、订单和测试通知，保存事件补拉起点后再恢复接单。易支付凭据不受这次换钥影响。旧单中无法确认来源的部分仍在后台可查。详见[商户升级步骤](releases/v2.0.0-alpha.1.md#升级前必读)。
- **恢复后**　重新签发[管理令牌](agent-integration.md)。商户收到 `410 cursor_expired` 时保留旧收件和进度，保存新的同步起点，重新核对断点前后的订单，再补拉后续事件。不要删除已履约记录。
- **早期备份**。升级只迁移在线库。当前版本会保留可识别的旧结构副本，不占用正常保留份数。低于 51 的副本不能直接恢复，需先在隔离环境用匹配版本恢复。建议将这些副本连同版本信息单独加密保存，避免占满备份卷。

### 旧版历史归档

用过历史归档的站长，升级前按 [1.1.1 维护手册](https://github.com/Mashiro0619/PerPay/blob/v1.1.1/docs/maintenance.md#主密钥与备份的异地保存) 导出完整的 **5 个文件**。确认其中有 `perpay-archives.tar.age`，并保存归档清单、校验值、原版本号和对应的主密钥密文。

1.2.0 移除归档页和归档目录表。原数据卷 `/data/archives` 中的历史明细不会自动搬回在线库，下文导出的 **4 个文件**也不含这个目录。若已经升级，保留原数据卷中的归档文件和升级前备份。查旧账时用原版本在隔离环境恢复配套备份和归档，禁止向生产商户发送通知。

---

<a id="启用与验证备份"></a>

## 2. 备份与恢复

> **警告**：完整恢复数据必须同时具备 **数据库备份文件** 与 **原主密钥**。默认配置中，备份位于 `perpay-backups` 卷，主密钥位于 `perpay-secrets` 卷；若通过环境变量 `PERPAY_MASTER_KEY` 提供主密钥，须另行妥善保存。原主密钥丢失后，重新生成的密钥无法解密既有配置。

### 开启与检查备份

- 在 **系统设置 → 备份与高级 → 自动备份计划** 设置间隔和保留份数，默认每 24 小时一次，保留 7 份。
- 定时任务等管理员创建后才开始备份。当前没有有效业务快照时，调度器通常会在下一轮检查时启动首次备份，每 30 秒检查一次。首次核验完成前容器可能尚未显示健康。
- 首个网站配置好后，在 **系统运维 → 备份文件** 点击 **立即备份 → 开始备份**。创建管理员 15 分钟后仍未开始备份时，页面会提示「首次备份已超时」。请检查备份容器是否运行、数据卷是否挂对、磁盘是否有剩余空间。
- 也可通过命令行检查和创建备份。

  ```sh
  # 启动定时备份并检查最近的备份
  docker compose up -d backup
  docker compose --profile maintenance run --rm maintenance health
  ```

  ```sh
  # 命令行手动触发一次备份
  docker compose stop backup
  docker compose --profile maintenance run --rm maintenance run-once
  docker compose --profile maintenance run --rm maintenance list-backups
  docker compose up -d backup
  ```

### 查看备份

在 **系统运维 → 备份文件** 可以按时间查看、下载、恢复或删除备份。网页会标明结构版本不兼容、其他实例、初始化前以及无法读取的文件，禁用这些文件的恢复操作。能选择的文件仍需通过在线预检。恢复前自动创建的「安全快照」长期保留，需手动删除。

```sh
docker compose --profile maintenance run --rm maintenance list-backups
```

从 `backups` 中核对 `instance_id`、`schema_version`、`created_at`、`name` 和 `sha256`。`invalid_backups` 中的文件先查 `error`。已识别为早期版本的文件会保留，损坏、归属不明或校验期间改变的文件仍会触发整理告警。出现 `retention` 错误时，新副本可能已经生成，先核对结果再决定是否重做。

### 恢复数据库

恢复会把订单、收款关联、回调进度、账号和配置一起退回备份时点。支付宝已收到的钱、商户已发出的货不会回退。先暂停业务网站下单，保存当前资料，记下快照之后的订单、流水和通知。确认收款账号、管理员和网站配置在目标时点已经存在。

#### 原服务器恢复

- **通过后台恢复**。在 **系统运维 → 备份文件** 核对目标副本。桌面端点该行 **更多操作 → 恢复此备份**，手机端点 **恢复**。核对弹窗中的北京时间和文件名，点击 **确认回退整库**。系统在线检查文件摘要、数据库完整性、版本、管理员、实例和主密钥。通过后才暂停业务，重新核对副本，保存当前库的安全快照，再替换数据库并重开服务。
- **通过命令行恢复**（后台无法访问时）：

  源库仍可读时，先在运行中的实例上做同样的只读预检。用上一步核实的文件名和摘要替换下面两个参数。预检失败时请先核对副本，避免停服。源库已损坏或丢失时，按下方独立恢复步骤处理。

  `docker compose --profile maintenance run --rm maintenance check-restore BACKUP_NAME SHA256`

  如果提示备份状态缺失或损坏，先核对选中的文件、实例和摘要。确定要用这份快照重建状态时，给 `check-restore` 和后面的 `restore` **都加上** `--rebuild-state`。预检不会改写状态文件。该选项不能跳过管理员、主密钥和完整性检查。初始化前的快照会列入 `invalid_backups`，即使直接运行恢复命令也不会替换当前库。

  1. 停止 `app` 与 `backup` 容器，列出可用备份的 `name` 与 `sha256`：

     ```sh
     docker compose stop app backup
     docker compose --profile maintenance run --rm maintenance list-backups
     ```

  2. 执行恢复（替换 `BACKUP_NAME` 与 `SHA256`）：

     ```sh
     # 默认使用 perpay-secrets 卷时：
     docker compose --profile maintenance run --rm maintenance restore BACKUP_NAME SHA256 --confirm-replace-current-database

     # 使用环境变量 PERPAY_MASTER_KEY 时（先在当前 shell export 后加 -e 传入）：
     docker compose --profile maintenance run --rm -e PERPAY_MASTER_KEY maintenance restore BACKUP_NAME SHA256 --confirm-replace-current-database
     ```

  3. 确认命令返回成功后重启服务：`docker compose up -d`。

#### 如何判断恢复成功

1. 核对任务结果和 `docker compose logs --tail=100 app backup`。重新登录提示只说明旧会话已失效。若页面提示「上次维护结果未知」，先检查任务编号、日志和最新副本，避免重复提交。若 `/healthz` 返回 `503 maintenance_failed`，查看 `maintenance_recovery_required` 日志，保留安全快照和现场，排除应用无法启动的原因后再重启服务。
2. 用备份时的管理员凭据登录，核对网站、收款账号和最近订单。意外进入初始化页面时，先检查数据卷和备份时间。
3. 服务启动后会按恢复出的配置继续查账和投递通知。逐笔比对快照之后的支付宝流水、商户发货和 **回调通知**，确认商户是否已处理，避免重复发货。完成核对后再开放下单。

<a id="主库损坏时隔离原始文件"></a>

#### 主数据库损坏时的强制恢复

当主数据库文件损坏（如 `CORRUPT` 或 0 字节）导致常规恢复无法读取旧库时，确认所有相关容器已停止后，在 `restore` 命令末尾附加 `--quarantine-unreadable-current`：

```sh
docker compose --profile maintenance run --rm maintenance restore BACKUP_NAME SHA256 --confirm-replace-current-database --quarantine-unreadable-current
```

维护工具会先校验备份文件、Schema 版本与主密钥，将损坏的原库文件移至数据目录下的 `perpay-unreadable-before-restore-...` 保留，再执行替换。若备份状态文件一并损坏，可同时附加 `--rebuild-state`。过程中若报错，请保持停服并保留输出日志排查，切勿手动删除锁文件。

### 主密钥与备份的异地保存

为防范单机故障，建议定期使用 [age](https://github.com/FiloSottile/age) 将备份和原主密钥加密导出至异地设备或离线介质。

<a id="准备-age-恢复身份"></a>

#### 1. 生成离线 age 密钥对（仅执行一次）

在个人可信终端执行：

```bash
umask 077
age-keygen -o perpay-recovery.agekey
age-keygen -y perpay-recovery.agekey
```

将私钥 `perpay-recovery.agekey` 保留在离线介质中（不要上传至服务器），仅将输出的 `age1...` 公钥用于服务器侧加密导出。

#### 2. 服务器加密导出脚本

在服务器安装 `age`，于部署目录用 Bash 执行。脚本临时停止定时备份，`app` 继续运行。导出期间暂停其他网页和命令行维护操作，包括创建、删除和恢复备份。备份卷需能额外容纳一份快照。

导出包只含本次 `run-once` 返回的数据库文件和清单 `perpay-snapshot.json`。脚本在独立目录复制这份快照，核对 SHA-256 后打包，不会把变化中的调度状态、锁和其他副本混入。以清单内的实例 ID、文件名、创建时间和摘要确定恢复点。之后的新收款要另行核对。用过[旧版历史归档](#旧版历史归档)的实例还要单独保存历史文件。

```bash
(
  set -euo pipefail
  umask 077
  read -r -p 'age 接收方公钥（age1...）：' recipient
  test -n "$recipient"
  read -r -p 'PerPay 主密钥来源（secrets 或 env）：' key_source
  case "$key_source" in
    secrets|env) ;;
    *) printf '请按实际配置选择 secrets 或 env。\n' >&2; exit 1 ;;
  esac

  mkdir -p "$HOME/perpay-offsite"
  docker compose exec -T app sh -ceu '
    if [ -d /data/archives ] && [ -n "$(ls -A /data/archives)" ]; then
      echo "发现旧版归档，本次导出不含 /data/archives，请另存原版备份和归档。" >&2
    fi
    if [ -n "${PERPAY_MASTER_KEY:-}" ] && [ "$1" != env ]; then
      echo "应用正在使用环境变量主密钥，请选择 env。" >&2
      exit 1
    fi
  ' sh "$key_source"
  export_directory="$(mktemp -d "$HOME/perpay-offsite/export.XXXXXXXX")"
  backup_was_running="$(docker compose ps --status running --quiet backup)"
  resume_backup() {
    if [ -n "$backup_was_running" ]; then
      docker compose start backup >&2
    fi
  }
  trap resume_backup EXIT
  docker compose stop backup

  app_version="$(docker compose exec -T app node -p 'require("./package.json").version')"
  tool_version="$(docker compose --profile maintenance run --rm --no-deps -T --entrypoint node maintenance -p 'require("./package.json").version')"
  if [ "$app_version" != "$tool_version" ]; then
    printf '应用与维护工具版本不一致，请先核对镜像。\n' >&2
    exit 1
  fi
  printf '%s\n' "$app_version" > "$export_directory/perpay-version.txt"
  receipt="$(docker compose --profile maintenance run --rm --no-deps -T maintenance run-once)"
  printf '%s\n' "$receipt" |
    docker compose run --rm --no-deps -T --entrypoint node backup --input-type=module -e '
      import { execFileSync } from "node:child_process";
      import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
      const { backup } = JSON.parse(readFileSync(0, "utf8"));
      if (!/^perpay\.sqlite3\.backup-[\w.+-]+\.sqlite3$/.test(backup.name) ||
          !/^[a-f0-9]{64}$/.test(backup.sha256) || !backup.instance_id) throw Error("备份清单无效");
      const dir = mkdtempSync("/backups/.offsite-");
      try {
        copyFileSync("/backups/" + backup.name, dir + "/" + backup.name);
        execFileSync("sha256sum", ["-c", "-"], { cwd: dir, input: backup.sha256 + "  " + backup.name + "\n" });
        writeFileSync(dir + "/perpay-snapshot.json", JSON.stringify(backup) + "\n");
        execFileSync("tar", ["-cf", "-", "perpay-snapshot.json", backup.name],
          { cwd: dir, stdio: ["ignore", "inherit", "inherit"] });
      } finally { rmSync(dir, { recursive: true, force: true }); }
    ' |
    age -r "$recipient" -o "$export_directory/perpay-backups.tar.age.part"
  mv "$export_directory/perpay-backups.tar.age.part" "$export_directory/perpay-backups.tar.age"

  if [ "$key_source" = secrets ]; then
    key_file=perpay-master-key.tar.age
    docker compose --profile maintenance run --rm --no-deps -T --entrypoint tar maintenance \
      -C /run/perpay-secrets -cf - master-key |
      age -r "$recipient" -o "$export_directory/$key_file.part"
  else
    key_file=perpay-master-key.txt.age
    docker compose exec -T app node -e '
      const value = process.env.PERPAY_MASTER_KEY;
      if (!/^[0-9a-fA-F]{64}$/.test(value ?? "")) {
        console.error("app 未配置有效的 PERPAY_MASTER_KEY，请检查实际凭据来源");
        process.exit(1);
      }
      process.stdout.write(value + "\n");
    ' | age -r "$recipient" -o "$export_directory/$key_file.part"
  fi
  mv "$export_directory/$key_file.part" "$export_directory/$key_file"

  (
    cd "$export_directory"
    sha256sum perpay-backups.tar.age "$key_file" perpay-version.txt > SHA256SUMS
  )
  printf '%s\n' "$receipt"
  printf '加密导出目录：%s\n' "$export_directory"
)
```

保存命令输出中 `backup` 下的 `instance_id`、`name`、`sha256` 和 `created_at`，便于恢复时交叉核对。将导出目录传到异地，在该目录运行 `sha256sum -c SHA256SUMS`。定期在空卷上按下一节演练到第 5 步，验证密钥、订单和数据库完整性。

### 全新服务器恢复

在新服务器准备空目录，放入同一次导出的 4 个文件，分别是 `perpay-backups.tar.age`、主密钥密文（`perpay-master-key.tar.age` 或 `perpay-master-key.txt.age`）、`perpay-version.txt`、`SHA256SUMS`。**进入放有这 4 个文件的目录，后续命令都在这里执行。** `perpay-recovery` 是新 Compose 项目名。先恢复原版本，再考虑升级。

1. **先核对文件，再下载配置**。在 Bash 中执行，三项均须通过校验。核对版本和对应 Release 的附件摘要。若使用自建镜像，改用保留的原 Compose 文件和原镜像。

   ```bash
   (
     set -eu
     test "$(wc -l < SHA256SUMS)" -eq 3
     sha256sum --strict -c SHA256SUMS
     PERPAY_RELEASE="v$(cat perpay-version.txt)"
     [[ "$PERPAY_RELEASE" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.-]+)?$ ]]
     curl -fsSLo docker-compose.yml "https://github.com/Mashiro0619/PerPay/releases/download/${PERPAY_RELEASE}/docker-compose.yml"
   )
   ```

2. **核对镜像和空卷**。确认 `x-perpay-image` 与 `perpay-version.txt` 一致。使用默认卷配置并确保新项目名未被占用。下列命令应成功并在末尾输出 `1000`。若检查失败，先排查挂载和权限，保留原卷。

   ```sh
   docker compose -p perpay-recovery --profile maintenance config --images
   docker compose -p perpay-recovery --profile maintenance pull
   docker compose -p perpay-recovery run --rm --no-deps --entrypoint sh app -ceu 'test -w /data; test -w /run/perpay-secrets; test -r /backups; test -z "$(ls -A /data)"; test -z "$(ls -A /run/perpay-secrets)"; test -z "$(ls -A /backups)"; id -u'
   ```

3. **解密导入原主密钥与备份文件**。将离线密钥介质挂载到可信的恢复主机，替换示例中的密钥路径。两种来源的原主密钥都会导入新 `secrets` 卷，恢复配置中不要再设置另一个 `PERPAY_MASTER_KEY`。导入成功后卸载密钥介质。

   ```bash
   (
     set -euo pipefail
     identity=/安全路径/perpay-recovery.agekey
     if [ -f perpay-master-key.tar.age ]; then
       age --decrypt -i "$identity" perpay-master-key.tar.age |
         docker compose -p perpay-recovery run --rm --no-deps -T --entrypoint sh app -ceu 'umask 077; tar -xf - -C /run/perpay-secrets; chmod 600 /run/perpay-secrets/master-key; test -s /run/perpay-secrets/master-key'
     else
       age --decrypt -i "$identity" perpay-master-key.txt.age |
         docker compose -p perpay-recovery run --rm --no-deps -T --entrypoint sh app -ceu 'umask 077; cat > /run/perpay-secrets/master-key; chmod 600 /run/perpay-secrets/master-key; test -s /run/perpay-secrets/master-key'
     fi
     age --decrypt -i "$identity" perpay-backups.tar.age |
       docker compose -p perpay-recovery run --rm --no-deps -T --entrypoint sh backup -ceu 'umask 077; tar -xf - -C /backups; test -w /backups'
   )
   ```

4. **恢复数据库**。核对包内清单和维护工具实际验证的副本。

   ```sh
   docker compose -p perpay-recovery run --rm --no-deps -T --entrypoint cat backup /backups/perpay-snapshot.json
   docker compose -p perpay-recovery --profile maintenance run --rm --no-deps maintenance list-backups
   ```

   清单、导出时另存的记录和 `backups` 中的 `instance_id`、`schema_version`、`created_at`、`name`、`sha256` 必须一致。缺文件、摘要不符、实例不符或清单列出无效备份时停止。旧包没有 `perpay-snapshot.json` 时，按导出时另存的记录核对，不能只凭文件时间挑选。用已核实的 `name` 和 `sha256` 分别替换 `BACKUP_NAME` 与 `SHA256` 后执行。

   ```sh
   docker compose -p perpay-recovery --profile maintenance run --rm --no-deps maintenance restore BACKUP_NAME SHA256 --confirm-replace-current-database --rebuild-state
   ```

   本版异地包只保存核对过的快照与清单，不复制运行中的调度状态。新机空卷需用 `--rebuild-state` 重建备份状态。旧版整卷包如带有有效状态文件，按对应版本手册恢复。

5. **停服状态下检查数据库完整性**。核对 `instance.value` 与导出时的实例 ID 一致、`integrity_check` 为 `ok`、订单数与预期相符。演练到此即可，启动克隆实例会按旧配置查账、发送通知。

   ```sh
   docker compose -p perpay-recovery --profile maintenance run --rm --no-deps --entrypoint node maintenance --input-type=module -e 'import {DatabaseSync} from "node:sqlite"; const db=new DatabaseSync("/data/perpay.sqlite3",{readOnly:true}); try { console.log(JSON.stringify({instance:db.prepare("SELECT value FROM system_metadata WHERE key = ?").get("instance_id"),orders:db.prepare("SELECT count(*) AS count FROM payment_orders").get(),integrity:db.prepare("PRAGMA integrity_check").get()})); } finally { db.close(); }'
   ```

6. **迁移上线**。暂停下单，确认旧实例已停止，核对快照后发生的交易。按[反向代理指南](reverse-proxy.md)重新填写 `x-perpay-public-url`、`x-perpay-trusted-proxy-cidrs` 和端口。使用新项目名核对网络和卷，执行 `docker compose -p perpay-recovery config --quiet`，成功后再执行 `docker compose -p perpay-recovery up -d`。按[恢复结果检查](#如何判断恢复成功)核对，确认无误后切换公网 DNS，恢复下单。

---

## 3. 管理员访问恢复

### 忘记管理员密码

可通过离线维护脚本重置密码，无需删除数据。在部署目录执行以下命令并按提示输入两次新密码（至少 6 位）：

```sh
docker compose stop app backup
docker compose --profile maintenance run --rm --no-deps --entrypoint node maintenance dist/identity/recover.js --confirm-reset-admin-password
docker compose up -d
```

重置后所有已有登录会话自动失效，订单、配置与密钥保持不变。源码部署方式下，停服后设置 `PERPAY_DATA_DIR` 并运行 `node dist/identity/recover.js --confirm-reset-admin-password`（非交互场景支持 `--password-stdin`）。

### 管理员 IP 白名单与离线恢复

后台 **系统设置 → 安全与访问 → IP 访问白名单** 默认关闭。启用前核对 **当前出口 IP**，确认[反向代理](reverse-proxy.md)已传递真实地址，并把管理端出口 IP 加入规则。最多 100 条 IPv4、IPv6 或 CIDR 规则，不支持域名及 `/0`。限制范围为管理后台和管理 API，公开收银台与业务支付接口不受影响。

若因公网 IP 变更或误配导致无法访问后台，可在服务器离线关闭白名单：

```sh
docker compose stop app backup
docker compose --profile maintenance run --rm --no-deps --entrypoint node maintenance dist/identity/disable-admin-allowlist.js --confirm-disable-admin-allowlist
docker compose up -d app backup
```

该命令仅关闭白名单开关，保留已配置的规则条目；重新登录调整规则后再启用即可。源码部署停服后设置 `PERPAY_DATA_DIR` 运行同路径脚本。

---

<a id="采集持续失败"></a>

## 4. 查账故障排查与收银台核实

先在 **流水对账** 查看最近一次查账和连续失败次数，再打开对应收款账号核对错误原因。查账报错或上次成功时间过久，账号就可能停止接单，无需等到连续失败 3 次。

| 报错类型 | 处理方式 |
| --- | --- |
| 网络连接或超时 | 检查宿主机/容器至支付宝开放平台的网络连通性、DNS 与防火墙规则，恢复后触发手动查账 |
| 身份、签名或权限错误 | 核对 App ID、应用上线状态、应用公钥与支付宝公钥配置及账务明细查询权限（详见 [支付宝配置指南](alipay-setup.md)） |
| 支付宝限流 | 等待页面显示的下一次重试时间，避免通过频繁重启或过度调低查账间隔加重限流 |
| 响应格式异常 | 保留故障时间段日志（注意脱敏密钥与账单信息），排查接口变更或版本升级需求 |

故障排除后，在 **流水对账** 点击 **立即查账**，已筛选账号时点 **查此账号**。也可在收款账号详情页点 **立即查账**。管理员手动查账可以跳过退避等待与最小间隔，执行一次后核对最近成功时间和该账号能否接单。

> **警告**：切勿直接修改 SQLite 数据库、手工重置查询游标或跳过失败账单页，否则可能导致漏账。

<a id="采集最小间隔"></a>

### 查账最小间隔与收银台手动核实

- 在 **系统设置 → 查账与默认 → 支付宝查账节奏** 展开 **自定义查账间隔**。单位为秒，须满足 `5 ≤ 最小间隔 ≤ 活跃间隔 ≤ 常规间隔 ≤ 3600`。新安装的最小间隔默认为 8 秒。自动查账和收银台触发的查账共用该限制，详见[查账节奏](../USAGE.md#查账节奏)。
- <a id="收银台手动核实"></a>**收银台手动核实**　页面可见且联网时，待付款订单通常每 2.5 秒刷新一次订单状态。点击 **我已付款，查询状态** 会申请查账。同一收款账号共用查账请求，每笔订单单独核对。超过 30 秒页面会解除按钮的等待状态，后台继续核实。
- **等待账单同步**　默认暂缓查询最近 10 秒的流水。若本轮只查到买家点击前的时段，系统会等下一次扫描。买家已扣款时请让其等待状态更新，避免重复付款。
- **查账失败或仍未匹配**　查账失败时先看收款账号的错误信息。本次核实已结束但订单仍未确认时，按[支付宝流水与人工对账](../USAGE.md#支付宝流水与人工对账)核对账单、实收和付款时间。

---

## 5. 监控、磁盘维护与审计

### 查看状态

```sh
docker compose ps
docker compose logs --tail=100 app backup
docker compose --profile maintenance run --rm maintenance health
```

| 接口与返回值 | 如何判断 |
| --- | --- |
| `/healthz` 200，`healthy` | 进程可响应，数据库探测通过 |
| `/healthz` 200，`maintenance` | 服务处于维护状态，查看维护任务和日志 |
| `/healthz` 503，`database.result` 为 `database_lease_lost` | 租约过期或已丢失。查看[数据库租约异常](#数据库租约异常)，避免仅凭一次探测失败就强制重启 |
| `/healthz` 和 `/readyz` 503，`maintenance_failed` | 服务未能恢复，需要人工处理。请勿重复提交恢复 |
| `/readyz` 503 | 维护中或接单条件未满足。看响应中的错误码，再查初始化、账号配置、查账和自动确认 |
| `/readyz` 200，`degraded` | 全局接单条件已满足，还有后台任务异常、账务冲突或待处理事项需要排查 |
| `/readyz` 200，`ready` | 全局接单条件已满足。多账号时查账就绪只要求至少一个账号可用，仍要核对具体网站绑定的账号 |

### 数据库租约异常

PerPay 用 30 秒租约防止多个实例同时写账。运行时每 10 秒续租，业务写入也会在提交前续租。主机卡顿后，健康检查可能短暂返回 503。下一次业务读写或心跳会在数据库写锁内核实文件和持有者，确认仍属本进程、没有维护锁时才续租。

运行 `docker compose logs --tail=100 app`，按事件判断。

| 日志事件 | 处理方式 |
| --- | --- |
| `database_lease_recovered` | 已恢复。检查 `/readyz`、各账号最近查账时间及通知积压。若反复出现，排查主机内存、磁盘延迟和长时间阻塞。 |
| `database_lease_busy` | SQLite 正忙。租约过期后暂停业务访问，依次等待 1、2、4 秒重试。检查是否有长时间占用数据库的写任务。 |
| `database_lease_lost` | 持有者已变、记录缺失、数据库文件被替换、核验失败或重试耗尽。进程停止接单并以非零状态退出。默认 Compose 由 `restart: unless-stopped` 接手。直接运行 Node.js 时需由进程管理器或管理员重新启动。 |

若连续退出，先检查日志中的 `reason`，确认没有第二个实例共用数据目录、没有维护任务正在执行，再查磁盘空间和文件权限。不要手改 `app_lease` 或删除锁文件。

### 外部监控

建议分开监控服务、网站和备份。这样单笔通知失败时，值班人员可以直接查对应网站。

1. **服务**。监控 `https://你的域名/healthz` 和 `https://你的域名/readyz`，区分超时、503 与 200。对 `degraded` 单独提醒，结合上表排查。
2. **网站**。逐个检查收款账号最近查账结果，在 **回调通知** 查看失败、待重试和已停止重试的通知。调度器最近一轮运行正常时，仍可能有历史失败需要处理。
3. **备份**。`/readyz` 不覆盖备份。默认 Compose 部署可在宿主机定时检查容器健康与备份进程看到的源库，退出码非 0 时告警。

   ```sh
   backup_container="$(docker compose ps --all --quiet backup)" &&
   test -n "$backup_container" &&
   test "$(docker inspect --format '{{.State.Running}} {{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' "$backup_container")" = 'true healthy' &&
   docker compose exec -T backup test -s /data/perpay.sqlite3
   ```

   容器用 `probe` 检查源库、实例、备份文件身份和最近一次核验记录。调度心跳超过 5 分钟或内容核验超过 70 分钟时检查失败。调度器首次、文件变化后和约每小时做一次完整核验。后台另用工作线程核验备份与部署密钥，避免大库校验阻塞收款。

   手动执行 `maintenance health` 会重新读取文件、计算摘要并检查数据库。请核对 `source_status`、`instance_id`、`last_success_at` 和 `content_verified_at`。这项检查不使用主密钥。恢复前再执行 `check-restore`。若后台提示无法读取备份状态，请核对 `backup` 日志以及备份卷中的 `perpay-local-backup-state.json`，不要手动改写状态。

<a id="数据库空间与压实"></a>

### 数据库空间检查与压实

PerPay 仅持久化账单分页元数据与 SHA-256 指纹（不保存完整原始响应正文），并自动按 30 天保留策略清理历史 HTTP/任务活动记录。由于 SQLite 删除数据后不会自动收缩文件体积，可按需检查占用并压实数据库：

1. **查看各表空间占用**（在线执行，无需停服）：

   ```sh
   docker compose --profile maintenance run --rm --no-deps --entrypoint node maintenance dist/database/maintenance.js inspect-storage
   ```

2. **压实数据库文件**（操作前先完成一次备份，并预留约 2 倍数据库大小的磁盘空闲空间）：

   ```sh
   docker compose stop app backup
   docker compose --profile maintenance run --rm --no-deps --entrypoint node maintenance dist/database/maintenance.js compact-database --confirm-stopped-services
   docker compose up -d app backup
   ```

   使用环境变量 `PERPAY_MASTER_KEY` 时，需在命令中附加 `-e PERPAY_MASTER_KEY`。

### 审计日志与采集状态

在全局 **审计日志**（`/admin/audit`）可查询系统配置变更、账务确认及后台任务记录：

- **核心审计**（收款确认、密钥与配置变更等）：追加写入、长期保留，并校验结构化变更上下文指纹。
- **活动记录**（常规查询与后台任务）：保留 30 天，高频重复记录自动合并。
- 可按时间、动作、操作者、网站与 IP 筛选。CSV 单次导出最多 366 天、10,000 条，超出时缩小日期范围分批导出。字段与保留规则见[数据与隐私](privacy.md)及 [OpenAPI](../openapi.yaml)。

---

<a id="清理遗留维护锁"></a>

## 6. 清理遗留维护锁

仅当备份、恢复或压实进程异常崩溃，导致服务提示维护锁未释放而无法启动时执行本节操作。

操作前须先确认所有相关容器已停止：`docker compose stop app backup`。常规租约 30 秒过期，维护租约最长 24 小时；遗留锁文件须按报错路径使用对应维护工具检查并清理（严禁手动 `rm` 删除锁文件或直接修改数据库租约表）：

### 备份任务锁

文件位于备份目录 `perpay-local-backup.lock`。先检查锁状态，确认对应备份进程已退出后再填入返回的 `TOKEN` 清理：

```sh
docker compose --profile maintenance run --rm maintenance inspect-lock
docker compose --profile maintenance run --rm maintenance clear-lock TOKEN --confirm-no-backup-process
```

若锁文件损坏无法读取，确认进程已退出且存在超过 7 小时后可用 `--force-unreadable-lock` 替代 `TOKEN`。

### 数据库维护锁

文件位于数据目录 `perpay.sqlite3.maintenance-lock`。检查与清理命令如下：

```sh
docker compose --profile maintenance run --rm --no-deps --entrypoint node maintenance dist/database/maintenance.js inspect-maintenance-lock
docker compose --profile maintenance run --rm --no-deps --entrypoint node maintenance dist/database/maintenance.js clear-stale-maintenance-lock TOKEN --confirm-no-maintenance-process
```

若提示 `maintenance lease is still live`，仅在确认维护进程已退出并核对中断状态后方可附加 `--force-abandon-maintenance-lease`；若首次空目录恢复中途中断，使用 `--finalize-interrupted-fresh-restore` 完成收尾。

### 备份发布锁

文件位于备份目录 `.perpay-source-publication.maintenance-lock`。检查输出确认 `cleanup_eligible: true` 且对应进程已退出后再执行清理：

```sh
docker compose --profile maintenance run --rm maintenance inspect-publication-lock
docker compose --profile maintenance run --rm maintenance clear-stale-publication-lock TOKEN --confirm-no-maintenance-process
```

若锁文件损坏无法读取，确认进程已退出且存在超过 7 小时后可用 `--force-unreadable-lock` 替代 `TOKEN`。
