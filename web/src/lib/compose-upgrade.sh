(
  set -euo pipefail
  version='__PERPAY_VERSION__'
  target="ghcr.io/mashiro0619/perpay:$version"
  fail() { printf '%s\n' "$1" >&2; exit 1; }
  compose_input="${COMPOSE_FILE:-docker-compose.yml}"
  test -e "$compose_input" || fail '未找到配置文件，请检查 COMPOSE_FILE。'
  file="$(realpath -- "$compose_input")"
  app="$(docker compose -f "$file" ps --status running -q app)"
  test -n "$app" || fail '未找到运行中的应用，请检查项目名和配置文件。'
  project="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$app")"
  active="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$app")"
  test "$file" = "$active" || fail '当前部署使用其他配置文件或多个文件，请手动升级。'
  current="$(docker inspect -f '{{.Config.Image}}' "$app")"
  printf '项目 %s\n配置 %s\n当前 %s\n目标 %s\n' "$project" "$file" "$current" "$target"
  original="$(sha256sum < "$file")"
  pattern='^x-perpay-image: +&perpay-image +ghcr\.io/mashiro0619/perpay:[A-Za-z0-9._-]+ *$'
  test "$(grep -Ec "$pattern" "$file")" = 1 || fail '找不到唯一的标准镜像行，请手动升级。'
  next="$(mktemp "$file.next.XXXXXXXX")"
  trap 'rm -f -- "$next"' EXIT
  cp -p -- "$file" "$next"
  sed -E "s|$pattern|x-perpay-image: \\&perpay-image $target|" "$file" >"$next"
  preview() { docker compose -p "$project" -f "$next" --profile maintenance "$@"; }
  compose() { docker compose -p "$project" -f "$file" "$@"; }
  images="$(preview config --images app backup maintenance)"
  test "$images" = "$(printf '%s\n' "$target" "$target" "$target")" || fail '三个服务的镜像不一致。'
  read -r -p "已暂停下单并独立保存备份、主密钥和旧版归档？输入 $version 继续 " confirm
  test "$confirm" = "$version" || fail '已取消升级。'
  preview pull app backup maintenance
  test "$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.version"}}' "$target")" = "$version" || fail '镜像版本标签与目标不符。'
  test "$(compose ps --status running -q app)" = "$app" || fail '应用已更换，请重新核对。'
  test "$(sha256sum < "$file")" = "$original" || fail '配置已变化，请重新核对。'
  previous="$(mktemp "$file.previous.XXXXXXXX")"
  cp -p -- "$file" "$previous"
  printf '原配置保留在 %s\n' "$previous"
  compose stop app backup
  mv -- "$next" "$file"
  compose up -d --pull never --wait --wait-timeout 900 app backup || fail '请检查容器日志和数据库版本，勿直接启动旧镜像。'
  compose ps
  printf '请核对版本、实例、最近订单、查账、回调和新备份，再恢复下单。\n'
)
