"""V4.1 polish：示例资料幂等导入 + 原文锚点整理。

带 MySQL 的用例复用 test_v41_demo_login.py 的 fixture（需要 ZQ_IT_MYSQL_HOST，否则跳过）。
"""

from __future__ import annotations

from app.services import anchor_service, demo_service, sample_material_service
from tests.test_v41_demo_login import (  # noqa: F401  （pytest fixture 通过导入注册）
    _auth,
    _client,
    _scalar,
    demo_on,
    mysql_pool,
    needs_mysql,
)

SAMPLE_FILES = {
    "material": (sample_material_service.SAMPLE_MATERIAL_FILENAME, sample_material_service.SAMPLE_MATERIAL.encode(), "text/markdown"),
    "answer": (sample_material_service.SAMPLE_ANSWER_FILENAME, sample_material_service.SAMPLE_ANSWER.encode(), "text/markdown"),
}
SAMPLE_FORM = {"title": sample_material_service.SAMPLE_TITLE, "mode": "auto", "extract": "first"}


# ------------------------------------------------------------------ 锚点整理（纯函数）


def test_clean_anchor_strips_block_markers_and_dangling_bold():
    assert anchor_service.clean_anchor_sentence("# 水的三态变化") == "水的三态变化"
    assert anchor_service.clean_anchor_sentence("> - 1. 引用里的列表") == "引用里的列表"
    # 成对加粗保留（前端渲染成粗体），半个 ** 去掉
    assert anchor_service.clean_anchor_sentence("**固态的水**就是冰。") == "**固态的水**就是冰。"
    assert anchor_service.clean_anchor_sentence("**被切开的加粗。") == "被切开的加粗。"
    assert anchor_service.clean_anchor_sentence("被切开的加粗**") == "被切开的加粗"


def test_best_anchor_is_still_a_substring_of_the_handout():
    handout = "# 标题\n\n- **蒸发**只在水的表面进行。\n"
    anchor = anchor_service.best_anchor(handout, "蒸发只在水的表面进行")
    assert anchor == "**蒸发**只在水的表面进行。"
    assert anchor in handout


def test_sample_anchors_have_balanced_bold_markers():
    for q in sample_material_service.build_sample_questions():
        assert q.source_anchor, q.stem
        assert q.source_anchor in sample_material_service.SAMPLE_MATERIAL
        assert q.source_anchor.count("**") % 2 == 0
        assert not q.source_anchor.startswith("#")


def test_is_sample_upload_compares_bytes_not_names():
    m = sample_material_service.SAMPLE_MATERIAL.encode()
    a = sample_material_service.SAMPLE_ANSWER.encode()
    assert sample_material_service.is_sample_upload(m, a)
    assert not sample_material_service.is_sample_upload(m, None)
    assert not sample_material_service.is_sample_upload(m + b"\n", a)


# ------------------------------------------------------------------ 真实 MySQL


async def _sample_sets(c, token: str) -> list[dict]:
    items = (await c.get("/api/v1/study/sets", headers=_auth(token))).json()["data"]["items"]
    return [s for s in items if s["title"] == sample_material_service.SAMPLE_TITLE]


@needs_mysql
async def test_demo_user_try_sample_is_forbidden_but_preseeded_set_exists(mysql_pool, demo_on):  # noqa: F811
    """V4.4：体验账号不再提供导入（403 / 4031），预置的示例学习集仍然只有一份。"""
    async with _client() as c:
        d = (await c.post("/api/v1/auth/demo-login")).json()["data"]
        token = d["token"]
        [seeded] = await _sample_sets(c, token)
        assert seeded["set_id"]

        r = await c.post("/api/v1/study/sets/import", headers=_auth(token), files=SAMPLE_FILES, data=SAMPLE_FORM)
        assert r.status_code == 403, r.text
        assert r.json()["code"] == 4031

        assert len(await _sample_sets(c, token)) == 1
    # 只有预置时入库的两份示例文件
    assert await _scalar(mysql_pool, "SELECT COUNT(*) FROM uploaded_files WHERE user_id = %s", (d["user"]["id"],)) == 2


@needs_mysql
async def test_legacy_unlinked_sample_set_is_claimed_not_duplicated(mysql_pool, demo_on, monkeypatch):  # noqa: F811
    """线上已有的体验账号：预置示例时还没挂 file_id，导入示例应认领它而不是再建一份。"""
    async def seed_legacy(user_id: int) -> str:
        set_id = "set_legacy_sample"
        await demo_service.repo.create_set_with_chapters(
            set_id=set_id, user_id=user_id, title=sample_material_service.SAMPLE_TITLE,
            source_mode="paired", is_starter=False, material_file_id=None, answer_file_id=None,
            chapters=[{
                "chapter_id": "ch_legacy_sample", "order_index": 1, "title": "水的三态变化",
                "handout_markdown": sample_material_service.SAMPLE_MATERIAL,
                "answer_text": sample_material_service.SAMPLE_ANSWER,
            }],
        )
        return set_id

    monkeypatch.setattr(demo_service, "seed_sample_set", seed_legacy)
    async with _client() as c:
        token = (await c.post("/api/v1/auth/demo-login")).json()["data"]["token"]
        # V4.4 体验账号不能导入：模拟「旧体验账号已升级为正式账号」再导入示例
        async with mysql_pool.acquire() as conn:
            async with conn.cursor() as cur:
                await cur.execute("UPDATE users SET is_demo = 0, demo_expires_at = NULL WHERE openid LIKE 'demo_%%'")
        r = await c.post("/api/v1/study/sets/import", headers=_auth(token), files=SAMPLE_FILES, data=SAMPLE_FORM)
        assert r.status_code == 200, r.text
        data = r.json()["data"]
        assert data["reused"] is True and data["set_id"] == "set_legacy_sample"
        assert len(await _sample_sets(c, token)) == 1
        # 认领后挂上了 file_id，再导入走普通的 find_set_by_files
        r = await c.post("/api/v1/study/sets/import", headers=_auth(token), files=SAMPLE_FILES, data=SAMPLE_FORM)
        assert r.json()["data"]["set_id"] == "set_legacy_sample"
    assert await _scalar(
        mysql_pool, "SELECT COUNT(*) FROM learning_sets WHERE material_file_id IS NOT NULL AND set_id = %s",
        ("set_legacy_sample",),
    ) == 1


@needs_mysql
async def test_regular_user_sample_twice_reuses_even_with_other_filenames(mysql_pool):  # noqa: F811
    from app.core.auth import create_token

    token = create_token(1, "o1")
    async with _client() as c:
        r1 = await c.post("/api/v1/study/sets/import", headers=_auth(token), files=SAMPLE_FILES, data=SAMPLE_FORM)
        assert r1.status_code == 200, r1.text
        assert r1.json()["data"]["reused"] is False
        renamed = {
            "material": ("示例讲义-副本.md", SAMPLE_FILES["material"][1], "text/markdown"),
            "answer": ("示例答案-副本.md", SAMPLE_FILES["answer"][1], "text/markdown"),
        }
        r2 = await c.post("/api/v1/study/sets/import", headers=_auth(token), files=renamed, data=SAMPLE_FORM)
        assert r2.json()["data"]["reused"] is True
        assert r2.json()["data"]["set_id"] == r1.json()["data"]["set_id"]
        assert len(await _sample_sets(c, token)) == 1


@needs_mysql
async def test_set_list_reports_practiced_chapters(mysql_pool, demo_on):  # noqa: F811
    async with _client() as c:
        d = (await c.post("/api/v1/auth/demo-login")).json()["data"]
        uid = d["user"]["id"]
        async with mysql_pool.acquire() as conn:
            async with conn.cursor() as cur:
                await cur.execute(
                    "SELECT c.chapter_id FROM learning_chapters c JOIN learning_sets s ON s.set_id = c.set_id "
                    "WHERE s.user_id = %s AND s.title = %s",
                    (uid, sample_material_service.SAMPLE_TITLE),
                )
                (chapter_id,) = await cur.fetchone()
                for n, status in ((1, "completed"), (2, "completed"), (3, "draft")):
                    await cur.execute(
                        "INSERT INTO practice_rounds (round_id, chapter_id, user_id, round_number, status, question_uids_json) "
                        "VALUES (%s, %s, %s, %s, %s, '[]')",
                        (f"rd_{uid}_{n}", chapter_id, uid, n, status),
                    )
        items = (await c.get("/api/v1/study/sets?limit=10", headers=_auth(d["token"]))).json()["data"]["items"]
        by_title = {s["title"]: s for s in items}
        # 同一章练了两轮只算 1 章；草稿不算
        assert by_title[sample_material_service.SAMPLE_TITLE]["practiced_chapters"] == 1
        guide = next(s for s in items if s["is_starter"])
        assert guide["practiced_chapters"] == 0


def test_plain_text_fields_drop_bold_markers_but_anchor_keeps_them():
    from app.models.study import ExtractedQuestion

    q = ExtractedQuestion(
        stem="**水**有哪三种状态？", standard_answer="固态、液态和气态。**固态**的水是冰。",
        source_anchor="**固态的水**就是冰。", rubrics=[{"text": "**固态**，比如冰", "score": 2}],
    )
    assert q.stem == "水有哪三种状态？"
    assert q.standard_answer == "固态、液态和气态。固态的水是冰。"
    assert q.rubrics[0].text == "固态，比如冰" and q.rubrics[0].score == 1
    assert q.source_anchor == "**固态的水**就是冰。"
