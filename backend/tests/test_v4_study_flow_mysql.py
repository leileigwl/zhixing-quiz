"""V4.0 学习工作台端到端契约测试（真实 MySQL/MariaDB + ASGI HTTP + Fake LLM）。

需要设置 ZQ_IT_MYSQL_HOST（以及 _PORT/_USER/_PASSWORD/_DB）才会运行，否则整体跳过：
    ZQ_IT_MYSQL_HOST=127.0.0.1 ZQ_IT_MYSQL_USER=zq ZQ_IT_MYSQL_PASSWORD=zqpass uv run pytest tests/test_v4_study_flow_mysql.py
"""

from __future__ import annotations

import asyncio
import os
import uuid

import aiomysql
import pytest
from httpx import ASGITransport, AsyncClient

from app.core import db
from app.core.auth import create_token
from app.core.config import get_settings
from app.llm import study_llm
from app.main import app
from app.services import study_service

pytestmark = pytest.mark.skipif(
    not os.getenv("ZQ_IT_MYSQL_HOST"), reason="未配置 ZQ_IT_MYSQL_HOST，跳过真实数据库集成测试"
)

PAIRED_MATERIAL = """# 第一章 进程

进程是资源分配的基本单位。每个进程拥有独立的地址空间。操作系统通过进程控制块管理进程。

# 第二章 线程

线程是 CPU 调度的基本单位。同一进程的线程共享进程资源，线程切换开销比进程小。
"""

PAIRED_ANSWER = """问：什么是进程？
答：进程是资源分配的基本单位，拥有独立的地址空间。
采分点：
- 资源分配的基本单位（2分）
- 独立的地址空间（1分）

问：线程和进程有什么区别？
答：线程是 CPU 调度的基本单位；线程共享进程资源；线程切换开销小。
"""


class FakeLLM:
    def __init__(self):
        self.calls = 0

    async def complete(self, system: str, user: str) -> str:
        self.calls += 1
        if "questions" in system:
            return (
                '{"questions": [{"stem": "用自己的话说说为什么要输出式学习", '
                '"standard_answer": "看懂不等于讲得出，输出才能加固提取", '
                '"source_anchor": "看懂不等于讲得出", '
                '"rubrics": [{"text": "看懂不等于讲得出", "score": 1}, {"text": "输出加固提取", "score": 1}]}]}'
            )
        return '{"checks": [{"rubric_id": "r1", "status": "full"}, {"rubric_id": "r2", "status": "missed"}]}'


@pytest.fixture
async def mysql_pool(tmp_path, monkeypatch):
    database = f"zq_it_{uuid.uuid4().hex[:8]}"
    kwargs = dict(
        host=os.environ["ZQ_IT_MYSQL_HOST"],
        port=int(os.getenv("ZQ_IT_MYSQL_PORT", "3306")),
        user=os.getenv("ZQ_IT_MYSQL_USER", "root"),
        password=os.getenv("ZQ_IT_MYSQL_PASSWORD", ""),
        charset="utf8mb4",
        autocommit=True,
    )
    conn = await aiomysql.connect(**kwargs)
    async with conn.cursor() as cur:
        await cur.execute(f"CREATE DATABASE `{database}` CHARACTER SET utf8mb4")
    conn.close()
    pool = await aiomysql.create_pool(db=database, minsize=1, maxsize=5, **kwargs)
    async with pool.acquire() as c:
        async with c.cursor() as cur:
            for statement in db.SCHEMA_STATEMENTS:
                await cur.execute(statement)
            await db._ensure_column_migrations(cur, database)
            await db._ensure_index_migrations(cur, database)
            await cur.execute("INSERT INTO users (id, openid, email) VALUES (1, 'o1', 'a@x.com'), (2, 'o2', 'b@x.com')")
    monkeypatch.setattr(db, "_pool", pool)
    settings = get_settings()
    monkeypatch.setattr(settings, "kb_upload_dir", str(tmp_path))
    monkeypatch.setattr(settings, "enable_arq_queue", False)
    study_llm.set_study_llm_override(None)
    monkeypatch.setattr(study_llm, "resolve_llm_config", lambda s: ("", "", ""))
    yield pool
    study_llm.set_study_llm_override(None)
    pool.close()
    await pool.wait_closed()
    conn = await aiomysql.connect(**kwargs)
    async with conn.cursor() as cur:
        await cur.execute(f"DROP DATABASE `{database}`")
    conn.close()


def _headers(user_id: int = 1) -> dict:
    return {"Authorization": f"Bearer {create_token(user_id=user_id, openid=f'o{user_id}')}"}


async def _drain():
    for _ in range(50):
        if not study_service._background:
            return
        await asyncio.gather(*list(study_service._background), return_exceptions=True)


async def _client():
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


async def test_starter_guide_seeded_once_and_deletable(mysql_pool):
    async with await _client() as c:
        r = await c.get("/api/v1/study/sets", headers=_headers())
        items = r.json()["data"]["items"]
        assert len(items) == 1 and items[0]["is_starter"] is True
        assert items[0]["ready_chapters"] == 3 and items[0]["error_count"] == 0
        set_id = items[0]["set_id"]
        assert (await c.delete(f"/api/v1/study/sets/{set_id}", headers=_headers())).status_code == 200
        r = await c.get("/api/v1/study/sets", headers=_headers())
        assert r.json()["data"]["items"] == []  # 删除后不会被重新预置


async def test_paired_import_full_loop(mysql_pool):
    async with await _client() as c:
        r = await c.post(
            "/api/v1/study/sets/import",
            headers=_headers(),
            files={
                "material": ("os.md", PAIRED_MATERIAL.encode(), "text/markdown"),
                "answer": ("answers.txt", PAIRED_ANSWER.encode(), "text/plain"),
            },
            data={"extract": "all"},
        )
        body = r.json()
        assert r.status_code == 200, body
        data = body["data"]
        assert data["source_mode"] == "paired"
        assert [ch["title"] for ch in data["chapters"]] == ["第一章 进程", "第二章 线程"]
        await _drain()

        ch1, ch2 = (ch["chapter_id"] for ch in data["chapters"])
        task = (await c.get(f"/api/v1/study/tasks/{data['task_ids'][0]}", headers=_headers())).json()["data"]
        assert task["status"] == "completed"

        # 解析预览：答案被分配到最相关章节，带锚点
        preview = (await c.get(f"/api/v1/study/chapters/{ch1}/preview", headers=_headers())).json()["data"]
        assert preview["extract_status"] == "preview"
        assert [q["stem"] for q in preview["questions"]] == ["什么是进程？"]
        q1 = preview["questions"][0]
        assert [r["score"] for r in q1["rubrics"]] == [1.0, 1.0]
        assert q1["source_anchor"] and q1["source_anchor"] in PAIRED_MATERIAL
        preview2 = (await c.get(f"/api/v1/study/chapters/{ch2}/preview", headers=_headers())).json()["data"]
        assert [q["stem"] for q in preview2["questions"]] == ["线程和进程有什么区别？"]

        # 未确认前不能开练
        r = await c.post(f"/api/v1/study/chapters/{ch1}/rounds", headers=_headers(), json={})
        assert r.status_code == 400

        # 编辑确认：改题干 + 保留 uid
        edit = {**q1, "stem": "什么是进程？请完整说明"}
        r = await c.put(f"/api/v1/study/chapters/{ch1}/preview", headers=_headers(), json={"questions": [edit]})
        assert r.json()["data"]["extract_status"] == "ready"

        # 阶段①：讲义 + 题干，绝不含答案；ETag 304
        r = await c.get(f"/api/v1/study/chapters/{ch1}", headers=_headers())
        etag = r.headers["etag"]
        study = r.json()["data"]
        assert study["questions"][0]["stem"] == "什么是进程？请完整说明"
        assert "standard_answer" not in str(study["questions"]) and "rubrics" not in study["questions"][0]
        r304 = await c.get(f"/api/v1/study/chapters/{ch1}", headers={**_headers(), "If-None-Match": etag})
        assert r304.status_code == 304

        # 越权：用户 2 看不到
        assert (await c.get(f"/api/v1/study/chapters/{ch1}", headers=_headers(2))).status_code == 404

        # 第 1 轮：草稿 → 恢复 → 交卷（启发式批改，无模型）
        rd = (await c.post(f"/api/v1/study/chapters/{ch1}/rounds", headers=_headers(), json={})).json()["data"]
        assert rd["round_number"] == 1 and rd["mode"] == "full"
        uid = rd["questions"][0]["question_uid"]
        await c.put(f"/api/v1/study/rounds/{rd['round_id']}/draft", headers=_headers(),
                    json={"answers": {uid: "进程是"}})
        again = (await c.post(f"/api/v1/study/chapters/{ch1}/rounds", headers=_headers(), json={})).json()["data"]
        assert again["round_id"] == rd["round_id"] and again["draft"] == {uid: "进程是"}

        r = await c.post(f"/api/v1/study/rounds/{rd['round_id']}/submit", headers=_headers(),
                         json={"answers": {uid: "我不知道"}})
        # V4.3 异步交卷：202 + queued；重复提交幂等，返回同一个任务
        assert r.status_code == 202 and r.json()["data"]["status"] == "queued"
        assert r.json()["data"]["job_id"] and r.json()["data"]["round_id"] == rd["round_id"]
        dup = await c.post(f"/api/v1/study/rounds/{rd['round_id']}/submit", headers=_headers(), json={})
        assert dup.status_code == 202 and dup.json()["data"]["job_id"] == r.json()["data"]["job_id"]
        await _drain()

        report = (await c.get(f"/api/v1/study/rounds/{rd['round_id']}/report", headers=_headers())).json()["data"]
        item = report["items"][0]
        assert item["grader"] == "heuristic" and item["is_error"] is True
        assert item["standard_answer"].startswith("进程是资源分配")
        assert [ck["status"] for ck in item["rubric_checks"]] == ["missed", "missed"]
        assert report["wrong_count"] == 1

        # 错题入池（明天到期，今天不在 due）
        summary = (await c.get("/api/v1/study/reviews/summary", headers=_headers())).json()["data"]
        assert summary["active"] == 1 and summary["due"] == 0

        # 让卡片到期后走 Anki：先批改再结算
        async with mysql_pool.acquire() as conn:
            async with conn.cursor() as cur:
                await cur.execute("UPDATE study_review_cards SET next_review_at = NOW() - INTERVAL 1 HOUR")
        due = (await c.get("/api/v1/study/reviews/due", headers=_headers())).json()["data"]
        assert due["count"] == 1 and due["items"][0]["set_title"] == "os"
        assert "standard_answer" not in due["items"][0]
        graded = (await c.post(f"/api/v1/study/reviews/{uid}/grade-and-settle", headers=_headers(),
                               json={"user_answer": "进程是资源分配的基本单位，有独立的地址空间"})).json()["data"]
        assert graded["ratio"] == 1.0 and graded["suggested_rating"] == "good"
        settled = (await c.post(f"/api/v1/study/reviews/{uid}/grade-and-settle", headers=_headers(),
                                json={"rating": "good"})).json()["data"]
        assert settled["status"] == "active" and settled["interval_days"] == 1

        # 第 2 轮默认只练错题；手动取消标错后再开轮回退全章
        rd2 = (await c.post(f"/api/v1/study/chapters/{ch1}/rounds", headers=_headers(), json={})).json()["data"]
        assert rd2["round_number"] == 2 and rd2["mode"] == "errors_only"
        await c.post(f"/api/v1/study/rounds/{rd2['round_id']}/submit", headers=_headers(),
                     json={"answers": {uid: "进程是资源分配的基本单位，拥有独立的地址空间"}})
        await _drain()
        rep2 = (await c.get(f"/api/v1/study/rounds/{rd2['round_id']}/report", headers=_headers())).json()["data"]
        assert rep2["items"][0]["is_error"] is False
        flag = (await c.post(f"/api/v1/study/rounds/{rd2['round_id']}/answers/{uid}/flag",
                             headers=_headers(), json={"flagged": True})).json()["data"]
        assert flag["is_error"] is True
        rounds = (await c.get(f"/api/v1/study/chapters/{ch1}/rounds", headers=_headers())).json()["data"]["items"]
        assert [r["round_number"] for r in rounds] == [2, 1] and rounds[0]["wrong_count"] == 1


async def test_single_article_needs_llm_then_generates(mysql_pool):
    article = "看懂不等于讲得出。真正的掌握来自主动输出，每一次提取都会加固记忆。".encode()
    async with await _client() as c:
        r = await c.post("/api/v1/study/sets/import", headers=_headers(),
                         files={"material": ("背诵稿.txt", article, "text/plain")},
                         data={"granularity": "coarse"})
        data = r.json()["data"]
        assert data["source_mode"] == "single_article" and data["title"] == "背诵稿"
        await _drain()
        ch = data["chapters"][0]["chapter_id"]
        preview = (await c.get(f"/api/v1/study/chapters/{ch}/preview", headers=_headers())).json()["data"]
        assert preview["extract_status"] == "failed" and "LLM_API_KEY" in preview["extract_error"]

        fake = FakeLLM()
        study_llm.set_study_llm_override(fake)
        r = await c.post(f"/api/v1/study/chapters/{ch}/extract", headers=_headers(),
                         json={"granularity": "fine", "requirements": "侧重因果"})
        assert r.status_code == 200
        await _drain()
        preview = (await c.get(f"/api/v1/study/chapters/{ch}/preview", headers=_headers())).json()["data"]
        assert preview["extract_status"] == "preview"
        assert preview["questions"][0]["source_anchor"] == "看懂不等于讲得出"
        await c.post(f"/api/v1/study/chapters/{ch}/preview/confirm", headers=_headers())

        rd = (await c.post(f"/api/v1/study/chapters/{ch}/rounds", headers=_headers(), json={})).json()["data"]
        uid = rd["questions"][0]["question_uid"]
        await c.post(f"/api/v1/study/rounds/{rd['round_id']}/submit", headers=_headers(),
                     json={"answers": {uid: "看懂了不代表能讲出来"}})
        await _drain()
        rep = (await c.get(f"/api/v1/study/rounds/{rd['round_id']}/report", headers=_headers())).json()["data"]
        assert rep["items"][0]["grader"] == "llm"
        assert rep["items"][0]["score"] == 1.0 and rep["items"][0]["max_score"] == 2.0
        assert rep["items"][0]["is_error"] is True  # 50% < 60%


async def test_dedup_and_preferences(mysql_pool):
    async with await _client() as c:
        for _ in range(2):
            await c.post("/api/v1/study/sets/import", headers=_headers(),
                         files={"material": ("a.md", PAIRED_MATERIAL.encode(), "text/markdown")},
                         data={"extract": "none"})
        async with mysql_pool.acquire() as conn:
            async with conn.cursor() as cur:
                await cur.execute("SELECT COUNT(*) FROM uploaded_files")
                assert (await cur.fetchone())[0] == 1
        r = await c.put("/api/v1/study/preferences", headers=_headers(), json={"default_granularity": "fine"})
        assert r.json()["data"] == {
            "default_granularity": "fine", "review_reminder_enabled": False,
            "is_demo": False, "reminder_available": True,
        }
        assert (await c.get("/api/v1/study/preferences", headers=_headers())).json()["data"]["default_granularity"] == "fine"
        bad = await c.post("/api/v1/study/sets/import", headers=_headers(),
                           files={"material": ("a.xlsx", b"x", "application/octet-stream")})
        assert bad.status_code == 400


async def test_review_reminder_once_per_day(mysql_pool, monkeypatch):
    from datetime import datetime

    from app.services import mail_service

    sent = []

    async def fake_send(settings, to, due, sources):
        sent.append((to, due, sources))
        return True

    monkeypatch.setattr(mail_service, "send_review_digest", fake_send)
    async with await _client() as c:
        await c.get("/api/v1/study/sets", headers=_headers())  # 预置指南
        r = await c.put("/api/v1/study/preferences", headers=_headers(), json={"review_reminder_enabled": True})
        assert r.json()["data"] == {
            "default_granularity": "medium", "review_reminder_enabled": True,
            "is_demo": False, "reminder_available": True,
        }
        sets = (await c.get("/api/v1/study/sets", headers=_headers())).json()["data"]["items"]
        detail = (await c.get(f"/api/v1/study/sets/{sets[0]['set_id']}", headers=_headers())).json()["data"]
        ch = detail["chapters"][0]["chapter_id"]
        rd = (await c.post(f"/api/v1/study/chapters/{ch}/rounds", headers=_headers(), json={})).json()["data"]
        await c.post(f"/api/v1/study/rounds/{rd['round_id']}/submit", headers=_headers(), json={"answers": {}})
        await _drain()
    async with mysql_pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute("UPDATE study_review_cards SET next_review_at = NOW() - INTERVAL 1 HOUR")
    now = datetime.now().replace(microsecond=0)
    assert await study_service.send_due_reminders(now) == 1
    assert sent[0][0] == "a@x.com" and sent[0][1] == 2 and "学习方法指南" in sent[0][2][0]
    assert await study_service.send_due_reminders(now) == 0  # 同一天不重复
