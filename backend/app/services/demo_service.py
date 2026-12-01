"""V4.1「一键体验」：每次点击新建一个隔离的临时体验账号。

设计要点（防止公共体验号被乱改 / 刷爆额度）：
- 不共享账号：每次点击都建一个新用户（openid=demo_<随机>，is_demo=1），访客之间互相看不见；
- 短命：账号 DEMO_USER_TTL_HOURS（默认 24h）后到期，JWT 有效期与之相同，到期后 worker 每 30 分钟
  级联删除账号与全部学习数据、上传文件；体验登录时也顺手清理一小批，不依赖 worker 一定在跑；
- 限流：每 IP 每小时 DEMO_LOGIN_IP_HOURLY_LIMIT 个、全站每小时 DEMO_LOGIN_GLOBAL_HOURLY_LIMIT 个；
- AI 预算：体验账号每日 AI 调用上限 DEMO_LLM_DAILY_CALL_LIMIT（低于正式用户）；
- 开关：DEMO_LOGIN_ENABLED 默认 false，未开启时接口返回 403。
- 开箱即用：预置《学习方法指南》+ 一份已就绪的《示例：水的三态变化》学习集。
"""

from __future__ import annotations

import asyncio
import os
import secrets
import uuid
from datetime import datetime, timedelta, timezone

import structlog

from app.core.auth import create_token
from app.core.config import get_settings
from app.core.exceptions import AuthorizationError
from app.core.rate_limit import check_rate_limit_async
from app.models.study import ExtractedQuestion
from app.repositories import demo_repository
from app.repositories import study_repository as repo
from app.services import sample_material_service

logger = structlog.get_logger()

DEMO_NICKNAME = "体验访客"
MAX_TTL_HOURS = 7 * 24
LOGIN_PURGE_BATCH = 20


def _ttl_hours() -> int:
    return max(1, min(int(get_settings().demo_user_ttl_hours or 24), MAX_TTL_HOURS))


def _uid(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:16]}"


def _question_rows(questions: list[ExtractedQuestion]) -> list[dict]:
    rows = []
    for idx, q in enumerate(questions, start=1):
        rubrics = [{**r.model_dump(), "id": f"r{i}"} for i, r in enumerate(q.rubrics, start=1)]
        rows.append({
            "question_uid": _uid("q"), "order_index": idx, "stem": q.stem, "rubrics": rubrics,
            "standard_answer": q.standard_answer, "source_anchor": q.source_anchor,
            "source_origin": "extracted",
        })
    return rows


async def seed_sample_set(user_id: int) -> str:
    """预置一份已确认入库（ready）的示例学习集，返回 set_id。"""
    # 延迟导入：study_service 体量大，避免 auth 路由加载时引入循环依赖
    from app.services import study_service

    # V4.2 polish：示例讲义 / 答案按与导入页「用示例资料试一试」完全相同的字节入库（sha256 去重），
    # 预置学习集挂上这两个 file_id，之后再点「用示例资料试一试」命中 find_set_by_files，直接打开而不是再建一份。
    material_id, _, _ = await study_service._ingest_file(
        user_id, sample_material_service.SAMPLE_MATERIAL_FILENAME, sample_material_service.SAMPLE_MATERIAL.encode("utf-8")
    )
    answer_id, _, _ = await study_service._ingest_file(
        user_id, sample_material_service.SAMPLE_ANSWER_FILENAME, sample_material_service.SAMPLE_ANSWER.encode("utf-8")
    )
    set_id = _uid("set")
    chapter_id = _uid("ch")
    await repo.create_set_with_chapters(
        set_id=set_id, user_id=user_id, title=sample_material_service.SAMPLE_TITLE,
        source_mode="paired", is_starter=False, material_file_id=material_id, answer_file_id=answer_id,
        chapters=[{
            "chapter_id": chapter_id, "order_index": 1, "title": "水的三态变化",
            "handout_markdown": sample_material_service.SAMPLE_MATERIAL,
            "answer_text": sample_material_service.SAMPLE_ANSWER,
        }],
    )
    await repo.replace_questions(
        chapter_id=chapter_id, set_id=set_id, user_id=user_id, status="active",
        questions=_question_rows(sample_material_service.build_sample_questions()),
    )
    return set_id


async def demo_login(client_ip: str) -> dict:
    settings = get_settings()
    if not settings.demo_login_enabled:
        raise AuthorizationError("体验通道暂未开放，请用邮箱登录")

    await check_rate_limit_async(
        f"demo_login:ip:{client_ip}", settings.demo_login_ip_hourly_limit, 3600,
        "体验账号创建得太频繁了，请 1 小时后再试，或直接用邮箱登录",
    )
    await check_rate_limit_async(
        "demo_login:global", settings.demo_login_global_hourly_limit, 3600,
        "现在体验的人太多了，请稍后再试，或直接用邮箱登录",
    )

    try:  # 顺手清理一小批过期体验号；失败不影响本次登录
        await purge_expired_demo_users(limit=LOGIN_PURGE_BATCH)
    except Exception as exc:  # pragma: no cover - 防御性日志
        logger.warning("demo_purge_on_login_failed", error=str(exc))

    ttl = _ttl_hours()
    openid = f"demo_{secrets.token_hex(16)}"
    user = await demo_repository.create_demo_user(openid, DEMO_NICKNAME, ttl)
    try:
        # 延迟导入：study_service 体量大，避免 auth 路由加载时引入循环依赖
        from app.services import study_service

        await study_service.ensure_starter_guide(user["id"])
        await seed_sample_set(user["id"])
    except Exception:
        await demo_repository.delete_demo_users([user["id"]])
        raise

    expires_at = datetime.now(timezone.utc) + timedelta(hours=ttl)
    token = create_token(user["id"], openid, expire_minutes=ttl * 60, demo=True)
    logger.info("demo_user_created", user_id=user["id"], ttl_hours=ttl)
    return {
        "token": token,
        "user": {
            "id": user["id"], "nickname": user["nickname"], "avatar_url": "", "total_xp": 0,
            "streak_days": 0,
        },
        "demo": {
            "expires_at": expires_at.replace(microsecond=0).isoformat(),
            "ttl_hours": ttl,
            "llm_daily_limit": int(settings.demo_llm_daily_call_limit),
        },
    }


def _remove_files(paths: list[str]) -> int:
    removed = 0
    upload_root = os.path.realpath(get_settings().kb_upload_dir)
    for path in paths:
        real = os.path.realpath(path)
        # 只删上传目录里的文件，防止脏数据把路径指到别处
        if not real.startswith(upload_root + os.sep):
            continue
        try:
            os.remove(real)
            removed += 1
        except FileNotFoundError:
            continue
        except OSError as exc:  # pragma: no cover - 磁盘异常只记日志
            logger.warning("demo_file_remove_failed", path=real, error=str(exc))
    return removed


async def purge_expired_demo_users(limit: int = 200) -> int:
    """删除已到期的体验账号（级联删学习数据）及其上传文件；返回删除的账号数。"""
    ids = await demo_repository.list_expired_demo_users(limit)
    if not ids:
        return 0
    paths = await demo_repository.list_file_paths(ids)
    deleted = await demo_repository.delete_demo_users(ids)
    files = await asyncio.to_thread(_remove_files, paths)
    logger.info("demo_users_purged", users=deleted, files=files)
    return deleted


async def daily_llm_limit_for(user_id: int, default_limit: int) -> int:
    """体验账号用更低的每日 AI 调用上限（取两者较小值）；正式账号原样返回。"""
    if user_id <= 0 or not await demo_repository.is_demo_user(user_id):
        return default_limit
    demo_limit = int(get_settings().demo_llm_daily_call_limit or 0)
    if default_limit <= 0:
        return demo_limit
    return min(default_limit, demo_limit) if demo_limit > 0 else default_limit


async def ensure_not_demo(user_id: int, action: str) -> None:
    """V4.4：体验账号是公开演示用的，只能做题 / 批改 / 复习，不能往站点里放东西或删东西。

    统一 403 + 4031（DEMO_LOCKED）；文案里不出现任何注册 / 登录引导（体验界面不做转化提示）。
    """
    if await demo_repository.is_demo_user(user_id):
        raise AuthorizationError(f"体验账号不能{action}", AuthorizationError.DEMO_LOCKED)
