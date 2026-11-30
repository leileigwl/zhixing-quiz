# Design：Slice 1 学习工作台后端核心

## 分层

```
routes/study.py  →  services/study_*.py  →  repositories/study_repository.py  →  aiomysql
                         ↘ llm/study_llm.py（Protocol + OpenAI 兼容实现 + Fake）
```
纯逻辑（切分、解析、计分、SM-2、分轮）全部为无 IO 纯函数，放在 `services/`，路由测试 patch service，service 测试 patch repository。

## 关键算法

### 章节切分（outline_splitter_service）
优先级：Markdown `#`/`##` 标题 → 中文「第X章/节/讲/课」→ `一、` / `1.` 级行首编号标题（需 ≥2 处命中且每段 ≥ 40 字）→ 整篇 1 章。每章 `{order_index, title, text}`；空章丢弃；超长章（>20k 字）按段落再切为「标题（续 n）」。

### 自带题库确定性解析（qa_parser_service）
识别题块：`问：/Q:/题目：/### 1.` / `1.`、`1、` 开头。题块内：`答：/A:/答案：/参考答案：` 起标准答案；`采分点：` 后的 `- xxx（2分）` / `1) xxx` 列表为采分点（可带分值，缺省 1 分）。无采分点时按答案句号/分号/换行拆成要点作为采分点（每条 1 分，最多 8 条）。解析不出 ≥1 题则返回空，交由 LLM 轨道。

### 计分（grading_service）
`full=1.0, partial=0.5, missed=0`，题得分 = Σ rubric.score × 系数；缺失的 rubric_id 视为 missed，多余忽略。`auto_wrong = ratio < 0.6`；`is_error = auto_wrong or manual_flag`。

### SM-2（study_sm2）
评价映射 `again→q=1, hard→q=3, good→q=5`；q<3 → repetition=0, interval=1；否则 rep 1→1 天、2→3 天、之后 `round(interval*EF)`（hard 再 ×0.8，至少 1 天）；EF 按标准公式，下限 1.3。连续 good 计数达 3 → `mastered`；again 重置计数。

### 分轮
第 1 轮或用户选 `full` → 全部 active 题；`errors_only` → 上一已完成轮 `is_error` 题，若为空回退全章。已有 `draft` 轮直接返回（恢复草稿）。

## 数据隔离
所有 repository 查询都带 `user_id`；service 取到资源后若 `user_id` 不符抛 `ResourceNotFoundError`（不暴露存在性）。
