# 知行快刷｜V4.0 系统架构、数据模型与接口契约设计（含 V4.1 整书切分 / 缓存 / 队列可靠性）

> 本文档为 [`docs/ARCHITECTURE.md`](../ARCHITECTURE.md) 的 V4.0 工程细化说明书，对应 V4.0 纯主观学习工作台的目标代码树、MySQL 核心表结构、REST API 契约、三级缓存与四角色多 Agent 协同协议。  
> 历史 V2/V3 设计参考已留档于 [`v2-architecture-and-rationale.md`](v2-architecture-and-rationale.md) 与 `openspec/changes/archive/`。

---

## 1. V4.0 目标仓库核心目录结构

```text
zhixingkuaishu/
├── AGENTS.md                               # 唯一工作规则入口（质量闸门 / 原型门控 / 交接）
├── docker-compose.yml                      # Mac 本地全栈热重载编排（mysql+redis+api+worker+web，chroma 走 --profile vector）
├── deploy/docker-compose.prod.yml          # 生产单机部署编排（与本地开发隔离）
├── openspec/                               # SDD 规格真源（4 期垂直切片 Change）
│
├── docs/
│   ├── PRODUCT.md                          # V4.0 产品边界宪法
│   ├── ARCHITECTURE.md                     # V4.0 技术与安全约束
│   ├── session-handoff.md                  # 连续性交接清单
│   ├── 01-product/PRD.md                   # V4.0 详细产品需求
│   └── 02-design/
│       ├── system-architecture.md          # 本文档：目标结构、DB/API 契约与多 Agent 协同规范
│       └── prototypes/v40-learning-workbench.html  # V4.0 交互原型（先确认再改前端）
│
├── backend/                                # Python 3.12 + uv + FastAPI + ARQ
│   ├── tests/                              # 日常 TDD 单测/契约测试（Mock DB + Fake LLM）
│   ├── tests/evals/                        # 按需手工真实大模型黄金样本集评估（-m llm_eval）
│   └── app/
│       ├── api/v1/routes/
│       │   ├── health.py                   # GET /health
│       │   ├── auth.py                     # 邮箱验证码发码 / 登录校验
│       │   ├── user.py                     # profile / avatar / dev-login / default-granularity
│       │   ├── sets.py                     # 学习集列表、单/双文件上传、目录切分、《学习方法指南》初始化
│       │   ├── chapters.py                 # 章节正文(ETag 304)、按需触发AI拆题、解析预览确认/编辑
│       │   ├── rounds.py                   # 章节练习轮次、草稿自动保存、整章交卷批量批改、复盘对照、标重错
│       │   └── reviews.py                  # Anki 全局待复习队列、单题批改结算 SM-2、订阅配额
│       ├── llm/                            # Provider 无关 AI 调用接口、Extraction/Rubric 容错解析
│       ├── prompts/                        # 双轨拆题（忠实抽取 vs 原文锚定粗/中/细）+ 纯采分点打勾批改 Prompt
│       ├── services/
│       │   ├── document_loader_service.py  # .pdf/.docx/.md/.txt 安全解析 + SHA-256 去重
│       │   ├── outline_splitter_service.py # 本地秒级目录骨架切分器（PDF书签/MD标题/Word/正则）
│       │   ├── extraction_service.py       # 双轨 AI 抽取/拆解编排 + 预览确认入库
│       │   ├── grading_service.py          # 纯采分点打勾批改 + 极简上下文拼装
│       │   ├── round_service.py            # 分轮存档 + 双层草稿 + 双触发重错
│       │   ├── review_service.py           # 单题 SM-2 调度引擎与全局 Anki 混刷队列
│       │   ├── starter_guide_service.py    # 新用户预置《学习方法指南》学习集生成
│       │   └── vector_adapter.py           # 可插拔 VectorIndexAdapter（可选异步索引，不阻塞主流程）
│       └── repositories/                   # aiomysql 参数化 SQL 与 FOR UPDATE 事务层
│
└── frontend/                               # Taro 4 + React 18 + NutUI-React-Taro（H5 主端）
    ├── e2e/                                # Playwright H5 端到端全链路测试（390 / 820 / 1440）
    └── src/
        ├── components/                     # 复用外壳：ResponsiveNav / FloatingDock / SideNav / EmptyState / IcpFooter / BackgroundTaskPill
        ├── components/workbench/           # V4.0 领域复用组件：MarkdownRenderer / RubricChecklist / DraftTextarea / ChapterOutlineTree / ErrorFlagToggle
        ├── services/                       # api.ts / authGuard.ts / emailLogin.ts / draftStorage.ts / etagCache.ts
        └── pages/
            ├── landing/                    # 公开门头页（V4.0 讲义→盲答→采分点对照演示）
            ├── login/                      # 复用邮箱验证码登录页
            ├── index/                      # Tab 1：今日（Anki 全局混刷入口 + 最近续练 + 快捷导入）
            ├── sets/                       # Tab 2：学习集目录时间线（替代原口袋）
            ├── set-detail/                 # 学习集详情（全书章节树 + 按需拆题 + 轮次概况）
            ├── import/                     # 导入配置（1/2文件 + 颗粒度/要求）→ 目录勾选 → 双栏解析预览确认
            ├── chapter-study/              # 章节工作台（阶段① 读讲义 → 阶段② 整章盲答防剧透）
            ├── round-report/               # 章节分轮复盘与对照页（采分点打勾 + 标答/原文对照 + 手动标重错）
            ├── anki-review/                # Anki 全局单题混刷沉浸页
            └── profile/                    # Tab 3：我的（重错总览、默认颗粒度设置、账号、AI配置预留）
```

---

## 2. 数据库表结构设计（MySQL 8.0，延续 `GET_LOCK` 幂等 DDL 策略）

> 延续现有「不使用 Alembic，启动由 `init_mysql()` + `INFORMATION_SCHEMA` 幂等迁移」机制。V4.0 核心业务围绕下列 **9 张主表**（既有 `users`、`subscribe_quotas` 与通用任务表保留演化；原 V2/V3 强耦合客观题/自由出题的表 `domains`、`user_knowledge_mastery`、`quiz_sessions`、`reports`、`image_generation_logs` 将在 Slice 4 确认下线/归档）：

> **并存期命名（Slice 1 实施，2026-11-29）**：V2 旧表 `questions` / `answer_records` / `review_cards` 仍在线上使用，`CREATE TABLE IF NOT EXISTS` 会静默复用旧结构，因此 V4 落库为 **`study_questions` / `study_answer_records` / `study_review_cards` / `study_tasks`**（`async_tasks` 同理），并新增 `users.starter_seeded`（《学习方法指南》只预置一次）。Slice 4 下线 V2 后再评估是否改回无前缀名。

| 表名 | 核心用途 | 关键字段与索引 |
|---|---|---|
| `users` | 用户档案、邮箱账号、全局默认拆题偏好 | `id`, `UNIQUE(openid)`, `UNIQUE(email)`, `nickname`, `avatar_url`, `default_granularity` (`coarse/medium/fine`), `streak_days`, `last_active_date` |
| `uploaded_files` | 物理文件元信息与 **SHA-256 解析去重缓存** | `id`, `UNIQUE(file_id)`, `user_id`, `sha256`, `file_type`, `storage_path`, `parsed_text_cache` (`LONGTEXT`), `toc_json`, `INDEX(sha256)` |
| `learning_sets` | 学习集（书/课/单篇文章/《学习方法指南》） | `id`, `UNIQUE(set_id)`, `user_id`, `title`, `source_mode` (`single_article`/`book_mixed`/`paired`/`starter_guide`), `is_starter`, `chapter_count`, `last_studied_at`, `INDEX(user_id, last_studied_at)` |
| `learning_chapters` | 章节与讲义原文存储（支持 **ETag 版本**） | `id`, `UNIQUE(chapter_id)`, `set_id`, `user_id`, `order_index`, `title`, `handout_markdown` (`LONGTEXT`), `raw_excerpt_hash`, `extract_status` (`outlined`/`extracting`/`ready`/`failed`), `granularity`, `extract_prompt`, `etag_version`, `UNIQUE(set_id, order_index)` |
| `questions` | 规范化主观简答题、纯采分点与原文锚点 | `id`, `UNIQUE(question_uid)`, `chapter_id`, `set_id`, `user_id`, `order_index`, `stem`, `rubrics_json` (`[{id, text, score, source_quote}]`), `standard_answer`, `source_anchor`, `source_origin` (`extracted`/`generated_from_text`), `is_active`, `INDEX(chapter_id, order_index)` |
| `practice_rounds` | 章节练习分轮存档与**服务端草稿** | `id`, `UNIQUE(round_id)`, `chapter_id`, `user_id`, `round_number`, `mode` (`full`/`errors_only`), `status` (`draft`/`grading`/`completed`/`failed`), `draft_json` (`MEDIUMTEXT`), `total_score`, `max_score`, `wrong_count`, `submitted_at`, `completed_at`, `INDEX(chapter_id, user_id, round_number)` |
| `answer_records` | 每轮单题盲答作答、采分点打勾与**重错标记** | `id`, `round_id`, `question_uid`, `user_id`, `user_answer`, `rubric_checks_json` (`[{rubric_id, status: full/partial/missed, note}]`), `score`, `max_score`, `auto_wrong`, `manual_error_flag`, `is_error` (`auto_wrong OR manual_error_flag`), `UNIQUE(round_id, question_uid)` |
| `review_cards` | **单题粒度**全局 Anki（SM-2）间隔复习卡 | `id`, `user_id`, `question_uid`, `chapter_id`, `set_id`, `repetition`, `interval_days`, `ease_factor`, `next_review_at`, `status` (`active`/`mastered`/`suspended`), `last_reviewed_at`, `UNIQUE(user_id, question_uid)`, `IDX(user_id, status, next_review_at)` |
| `async_tasks` | 章节拆解与整章批量批改异步任务状态/进度 | `id`, `UNIQUE(task_id)`, `user_id`, `task_type` (`extract_chapter`/`grade_round`), `target_id`, `status`, `progress_done`, `progress_total`, `stage_message`, `error_message`, `INDEX(user_id, status)` |
| `study_chapter_chunks`（V4.1） | 章内 token 上限分块元数据（只存偏移量与内容哈希，不复制正文） | `chapter_id`, `set_id`, `user_id`, `seq`, `section_title`, `start_offset`, `end_offset`, `token_estimate`, `content_hash`, `UNIQUE(chapter_id, seq)`, `IDX(set_id)`, `IDX(user_id, content_hash)`，FK 级联删除 |
| `study_jobs`（V4.1） | 可靠任务状态机（MySQL 是事实来源，ARQ 只投递 `job_id`） | `UNIQUE(job_id)`, `UNIQUE(idem_key)`, `user_id`, `op` (`extract_chapter`/`grade_round`), `queue` (`high`/`low`), `set_id`, `target_id`, `task_id`, `payload_json`, `status` (`queued`/`running`/`succeeded`/`failed`/`dead`), `attempts`, `max_attempts`, `last_error`, `next_run_at`（`NULL`=积压未投递）, `IDX(user_id, status, id)`, `IDX(set_id, target_id, id)`, `IDX(status, next_run_at)` |

> **V4.1 新增复合索引**（`app/core/db.py` `INDEX_MIGRATIONS` 启动幂等补齐，`deploy/sql/v41-indexes.sql` 可在低峰期手动先跑）：`learning_chapters(set_id, extract_status)`、`learning_sets(user_id, material_file_id)`、`study_review_cards(user_id, set_id, status)`、`practice_rounds(user_id, status, updated_at)`、`study_answer_records(user_id, is_error)`。

---

## 3. 核心 REST API 契约表（前缀 `/api/v1`）

> **并存期路由前缀（Slice 1 实施）**：V2 已占用 `/reviews/due` 等路径，V4 接口统一挂在 **`/api/v1/study/*`** 下（如 `/api/v1/study/sets/import`、`/api/v1/study/reviews/due`），下表路径均需加 `/study` 前缀。额外接口：`POST /study/chapters/{id}/preview/confirm`（原样确认）、`GET|PUT /study/preferences`（默认颗粒度）、`GET /study/rounds/{id}`（恢复轮次）。Anki 单题采用**两步式**：先 `grade-and-settle` 不带 `rating` 拿批改与 `suggested_rating`，再带 `rating` 结算 SM-2。

### 3.1 身份与用户偏好（复用并精简）
- `POST /auth/email/send-code`、`POST /auth/email/verify`、`POST /user/dev-login`（非生产）、`GET /health`：沿用现有契约与限流。
- `GET / PUT /api/v1/user/profile`、`POST /api/v1/user/avatar`：增加 `default_granularity` 偏好字段。

### 3.2 导入、目录切分与双轨解析预览
| 路由 | 方法 | 核心职责与安全/缓存策略 |
|---|---|---|
| `/sets` | `GET` | 获取用户学习集列表（含预置《学习方法指南》），返回章节进度与重错统计；V4.1：不带参数时整表返回并走 Redis cache-aside，带 `limit`（+`cursor`）时 keyset 分页返回 `next_cursor` |
| `/sets/import` | `POST` (multipart) | 上传 1 个或 2 个配对文件（计算 SHA-256 命中去重，单文件 ≤20MB），本地秒级切出目录骨架 `toc` 与章内 token 分块，创建 `learning_set` 与 `learning_chapters`（`outlined`）；按参数对选定章节入 ARQ 低优先级拆题队列。V4.1：同一用户同一文件再次上传直接复用已有学习集（响应 `reused: true`）；体验账号预置的示例学习集挂着示例讲义 / 答案的 file_id，导入示例同样复用（更早预置、没挂 file_id 的示例学习集按字节比对后认领） |
| `/sets/{set_id}` | `GET` / `DELETE` | 学习集详情（完整章节目录与各章 `extract_status` / 轮次摘要）/ 级联删除（校验 `user_id`） |
| `/chapters/{chapter_id}/extract` | `POST` | 对 `outlined` 或 `failed` 章节按指定 `mode / granularity / requirements` 触发 AI 抽取任务，返回 `task_id` |
| `/tasks/{task_id}` | `GET` | 轮询异步拆解或整章批量批改进度（校验 `user_id` 归属） |
| `/chapters/{chapter_id}/preview` | `GET` / `PUT` | 获取 AI 解析预览（题干+采分点+标准答案+原文锚点）；用户微调保存并确认入库（状态流转为 `ready`） |
| `/chapters/{chapter_id}` | `GET` | 获取章节讲义 Markdown 与题目骨架（**隐藏标准答案防剧透**，支持 **`ETag` / `If-None-Match` 返回 304**） |
| `/sets/{set_id}/tree`（V4.1） | `GET` | 章节树：书 → 章 → 小节（块数 / token 估算）；导入后结构不变，Redis cache-aside 长 TTL，删除学习集时失效 |
| `/sets/{set_id}/extract`（V4.1） | `POST` | 整书按需扇出：`{chapter_ids?, first_n?, mode, granularity, requirements}`（都不传默认前 2 章），每章一个低优先级任务；返回 `{queued:[{chapter_id, job_id, task_id}], skipped:[{chapter_id, reason}]}` |
| `/sets/{set_id}/progress`（V4.1） | `GET` | 整书进度：`total / done / failed / running / queued / not_started` + 每章 `state / job_status / attempts / error`（不缓存，供轮询） |
| `/jobs`（V4.1） | `GET` | 我的后台任务，`?status=dead` 即死信列表；keyset 分页 `cursor` |
| `/jobs/{job_id}/replay`（V4.1） | `POST` | owner 重放 `failed` / `dead` 任务（attempts 清零，返回新 `task_id`） |

### 3.3 两段式工作台、分轮批改与 Anki 复习队列
| 路由 | 方法 | 核心职责与并发/防剧透保障 |
|---|---|---|
| `/chapters/{chapter_id}/rounds` | `GET` / `POST` | 查询章节历史轮次列表 / 开启新练习轮次（第 1 轮 `full` 或后续 `errors_only`，若已有未交卷 `draft` 则直接恢复） |
| `/rounds/{round_id}/draft` | `PUT` | 节流同步整章盲答草稿 `draft_json`（校验 `user_id` 与 `status == 'draft'`） |
| `/rounds/{round_id}/submit` | `POST` | 提交整章盲答进入 ARQ 批量纯采分点批改队列，返回 `task_id`（Redis Lua 限流 + 幂等锁防重复提交） |
| `/rounds/{round_id}/report` | `GET` | 获取分轮复盘详情（批改后才返回标准答案、采分点打勾明细与原文片段对照） |
| `/rounds/{round_id}/answers/{question_uid}/flag` | `POST` | 手动切换「标为重错」标记，同步激活或更新 `review_cards`（事务内处理） |
| `/reviews/due` | `GET` | 获取跨学习集到期的单题 Anki 混刷队列（默认返回盲答所需题干与《学习集·章节》来源标，**不预发答案**）；V4.1：可选 `limit` + `cursor`（keyset `(next_review_at, id)`），响应带 `next_cursor` |
| `/reviews/{question_uid}/grade-and-settle` | `POST` | Anki 单题提交：执行单题 AI 采分点批改并展开标准答案+讲义片段，或附带用户自我评价（`again`/`hard`/`good`）推进 `review_cards` SM-2 间隔（`SELECT ... FOR UPDATE` 防并发覆盖） |
| `/reviews/summary` | `GET` | 获取「今日」Tab 待复习数与「我的」Tab 全局重错池统计 |

---

## 4. Provider 无关 AI 契约 Schema（防模型漂移）

未来可随时切换大模型或接入用户自配接口，所有模型调用必须严格通过以下 Pydantic 结构化输出与 JSON 容错提取：

1. **抽取/拆解输出契约（`ExtractionResult`）**：
   - `source_origin`: `"extracted"`（自带题目/答案忠实提取）或 `"generated_from_text"`（纯文章按颗粒度拆解）
   - `questions[]`: `{ stem, standard_answer, source_anchor, rubrics: [{ text, score, source_quote }] }`
2. **纯采分点打勾批改契约（`RubricGradeResult`）**：
   - 仅传入 `{ stem, standard_answer, rubrics, user_answer }`（**不传整章冗余文本**）；
   - 输出 `checks[]`: `{ rubric_id, status: "full" | "partial" | "missed", missing_hint }`，总分由服务端确定性公式计算（`full=1.0, partial=0.5, missed=0.0`），彻底杜绝大模型算错加法或乱给印象分。

---

## 5. 本地 Mac 全栈 Compose 与四角色多 Agent 协作契约

- **Mac 开发入口**：在根目录执行 `docker compose up -d` 启动 `mysql + redis + api(--reload) + worker(watchfiles) + web(Taro H5 dev + /api 代理)`；如需本地联调向量适配器，执行 `docker compose --profile vector up -d`。
- **多 Agent 实施秩序（按 OpenSpec 4 切片循环推进）**：
  1. **Spec & Architect Agent**：在主目录生成对应 Slice 的 `openspec/changes/<slice>/{proposal,specs,design,tasks}.md` 并冻结 API/Pydantic/TS 契约；
  2. **Backend TDD Agent**（`share` worktree，仅写 `backend/`）：对 Slice 内每个 Task 先提交 Red 测试 → 实现 → `ruff` + `pytest` 全部变绿；
  3. **Frontend Component Agent**（`share` worktree，仅写 `frontend/` 除 `e2e/`）：严格依据已确认 HTML 原型组装 NutUI + `workbench/` 复用组件 → 先写 Vitest 单测 → 跑通 `pnpm check:all` + 双端构建；
  4. **QA / E2E & Security Agent**（合入双 worktree 后）：补齐 Playwright 三断点 E2E、`tests/evals/` 评估、运行全量 CI 门禁与 XSS/越权/密钥安全检查，更新 [`docs/session-handoff.md`](../session-handoff.md) 后本地 `git commit`。
