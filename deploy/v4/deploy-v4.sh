#!/usr/bin/env bash
# 知行快刷 V4 独立实例部署脚本（https://zhixing.leileigwl.cn），需 root，在服务器上执行。
#
#   bash deploy/v4/deploy-v4.sh preflight          # 检查密钥文件、V3 网络/容器、可用内存
#   bash deploy/v4/deploy-v4.sh init-db            # 首次：在 V3 MySQL 里建库 zhixing_v4 + 专用用户，生成 backend.env
#   bash deploy/v4/deploy-v4.sh backend            # 构建镜像 zhixing-v4-backend:<sha> + :prod，启动 v4-api / v4-worker
#   bash deploy/v4/deploy-v4.sh nginx              # 渲染 V4 站点 Nginx 配置；首次用 certbot webroot 签发证书
#   bash deploy/v4/deploy-v4.sh web <h5.tar.gz>    # 发布 H5 产物（tar 包根目录即 frontend/dist-h5/ 的内容）
#   bash deploy/v4/deploy-v4.sh status             # 容器、健康检查、内存
#   bash deploy/v4/deploy-v4.sh rollback           # 后端回滚到 zhixing-v4-backend:prev；H5 回滚到 h5.prev
#
# 只动 V4 自己的东西：compose 项目 zhixing-v4、镜像 zhixing-v4-backend:*、
#   /etc/nginx/sites-available/zhixing-v4.conf、/var/www/zhixing-v4/h5。
# 绝不触碰 V3（zhixing-quiz-prod-*、/opt/zhixing-quiz、/var/www/zhixing-quiz、study / vmark 站点）。
# 本脚本不会打印任何密钥。
#
# 可用环境变量覆盖：V4_HOME DOMAIN WEB_ROOT V4_API_PORT MIN_AVAILABLE_MB

set -euo pipefail

V4_HOME="${V4_HOME:-/opt/zhixing-v4}"
DOMAIN="${DOMAIN:-zhixing.leileigwl.cn}"
WEB_ROOT="${WEB_ROOT:-/var/www/zhixing-v4/h5}"
V4_API_PORT="${V4_API_PORT:-8020}"
API_UPSTREAM="127.0.0.1:${V4_API_PORT}"
MIN_AVAILABLE_MB="${MIN_AVAILABLE_MB:-250}"
V3_ENV="${V3_ENV:-/opt/zhixing-quiz/backend/.env}"
V3_MYSQL="${V4_MYSQL_HOST:-zhixing-quiz-prod-mysql-1}"
V3_NETWORK="${V4_DOCKER_NETWORK:-zhixing-quiz-prod_default}"
IMAGE="zhixing-v4-backend"

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="$V4_HOME/backend.env"
LLM_FILE="$V4_HOME/llm-secrets.env"
NGINX_SITE="/etc/nginx/sites-available/zhixing-v4.conf"
export V4_HOME V4_API_PORT
COMPOSE=(docker compose -f "$REPO_DIR/deploy/v4/docker-compose.v4.yml" -p zhixing-v4)

log() { printf '\033[1;34m[v4]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[v4] %s\033[0m\n' "$*" >&2; exit 1; }

available_mb() { free -m | awk '/^Mem:/{print $7}'; }

check_secret_file() { # $1 路径
  [[ -f "$1" ]] || die "缺少 $1"
  local mode; mode="$(stat -c %a "$1")"
  [[ "$mode" == "600" ]] || die "$1 权限为 $mode，请 chmod 600"
}

cmd_preflight() {
  check_secret_file "$ENV_FILE"
  check_secret_file "$LLM_FILE"
  grep -q '^APP_ENV=production' "$ENV_FILE" || die "backend.env 必须 APP_ENV=production"
  grep -q '^ALLOW_DEV_LOGIN=false' "$ENV_FILE" || die "backend.env 必须 ALLOW_DEV_LOGIN=false"
  grep -Eq '^JWT_SECRET=.{32,}' "$ENV_FILE" || die "JWT_SECRET 至少 32 位"
  grep -q '^MYSQL_DATABASE=zhixing_v4' "$ENV_FILE" || die "backend.env 的 MYSQL_DATABASE 必须是 zhixing_v4（不得指向 V3 库）"
  grep -Eq '^MYSQL_USER=root' "$ENV_FILE" && die "V4 不得使用 MySQL root 账号"
  for k in LLM_API_KEY LLM_BASE_URL LLM_MODEL; do
    grep -q "^$k=" "$LLM_FILE" || die "llm-secrets.env 缺少 $k"
  done
  docker network inspect "$V3_NETWORK" >/dev/null 2>&1 || die "找不到 V3 网络 $V3_NETWORK"
  docker inspect -f '{{.State.Running}}' "$V3_MYSQL" 2>/dev/null | grep -q true || die "$V3_MYSQL 未运行"
  local avail; avail="$(available_mb)"
  log "可用内存 ${avail} MB（下限 ${MIN_AVAILABLE_MB} MB）"
  (( avail >= MIN_AVAILABLE_MB )) || die "可用内存不足，停止部署"
  log "preflight 通过"
}

cmd_init_db() {
  [[ -f "$ENV_FILE" ]] && die "$ENV_FILE 已存在，拒绝覆盖（如需重建请先手动备份并删除）"
  [[ -f "$V3_ENV" ]] || die "缺少 $V3_ENV（用于读取 MySQL root 口令与 SMTP 配置）"
  umask 077
  local rootpw dbpw jwt
  rootpw="$(grep -E '^MYSQL_PASSWORD=' "$V3_ENV" | head -1 | cut -d= -f2-)"
  dbpw="$(openssl rand -hex 24)"
  jwt="$(openssl rand -hex 32)"
  docker exec -i -e MYSQL_PWD="$rootpw" "$V3_MYSQL" mysql -uroot <<SQL
CREATE DATABASE IF NOT EXISTS \`zhixing_v4\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS 'zhixing_v4'@'%' IDENTIFIED BY '${dbpw}';
ALTER USER 'zhixing_v4'@'%' IDENTIFIED BY '${dbpw}';
GRANT ALL PRIVILEGES ON \`zhixing_v4\`.* TO 'zhixing_v4'@'%';
FLUSH PRIVILEGES;
SQL
  {
    echo "# 知行快刷 V4 独立实例（${DOMAIN}）—— 仅存在于服务器，chmod 600，绝不提交"
    echo "APP_ENV=production"
    echo "APP_DEBUG=false"
    echo "LOG_LEVEL=INFO"
    echo "PUBLIC_BASE_URL=https://${DOMAIN}"
    echo "CORS_ORIGINS=https://${DOMAIN}"
    echo "JWT_SECRET=${jwt}"
    echo "JWT_EXPIRE_MINUTES=43200"
    echo "ALLOW_DEV_LOGIN=false"
    echo "SMTP_ENABLED=true"
    for k in SMTP_HOST SMTP_PORT SMTP_USER SMTP_PASSWORD SMTP_FROM SMTP_USE_SSL SMTP_TIMEOUT_SECONDS \
             EMAIL_CODE_TTL_SECONDS EMAIL_CODE_COOLDOWN_SECONDS EMAIL_CODE_DAILY_LIMIT EMAIL_CODE_MAX_ATTEMPTS \
             EMAIL_CODE_IP_HOURLY_LIMIT EMAIL_VERIFY_IP_LIMIT_PER_10MIN PYPI_MIRROR DEBIAN_MIRROR; do
      grep -E "^$k=" "$V3_ENV" | head -1 || true
    done
    echo "CLIENT_IP_HEADER=X-Real-IP"
    echo "ENABLE_ARQ_QUEUE=true"
    echo "ENABLE_WEB_SEARCH=false"
    echo "LLM_DAILY_CALL_LIMIT_PER_USER=100"
    echo "LLM_MAX_CONCURRENCY=4"
    echo "MYSQL_USER=zhixing_v4"
    echo "MYSQL_PASSWORD=${dbpw}"
    echo "MYSQL_DATABASE=zhixing_v4"
    echo "MYSQL_CHARSET=utf8mb4"
    echo "MYSQL_POOL_MINSIZE=1"
    echo "MYSQL_POOL_MAXSIZE=5"
    echo "MYSQL_AUTO_INIT=true"
  } > "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  log "已创建库 zhixing_v4、用户 zhixing_v4@%（仅该库权限）与 $ENV_FILE（chmod 600）"
}

wait_health() {
  for _ in $(seq 1 60); do
    if curl -fsS "http://${API_UPSTREAM}/api/v1/health" >/dev/null 2>&1; then log "API 就绪"; return 0; fi
    sleep 3
  done
  "${COMPOSE[@]}" logs --tail 80 v4-api || true
  return 1
}

cmd_backend() {
  cmd_preflight
  local sha; sha="$(cat "$REPO_DIR/REVISION" 2>/dev/null || git -C "$REPO_DIR" rev-parse HEAD)"
  sha="${sha:0:7}"
  local pypi deb
  pypi="$(grep -E '^PYPI_MIRROR=' "$ENV_FILE" | cut -d= -f2- || true)"
  deb="$(grep -E '^DEBIAN_MIRROR=' "$ENV_FILE" | cut -d= -f2- || true)"
  if docker image inspect "$IMAGE:prod" >/dev/null 2>&1; then
    docker tag "$IMAGE:prod" "$IMAGE:prev"
    log "当前 $IMAGE:prod 另存为 $IMAGE:prev"
  fi
  log "构建 $IMAGE:$sha"
  docker build --build-arg PYPI_MIRROR="$pypi" --build-arg DEBIAN_MIRROR="$deb" \
    -t "$IMAGE:$sha" -t "$IMAGE:prod" "$REPO_DIR/backend"
  log "启动 v4-api / v4-worker（项目 zhixing-v4）"
  "${COMPOSE[@]}" up -d --no-build --remove-orphans
  wait_health || die "API 180s 内未就绪（可执行 rollback）"
  log "部署后可用内存 $(available_mb) MB"
}

render() { # $1 模板 → stdout
  sed -e "s#__DOMAIN__#${DOMAIN}#g" -e "s#__WEB_ROOT__#${WEB_ROOT}#g" -e "s#__API_UPSTREAM__#${API_UPSTREAM}#g" "$1"
}

cmd_nginx() {
  install -d -m 755 /var/www/certbot "$WEB_ROOT"
  [[ -f /etc/nginx/snippets/zhixing-security-headers.conf ]] || \
    install -m 644 "$REPO_DIR/deploy/nginx/zhixing-security-headers.conf" /etc/nginx/snippets/zhixing-security-headers.conf
  if [[ ! -f "/etc/letsencrypt/live/${DOMAIN}/fullchain.pem" ]]; then
    log "首次签发证书：先启用纯 HTTP 配置供 ACME 校验"
    render "$REPO_DIR/deploy/v4/nginx/zhixing-v4.http-only.conf.template" > "$NGINX_SITE"
    ln -sf "$NGINX_SITE" /etc/nginx/sites-enabled/zhixing-v4.conf
    nginx -t && systemctl reload nginx
    certbot certonly --webroot -w /var/www/certbot -d "$DOMAIN" --non-interactive --agree-tos \
      --register-unsafely-without-email --keep-until-expiring
  fi
  log "启用完整 HTTPS 配置"
  local backup=""
  [[ -f "$NGINX_SITE" ]] && { backup="$(mktemp)"; cp "$NGINX_SITE" "$backup"; }
  render "$REPO_DIR/deploy/v4/nginx/zhixing-v4.conf.template" > "$NGINX_SITE"
  ln -sf "$NGINX_SITE" /etc/nginx/sites-enabled/zhixing-v4.conf
  if ! nginx -t; then
    if [[ -n "$backup" ]]; then cp "$backup" "$NGINX_SITE"; else rm -f /etc/nginx/sites-enabled/zhixing-v4.conf; fi
    die "nginx -t 失败，已恢复 V4 站点配置，未 reload"
  fi
  systemctl reload nginx
  log "Nginx 已生效：https://${DOMAIN}"
}

cmd_web() {
  local tarball="${1:-}"
  [[ -f "$tarball" ]] || die "用法：deploy-v4.sh web <h5.tar.gz>"
  local stage; stage="$(mktemp -d)"
  tar -xzf "$tarball" -C "$stage"
  [[ -f "$stage/index.html" ]] || die "tar 包根目录缺少 index.html"
  install -d -m 755 "$WEB_ROOT"
  if [[ -n "$(ls -A "$WEB_ROOT" 2>/dev/null)" ]]; then
    rm -rf "${WEB_ROOT}.prev" && cp -a "$WEB_ROOT" "${WEB_ROOT}.prev"
  fi
  rsync -a --delete "$stage"/ "$WEB_ROOT"/ 2>/dev/null || { rm -rf "${WEB_ROOT:?}"/*; cp -a "$stage"/. "$WEB_ROOT"/; }
  chmod -R a+rX "$WEB_ROOT"
  rm -rf "$stage"
  log "H5 已发布到 $WEB_ROOT"; [[ -d "${WEB_ROOT}.prev" ]] && log "上一版在 ${WEB_ROOT}.prev" || true
}

cmd_status() {
  "${COMPOSE[@]}" ps
  curl -fsS "http://${API_UPSTREAM}/api/v1/health" && echo
  free -m
  docker stats --no-stream --format 'table {{.Name}}\t{{.MemUsage}}\t{{.CPUPerc}}'
}

cmd_rollback() {
  if docker image inspect "$IMAGE:prev" >/dev/null 2>&1; then
    docker tag "$IMAGE:prev" "$IMAGE:prod"
    "${COMPOSE[@]}" up -d --no-build v4-api v4-worker
    wait_health || die "回滚后 API 未就绪"
    log "后端已回滚到 $IMAGE:prev"
  else
    log "没有 $IMAGE:prev，跳过后端回滚"
  fi
  if [[ -d "${WEB_ROOT}.prev" ]]; then
    rsync -a --delete "${WEB_ROOT}.prev"/ "$WEB_ROOT"/
    log "H5 已回滚到 ${WEB_ROOT}.prev"
  fi
}

case "${1:-}" in
  preflight) cmd_preflight ;;
  init-db)   cmd_init_db ;;
  backend)   cmd_backend ;;
  nginx)     cmd_nginx ;;
  web)       shift; cmd_web "${1:-}" ;;
  status)    cmd_status ;;
  rollback)  cmd_rollback ;;
  *) sed -n '2,12p' "$0"; exit 1 ;;
esac
