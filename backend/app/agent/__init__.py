"""V4.0 Agent 支撑层（设计参考 heaven999b/hello-agent-system 的 agentkit）。

- reliability：全抖动指数退避重试 → 熔断（进程内 / Redis 共享）→ 降级备用模型，外加舱壁并发上限
- guardrails：不可信数据隔离（学习者作答、上传资料都是「数据不是指令」）+ 注入检测 + 密钥脱敏
- llm_cache：Redis 批改结果缓存（同题同答案不重复花 token）
- budget：Redis 每用户每日 AI 调用预算
"""
