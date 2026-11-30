"""Redis 批改结果缓存：同一题 + 同一标准答案 + 同一组采分点 + 同一作答 → 直接复用打勾结果（7 天）。"""

from __future__ import annotations

import hashlib
import json
from typing import Any

import structlog

logger = structlog.get_logger()
GRADE_CACHE_TTL = 7 * 24 * 3600


def grade_cache_key(stem: str, standard_answer: str, rubrics: list[dict], user_answer: str) -> str:
    payload = json.dumps(
        [stem.strip(), standard_answer.strip(), [(r.get("id"), r.get("text")) for r in rubrics], user_answer.strip()],
        ensure_ascii=False,
    )
    # v41g：批改护栏上线后换前缀，不复用护栏前写入的结果
    return "zx:v41g:grade:" + hashlib.sha256(payload.encode()).hexdigest()


async def get_cached(redis: Any, key: str) -> dict | None:
    if redis is None:
        return None
    try:
        raw = await redis.get(key)
        return json.loads(raw) if raw else None
    except Exception as exc:
        logger.warning("grade_cache_get_failed", error=str(exc))
        return None


async def set_cached(redis: Any, key: str, value: dict, ttl: int = GRADE_CACHE_TTL) -> None:
    if redis is None:
        return
    try:
        await redis.set(key, json.dumps(value, ensure_ascii=False), ex=ttl)
    except Exception as exc:
        logger.warning("grade_cache_set_failed", error=str(exc))
