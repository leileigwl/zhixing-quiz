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
#   bash deploy/v4/deploy-v4.sh backup             # 立即备份 zhixing_v4 库一次（专用用户，复用 deploy/backup-mysql.sh）
#   bash deploy/v4/deploy-v4.sh backup-cron        # 安装 /etc/cron.d/zhixing-v4-backup（每天 03:45，保留 14 天）
#   bash deploy/v4/deploy-v4.sh study-on           # V4.4：study.leileigwl.cn 改指向 V4（同一份 H5 + /api → 8020），停用 V3 的 zhixing-quiz.conf 站点
#   bash deploy/v4/deploy-v4.sh study-off          # 回切：study.leileigwl.cn 指回 V3（zhixing-quiz.conf），V3 容器一直在跑
#
# 只动 V4 自己的东西：compose 项目 zhixing-v4、镜像 zhixing-v4-backend:*、
#   /etc/nginx/sites-available/zhixing-v4.conf、/var/www/zhixing-v4/h5。
# 绝不触碰 V3（zhixing-quiz-prod-*、/opt/zhixing-quiz、/var/www/zhixing-quiz、vmark 站点）。
# 例外（V4.4，需显式执行）：study-on / study-off 只切换 study.leileigwl.cn 的 Nginx 站点指向，
#   V3 的配置文件 sites-available/zhixing-quiz.conf 原样保留，V3 容器不停、不删。
# 本脚本不会打印任何密钥。
#
# 可用环境变量覆盖：V4_HOME DOMAIN WEB_ROOT V4_API_PORT MIN_AVAILABLE_MB V4_BACKUP_DIR V4_BACKUP_RETENTION_DAYS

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
V4_BACKUP_DIR="${V4_BACKUP_DIR:-/var/backups/zhixing-v4}"
V4_BACKUP_RETENTION_DAYS="${V4_BACKUP_RETENTION_DAYS:-14}"

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="$V4_HOME/backend.env"
LLM_FILE="$V4_HOME/llm-secrets.env"
ARK_FILE="$V4_HOME/ark-key.env"  # V4.3 可选：LLM_PRIMARY_API_KEY（compose 里 required: false）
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
  grep -Eq '^LLM_PRIMARY_API_KEY=.+' "$ENV_FILE" && die "LLM_PRIMARY_API_KEY 只能放在 llm-secrets.env，不要写进 backend.env"
  grep -Eq '^LLM_PRIMARY_API_KEY=.+' "$LLM_FILE" && die "LLM_PRIMARY_API_KEY 请放在 $ARK_FILE，不要写进 llm-secrets.env"
  if [[ -f "$ARK_FILE" ]]; then [[ "$(stat -c %a "$ARK_FILE")" == "600" ]] || log "警告：$ARK_FILE 权限不是 600"; log "检测到 $ARK_FILE：主模型 Ark（LLM_PRIMARY_*）+ 备用 LLM_*"; else log "无 $ARK_FILE：只用 LLM_*（备用模型）"; fi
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

# V4 库备份：复用 deploy/backup-mysql.sh（校验 gzip / CREATE TABLE / Dump completed + 按天清理），
# 只换成 V4 的 env、专用账号、独立目录与锁；不改 V3 的 /etc/cron.d/zhixing-quiz-backup。
cmd_backup() {
  check_secret_file "$ENV_FILE"
  ENV_FILE="$ENV_FILE" DUMP_USER=zhixing_v4 BACKUP_DIR="$V4_BACKUP_DIR" \
    RETENTION_DAYS="$V4_BACKUP_RETENTION_DAYS" COMPOSE_PROJECT=zhixing-quiz-prod \
    LOCK_FILE=/run/lock/zhixing-v4-backup.lock \
    bash "$REPO_DIR/deploy/backup-mysql.sh"
}

cmd_backup_cron() {
  local cron_file=/etc/cron.d/zhixing-v4-backup
  # cron 文件里只有脚本路径，没有任何密码；密码由 backup-mysql.sh 运行时从 backend.env 读取
  cat > "$cron_file" <<CRON
# 知行快刷 V4 zhixing_v4 库每日备份（由 deploy/v4/deploy-v4.sh backup-cron 生成；宿主机时区 Asia/Shanghai）
# 与 V3 的 /etc/cron.d/zhixing-quiz-backup（03:30）错开，互不影响
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
45 3 * * * root V4_HOME=$V4_HOME /bin/bash $REPO_DIR/deploy/v4/deploy-v4.sh backup >> /var/log/zhixing-v4-backup.log 2>&1
CRON
  chmod 644 "$cron_file"
  cat > /etc/logrotate.d/zhixing-v4-backup <<'ROTATE'
/var/log/zhixing-v4-backup.log {
  monthly
  rotate 6
  compress
  missingok
  notifempty
}
ROTATE
  systemctl reload cron 2>/dev/null || true
  log "已安装 $cron_file（每天 03:45），日志 /var/log/zhixing-v4-backup.log，备份目录 $V4_BACKUP_DIR（保留 ${V4_BACKUP_RETENTION_DAYS} 天）"
}

# ---- V4.4：study.leileigwl.cn 指向 V4（可回切）----
STUDY_DOMAIN="${STUDY_DOMAIN:-study.leileigwl.cn}"
STUDY_V4_SITE="/etc/nginx/sites-available/zhixing-v4-study.conf"
V3_SITE_LINK="/etc/nginx/sites-enabled/zhixing-quiz.conf"
V3_SITE="/etc/nginx/sites-available/zhixing-quiz.conf"

cmd_study_on() {
  [[ -f "/etc/letsencrypt/live/${STUDY_DOMAIN}/fullchain.pem" ]] || die "缺少 ${STUDY_DOMAIN} 证书"
  [[ -f "$V3_SITE" ]] || die "缺少 $V3_SITE（回切要用，先确认备份）"
  local bk; bk="/root/nginx-backups/study-on-$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$bk" && cp -a /etc/nginx/sites-available /etc/nginx/sites-enabled "$bk"/
  log "已备份 Nginx 站点配置到 $bk"
  DOMAIN="$STUDY_DOMAIN" render "$REPO_DIR/deploy/v4/nginx/zhixing-v4.conf.template" > "$STUDY_V4_SITE"
  sed -i "1i # V4.4：${STUDY_DOMAIN} 指向 V4（由 deploy-v4.sh study-on 生成；回切 deploy-v4.sh study-off）" "$STUDY_V4_SITE"
  rm -f "$V3_SITE_LINK"
  ln -sf "$STUDY_V4_SITE" /etc/nginx/sites-enabled/zhixing-v4-study.conf
  if ! nginx -t; then
    rm -f /etc/nginx/sites-enabled/zhixing-v4-study.conf
    ln -sf "$V3_SITE" "$V3_SITE_LINK"
    die "nginx -t 失败，已恢复 study → V3，未 reload"
  fi
  systemctl reload nginx
  log "https://${STUDY_DOMAIN} 已指向 V4（H5 $WEB_ROOT，/api → $API_UPSTREAM）；V3 容器未动"
}

cmd_study_off() {
  [[ -f "$V3_SITE" ]] || die "缺少 $V3_SITE，无法回切"
  rm -f /etc/nginx/sites-enabled/zhixing-v4-study.conf
  ln -sf "$V3_SITE" "$V3_SITE_LINK"
  nginx -t || die "nginx -t 失败，请检查 $V3_SITE"
  systemctl reload nginx
  log "https://${STUDY_DOMAIN} 已回切到 V3（zhixing-quiz.conf → 127.0.0.1:8010）"
}

case "${1:-}" in
  preflight) cmd_preflight ;;
  init-db)   cmd_init_db ;;
  backend)   cmd_backend ;;
  nginx)     cmd_nginx ;;
  web)       shift; cmd_web "${1:-}" ;;
  status)    cmd_status ;;
  rollback)  cmd_rollback ;;
  study-on)  cmd_study_on ;;
  study-off) cmd_study_off ;;
  backup)    cmd_backup ;;
  backup-cron) cmd_backup_cron ;;
  *) sed -n '2,16p' "$0"; exit 1 ;;
esac
