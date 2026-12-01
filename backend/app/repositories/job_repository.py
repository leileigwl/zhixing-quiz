"""V4.1 study_jobs 数据访问层：任务状态机的每一次迁移都是一条带前置状态条件的 UPDATE（CAS），
保证 ARQ 重复投递 / 多 worker 并发 / 巡检回收时同一状态迁移只成功一次。

状态机：queued → running → succeeded
（queued 细分：next_run_at IS NULL = 还在 MySQL 积压队列里未投递；非空 = 已投递到 ARQ / 等待退避到点）
                       ↘ queued（可重试失败，退避后重新入队）
                       ↘ failed（不可重试：配置缺失 / 资源不存在 / 业务校验失败）
                       ↘ dead（可重试失败但已达最大次数 → 死信，等待 owner replay）
"""

from __future__ import annotations

import json
from typing import Any, Optional

import aiomysql

from app.repositories.study_repository import _cursor, _loads, transaction

TERMINAL = ("succeeded", "failed", "dead")
DUPLICATE_KEY = 1062
_COLS = (
    "job_id, idem_key, user_id, op, queue, set_id, target_id, task_id, payload_json, status, attempts, "
    "max_attempts, last_error, next_run_at, started_at, finished_at, created_at, updated_at, id"
)


def _row(row: Optional[dict]) -> Optional[dict]:
    if row is None:
        return None
    row = dict(row)
    row["payload"] = _loads(row.pop("payload_json", None), {})
    return row


async def insert_if_absent(
    *, job_id: str, idem_key: str, user_id: int, op: str, queue: str, set_id: Optional[str],
    target_id: str, task_id: Optional[str], payload: dict[str, Any], max_attempts: int,
    dispatched: bool,
) -> bool:
    """幂等插入：idem_key 唯一索引兜底，撞键（1062）返回 False，旧行原样保留。"""
    async with _cursor() as cur:
        try:
            await cur.execute(
                "INSERT INTO study_jobs (job_id, idem_key, user_id, op, queue, set_id, target_id, task_id, "
            "payload_json, status, max_attempts, next_run_at) "
                f"VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, 'queued', %s, {'NOW()' if dispatched else 'NULL'})",
                (job_id, idem_key, user_id, op, queue, set_id, target_id, task_id,
                 json.dumps(payload, ensure_ascii=False), max_attempts),
            )
        except aiomysql.IntegrityError as exc:
            if exc.args and exc.args[0] == DUPLICATE_KEY:
                return False
            raise
        return cur.rowcount == 1


async def get_by_idem(idem_key: str) -> Optional[dict]:
    async with _cursor() as cur:
        await cur.execute(f"SELECT {_COLS} FROM study_jobs WHERE idem_key = %s", (idem_key,))
        return _row(await cur.fetchone())


async def get(job_id: str, user_id: Optional[int] = None) -> Optional[dict]:
    sql = f"SELECT {_COLS} FROM study_jobs WHERE job_id = %s"
    args: tuple = (job_id,)
    if user_id is not None:
        sql += " AND user_id = %s"
        args = (job_id, user_id)
    async with _cursor() as cur:
        await cur.execute(sql, args)
        return _row(await cur.fetchone())


async def requeue_from(
    job_id: str, from_status: str, *, task_id: Optional[str], payload: Optional[dict] = None,
    max_attempts: Optional[int] = None, dispatched: bool = True,
) -> bool:
    """终态 → queued（显式重跑 / replay），attempts 清零；前置状态不符说明已被别人抢先迁移。"""
    async with _cursor() as cur:
        await cur.execute(
            "UPDATE study_jobs SET status = 'queued', attempts = 0, last_error = NULL, finished_at = NULL, "
            f"started_at = NULL, next_run_at = {'NOW()' if dispatched else 'NULL'}, task_id = COALESCE(%s, task_id), "
            "payload_json = COALESCE(%s, payload_json), max_attempts = COALESCE(%s, max_attempts) "
            "WHERE job_id = %s AND status = %s",
            (task_id, json.dumps(payload, ensure_ascii=False) if payload is not None else None,
             max_attempts, job_id, from_status),
        )
        return cur.rowcount == 1


async def claim(job_id: str) -> bool:
    """queued → running（原子 CAS）；重复投递的消息在这里被挡掉。"""
    async with _cursor() as cur:
        await cur.execute(
            "UPDATE study_jobs SET status = 'running', attempts = attempts + 1, started_at = NOW(), "
            "next_run_at = NULL WHERE job_id = %s AND status = 'queued'",
            (job_id,),
        )
        return cur.rowcount == 1


async def mark_succeeded(job_id: str) -> bool:
    async with _cursor() as cur:
        await cur.execute(
            "UPDATE study_jobs SET status = 'succeeded', last_error = NULL, finished_at = NOW() "
            "WHERE job_id = %s AND status = 'running'",
            (job_id,),
        )
        return cur.rowcount == 1


async def mark_retry(job_id: str, error: str, delay_seconds: float) -> bool:
    """running → queued（退避等待中仍占用户并发窗口）；时间用数据库 NOW() 计算，避免应用与库时区不一致。"""
    async with _cursor() as cur:
        await cur.execute(
            "UPDATE study_jobs SET status = 'queued', last_error = %s, "
            "next_run_at = NOW() + INTERVAL %s SECOND WHERE job_id = %s AND status = 'running'",
            (error[:500], max(0, int(round(delay_seconds))), job_id),
        )
        return cur.rowcount == 1


async def mark_terminal(job_id: str, status: str, error: str) -> bool:
    assert status in ("failed", "dead")
    async with _cursor() as cur:
        await cur.execute(
            "UPDATE study_jobs SET status = %s, last_error = %s, finished_at = NOW() "
            "WHERE job_id = %s AND status = 'running'",
            (status, error[:500], job_id),
        )
        return cur.rowcount == 1


async def list_stuck_running(stale_seconds: int, limit: int = 100) -> list[dict]:
    async with _cursor() as cur:
        await cur.execute(
            f"SELECT {_COLS} FROM study_jobs WHERE status = 'running' "
            "AND started_at < NOW() - INTERVAL %s SECOND ORDER BY id LIMIT %s",
            (stale_seconds, limit),
        )
        return [_row(r) for r in await cur.fetchall()]


async def list_lost_queued(grace_seconds: int, limit: int = 100) -> list[dict]:
    """已投递但超时未被消费（Redis 消息丢失 / 重启）的任务，交给巡检重新投递；积压中的（NULL）不算丢失。"""
    async with _cursor() as cur:
        await cur.execute(
            f"SELECT {_COLS} FROM study_jobs WHERE status = 'queued' AND next_run_at IS NOT NULL "
            "AND next_run_at < NOW() - INTERVAL %s SECOND ORDER BY next_run_at LIMIT %s",
            (grace_seconds, limit),
        )
        return [_row(r) for r in await cur.fetchall()]


async def touch_queued(job_id: str) -> None:
    async with _cursor() as cur:
        await cur.execute(
            "UPDATE study_jobs SET next_run_at = NOW() WHERE job_id = %s AND status = 'queued'", (job_id,)
        )


async def claim_backlog_window(user_id: int, queue: str, cap: int) -> list[dict]:
    """per-user 并发窗口：在途（running + 已投递的 queued）< cap 时，从积压里按 id 取最早的补满窗口。

    用 users 行锁（SELECT ... FOR UPDATE）把同一用户的并发 pump 串行化，避免两次 pump 同时补位超出上限。
    返回本次被标记为「已投递」的任务，由调用方在事务提交后投递到 ARQ。
    """
    async with transaction() as cur:
        await cur.execute("SELECT id FROM users WHERE id = %s FOR UPDATE", (user_id,))
        await cur.execute(
            "SELECT COUNT(*) AS n FROM study_jobs WHERE user_id = %s AND queue = %s AND "
            "(status = 'running' OR (status = 'queued' AND next_run_at IS NOT NULL))",
            (user_id, queue),
        )
        free = cap - int((await cur.fetchone())["n"])
        if free <= 0:
            return []
        await cur.execute(
            f"SELECT {_COLS} FROM study_jobs WHERE user_id = %s AND queue = %s AND status = 'queued' "
            "AND next_run_at IS NULL ORDER BY id LIMIT %s",
            (user_id, queue, free),
        )
        picked = [_row(r) for r in await cur.fetchall()]
        if picked:
            placeholders = ", ".join(["%s"] * len(picked))
            await cur.execute(
                f"UPDATE study_jobs SET next_run_at = NOW() WHERE job_id IN ({placeholders}) "
                "AND status = 'queued' AND next_run_at IS NULL",
                tuple(j["job_id"] for j in picked),
            )
        return picked


async def users_with_backlog(queue: str, limit: int = 200) -> list[int]:
    async with _cursor() as cur:
        await cur.execute(
            "SELECT DISTINCT user_id FROM study_jobs WHERE queue = %s AND status = 'queued' "
            "AND next_run_at IS NULL LIMIT %s",
            (queue, limit),
        )
        return [int(r["user_id"]) for r in await cur.fetchall()]


async def list_for_user(
    user_id: int, *, status: Optional[str], before_id: Optional[int], limit: int
) -> list[dict]:
    """keyset 分页（id 倒序，WHERE id < cursor），走 idx_study_jobs_user_status。"""
    sql = f"SELECT {_COLS} FROM study_jobs WHERE user_id = %s"
    args: list[Any] = [user_id]
    if status:
        sql += " AND status = %s"
        args.append(status)
    if before_id:
        sql += " AND id < %s"
        args.append(before_id)
    sql += " ORDER BY id DESC LIMIT %s"
    args.append(limit)
    async with _cursor() as cur:
        await cur.execute(sql, tuple(args))
        return [_row(r) for r in await cur.fetchall()]


async def latest_for_targets(user_id: int, set_id: str, op: str) -> dict[str, dict]:
    """整书进度：每个章节最新一条任务（一次查询，避免逐章 N+1）。"""
    async with _cursor() as cur:
        await cur.execute(
            f"SELECT {_COLS} FROM study_jobs WHERE id IN ("
            " SELECT MAX(id) FROM study_jobs WHERE set_id = %s AND user_id = %s AND op = %s GROUP BY target_id"
            ")",
            (set_id, user_id, op),
        )
        return {r["target_id"]: _row(r) for r in await cur.fetchall()}


async def count_inflight(user_id: int, op: str) -> int:
    """该用户某类任务在途数（queued + running），用于 per-user 并发上限。"""
    async with _cursor() as cur:
        await cur.execute(
            "SELECT COUNT(*) AS n FROM study_jobs WHERE user_id = %s AND op = %s AND status IN ('queued', 'running')",
            (user_id, op),
        )
        row = await cur.fetchone()
        return int((row or {}).get("n") or 0)


async def latest_for_target(user_id: int, op: str, target_id: str) -> Optional[dict]:
    async with _cursor() as cur:
        await cur.execute(
            f"SELECT {_COLS} FROM study_jobs WHERE user_id = %s AND op = %s AND target_id = %s ORDER BY id DESC LIMIT 1",
            (user_id, op, target_id),
        )
        return _row(await cur.fetchone())
