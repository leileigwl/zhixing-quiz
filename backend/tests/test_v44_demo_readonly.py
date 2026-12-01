"""V4.4：体验账号是公开演示用的——不能导入 / 上传资料、不能删除学习集，但仍能做题、交卷批改、看复盘、复习。

无数据库的用例用 monkeypatch 把 is_demo_user 固定为 True / False，只验证路由层的 403；
带 MySQL 的用例复用 test_v41_demo_login 的建库夹具（需要 ZQ_IT_MYSQL_HOST，否则跳过）。
"""

from __future__ import annotations

import asyncio

import pytest

from app.core.auth import create_token
from app.repositories import demo_repository
from app.services import sample_material_service, study_service
from tests.test_v41_demo_login import (  # noqa: F401  （pytest fixture 通过导入注册）
    _auth,
    _client,
    _scalar,
    demo_on,
    mysql_pool,
    needs_mysql,
)

_FILES = {"material": ("n.md", "# 标题\n\n" + "水会蒸发。" * 20, "text/markdown")}
_FORM = {"mode": "extract", "extract": "none"}


@pytest.fixture
def as_demo(monkeypatch):
    async def yes(_user_id: int) -> bool:
        return True

    monkeypatch.setattr(demo_repository, "is_demo_user", yes)


# ------------------------------------------------------------------ 无数据库：路由层拦截


async def test_demo_import_is_forbidden_with_4031(as_demo):
    async with _client() as c:
        r = await c.post(
            "/api/v1/study/sets/import", headers=_auth(create_token(42, "demo_x", demo=True)), files=_FILES, data=_FORM
        )
    assert r.status_code == 403
    body = r.json()
    assert body["code"] == 4031
    # 体验界面不出现任何注册 / 登录引导
    assert "注册" not in body["message"] and "登录" not in body["message"]


async def test_demo_delete_set_is_forbidden_with_4031(as_demo):
    async with _client() as c:
        r = await c.delete("/api/v1/study/sets/set_any", headers=_auth(create_token(42, "demo_x", demo=True)))
    assert r.status_code == 403
    assert r.json()["code"] == 4031


async def test_demo_avatar_upload_message_has_no_signup_hint(as_demo):
    async with _client() as c:
        r = await c.post(
            "/api/v1/user/avatar",
            headers=_auth(create_token(42, "demo_x", demo=True)),
            files={"file": ("a.png", b"\x89PNG\r\n\x1a\n", "image/png")},
        )
    assert r.status_code == 403
    assert r.json()["code"] == 4031
    assert "注册" not in r.json()["message"] and "登录" not in r.json()["message"]


# ------------------------------------------------------------------ 真实 MySQL


async def _sets(c, token: str) -> list[dict]:
    return (await c.get("/api/v1/study/sets", headers=_auth(token))).json()["data"]["items"]


@needs_mysql
async def test_demo_account_cannot_import_or_delete_but_data_stays(mysql_pool, demo_on):  # noqa: F811
    async with _client() as c:
        d = (await c.post("/api/v1/auth/demo-login")).json()["data"]
        token = d["token"]
        before = await _sets(c, token)
        assert len(before) >= 2  # 学习方法指南 + 示例：水的三态变化

        r = await c.post("/api/v1/study/sets/import", headers=_auth(token), files=_FILES, data=_FORM)
        assert r.status_code == 403 and r.json()["code"] == 4031

        for s in before:
            r = await c.delete(f"/api/v1/study/sets/{s['set_id']}", headers=_auth(token))
            assert r.status_code == 403 and r.json()["code"] == 4031

        after = await _sets(c, token)
        assert {s["set_id"] for s in after} == {s["set_id"] for s in before}
    assert await _scalar(mysql_pool, "SELECT COUNT(*) FROM uploaded_files WHERE user_id = %s", (d["user"]["id"],)) == 2


@needs_mysql
async def test_regular_user_can_still_import_and_delete(mysql_pool):  # noqa: F811
    token = create_token(1, "o1")
    async with _client() as c:
        r = await c.post("/api/v1/study/sets/import", headers=_auth(token), files=_FILES, data=_FORM)
        assert r.status_code == 200, r.text
        set_id = r.json()["data"]["set_id"]
        r = await c.delete(f"/api/v1/study/sets/{set_id}", headers=_auth(token))
        assert r.status_code == 200, r.text


@needs_mysql
async def test_demo_sample_set_still_demos_full_flow(mysql_pool, demo_on):  # noqa: F811
    """示例学习集足够演示完整流程：章节已就绪 → 开一轮 → 交卷批改（无模型时走启发式兜底）→ 复盘有分数。"""
    async with _client() as c:
        token = (await c.post("/api/v1/auth/demo-login")).json()["data"]["token"]
        [sample] = [s for s in await _sets(c, token) if s["title"] == sample_material_service.SAMPLE_TITLE]
        detail = (await c.get(f"/api/v1/study/sets/{sample['set_id']}", headers=_auth(token))).json()["data"]
        chapters = detail["chapters"]
        ready = [ch for ch in chapters if ch.get("extract_status") == "ready"]
        assert ready, chapters
        chapter_id = ready[0]["chapter_id"]

        r = await c.post(f"/api/v1/study/chapters/{chapter_id}/rounds", headers=_auth(token), json={})
        assert r.status_code == 200, r.text
        rnd = r.json()["data"]
        round_id = rnd["round_id"]
        questions = rnd.get("questions") or []
        assert len(questions) >= 3
        answers = {q["question_uid"]: "水受热会蒸发变成水蒸气，遇冷凝结成小水滴。" for q in questions}
        r = await c.post(f"/api/v1/study/rounds/{round_id}/submit", headers=_auth(token), json={"answers": answers})
        assert r.status_code == 202, r.text
        for _ in range(50):  # 无 ARQ 时交卷在进程内后台批改
            if not study_service._background:
                break
            await asyncio.gather(*list(study_service._background), return_exceptions=True)

        report = (await c.get(f"/api/v1/study/rounds/{round_id}/report", headers=_auth(token))).json()
        assert report["code"] == 0, report
        assert len(report["data"]["items"]) == len(questions)
        assert all(item["standard_answer"] for item in report["data"]["items"])
