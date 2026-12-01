# 知行快刷 V4 独立实例部署（zhixing.leileigwl.cn）

V4 学习工作台以**独立实例**上线，与 V3 线上服务 `study.leileigwl.cn` 并存、互不影响。

| 项 | V3（不动） | V4（本目录） |
|---|---|---|
| 域名 | study.leileigwl.cn | zhixing.leileigwl.cn |
| 代码目录 | /opt/zhixing-quiz | /opt/zhixing-v4/app |
| compose 项目 | zhixing-quiz-prod（mysql / redis / chroma / api / worker） | zhixing-v4（只有 `v4-api` + `v4-worker`） |
| 镜像 | zhixing-quiz-backend:prod | zhixing-v4-backend:&lt;sha&gt; + :prod（上一版 :prev） |
| API 端口 | 127.0.0.1:8010 | 127.0.0.1:8020 |
| 数据库 | zhixing_quiz（root） | **zhixing_v4**（专用用户 `zhixing_v4@%`，只对该库有权限） |
| Redis | 同一容器 db0 | 同一容器 **db3**（ARQ 队列 `arq:queue` 在 db3，V3 worker 取不到 V4 任务） |
| H5 目录 | /var/www/zhixing-quiz/h5 | /var/www/zhixing-v4/h5 |
| Nginx | sites-available/zhixing-quiz.conf | sites-available/**zhixing-v4.conf** |

V4 容器加入 V3 的 Docker 网络 `zhixing-quiz-prod_default`，按容器名访问 `zhixing-quiz-prod-mysql-1` / `zhixing-quiz-prod-redis-1`；不新增 MySQL / Redis / Chroma，内存增量只有 api（≤384m）+ worker（≤320m）。服务名用 `v4-api` / `v4-worker`，避免在 V3 网络上注册与 V3 同名的 `api` / `worker` DNS 别名。

> 注意：V4 依赖 V3 的 MySQL / Redis 容器。**不要**对 V3 执行 `docker compose down`（会连带删除共享网络，V4 随之断开）；V3 只用 `up -d --no-deps api worker` 方式更新。

## 密钥文件（只在服务器，chmod 600，绝不提交）

- `/opt/zhixing-v4/backend.env`：`APP_ENV=production`、`JWT_SECRET`、`CORS_ORIGINS=https://zhixing.leileigwl.cn`、`SMTP_*`（从 V3 复制）、`ENABLE_ARQ_QUEUE=true`、`MYSQL_USER/PASSWORD/DATABASE=zhixing_v4`、`LLM_DAILY_CALL_LIMIT_PER_USER` 等。由 `deploy-v4.sh init-db` 生成，口令在服务器上随机生成，不会打印。
- `/opt/zhixing-v4/llm-secrets.env`：`LLM_API_KEY / LLM_BASE_URL / LLM_MODEL / LLM_EXTRA_BODY`（手工放置，SCNet GLM，V4.3 起作为备用）。
  V4.3 主模型（火山方舟 DeepSeek）：`LLM_PRIMARY_BASE_URL / LLM_PRIMARY_MODEL` 写在 `backend.env`（非密钥）；
- `/opt/zhixing-v4/ark-key.env`（**可选**，chmod 600，单行 `LLM_PRIMARY_API_KEY=...`）：compose 里以 `required: false` 的 env_file 加载。
  文件不存在 → 只用 SCNet GLM；放好后
  `V4_HOME=/opt/zhixing-v4 docker compose -f deploy/v4/docker-compose.v4.yml -p zhixing-v4 up -d --no-build v4-api v4-worker` 重建即切到 Ark 主模型（GLM 自动退为备用）。
  preflight 会拒绝把这个 key 写进 backend.env / llm-secrets.env。worker 日志 `llm_served model=...` 可确认是哪家在批改。

## 首次部署

```bash
# 0) 服务器访问 GitHub 不稳定：在本地 git archive 后上传到 /opt/zhixing-v4/app，并写入 REVISION（完整 sha）
# 1) 建库 + 用户 + backend.env（已存在则拒绝覆盖）
bash /opt/zhixing-v4/app/deploy/v4/deploy-v4.sh init-db
# 2) 构建镜像并启动 v4-api / v4-worker（含内存下限检查，默认可用内存 < 250MB 时停止）
bash /opt/zhixing-v4/app/deploy/v4/deploy-v4.sh backend
# 3) H5：本地构建后上传
#    cd frontend && pnpm install --frozen-lockfile && TARO_APP_API_BASE_URL=https://zhixing.leileigwl.cn/api/v1 pnpm build:h5
#    (cd dist-h5 && tar -czf ../h5-v4.tar.gz .)
bash /opt/zhixing-v4/app/deploy/v4/deploy-v4.sh web /opt/zhixing-v4/h5-v4.tar.gz
# 4) Nginx + 证书（certbot webroot；只新增 zhixing-v4.conf，nginx -t 失败自动恢复且不 reload）
bash /opt/zhixing-v4/app/deploy/v4/deploy-v4.sh nginx
# 5) 检查
bash /opt/zhixing-v4/app/deploy/v4/deploy-v4.sh status
```

表结构由应用启动时 `MYSQL_AUTO_INIT=true` 在 `zhixing_v4` 库内幂等建表（`CREATE TABLE IF NOT EXISTS` + 列 / 索引补齐）。

## 更新

上传新代码到 `/opt/zhixing-v4/app`（更新 `REVISION`）后：

```bash
bash /opt/zhixing-v4/app/deploy/v4/deploy-v4.sh backend   # 自动把当前 :prod 另存为 :prev
bash /opt/zhixing-v4/app/deploy/v4/deploy-v4.sh web <h5.tar.gz>   # 自动把当前 H5 另存为 h5.prev
```

## 回滚

```bash
# 回到上一版（后端 :prev + H5 h5.prev）
bash /opt/zhixing-v4/app/deploy/v4/deploy-v4.sh rollback

# 彻底下线 V4（不影响 V3）
docker compose -f /opt/zhixing-v4/app/deploy/v4/docker-compose.v4.yml -p zhixing-v4 down   # 只删 v4-api / v4-worker，外部网络不会被删除
rm -f /etc/nginx/sites-enabled/zhixing-v4.conf && nginx -t && systemctl reload nginx
# 可选（不可逆，先备份）：删除 V4 数据
#   docker exec -e MYSQL_PWD=<V3 root 口令> zhixing-quiz-prod-mysql-1 mysql -uroot -e "DROP DATABASE zhixing_v4; DROP USER 'zhixing_v4'@'%';"
#   docker exec zhixing-quiz-prod-redis-1 redis-cli -n 3 FLUSHDB
#   docker volume rm zhixing-v4_uploads zhixing-v4_quiz_images
```

## 备份

`zhixing_v4` 库每天 03:45 自动备份（与 V3 的 03:30 错开；V3 的 `/etc/cron.d/zhixing-quiz-backup` 不变）：

```bash
bash /opt/zhixing-v4/app/deploy/v4/deploy-v4.sh backup-cron   # 安装 /etc/cron.d/zhixing-v4-backup + logrotate
bash /opt/zhixing-v4/app/deploy/v4/deploy-v4.sh backup        # 立即备份一次
```

- 复用 `deploy/backup-mysql.sh`（`DUMP_USER=zhixing_v4`、`ENV_FILE=/opt/zhixing-v4/backend.env`、独立锁），专用账号自动加 `--no-tablespaces`；
- 产物 `/var/backups/zhixing-v4/zhixing_v4-YYYYmmdd-HHMMSS.sql.gz`（目录 700、文件 600），gzip / CREATE TABLE / `-- Dump completed` 校验通过才落盘，保留 14 天；
- 日志 `/var/log/zhixing-v4-backup.log`。恢复：`gzip -dc <备份> | docker exec -i -e MYSQL_PWD=... zhixing-quiz-prod-mysql-1 mysql -uzhixing_v4`（dump 带 `CREATE DATABASE`/`USE zhixing_v4`）。
