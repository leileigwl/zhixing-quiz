"""V4.2：体验账号「用邮箱注册」= 原地升级，学习集和练习进度都留下。

流程（前端在体验账号状态下走邮箱验证码）：
1. 只接受体验账号（is_demo=1）的 JWT；正式账号调用返回 403 / 4032；
2. 每个体验账号每小时最多 UPGRADE_HOURLY_LIMIT 次尝试（另有验证码本身的每 IP 校验限流、每码 5 次）；
3. 先校验并作废邮箱验证码（证明邮箱是本人的）；
4. 邮箱还没有账号 → UPDATE 当前体验账号：绑邮箱、is_demo=0、清到期时间，签发正式 JWT（result=upgraded）；
5. 邮箱已有账号 → 不合并、不改动任何一边的数据，返回已有账号的登录凭证（result=existing_account），
   由前端问用户「去已有账号（体验数据不会带过去）/ 留在体验账号」。
"""

from __future__ import annotations

import pymysql
import structlog

from app.core.exceptions import AuthenticationError, AuthorizationError
from app.core.rate_limit import check_rate_limit_async
from app.repositories import demo_repository, user_repository
from app.services import email_otp_service, mail_service, user_service

logger = structlog.get_logger()

UPGRADE_HOURLY_LIMIT = 10
_DUPLICATE_ENTRY_ERRNO = 1062

MSG_NOT_DEMO = "你已经是正式账号了，不需要再注册"
MSG_EXISTING = "这个邮箱已经有账号了。体验账号里的学习集不会合并过去。"
MSG_UPGRADED = "注册好了，体验时的学习集和进度都留下了"


async def upgrade_demo_account(user_id: int, raw_email: str, raw_code: str, client_ip: str) -> dict:
    if not await demo_repository.is_demo_user(user_id):
        raise AuthorizationError(MSG_NOT_DEMO, AuthorizationError.NOT_DEMO)
    await check_rate_limit_async(
        f"demo:upgrade:user:{user_id}",
        max_requests=UPGRADE_HOURLY_LIMIT,
        window_seconds=3600,
        message="尝试太多次了，请过一会儿再试",
    )
    email = await email_otp_service.consume_code(raw_email, raw_code, client_ip)

    existing = await user_repository.find_user_by_email(email)
    if existing is None:
        try:
            upgraded = await user_repository.upgrade_demo_user(
                user_id, email, email_otp_service.email_openid(email)
            )
        except pymysql.err.IntegrityError as exc:
            if not (exc.args and exc.args[0] == _DUPLICATE_ENTRY_ERRNO):
                raise
            # 校验验证码到写库之间，同一邮箱被别处注册了：按「已有账号」处理
            existing = await user_repository.find_user_by_email(email)
            if existing is None:
                raise
        else:
            if upgraded is None:
                # 校验期间体验账号被清理了
                raise AuthenticationError("体验账号已经结束了", AuthenticationError.DEMO_EXPIRED)
            logger.info("demo_user_upgraded", user_id=user_id, to=mail_service.mask_email(email))
            login = await user_service.issue_login_response(upgraded)
            return {"result": "upgraded", "message": MSG_UPGRADED, **login.model_dump()}

    logger.info("demo_upgrade_existing_account", demo_user_id=user_id, user_id=existing["id"])
    login = await user_service.issue_login_response(existing)
    return {"result": "existing_account", "message": MSG_EXISTING, **login.model_dump()}
