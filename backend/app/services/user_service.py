"""用户服务"""

from __future__ import annotations

import httpx
import structlog

from app.core.auth import create_token
from app.core.config import get_settings
from app.core.exceptions import AuthenticationError, AuthorizationError
from app.models.user import LoginResponse, UserBrief, UserProfile
from app.repositories import study_repository, user_repository

logger = structlog.get_logger()

WX_CODE2SESSION_URL = "https://api.weixin.qq.com/sns/jscode2session"


async def wx_code_to_openid(code: str) -> str:
    """调用微信 jscode2session 获取 openid。"""
    settings = get_settings()
    if not settings.wechat_app_id or not settings.wechat_app_secret:
        raise AuthenticationError("微信登录未配置")

    try:
        async with httpx.AsyncClient(timeout=10) as client:
            resp = await client.get(
                WX_CODE2SESSION_URL,
                params={
                    "appid": settings.wechat_app_id,
                    "secret": settings.wechat_app_secret,
                    "js_code": code,
                    "grant_type": "authorization_code",
                },
            )
            data = resp.json()
    except httpx.HTTPError as exc:
        logger.error("wx_login_request_failed", error=str(exc), exc_info=True)
        raise AuthenticationError("微信登录服务暂时不可用，请稍后重试") from exc
    except ValueError as exc:
        logger.error("wx_login_invalid_response", error=str(exc), exc_info=True)
        raise AuthenticationError("微信登录失败，请重试") from exc

    if "openid" not in data:
        logger.error(
            "wx_login_failed",
            errcode=data.get("errcode"),
            errmsg=data.get("errmsg"),
            appid=settings.wechat_app_id,
        )
        raise AuthenticationError("微信登录失败，请重试")

    return data["openid"]


async def issue_login_response(user: dict) -> LoginResponse:
    """签发与微信登录完全一致的访问 JWT（邮箱登录复用）。"""
    token = create_token(user_id=user["id"], openid=user["openid"])
    return LoginResponse(
        token=token,
        user=UserBrief(
            id=user["id"],
            nickname=user["nickname"],
            avatar_url=user["avatar_url"],
            total_xp=user["total_xp"],
            streak_days=int(user.get("streak_days") or 0),
        ),
    )


async def handle_login(code: str) -> LoginResponse:
    """微信登录：code -> openid -> 查/建用户 -> JWT。"""
    openid = await wx_code_to_openid(code)

    user = await user_repository.find_user_by_openid(openid)
    if user is None:
        user = await user_repository.create_user(openid)

    return await issue_login_response(user)


async def handle_dev_login(dev_id: str, nickname: str) -> LoginResponse:
    """仅非生产环境用于 H5/本地测试的快捷登录，生产环境强制禁止。"""
    settings = get_settings()
    if settings.app_env == "production" or not settings.allow_dev_login:
        raise AuthorizationError("当前环境已禁用开发态登录")

    safe_openid = f"dev_{dev_id}"[:64]
    user = await user_repository.find_user_by_openid(safe_openid)
    if user is None:
        user = await user_repository.create_user(safe_openid)
        if nickname:
            await user_repository.update_user_profile(user["id"], nickname, None)
            user["nickname"] = nickname

    return await issue_login_response(user)


async def get_profile(user_id: int) -> UserProfile:
    """获取用户档案，含统计聚合。"""
    user = await user_repository.get_user_by_id(user_id)
    if user is None:
        raise AuthenticationError("用户不存在")

    stats = await study_repository.user_practice_stats(user_id)

    return UserProfile(
        id=user["id"],
        nickname=user["nickname"],
        avatar_url=user["avatar_url"],
        total_xp=user["total_xp"],
        streak_days=int(user.get("streak_days") or 0),
        quiz_count=stats["rounds_completed"],
        correct_count=stats["answers_passed"],
        average_accuracy=stats["average_accuracy"],
        email=user.get("email") or "",
        is_demo=bool(user.get("is_demo")),
        demo_expires_at=user.get("demo_expires_at"),
    )


async def update_profile(user_id: int, nickname: str | None, avatar_url: str | None) -> None:
    """更新用户档案。"""
    await user_repository.update_user_profile(user_id, nickname, avatar_url)
