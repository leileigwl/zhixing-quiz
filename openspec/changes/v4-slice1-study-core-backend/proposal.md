# Proposal：V4.0 Slice 1 —— 学习工作台后端核心（存储 / 文档管线 / 批改 / 分轮 / SM-2）

## Why

V4.0 已把产品从「RAG 随机出客观题」转为「纯主观输出学习工作台」（见 `docs/PRODUCT.md`）。前端原型 `v40-learning-workbench.html` 尚待用户确认，按 AGENTS.md 原型门控前端暂不动；后端可先按已定稿契约（`docs/02-design/system-architecture.md`）以 TDD 落地，前端确认后直接对接。

## What Changes

- 新增 V4 学习域 9 表中的 7 张新表（`uploaded_files`、`learning_sets`、`learning_chapters`、`study_questions`、`practice_rounds`、`study_answer_records`、`study_review_cards`），`users` 增加 `default_granularity` 列；与 V2 旧表**并存**，Slice 4 再下线旧表。
- 新增纯函数服务（全部单测覆盖）：文档全文加载 + SHA-256、**本地章节目录切分器**、**配对/自带题库确定性解析器**（无 LLM 也能导入「问/答/采分点」格式）、Provider 无关 JSON 容错提取、**采分点打勾确定性计分**、**单题 SM-2（again/hard/good，3 次 good 毕业）**、分轮出题与双触发重错判定、《学习方法指南》预置内容。
- 新增 `/api/v1/study/*` 路由（sets / chapters / rounds / reviews），统一 JWT + `user_id` 归属校验，章节正文支持 `ETag` / `If-None-Match → 304`。
- AI 调用走 `StudyLLM` 协议：默认 OpenAI 兼容实现；测试用 `FakeStudyLLM`；未配 key 时轨道 A（自带题库）仍可用确定性解析器入库，轨道 B 返回友好 503。

## 与架构文档的有意偏差（已同步回写 system-architecture.md）

1. **表名加 `study_` 前缀**：`questions` / `answer_records` / `review_cards` 与 V2 旧表同名，直接 `CREATE TABLE IF NOT EXISTS` 会静默复用旧结构。并存期使用 `study_questions` / `study_answer_records` / `study_review_cards`。
2. **路由前缀 `/api/v1/study`**：V2 已占用 `/reviews/due` 等路径；并存期 V4 统一挂在 `/study` 下，Slice 4 下线 V2 后再评估是否扁平化。

## Out of scope

前端页面（等原型确认）、ARQ 真实队列联调（本片先提供同步可调用的 service，worker 注册在 Slice 2）、向量适配器、V2 表下线。
