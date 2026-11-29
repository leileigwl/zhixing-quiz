"""FastAPI 应用入口"""

import os
from contextlib import asynccontextmanager

import structlog
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from app.api.v1.routes import auth, health, knowledge, mastery, quiz, report, reviews, study, user
from app.core.config import get_settings
from app.core.db import close_mysql_pool, init_mysql, recover_stale_jobs
from app.core.exceptions import (
    AuthenticationError,
    AuthorizationError,
    ContentFilterError,
    InvalidUploadError,
    KnowledgeBaseError,
    QuizGenerationError,
    RateLimitError,
    ReportGenerationError,
    ResourceNotFoundError,
    ServiceUnavailableError,
    VerificationCodeError,
)
from app.core.redis_client import close_redis_and_arq, init_arq_pool, init_redis_client
from app.models.common import ApiResponse

logger = structlog.get_logger()


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    settings.validate_runtime_security()
    if settings.app_env == "production" and not settings.smtp_configured:
        logger.warning(
            "email_login_disabled",
            reason="SMTP 未配置，生产环境 /api/v1/auth/email/* 将返回 503",
        )
    logger.info(
        "app_starting",
        env=settings.app_env,
        host=settings.app_host,
        port=settings.app_port,
    )
    if settings.mysql_auto_init:
        await init_mysql()
        await recover_stale_jobs()
    await init_redis_client()
    await init_arq_pool()
    yield
    await close_redis_and_arq()
    await close_mysql_pool()
    logger.info("app_shutting_down")


app = FastAPI(
    title="知行快刷（ZhiXing Quiz）API",
    version="0.1.0",
    lifespan=lifespan,
)

settings = get_settings()

# CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.get_cors_origins_list(),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# 静态托管目录（用于在未配置腾讯云 COS 时提供配图访问）
if settings.allow_local_image_fallback:
    os.makedirs(settings.local_image_dir, exist_ok=True)
    app.mount(
        "/static/quiz-images",
        StaticFiles(directory=settings.local_image_dir),
        name="quiz-images",
    )

# 注册路由
app.include_router(health.router, prefix="/api/v1")
app.include_router(quiz.router, prefix="/api/v1")
app.include_router(report.router, prefix="/api/v1")
app.include_router(user.router, prefix="/api/v1")
app.include_router(auth.router, prefix="/api/v1")
app.include_router(knowledge.router, prefix="/api/v1")
app.include_router(mastery.router, prefix="/api/v1")
app.include_router(reviews.router, prefix="/api/v1")
app.include_router(study.router, prefix="/api/v1")


# 全局异常处理
@app.exception_handler(AuthenticationError)
async def auth_error_handler(request: Request, exc: AuthenticationError):
    return JSONResponse(
        status_code=401,
        content=ApiResponse.error(code=4010, message=str(exc)).model_dump(),
    )


@app.exception_handler(AuthorizationError)
async def authz_error_handler(request: Request, exc: AuthorizationError):
    return JSONResponse(
        status_code=403,
        content=ApiResponse.error(code=4003, message=str(exc)).model_dump(),
    )


@app.exception_handler(RateLimitError)
async def rate_limit_handler(request: Request, exc: RateLimitError):
    return JSONResponse(
        status_code=429,
        content=ApiResponse.error(code=4290, message=str(exc)).model_dump(),
    )


@app.exception_handler(VerificationCodeError)
async def verification_code_handler(request: Request, exc: VerificationCodeError):
    # 注意：使用 400 + 4011~4013，避免前端把验证码错误当作 4010 触发静默重登
    return JSONResponse(
        status_code=400,
        content=ApiResponse.error(code=exc.code, message=str(exc)).model_dump(),
    )


@app.exception_handler(ServiceUnavailableError)
async def service_unavailable_handler(request: Request, exc: ServiceUnavailableError):
    return JSONResponse(
        status_code=503,
        content=ApiResponse.error(code=5030, message=str(exc)).model_dump(),
    )


@app.exception_handler(ContentFilterError)
async def content_filter_handler(request: Request, exc: ContentFilterError):
    return JSONResponse(
        status_code=400,
        content=ApiResponse.error(code=4000, message=str(exc)).model_dump(),
    )


@app.exception_handler(QuizGenerationError)
async def quiz_error_handler(request: Request, exc: QuizGenerationError):
    return JSONResponse(
        status_code=500,
        content=ApiResponse.error(code=5001, message=str(exc)).model_dump(),
    )


@app.exception_handler(ReportGenerationError)
async def report_error_handler(request: Request, exc: ReportGenerationError):
    return JSONResponse(
        status_code=500,
        content=ApiResponse.error(code=5002, message=str(exc)).model_dump(),
    )


@app.exception_handler(InvalidUploadError)
async def invalid_upload_handler(request: Request, exc: InvalidUploadError):
    return JSONResponse(
        status_code=400,
        content=ApiResponse.error(code=4002, message=str(exc)).model_dump(),
    )


@app.exception_handler(KnowledgeBaseError)
async def knowledge_base_error_handler(request: Request, exc: KnowledgeBaseError):
    return JSONResponse(
        status_code=400,
        content=ApiResponse.error(code=4001, message=str(exc)).model_dump(),
    )


@app.exception_handler(ResourceNotFoundError)
async def resource_not_found_handler(request: Request, exc: ResourceNotFoundError):
    return JSONResponse(
        status_code=404,
        content=ApiResponse.error(code=4004, message=str(exc)).model_dump(),
    )


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    """兜底异常处理：避免暴露内部堆栈给客户端，同时记录完整错误日志。"""
    logger.error(
        "unhandled_exception",
        path=request.url.path,
        method=request.method,
        error=str(exc),
        exc_info=True,
    )
    return JSONResponse(
        status_code=500,
        content=ApiResponse.error(code=5000, message="服务器内部错误，请稍后重试").model_dump(),
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "app.main:app",
        host=settings.app_host,
        port=settings.app_port,
        reload=settings.app_debug,
    )
