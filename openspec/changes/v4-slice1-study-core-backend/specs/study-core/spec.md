# Spec：study-core

## ADDED Requirements

### Requirement: 章节目录本地切分
The system SHALL split an uploaded document into ordered chapters locally without calling any LLM.

#### Scenario: Markdown 标题
- **WHEN** 文本含两个以上 `#`/`##` 标题
- **THEN** 每个标题生成一章，标题为章名，正文为该标题至下一标题之间内容

#### Scenario: 单篇文章
- **WHEN** 文本无可识别章节结构
- **THEN** 返回唯一 1 章，章名取文件名（去扩展名）

### Requirement: 自带题库忠实抽取
The system MUST NOT invent questions or answers when the document already contains them.

#### Scenario: 问/答/采分点格式
- **WHEN** 答案文档包含「问：… 答：… 采分点：- … （2分）」块
- **THEN** 每块生成 1 题，标准答案与采分点逐字来自原文，分值按括号解析

### Requirement: 采分点确定性计分
The system SHALL compute scores deterministically from rubric check statuses and MUST NOT trust model-provided totals.

#### Scenario: 部分命中
- **WHEN** 2 个各 1 分的采分点分别为 full、partial
- **THEN** 得分 1.5 / 2，得分率 75%，不自动标错

### Requirement: 双触发重错
The system SHALL flag an answer as error when score ratio < 60% OR the user manually flags it, and SHALL activate a review card for it.

### Requirement: 单题 SM-2
The system SHALL schedule each flagged question independently and SHALL mark it `mastered` after 3 consecutive `good` reviews.

### Requirement: 防剧透
Chapter study and due-review endpoints MUST NOT return standard answers or rubrics before the round/review is graded.

### Requirement: ETag
`GET /study/chapters/{id}` SHALL return an `ETag` and respond `304` when `If-None-Match` matches.
