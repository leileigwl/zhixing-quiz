"""V4.1 任务队列纯逻辑单测（不连库）：错误分类、幂等键、队列路由、失败迁移（重试 / 失败 / 死信）。"""

from unittest.mock import AsyncMock

import fakeredis.aioredis
import pytest

from app.agent.reliability import LLMCallError
from app.core.config import get_settings
from app.core.exceptions import KnowledgeBaseError, ServiceUnavailableError
from app.services import job_queue


def test_retryable_classification():
    assert job_queue.is_retryable(LLMCallError("503", retryable=True))
    assert job_queue.is_retryable(TimeoutError())
    assert job_queue.is_retryable(ConnectionError())
    assert not job_queue.is_retryable(ServiceUnavailableError("未配置模型"))
    assert not job_queue.is_retryable(KnowledgeBaseError("x"))
    assert not job_queue.is_retryable(ValueError("模型没出题"))
    assert not job_queue.is_retryable(job_queue.NonRetryableJobError("x"))


def test_idem_key_is_stable_and_param_sensitive():
    a = job_queue.idem_key(1, "extract_chapter", "ch1", "h", {"mode": "auto", "granularity": "fine"})
    b = job_queue.idem_key(1, "extract_chapter", "ch1", "h", {"granularity": "fine", "mode": "auto"})
    assert a == b and len(a) == 64
    assert a != job_queue.idem_key(2, "extract_chapter", "ch1", "h", {"mode": "auto", "granularity": "fine"})
    assert a != job_queue.idem_key(1, "extract_chapter", "ch1", "h2", {"mode": "auto", "granularity": "fine"})
    assert a != job_queue.idem_key(1, "extract_chapter", "ch1", "h", {"mode": "auto", "granularity": "coarse"})


@pytest.fixture
def arq_on(monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings, "enable_arq_queue", True)
    pool = AsyncMock()
    monkeypatch.setattr(job_queue, "get_arq_pool", lambda: pool)
    return pool


async def test_dispatch_routes_by_priority(arq_on):
    await job_queue.dispatch({"job_id": "j1", "queue": "high"})
    await job_queue.dispatch({"job_id": "j2", "queue": "low"}, defer=3.5)
    first, second = arq_on.enqueue_job.await_args_list
    assert first.args == ("job_run", "j1") and first.kwargs["_queue_name"] is None
    assert first.kwargs["_defer_by"] is None
    assert second.kwargs["_queue_name"] == get_settings().arq_bulk_queue_name
    assert second.kwargs["_defer_by"] == 3.5


async def test_dispatch_swallows_redis_errors(arq_on):
    arq_on.enqueue_job.side_effect = ConnectionError("redis down")
    await job_queue.dispatch({"job_id": "j1", "queue": "high"})  # 不抛：巡检会重投


JOB = {"job_id": "j", "op": "unit_op", "user_id": 1, "target_id": "t", "task_id": "task", "queue": "high",
       "attempts": 0, "max_attempts": 3, "payload": {}, "status": "queued"}


@pytest.fixture
def repo(monkeypatch):
    fake = AsyncMock()
    fake.get.return_value = dict(JOB)
    fake.claim.return_value = True
    fake.mark_retry.return_value = True
    fake.mark_terminal.return_value = True
    monkeypatch.setattr(job_queue, "job_repo", fake)
    dispatched = []

    async def fake_dispatch(job, defer=0.0):
        dispatched.append(defer)

    monkeypatch.setattr(job_queue, "dispatch", fake_dispatch)
    fake.dispatched = dispatched
    return fake


def _register(handler):
    give_up, retry = AsyncMock(), AsyncMock()
    job_queue.register("unit_op", handler, give_up, retry)
    return give_up, retry


async def test_execute_success(repo):
    handler = AsyncMock()
    give_up, _ = _register(handler)
    assert await job_queue.execute("j") == "succeeded"
    handler.assert_awaited_once()
    assert handler.await_args.args[1] == 1  # attempt 序号
    repo.mark_succeeded.assert_awaited_once_with("j")
    give_up.assert_not_awaited()


async def test_execute_skips_non_queued_and_lost_claim(repo):
    _register(AsyncMock())
    repo.get.return_value = {**JOB, "status": "running"}
    assert await job_queue.execute("j") == "skipped"
    repo.get.return_value = dict(JOB)
    repo.claim.return_value = False
    assert await job_queue.execute("j") == "skipped"


async def test_retryable_failure_schedules_backoff(repo, monkeypatch):
    monkeypatch.setattr(get_settings(), "job_backoff_base_seconds", 2.0)
    give_up, retry = _register(AsyncMock(side_effect=LLMCallError("503", retryable=True)))
    assert await job_queue.execute("j") == "retry"
    delay = repo.mark_retry.await_args.args[2]
    assert 0 <= delay <= 2.0 and repo.dispatched == [delay]  # 全抖动：[0, base*2^(n-1)]
    retry.assert_awaited_once()
    give_up.assert_not_awaited()


async def test_exhausted_retryable_goes_dead_with_dlq(repo, monkeypatch):
    r = fakeredis.aioredis.FakeRedis(decode_responses=True)
    monkeypatch.setattr(job_queue, "get_redis", lambda: r)
    repo.get.return_value = {**JOB, "attempts": 2}
    give_up, _ = _register(AsyncMock(side_effect=TimeoutError("slow sk-abcdefghijklmnopqrstuv")))
    assert await job_queue.execute("j") == "dead"
    status, error = repo.mark_terminal.await_args.args[1:]
    assert status == "dead" and "TimeoutError" in error and "sk-abcdef" not in error  # 错误信息脱敏
    give_up.assert_awaited_once()
    assert await r.llen(job_queue.DLQ_KEY) == 1


async def test_non_retryable_goes_failed_immediately(repo):
    give_up, retry = _register(AsyncMock(side_effect=ServiceUnavailableError("未配置模型")))
    assert await job_queue.execute("j") == "failed"
    assert repo.mark_terminal.await_args.args[1] == "failed"
    repo.mark_retry.assert_not_awaited()
    retry.assert_not_awaited()


async def test_unknown_op_fails(repo):
    repo.get.return_value = {**JOB, "op": "nope"}
    assert await job_queue.execute("j") == "failed"


async def test_low_queue_execution_pumps_next(repo, monkeypatch):
    repo.get.return_value = {**JOB, "queue": "low"}
    repo.claim_backlog_window.return_value = [{"job_id": "next", "queue": "low"}]
    _register(AsyncMock())
    assert await job_queue.execute("j") == "succeeded"
    repo.claim_backlog_window.assert_awaited_once_with(1, "low", get_settings().bulk_per_user_concurrency)
    assert repo.dispatched == [0.0]
