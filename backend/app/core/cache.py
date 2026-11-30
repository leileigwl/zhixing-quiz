"""V4.1 通用 cache-aside（复用 redis_client 的全局连接；讲义缓存 zx:v4:chapter:* 也是同一套思路）。

读：GET 命中直接返回 → 未命中抢 SET NX 互斥锁 → 拿到锁的请求二次检查后回源 MySQL 并回填 → 没拿到锁的请求短轮询等回填。
- 穿透：回源结果为 None（资源不存在 / 不属于该用户）时写入空值标记 NULL_MARKER，短 TTL，挡住反复查不存在的 key。
- 击穿：热点 key 过期瞬间只有一个请求回源（SET NX EX 锁，带 token，只删自己的锁）；等待超时就直接回源，宁可多查一次也不报错。
- 雪崩：TTL 乘以 [1-jitter, 1+jitter] 随机系数，避免同一批 key 同时过期。
- 失效：写路径在提交数据库之后显式 DEL（先写库、后删缓存）；剩余竞态窗口由短 TTL 兜底。
- Redis 不可用：一律降级为直接回源，缓存永远不是可用性依赖。
"""

from __future__ import annotations

import asyncio
import json
import random
import uuid
from collections.abc import Awaitable, Callable
from typing import Any, Optional

import structlog

from app.core.redis_client import get_redis

logger = structlog.get_logger()

NULL_MARKER = "__zx_null__"
_MISS = object()


def jittered_ttl(ttl: int, jitter: float, rng: Optional[random.Random] = None) -> int:
    if jitter <= 0:
        return max(1, int(ttl))
    factor = (rng or random).uniform(1 - jitter, 1 + jitter)
    return max(1, int(ttl * factor))


async def _read(client: Any, key: str) -> Any:
    try:
        raw = await client.get(key)
    except Exception as exc:
        logger.warning("cache_get_failed", key=key, error=str(exc))
        return _MISS
    if raw is None:
        return _MISS
    if raw == NULL_MARKER:
        return None
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        return _MISS


async def _write(client: Any, key: str, value: Any, ttl: int, null_ttl: int, jitter: float) -> None:
    try:
        if value is None:
            await client.set(key, NULL_MARKER, ex=max(1, null_ttl))
        else:
            await client.set(key, json.dumps(value, ensure_ascii=False), ex=jittered_ttl(ttl, jitter))
    except Exception as exc:
        logger.warning("cache_set_failed", key=key, error=str(exc))


async def _release(client: Any, lock_key: str, token: str) -> None:
    """只删自己的锁（GET 比对后 DEL；锁本身有 TTL，极小竞态的代价只是多回源一次）。"""
    try:
        if await client.get(lock_key) == token:
            await client.delete(lock_key)
    except Exception:
        pass


async def get_or_load(
    key: str,
    loader: Callable[[], Awaitable[Any]],
    *,
    ttl: int,
    null_ttl: int = 30,
    jitter: float = 0.15,
    lock_ttl: int = 10,
    wait_attempts: int = 20,
    wait_interval: float = 0.05,
    redis: Any = None,
) -> Any:
    """loader 返回的值必须可 JSON 序列化（调用方先 jsonable_encoder），None 表示「不存在」。"""
    client = redis if redis is not None else get_redis()
    if client is None:
        return await loader()

    hit = await _read(client, key)
    if hit is not _MISS:
        return hit

    lock_key = f"{key}:lock"
    token = uuid.uuid4().hex
    try:
        locked = bool(await client.set(lock_key, token, nx=True, ex=lock_ttl))
    except Exception as exc:
        logger.warning("cache_lock_failed", key=key, error=str(exc))
        return await loader()

    if not locked:
        for _ in range(wait_attempts):
            await asyncio.sleep(wait_interval)
            hit = await _read(client, key)
            if hit is not _MISS:
                return hit
        logger.info("cache_wait_timeout_fallback", key=key)
        return await loader()

    try:
        hit = await _read(client, key)  # 双重检查：等锁期间别人可能已经回填
        if hit is not _MISS:
            return hit
        value = await loader()
        await _write(client, key, value, ttl, null_ttl, jitter)
        return value
    finally:
        await _release(client, lock_key, token)


async def invalidate(*keys: str, redis: Any = None) -> None:
    if not keys:
        return
    client = redis if redis is not None else get_redis()
    if client is None:
        return
    try:
        await client.delete(*keys)
    except Exception as exc:
        logger.warning("cache_invalidate_failed", keys=list(keys), error=str(exc))
