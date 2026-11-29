"""V4.0 学习工作台路由（/api/v1/study/*）：仅做参数校验、JWT、ETag、限流，业务交给 study_service。"""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, File, Form, Request, UploadFile
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse, Response

from app.core.auth import get_current_user
from app.core.rate_limit import check_rate_limit_async
from app.models.common import ApiResponse
from app.models.study import (
    DraftRequest,
    ExtractRequest,
    FlagRequest,
    GranularityUpdateRequest,
    PreviewConfirmRequest,
    ReviewSettleRequest,
    StartRoundRequest,
)
from app.repositories import study_repository
from app.services import study_service

router = APIRouter(prefix="/study", tags=["study"])

_GRANULARITIES = {"coarse", "medium", "fine"}
_MODES = {"auto", "extract", "generate"}
_EXTRACT_SCOPES = {"first", "all", "none"}


def _ok(data=None) -> ApiResponse:
    return ApiResponse.success(data=jsonable_encoder(data))


# ------------------------------------------------------------------ 学习集


@router.get("/sets", response_model=ApiResponse)
async def list_sets(user_id: int = Depends(get_current_user)):
    return _ok({"items": await study_service.list_sets(user_id)})


@router.post("/sets/import", response_model=ApiResponse)
async def import_set(
    material: UploadFile = File(...),
    answer: Optional[UploadFile] = File(None),
    title: str = Form(""),
    mode: str = Form("auto"),
    granularity: Optional[str] = Form(None),
    requirements: str = Form(""),
    extract: str = Form("first"),
    user_id: int = Depends(get_current_user),
):
    await check_rate_limit_async(f"study:import:{user_id}", 10, 60, "导入过于频繁，请稍后再试")
    from app.core.exceptions import InvalidUploadError

    if mode not in _MODES:
        raise InvalidUploadError("解析模式不正确")
    if granularity is not None and granularity not in _GRANULARITIES:
        raise InvalidUploadError("拆题颗粒度不正确")
    if extract not in _EXTRACT_SCOPES:
        raise InvalidUploadError("解析范围不正确")
    answer_pair = None
    if answer is not None and answer.filename:
        answer_pair = (answer.filename, await answer.read())
    result = await study_service.import_set(
        user_id=user_id,
        material=(material.filename or "document.txt", await material.read()),
        answer=answer_pair,
        title=title[:200],
        mode=mode,
        granularity=granularity,
        requirements=requirements[:500],
        extract=extract,
    )
    return _ok(result)


@router.get("/sets/{set_id}", response_model=ApiResponse)
async def get_set(set_id: str, user_id: int = Depends(get_current_user)):
    return _ok(await study_service.get_set_detail(user_id, set_id))


@router.delete("/sets/{set_id}", response_model=ApiResponse)
async def delete_set(set_id: str, user_id: int = Depends(get_current_user)):
    await study_service.delete_set(user_id, set_id)
    return _ok()


# ------------------------------------------------------------------ 章节 / 解析预览


@router.get("/chapters/{chapter_id}")
async def get_chapter(chapter_id: str, request: Request, user_id: int = Depends(get_current_user)):
    body, etag = await study_service.get_chapter_for_study(user_id, chapter_id)
    headers = {"ETag": etag, "Cache-Control": "private, no-cache"}
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers=headers)
    return JSONResponse(content=_ok(body).model_dump(), headers=headers)


@router.post("/chapters/{chapter_id}/extract", response_model=ApiResponse)
async def extract_chapter(
    chapter_id: str, req: ExtractRequest, user_id: int = Depends(get_current_user)
):
    await check_rate_limit_async(f"study:extract:{user_id}", 20, 60, "解析请求过于频繁，请稍后再试")
    task_id = await study_service.start_extract(
        user_id, chapter_id, mode=req.mode, granularity=req.granularity, requirements=req.requirements
    )
    return _ok({"task_id": task_id})


@router.get("/chapters/{chapter_id}/preview", response_model=ApiResponse)
async def get_preview(chapter_id: str, user_id: int = Depends(get_current_user)):
    return _ok(await study_service.get_preview(user_id, chapter_id))


@router.put("/chapters/{chapter_id}/preview", response_model=ApiResponse)
async def save_preview(
    chapter_id: str, req: PreviewConfirmRequest, user_id: int = Depends(get_current_user)
):
    return _ok(await study_service.confirm_preview(user_id, chapter_id, req.questions))


@router.post("/chapters/{chapter_id}/preview/confirm", response_model=ApiResponse)
async def confirm_preview(chapter_id: str, user_id: int = Depends(get_current_user)):
    return _ok(await study_service.confirm_preview(user_id, chapter_id, None))


@router.get("/tasks/{task_id}", response_model=ApiResponse)
async def get_task(task_id: str, user_id: int = Depends(get_current_user)):
    return _ok(await study_service.get_task(user_id, task_id))


# ------------------------------------------------------------------ 分轮


@router.get("/chapters/{chapter_id}/rounds", response_model=ApiResponse)
async def list_rounds(chapter_id: str, user_id: int = Depends(get_current_user)):
    return _ok({"items": await study_service.list_rounds(user_id, chapter_id)})


@router.post("/chapters/{chapter_id}/rounds", response_model=ApiResponse)
async def start_round(
    chapter_id: str, req: StartRoundRequest, user_id: int = Depends(get_current_user)
):
    return _ok(await study_service.start_round(user_id, chapter_id, req.mode))


@router.get("/rounds/{round_id}", response_model=ApiResponse)
async def get_round(round_id: str, user_id: int = Depends(get_current_user)):
    return _ok(await study_service.get_round(user_id, round_id))


@router.put("/rounds/{round_id}/draft", response_model=ApiResponse)
async def save_draft(round_id: str, req: DraftRequest, user_id: int = Depends(get_current_user)):
    await check_rate_limit_async(f"study:draft:{user_id}", 60, 60, "草稿保存过于频繁")
    return _ok(await study_service.save_draft(user_id, round_id, req.answers))


@router.post("/rounds/{round_id}/submit", response_model=ApiResponse)
async def submit_round(round_id: str, req: DraftRequest, user_id: int = Depends(get_current_user)):
    await check_rate_limit_async(f"study:submit:{user_id}", 10, 60, "交卷过于频繁，请稍后再试")
    return _ok(await study_service.submit_round(user_id, round_id, req.answers))


@router.get("/rounds/{round_id}/report", response_model=ApiResponse)
async def round_report(round_id: str, user_id: int = Depends(get_current_user)):
    return _ok(await study_service.get_round_report(user_id, round_id))


@router.post("/rounds/{round_id}/answers/{question_uid}/flag", response_model=ApiResponse)
async def flag_answer(
    round_id: str, question_uid: str, req: FlagRequest, user_id: int = Depends(get_current_user)
):
    return _ok(await study_service.flag_answer(user_id, round_id, question_uid, req.flagged))


# ------------------------------------------------------------------ Anki 复习 / 概览 / 偏好


@router.get("/reviews/due", response_model=ApiResponse)
async def due_reviews(user_id: int = Depends(get_current_user)):
    return _ok(await study_service.due_reviews(user_id))


@router.post("/reviews/{question_uid}/grade-and-settle", response_model=ApiResponse)
async def grade_and_settle(
    question_uid: str, req: ReviewSettleRequest, user_id: int = Depends(get_current_user)
):
    if req.rating is None:
        await check_rate_limit_async(f"study:review:{user_id}", 30, 60, "批改请求过于频繁")
    return _ok(
        await study_service.grade_and_settle(user_id, question_uid, req.user_answer, req.rating)
    )


@router.get("/reviews/summary", response_model=ApiResponse)
async def review_summary(user_id: int = Depends(get_current_user)):
    return _ok(await study_service.summary(user_id))


@router.get("/preferences", response_model=ApiResponse)
async def get_preferences(user_id: int = Depends(get_current_user)):
    return _ok({"default_granularity": await study_repository.get_default_granularity(user_id)})


@router.put("/preferences", response_model=ApiResponse)
async def put_preferences(req: GranularityUpdateRequest, user_id: int = Depends(get_current_user)):
    await study_repository.set_default_granularity(user_id, req.default_granularity)
    return _ok({"default_granularity": req.default_granularity})
