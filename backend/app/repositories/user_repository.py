"""用户数据访问层（V2 支持 streak_days 连续打卡追踪）"""

from __future__ import annotations

from typing import Optional

import pymysql
import structlog

from app.core.db import get_mysql_pool

logger = structlog.get_logger()


async def find_user_by_openid(openid: str) -> Optional[dict]:
    pool = get_mysql_pool()
    if pool is None:
        return None
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "SELECT id, openid, nickname, avatar_url, total_xp, streak_days, created_at, updated_at "
                "FROM users WHERE openid = %s",
                (openid,),
            )
            row = await cur.fetchone()
            if row is None:
                return None
            return {
                "id": row[0],
                "openid": row[1],
                "nickname": row[2],
                "avatar_url": row[3],
                "total_xp": row[4],
                "streak_days": int(row[5] or 0),
                "created_at": row[6],
                "updated_at": row[7],
            }


async def create_user(openid: str) -> dict:
    pool = get_mysql_pool()
    if pool is None:
        raise RuntimeError("数据库未初始化")
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "INSERT INTO users (openid) VALUES (%s)",
                (openid,),
            )
            user_id = cur.lastrowid
            return {
                "id": user_id,
                "openid": openid,
                "nickname": "学习者",
                "avatar_url": "",
                "total_xp": 0,
                "streak_days": 0,
            }


async def update_user_profile(user_id: int, nickname: Optional[str], avatar_url: Optional[str]) -> None:
    pool = get_mysql_pool()
    if pool is None:
        return
    fields = []
    values = []
    if nickname is not None:
        fields.append("nickname = %s")
        values.append(nickname)
    if avatar_url is not None:
        fields.append("avatar_url = %s")
        values.append(avatar_url)
    if not fields:
        return
    values.append(user_id)
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                f"UPDATE users SET {', '.join(fields)} WHERE id = %s",
                tuple(values),
            )


async def add_user_xp(user_id: int, xp: int) -> None:
    pool = get_mysql_pool()
    if pool is None:
        return
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "UPDATE users SET total_xp = total_xp + %s WHERE id = %s",
                (xp, user_id),
            )


async def get_user_by_id(user_id: int) -> Optional[dict]:
    pool = get_mysql_pool()
    if pool is None:
        return None
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "SELECT id, openid, nickname, avatar_url, total_xp, streak_days, email, is_demo, "
                "demo_expires_at FROM users WHERE id = %s",
                (user_id,),
            )
            row = await cur.fetchone()
            if row is None:
                return None
            return {
                "id": row[0],
                "openid": row[1],
                "nickname": row[2],
                "avatar_url": row[3],
                "total_xp": row[4],
                "streak_days": int(row[5] or 0),
                "email": row[6] or "",
                "is_demo": bool(row[7]),
                "demo_expires_at": row[8].isoformat() if row[8] else None,
            }


_DUPLICATE_ENTRY_ERRNO = 1062


async def find_user_by_email(email: str) -> Optional[dict]:
    """按已规范化（小写去空格）的邮箱查找用户。"""
    pool = get_mysql_pool()
    if pool is None:
        return None
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "SELECT id, openid, nickname, avatar_url, total_xp, streak_days, email "
                "FROM users WHERE email = %s",
                (email,),
            )
            row = await cur.fetchone()
            if row is None:
                return None
            return {
                "id": row[0],
                "openid": row[1],
                "nickname": row[2],
                "avatar_url": row[3],
                "total_xp": row[4],
                "streak_days": int(row[5] or 0),
                "email": row[6],
            }


async def create_user_with_email(openid: str, email: str) -> dict:
    """创建邮箱用户；并发重复注册（uk_users_email / uk_users_openid 冲突）时回查已存在用户。"""
    pool = get_mysql_pool()
    if pool is None:
        raise RuntimeError("数据库未初始化")
    try:
        async with pool.acquire() as conn:
            async with conn.cursor() as cur:
                await cur.execute(
                    "INSERT INTO users (openid, email) VALUES (%s, %s)",
                    (openid, email),
                )
                user_id = cur.lastrowid
    except pymysql.err.IntegrityError as exc:
        if exc.args and exc.args[0] == _DUPLICATE_ENTRY_ERRNO:
            existing = await find_user_by_email(email)
            if existing is not None:
                return existing
        raise
    return {
        "id": user_id,
        "openid": openid,
        "nickname": "学习者",
        "avatar_url": "",
        "total_xp": 0,
        "streak_days": 0,
        "email": email,
    }


DEMO_NICKNAME = "体验访客"


async def upgrade_demo_user(user_id: int, email: str, openid: str) -> Optional[dict]:
    """V4.2：体验账号原地升级为邮箱账号（绑邮箱、is_demo=0、清到期时间），学习数据都留在原 user_id 下。

    只对 is_demo=1 的行生效（WHERE 双保险）；返回升级后的用户，没升级（不是体验账号 / 已被清理）返回 None。
    邮箱被并发注册占用时抛 pymysql IntegrityError(1062)，由调用方按「邮箱已有账号」处理。
    """
    pool = get_mysql_pool()
    if pool is None:
        raise RuntimeError("数据库未初始化")
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "UPDATE users SET email = %s, openid = %s, is_demo = 0, demo_expires_at = NULL, "
                "nickname = IF(nickname = %s, '学习者', nickname) "
                "WHERE id = %s AND is_demo = 1",
                (email, openid, DEMO_NICKNAME, user_id),
            )
            changed = cur.rowcount
        await conn.commit()
    if not changed:
        return None
    return await get_user_by_id(user_id)
