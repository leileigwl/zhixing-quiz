"""V4.3 异步批改 + 跨厂商模型路由。

- 纯单测：模型路由（主 / 备 / 再备，extra_body 按厂商独立；主 key 缺失时只用备用）、跨厂商降级规则、
  API 进程在开启队列但连接池不可用时不内联执行任务；
- 真实 MySQL 集成（需 ZQ_IT_MYSQL_HOST）：交卷立即 202/queued（LLM 慢也不阻塞）→ status 轮询到 done；
  批改进行中其他接口照常秒回；per-user 并发上限 2；失败 → 重试 → 完成；重复交卷幂等。
"""

from __future__ import annotations

import asyncio
import os
import time
from types import SimpleNamespace

import pytest

from app.agent import reliability
from app.agent.reliability import LLMCallError, ResilientStudyLLM
from app.llm import study_llm
from tests.test_v4_study_flow_mysql import mysql_pool  # noqa: F401  复用真实建库夹具

# ------------------------------------------------------------------ 模型路由


def _settings(**kw):
    base = dict(
        llm_primary_api_key="", llm_primary_base_url="", llm_primary_model="", llm_primary_extra_body="",
        llm_api_key="", llm_base_url="", llm_model="", llm_extra_body="",
        deepseek_api_key="", deepseek_base_url="", deepseek_model="",
        llm_fallback_api_key="", llm_fallback_base_url="", llm_fallback_model="", llm_fallback_extra_body=None,
    )
    base.update(kw)
    return SimpleNamespace(**base)


SCNET = dict(llm_api_key="scnet-k", llm_base_url="https://api.scnet.cn/api/llm/v1", llm_model="GLM-5.3-Flash",
             llm_extra_body='{"thinking": {"type": "disabled"}}')
ARK = dict(llm_primary_base_url="https://ark.cn-beijing.volces.com/api/v3",
           llm_primary_model="deepseek-v4-1-flash-261017")


class TestProviderRouting:
    def test_primary_key_missing_runs_on_fallback_only(self):
        specs = study_llm.build_provider_specs(_settings(**SCNET, **ARK))
        assert [s.model for s in specs] == ["GLM-5.3-Flash"]
        assert specs[0].extra_body == {"thinking": {"type": "disabled"}}

    def test_primary_then_scnet_with_per_provider_extra_body(self):
        specs = study_llm.build_provider_specs(_settings(**SCNET, **ARK, llm_primary_api_key="ark-k"))
        assert [(s.name, s.model) for s in specs] == [
            ("primary", "deepseek-v4-1-flash-261017"), ("default", "GLM-5.3-Flash"),
        ]
        assert specs[0].api_key == "ark-k" and specs[0].base_url.startswith("https://ark.")
        assert specs[0].extra_body == {}  # GLM 的 thinking 开关不串到 Ark
        assert specs[1].extra_body == {"thinking": {"type": "disabled"}}

    def test_primary_extra_body_is_its_own(self):
        specs = study_llm.build_provider_specs(_settings(
            **SCNET, **ARK, llm_primary_api_key="ark-k", llm_primary_extra_body='{"thinking": {"type": "enabled"}}'))
        assert specs[0].extra_body == {"thinking": {"type": "enabled"}}
        assert specs[1].extra_body == {"thinking": {"type": "disabled"}}

    def test_primary_needs_model_and_url(self):
        specs = study_llm.build_provider_specs(_settings(**SCNET, llm_primary_api_key="ark-k"))
        assert [s.name for s in specs] == ["default"]

    def test_legacy_fallback_inherits_or_overrides_extra(self):
        fb = dict(llm_fallback_model="deepseek-chat", llm_fallback_base_url="https://api.deepseek.com")
        inherit = study_llm.build_provider_specs(_settings(**SCNET, **fb))
        assert inherit[-1].extra_body == {"thinking": {"type": "disabled"}} and inherit[-1].api_key == "scnet-k"
        own = study_llm.build_provider_specs(_settings(**SCNET, **fb, llm_fallback_extra_body=""))
        assert own[-1].extra_body == {}

    def test_nothing_configured(self):
        assert study_llm.build_provider_specs(_settings()) == []

    def test_get_study_llm_wires_chain(self, monkeypatch):
        study_llm.set_study_llm_override(None)
        monkeypatch.setattr(study_llm, "get_settings",
                            lambda: _settings(**SCNET, **ARK, llm_primary_api_key="ark-k", llm_json_mode=True,
                                              llm_max_tokens=512, llm_timeout_seconds=30, llm_max_concurrency=4))
        monkeypatch.setattr(study_llm, "_breaker_factory",
                            lambda names: (lambda i: reliability.CircuitBreaker(f"t{i}")))
        llm = study_llm.get_study_llm()
        try:
            assert isinstance(llm, ResilientStudyLLM)
            assert llm.names == ["deepseek-v4-1-flash-261017", "GLM-5.3-Flash"]
            assert llm.models[0].chat_model.extra_body is None
            assert llm.models[1].chat_model.extra_body == {"thinking": {"type": "disabled"}}
        finally:
            study_llm.set_study_llm_override(None)

    def test_secret_never_in_route_log_names(self, monkeypatch):
        specs = study_llm.build_provider_specs(_settings(**SCNET, **ARK, llm_primary_api_key="ark-secret"))
        assert all("secret" not in s.model for s in specs)


class _Raise:
    def __init__(self, exc):
        self.exc, self.calls = exc, 0

    async def complete(self, system, user):
        self.calls += 1
        raise self.exc


class _Ok:
    def __init__(self, reply="ok"):
        self.reply, self.calls = reply, 0

    async def complete(self, system, user):
        self.calls += 1
        return self.reply


async def _nosleep(_):
    return None


class TestCrossVendorFallback:
    async def test_auth_failure_on_primary_falls_to_next_vendor(self):
        bad, good = _Raise(LLMCallError("HTTP 401", retryable=False)), _Ok("from-glm")
        llm = ResilientStudyLLM(bad, [good], sleep=_nosleep, names=["ark", "glm"])
        assert await llm.complete("s", "u") == "from-glm"
        assert bad.calls == 1 and good.calls == 1  # 不可重试：不在主厂商上重试

    async def test_retryable_failure_retries_then_falls_back(self):
        bad, good = _Raise(LLMCallError("503", retryable=True)), _Ok("x")
        llm = ResilientStudyLLM(bad, [good], sleep=_nosleep, max_attempts=2)
        assert await llm.complete("s", "u") == "x" and bad.calls == 2

    async def test_last_vendor_error_propagates(self):
        llm = ResilientStudyLLM(_Raise(LLMCallError("401", retryable=False)), [], sleep=_nosleep)
        with pytest.raises(LLMCallError):
            await llm.complete("s", "u")

    async def test_programming_error_does_not_fall_back(self):
        good = _Ok()
        llm = ResilientStudyLLM(_Raise(ValueError("bug")), [good], sleep=_nosleep)
        with pytest.raises(ValueError):
            await llm.complete("s", "u")
        assert good.calls == 0


class TestApiNeverRunsJobsInline:
    async def test_enabled_queue_without_pool_leaves_job_queued(self, monkeypatch):
        from app.services import job_queue

        settings = SimpleNamespace(enable_arq_queue=True, arq_bulk_queue_name="arq:queue:bulk")
        monkeypatch.setattr(job_queue, "get_settings", lambda: settings)
        monkeypatch.setattr(job_queue, "get_arq_pool", lambda: None)
        spawned = []
        monkeypatch.setattr(job_queue, "_spawn", lambda coro: (spawned.append(coro), coro.close()))
        await job_queue.dispatch({"job_id": "job_x", "queue": job_queue.HIGH})
        assert spawned == []

    async def test_enabled_queue_with_pool_enqueues_only(self, monkeypatch):
        from app.services import job_queue

        sent = []

        class Pool:
            async def enqueue_job(self, fn, job_id, **kw):
                sent.append((fn, job_id, kw.get("_queue_name")))

        settings = SimpleNamespace(enable_arq_queue=True, arq_bulk_queue_name="arq:queue:bulk")
        monkeypatch.setattr(job_queue, "get_settings", lambda: settings)
        monkeypatch.setattr(job_queue, "get_arq_pool", lambda: Pool())
        await job_queue.dispatch({"job_id": "job_y", "queue": job_queue.HIGH})
        assert sent == [(job_queue.ARQ_FUNCTION, "job_y", None)]  # 高优先级 = ARQ 默认队列


# ------------------------------------------------------------------ 真实 MySQL：异步交卷全链路

needs_mysql = pytest.mark.skipif(not os.getenv("ZQ_IT_MYSQL_HOST"), reason="未配置 ZQ_IT_MYSQL_HOST")


class SlowLLM:
    """批改要等 gate 打开才返回：模拟 30s+ 的真实模型。"""

    def __init__(self):
        self.gate = asyncio.Event()
        self.calls = 0
        self.in_flight = 0
        self.peak = 0

    async def complete(self, system: str, user: str) -> str:
        self.calls += 1
        self.in_flight += 1
        self.peak = max(self.peak, self.in_flight)
        try:
            await self.gate.wait()
        finally:
            self.in_flight -= 1
        return '{"checks": [{"rubric_id": "r1", "status": "full"}]}'


@pytest.fixture
async def it_env(mysql_pool, monkeypatch):  # noqa: F811
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "llm_daily_call_limit_per_user", 0)
    yield mysql_pool


async def _setup_round(c, headers, answer="资源分配的基本单位"):
    sets = (await c.get("/api/v1/study/sets", headers=headers)).json()["data"]["items"]
    detail = (await c.get(f"/api/v1/study/sets/{sets[0]['set_id']}", headers=headers)).json()["data"]
    chapters = [ch["chapter_id"] for ch in detail["chapters"] if ch["extract_status"] == "ready"]
    return chapters, detail


async def _start(c, headers, chapter_id, answer="我的回答"):
    rd = (await c.post(f"/api/v1/study/chapters/{chapter_id}/rounds", headers=headers, json={})).json()["data"]
    return rd, {q["question_uid"]: answer for q in rd["questions"]}


@needs_mysql
async def test_submit_returns_fast_then_status_polls_to_done(it_env):
    from tests.test_v4_study_flow_mysql import _client, _drain, _headers

    slow = SlowLLM()
    study_llm.set_study_llm_override(slow)
    h = _headers()
    async with await _client() as c:
        chapters, detail = await _setup_round(c, h)
        rd, answers = await _start(c, h, chapters[0])
        t0 = time.monotonic()
        r = await c.post(f"/api/v1/study/rounds/{rd['round_id']}/submit", headers=h, json={"answers": answers})
        submit_s = time.monotonic() - t0
        assert r.status_code == 202, r.text
        body = r.json()["data"]
        assert body["status"] == "queued" and body["round_id"] == rd["round_id"] and body["job_id"]
        assert submit_s < 1.0  # 模型还卡着，交卷照样秒回

        # 批改进行中：其他页面接口不被阻塞
        await asyncio.sleep(0.05)
        for path in ("/api/v1/study/sets", f"/api/v1/study/sets/{detail['set_id']}",
                     f"/api/v1/study/chapters/{chapters[0]}", "/api/v1/study/reviews/summary"):
            t1 = time.monotonic()
            assert (await c.get(path, headers=h)).status_code == 200
            assert time.monotonic() - t1 < 1.0
        st = (await c.get(f"/api/v1/study/rounds/{rd['round_id']}/status", headers=h)).json()["data"]
        assert st["phase"] in ("queued", "grading") and st["status"] == "grading"
        assert st["progress_total"] == len(rd["questions"])
        rep = await c.get(f"/api/v1/study/rounds/{rd['round_id']}/report", headers=h)
        assert rep.status_code == 400  # 还没好：报告接口拒绝，前端走 status

        # 重复交卷：幂等，返回同一任务
        dup = await c.post(f"/api/v1/study/rounds/{rd['round_id']}/submit", headers=h, json={})
        assert dup.status_code == 202 and dup.json()["data"]["job_id"] == body["job_id"]

        slow.gate.set()
        await _drain()
        st = (await c.get(f"/api/v1/study/rounds/{rd['round_id']}/status", headers=h)).json()["data"]
        assert st["phase"] == "done" and st["job_status"] == "succeeded"
        assert st["progress_done"] == st["progress_total"] and st["max_score"] > 0
        assert slow.peak >= min(2, len(rd["questions"]))  # 一轮内多题并发批改
        report = (await c.get(f"/api/v1/study/rounds/{rd['round_id']}/report", headers=h)).json()["data"]
        assert all(it["grader"] == "llm" for it in report["items"])
        other = await c.get(f"/api/v1/study/rounds/{rd['round_id']}/status", headers=_headers(2))
        assert other.status_code == 404  # 别人看不到


@needs_mysql
async def test_per_user_concurrency_cap_two(it_env, monkeypatch):
    from app.core.config import get_settings
    from tests.test_v4_study_flow_mysql import _client, _drain, _headers

    monkeypatch.setattr(get_settings(), "grade_user_concurrency", 2)
    slow = SlowLLM()
    study_llm.set_study_llm_override(slow)
    h = _headers()
    async with await _client() as c:
        chapters, _ = await _setup_round(c, h)
        assert len(chapters) >= 3
        codes = []
        for ch in chapters[:3]:
            rd, answers = await _start(c, h, ch)
            codes.append((await c.post(f"/api/v1/study/rounds/{rd['round_id']}/submit", headers=h,
                                       json={"answers": answers})).status_code)
        assert codes == [202, 202, 429]
        # 第三章没被锁死：仍是草稿，可以稍后再交
        third = (await c.post(f"/api/v1/study/chapters/{chapters[2]}/rounds", headers=h, json={})).json()["data"]
        assert third["status"] == "draft"
        slow.gate.set()
        await _drain()
        r = await c.post(f"/api/v1/study/rounds/{third['round_id']}/submit", headers=h, json={"answers": answers})
        assert r.status_code == 202
        await _drain()


@needs_mysql
async def test_failure_then_retry_completes(it_env, monkeypatch):
    from app.repositories import study_repository as repo
    from app.services.job_queue import NonRetryableJobError
    from tests.test_v4_study_flow_mysql import _client, _drain, _headers

    study_llm.set_study_llm_override(None)  # 无模型：启发式兜底，专测失败链路
    real_save = repo.save_answer_record
    boom = {"on": True}

    async def flaky_save(**kw):
        if boom["on"]:
            raise NonRetryableJobError("写入失败（模拟）")
        return await real_save(**kw)

    monkeypatch.setattr(repo, "save_answer_record", flaky_save)
    h = _headers()
    async with await _client() as c:
        chapters, _ = await _setup_round(c, h)
        rd, answers = await _start(c, h, chapters[0])
        assert (await c.post(f"/api/v1/study/rounds/{rd['round_id']}/submit", headers=h,
                             json={"answers": answers})).status_code == 202
        await _drain()
        st = (await c.get(f"/api/v1/study/rounds/{rd['round_id']}/status", headers=h)).json()["data"]
        assert st["phase"] == "failed" and st["job_status"] == "failed" and st["error_message"]

        boom["on"] = False
        r = await c.post(f"/api/v1/study/rounds/{rd['round_id']}/retry", headers=h)
        assert r.status_code == 202 and r.json()["data"]["status"] == "queued"
        await _drain()
        st = (await c.get(f"/api/v1/study/rounds/{rd['round_id']}/status", headers=h)).json()["data"]
        assert st["phase"] == "done"
        again = await c.post(f"/api/v1/study/rounds/{rd['round_id']}/retry", headers=h)
        assert again.json()["data"]["status"] == "completed"  # 已完成：重试是 no-op
