# Tasks：V4.0 Slice 1 学习工作台后端核心

- [ ] 1. OpenSpec 契约（本目录）
- [ ] 2. 纯逻辑 TDD
  - [ ] 2.1 study 模型契约 `app/models/study.py`
  - [ ] 2.2 文档全文加载 + SHA-256（`document_loader_service.load_full_text`）
  - [ ] 2.3 章节切分 `outline_splitter_service`
  - [ ] 2.4 自带题库确定性解析 `qa_parser_service`
  - [ ] 2.5 JSON 容错 + 采分点计分 `grading_service`
  - [ ] 2.6 单题 SM-2 `study_sm2`
  - [ ] 2.7 分轮选题 / 重错判定 `round_logic`
  - [ ] 2.8 《学习方法指南》内容 `starter_guide_service`
- [ ] 3. 存储层：DDL（7 新表 + users.default_granularity）+ `study_repository`
- [ ] 4. LLM 层：`StudyLLM` 协议、OpenAI 兼容实现、Fake、抽取/批改 Prompt
- [ ] 5. 编排 service `study_service` + 路由 `/api/v1/study/*`（JWT、归属、ETag）
- [ ] 6. 闸门：ruff + pytest 全绿，交接文档更新，本地 commit
