"""V4.1 契约测试（真实 MySQL/MariaDB + ASGI HTTP + Fake LLM）：整书切分 / 章节树缓存 / 批量扇出与进度 /
任务状态机（重试、死信、replay、幂等消费、per-user 窗口、巡检）/ 重复上传复用 / keyset 分页 / 索引。

需要 ZQ_IT_MYSQL_HOST，否则整体跳过（与 test_v4_study_flow_mysql 相同）。
"""

from __future__ import annotations

import asyncio
import json
import os
import re

import fakeredis.aioredis
import pytest

from app.agent.reliability import LLMCallError
from app.core import cache
from app.core import db as core_db
from app.core.config import get_settings
from app.llm import study_llm
from app.repositories import job_repository
from app.services import job_queue, study_service
from tests.test_v4_study_flow_mysql import _client, _drain, _headers

pytestmark = pytest.mark.skipif(
    not os.getenv("ZQ_IT_MYSQL_HOST"), reason="未配置 ZQ_IT_MYSQL_HOST，跳过真实数据库集成测试"
)

SENT = "进程是资源分配的基本单位，操作系统通过进程控制块管理它。"


def _book(chapters: int = 5, sentences: int = 6) -> str:
    parts = []
    for i in range(1, chapters + 1):
        parts.append(f"# 第{i}章 主题{i}\n\n## {i}.1 概念\n\n" + SENT * sentences + f"\n\n## {i}.2 原理\n\n" + SENT * sentences)
    return "\n\n".join(parts)


class BookLLM:
    """按输入内容出题；记录调用次数与最大并发。"""

    def __init__(self, fail_times: int = 0, exc: Exception | None = None):
        self.calls = 0
        self.fail_times = fail_times
        self.exc = exc or LLMCallError("upstream 503", retryable=True)
        self.inflight = 0
        self.max_inflight = 0

    async def complete(self, system: str, user: str) -> str:
        self.calls += 1
        self.inflight += 1
        self.max_inflight = max(self.max_inflight, self.inflight)
        try:
            await asyncio.sleep(0.01)
            if self.fail_times > 0:
                self.fail_times -= 1
                raise self.exc
            if "questions" in system:
                topic = re.findall(r"## (\d+\.\d) ", user)
                stem = f"讲讲 {topic[0] if topic else '本块'} 第{self.calls}问"
                return json.dumps({"questions": [{
                    "stem": stem, "standard_answer": "进程是资源分配的基本单位",
                    "source_anchor": "进程是资源分配的基本单位", "rubrics": [{"text": "资源分配"}],
                }]}, ensure_ascii=False)
            return '{"checks": [{"rubric_id": "r1", "status": "full"}]}'
        finally:
            self.inflight -= 1


@pytest.fixture
def fast_jobs(monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "job_backoff_base_seconds", 0.0)
    monkeypatch.setattr(s, "job_max_attempts", 3)
    monkeypatch.setattr(s, "bulk_per_user_concurrency", 2)
    return s


@pytest.fixture
def fake_redis(monkeypatch):
    r = fakeredis.aioredis.FakeRedis(decode_responses=True)
    monkeypatch.setattr(cache, "get_redis", lambda: r)
    monkeypatch.setattr(job_queue, "get_redis", lambda: r)
    monkeypatch.setattr(study_service, "get_redis", lambda: r)
    return r


async def _import(c, text: str, extract: str = "none", name: str = "book.md", user: int = 1):
    r = await c.post("/api/v1/study/sets/import", headers=_headers(user),
                     files={"material": (name, text.encode(), "text/markdown")}, data={"extract": extract})
    assert r.status_code == 200, r.text
    return r.json()["data"]


async def _fetch(pool, sql: str, args: tuple = ()):
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(sql, args)
            return await cur.fetchall()


# ---------------------------------------------------------------- A. 整书切分 + 章节树缓存


async def test_book_import_persists_chunks_and_tree_is_cached(mysql_pool, fake_redis, monkeypatch):
    monkeypatch.setattr(get_settings(), "study_chunk_max_tokens", 120)
    monkeypatch.setattr(get_settings(), "study_chunk_overlap_tokens", 30)
    async with await _client() as c:
        data = await _import(c, _book(chapters=4, sentences=6))
        assert data["source_mode"] == "book_mixed" and data["reused"] is False
        assert len(data["chapters"]) == 4 and all(ch["chunk_count"] >= 2 for ch in data["chapters"])
        assert data["task_ids"] == []  # extract=none：只切分，不调 LLM

        rows = await _fetch(mysql_pool, "SELECT chapter_id, seq, start_offset, end_offset, token_estimate "
                                        "FROM study_chapter_chunks ORDER BY chapter_id, seq")
        assert all(r[4] <= 120 for r in rows)
        # 偏移量切回正文：每块都以句号结尾（不切半句）
        ch = (await c.get(f"/api/v1/study/chapters/{data['chapters'][0]['chapter_id']}", headers=_headers())).json()["data"]
        first = [r for r in rows if r[0] == data["chapters"][0]["chapter_id"]]
        for _, _, s, e, _ in first:
            assert ch["handout_markdown"][s:e].rstrip().endswith("。")

        tree = (await c.get(f"/api/v1/study/sets/{data['set_id']}/tree", headers=_headers())).json()["data"]
        assert [x["title"] for x in tree["chapters"]] == [f"第{i}章 主题{i}" for i in range(1, 5)]
        assert [s["title"] for s in tree["chapters"][0]["sections"]] == ["1.1 概念", "1.2 原理"]
        assert tree["chapters"][0]["chunk_count"] == len(first)
        key = study_service.tree_cache_key(1, data["set_id"])
        assert await fake_redis.get(key)

        # 命中缓存：不再查库
        calls = []
        orig = study_service.repo.list_chapter_states

        async def spy(*a, **k):
            calls.append(1)
            return await orig(*a, **k)

        monkeypatch.setattr(study_service.repo, "list_chapter_states", spy)
        again = (await c.get(f"/api/v1/study/sets/{data['set_id']}/tree", headers=_headers())).json()["data"]
        assert again == tree and calls == []

        # 越权 / 不存在：404，且缓存的是空值标记（穿透防护）
        r = await c.get(f"/api/v1/study/sets/{data['set_id']}/tree", headers=_headers(2))
        assert r.status_code == 404
        assert await fake_redis.get(study_service.tree_cache_key(2, data["set_id"])) == cache.NULL_MARKER

        # 删除学习集：树缓存失效
        await c.delete(f"/api/v1/study/sets/{data['set_id']}", headers=_headers())
        assert await fake_redis.get(key) is None
        assert (await c.get(f"/api/v1/study/sets/{data['set_id']}/tree", headers=_headers())).status_code == 404


async def test_tree_backfills_chunks_for_legacy_chapters(mysql_pool, fake_redis):
    async with await _client() as c:
        sets = (await c.get("/api/v1/study/sets", headers=_headers())).json()["data"]["items"]  # 预置指南（无分块）
        starter = sets[0]["set_id"]
        assert (await _fetch(mysql_pool, "SELECT COUNT(*) FROM study_chapter_chunks"))[0][0] == 0
        tree = (await c.get(f"/api/v1/study/sets/{starter}/tree", headers=_headers())).json()["data"]
        assert tree["chapter_count"] == 3 and all(ch["chunk_count"] >= 1 for ch in tree["chapters"])
        assert (await _fetch(mysql_pool, "SELECT COUNT(*) FROM study_chapter_chunks"))[0][0] >= 3


# ---------------------------------------------------------------- A + C. 按需扇出、进度、per-user 窗口、重复上传复用


async def test_bulk_fanout_progress_window_and_reupload_reuse(mysql_pool, fast_jobs, monkeypatch):
    monkeypatch.setattr(get_settings(), "study_chunk_max_tokens", 150)
    monkeypatch.setattr(fast_jobs, "bulk_per_user_concurrency", 1)
    llm = BookLLM()
    study_llm.set_study_llm_override(llm)
    text = _book(chapters=5, sentences=6)
    async with await _client() as c:
        data = await _import(c, text, extract="none")
        set_id = data["set_id"]
        r = await c.post(f"/api/v1/study/sets/{set_id}/extract", headers=_headers(), json={"first_n": 3})
        body = r.json()["data"]
        assert len(body["queued"]) == 3 and body["skipped"] == []

        # per-user 窗口=1：投递前只有 1 个任务离开积压
        rows = await _fetch(mysql_pool, "SELECT queue, next_run_at IS NULL FROM study_jobs ORDER BY id")
        assert [q for q, _ in rows] == ["low"] * 3
        assert sum(1 for _, backlog in rows if not backlog) == 1

        prog = (await c.get(f"/api/v1/study/sets/{set_id}/progress", headers=_headers())).json()["data"]
        assert prog["total"] == 5 and prog["queued"] + prog["running"] == 3 and prog["not_started"] == 2

        await _drain()
        assert llm.max_inflight == 1  # 同一用户同一时刻只有 1 个 bulk 任务在调模型
        prog = (await c.get(f"/api/v1/study/sets/{set_id}/progress", headers=_headers())).json()["data"]
        assert (prog["done"], prog["failed"], prog["not_started"]) == (3, 0, 2)
        assert all(ch["job_status"] == "succeeded" for ch in prog["chapters"][:3])
        # 分块拆题：每章 >1 块 → 每章多次调用，题目按块合并
        assert llm.calls > 3
        preview = (await c.get(f"/api/v1/study/chapters/{data['chapters'][0]['chapter_id']}/preview",
                               headers=_headers())).json()["data"]
        assert len(preview["questions"]) >= 2

        # 已解析章节不会被重复扇出
        again = (await c.post(f"/api/v1/study/sets/{set_id}/extract", headers=_headers(),
                              json={"chapter_ids": [data["chapters"][0]["chapter_id"], "nope"]})).json()["data"]
        assert again["queued"] == []
        assert {s["reason"] for s in again["skipped"]} == {"preview", "not_found"}

        # 同一文件重新上传：复用同一学习集，不新建、不调 LLM
        calls_before = llm.calls
        dup = await _import(c, text, extract="first")
        assert dup["reused"] is True and dup["set_id"] == set_id and dup["task_ids"] == []
        await _drain()
        assert llm.calls == calls_before
        assert (await _fetch(mysql_pool, "SELECT COUNT(*) FROM learning_sets WHERE user_id = 1 AND is_starter = 0"))[0][0] == 1

        # 复用时 extract=all 只补跑从未解析的章节
        dup_all = await _import(c, text, extract="all")
        assert len(dup_all["task_ids"]) == 2
        await _drain()
        prog = (await c.get(f"/api/v1/study/sets/{set_id}/progress", headers=_headers())).json()["data"]
        assert prog["done"] == 5


# ---------------------------------------------------------------- C. 重试 / 死信 / replay


async def test_retry_then_succeed(mysql_pool, fast_jobs):
    llm = BookLLM(fail_times=1)
    study_llm.set_study_llm_override(llm)
    async with await _client() as c:
        data = await _import(c, "看懂不等于讲得出。输出才能加固提取。".encode().decode(), name="a.txt")
        ch = data["chapters"][0]["chapter_id"]
        r = await c.post(f"/api/v1/study/chapters/{ch}/extract", headers=_headers(), json={})
        task_id = r.json()["data"]["task_id"]
        await _drain()
        job = (await _fetch(mysql_pool, "SELECT status, attempts, queue, last_error FROM study_jobs"))[0]
        assert job[:3] == ("succeeded", 2, "high") and job[3] is None
        task = (await c.get(f"/api/v1/study/tasks/{task_id}", headers=_headers())).json()["data"]
        assert task["status"] == "completed"


async def test_exhausted_retries_go_dead_letter_then_replay(mysql_pool, fast_jobs, fake_redis):
    llm = BookLLM(fail_times=99)
    study_llm.set_study_llm_override(llm)
    async with await _client() as c:
        data = await _import(c, "看懂不等于讲得出。输出才能加固提取。", name="b.txt")
        ch = data["chapters"][0]["chapter_id"]
        await c.post(f"/api/v1/study/chapters/{ch}/extract", headers=_headers(), json={})
        await _drain()
        assert llm.calls == 3  # max_attempts=3（模型层自带的重试已被 FakeLLM 绕过）
        dead = (await c.get("/api/v1/study/jobs?status=dead", headers=_headers())).json()["data"]["items"]
        assert len(dead) == 1 and dead[0]["attempts"] == 3 and "LLMCallError" in dead[0]["last_error"]
        assert await fake_redis.llen(job_queue.DLQ_KEY) == 1
        preview = (await c.get(f"/api/v1/study/chapters/{ch}/preview", headers=_headers())).json()["data"]
        assert preview["extract_status"] == "failed" and preview["extract_error"] == "解析失败，请稍后重试"

        # 别人不能重放
        assert (await c.post(f"/api/v1/study/jobs/{dead[0]['job_id']}/replay", headers=_headers(2))).status_code == 404
        llm.fail_times = 0
        r = await c.post(f"/api/v1/study/jobs/{dead[0]['job_id']}/replay", headers=_headers())
        assert r.status_code == 200, r.text
        new_task = r.json()["data"]["task_id"]
        await _drain()
        job = (await _fetch(mysql_pool, "SELECT status, attempts FROM study_jobs"))[0]
        assert job == ("succeeded", 1)
        assert (await c.get(f"/api/v1/study/tasks/{new_task}", headers=_headers())).json()["data"]["status"] == "completed"
        # 已成功的任务不能再 replay
        assert (await c.post(f"/api/v1/study/jobs/{dead[0]['job_id']}/replay", headers=_headers())).status_code == 400


async def test_non_retryable_failure_is_failed_not_dead(mysql_pool, fast_jobs):
    async with await _client() as c:  # 未配置模型：重试无意义
        data = await _import(c, "看懂不等于讲得出。", name="c.txt", extract="first")
        await _drain()
        rows = await _fetch(mysql_pool, "SELECT status, attempts FROM study_jobs")
        assert rows == (("failed", 1),)
        prog = (await c.get(f"/api/v1/study/sets/{data['set_id']}/progress", headers=_headers())).json()["data"]
        assert prog["failed"] == 1 and "LLM_API_KEY" in prog["chapters"][0]["error"]


# ---------------------------------------------------------------- C. 幂等：重复提交 / 重复投递


async def test_idempotent_submit_and_duplicate_delivery(mysql_pool, fast_jobs):
    llm = BookLLM()
    study_llm.set_study_llm_override(llm)
    async with await _client() as c:
        data = await _import(c, "看懂不等于讲得出。输出才能加固提取。", name="d.txt")
    ch = data["chapters"][0]["chapter_id"]
    kwargs = dict(user_id=1, op=job_queue.OP_EXTRACT, target_id=ch, content_hash="h1",
                  params={"mode": "auto", "granularity": "medium", "requirements": ""}, queue=job_queue.HIGH,
                  set_id=data["set_id"], task_id=None)
    first = await job_queue.submit(**kwargs)
    second = await job_queue.submit(**kwargs)
    assert first.created and not second.created and second.reason == "in_flight"
    assert second.job["job_id"] == first.job["job_id"]
    assert (await _fetch(mysql_pool, "SELECT COUNT(*) FROM study_jobs"))[0][0] == 1

    # 同一条消息被投递两次（ARQ 至少一次语义）：CAS claim 只放行一次
    outcomes = await asyncio.gather(job_queue.execute(first.job["job_id"]), job_queue.execute(first.job["job_id"]))
    assert sorted(outcomes) == ["skipped", "succeeded"] and llm.calls == 1

    done = await job_queue.submit(**kwargs)
    assert not done.created and done.reason == "already_succeeded"
    forced = await job_queue.submit(**kwargs, force=True)
    assert forced.created and forced.reason == "requeued" and forced.job["job_id"] == first.job["job_id"]
    assert forced.job["status"] == "queued" and forced.job["attempts"] == 0


# ---------------------------------------------------------------- C. 巡检：卡死回收 / 丢失重投 / 交卷走高优先级


async def test_sweep_recovers_stuck_and_lost_jobs(mysql_pool, fast_jobs, monkeypatch):
    llm = BookLLM()
    study_llm.set_study_llm_override(llm)
    async with await _client() as c:
        data = await _import(c, "看懂不等于讲得出。输出才能加固提取。", name="e.txt")
    ch = data["chapters"][0]["chapter_id"]
    res = await job_queue.submit(user_id=1, op=job_queue.OP_EXTRACT, target_id=ch, content_hash="x",
                                 params={"mode": "auto", "granularity": "medium", "requirements": ""},
                                 queue=job_queue.HIGH, set_id=data["set_id"])
    job_id = res.job["job_id"]
    assert await job_repository.claim(job_id)  # 模拟 worker 拿到任务后崩溃
    async with mysql_pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute("UPDATE study_jobs SET started_at = NOW() - INTERVAL 2 HOUR")
    stats = await job_queue.sweep()
    assert stats["stuck"] == 1
    await _drain()
    assert (await _fetch(mysql_pool, "SELECT status, attempts FROM study_jobs"))[0] == ("succeeded", 2)

    # 已投递但消息丢失：巡检重投
    lost = await job_queue.submit(user_id=1, op=job_queue.OP_EXTRACT, target_id=ch, content_hash="y",
                                  params={"mode": "auto", "granularity": "medium", "requirements": ""},
                                  queue=job_queue.HIGH, set_id=data["set_id"])
    async with mysql_pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute("UPDATE study_jobs SET next_run_at = NOW() - INTERVAL 2 HOUR WHERE job_id = %s",
                              (lost.job["job_id"],))
    dispatched = []
    monkeypatch.setattr(job_queue, "dispatch", lambda job, defer=0.0: _record(dispatched, job))
    stats = await job_queue.sweep()
    assert stats["redispatched"] == 1 and dispatched == [lost.job["job_id"]]


async def _record(bucket: list, job: dict) -> None:
    bucket.append(job["job_id"])


async def test_submit_round_goes_through_high_priority_job(mysql_pool, fast_jobs):
    async with await _client() as c:
        sets = (await c.get("/api/v1/study/sets", headers=_headers())).json()["data"]["items"]
        detail = (await c.get(f"/api/v1/study/sets/{sets[0]['set_id']}", headers=_headers())).json()["data"]
        ch = detail["chapters"][0]["chapter_id"]
        rd = (await c.post(f"/api/v1/study/chapters/{ch}/rounds", headers=_headers(), json={})).json()["data"]
        await c.post(f"/api/v1/study/rounds/{rd['round_id']}/submit", headers=_headers(), json={"answers": {}})
        await _drain()
    rows = await _fetch(mysql_pool, "SELECT op, queue, status FROM study_jobs")
    assert rows == (("grade_round", "high", "succeeded"),)


# ---------------------------------------------------------------- B. 学习集列表缓存与失效


async def test_set_list_cache_aside_and_invalidation(mysql_pool, fake_redis):
    async with await _client() as c:
        first = (await c.get("/api/v1/study/sets", headers=_headers())).json()["data"]
        assert len(first["items"]) == 1 and first["next_cursor"] is None
        assert await fake_redis.get(study_service.set_list_cache_key(1))
        cached = (await c.get("/api/v1/study/sets", headers=_headers())).json()["data"]
        assert cached == first  # 命中与回源返回同一 JSON 形状
        await _import(c, _book(chapters=2), name="z.md")
        assert await fake_redis.get(study_service.set_list_cache_key(1)) is None  # 写路径显式失效
        after = (await c.get("/api/v1/study/sets", headers=_headers())).json()["data"]["items"]
        assert len(after) == 2


# ---------------------------------------------------------------- D. keyset 分页


async def test_keyset_pagination_sets_and_due_reviews(mysql_pool):
    async with await _client() as c:
        await c.get("/api/v1/study/sets", headers=_headers())
        for i in range(3):
            await _import(c, _book(chapters=2) + f"\n\n附{i}" * 20, name=f"p{i}.md")
        seen, cursor = [], None
        for _ in range(10):
            q = "?limit=2" + (f"&cursor={cursor}" if cursor else "")
            page = (await c.get(f"/api/v1/study/sets{q}", headers=_headers())).json()["data"]
            seen += [x["set_id"] for x in page["items"]]
            cursor = page["next_cursor"]
            if not cursor:
                break
        full = [x["set_id"] for x in (await c.get("/api/v1/study/sets", headers=_headers())).json()["data"]["items"]]
        assert seen == full and len(full) == 4
        assert (await c.get("/api/v1/study/sets?limit=2&cursor=bad!", headers=_headers())).status_code == 400

        # 到期复习：预置指南交白卷 → 错题卡，拨到期后按 2 条一页翻完
        detail = (await c.get(f"/api/v1/study/sets/{full[-1]}", headers=_headers())).json()["data"]
        for ch in detail["chapters"]:
            rd = (await c.post(f"/api/v1/study/chapters/{ch['chapter_id']}/rounds", headers=_headers(), json={})).json()["data"]
            await c.post(f"/api/v1/study/rounds/{rd['round_id']}/submit", headers=_headers(), json={"answers": {}})
        await _drain()
        async with mysql_pool.acquire() as conn:
            async with conn.cursor() as cur:
                await cur.execute("UPDATE study_review_cards SET next_review_at = NOW() - INTERVAL 1 HOUR")
        everything = (await c.get("/api/v1/study/reviews/due", headers=_headers())).json()["data"]
        assert everything["count"] >= 3 and everything["next_cursor"] is None
        uids, cursor = [], None
        while True:
            q = "?limit=2" + (f"&cursor={cursor}" if cursor else "")
            page = (await c.get(f"/api/v1/study/reviews/due{q}", headers=_headers())).json()["data"]
            uids += [x["question_uid"] for x in page["items"]]
            cursor = page["next_cursor"]
            if not cursor:
                break
        assert uids == [x["question_uid"] for x in everything["items"]]


# ---------------------------------------------------------------- D. 索引：启动迁移、手动 SQL 幂等、执行计划可用


async def test_indexes_present_sql_script_idempotent_and_usable(mysql_pool):
    names = {n for _, n, _ in core_db.INDEX_MIGRATIONS}
    rows = await _fetch(mysql_pool, "SELECT DISTINCT INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS "
                                    "WHERE TABLE_SCHEMA = DATABASE()")
    assert names <= {r[0] for r in rows}

    sql_path = os.path.join(os.path.dirname(__file__), "..", "..", "deploy", "sql", "v41-indexes.sql")
    with open(sql_path, encoding="utf-8") as f:
        script = f.read()
    statements = [s.strip() for s in re.sub(r"^--.*$", "", script, flags=re.M).split(";") if s.strip()]
    # idx_users_demo_expiry 依赖应用启动时才补的 is_demo 列（users 表小，启动迁移即可），不进预跑脚本
    for name in names - {"uk_users_email", "idx_users_demo_expiry"}:
        assert name in script
    async with mysql_pool.acquire() as conn:
        async with conn.cursor() as cur:
            for _ in range(2):  # 已存在时再跑两遍也不报错
                for st in statements:
                    await cur.execute(st)
            await cur.execute(
                "EXPLAIN SELECT COUNT(*) FROM learning_chapters WHERE set_id = 's' AND extract_status = 'ready'"
            )
            plan = await cur.fetchall()
            await cur.execute(
                "EXPLAIN SELECT COUNT(*) FROM study_review_cards WHERE user_id = 1 AND set_id = 's' AND status = 'active'"
            )
            plan2 = await cur.fetchall()
            await cur.execute(
                "EXPLAIN SELECT job_id FROM study_jobs WHERE user_id = 1 AND status = 'dead' ORDER BY id DESC LIMIT 20"
            )
            plan3 = await cur.fetchall()
    assert "idx_learning_chapters_set_status" in str(plan)
    assert "idx_study_review_user_set" in str(plan2)
    assert "idx_study_jobs_user_status" in str(plan3)
