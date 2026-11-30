"""用户路由"""

from fastapi import APIRouter, Depends, File, UploadFile

from app.core.auth import get_current_user
from app.models.common import ApiResponse
from app.models.user import DevLoginRequest, LoginRequest, UpdateProfileRequest
from app.services import avatar_service, demo_service, user_service

router = APIRouter(prefix="/user", tags=["user"])


@router.post("/login", response_model=ApiResponse)
async def login(req: LoginRequest):
    """微信小程序 code 登录并签发 JWT。"""
    result = await user_service.handle_login(req.code)
    return ApiResponse.success(data=result.model_dump())


@router.post("/dev-login", response_model=ApiResponse)
async def dev_login(req: DevLoginRequest):
    """仅非生产环境用于 H5/本地测试的快捷登录，生产环境强制返回 403。"""
    result = await user_service.handle_dev_login(req.dev_id, req.nickname)
    return ApiResponse.success(data=result.model_dump())


@router.get("/profile", response_model=ApiResponse)
async def get_profile(user_id: int = Depends(get_current_user)):
    result = await user_service.get_profile(user_id)
    return ApiResponse.success(data=result.model_dump())


@router.put("/profile", response_model=ApiResponse)
async def update_profile(
    req: UpdateProfileRequest,
    user_id: int = Depends(get_current_user),
):
    await user_service.update_profile(user_id, req.nickname, req.avatar_url)
    return ApiResponse.success()


@router.post("/avatar", response_model=ApiResponse)
async def upload_avatar(
    file: UploadFile = File(...),
    user_id: int = Depends(get_current_user),
):
    """上传头像图片（multipart，字段名 file）；返回新的 avatar_url 并已写回档案。"""
    # 体验账号不能上传头像：头像是公开可访问的静态文件，临时账号不应往站点上放图片
    await demo_service.ensure_not_demo(user_id, "上传头像")
    # 多读 1 字节即可判断是否超限，避免把超大文件整个读进内存
    data = await file.read(avatar_service.AVATAR_MAX_BYTES + 1)
    url = await avatar_service.upload_avatar(user_id, data)
    return ApiResponse.success(data={"avatar_url": url})
