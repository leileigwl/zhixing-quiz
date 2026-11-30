"""V4.1 一键体验账号的数据访问（建号 / 判定 / 到期清理）。

时间一律用数据库自己的 NOW()，避免应用与数据库时区不一致时提前或推迟清理。
学习数据（learning_sets → chapters → questions / rounds / answers / review cards、uploaded_files）
都对 users 有 ON DELETE CASCADE 链；study_tasks 没有外键，单独按 user_id 删除。
"""

from __future__ import annotations

from typing import Optional

from app.core.db import get_mysql_pool
from app.core.exceptions import ServiceUnavailableError


def _pool():
    pool = get_mysql_pool()
    if pool is None:
        raise ServiceUnavailableError("数据库未就绪，请稍后再试")
    return pool


async def create_demo_user(openid: str, nickname: str, ttl_hours: int) -> dict:
    async with _pool().acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "INSERT INTO users (openid, nickname, is_demo, demo_expires_at) "
                "VALUES (%s, %s, 1, DATE_ADD(NOW(), INTERVAL %s HOUR))",
                (openid, nickname, int(ttl_hours)),
            )
            user_id = cur.lastrowid
        await conn.commit()
    return {
        "id": user_id,
        "openid": openid,
        "nickname": nickname,
        "avatar_url": "",
        "total_xp": 0,
        "streak_days": 0,
    }


async def is_demo_user(user_id: int) -> bool:
    pool = get_mysql_pool()
    if pool is None:
        return False
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute("SELECT is_demo FROM users WHERE id = %s", (user_id,))
            row = await cur.fetchone()
    return bool(row and row[0])


async def list_expired_demo_users(limit: int = 200) -> list[int]:
    async with _pool().acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "SELECT id FROM users WHERE is_demo = 1 AND demo_expires_at IS NOT NULL "
                "AND demo_expires_at < NOW() ORDER BY demo_expires_at LIMIT %s",
                (int(limit),),
            )
            rows = await cur.fetchall()
    return [int(r[0]) for r in rows]


async def list_file_paths(user_ids: list[int]) -> list[str]:
    if not user_ids:
        return []
    placeholders = ", ".join(["%s"] * len(user_ids))
    async with _pool().acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                f"SELECT storage_path FROM uploaded_files WHERE user_id IN ({placeholders})",
                tuple(user_ids),
            )
            rows = await cur.fetchall()
    return [r[0] for r in rows if r and r[0]]


async def delete_demo_users(user_ids: list[int]) -> int:
    """只删 is_demo=1 的账号（双保险：即使传错 id 也不会删到正式用户）。返回删除的账号数。"""
    if not user_ids:
        return 0
    placeholders = ", ".join(["%s"] * len(user_ids))
    params = tuple(user_ids)
    async with _pool().acquire() as conn:
        try:
            await conn.begin()
            async with conn.cursor() as cur:
                await cur.execute(
                    f"DELETE t FROM study_tasks t JOIN users u ON u.id = t.user_id "
                    f"WHERE u.is_demo = 1 AND t.user_id IN ({placeholders})",
                    params,
                )
                await cur.execute(
                    f"DELETE FROM users WHERE is_demo = 1 AND id IN ({placeholders})", params
                )
                deleted = cur.rowcount
            await conn.commit()
        except Exception:
            await conn.rollback()
            raise
    return int(deleted)


async def get_demo_expiry(user_id: int) -> Optional[str]:
    """体验账号到期时间（数据库本地时间字符串）；非体验账号返回 None。"""
    pool = get_mysql_pool()
    if pool is None:
        return None
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "SELECT demo_expires_at FROM users WHERE id = %s AND is_demo = 1", (user_id,)
            )
            row = await cur.fetchone()
    return row[0].isoformat() if row and row[0] else None
