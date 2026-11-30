# Proposal：V4.0 Slice 2–4 —— 工作台页面、讲义缓存、复习提醒、真实模型评估、下线 V2

## Why
Slice 1 后端核心已就绪。用户 2026-11-30 授权：Slice 2 页面（今日 / 学习集 / 导入+预览 / 章节工作台 / 复盘 / Anki）、讲义 Redis 缓存、复习提醒 cron、真实模型黄金样本评估、Slice 4 下线 V2 旧表旧路由，**均可自行完善并继续开发**（视为对 `v40-learning-workbench.html` 原型方向的确认），并提供 GLM-5.3-Flash 测试接口。

## What Changes
- 前端：3 Tab（今日 / 学习集 / 我的）+ 6 个工作台页面；共享 `styles/workbench.scss` 与 `components/workbench/*`；安全 Markdown 渲染（先转义再白名单，无属性 / 链接 / 脚本）；双层草稿（本地每次输入 + 服务端节流）；删除 V2 页面、组件与接口。
- 后端：章节讲义 Redis 缓存（user_id 校验 + ETag，变更主动失效）；每日 08:00 邮件复习提醒（默认关闭、每人每天一封、只发题数）；`LLM_EXTRA_BODY` 透传（推理模型关闭思考）与 `reasoning_content` / `<think>` 兜底；`tests/evals` 真实模型黄金样本。
- Slice 4：删除 V2 路由 / 服务 / 仓储 / 模型 / 测试与 langchain、chromadb、dashscope 依赖，compose 去掉 chroma；启动自愈改为 V4 任务。**V2 旧表不自动删除**，改为手动脚本 `deploy/sql/v4-drop-v2-tables.sql`（不可逆，需备份并经负责人确认后执行）。

## Out of scope
NutUI 引入（现有自研组件已覆盖，避免新增依赖）、向量适配器、自定义 AI 接口配置（「我的」仅占位）、去掉 `study_` 前缀（避免线上迁移风险，暂保留）。
