"""用户相关数据模型（V2 扩展连续打卡天数与历史领域/来源标识）"""

from typing import Optional

from pydantic import BaseModel, Field


class LoginRequest(BaseModel):
    code: str = Field(min_length=1, description="wx.login() 返回的 code")


class DevLoginRequest(BaseModel):
    dev_id: str = Field(
        default="dev_local_user",
        min_length=1,
        max_length=48,
        description="仅非生产环境用于 H5/本地测试的账号标识",
    )
    nickname: str = Field(
        default="知行体验官",
        min_length=1,
        max_length=40,
        description="本地测试用户昵称",
    )


class LoginResponse(BaseModel):
    token: str
    user: "UserBrief"


class UserBrief(BaseModel):
    id: int
    nickname: str
    avatar_url: str
    total_xp: int
    streak_days: int = 0


class UserProfile(BaseModel):
    id: int
    nickname: str
    avatar_url: str
    total_xp: int
    streak_days: int = 0
    quiz_count: int
    correct_count: int
    average_accuracy: int
    # V4.2：前端据此决定「我的」显示偏好 / 提醒还是「注册后可设置」卡片
    email: str = ""
    is_demo: bool = False
    demo_expires_at: Optional[str] = None


class UpdateProfileRequest(BaseModel):
    nickname: Optional[str] = Field(default=None, max_length=100)
    avatar_url: Optional[str] = Field(default=None, max_length=500)


class EmailSendCodeRequest(BaseModel):
    email: str = Field(min_length=3, max_length=320, description="登录邮箱")


class EmailVerifyRequest(BaseModel):
    email: str = Field(min_length=3, max_length=320, description="登录邮箱")
    code: str = Field(min_length=1, max_length=12, description="6 位邮箱验证码")
