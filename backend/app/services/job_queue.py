"""V4.1 可靠任务队列：MySQL 是任务状态的唯一事实来源，ARQ/Redis 只负责「把 job_id 送到 worker」。

- 状态机（job_repository 里每次迁移都是带前置状态的 CAS UPDATE）：queued → running → succeeded / failed / dead，
  可重试失败 running → queued（指数退避 + 全抖动，重新投递）。
- 幂等键 idem_key = sha256(user, op, target, content_hash, params)，唯一索引兜底：
  同一章节同一内容同一参数在途或已成功时重复提交直接复用（双击、重复上传、批量重提都不会重复跑 LLM）；
  只有失败 / 死信，或用户显式重新拆题（force）才会把同一行重置回 queued。
- 至少一次投递 + 幂等消费：worker 先 CAS claim（queued → running）再执行，重复消息在 claim 处被挡掉。
- 优先级：high（交卷批改 / 单章交互拆题，ARQ 默认队列）与 low（整书批量拆题，独立 bulk 队列 + 独立 worker 并发池）。
- per-user 并发上限（只限 low）：积压留在 MySQL（next_run_at IS NULL），每个用户最多 cap 个在途，
  完成一个再从积压里补一个（滑动窗口），所以一本 300 章的书不会把 bulk 队列塞满、饿死其他用户。
- 死信：可重试错误达到 max_attempts → dead，同时 LPUSH 到 Redis 列表做运维告警；owner 可 replay。
- 巡检 sweep：running 超时（worker 崩溃 / 超时被取消）按一次失败处理；已投递却长时间没被消费的重新投递；补齐积压窗口。
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any, Optional

import structlog

from app.agent.guardrails import redact_secrets
from app.agent.reliability import backoff_delay
from app.core.config import get_settings
from app.core.exceptions import (
    InvalidUploadError,
    KnowledgeBaseError,
    ResourceNotFoundError,
    ServiceUnavailableError,
)
from app.core.redis_client import get_arq_pool, get_redis
from app.repositories import job_repository as job_repo

logger = structlog.get_logger()

HIGH = "high"
LOW = "low"
OP_EXTRACT = "extract_chapter"
OP_GRADE = "grade_round"
DLQ_KEY = "zx:v4:jobs:dlq"
DLQ_MAX = 1000
ARQ_FUNCTION = "job_run"

# 进程内后台任务（未启用 ARQ 时：本地开发 / 单测）；study_service._background 是同一个集合
_background: set[asyncio.Task] = set()


class NonRetryableJobError(Exception):
    """处理器主动声明「重试也没用」。"""


NON_RETRYABLE: tuple[type[BaseException], ...] = (
    NonRetryableJobError,
    ServiceUnavailableError,  # 未配置模型 / 今日预算用完：重试不会变好
    ResourceNotFoundError,
    KnowledgeBaseError,
    InvalidUploadError,
    ValueError,  # 模型输出解析不出题目等确定性失败
)


def is_retryable(exc: BaseException) -> bool:
    return not isinstance(exc, NON_RETRYABLE)


Handler = Callable[[dict, int], Awaitable[None]]
GiveUp = Callable[[dict, BaseException], Awaitable[None]]
OnRetry = Callable[[dict, int, float], Awaitable[None]]


@dataclass
class _Registration:
    handler: Handler
    on_give_up: GiveUp
    on_retry: Optional[OnRetry] = None


_handlers: dict[str, _Registration] = {}


def register(op: str, handler: Handler, on_give_up: GiveUp, on_retry: Optional[OnRetry] = None) -> None:
    _handlers[op] = _Registration(handler, on_give_up, on_retry)


@dataclass
class SubmitResult:
    job: dict
    created: bool
    reason: str  # created | requeued | in_flight | already_succeeded | raced


def idem_key(user_id: int, op: str, target_id: str, content_hash: str, params: dict[str, Any]) -> str:
    raw = json.dumps([user_id, op, target_id, content_hash, params], ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _new_job_id() -> str:
    return f"job_{uuid.uuid4().hex[:16]}"


def _spawn(coro) -> None:
    task = asyncio.create_task(coro)
    _background.add(task)
    task.add_done_callback(_background.discard)


async def submit(
    *, user_id: int, op: str, target_id: str, content_hash: str, params: dict[str, Any], queue: str,
    set_id: Optional[str] = None, task_id: Optional[str] = None, force: bool = False,
) -> SubmitResult:
    """幂等提交（只落库，不投递）；调用方建好 study_tasks 进度行后再调用 start(result)。"""
    settings = get_settings()
    key = idem_key(user_id, op, target_id, content_hash, params)
    payload = {**params, "content_hash": content_hash}
    dispatched = queue == HIGH
    job_id = _new_job_id()
    for _ in range(2):
        if await job_repo.insert_if_absent(
            job_id=job_id, idem_key=key, user_id=user_id, op=op, queue=queue, set_id=set_id,
            target_id=target_id, task_id=task_id, payload=payload, max_attempts=settings.job_max_attempts,
            dispatched=dispatched,
        ):
            return SubmitResult(await job_repo.get(job_id), True, "created")
        existing = await job_repo.get_by_idem(key)
        if existing is not None:
            break
    else:  # pragma: no cover - 插入与删除交错到两次都失败，几乎不可能
        raise ServiceUnavailableError("任务提交失败，请稍后重试")

    status = existing["status"]
    if status in ("queued", "running"):
        return SubmitResult(existing, False, "in_flight")
    if status == "succeeded" and not force:
        return SubmitResult(existing, False, "already_succeeded")
    if await job_repo.requeue_from(
        existing["job_id"], status, task_id=task_id, payload=payload,
        max_attempts=settings.job_max_attempts, dispatched=dispatched,
    ):
        return SubmitResult(await job_repo.get(existing["job_id"]), True, "requeued")
    return SubmitResult(await job_repo.get(existing["job_id"]) or existing, False, "raced")


async def start(result: SubmitResult) -> None:
    """新建 / 重置的任务：high 直接投递，low 交给积压窗口按 per-user 上限补位。"""
    if not result.created:
        return
    if result.job["queue"] == HIGH:
        await dispatch(result.job)
    else:
        await pump(result.job["user_id"])


async def dispatch(job: dict, defer: float = 0.0) -> None:
    settings = get_settings()
    pool = get_arq_pool()
    if settings.enable_arq_queue and pool is None:
        # V4.3：开启队列时 API 进程绝不在请求链路里跑任务（LLM 调用只在 worker）。
        # 连接池暂不可用 → 任务保持 queued，巡检（job_lost_grace_seconds）会重新投递。
        logger.warning("job_dispatch_no_pool", job_id=job["job_id"])
        return
    if settings.enable_arq_queue and pool is not None:
        queue_name = settings.arq_bulk_queue_name if job["queue"] == LOW else None
        try:
            await pool.enqueue_job(
                ARQ_FUNCTION, job["job_id"], _queue_name=queue_name, _defer_by=defer if defer > 0 else None,
            )
        except Exception as exc:  # Redis 抖动：任务仍是 queued，巡检会重新投递
            logger.warning("job_dispatch_failed", job_id=job["job_id"], error=str(exc))
        return
    _spawn(_run_later(job["job_id"], defer))


async def _run_later(job_id: str, defer: float) -> None:
    if defer > 0:
        await asyncio.sleep(defer)
    await execute(job_id)


async def pump(user_id: int) -> int:
    """补满该用户 bulk 在途窗口；返回本次投递数。"""
    cap = max(1, get_settings().bulk_per_user_concurrency)
    picked = await job_repo.claim_backlog_window(user_id, LOW, cap)
    for job in picked:
        await dispatch(job)
    return len(picked)


def _error_text(exc: BaseException) -> str:
    return redact_secrets(f"{type(exc).__name__}: {exc}")[:500]


async def _push_dlq(job: dict, error: str) -> None:
    redis = get_redis()
    if redis is None:
        return
    entry = {"job_id": job["job_id"], "op": job["op"], "user_id": job["user_id"],
             "target_id": job["target_id"], "error": error}
    try:
        await redis.lpush(DLQ_KEY, json.dumps(entry, ensure_ascii=False))
        await redis.ltrim(DLQ_KEY, 0, DLQ_MAX - 1)
    except Exception as exc:
        logger.warning("job_dlq_push_failed", error=str(exc))


async def _handle_failure(job: dict, attempt: int, exc: BaseException) -> str:
    reg = _handlers.get(job["op"])
    error = _error_text(exc)
    if is_retryable(exc) and attempt < job["max_attempts"]:
        settings = get_settings()
        delay = backoff_delay(attempt, settings.job_backoff_base_seconds, settings.job_backoff_max_seconds)
        if await job_repo.mark_retry(job["job_id"], error, delay):
            logger.info("job_retry_scheduled", job_id=job["job_id"], attempt=attempt, delay=round(delay, 2))
            if reg and reg.on_retry:
                await _safe(reg.on_retry(job, attempt, delay))
            await dispatch(job, defer=delay)
        return "retry"
    status = "dead" if is_retryable(exc) else "failed"
    if await job_repo.mark_terminal(job["job_id"], status, error):
        logger.warning("job_gave_up", job_id=job["job_id"], status=status, attempt=attempt, error=error)
        if status == "dead":
            await _push_dlq(job, error)
        if reg:
            await _safe(reg.on_give_up(job, exc))
    return status


async def _safe(awaitable: Awaitable[Any]) -> None:
    try:
        await awaitable
    except Exception as exc:
        logger.warning("job_hook_failed", error=str(exc))


async def execute(job_id: str) -> str:
    """worker 入口（ARQ 与进程内共用）：claim → 执行 → 迁移状态；返回结果用于日志与测试。"""
    job = await job_repo.get(job_id)
    if job is None or job["status"] != "queued":
        return "skipped"
    if not await job_repo.claim(job_id):
        return "skipped"  # 重复投递 / 别的 worker 已经拿走
    attempt = int(job["attempts"]) + 1
    reg = _handlers.get(job["op"])
    try:
        try:
            if reg is None:
                raise NonRetryableJobError(f"未知任务类型：{job['op']}")
            await reg.handler(job, attempt)
        except Exception as exc:
            return await _handle_failure(job, attempt, exc)
        await job_repo.mark_succeeded(job_id)
        return "succeeded"
    finally:
        if job["queue"] == LOW:
            await _safe(pump(job["user_id"]))


async def replay(user_id: int, job_id: str, *, task_id: Optional[str] = None) -> SubmitResult:
    """owner 手动重放死信 / 失败任务（attempts 清零；业务对象的恢复由调用方先做）。"""
    job = await job_repo.get(job_id, user_id)
    if job is None:
        raise ResourceNotFoundError("任务不存在")
    if job["status"] not in ("dead", "failed"):
        raise KnowledgeBaseError("只有失败或进入死信的任务可以重放")
    ok = await job_repo.requeue_from(job_id, job["status"], task_id=task_id,
                                     dispatched=job["queue"] == HIGH)
    if not ok:
        raise KnowledgeBaseError("任务状态已变化，请刷新后再试")
    return SubmitResult(await job_repo.get(job_id), True, "requeued")


async def sweep() -> dict[str, int]:
    """巡检（worker cron 每 5 分钟）：回收卡死的 running、重投丢失的 queued、补齐积压窗口。"""
    settings = get_settings()
    stats = {"stuck": 0, "redispatched": 0, "pumped": 0}
    for job in await job_repo.list_stuck_running(settings.job_stale_seconds):
        stats["stuck"] += 1
        await _handle_failure(job, int(job["attempts"]), TimeoutError("任务执行超时或 worker 中断"))
        if job["queue"] == LOW:
            await _safe(pump(job["user_id"]))
    for job in await job_repo.list_lost_queued(settings.job_lost_grace_seconds):
        stats["redispatched"] += 1
        await job_repo.touch_queued(job["job_id"])
        await dispatch(job)
    for user_id in await job_repo.users_with_backlog(LOW):
        stats["pumped"] += await pump(user_id)
    if any(stats.values()):
        logger.warning("job_sweep", **stats)
    return stats
