"""V4.1 ARQ 真队列集成测试：真实 Redis + 真实 MySQL，验证两条队列的投递、消费与状态机落库。

需要同时设置 ZQ_IT_MYSQL_HOST 与 ZQ_IT_REDIS_URL（CI 的 backend job 提供 MySQL 8 与 Redis 7 服务），否则跳过。
"""

from __future__ import annotations

import os
import uuid

import pytest
from arq.connections import RedisSettings
from arq.worker import Worker

from app.core import redis_client
from app.core.config import get_settings
from app.llm import study_llm
from app.workers import arq_worker
from tests.test_v4_study_flow_mysql import _client, _headers
from tests.test_v41_bigfile_queue_mysql import BookLLM, _book, _fetch, _import

pytestmark = pytest.mark.skipif(
    not (os.getenv("ZQ_IT_MYSQL_HOST") and os.getenv("ZQ_IT_REDIS_URL")),
    reason="未配置 ZQ_IT_MYSQL_HOST / ZQ_IT_REDIS_URL，跳过 ARQ 真队列集成测试",
)


@pytest.fixture
async def arq_env(monkeypatch):
    settings = get_settings()
    suffix = uuid.uuid4().hex[:8]
    monkeypatch.setattr(settings, "redis_url", os.environ["ZQ_IT_REDIS_URL"])
    monkeypatch.setattr(settings, "enable_arq_queue", True)
    monkeypatch.setattr(settings, "arq_bulk_queue_name", f"arq:it:bulk:{suffix}")
    monkeypatch.setattr(settings, "bulk_per_user_concurrency", 1)
    monkeypatch.setattr(settings, "job_backoff_base_seconds", 0.0)
    await redis_client.close_redis_and_arq()
    pool = await redis_client.init_arq_pool()
    assert pool is not None
    high_queue = f"arq:it:high:{suffix}"
    monkeypatch.setattr(pool, "default_queue_name", high_queue)
    yield settings, pool, high_queue
    await pool.delete(high_queue, settings.arq_bulk_queue_name)
    await redis_client.close_redis_and_arq()


async def _run_burst(worker: Worker) -> None:
    try:
        await worker.main()
    finally:
        await worker.close()


async def test_two_queues_deliver_and_persist_state(mysql_pool, arq_env):
    settings, pool, high_queue = arq_env
    llm = BookLLM(fail_times=1)  # 第一次调用失败 → 走退避重投
    study_llm.set_study_llm_override(llm)
    async with await _client() as c:
        data = await _import(c, _book(chapters=3, sentences=2), extract="none")
        set_id = data["set_id"]
        r = await c.post(f"/api/v1/study/sets/{set_id}/extract", headers=_headers(), json={"first_n": 2})
        assert len(r.json()["data"]["queued"]) == 2
        # per-user 窗口=1：bulk 队列里只有 1 条消息，另 1 个任务留在 MySQL 积压
        assert await pool.zcard(settings.arq_bulk_queue_name) == 1
        assert await pool.zcard(high_queue) == 0

        third = data["chapters"][2]["chapter_id"]
        r = await c.post(f"/api/v1/study/chapters/{third}/extract", headers=_headers(), json={})
        assert r.status_code == 200
        assert await pool.zcard(high_queue) == 1  # 交互拆题走高优先级队列

        high = Worker(functions=[arq_worker.job_run], queue_name=high_queue,
                      redis_settings=RedisSettings.from_dsn(settings.redis_url),
                      burst=True, handle_signals=False, poll_delay=0.05, keep_result=0)
        await _run_burst(high)
        bulk = arq_worker.build_bulk_worker(burst=True)
        bulk.poll_delay_s = 0.05
        await _run_burst(bulk)

        prog = (await c.get(f"/api/v1/study/sets/{set_id}/progress", headers=_headers())).json()["data"]
        assert (prog["done"], prog["failed"]) == (3, 0), (prog, await _fetch(mysql_pool, "SELECT queue, status, attempts, last_error FROM study_jobs"))
    rows = await _fetch(mysql_pool, "SELECT queue, status FROM study_jobs ORDER BY id")
    assert sorted(rows) == [("high", "succeeded"), ("low", "succeeded"), ("low", "succeeded")]
    attempts = await _fetch(mysql_pool, "SELECT SUM(attempts) FROM study_jobs")
    assert int(attempts[0][0]) == 4  # 3 个任务 + 1 次退避重试


async def test_embedded_bulk_worker_lifecycle(arq_env, monkeypatch):
    """主 worker 启动时在同进程起 bulk 消费者，退出时能干净关闭。"""
    settings, _, _ = arq_env

    async def noop(*_a, **_k):
        return None

    monkeypatch.setattr(arq_worker, "_init_resources", noop)
    monkeypatch.setattr(arq_worker, "close_redis_and_arq", noop)
    monkeypatch.setattr(arq_worker, "close_mysql_pool", noop)
    monkeypatch.setattr(settings, "arq_embedded_bulk_worker", True)
    ctx: dict = {}
    await arq_worker.startup(ctx)
    bulk, task = ctx["bulk_worker"], ctx["bulk_task"]
    assert bulk.queue_name == settings.arq_bulk_queue_name and not task.done()
    await arq_worker.shutdown(ctx)
    assert task.done() and "bulk_worker" not in ctx

    monkeypatch.setattr(settings, "arq_embedded_bulk_worker", False)
    ctx = {}
    await arq_worker.startup(ctx)
    assert "bulk_worker" not in ctx
    await arq_worker.shutdown(ctx)
