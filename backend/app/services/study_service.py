"""V4.0 学习工作台编排服务：导入 → 目录切分 → 双轨解析预览 → 分轮盲答 → 采分点批改 → 重错/SM-2。"""

from __future__ import annotations

import asyncio
import os
import uuid
from datetime import datetime
from typing import Any, Optional

import structlog

from app.agent import budget as llm_budget
from app.agent import llm_cache
from app.core.config import get_settings
from app.core.exceptions import (
    InvalidUploadError,
    KnowledgeBaseError,
    ResourceNotFoundError,
    ServiceUnavailableError,
)
from app.core.redis_client import (
    cache_delete,
    cache_get_json,
    cache_set_json,
    get_arq_pool,
    get_redis,
)
from app.llm import study_llm
from app.models.study import (
    ExtractedQuestion,
    PreviewQuestionEdit,
    ReviewCardState,
    RubricGradeResult,
    RubricItem,
)
from app.repositories import study_repository as repo
from app.services import (
    anchor_service,
    grading_service,
    outline_splitter_service,
    qa_parser_service,
    round_logic,
    starter_guide_service,
    study_sm2,
)
from app.services.document_loader_service import SUPPORTED_FILE_TYPES, load_full_text, sha256_hex

logger = structlog.get_logger()

DEFAULT_PRESELECT_CHAPTERS = 2
CHAPTER_CACHE_TTL = 3600
MAX_CHAPTERS_PER_SET = 300
_background: set[asyncio.Task] = set()


def chapter_cache_key(chapter_id: str) -> str:
    return f"zx:v4:chapter:{chapter_id}"


async def invalidate_chapter_cache(*chapter_ids: str) -> None:
    for chapter_id in chapter_ids:
        await cache_delete(chapter_cache_key(chapter_id))


def _uid(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:16]}"


def _now() -> datetime:
    return datetime.now().replace(microsecond=0)


def _spawn(coro) -> None:
    task = asyncio.create_task(coro)
    _background.add(task)
    task.add_done_callback(_background.discard)


async def _dispatch(job_name: str, runner, *args) -> None:
    """ARQ 可用时入队，否则进程内后台执行（本地开发 / 单测）。"""
    settings = get_settings()
    pool = get_arq_pool()
    if settings.enable_arq_queue and pool is not None:
        await pool.enqueue_job(job_name, *args, _job_id=f"study:{args[0]}")
    else:
        _spawn(runner(*args))


# ------------------------------------------------------------------ 上传校验 / 文件


def _sanitize_filename(filename: str) -> str:
    base = os.path.basename((filename or "").strip())
    cleaned = "".join(ch for ch in base if ord(ch) >= 32 and ch not in ("\x7f", "<", ">"))
    return (cleaned or "document.txt")[:180]


def _file_type(filename: str) -> str:
    return os.path.splitext(filename)[1].lstrip(".").lower()


def _write_file(path: str, content: bytes) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(content)


async def _ingest_file(user_id: int, filename: str, content: bytes) -> tuple[str, str, str]:
    """校验 + SHA-256 去重 + 全文解析。返回 (file_id, 展示名, 全文)。"""
    settings = get_settings()
    name = _sanitize_filename(filename)
    ftype = _file_type(name)
    if ftype not in SUPPORTED_FILE_TYPES:
        raise InvalidUploadError(f"不支持的文件格式：{ftype or '未知'}，仅支持 PDF / Word / Markdown / 文本")
    if not content:
        raise InvalidUploadError("上传文件不能为空")
    if len(content) > settings.kb_max_file_size_mb * 1024 * 1024:
        raise InvalidUploadError(f"文件大小超过限制（最大 {settings.kb_max_file_size_mb}MB）")

    digest = sha256_hex(content)
    cached = await repo.find_file_by_sha(user_id, digest)
    if cached:
        logger.info("study_upload_dedup_hit", user_id=user_id, sha256=digest[:12])
        return cached["file_id"], name, cached["parsed_text"]

    file_id = _uid("file")
    path = os.path.join(settings.kb_upload_dir, "study", str(user_id), f"{file_id}.{ftype}")
    await asyncio.to_thread(_write_file, path, content)
    try:
        text = await asyncio.to_thread(load_full_text, path, ftype)
    except ValueError as exc:
        raise KnowledgeBaseError(str(exc)) from exc
    await repo.create_file(file_id, user_id, digest, name, ftype, len(content), path, text)
    return file_id, name, text


def _serialize_questions(questions: list[ExtractedQuestion]) -> str:
    blocks = []
    for q in questions:
        rubric_lines = "\n".join(f"- {r.text}" for r in q.rubrics)
        blocks.append(f"问：{q.stem}\n答：{q.standard_answer}\n采分点：\n{rubric_lines}")
    return "\n\n".join(blocks)


def _align_answers(material_chapters: list, answer_text: str) -> list[Optional[str]]:
    """把配套答案文档分配到各章节。"""
    n = len(material_chapters)
    if n == 1:
        return [answer_text]
    answer_chapters = outline_splitter_service.split_outline(answer_text, fallback_title="答案")
    if len(answer_chapters) == n:
        return [c.text for c in answer_chapters]
    parsed = qa_parser_service.parse_qa_document(answer_text)
    if parsed:
        buckets: list[list[ExtractedQuestion]] = [[] for _ in range(n)]
        texts = [c.text for c in material_chapters]
        for q in parsed:
            idx = anchor_service.best_chapter_index(texts, f"{q.stem}\n{q.standard_answer}")
            buckets[idx].append(q)
        return [_serialize_questions(b) if b else None for b in buckets]
    return [answer_text] * n


# ------------------------------------------------------------------ 学习方法指南


async def ensure_starter_guide(user_id: int) -> bool:
    """首次进入时预置《学习方法指南》（只预置一次，删除后不再自动重建）。"""
    if not await repo.claim_starter_seed(user_id):
        return False
    guide = starter_guide_service.build_starter_guide()
    set_id = _uid("set")
    chapters = []
    for idx, ch in enumerate(guide.chapters, start=1):
        chapters.append({
            "chapter_id": _uid("ch"), "order_index": idx, "title": ch.title,
            "handout_markdown": ch.handout_markdown, "answer_text": None,
        })
    await repo.create_set_with_chapters(
        set_id=set_id, user_id=user_id, title=guide.title, source_mode="starter_guide",
        is_starter=True, material_file_id=None, answer_file_id=None, chapters=chapters,
    )
    for meta, ch in zip(chapters, guide.chapters, strict=True):
        await repo.replace_questions(
            chapter_id=meta["chapter_id"], set_id=set_id, user_id=user_id, status="active",
            questions=_question_rows(ch.questions, "extracted"),
        )
    logger.info("study_starter_guide_seeded", user_id=user_id, set_id=set_id)
    return True


def _question_rows(questions: list[ExtractedQuestion], origin: str) -> list[dict]:
    rows = []
    for idx, q in enumerate(questions, start=1):
        rubrics = []
        for r_idx, r in enumerate(q.rubrics, start=1):
            rubrics.append({**r.model_dump(), "id": f"r{r_idx}"})
        rows.append({
            "question_uid": _uid("q"), "order_index": idx, "stem": q.stem, "rubrics": rubrics,
            "standard_answer": q.standard_answer, "source_anchor": q.source_anchor,
            "source_origin": origin,
        })
    return rows


# ------------------------------------------------------------------ 导入


async def import_set(
    *, user_id: int, material: tuple[str, bytes], answer: Optional[tuple[str, bytes]] = None,
    title: str = "", mode: str = "auto", granularity: Optional[str] = None, requirements: str = "",
    extract: str = "first",
) -> dict:
    material_id, material_name, material_text = await _ingest_file(user_id, *material)
    answer_id, answer_text = None, None
    if answer is not None:
        answer_id, _, answer_text = await _ingest_file(user_id, *answer)

    fallback_title = title.strip() or os.path.splitext(material_name)[0] or "未命名学习集"
    outline = outline_splitter_service.split_outline(material_text, fallback_title=fallback_title)
    if len(outline) > MAX_CHAPTERS_PER_SET:
        raise KnowledgeBaseError(f"章节过多（{len(outline)} 章），单个学习集最多 {MAX_CHAPTERS_PER_SET} 章")
    answers = _align_answers(outline, answer_text) if answer_text else [None] * len(outline)

    if answer_text:
        source_mode = "paired"
    elif len(outline) == 1:
        source_mode = "single_article"
    else:
        source_mode = "book_mixed"

    set_id = _uid("set")
    chapters = [
        {"chapter_id": _uid("ch"), "order_index": c.order_index, "title": c.title,
         "handout_markdown": c.text, "answer_text": a}
        for c, a in zip(outline, answers, strict=True)
    ]
    await repo.create_set_with_chapters(
        set_id=set_id, user_id=user_id, title=fallback_title[:255], source_mode=source_mode,
        is_starter=False, material_file_id=material_id, answer_file_id=answer_id, chapters=chapters,
    )

    granularity = granularity or await repo.get_default_granularity(user_id)
    if extract == "all":
        selected = chapters
    elif extract == "none":
        selected = []
    else:
        selected = chapters[:DEFAULT_PRESELECT_CHAPTERS]
    task_ids = []
    for ch in selected:
        task_ids.append(
            await start_extract(user_id, ch["chapter_id"], mode=mode, granularity=granularity,
                                requirements=requirements)
        )
    return {
        "set_id": set_id,
        "title": fallback_title[:255],
        "source_mode": source_mode,
        "chapters": [
            {"chapter_id": c["chapter_id"], "order_index": c["order_index"], "title": c["title"],
             "char_count": len(c["handout_markdown"]),
             "extract_status": "extracting" if c in selected else "outlined"}
            for c in chapters
        ],
        "task_ids": task_ids,
    }


# ------------------------------------------------------------------ 拆题


async def start_extract(
    user_id: int, chapter_id: str, *, mode: str = "auto", granularity: Optional[str] = None,
    requirements: str = "",
) -> str:
    chapter = await repo.get_chapter(user_id, chapter_id)
    if chapter is None:
        raise ResourceNotFoundError("章节不存在")
    if not await repo.claim_chapter_for_extract(chapter_id, user_id):
        raise KnowledgeBaseError("该章节正在解析或已确认入库")
    await invalidate_chapter_cache(chapter_id)
    granularity = granularity or await repo.get_default_granularity(user_id)
    task_id = _uid("task")
    await repo.create_task(task_id, user_id, "extract_chapter", chapter_id, 1)
    await _dispatch("job_study_extract", run_extract_job, task_id, user_id, chapter_id, mode,
                    granularity, requirements)
    return task_id


def _deterministic_questions(chapter: dict, mode: str) -> list[ExtractedQuestion]:
    if chapter.get("answer_text"):
        return qa_parser_service.parse_qa_document(chapter["answer_text"])
    if mode in ("auto", "extract"):
        return qa_parser_service.parse_qa_document(chapter["handout_markdown"])
    return []


async def run_extract_job(
    task_id: str, user_id: int, chapter_id: str, mode: str, granularity: str, requirements: str
) -> None:
    await repo.update_task(task_id, status="running", message="正在解析章节")
    try:
        chapter = await repo.get_chapter(user_id, chapter_id)
        if chapter is None:
            raise ResourceNotFoundError("章节不存在")
        questions = _deterministic_questions(chapter, mode)
        origin = "extracted"
        if not questions:
            llm = study_llm.get_study_llm()
            if llm is None:
                raise ServiceUnavailableError(
                    "未配置 AI 模型：纯文章拆题需要先配置 LLM_API_KEY；也可以上传带「问/答/采分点」的配套答案文档"
                )
            if not await _consume_budget(user_id):
                raise ServiceUnavailableError("今天的 AI 调用次数已用完，明天再来，或上传带「问/答」的配套答案文档（不消耗 AI 额度）")
            track = "extract" if (chapter.get("answer_text") or mode == "extract") else "generate"
            result = await study_llm.run_extraction(
                llm, track, chapter["handout_markdown"], chapter.get("answer_text"), granularity,
                requirements,
            )
            questions, origin = result.questions, result.source_origin
        for q in questions:
            if not q.source_anchor or q.source_anchor not in chapter["handout_markdown"]:
                q.source_anchor = anchor_service.best_anchor(
                    chapter["handout_markdown"], q.standard_answer
                )
        await repo.replace_questions(
            chapter_id=chapter_id, set_id=chapter["set_id"], user_id=user_id, status="preview",
            questions=_question_rows(questions, origin),
        )
        await repo.update_chapter_extract_state(
            chapter_id, "preview", mode=mode, granularity=granularity, prompt=requirements[:500] or None,
        )
        await invalidate_chapter_cache(chapter_id)
        await repo.update_task(task_id, status="completed", done=1,
                               message=f"已解析出 {len(questions)} 道题，等待确认")
    except Exception as exc:  # 任务失败要落库，不能让章节卡在 extracting
        message = str(exc) if isinstance(exc, (ServiceUnavailableError, ValueError, KnowledgeBaseError,
                                                ResourceNotFoundError)) else "解析失败，请稍后重试"
        logger.warning("study_extract_failed", chapter_id=chapter_id, error=str(exc))
        await repo.update_chapter_extract_state(chapter_id, "failed", error=message[:500])
        await invalidate_chapter_cache(chapter_id)
        await repo.update_task(task_id, status="failed", message="解析失败", error=message)


async def get_preview(user_id: int, chapter_id: str) -> dict:
    chapter = await _require_chapter(user_id, chapter_id)
    status = "active" if chapter["extract_status"] == "ready" else "preview"
    questions = await repo.list_questions(user_id, chapter_id, status=status)
    return {
        "chapter_id": chapter_id,
        "title": chapter["title"],
        "extract_status": chapter["extract_status"],
        "extract_error": chapter.get("extract_error"),
        "handout_markdown": chapter["handout_markdown"],
        "questions": [_full_question(q) for q in questions],
        "rubric_total": sum(len(q["rubrics"]) for q in questions),
    }


async def confirm_preview(
    user_id: int, chapter_id: str, edits: Optional[list[PreviewQuestionEdit]] = None
) -> dict:
    chapter = await _require_chapter(user_id, chapter_id)
    if chapter["extract_status"] not in ("preview", "ready"):
        raise KnowledgeBaseError("章节尚未解析完成，无法确认")
    if edits is None:
        current = await repo.list_questions(user_id, chapter_id, status="preview")
        if not current:
            raise KnowledgeBaseError("没有可确认的题目")
        rows = [
            {**q, "order_index": i} for i, q in enumerate(current, start=1)
        ]
        keep = True
    else:
        existing = {
            q["question_uid"]
            for status in ("preview", "active")
            for q in await repo.list_questions(user_id, chapter_id, status=status)
        }
        rows = []
        for idx, edit in enumerate(edits, start=1):
            uid = edit.question_uid if edit.question_uid in existing else _uid("q")
            rubrics = [
                {**r.model_dump(), "id": f"r{r_idx}"} for r_idx, r in enumerate(edit.rubrics, start=1)
            ]
            rows.append({
                "question_uid": uid, "order_index": idx, "stem": edit.stem.strip(),
                "rubrics": rubrics, "standard_answer": edit.standard_answer.strip(),
                "source_anchor": edit.source_anchor, "source_origin": "extracted",
            })
        keep = True
    await repo.replace_questions(
        chapter_id=chapter_id, set_id=chapter["set_id"], user_id=user_id, status="active",
        questions=rows, keep_uids=keep,
    )
    await invalidate_chapter_cache(chapter_id)
    return {"chapter_id": chapter_id, "extract_status": "ready", "question_count": len(rows)}


# ------------------------------------------------------------------ 学习集 / 章节读取


async def list_sets(user_id: int) -> list[dict]:
    await ensure_starter_guide(user_id)
    rows = await repo.list_sets(user_id)
    return [
        {**r, "is_starter": bool(r["is_starter"]), "ready_chapters": int(r["ready_chapters"]),
         "error_count": int(r["error_count"])}
        for r in rows
    ]


async def get_set_detail(user_id: int, set_id: str) -> dict:
    info = await repo.get_set(user_id, set_id)
    if info is None:
        raise ResourceNotFoundError("学习集不存在")
    chapters = await repo.list_chapters(user_id, set_id)
    info = {k: v for k, v in info.items() if k != "user_id"}
    info["is_starter"] = bool(info["is_starter"])
    return {**info, "chapters": chapters}


async def delete_set(user_id: int, set_id: str) -> None:
    chapter_ids = await repo.list_chapter_ids(user_id, set_id)
    await invalidate_chapter_cache(*chapter_ids)
    if not await repo.delete_set(user_id, set_id):
        raise ResourceNotFoundError("学习集不存在")


async def _require_chapter(user_id: int, chapter_id: str) -> dict:
    chapter = await repo.get_chapter(user_id, chapter_id)
    if chapter is None:
        raise ResourceNotFoundError("章节不存在")
    return chapter


def chapter_etag(chapter: dict) -> str:
    return f'W/"{chapter["chapter_id"]}-{chapter["etag_version"]}"'


async def get_chapter_for_study(user_id: int, chapter_id: str) -> tuple[dict, str]:
    """阶段①读讲义：只返回讲义与题干骨架，绝不返回标准答案 / 采分点。

    Redis 缓存（带 user_id 校验与 ETag），任何解析 / 确认 / 删除都会主动失效。
    """
    cached = await cache_get_json(chapter_cache_key(chapter_id))
    if isinstance(cached, dict) and cached.get("user_id") == user_id and cached.get("etag"):
        return cached["body"], cached["etag"]
    chapter = await _require_chapter(user_id, chapter_id)
    questions = (
        await repo.list_questions(user_id, chapter_id) if chapter["extract_status"] == "ready" else []
    )
    body = {
        "chapter_id": chapter_id,
        "set_id": chapter["set_id"],
        "set_title": chapter["set_title"],
        "title": chapter["title"],
        "order_index": chapter["order_index"],
        "extract_status": chapter["extract_status"],
        "handout_markdown": chapter["handout_markdown"],
        "questions": [
            {"question_uid": q["question_uid"], "order_index": q["order_index"], "stem": q["stem"],
             "rubric_count": len(q["rubrics"])}
            for q in questions
        ],
    }
    etag = chapter_etag(chapter)
    await cache_set_json(
        chapter_cache_key(chapter_id), {"user_id": user_id, "etag": etag, "body": body},
        ttl_seconds=CHAPTER_CACHE_TTL,
    )
    return body, etag


def _full_question(q: dict) -> dict:
    return {
        "question_uid": q["question_uid"], "order_index": q["order_index"], "stem": q["stem"],
        "standard_answer": q["standard_answer"], "source_anchor": q.get("source_anchor") or "",
        "source_origin": q.get("source_origin"), "rubrics": q["rubrics"],
    }


# ------------------------------------------------------------------ 分轮


def _round_view(round_row: dict, questions: list[dict]) -> dict:
    return {
        "round_id": round_row["round_id"],
        "chapter_id": round_row["chapter_id"],
        "round_number": round_row["round_number"],
        "mode": round_row["mode"],
        "status": round_row["status"],
        "draft": round_row.get("draft") or {},
        "questions": [
            {"question_uid": q["question_uid"], "order_index": i, "stem": q["stem"]}
            for i, q in enumerate(questions, start=1)
        ],
    }


async def list_rounds(user_id: int, chapter_id: str) -> list[dict]:
    await _require_chapter(user_id, chapter_id)
    rounds = await repo.list_rounds(user_id, chapter_id)
    return [
        {k: r[k] for k in ("round_id", "round_number", "mode", "status", "total_score", "max_score",
                           "wrong_count", "submitted_at", "completed_at")}
        | {"question_count": len(r["question_uids"])}
        for r in rounds
    ]


async def start_round(user_id: int, chapter_id: str, mode: str) -> dict:
    chapter = await _require_chapter(user_id, chapter_id)
    if chapter["extract_status"] != "ready":
        raise KnowledgeBaseError("章节题目尚未确认，请先完成解析预览")
    existing = await repo.find_draft_round(user_id, chapter_id)
    if existing is not None:
        questions = await repo.get_questions_by_uids(user_id, existing["question_uids"])
        return _round_view(existing, questions)
    active = await repo.list_questions(user_id, chapter_id)
    if not active:
        raise KnowledgeBaseError("该章节没有可练习的题目")
    last_errors = await repo.last_completed_error_uids(user_id, chapter_id)
    actual_mode, uids = round_logic.pick_round_questions(
        [q["question_uid"] for q in active], last_errors, mode
    )
    round_id = _uid("rd")
    await repo.create_round(
        round_id=round_id, chapter_id=chapter_id, user_id=user_id, mode=actual_mode, question_uids=uids
    )
    await repo.touch_set(user_id, chapter["set_id"])
    row = await repo.get_round(user_id, round_id)
    by_uid = {q["question_uid"]: q for q in active}
    return _round_view(row, [by_uid[u] for u in uids])


async def get_round(user_id: int, round_id: str) -> dict:
    row = await _require_round(user_id, round_id)
    questions = await repo.get_questions_by_uids(user_id, row["question_uids"])
    return _round_view(row, questions)


async def _require_round(user_id: int, round_id: str) -> dict:
    row = await repo.get_round(user_id, round_id)
    if row is None:
        raise ResourceNotFoundError("练习轮次不存在")
    return row


async def save_draft(user_id: int, round_id: str, answers: dict[str, Any]) -> dict:
    row = await _require_round(user_id, round_id)
    draft = round_logic.sanitize_draft(answers, set(row["question_uids"]))
    if not await repo.save_draft(user_id, round_id, draft):
        raise KnowledgeBaseError("该轮已交卷，草稿不再保存")
    return {"round_id": round_id, "saved": len(draft)}


async def submit_round(user_id: int, round_id: str, answers: Optional[dict[str, Any]]) -> dict:
    row = await _require_round(user_id, round_id)
    draft = row.get("draft") or {}
    if answers:
        draft = {**draft, **answers}
    draft = round_logic.sanitize_draft(draft, set(row["question_uids"]))
    if not await repo.mark_round_grading(user_id, round_id, draft):
        raise KnowledgeBaseError("该轮已交卷，请勿重复提交")
    task_id = _uid("task")
    await repo.create_task(task_id, user_id, "grade_round", round_id, len(row["question_uids"]))
    await _dispatch("job_study_grade", run_grade_job, task_id, user_id, round_id)
    return {"round_id": round_id, "task_id": task_id, "status": "grading"}


def _today() -> str:
    from zoneinfo import ZoneInfo

    return datetime.now(ZoneInfo("Asia/Shanghai")).strftime("%Y-%m-%d")


async def _consume_budget(user_id: int) -> bool:
    limit = int(getattr(get_settings(), "llm_daily_call_limit_per_user", 0) or 0)
    # V4.1：一键体验账号用更低的每日 AI 上限
    from app.services import demo_service

    limit = await demo_service.daily_llm_limit_for(user_id, limit)
    return await llm_budget.consume(get_redis(), user_id=user_id, limit=limit, day=_today())


async def _grade_one(question: dict, user_answer: str, user_id: int = 0) -> tuple[RubricGradeResult, str]:
    """单题批改：空答直接 0 分 → Redis 缓存命中复用 → 预算内调用模型（重试/熔断/降级）→ 兜底启发式。"""
    rubrics = [RubricItem(**r) for r in question["rubrics"]]
    if not user_answer.strip():
        return grading_service.grade_empty_answer(rubrics), "empty"
    llm = study_llm.get_study_llm()
    if llm is not None:
        redis = get_redis()
        key = llm_cache.grade_cache_key(
            question["stem"], question["standard_answer"], question["rubrics"], user_answer
        )
        cached = await llm_cache.get_cached(redis, key)
        if cached and isinstance(cached.get("checks"), list):
            checks = grading_service.parse_rubric_checks(cached)
            return grading_service.score_checks(rubrics, checks), "llm"
        if not await _consume_budget(user_id):
            logger.warning("study_llm_budget_exceeded", user_id=user_id)
        else:
            try:
                result = await study_llm.run_grading(
                    llm, question["stem"], question["standard_answer"], rubrics, user_answer
                )
                await llm_cache.set_cached(redis, key, {"checks": [c.model_dump() for c in result.checks]})
                return result, "llm"
            except Exception as exc:
                logger.warning("study_llm_grade_failed_fallback", error=str(exc))
    checks = anchor_service.heuristic_checks(rubrics, user_answer)
    return grading_service.score_checks(rubrics, checks), "heuristic"


async def activate_card(user_id: int, question: dict) -> None:
    async with repo.transaction() as cur:
        card = await repo.get_card(user_id, question["question_uid"], cur=cur)
        now = _now()
        if card is None:
            state = study_sm2.new_card_state(now)
        else:
            state = study_sm2.reactivate(ReviewCardState(**card), now)
        await repo.upsert_card(
            cur, user_id=user_id, question_uid=question["question_uid"],
            chapter_id=question["chapter_id"], set_id=question["set_id"], state=state.model_dump(),
        )


async def suspend_card_if_new(user_id: int, question_uid: str) -> None:
    async with repo.transaction() as cur:
        card = await repo.get_card(user_id, question_uid, cur=cur)
        if card is None or card["status"] != "active":
            return
        await repo.upsert_card(
            cur, user_id=user_id, question_uid=question_uid, chapter_id=card["chapter_id"],
            set_id=card["set_id"], state={**card, "status": "suspended"},
        )


async def run_grade_job(task_id: str, user_id: int, round_id: str) -> None:
    await repo.update_task(task_id, status="running", message="AI 正在批改")
    try:
        row = await repo.get_round(user_id, round_id)
        if row is None:
            raise ResourceNotFoundError("练习轮次不存在")
        questions = await repo.get_questions_by_uids(user_id, row["question_uids"])
        draft = row.get("draft") or {}
        total = len(questions)
        for idx, question in enumerate(questions, start=1):
            await repo.update_task(task_id, done=idx - 1, total=total,
                                   message=f"AI 正在批改第 {idx}/{total} 题")
            answer = str(draft.get(question["question_uid"], ""))
            result, grader = await _grade_one(question, answer, user_id)
            await repo.save_answer_record(
                round_id=round_id, question_uid=question["question_uid"], user_id=user_id,
                user_answer=answer, checks=[c.model_dump() for c in result.checks],
                score=result.score, max_score=result.max_score, grader=grader,
                auto_wrong=result.auto_wrong,
            )
            if result.auto_wrong:
                await activate_card(user_id, question)
        await repo.complete_round(round_id)
        await repo.update_task(task_id, status="completed", done=total, message="批改完成")
    except Exception as exc:
        logger.warning("study_grade_failed", round_id=round_id, error=str(exc))
        await repo.set_round_status(round_id, "failed")
        await repo.update_task(task_id, status="failed", message="批改失败", error=str(exc)[:500])


async def get_round_report(user_id: int, round_id: str) -> dict:
    row = await _require_round(user_id, round_id)
    if row["status"] != "completed":
        raise KnowledgeBaseError("本轮尚未批改完成")
    chapter = await _require_chapter(user_id, row["chapter_id"])
    questions = await repo.get_questions_by_uids(user_id, row["question_uids"])
    records = {r["question_uid"]: r for r in await repo.list_answer_records(round_id)}
    items = []
    for i, q in enumerate(questions, start=1):
        rec = records.get(q["question_uid"]) or {}
        checks = {c["rubric_id"]: c for c in rec.get("checks", [])}
        items.append({
            **_full_question(q),
            "order_index": i,
            "user_answer": rec.get("user_answer") or "",
            "score": rec.get("score", 0.0),
            "max_score": rec.get("max_score", 0.0),
            "grader": rec.get("grader"),
            "auto_wrong": rec.get("auto_wrong", False),
            "manual_error_flag": rec.get("manual_error_flag", False),
            "is_error": rec.get("is_error", False),
            "rubric_checks": [
                {**r, "status": checks.get(r["id"], {}).get("status", "missed"),
                 "missing_hint": checks.get(r["id"], {}).get("missing_hint", "")}
                for r in q["rubrics"]
            ],
        })
    return {
        "round_id": round_id, "chapter_id": row["chapter_id"], "chapter_title": chapter["title"],
        "set_id": chapter["set_id"], "set_title": chapter["set_title"],
        "round_number": row["round_number"], "mode": row["mode"],
        "total_score": row["total_score"], "max_score": row["max_score"],
        "wrong_count": row["wrong_count"], "items": items,
    }


async def flag_answer(user_id: int, round_id: str, question_uid: str, flagged: bool) -> dict:
    row = await _require_round(user_id, round_id)
    if row["status"] != "completed":
        raise KnowledgeBaseError("本轮尚未批改完成")
    is_error = await repo.set_manual_flag(user_id, round_id, question_uid, flagged)
    if is_error is None:
        raise ResourceNotFoundError("作答记录不存在")
    if is_error:
        questions = await repo.get_questions_by_uids(user_id, [question_uid])
        if questions:
            await activate_card(user_id, questions[0])
    else:
        await suspend_card_if_new(user_id, question_uid)
    return {"question_uid": question_uid, "manual_error_flag": flagged, "is_error": is_error}


# ------------------------------------------------------------------ Anki 复习


async def due_reviews(user_id: int, limit: int = 50) -> dict:
    cards = await repo.list_due_cards(user_id, _now(), limit)
    return {
        "items": [
            {"question_uid": c["question_uid"], "stem": c["stem"], "chapter_id": c["chapter_id"],
             "chapter_title": c["chapter_title"], "set_id": c["set_id"], "set_title": c["set_title"],
             "next_review_at": c["next_review_at"], "repetition": c["repetition"]}
            for c in cards
        ],
        "count": len(cards),
    }


def suggest_rating(ratio: float) -> str:
    if ratio >= 0.85:
        return "good"
    if ratio >= 0.6:
        return "hard"
    return "again"


async def grade_and_settle(
    user_id: int, question_uid: str, user_answer: str, rating: Optional[str]
) -> dict:
    card = await repo.get_card(user_id, question_uid)
    if card is None or card["status"] == "suspended":
        raise ResourceNotFoundError("复习卡不存在")
    questions = await repo.get_questions_by_uids(user_id, [question_uid])
    if not questions:
        raise ResourceNotFoundError("题目不存在")
    question = questions[0]

    if rating is None:
        result, grader = await _grade_one(question, user_answer, user_id)
        rubric_by_id = {r["id"]: r for r in question["rubrics"]}
        return {
            "question_uid": question_uid,
            "graded": True,
            "grader": grader,
            "score": result.score,
            "max_score": result.max_score,
            "ratio": result.ratio,
            "suggested_rating": suggest_rating(result.ratio),
            "rubric_checks": [
                {**rubric_by_id.get(c.rubric_id, {}), "status": c.status, "missing_hint": c.missing_hint}
                for c in result.checks
            ],
            "standard_answer": question["standard_answer"],
            "source_anchor": question.get("source_anchor") or "",
        }

    async with repo.transaction() as cur:
        locked = await repo.get_card(user_id, question_uid, cur=cur)
        if locked is None:
            raise ResourceNotFoundError("复习卡不存在")
        state = study_sm2.review(ReviewCardState(**locked), rating, _now())
        await repo.upsert_card(
            cur, user_id=user_id, question_uid=question_uid, chapter_id=locked["chapter_id"],
            set_id=locked["set_id"], state=state.model_dump(),
        )
    return {
        "question_uid": question_uid, "settled": True, "rating": rating, "status": state.status,
        "interval_days": state.interval_days, "next_review_at": state.next_review_at,
    }


async def summary(user_id: int) -> dict:
    counts = await repo.review_summary(user_id, _now())
    drafts = await repo.recent_drafts(user_id)
    return {**counts, "recent_drafts": drafts}


async def get_task(user_id: int, task_id: str) -> dict:
    task = await repo.get_task(user_id, task_id)
    if task is None:
        raise ResourceNotFoundError("任务不存在")
    return task


# ------------------------------------------------------------------ 偏好 / 复习提醒


async def get_preferences(user_id: int) -> dict:
    return await repo.get_preferences(user_id)


async def update_preferences(
    user_id: int, granularity: Optional[str], reminder: Optional[bool]
) -> dict:
    if granularity is not None:
        await repo.set_default_granularity(user_id, granularity)
    if reminder is not None:
        await repo.set_review_reminder(user_id, reminder)
    return await repo.get_preferences(user_id)


async def send_due_reminders(now: Optional[datetime] = None) -> int:
    """每日复习提醒（cron）：每人每天最多一封，只发数量与来源学习集。"""
    from zoneinfo import ZoneInfo

    from app.services import mail_service

    now = now or datetime.now(ZoneInfo("Asia/Shanghai")).replace(tzinfo=None, microsecond=0)
    today = now.date()
    settings = get_settings()
    sent = 0
    for row in await repo.list_reminder_candidates(now, today):
        if not await repo.claim_reminder_day(row["user_id"], today):
            continue
        sources = [t for t in (row.get("sources") or "").split("\n") if t]
        if await mail_service.send_review_digest(
            settings, row["email"], int(row["due_count"]), sources
        ):
            sent += 1
    logger.info("study_review_reminders_done", sent=sent)
    return sent
