"""重试 → 熔断 → 降级 + 舱壁（参考 agentkit/reliability.py，熔断状态可放 Redis 供多个 worker 共享）。"""

from __future__ import annotations

import asyncio
import random
import time
from collections.abc import Awaitable, Callable, Sequence
from typing import Any, Protocol, TypeVar

import structlog

logger = structlog.get_logger()
T = TypeVar("T")


class StudyLLM(Protocol):
    async def complete(self, system: str, user: str) -> str: ...


class LLMCallError(Exception):
    """模型调用失败；retryable 表示 429/5xx/超时这类「下游不健康」错误。"""

    def __init__(self, message: str, *, retryable: bool = False, retry_after: float | None = None):
        super().__init__(message)
        self.retryable = retryable
        self.retry_after = retry_after


def is_retryable(e: BaseException) -> bool:
    if isinstance(e, LLMCallError):
        return e.retryable
    if isinstance(e, (TimeoutError, asyncio.TimeoutError, ConnectionError)):
        return True
    status = getattr(e, "status_code", None) or getattr(getattr(e, "response", None), "status_code", None)
    if isinstance(status, int):
        return status == 429 or status >= 500
    name = type(e).__name__
    return name in {"APITimeoutError", "APIConnectionError", "RateLimitError", "InternalServerError",
                    "ConnectTimeout", "ReadTimeout", "ConnectError"}


def backoff_delay(attempt: int, base: float = 0.5, cap: float = 8.0, rng: random.Random | None = None) -> float:
    """全抖动指数退避：[0, min(cap, base*2^(n-1))] 内随机，避免惊群。"""
    upper = min(cap, base * (2 ** (attempt - 1)))
    return (rng or random).uniform(0, upper)


async def retry_call(
    fn: Callable[[], Awaitable[T]],
    *,
    max_attempts: int = 3,
    base_delay: float = 0.5,
    max_delay: float = 8.0,
    retry_if: Callable[[BaseException], bool] = is_retryable,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
) -> T:
    for attempt in range(1, max_attempts + 1):
        try:
            return await fn()
        except Exception as e:
            if attempt == max_attempts or not retry_if(e):
                raise
            delay = backoff_delay(attempt, base_delay, max_delay)
            hint = getattr(e, "retry_after", None)
            if hint is not None:
                delay = max(delay, min(float(hint), max_delay * 4))
            logger.info("llm_retry", attempt=attempt, delay=round(delay, 2), error=type(e).__name__)
            await sleep(delay)
    raise AssertionError("unreachable")


class CircuitOpenError(LLMCallError):
    def __init__(self, name: str):
        super().__init__(f"模型 [{name}] 暂时不可用（熔断中），已快速失败", retryable=False)


class CircuitBreaker:
    """进程内三态熔断：closed → (连续失败 N 次) open → (等待) half_open → 试探成功 closed。"""

    def __init__(self, name: str = "llm", failure_threshold: int = 5, reset_timeout: float = 30.0,
                 clock: Callable[[], float] = time.monotonic,
                 record_if: Callable[[BaseException], bool] | None = None):
        self.name = name
        self.failure_threshold = failure_threshold
        self.reset_timeout = reset_timeout
        self.clock = clock
        self.record_if = record_if
        self.failures = 0
        self.opened_at: float | None = None
        self._probing = False

    async def current_state(self) -> str:
        if self.opened_at is None:
            return "closed"
        return "half_open" if self.clock() - self.opened_at >= self.reset_timeout else "open"

    async def _on_failure(self, probe: bool) -> None:
        self.failures += 1
        if probe or self.failures >= self.failure_threshold:
            self.opened_at = self.clock()

    async def _on_success(self) -> None:
        self.failures = 0
        self.opened_at = None

    async def _try_probe(self) -> bool:
        if self._probing:
            return False
        self._probing = True
        return True

    async def _end_probe(self) -> None:
        self._probing = False

    async def call(self, fn: Callable[[], Awaitable[T]]) -> T:
        state = await self.current_state()
        if state == "open":
            raise CircuitOpenError(self.name)
        probe = state == "half_open"
        if probe and not await self._try_probe():
            raise CircuitOpenError(self.name)
        try:
            result = await fn()
        except Exception as e:
            if self.record_if is None or self.record_if(e):
                await self._on_failure(probe)
            raise
        finally:
            if probe:
                await self._end_probe()
        await self._on_success()
        return result


class RedisCircuitBreaker(CircuitBreaker):
    """熔断状态放 Redis：api 与多个 ARQ worker 共享同一个模型的健康判断。

    键：zx:cb:{name}:failures（计数，TTL=reset_timeout*4）、zx:cb:{name}:opened_at、zx:cb:{name}:probe（SET NX 试探锁）。
    Redis 异常时退化为放行（不能因为 Redis 抖动把所有批改都挡掉）。
    """

    def __init__(self, redis: Any, name: str, **kwargs):
        kwargs.setdefault("clock", time.time)
        super().__init__(name, **kwargs)
        self.redis = redis
        self._k = f"zx:cb:{name}"

    async def current_state(self) -> str:
        try:
            raw = await self.redis.get(f"{self._k}:opened_at")
        except Exception:
            return "closed"
        if raw is None:
            return "closed"
        opened = float(raw)
        return "half_open" if self.clock() - opened >= self.reset_timeout else "open"

    async def _on_failure(self, probe: bool) -> None:
        try:
            ttl = int(self.reset_timeout * 4) or 60
            n = await self.redis.incr(f"{self._k}:failures")
            await self.redis.expire(f"{self._k}:failures", ttl)
            if probe or int(n) >= self.failure_threshold:
                await self.redis.set(f"{self._k}:opened_at", str(self.clock()), ex=ttl)
                logger.warning("llm_circuit_open", name=self.name, failures=int(n))
        except Exception as exc:
            logger.warning("redis_breaker_unavailable", error=str(exc))

    async def _on_success(self) -> None:
        try:
            await self.redis.delete(f"{self._k}:failures", f"{self._k}:opened_at")
        except Exception:
            pass

    async def _try_probe(self) -> bool:
        try:
            return bool(await self.redis.set(f"{self._k}:probe", "1", nx=True, ex=max(5, int(self.reset_timeout))))
        except Exception:
            return True

    async def _end_probe(self) -> None:
        try:
            await self.redis.delete(f"{self._k}:probe")
        except Exception:
            pass


class ResilientStudyLLM:
    """对外仍是一个 StudyLLM：每个模型 重试→熔断，主模型不可用时依次降级到备用模型；舱壁限制在途请求。"""

    def __init__(
        self,
        primary: StudyLLM,
        fallbacks: Sequence[StudyLLM] = (),
        *,
        max_attempts: int = 3,
        base_delay: float = 0.5,
        max_concurrency: int | None = None,
        breaker_factory: Callable[[int], CircuitBreaker] | None = None,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        names: Sequence[str] | None = None,
    ):
        self.primary = primary
        self.models = [primary, *fallbacks]
        self.names = list(names) if names else [f"llm-{i}" for i in range(len(self.models))]
        self.max_attempts = max_attempts
        self.base_delay = base_delay
        self.sleep = sleep
        factory = breaker_factory or (lambda i: CircuitBreaker(f"llm-{i}", record_if=is_retryable))
        self.breakers = [factory(i) for i in range(len(self.models))]
        self._sem = asyncio.Semaphore(max_concurrency) if max_concurrency else None

    async def _call_one(self, idx: int, system: str, user: str) -> str:
        model, breaker = self.models[idx], self.breakers[idx]
        return await breaker.call(
            lambda: retry_call(
                lambda: model.complete(system, user),
                max_attempts=self.max_attempts, base_delay=self.base_delay, sleep=self.sleep,
            )
        )

    async def complete(self, system: str, user: str) -> str:
        if self._sem is None:
            return await self._complete(system, user)
        async with self._sem:
            return await self._complete(system, user)

    async def _complete(self, system: str, user: str) -> str:
        last: Exception | None = None
        for idx in range(len(self.models)):
            name = self.names[idx] if idx < len(self.names) else f"llm-{idx}"
            started = time.monotonic()
            try:
                result = await self._call_one(idx, system, user)
                if idx > 0:
                    logger.warning("llm_fallback_used", index=idx, model=name)
                logger.info("llm_served", model=name, index=idx, ms=int((time.monotonic() - started) * 1000))
                return result
            except Exception as e:
                last = e
                # 跨厂商降级：可重试错误 / 熔断打开 → 换下一家；主厂商明确的 HTTP 失败（key 失效 401、
                # 模型下线 404 等，LLMCallError retryable=False）同样换下一家；其余（编程错误）直接抛
                has_next = idx + 1 < len(self.models)
                if not (is_retryable(e) or isinstance(e, CircuitOpenError) or (has_next and isinstance(e, LLMCallError))):
                    raise
                if has_next:
                    logger.warning("llm_provider_failed", model=name, index=idx, error=type(e).__name__)
        assert last is not None
        raise last
