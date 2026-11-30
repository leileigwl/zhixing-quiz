"""V4.1 一键体验账号：开关、限流、隔离、预置内容、AI 预算、到期清理。

带 MySQL 的用例需要 ZQ_IT_MYSQL_HOST（与 test_v4_study_flow_mysql.py 相同），否则跳过；
不依赖数据库的用例（开关、token、示例资料一致性、预算取值）始终运行。
"""

from __future__ import annotations

import os
import uuid
from pathlib import Path

import aiomysql
import jwt
import pytest
from httpx import ASGITransport, AsyncClient

from app.core import db
from app.core.auth import ALGORITHM, create_token, decode_token
from app.core.config import get_settings
from app.llm import study_llm
from app.main import app
from app.services import demo_service, qa_parser_service, sample_material_service

needs_mysql = pytest.mark.skipif(
    not os.getenv("ZQ_IT_MYSQL_HOST"), reason="未配置 ZQ_IT_MYSQL_HOST，跳过真实数据库集成测试"
)


def _client():
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


@pytest.fixture
def demo_on(monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings, "demo_login_enabled", True)
    monkeypatch.setattr(settings, "demo_user_ttl_hours", 24)
    monkeypatch.setattr(settings, "demo_login_ip_hourly_limit", 5)
    monkeypatch.setattr(settings, "demo_login_global_hourly_limit", 300)
    monkeypatch.setattr(settings, "demo_llm_daily_call_limit", 20)
    return settings


# ------------------------------------------------------------------ 无数据库


def test_demo_login_disabled_by_default():
    assert get_settings().__class__().demo_login_enabled is False


async def test_demo_login_returns_403_when_disabled(monkeypatch):
    monkeypatch.setattr(get_settings(), "demo_login_enabled", False)
    async with _client() as c:
        r = await c.post("/api/v1/auth/demo-login")
    assert r.status_code == 403
    assert r.json()["code"] == 4003
    assert "邮箱登录" in r.json()["message"]


def test_create_token_custom_expiry_and_demo_claim():
    token = create_token(7, "demo_x", expire_minutes=60, demo=True)
    payload = jwt.decode(token, get_settings().jwt_secret, algorithms=[ALGORITHM])
    assert payload["demo"] is True
    assert 3500 <= payload["exp"] - payload["iat"] <= 3700
    assert decode_token(token)["user_id"] == 7
    normal = jwt.decode(create_token(7, "o"), get_settings().jwt_secret, algorithms=[ALGORITHM])
    assert "demo" not in normal
    assert normal["exp"] - normal["iat"] == get_settings().jwt_expire_minutes * 60


def test_sample_material_is_kid_level_and_parses_without_llm():
    text = sample_material_service.SAMPLE_MATERIAL
    chars = len("".join(text.split()))
    assert 500 <= chars <= 700, chars
    for keyword in ("固态", "液态", "气态", "熔化", "凝固", "汽化", "蒸发", "沸腾", "液化", "升华", "凝华", "0℃", "100℃"):
        assert keyword in text
    questions = sample_material_service.build_sample_questions()
    assert len(questions) == 4
    assert all(q.rubrics and q.source_anchor and q.source_anchor in text for q in questions)
    # 配套答案就是导入页上传的那份：确定性解析，同样 4 题
    assert len(qa_parser_service.parse_qa_document(sample_material_service.SAMPLE_ANSWER)) == 4


def test_sample_material_matches_frontend_copy():
    ts = Path(__file__).resolve().parents[2] / "frontend/src/services/onboarding/sampleMaterial.ts"
    if not ts.exists():  # 后端单独打包（Docker 构建上下文）时没有前端目录
        pytest.skip("frontend 目录不存在")
    source = ts.read_text(encoding="utf-8")
    assert sample_material_service.SAMPLE_MATERIAL.strip() in source
    assert sample_material_service.SAMPLE_ANSWER.strip() in source
    assert sample_material_service.SAMPLE_MATERIAL_FILENAME in source
    assert sample_material_service.SAMPLE_ANSWER_FILENAME in source


async def test_daily_limit_for_non_demo_without_db_is_unchanged():
    assert await demo_service.daily_llm_limit_for(0, 300) == 300
    assert await demo_service.daily_llm_limit_for(5, 300) == 300  # 无数据库 → 视为非体验账号


# ------------------------------------------------------------------ 真实 MySQL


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
            await cur.execute("INSERT INTO users (id, openid, email) VALUES (1, 'o1', 'a@x.com')")
    monkeypatch.setattr(db, "_pool", pool)
    settings = get_settings()
    monkeypatch.setattr(settings, "kb_upload_dir", str(tmp_path))
    monkeypatch.setattr(settings, "enable_arq_queue", False)
    study_llm.set_study_llm_override(None)
    monkeypatch.setattr(study_llm, "resolve_llm_config", lambda s: ("", "", ""))
    yield pool
    pool.close()
    await pool.wait_closed()
    conn = await aiomysql.connect(**kwargs)
    async with conn.cursor() as cur:
        await cur.execute(f"DROP DATABASE `{database}`")
    conn.close()


async def _scalar(pool, sql, params=()):
    async with pool.acquire() as c:
        async with c.cursor() as cur:
            await cur.execute(sql, params)
            row = await cur.fetchone()
    return row[0] if row else None


def _auth(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


@needs_mysql
async def test_demo_login_creates_isolated_seeded_user(mysql_pool, demo_on):
    async with _client() as c:
        r1 = await c.post("/api/v1/auth/demo-login")
        r2 = await c.post("/api/v1/auth/demo-login")
        assert r1.status_code == 200, r1.text
        d1, d2 = r1.json()["data"], r2.json()["data"]
        # 每次点击都是新账号，不共享
        assert d1["user"]["id"] != d2["user"]["id"]
        assert d1["demo"]["ttl_hours"] == 24 and d1["demo"]["llm_daily_limit"] == 20
        payload = decode_token(d1["token"])
        assert payload["demo"] is True and payload["openid"].startswith("demo_")

        sets = (await c.get("/api/v1/study/sets", headers=_auth(d1["token"]))).json()["data"]["items"]
        titles = sorted(s["title"] for s in sets)
        assert titles == sorted(["学习方法指南：为什么用输出式背题法？", sample_material_service.SAMPLE_TITLE])
        sample = next(s for s in sets if s["title"] == sample_material_service.SAMPLE_TITLE)
        assert sample["ready_chapters"] == 1

        # 示例学习集打开就能闭卷作答
        detail = (await c.get(f"/api/v1/study/sets/{sample['set_id']}", headers=_auth(d1["token"]))).json()["data"]
        chapter = detail["chapters"][0]
        assert chapter["extract_status"] == "ready" and chapter["question_count"] == 4
        r = await c.post(
            f"/api/v1/study/chapters/{chapter['chapter_id']}/rounds", headers=_auth(d1["token"]), json={"mode": "full"}
        )
        assert r.status_code == 200 and len(r.json()["data"]["questions"]) == 4

        # 隔离：访客 2 看不到访客 1 的学习集
        r = await c.get(f"/api/v1/study/sets/{sample['set_id']}", headers=_auth(d2["token"]))
        assert r.status_code == 404

        # 体验账号不能上传头像
        r = await c.post(
            "/api/v1/user/avatar", headers=_auth(d1["token"]), files={"file": ("a.png", b"\x89PNG\r\n\x1a\n", "image/png")}
        )
        assert r.status_code == 403

    assert await _scalar(mysql_pool, "SELECT COUNT(*) FROM users WHERE is_demo = 1") == 2
    hours = await _scalar(
        mysql_pool, "SELECT TIMESTAMPDIFF(MINUTE, NOW(), demo_expires_at) FROM users WHERE id = %s", (d1["user"]["id"],)
    )
    assert 23 * 60 <= hours <= 24 * 60


@needs_mysql
async def test_demo_login_rate_limited_per_ip(mysql_pool, demo_on, monkeypatch):
    monkeypatch.setattr(demo_on, "demo_login_ip_hourly_limit", 2)
    async with _client() as c:
        codes = [(await c.post("/api/v1/auth/demo-login")).status_code for _ in range(3)]
    assert codes == [200, 200, 429]
    assert await _scalar(mysql_pool, "SELECT COUNT(*) FROM users WHERE is_demo = 1") == 2


@needs_mysql
async def test_demo_users_get_lower_llm_budget(mysql_pool, demo_on):
    async with _client() as c:
        data = (await c.post("/api/v1/auth/demo-login")).json()["data"]
    demo_id = data["user"]["id"]
    assert await demo_service.daily_llm_limit_for(demo_id, 300) == 20
    assert await demo_service.daily_llm_limit_for(1, 300) == 300  # 正式用户不受影响
    assert await demo_service.daily_llm_limit_for(demo_id, 0) == 20  # 正式不限时，体验仍有上限


@needs_mysql
async def test_purge_removes_only_expired_demo_users_and_files(mysql_pool, demo_on, tmp_path):
    async with _client() as c:
        old = (await c.post("/api/v1/auth/demo-login")).json()["data"]
        fresh = (await c.post("/api/v1/auth/demo-login")).json()["data"]
        # 过期账号上传过一个文件
        r = await c.post(
            "/api/v1/study/sets/import",
            headers=_auth(old["token"]),
            files={"material": ("n.md", "# 标题\n\n" + "水会蒸发。" * 20, "text/markdown")},
            data={"mode": "extract", "extract": "none"},
        )
        assert r.status_code == 200, r.text
    path = await _scalar(mysql_pool, "SELECT storage_path FROM uploaded_files WHERE user_id = %s", (old["user"]["id"],))
    assert path and Path(path).exists()

    async with mysql_pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "UPDATE users SET demo_expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE id = %s",
                (old["user"]["id"],),
            )
            await cur.execute(
                "INSERT INTO study_tasks (task_id, user_id, task_type, target_id) VALUES ('t_old', %s, 'x', 'y')",
                (old["user"]["id"],),
            )
            # 正式用户即使误设了到期时间也不会被删
            await cur.execute("UPDATE users SET demo_expires_at = DATE_SUB(NOW(), INTERVAL 1 DAY) WHERE id = 1")

    assert await demo_service.purge_expired_demo_users() == 1
    assert await _scalar(mysql_pool, "SELECT COUNT(*) FROM users WHERE id = %s", (old["user"]["id"],)) == 0
    assert await _scalar(mysql_pool, "SELECT COUNT(*) FROM learning_sets WHERE user_id = %s", (old["user"]["id"],)) == 0
    assert await _scalar(mysql_pool, "SELECT COUNT(*) FROM study_questions WHERE user_id = %s", (old["user"]["id"],)) == 0
    assert await _scalar(mysql_pool, "SELECT COUNT(*) FROM uploaded_files WHERE user_id = %s", (old["user"]["id"],)) == 0
    assert await _scalar(mysql_pool, "SELECT COUNT(*) FROM study_tasks WHERE user_id = %s", (old["user"]["id"],)) == 0
    assert not Path(path).exists()
    assert await _scalar(mysql_pool, "SELECT COUNT(*) FROM users WHERE id IN (1, %s)", (fresh["user"]["id"],)) == 2

    # 被删的账号 token 立即失效
    async with _client() as c:
        r = await c.get("/api/v1/study/sets", headers=_auth(old["token"]))
    assert r.status_code == 401
    assert await demo_service.purge_expired_demo_users() == 0
