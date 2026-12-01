"""独立 ARQ Worker 进程入口：章节拆题、整章批改、每日复习提醒、V4.1 可靠任务队列。

V4.1 两条队列：
- 高优先级（ARQ 默认队列 arq:queue）：交卷批改 / 单章交互拆题，WorkerSettings 消费；
- 低优先级（settings.arq_bulk_queue_name）：整书批量拆题，独立的 Worker 并发池消费。
默认 ARQ_EMBEDDED_BULK_WORKER=true：主 worker 进程启动时在同一事件循环里再起一个只消费 bulk 队列的
Worker（max_jobs=ARQ_BULK_MAX_JOBS），部署不用改；需要隔离时把它设为 false，
另起容器运行 `arq app.workers.arq_worker.BulkWorkerSettings`。
两个池互相独立：bulk 再忙也占不到交卷批改的并发槽。
"""

from __future__ import annotations

import asyncio
from zoneinfo import ZoneInfo

import structlog
from arq import cron
from arq.connections import RedisSettings
from arq.worker import Worker

from app.core.config import get_settings
from app.core.db import close_mysql_pool, init_mysql
from app.core.redis_client import close_redis_and_arq, init_arq_pool, init_redis_client

logger = structlog.get_logger()


BULK_JOB_TIMEOUT = 900  # 整章分块拆题可能要多次调用模型；巡检的 job_stale_seconds 需大于它


async def _init_resources() -> None:
    settings = get_settings()
    settings.validate_runtime_security()
    if settings.mysql_auto_init:
        await init_mysql()
    await init_redis_client()
    await init_arq_pool()


def build_bulk_worker(*, handle_signals: bool = False, burst: bool = False) -> Worker:
    """只消费 bulk 队列的 Worker（独立 Redis 连接：Worker.close() 会关掉自己的连接池）。"""
    settings = get_settings()
    return Worker(
        functions=[job_run],
        queue_name=settings.arq_bulk_queue_name,
        redis_settings=RedisSettings.from_dsn(settings.redis_url),
        max_jobs=settings.arq_bulk_max_jobs,
        job_timeout=BULK_JOB_TIMEOUT,
        keep_result=300,
        handle_signals=handle_signals,
        burst=burst,
    )


async def startup(ctx: dict) -> None:
    """Worker 启动时初始化 MySQL 与 Redis/ARQ 连接池；按配置在同进程内起 bulk 队列消费者。"""
    await _init_resources()
    if get_settings().arq_embedded_bulk_worker:
        bulk = build_bulk_worker()
        ctx["bulk_worker"] = bulk
        ctx["bulk_task"] = asyncio.create_task(bulk.async_run())
    logger.info("arq_worker_started", embedded_bulk=bool(ctx.get("bulk_worker")))


async def shutdown(ctx: dict) -> None:
    """Worker 退出时优雅关闭 bulk 消费者与连接池。"""
    bulk = ctx.pop("bulk_worker", None)
    task = ctx.pop("bulk_task", None)
    if bulk is not None:
        try:
            await bulk.close()
        except Exception as exc:
            logger.warning("bulk_worker_close_failed", error=str(exc))
    if task is not None:
        task.cancel()
        try:
            await task
        except (asyncio.CancelledError, Exception):
            pass
    await close_redis_and_arq()
    await close_mysql_pool()
    logger.info("arq_worker_stopped")


async def bulk_startup(ctx: dict) -> None:
    await _init_resources()
    logger.info("arq_bulk_worker_started")


async def bulk_shutdown(ctx: dict) -> None:
    await close_redis_and_arq()
    await close_mysql_pool()


async def job_run(ctx: dict, job_id: str) -> str:
    """V4.1 统一任务入口：study_jobs 里的状态机驱动（claim → 执行 → 成功 / 重试 / 死信）。"""
    from app.services import job_queue, study_service  # noqa: F401  import study_service 即注册处理器

    return await job_queue.execute(job_id)


async def cron_job_sweep(ctx: dict) -> dict:
    """V4.1 每 5 分钟巡检：卡死的 running 按一次失败处理、丢失的消息重投、补齐 per-user 积压窗口。"""
    from app.services import job_queue, study_service  # noqa: F401

    return await job_queue.sweep()


async def job_study_extract(
    ctx: dict, task_id: str, user_id: int, chapter_id: str, mode: str, granularity: str,
    requirements: str,
) -> bool:
    """V4.0：章节双轨拆题（忠实抽取 / 原文锚定拆解），结果进入解析预览。"""
    from app.services import study_service

    await study_service.run_extract_job(task_id, user_id, chapter_id, mode, granularity, requirements)
    return True


async def job_study_grade(ctx: dict, task_id: str, user_id: int, round_id: str) -> bool:
    """V4.0：整章交卷后按采分点批量批改。"""
    from app.services import study_service

    await study_service.run_grade_job(task_id, user_id, round_id)
    return True


async def cron_study_review_reminders(ctx: dict) -> int:
    """V4.0：每天 08:00（Asia/Shanghai）给开启提醒的用户发一封复习提醒。"""
    from app.services import study_service

    return await study_service.send_due_reminders()


async def cron_demo_cleanup(ctx: dict) -> int:
    """V4.1：每 30 分钟删除到期的一键体验账号（级联删除学习数据与上传文件）。"""
    from app.services import demo_service

    return await demo_service.purge_expired_demo_users()


class WorkerSettings:
    functions = [
        job_run,
        # V4.0 旧消息兼容：升级前已入队的任务仍能被消费
        job_study_extract,
        job_study_grade,
    ]
    cron_jobs = [
        # 容器 TZ=Asia/Shanghai（Dockerfile），arq cron 按本地时间触发
        cron(cron_study_review_reminders, hour=8, minute=0, second=0, run_at_startup=False),
        cron(cron_job_sweep, minute=set(range(0, 60, 5)), second=30, run_at_startup=False),
        cron(cron_demo_cleanup, minute={0, 30}, second=0, run_at_startup=True),
    ]
    on_startup = startup
    on_shutdown = shutdown
    redis_settings = RedisSettings.from_dsn(get_settings().redis_url)
    timezone = ZoneInfo("Asia/Shanghai")
    max_jobs = get_settings().arq_max_jobs
    job_timeout = 600  # V4.1 单章交互拆题按块多次调用模型，300s 偏紧
    keep_result = 300


class BulkWorkerSettings:
    """独立部署 bulk 队列消费者时使用（同时把 ARQ_EMBEDDED_BULK_WORKER 设为 false）。"""

    functions = [job_run]
    queue_name = get_settings().arq_bulk_queue_name
    on_startup = bulk_startup
    on_shutdown = bulk_shutdown
    redis_settings = RedisSettings.from_dsn(get_settings().redis_url)
    max_jobs = get_settings().arq_bulk_max_jobs
    job_timeout = BULK_JOB_TIMEOUT
    keep_result = 300
