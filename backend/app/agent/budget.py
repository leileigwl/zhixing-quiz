"""Redis 每用户每日 AI 调用预算（防止单个账号刷爆模型额度；参考 agentkit BudgetHook 的思路）。"""

from __future__ import annotations

from typing import Any

import structlog

logger = structlog.get_logger()


async def consume(redis: Any, *, user_id: int, limit: int, day: str, amount: int = 1) -> bool:
    """尝试扣减今日额度；超过返回 False。limit<=0 表示不限；Redis 不可用时放行。"""
    if limit <= 0 or redis is None:
        return True
    key = f"zx:v4:llm_budget:{day}:{user_id}"
    try:
        used = int(await redis.incrby(key, amount))
        if used == amount:
            await redis.expire(key, 2 * 24 * 3600)
        if used > limit:
            await redis.decrby(key, amount)
            return False
        return True
    except Exception as exc:
        logger.warning("llm_budget_unavailable", error=str(exc))
        return True
