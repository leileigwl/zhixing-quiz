"""V4.2：体验账号不能设偏好 / 提醒、提醒 cron 跳过体验账号、体验结束 401/4015、体验账号原地升级为邮箱账号。

带 MySQL 的用例需要 ZQ_IT_MYSQL_HOST（复用 test_v41_demo_login 的建库夹具），否则跳过。
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import jwt
import pytest

from app.core.auth import ALGORITHM, create_token
from app.core.config import get_settings
from app.services import demo_service, email_otp_service, mail_service, study_service
from tests import test_v41_demo_login as _base
from tests.test_v41_demo_login import _auth, _client, _scalar, needs_mysql

# 复用 V4.1 的建库 / 开体验夹具（pytest 按名字注入）
mysql_pool = _base.mysql_pool
demo_on = _base.demo_on


def _expired_token(demo: bool) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "user_id": 99, "openid": "x", "token_type": "access",
        "iat": now - timedelta(hours=25), "exp": now - timedelta(hours=1),
    }
    if demo:
        payload["demo"] = True
    return jwt.encode(payload, get_settings().jwt_secret, algorithm=ALGORITHM)


@pytest.fixture(autouse=True)
def _otp_memory_store():
    email_otp_service.reset_memory_store()
    yield
    email_otp_service.reset_memory_store()


@pytest.fixture
def sent_codes(monkeypatch):
    sent: list[tuple[str, str]] = []

    async def fake_send(_settings, to_email, code):
        sent.append((to_email, code))

    monkeypatch.setattr(mail_service, "send_login_code", fake_send)
    return sent


# ------------------------------------------------------------------ 无数据库


async def test_expired_demo_token_returns_demo_expired_code():
    async with _client() as c:
        r = await c.get("/api/v1/study/sets", headers=_auth(_expired_token(demo=True)))
    assert r.status_code == 401
    assert r.json()["code"] == 4015
    assert "体验" in r.json()["message"]


async def test_expired_normal_token_still_4010():
    async with _client() as c:
        r = await c.get("/api/v1/study/sets", headers=_auth(_expired_token(demo=False)))
    assert r.status_code == 401
    assert r.json()["code"] == 4010


async def test_forged_demo_token_is_not_treated_as_demo():
    """签名不对的 token 即使带 demo 声明也只是普通 4010（不能靠伪造 token 探测）。"""
    now = datetime.now(timezone.utc)
    bad = jwt.encode(
        {"user_id": 3, "demo": True, "exp": now - timedelta(hours=1)}, "wrong-secret", algorithm=ALGORITHM
    )
    async with _client() as c:
        r = await c.get("/api/v1/study/sets", headers=_auth(bad))
    assert r.json()["code"] == 4010


def test_wechat_reminder_flag_is_off_by_default():
    assert get_settings().__class__().wechat_reminder_enabled is False


async def test_upgrade_requires_login():
    async with _client() as c:
        r = await c.post("/api/v1/auth/demo/upgrade", json={"email": "a@b.com", "code": "123456"})
    assert r.status_code == 401


# ------------------------------------------------------------------ 真实 MySQL


async def _demo(c) -> dict:
    r = await c.post("/api/v1/auth/demo-login")
    assert r.status_code == 200, r.text
    return r.json()["data"]


async def _send_code(c, sent, email: str) -> str:
    r = await c.post("/api/v1/auth/email/send-code", json={"email": email})
    assert r.status_code == 200, r.text
    return [code for to, code in sent if to == email.lower()][-1]


@needs_mysql
async def test_demo_user_cannot_change_preferences_or_reminder(mysql_pool, demo_on):
    async with _client() as c:
        d = await _demo(c)
        h = _auth(d["token"])
        prof = (await c.get("/api/v1/user/profile", headers=h)).json()["data"]
        assert prof["is_demo"] is True and prof["email"] == "" and prof["demo_expires_at"]
        prefs = (await c.get("/api/v1/study/preferences", headers=h)).json()["data"]
        assert prefs["is_demo"] is True and prefs["reminder_available"] is False
        for body in ({"default_granularity": "fine"}, {"review_reminder_enabled": True}, {"review_reminder_enabled": False}):
            r = await c.put("/api/v1/study/preferences", headers=h, json=body)
            assert r.status_code == 403, body
            assert r.json()["code"] == 4031
    assert await _scalar(
        mysql_pool, "SELECT review_reminder_enabled FROM users WHERE id = %s", (d["user"]["id"],)
    ) == 0


@needs_mysql
async def test_user_without_email_cannot_enable_reminder(mysql_pool):
    async with mysql_pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute("INSERT INTO users (id, openid) VALUES (5, 'wx_only')")
    h = _auth(create_token(5, "wx_only"))
    async with _client() as c:
        prefs = (await c.get("/api/v1/study/preferences", headers=h)).json()["data"]
        assert prefs["reminder_available"] is False and prefs["is_demo"] is False
        r = await c.put("/api/v1/study/preferences", headers=h, json={"review_reminder_enabled": True})
        assert r.status_code == 403 and r.json()["code"] == 4033
        # 颗粒度照常能改（只是提醒需要邮箱）
        r = await c.put("/api/v1/study/preferences", headers=h, json={"default_granularity": "coarse"})
        assert r.status_code == 200 and r.json()["data"]["default_granularity"] == "coarse"


@needs_mysql
async def test_reminder_cron_skips_demo_users_and_only_uses_email(mysql_pool, demo_on, monkeypatch):
    sent = []

    async def fake_digest(settings, to, due, sources):
        sent.append(to)
        return True

    monkeypatch.setattr(mail_service, "send_review_digest", fake_digest)
    async with _client() as c:
        d = await _demo(c)
        h = _auth(d["token"])
        sets = (await c.get("/api/v1/study/sets", headers=h)).json()["data"]["items"]
        assert sets
    uid = d["user"]["id"]
    # 就算库里被写成「开了提醒 + 有邮箱 + 有到期卡」，体验账号也不发
    async with mysql_pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "UPDATE users SET review_reminder_enabled = 1, email = 'demo@x.com' WHERE id = %s", (uid,)
            )
            await cur.execute(
                "INSERT INTO study_review_cards (user_id, question_uid, chapter_id, set_id, status, next_review_at) "
                "SELECT %s, q.question_uid, q.chapter_id, q.set_id, 'active', NOW() - INTERVAL 1 HOUR "
                "FROM study_questions q WHERE q.user_id = %s AND q.status = 'active' LIMIT 1",
                (uid, uid),
            )
            assert cur.rowcount == 1
    now = datetime.now().replace(microsecond=0)
    assert await study_service.send_due_reminders(now) == 0
    assert sent == []
    # 对照：同样的数据换成正式账号就会发（证明是 is_demo 过滤起的作用），且只走邮件
    async with mysql_pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute("UPDATE users SET is_demo = 0 WHERE id = %s", (uid,))
    assert await study_service.send_due_reminders(now) == 1
    assert sent == ["demo@x.com"]


@needs_mysql
async def test_deleted_demo_user_token_returns_4015(mysql_pool, demo_on):
    async with _client() as c:
        d = await _demo(c)
        async with mysql_pool.acquire() as conn:
            async with conn.cursor() as cur:
                await cur.execute(
                    "UPDATE users SET demo_expires_at = NOW() - INTERVAL 1 MINUTE WHERE id = %s", (d["user"]["id"],)
                )
        assert await demo_service.purge_expired_demo_users() == 1
        r = await c.get("/api/v1/study/sets", headers=_auth(d["token"]))
    assert r.status_code == 401 and r.json()["code"] == 4015


@needs_mysql
async def test_upgrade_demo_in_place_keeps_sets(mysql_pool, demo_on, sent_codes):
    async with _client() as c:
        d = await _demo(c)
        uid = d["user"]["id"]
        h = _auth(d["token"])
        before = sorted(s["set_id"] for s in (await c.get("/api/v1/study/sets", headers=h)).json()["data"]["items"])
        assert before

        code = await _send_code(c, sent_codes, "New.Kid@Example.com")
        # 错误验证码：不升级
        bad = "000000" if code != "000000" else "111111"
        r = await c.post("/api/v1/auth/demo/upgrade", headers=h, json={"email": "new.kid@example.com", "code": bad})
        assert r.status_code == 400 and r.json()["code"] == 4012
        assert await _scalar(mysql_pool, "SELECT is_demo FROM users WHERE id = %s", (uid,)) == 1

        r = await c.post("/api/v1/auth/demo/upgrade", headers=h, json={"email": "New.Kid@Example.com", "code": code})
        assert r.status_code == 200, r.text
        data = r.json()["data"]
        assert data["result"] == "upgraded" and data["user"]["id"] == uid
        payload = jwt.decode(data["token"], get_settings().jwt_secret, algorithms=[ALGORITHM])
        assert "demo" not in payload

        h2 = _auth(data["token"])
        after = sorted(s["set_id"] for s in (await c.get("/api/v1/study/sets", headers=h2)).json()["data"]["items"])
        assert after == before
        prof = (await c.get("/api/v1/user/profile", headers=h2)).json()["data"]
        assert prof["is_demo"] is False and prof["email"] == "new.kid@example.com" and prof["demo_expires_at"] is None
        assert prof["nickname"] == "学习者"
        # 升级后偏好 / 邮件提醒都能设了
        r = await c.put("/api/v1/study/preferences", headers=h2, json={"review_reminder_enabled": True})
        assert r.status_code == 200 and r.json()["data"]["review_reminder_enabled"] is True
        # 同一个验证码不能再用；再次升级 → 已不是体验账号
        r = await c.post("/api/v1/auth/demo/upgrade", headers=h2, json={"email": "new.kid@example.com", "code": code})
        assert r.status_code == 403 and r.json()["code"] == 4032
        # 之后用这个邮箱正常登录，进的就是同一个账号
        email_otp_service.reset_memory_store()  # 跳过 60s 发送冷却
        code2 = await _send_code(c, sent_codes, "new.kid@example.com")
        r = await c.post("/api/v1/auth/email/verify", json={"email": "new.kid@example.com", "code": code2})
        assert r.json()["data"]["user"]["id"] == uid

    row = await _scalar(mysql_pool, "SELECT CONCAT(is_demo, '|', IFNULL(demo_expires_at, 'null')) FROM users WHERE id = %s", (uid,))
    assert row == "0|null"
    # 到期清理不会再碰它
    assert await demo_service.purge_expired_demo_users() == 0


@needs_mysql
async def test_upgrade_with_existing_email_does_not_merge(mysql_pool, demo_on, sent_codes):
    async with _client() as c:
        d = await _demo(c)
        uid = d["user"]["id"]
        h = _auth(d["token"])
        demo_sets = await _scalar(mysql_pool, "SELECT COUNT(*) FROM learning_sets WHERE user_id = %s", (uid,))
        owner_sets = await _scalar(mysql_pool, "SELECT COUNT(*) FROM learning_sets WHERE user_id = 1")
        code = await _send_code(c, sent_codes, "a@x.com")  # 夹具里的已有账号 id=1
        r = await c.post("/api/v1/auth/demo/upgrade", headers=h, json={"email": "a@x.com", "code": code})
        assert r.status_code == 200, r.text
        data = r.json()["data"]
        assert data["result"] == "existing_account" and data["user"]["id"] == 1
        assert "不会合并" in data["message"]
        # 体验账号原样保留（用户可以选择留在体验账号），已有账号没多出体验数据
        assert await _scalar(mysql_pool, "SELECT is_demo FROM users WHERE id = %s", (uid,)) == 1
        assert await _scalar(mysql_pool, "SELECT COUNT(*) FROM learning_sets WHERE user_id = %s", (uid,)) == demo_sets
        assert await _scalar(mysql_pool, "SELECT COUNT(*) FROM learning_sets WHERE user_id = 1") == owner_sets
        assert (await c.get("/api/v1/study/sets", headers=h)).status_code == 200


@needs_mysql
async def test_upgrade_only_for_demo_and_rate_limited(mysql_pool, demo_on, sent_codes):
    async with _client() as c:
        r = await c.post(
            "/api/v1/auth/demo/upgrade", headers=_auth(create_token(1, "o1")), json={"email": "z@x.com", "code": "123456"}
        )
        assert r.status_code == 403 and r.json()["code"] == 4032

        d = await _demo(c)
        h = _auth(d["token"])
        codes = []
        for i in range(10):
            r = await c.post("/api/v1/auth/demo/upgrade", headers=h, json={"email": f"k{i}@x.com", "code": "123456"})
            codes.append(r.json()["code"])
        assert all(code == 4012 for code in codes)
        r = await c.post("/api/v1/auth/demo/upgrade", headers=h, json={"email": "k@x.com", "code": "123456"})
        assert r.status_code == 429 and r.json()["code"] == 4290
