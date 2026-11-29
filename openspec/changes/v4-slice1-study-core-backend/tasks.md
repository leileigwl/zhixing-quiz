# Tasks：V4.0 Slice 1 学习工作台后端核心

- [x] 1. OpenSpec 契约（本目录）
- [x] 2. 纯逻辑 TDD
  - [x] 2.1 study 模型契约 `app/models/study.py`
  - [x] 2.2 文档全文加载 + SHA-256（`document_loader_service.load_full_text`）
  - [x] 2.3 章节切分 `outline_splitter_service`
  - [x] 2.4 自带题库确定性解析 `qa_parser_service`
  - [x] 2.5 JSON 容错 + 采分点计分 `grading_service`
  - [x] 2.6 单题 SM-2 `study_sm2`
  - [x] 2.7 分轮选题 / 重错判定 `round_logic`
  - [x] 2.8 《学习方法指南》内容 `starter_guide_service`
- [x] 3. 存储层：DDL（7 新表 + users.default_granularity）+ `study_repository`
- [x] 4. LLM 层：`StudyLLM` 协议、OpenAI 兼容实现、Fake、抽取/批改 Prompt
- [x] 5. 编排 service `study_service` + 路由 `/api/v1/study/*`（JWT、归属、ETag）
- [x] 6. 闸门：ruff + pytest 全绿，交接文档更新，本地 commit

## 实施记录（2026-11-29）
- 新增：`app/models/study.py`、`services/{outline_splitter,qa_parser,grading,study_sm2,round_logic,starter_guide,anchor,study}_service`、`llm/study_llm.py`、`prompts/study_prompts.py`、`repositories/study_repository.py`、`api/v1/routes/study.py`、ARQ `job_study_extract` / `job_study_grade`。
- 额外：`users.starter_seeded` 列（指南只预置一次，删了不再重建）；无 LLM 时批改走「采分点二元组覆盖率」启发式兜底（`grader=heuristic`），轨道 B 拆题返回友好错误。
- 测试：`tests/test_v4_study_pure_logic.py`（38）、`tests/test_v4_anchor_llm.py`（11）、`tests/test_v4_study_flow_mysql.py`（4，需 `ZQ_IT_MYSQL_HOST`，CI 已接 MySQL 8 service）。
- 未做（留给后续切片）：讲义 Redis 缓存（目前仅 ETag/304）、到期复习提醒 cron、V2 旧表下线、前端页面。
