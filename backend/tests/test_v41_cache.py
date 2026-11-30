"""V4.1 cache-aside 工具：穿透（空值标记）、击穿（SET NX 互斥重建）、雪崩（TTL 抖动）、显式失效、Redis 故障降级。"""

import asyncio
import random

import fakeredis.aioredis
import pytest

from app.core import cache


@pytest.fixture
def r():
    return fakeredis.aioredis.FakeRedis(decode_responses=True)


async def test_miss_loads_then_hit_skips_loader(r):
    calls = []

    async def loader():
        calls.append(1)
        return {"items": [1, 2]}

    assert await cache.get_or_load("k", loader, ttl=60, redis=r) == {"items": [1, 2]}
    assert await cache.get_or_load("k", loader, ttl=60, redis=r) == {"items": [1, 2]}
    assert len(calls) == 1
    assert await r.exists("k:lock") == 0  # 锁已释放


async def test_none_is_cached_as_null_marker_with_short_ttl(r):
    calls = []

    async def loader():
        calls.append(1)
        return None

    assert await cache.get_or_load("missing", loader, ttl=600, null_ttl=30, redis=r) is None
    assert await cache.get_or_load("missing", loader, ttl=600, null_ttl=30, redis=r) is None
    assert len(calls) == 1  # 第二次命中空值标记，不再打库
    assert await r.get("missing") == cache.NULL_MARKER
    assert 0 < await r.ttl("missing") <= 30


async def test_empty_list_is_a_real_value_not_null(r):
    async def loader():
        return []

    assert await cache.get_or_load("empty", loader, ttl=60, redis=r) == []
    assert await r.get("empty") == "[]"


async def test_ttl_has_jitter_within_bounds(r):
    rng = random.Random(1)
    ttls = set()
    for _ in range(20):
        ttls.add(cache.jittered_ttl(1000, 0.2, rng=rng))
    assert len(ttls) > 5
    assert all(800 <= t <= 1200 for t in ttls)
    assert cache.jittered_ttl(10, 0.0) == 10
    assert cache.jittered_ttl(1, 0.5) >= 1


async def test_concurrent_misses_rebuild_once(r):
    calls = []

    async def slow_loader():
        calls.append(1)
        await asyncio.sleep(0.05)
        return {"v": 1}

    results = await asyncio.gather(
        *[cache.get_or_load("hot", slow_loader, ttl=60, redis=r, wait_interval=0.01, wait_attempts=50)
          for _ in range(10)]
    )
    assert all(x == {"v": 1} for x in results)
    assert len(calls) == 1  # 击穿防护：只有拿到 SET NX 锁的请求回源


async def test_waiter_falls_back_to_loader_when_lock_holder_never_fills(r):
    await r.set("stuck:lock", "someone", ex=30)

    async def loader():
        return {"v": "db"}

    got = await cache.get_or_load("stuck", loader, ttl=60, redis=r, wait_interval=0.001, wait_attempts=3)
    assert got == {"v": "db"}  # 不会因为锁持有者挂掉而一直失败
    assert await r.get("stuck:lock") == "someone"  # 不会删别人的锁


async def test_redis_down_degrades_to_loader():
    class Broken:
        async def get(self, *a, **k):
            raise ConnectionError("down")

        async def set(self, *a, **k):
            raise ConnectionError("down")

    async def loader():
        return {"v": 2}

    assert await cache.get_or_load("k", loader, ttl=60, redis=Broken()) == {"v": 2}


async def test_no_redis_calls_loader(monkeypatch):
    monkeypatch.setattr(cache, "get_redis", lambda: None)

    async def loader():
        return 5

    assert await cache.get_or_load("k", loader, ttl=60) == 5


async def test_invalidate_removes_value_and_marker(r):
    await r.set("a", "1")
    await r.set("b", cache.NULL_MARKER)
    await cache.invalidate("a", "b", redis=r)
    assert await r.exists("a", "b") == 0
    await cache.invalidate(redis=r)  # 无 key 不报错


async def test_loader_exception_releases_lock_and_propagates(r):
    async def boom():
        raise RuntimeError("db down")

    with pytest.raises(RuntimeError):
        await cache.get_or_load("e", boom, ttl=60, redis=r)
    assert await r.exists("e:lock") == 0 and await r.exists("e") == 0
