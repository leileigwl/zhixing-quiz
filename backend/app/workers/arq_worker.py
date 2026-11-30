"""独立 ARQ Worker 进程入口（V4.0）：章节拆题、整章批改、每日复习提醒"""

from __future__ import annotations

from zoneinfo import ZoneInfo

import structlog
from arq import cron
from arq.connections import RedisSettings

from app.core.config import get_settings
from app.core.db import close_mysql_pool, init_mysql
from app.core.redis_client import close_redis_and_arq, init_arq_pool, init_redis_client

logger = structlog.get_logger()


async def startup(ctx: dict) -> None:
    """Worker 启动时初始化 MySQL 与 Redis/ARQ 连接池。"""
    settings = get_settings()
    settings.validate_runtime_security()
    if settings.mysql_auto_init:
        await init_mysql()
    await init_redis_client()
    await init_arq_pool()
    logger.info("arq_worker_started")


async def shutdown(ctx: dict) -> None:
    """Worker 退出时优雅关闭连接池。"""
    await close_redis_and_arq()
    await close_mysql_pool()
    logger.info("arq_worker_stopped")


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
        job_study_extract,
        job_study_grade,
    ]
    cron_jobs = [
        # 容器 TZ=Asia/Shanghai（Dockerfile），arq cron 按本地时间触发
        cron(cron_study_review_reminders, hour=8, minute=0, second=0, run_at_startup=False),
        cron(cron_demo_cleanup, minute={0, 30}, second=0, run_at_startup=True),
    ]
    on_startup = startup
    on_shutdown = shutdown
    redis_settings = RedisSettings.from_dsn(get_settings().redis_url)
    timezone = ZoneInfo("Asia/Shanghai")
    max_jobs = 10
    job_timeout = 300
    keep_result = 300
