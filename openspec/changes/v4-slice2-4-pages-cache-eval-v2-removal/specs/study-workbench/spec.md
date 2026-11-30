# Spec：study-workbench

## ADDED Requirements

### Requirement: 防剧透页面
The chapter reading stage and the blind-answer stage MUST NOT render standard answers or rubrics; the anki page SHALL show them only after grading.

### Requirement: 安全渲染
User-uploaded handouts and answers SHALL be rendered via escape-first Markdown; script tags MUST appear as text and MUST NOT execute.

#### Scenario: 讲义含脚本
- **WHEN** 讲义包含 `<script>` 标签
- **THEN** 页面显示为文本，`window` 上不产生任何副作用

### Requirement: 讲义缓存
`GET /study/chapters/{id}` SHALL serve from Redis when the cached entry belongs to the same user, and the cache MUST be invalidated on extract / confirm / delete.

### Requirement: 复习提醒
The system SHALL send at most one reminder email per user per day, only when the user opted in and has due cards, and the email MUST NOT contain question or answer text.

### Requirement: V2 下线
V2 routes (`/quiz`, `/report`, `/knowledge`, `/mastery`, `/reviews`) SHALL return 404/405; V2 tables MUST NOT be created on fresh installs and MUST NOT be dropped automatically.
