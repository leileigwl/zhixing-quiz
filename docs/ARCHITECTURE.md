# ARCHITECTURE.md：技术与安全约束（V4.0 纯学习工作台版）

> 状态：**V4.0 架构与工程规范已定稿（2026-11-29）；Slice 1–4 已实现（2026-11-30）**：V4 接口统一在 `/api/v1/study/*`，表名带 `study_` 前缀；V2 路由 / 服务 / chromadb 已移除（LangChain 保留为 LLM 层），V2 旧表仅可经 `deploy/sql/v4-drop-v2-tables.sql` 手动删除。  
> 从 V1–V3「RAG 随机出客观题」重构为「**结构化文档切分 + 双轨 AI 抽取/原文锚定拆解 + 纯采分点打勾批改 + 分轮重错 + 全局 Anki 单题队列**」。详情见 [`docs/02-design/system-architecture.md`](02-design/system-architecture.md)。

## 整体部署与开发形态

- **生产部署形态**：自有云服务器通过 [`deploy/docker-compose.prod.yml`](../deploy/docker-compose.prod.yml) 运行 FastAPI（`uvicorn`）、ARQ Worker、MySQL 8.0、Redis 7；外层由宿主机 Nginx + Certbot 提供公网 HTTPS 反向代理。
- **V4 独立实例**（2026-12-01 起）：`https://zhixing.leileigwl.cn` 由 [`deploy/v4/`](../deploy/v4/README.md) 部署，只新增 `v4-api`（127.0.0.1:8020）+ `v4-worker` 两个容器，加入 V3 的 Docker 网络复用其 MySQL / Redis；数据隔离靠独立库 `zhixing_v4` + 专用 MySQL 用户（仅该库权限）+ Redis db3（ARQ 队列与 V3 的 db0 互不可见）。V3 `study.leileigwl.cn` 保持不变。
- **Mac 本地开发形态**：根目录 [`docker-compose.yml`](../docker-compose.yml) 提供全栈热重载编排（`mysql` + `redis` + `api --reload` + `worker watchfiles` + `web` Taro H5 dev-server 含 `/api` 反代与匿名卷隔离 `node_modules`）；Slice 4 起已移除 chroma 服务（向量适配器未实现，需要时再引入）。

```mermaid
flowchart LR
  H5["H5 主端 (Taro 4 / React 18 / NutUI-React-Taro)<br/>3 Tab 工作台 · 响应式双栏"] -->|HTTPS + Bearer JWT / ETag| Proxy["Nginx / DevServer Proxy"]
  Proxy --> API["FastAPI 后端 (uv + Python 3.12)"]
  API --> Redis[("Redis 7<br/>Lua限流 / 讲义+ETag缓存 / ARQ队列")]
  Redis --> Worker["ARQ Worker<br/>章节抽取 / 整章批量采分点批改 / SM-2到期扫表"]
  API --> MySQL[("MySQL 8.0 (aiomysql)<br/>学习集/章节/单题/分轮/重错/Anki卡")]
  Worker --> MySQL
  API --> Disk[("持久化卷 (uploads / avatars)")]
  Worker -->|Provider无关结构化JSON| LLM["DeepSeek / 通义 / OpenAI 兼容模型"]
  Worker -.->|"可选可插拔 VectorIndexAdapter<br/>默认不阻塞主流程"| Vector[("Chroma / 未来 Qdrant (--profile vector)")]
```

## 锁定技术栈与工程原则

- **前端（H5 唯一优先主端，小程序软冻结）**：
  - Taro 4（`4.1.x`）+ React 18 + TypeScript + Sass ；工作台控件为自研共享样式 `src/styles/workbench.scss` + `components/workbench/*`（未引入 NutUI，避免新增依赖）；Markdown 用自研 `utils/safeMarkdown.ts`（先全文转义再生成白名单标签，无属性 / 链接 / 脚本）。
  - 复用既有底座：`ResponsiveNav`（`<768` / `768–1099` `FloatingDock`、`≥1100` `232px` 侧栏，V4.0 收敛为 **3 Tab：`今日` / `学习集` / `我的`**）、`authGuard`、邮箱验证码登录与 `IcpFooter`。
  - 严格遵守原型门控：交互样式修改必须先在 [`docs/02-design/prototypes/`](02-design/prototypes/README.md) 产出可交互 HTML 原型并经用户确认，再改动 `frontend/` 代码。
- **后端**：Python 3.12 + `uv`（`pyproject.toml` + `uv.lock`）+ FastAPI + Pydantic v2 + Uvicorn + `arq` + `structlog`。
- **文档解析与三级性能缓存（主流程零向量库依赖）**：
  - `.pdf`（`pypdf`，上限 500 页）/ `.docx`（`docx2txt`，防解压炸弹 ≤50MB）/ `.md` / `.txt`（多编码兼容），上传先计算 **SHA-256 哈希**做解析结果去重复用。
  - **本地秒级章节目录切分器**：基于 PDF 书签、Markdown 标题、Word 样式或章节正则切分目录骨架，大文档按需选章/队列逐章 AI 拆解，避免整书超时与浪费 Token。
  - **讲义与标准答案缓存**：正文 Markdown 与标准答案写入 Redis 并生成版本 `ETag`，接口支持 `If-None-Match` 返回 `304`。
  - **草稿与批改极简上下文**：盲答前端防抖存 `localStorage` + 节流同步服务端 `draft_json`；ARQ 批量批改单题仅传「题干 + 标准答案 + 采分点清单 + 用户作答」。
- **Agent 支撑层（`app/agent/`，设计参考 heaven999b/hello-agent-system 的 agentkit）**：全抖动指数退避重试 → 三态熔断（**Redis 共享**，api 与多个 ARQ worker 看到同一模型健康状态）→ 降级备用模型 + 舱壁并发上限；不可信数据隔离（学习者作答 / 上传资料用 `<untrusted_data>` 包裹，作答含注入指令时模型判的「命中」一律作废）；**Redis 批改结果缓存**（同题同答案 7 天复用）与**每用户每日 AI 调用预算**。
- **LLM 实现**：LangChain LCEL（`ChatPromptTemplate | ChatOpenAI | StrOutputParser`，`max_retries=0` 把重试交给 Agent 层）。
- **Provider 无关 AI 契约层**（`app/llm/study_llm.py`，任何 OpenAI 兼容接口；`LLM_EXTRA_BODY` 透传如 `{"thinking":{"type":"disabled"}}`；无 key 时批改降级为采分点关键词覆盖启发式）：抽取/拆解（`ExtractionResult`）与纯采分点打勾批改（`RubricGradeResult`）通过统一 Pydantic Schema + JSON 容错提取器隔离模型差异，方便后续替换模型或对外暴露 AI 配置接口。
- **可插拔向量接口（`VectorIndexAdapter`）**：主流程不依赖向量数据库；后台保留可选异步索引适配器接口（配好 Embedding Key 且显式启用时才异步写入，失败降级记日志）。
- **SDD + 双层 TDD + 四角色多 Agent 协作**：
  - **SDD（OpenSpec）**：按 4 个垂直切片推进，每片先锁 `proposal / specs / design / tasks` 契约再开发；
  - **双层 TDD**：日常与 CI 跑严格 Red-Green-Refactor（Mock Repo + Fake LLM `pytest` + `Vitest` + `Playwright` Mock E2E），另设按需手动执行的 `backend/tests/evals/` 真实大模型黄金样本集评估；
  - **四角色分工**：Spec 架构 Agent → Backend TDD Agent（独立 worktree）∥ Frontend Component Agent（独立 worktree）→ QA/E2E & Security Agent。

## 代码组织约束（单向依赖防改乱）

```text
backend/app/
  api/v1/routes/   路由层：仅参数校验、JWT/ETag/Redis限流校验、调用 Service、返回 ApiResponse
  services/        业务层：哈希去重、目录切分、双轨抽取、批量批改、分轮重错、单题 SM-2、VectorIndexAdapter
  workers/         Worker层：ARQ 异步抽取/批量批改任务 + 每小时 Cron 复习提醒扫表
  llm/ + prompts/  AI 层：Provider无关结构化调用器、JSON提取容错、双轨拆题与采分点打勾 Prompt
  repositories/    数据层：仅放 aiomysql 参数化 SQL 读写与 FOR UPDATE 事务，禁止业务逻辑
  models/          数据契约：Pydantic v2 请求/响应、ExtractionResult、RubricGradeResult
  core/            基础设施：config（安全门禁）、db（GET_LOCK 幂等 DDL）、redis_client、auth、rate_limit
```

## 安全与数据隔离红线（上线强约束）

- **全站工作台接口强制 JWT 鉴权**：除 `/health`、`/auth/email/*`、非生产 `/user/dev-login` 外，所有学习集、章节、预览确认、盲答草稿、交卷批改、Anki 复习及个人接口均强制通过 `get_current_user` 校验 HS256 JWT 并核验 `user_id` 归属（越权返回 `403` / `code=4003`）。
- **H5 Markdown 渲染防 XSS**：所有用户上传解析出的讲义原文、标准答案与 AI 输出在 H5 渲染前必须经过 `DOMPurify` 白名单清洗，禁止执行任何内联脚本或未授权链接协议。
- **上传安全与限流**：单文件 ≤10MB、文件名清洗、服务端 UUID 存储、`.docx` 解压体积校验防压缩炸弹、头像魔数校验（拒 SVG ≤2MB）；AI 抽取/批改接口通过 Redis Lua 滑动窗口限流。
- **生产密钥与开发接口门禁**：`APP_ENV=production` 强校验 `JWT_SECRET >= 32` 且非默认值，彻底封禁 `/api/v1/user/dev-login`（返回 `403`）；新用户《学习方法指南》初始进度强制为 0，禁止造假曲线/保持率数据。

## 哪些技术不能引入（硬性禁止）

- **禁止将 `aiomysql` 重写为 SQLAlchemy ORM**：保持既有 Repository 结构与参数化 `%s` SQL 写法。
- **禁止未经原型确认直接大改 `frontend/` 页面**：界面严格经由 [`docs/02-design/prototypes/`](02-design/prototypes/README.md) 确认后实施，优先复用 `@nutui/nutui-react-taro` 与核心工作台组件，禁止各页面手写重复基础控件。
- **禁止主流程强依赖 Chroma/Embedding 或回退旧版自由出题/联网/生图**：文档拆解与批改主链路不得因向量服务或 Embedding Key 缺失而失败。
- **禁止引入 Celery / Kafka / 多人 WebSocket 同步 / 微信云托管 SDK / 会员付费体系**。
