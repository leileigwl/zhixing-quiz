"""V4.0 学习工作台编排服务：导入 → 目录切分 → 双轨解析预览 → 分轮盲答 → 采分点批改 → 重错/SM-2。"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import os
import uuid
from datetime import datetime
from typing import Any, Optional

import structlog
from fastapi.encoders import jsonable_encoder

from app.agent import budget as llm_budget
from app.agent import llm_cache
from app.core import cache
from app.core.config import get_settings
from app.core.exceptions import (
    AuthorizationError,
    InvalidUploadError,
    KnowledgeBaseError,
    RateLimitError,
    ResourceNotFoundError,
    ServiceUnavailableError,
)
from app.core.redis_client import (
    cache_delete,
    cache_get_json,
    cache_set_json,
    get_redis,
)
from app.llm import study_llm
from app.models.study import (
    ExtractedQuestion,
    PreviewQuestionEdit,
    ReviewCardState,
    RubricCheck,
    RubricGradeResult,
    RubricItem,
)
from app.repositories import job_repository
from app.repositories import study_repository as repo
from app.services import (
    anchor_service,
    chunker_service,
    grading_service,
    job_queue,
    outline_splitter_service,
    qa_parser_service,
    round_logic,
    sample_material_service,
    starter_guide_service,
    study_sm2,
)
from app.services.document_loader_service import SUPPORTED_FILE_TYPES, load_full_text, sha256_hex

logger = structlog.get_logger()

DEFAULT_PRESELECT_CHAPTERS = 2
CHAPTER_CACHE_TTL = 3600
SET_LIST_CACHE_TTL = 120
TREE_CACHE_TTL = 6 * 3600
EXTRACT_CACHE_TTL = 7 * 24 * 3600
MAX_CHAPTERS_PER_SET = 300
MAX_PAGE_SIZE = 100
# 与 job_queue 共用同一个集合：单测的 _drain 等的就是它
_background: set[asyncio.Task] = job_queue._background


def chapter_cache_key(chapter_id: str) -> str:
    return f"zx:v4:chapter:{chapter_id}"


def set_list_cache_key(user_id: int) -> str:
    return f"zx:v4:sets:{user_id}"


def tree_cache_key(user_id: int, set_id: str) -> str:
    return f"zx:v4:tree:{user_id}:{set_id}"


async def invalidate_chapter_cache(*chapter_ids: str) -> None:
    for chapter_id in chapter_ids:
        await cache_delete(chapter_cache_key(chapter_id))


async def invalidate_set_list(user_id: int) -> None:
    """学习集列表的写路径（导入 / 删除 / 开练 / 确认入库 / 错题卡变化）提交后显式失效。"""
    await cache.invalidate(set_list_cache_key(user_id))


def chapter_content_hash(chapter: dict) -> str:
    raw = f"{chapter.get('handout_markdown') or ''}\x00{chapter.get('answer_text') or ''}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _encode_cursor(sort_value: Any, row_id: int) -> str:
    raw = json.dumps([jsonable_encoder(sort_value), int(row_id)])
    return base64.urlsafe_b64encode(raw.encode()).decode().rstrip("=")


def _decode_cursor(cursor: Optional[str]) -> Optional[tuple[datetime, int]]:
    if not cursor:
        return None
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        sort_value, row_id = json.loads(base64.urlsafe_b64decode(padded.encode()).decode())
        return datetime.fromisoformat(str(sort_value)), int(row_id)
    except (ValueError, TypeError) as exc:
        raise KnowledgeBaseError("分页游标无效") from exc


def _uid(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:16]}"


def _now() -> datetime:
    return datetime.now().replace(microsecond=0)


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


def _build_chunks(text: str, title: str) -> list[chunker_service.Chunk]:
    settings = get_settings()
    return chunker_service.build_chapter_chunks(
        text, chapter_title=title, max_tokens=settings.study_chunk_max_tokens,
        overlap_tokens=settings.study_chunk_overlap_tokens,
    )


def _select_chapters(chapters: list[dict], extract: str) -> Optional[list[str]]:
    if extract == "all":
        return [c["chapter_id"] for c in chapters]
    if extract == "none":
        return []
    return [c["chapter_id"] for c in chapters[:DEFAULT_PRESELECT_CHAPTERS]]


async def import_set(
    *, user_id: int, material: tuple[str, bytes], answer: Optional[tuple[str, bytes]] = None,
    title: str = "", mode: str = "auto", granularity: Optional[str] = None, requirements: str = "",
    extract: str = "first",
) -> dict:
    material_id, material_name, material_text = await _ingest_file(user_id, *material)
    answer_id, answer_text = None, None
    if answer is not None:
        answer_id, _, answer_text = await _ingest_file(user_id, *answer)

    granularity = granularity or await repo.get_default_granularity(user_id)

    # V4.1：同一用户重复上传同一份文件（sha256 → 同一 file_id）直接复用已有学习集，不重复切分、不重复调 LLM
    existing = await repo.find_set_by_files(user_id, material_id, answer_id)
    if existing is None and sample_material_service.is_sample_upload(material[1], answer[1] if answer else None):
        # 旧版本预置的示例学习集没有挂 file_id：认领它（补上 file_id）而不是再建一份一模一样的
        existing = await repo.claim_unlinked_sample_set(
            user_id, sample_material_service.SAMPLE_TITLE, material_id, answer_id
        )
    if existing is not None:
        return await _reuse_set(user_id, existing, extract=extract, mode=mode, granularity=granularity,
                                requirements=requirements)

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

    # 章 → token 上限分块（整书可能上千块，放线程里算，避免阻塞事件循环）
    chunk_lists = await asyncio.to_thread(lambda: [_build_chunks(c.text, c.title) for c in outline])

    set_id = _uid("set")
    chapters = [
        {"chapter_id": _uid("ch"), "order_index": c.order_index, "title": c.title,
         "handout_markdown": c.text, "answer_text": a, "chunks": chunks}
        for c, a, chunks in zip(outline, answers, chunk_lists, strict=True)
    ]
    await repo.create_set_with_chapters(
        set_id=set_id, user_id=user_id, title=fallback_title[:255], source_mode=source_mode,
        is_starter=False, material_file_id=material_id, answer_file_id=answer_id, chapters=chapters,
    )
    await invalidate_set_list(user_id)

    selected = _select_chapters(chapters, extract)
    bulk = await bulk_extract(
        user_id, set_id, chapter_ids=selected, mode=mode, granularity=granularity,
        requirements=requirements,
    ) if selected else {"queued": [], "skipped": []}
    queued_ids = {q["chapter_id"] for q in bulk["queued"]}
    return {
        "set_id": set_id,
        "title": fallback_title[:255],
        "source_mode": source_mode,
        "reused": False,
        "chapters": [
            {"chapter_id": c["chapter_id"], "order_index": c["order_index"], "title": c["title"],
             "char_count": len(c["handout_markdown"]), "chunk_count": len(c["chunks"]),
             "extract_status": "extracting" if c["chapter_id"] in queued_ids else "outlined"}
            for c in chapters
        ],
        "task_ids": [q["task_id"] for q in bulk["queued"]],
    }


async def _reuse_set(
    user_id: int, existing: dict, *, extract: str, mode: str, granularity: str, requirements: str
) -> dict:
    set_id = existing["set_id"]
    states = await repo.list_chapter_states(user_id, set_id)
    selected = _select_chapters(states, extract)
    # 只补跑从未解析过的章节；已解析 / 解析中的章节原样复用
    selected = [c for c in selected if c in {s["chapter_id"] for s in states if s["extract_status"] == "outlined"}]
    bulk = await bulk_extract(
        user_id, set_id, chapter_ids=selected, mode=mode, granularity=granularity, requirements=requirements,
    ) if selected else {"queued": [], "skipped": []}
    queued_ids = {q["chapter_id"] for q in bulk["queued"]}
    logger.info("study_import_reused_set", user_id=user_id, set_id=set_id, queued=len(queued_ids))
    return {
        "set_id": set_id,
        "title": existing["title"],
        "source_mode": existing["source_mode"],
        "reused": True,
        "chapters": [
            {"chapter_id": s["chapter_id"], "order_index": s["order_index"], "title": s["title"],
             "char_count": int(s["char_count"] or 0),
             "extract_status": "extracting" if s["chapter_id"] in queued_ids else s["extract_status"]}
            for s in states
        ],
        "task_ids": [q["task_id"] for q in bulk["queued"]],
    }


# ------------------------------------------------------------------ 拆题（V4.1：可靠任务队列 + 分块抽取）


def _extract_params(mode: str, granularity: str, requirements: str) -> dict:
    return {"mode": mode, "granularity": granularity, "requirements": requirements}


async def start_extract(
    user_id: int, chapter_id: str, *, mode: str = "auto", granularity: Optional[str] = None,
    requirements: str = "",
) -> str:
    """单章交互拆题：高优先级队列；用户显式点「重新拆题」时允许对同一内容再跑一次（force）。"""
    chapter = await repo.get_chapter(user_id, chapter_id)
    if chapter is None:
        raise ResourceNotFoundError("章节不存在")
    if not await repo.claim_chapter_for_extract(chapter_id, user_id):
        raise KnowledgeBaseError("该章节正在解析或已确认入库")
    await invalidate_chapter_cache(chapter_id)
    granularity = granularity or await repo.get_default_granularity(user_id)
    task_id = _uid("task")
    params = _extract_params(mode, granularity, requirements)
    # 已有预览再点「重新拆题」= 用户想要新结果：首轮不读分块抽取缓存
    params["fresh"] = chapter["extract_status"] == "preview"
    result = await job_queue.submit(
        user_id=user_id, op=job_queue.OP_EXTRACT, target_id=chapter_id,
        content_hash=chapter_content_hash(chapter), params=params,
        queue=job_queue.HIGH, set_id=chapter["set_id"], task_id=task_id, force=True,
    )
    if not result.created:  # 同一内容同一参数的任务已在途：复用它的进度
        return result.job.get("task_id") or task_id
    await repo.create_task(task_id, user_id, "extract_chapter", chapter_id, 1)
    await job_queue.start(result)
    return task_id


async def bulk_extract(
    user_id: int, set_id: str, *, chapter_ids: Optional[list[str]] = None, first_n: Optional[int] = None,
    mode: str = "auto", granularity: Optional[str] = None, requirements: str = "",
) -> dict:
    """整书按需扇出：每章一个低优先级任务；只认 outlined / failed 章节，其余返回 skipped（不重复跑 LLM）。"""
    if await repo.get_set(user_id, set_id) is None:
        raise ResourceNotFoundError("学习集不存在")
    states = await repo.list_chapter_states(user_id, set_id)
    by_id = {s["chapter_id"]: s for s in states}
    if chapter_ids is None:
        n = first_n if first_n is not None else DEFAULT_PRESELECT_CHAPTERS
        chapter_ids = [s["chapter_id"] for s in states[: max(0, n)]]
    granularity = granularity or await repo.get_default_granularity(user_id)
    params = _extract_params(mode, granularity, requirements)

    queued: list[dict] = []
    skipped: list[dict] = []
    wanted = []
    for cid in dict.fromkeys(chapter_ids):  # 去重且保序
        state = by_id.get(cid)
        if state is None:
            skipped.append({"chapter_id": cid, "reason": "not_found"})
        elif state["extract_status"] not in ("outlined", "failed"):
            skipped.append({"chapter_id": cid, "reason": state["extract_status"]})
        else:
            wanted.append(cid)
    contents = {c["chapter_id"]: c for c in await repo.get_chapters_content(user_id, wanted)}
    results = []
    for cid in wanted:
        if not await repo.claim_chapter_for_extract(cid, user_id, allowed=("outlined", "failed")):
            skipped.append({"chapter_id": cid, "reason": "extracting"})
            continue
        task_id = _uid("task")
        result = await job_queue.submit(
            user_id=user_id, op=job_queue.OP_EXTRACT, target_id=cid,
            content_hash=chapter_content_hash(contents[cid]), params=params, queue=job_queue.LOW,
            set_id=set_id, task_id=task_id, force=True,
        )
        if not result.created:
            skipped.append({"chapter_id": cid, "reason": "in_flight", "job_id": result.job["job_id"]})
            continue
        await repo.create_task(task_id, user_id, "extract_chapter", cid, 1)
        results.append(result)
        queued.append({"chapter_id": cid, "job_id": result.job["job_id"], "task_id": task_id})
    await invalidate_chapter_cache(*(q["chapter_id"] for q in queued))
    if results:
        await job_queue.pump(user_id)  # 低优先级：只把 per-user 窗口内的任务投递出去，其余留在积压里
    return {"queued": queued, "skipped": skipped}


def _deterministic_questions(chapter: dict, mode: str) -> list[ExtractedQuestion]:
    if chapter.get("answer_text"):
        return qa_parser_service.parse_qa_document(chapter["answer_text"])
    if mode in ("auto", "extract"):
        return qa_parser_service.parse_qa_document(chapter["handout_markdown"])
    return []


async def _chapter_pieces(chapter: dict) -> list[str]:
    """LLM 输入切片：有配套答案时整章一次（答案要和整章对齐）；否则按持久化的 token 分块逐块拆解。"""
    handout = chapter["handout_markdown"]
    if chapter.get("answer_text"):
        return [handout]
    rows = await repo.list_chunks(chapter["chapter_id"])
    if rows and rows[-1]["end_offset"] <= len(handout):
        spans = [(r["start_offset"], r["end_offset"]) for r in rows]
    else:
        spans = [(c.start, c.end) for c in _build_chunks(handout, chapter["title"])]
    return [handout[s:e] for s, e in spans] or [handout]


def _extract_cache_key(piece: str, track: str, granularity: str, requirements: str) -> str:
    raw = json.dumps([chunker_service.content_hash(piece), track, granularity, requirements.strip()],
                     ensure_ascii=False)
    return "zx:v4:extract:" + hashlib.sha256(raw.encode()).hexdigest()


def _dedupe_questions(questions: list[ExtractedQuestion]) -> list[ExtractedQuestion]:
    seen: set[str] = set()
    unique = []
    for q in questions:
        key = "".join(q.stem.split()).lower()
        if key in seen:
            continue
        seen.add(key)
        unique.append(q)
    return unique


async def _llm_extract(
    task_id: Optional[str], user_id: int, chapter: dict, mode: str, granularity: str, requirements: str,
    *, use_cache: bool,
) -> tuple[list[ExtractedQuestion], str]:
    llm = study_llm.get_study_llm()
    if llm is None:
        raise ServiceUnavailableError(
            "未配置 AI 模型：纯文章拆题需要先配置 LLM_API_KEY；也可以上传带「问/答/采分点」的配套答案文档"
        )
    track = "extract" if (chapter.get("answer_text") or mode == "extract") else "generate"
    origin = "extracted" if track == "extract" else "generated_from_text"
    pieces = await _chapter_pieces(chapter)
    redis = get_redis()
    collected: list[ExtractedQuestion] = []
    last_error: Optional[Exception] = None
    for idx, piece in enumerate(pieces, start=1):
        if len(pieces) > 1 and task_id:
            await repo.update_task(task_id, message=f"AI 正在拆解第 {idx}/{len(pieces)} 块")
        key = _extract_cache_key(piece, track, granularity, requirements)
        cached = await llm_cache.get_cached(redis, key) if use_cache else None
        if cached and isinstance(cached.get("questions"), list):
            collected.extend(ExtractedQuestion(**q) for q in cached["questions"])
            continue
        if not await _consume_budget(user_id):
            raise ServiceUnavailableError("今天的 AI 调用次数已用完，明天再来，或上传带「问/答」的配套答案文档（不消耗 AI 额度）")
        try:
            result = await study_llm.run_extraction(
                llm, track, piece, chapter.get("answer_text"), granularity, requirements,
            )
        except ValueError as exc:  # 某一块（目录页 / 版权页）拆不出题不影响其它块
            if len(pieces) == 1:
                raise
            last_error = exc
            continue
        await llm_cache.set_cached(
            redis, key, {"questions": [q.model_dump() for q in result.questions]}, ttl=EXTRACT_CACHE_TTL,
        )
        collected.extend(result.questions)
        origin = result.source_origin
    if not collected:
        raise last_error or ValueError("AI 未能从该章节解析出题目")
    return _dedupe_questions(collected), origin


async def _extract_core(
    task_id: Optional[str], user_id: int, chapter_id: str, mode: str, granularity: str, requirements: str,
    *, use_cache: bool = False,
) -> None:
    """拆题主体：失败直接抛出，由调用方决定重试 / 判死 / 落库失败。"""
    if task_id:
        await repo.update_task(task_id, status="running", message="正在解析章节")
    chapter = await repo.get_chapter(user_id, chapter_id)
    if chapter is None:
        raise ResourceNotFoundError("章节不存在")
    questions = _deterministic_questions(chapter, mode)
    origin = "extracted"
    if not questions:
        questions, origin = await _llm_extract(
            task_id, user_id, chapter, mode, granularity, requirements, use_cache=use_cache,
        )
    for q in questions:
        if not q.source_anchor or q.source_anchor not in chapter["handout_markdown"]:
            q.source_anchor = anchor_service.best_anchor(chapter["handout_markdown"], q.standard_answer)
    await repo.replace_questions(
        chapter_id=chapter_id, set_id=chapter["set_id"], user_id=user_id, status="preview",
        questions=_question_rows(questions, origin),
    )
    await repo.update_chapter_extract_state(
        chapter_id, "preview", mode=mode, granularity=granularity, prompt=requirements[:500] or None,
    )
    await invalidate_chapter_cache(chapter_id)
    if task_id:
        await repo.update_task(task_id, status="completed", done=1,
                               message=f"已解析出 {len(questions)} 道题，等待确认")


_PUBLIC_ERRORS = (ServiceUnavailableError, ValueError, KnowledgeBaseError, ResourceNotFoundError)


async def _extract_failed(task_id: Optional[str], chapter_id: str, exc: BaseException) -> None:
    """任务最终失败要落库，不能让章节卡在 extracting。"""
    message = str(exc) if isinstance(exc, _PUBLIC_ERRORS) else "解析失败，请稍后重试"
    logger.warning("study_extract_failed", chapter_id=chapter_id, error=str(exc))
    await repo.update_chapter_extract_state(chapter_id, "failed", error=message[:500])
    await invalidate_chapter_cache(chapter_id)
    if task_id:
        await repo.update_task(task_id, status="failed", message="解析失败", error=message)


async def run_extract_job(
    task_id: str, user_id: int, chapter_id: str, mode: str, granularity: str, requirements: str
) -> None:
    """兼容入口（V4.0 已入队的 ARQ 消息 job_study_extract）：一次执行，失败即落库。"""
    try:
        await _extract_core(task_id, user_id, chapter_id, mode, granularity, requirements)
    except Exception as exc:
        await _extract_failed(task_id, chapter_id, exc)


async def _job_extract(job: dict, attempt: int) -> None:
    p = job["payload"]
    await _extract_core(
        job.get("task_id"), job["user_id"], job["target_id"], p.get("mode", "auto"),
        p.get("granularity") or "medium", p.get("requirements", ""),
        use_cache=not p.get("fresh") or attempt > 1,
    )


async def _job_extract_give_up(job: dict, exc: BaseException) -> None:
    await _extract_failed(job.get("task_id"), job["target_id"], exc)


async def _job_retry_notice(job: dict, attempt: int, delay: float) -> None:
    if job.get("task_id"):
        await repo.update_task(job["task_id"], status="running",
                               message=f"第 {attempt} 次尝试失败，约 {max(1, round(delay))} 秒后自动重试")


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
    await invalidate_set_list(user_id)
    return {"chapter_id": chapter_id, "extract_status": "ready", "question_count": len(rows)}


# ------------------------------------------------------------------ 学习集 / 章节读取


def _set_item(r: dict) -> dict:
    item = {k: v for k, v in r.items() if not k.startswith("_")}
    return {**item, "is_starter": bool(item["is_starter"]), "ready_chapters": int(item["ready_chapters"]),
            "practiced_chapters": int(item.get("practiced_chapters") or 0),
            "error_count": int(item["error_count"])}


async def list_sets(user_id: int, *, limit: Optional[int] = None, cursor: Optional[str] = None) -> dict:
    """学习集列表。默认（前端现状）整表返回并走 cache-aside；传 limit 时 keyset 分页、不缓存。"""
    if limit is None and cursor is None:

        async def load() -> list[dict]:
            await ensure_starter_guide(user_id)  # 只在回源时检查：缓存命中说明早已预置
            return jsonable_encoder([_set_item(r) for r in await repo.list_sets(user_id)])

        items = await cache.get_or_load(set_list_cache_key(user_id), load, ttl=SET_LIST_CACHE_TTL)
        return {"items": items or [], "next_cursor": None}

    await ensure_starter_guide(user_id)
    size = max(1, min(limit or 20, MAX_PAGE_SIZE))
    rows = await repo.list_sets(user_id, limit=size, after=_decode_cursor(cursor))
    next_cursor = _encode_cursor(rows[-1]["_sort_at"], rows[-1]["_id"]) if len(rows) == size else None
    return {"items": jsonable_encoder([_set_item(r) for r in rows]), "next_cursor": next_cursor}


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
    await cache.invalidate(set_list_cache_key(user_id), tree_cache_key(user_id, set_id))


# ------------------------------------------------------------------ V4.1 章节树 / 整书进度 / 任务


async def _load_tree(user_id: int, set_id: str) -> Optional[dict]:
    info = await repo.get_set(user_id, set_id)
    if info is None:
        return None  # 不存在 / 不属于该用户 → 空值标记，防缓存穿透
    states = await repo.list_chapter_states(user_id, set_id)
    stats: dict[str, list[dict]] = {}
    for row in await repo.chunk_stats(user_id, set_id):
        stats.setdefault(row["chapter_id"], []).append(row)
    missing = [s["chapter_id"] for s in states if s["chapter_id"] not in stats]
    for ch in await repo.get_chapters_content(user_id, missing):  # V4.1 之前导入的章节：懒回填分块
        chunks = _build_chunks(ch["handout_markdown"], ch["title"])
        await repo.save_chunks(chapter_id=ch["chapter_id"], set_id=set_id, user_id=user_id, chunks=chunks)
        grouped: dict[str, dict] = {}
        for c in chunks:
            g = grouped.setdefault(c.section_title, {"section_title": c.section_title, "chunk_count": 0,
                                                     "token_estimate": 0})
            g["chunk_count"] += 1
            g["token_estimate"] += c.token_estimate
        stats[ch["chapter_id"]] = list(grouped.values())
    chapters = []
    for s in states:
        sections = [
            {"title": r["section_title"], "chunk_count": int(r["chunk_count"]),
             "token_estimate": int(r["token_estimate"] or 0)}
            for r in stats.get(s["chapter_id"], [])
        ]
        chapters.append({
            "chapter_id": s["chapter_id"], "order_index": s["order_index"], "title": s["title"],
            "char_count": int(s["char_count"] or 0),
            "chunk_count": sum(x["chunk_count"] for x in sections),
            "token_estimate": sum(x["token_estimate"] for x in sections),
            "sections": sections,
        })
    return jsonable_encoder({
        "set_id": set_id, "title": info["title"], "chapter_count": len(chapters),
        "token_estimate": sum(c["token_estimate"] for c in chapters), "chapters": chapters,
    })


async def get_set_tree(user_id: int, set_id: str) -> dict:
    """章节树（书 → 章 → 小节 → 块数 / token）：导入后结构不变，长 TTL + 删除时失效。"""
    tree = await cache.get_or_load(
        tree_cache_key(user_id, set_id), lambda: _load_tree(user_id, set_id), ttl=TREE_CACHE_TTL,
    )
    if tree is None:
        raise ResourceNotFoundError("学习集不存在")
    return tree


async def get_set_progress(user_id: int, set_id: str) -> dict:
    """整书抽取进度（不缓存，前端轮询）：两次查询拿到全部章节状态 + 每章最新任务，无 N+1。"""
    if await repo.get_set(user_id, set_id) is None:
        raise ResourceNotFoundError("学习集不存在")
    states = await repo.list_chapter_states(user_id, set_id)
    jobs = await job_repository.latest_for_targets(user_id, set_id, job_queue.OP_EXTRACT)
    counts = {"done": 0, "failed": 0, "running": 0, "queued": 0, "not_started": 0}
    chapters = []
    for s in states:
        job = jobs.get(s["chapter_id"])
        status = s["extract_status"]
        if status in ("preview", "ready"):
            state = "done"
        elif status == "failed":
            state = "failed"
        elif status == "extracting":
            state = "running" if job and job["status"] == "running" else "queued"
        else:
            state = "not_started"
        counts[state] += 1
        chapters.append({
            "chapter_id": s["chapter_id"], "order_index": s["order_index"], "title": s["title"],
            "extract_status": status, "state": state, "error": s.get("extract_error"),
            "job_id": job["job_id"] if job else None, "job_status": job["status"] if job else None,
            "attempts": int(job["attempts"]) if job else 0,
            "max_attempts": int(job["max_attempts"]) if job else 0,
        })
    return {"set_id": set_id, "total": len(states), **counts, "chapters": chapters}


def _job_view(job: dict) -> dict:
    return jsonable_encoder({
        k: job.get(k) for k in ("job_id", "op", "queue", "set_id", "target_id", "task_id", "status", "attempts",
                                "max_attempts", "last_error", "next_run_at", "created_at", "updated_at")
    })


async def list_jobs(user_id: int, *, status: Optional[str], cursor: Optional[str], limit: int) -> dict:
    size = max(1, min(limit, MAX_PAGE_SIZE))
    before_id = None
    if cursor:
        try:
            before_id = int(cursor)
        except ValueError as exc:
            raise KnowledgeBaseError("分页游标无效") from exc
    rows = await job_repository.list_for_user(user_id, status=status, before_id=before_id, limit=size)
    next_cursor = str(rows[-1]["id"]) if len(rows) == size else None
    return {"items": [_job_view(r) for r in rows], "next_cursor": next_cursor}


async def replay_job(user_id: int, job_id: str) -> dict:
    """owner 重放死信 / 失败任务：先把业务对象恢复到「可执行」状态，再重置任务。"""
    job = await job_repository.get(job_id, user_id)
    if job is None:
        raise ResourceNotFoundError("任务不存在")
    if job["status"] not in ("dead", "failed"):
        raise KnowledgeBaseError("只有失败或进入死信的任务可以重放")
    task_id = _uid("task")
    if job["op"] == job_queue.OP_EXTRACT:
        if not await repo.claim_chapter_for_extract(job["target_id"], user_id, allowed=("failed", "outlined")):
            raise KnowledgeBaseError("该章节当前不能重新解析（可能已重新解析或已确认入库）")
        await invalidate_chapter_cache(job["target_id"])
        await repo.create_task(task_id, user_id, "extract_chapter", job["target_id"], 1)
    elif job["op"] == job_queue.OP_GRADE:
        if not await repo.reopen_failed_round(user_id, job["target_id"]):
            raise KnowledgeBaseError("该轮当前不能重新批改")
        await repo.create_task(task_id, user_id, "grade_round", job["target_id"], 0)
    result = await job_queue.replay(user_id, job_id, task_id=task_id)
    await job_queue.start(result)
    return {**_job_view(result.job), "task_id": task_id}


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
        ttl_seconds=cache.jittered_ttl(CHAPTER_CACHE_TTL, 0.15),  # V4.1 TTL 抖动防雪崩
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
    await invalidate_set_list(user_id)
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
    """V4.3 异步交卷：只做「落草稿 + CAS draft→grading + 入队」，立即返回 queued；LLM 只在 worker 里跑。

    幂等：draft→grading 的 CAS 保证同一轮只交一次；同一轮重复提交（双击 / 网络重试）返回同一个任务。
    per-user 上限：同一用户同时在批改的轮数 ≤ GRADE_USER_CONCURRENCY（默认 2）。
    """
    row = await _require_round(user_id, round_id)
    if row["status"] in ("grading", "completed"):
        job = await job_repository.latest_for_target(user_id, job_queue.OP_GRADE, round_id)
        return _submit_view(round_id, job, row["status"])
    draft = row.get("draft") or {}
    if answers:
        draft = {**draft, **answers}
    draft = round_logic.sanitize_draft(draft, set(row["question_uids"]))
    cap = max(1, int(getattr(get_settings(), "grade_user_concurrency", 2) or 2))
    if await job_repository.count_inflight(user_id, job_queue.OP_GRADE) >= cap:
        raise RateLimitError(f"已有 {cap} 章正在批改，等其中一章出结果再交卷吧")
    if not await repo.mark_round_grading(user_id, round_id, draft):
        current = await repo.get_round(user_id, round_id)
        job = await job_repository.latest_for_target(user_id, job_queue.OP_GRADE, round_id)
        return _submit_view(round_id, job, (current or row)["status"])
    return await _enqueue_grade(user_id, round_id, draft, len(row["question_uids"]))


async def _enqueue_grade(user_id: int, round_id: str, draft: dict, total: int) -> dict:
    task_id = _uid("task")
    # 交卷批改是用户在等的交互任务：高优先级队列
    result = await job_queue.submit(
        user_id=user_id, op=job_queue.OP_GRADE, target_id=round_id,
        content_hash=hashlib.sha256(json.dumps(draft, ensure_ascii=False, sort_keys=True).encode()).hexdigest(),
        params={}, queue=job_queue.HIGH, task_id=task_id, force=True,
    )
    if not result.created:
        return _submit_view(round_id, result.job, "grading")
    await repo.create_task(task_id, user_id, "grade_round", round_id, total)
    await repo.update_task(task_id, message="已排队，马上开始批改")
    await job_queue.start(result)
    return _submit_view(round_id, {**result.job, "task_id": task_id}, "grading")


def _submit_view(round_id: str, job: Optional[dict], round_status: str) -> dict:
    status = "completed" if round_status == "completed" else ("failed" if round_status == "failed" else "queued")
    return {
        "round_id": round_id,
        "task_id": (job or {}).get("task_id"),
        "job_id": (job or {}).get("job_id"),
        "status": status,
        "round_status": round_status,
        "poll_url": f"/api/v1/study/rounds/{round_id}/status",
    }


_PHASE = {"draft": "draft", "grading": "grading", "completed": "done", "failed": "failed"}


async def get_round_status(user_id: int, round_id: str) -> dict:
    """V4.3 轻量轮询：轮次状态 + 任务进度（只读 MySQL，不碰 LLM）。phase: draft / queued / grading / done / failed。"""
    row = await _require_round(user_id, round_id)
    chapter = await repo.get_chapter(user_id, row["chapter_id"]) or {}
    job = await job_repository.latest_for_target(user_id, job_queue.OP_GRADE, round_id)
    task = await repo.get_task(user_id, job["task_id"]) if job and job.get("task_id") else None
    phase = _PHASE.get(row["status"], row["status"])
    if phase == "grading" and job and job["status"] == "queued" and (task or {}).get("status") != "running":
        phase = "queued"
    return jsonable_encoder({
        "round_id": round_id,
        "chapter_id": row["chapter_id"],
        "chapter_title": chapter.get("title") or "",
        "set_id": chapter.get("set_id") or "",
        "set_title": chapter.get("set_title") or "",
        "round_number": row["round_number"],
        "status": row["status"],
        "phase": phase,
        "job_id": (job or {}).get("job_id"),
        "job_status": (job or {}).get("status"),
        "attempts": int((job or {}).get("attempts") or 0),
        "max_attempts": int((job or {}).get("max_attempts") or 0),
        "task_id": (job or {}).get("task_id"),
        "progress_done": int((task or {}).get("progress_done") or 0),
        "progress_total": int((task or {}).get("progress_total") or len(row["question_uids"])),
        "stage_message": (task or {}).get("stage_message") or "",
        "error_message": ((task or {}).get("error_message") or "") if phase == "failed" else "",
        "total_score": row.get("total_score"),
        "max_score": row.get("max_score"),
        "wrong_count": row.get("wrong_count"),
        "submitted_at": row.get("submitted_at"),
        "completed_at": row.get("completed_at"),
    })


async def retry_round(user_id: int, round_id: str) -> dict:
    """V4.3 批改失败后「重试」：failed → grading，重新入队（草稿原样保留）。"""
    row = await _require_round(user_id, round_id)
    if row["status"] != "failed":
        job = await job_repository.latest_for_target(user_id, job_queue.OP_GRADE, round_id)
        return _submit_view(round_id, job, row["status"])
    cap = max(1, int(getattr(get_settings(), "grade_user_concurrency", 2) or 2))
    if await job_repository.count_inflight(user_id, job_queue.OP_GRADE) >= cap:
        raise RateLimitError(f"已有 {cap} 章正在批改，稍后再重试")
    if not await repo.reopen_failed_round(user_id, round_id):
        raise KnowledgeBaseError("该轮当前不能重新批改")
    return await _enqueue_grade(user_id, round_id, row.get("draft") or {}, len(row["question_uids"]))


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
            # 缓存是服务端护栏之后写入的可信数据：保留审计标记（guard_flag / guard）
            checks = [RubricCheck.model_validate(c) for c in cached["checks"] if isinstance(c, dict) and c.get("rubric_id")]
            hit = grading_service.score_checks(rubrics, checks)
            hit.guard = cached.get("guard")
            return hit, "llm"
        if not await _consume_budget(user_id):
            logger.warning("study_llm_budget_exceeded", user_id=user_id)
        else:
            try:
                result = await study_llm.run_grading(
                    llm, question["stem"], question["standard_answer"], rubrics, user_answer
                )
                await llm_cache.set_cached(
                    redis, key, {"checks": [c.model_dump() for c in result.checks], "guard": result.guard}
                )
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
    await invalidate_set_list(user_id)


async def suspend_card_if_new(user_id: int, question_uid: str) -> None:
    async with repo.transaction() as cur:
        card = await repo.get_card(user_id, question_uid, cur=cur)
        if card is None or card["status"] != "active":
            return
        await repo.upsert_card(
            cur, user_id=user_id, question_uid=question_uid, chapter_id=card["chapter_id"],
            set_id=card["set_id"], state={**card, "status": "suspended"},
        )
    await invalidate_set_list(user_id)


async def _grade_core(task_id: Optional[str], user_id: int, round_id: str) -> None:
    """整章批改主体（失败抛出）。答题记录 upsert、错题卡 upsert，重试重跑是幂等的。"""
    if task_id:
        await repo.update_task(task_id, status="running", message="AI 正在批改")
    row = await repo.get_round(user_id, round_id)
    if row is None:
        raise ResourceNotFoundError("练习轮次不存在")
    questions = await repo.get_questions_by_uids(user_id, row["question_uids"])
    draft = row.get("draft") or {}
    total = len(questions)
    if task_id:
        await repo.update_task(task_id, done=0, total=total, message=f"AI 正在批改（0/{total}）")
    # V4.3：一轮内多题并发批改（每题仍走 缓存→预算→重试/熔断/降级；全局 LLM 舱壁另有上限）
    sem = asyncio.Semaphore(max(1, int(getattr(get_settings(), "grade_question_concurrency", 3) or 1)))
    done = 0

    async def grade(question: dict) -> None:
        nonlocal done
        async with sem:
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
            done += 1
            if task_id:
                await repo.update_task(task_id, done=done, total=total, message=f"AI 正在批改（{done}/{total}）")

    await asyncio.gather(*(grade(q) for q in questions))
    await repo.complete_round(round_id)
    await invalidate_set_list(user_id)
    if task_id:
        await repo.update_task(task_id, status="completed", done=total, message="批改完成")


async def _grade_failed(task_id: Optional[str], round_id: str, exc: BaseException) -> None:
    logger.warning("study_grade_failed", round_id=round_id, error=str(exc))
    await repo.set_round_status(round_id, "failed")
    if task_id:
        await repo.update_task(task_id, status="failed", message="批改失败", error=str(exc)[:500])


async def run_grade_job(task_id: str, user_id: int, round_id: str) -> None:
    """兼容入口（V4.0 已入队的 ARQ 消息 job_study_grade）：一次执行，失败即落库。"""
    try:
        await _grade_core(task_id, user_id, round_id)
    except Exception as exc:
        await _grade_failed(task_id, round_id, exc)


async def _job_grade(job: dict, attempt: int) -> None:
    await _grade_core(job.get("task_id"), job["user_id"], job["target_id"])


async def _job_grade_give_up(job: dict, exc: BaseException) -> None:
    await _grade_failed(job.get("task_id"), job["target_id"], exc)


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


async def due_reviews(user_id: int, limit: int = 50, cursor: Optional[str] = None) -> dict:
    limit = max(1, min(limit, MAX_PAGE_SIZE))
    cards = await repo.list_due_cards(user_id, _now(), limit, after=_decode_cursor(cursor))
    next_cursor = (
        _encode_cursor(cards[-1]["next_review_at"], cards[-1]["_id"]) if len(cards) == limit else None
    )
    return {
        "next_cursor": next_cursor,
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
    await invalidate_set_list(user_id)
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
    """偏好 + V4.2 能力位：is_demo（体验账号不显示偏好 / 提醒）、reminder_available（只有绑了邮箱的正式账号能开邮件提醒）。

    复习提醒只有邮件一个渠道；微信订阅消息提醒已下线（WECHAT_REMINDER_ENABLED 恒为 false，cron 不会走微信）。
    """
    return await repo.get_preferences(user_id)


async def update_preferences(
    user_id: int, granularity: Optional[str], reminder: Optional[bool]
) -> dict:
    prefs = await repo.get_preferences(user_id)
    if prefs.get("is_demo"):
        raise AuthorizationError(
            "体验账号不能设置偏好和提醒，用邮箱注册后就可以了", AuthorizationError.DEMO_LOCKED
        )
    if reminder and not prefs.get("reminder_available"):
        raise AuthorizationError(
            "复习提醒会发到邮箱，先用邮箱登录再打开", AuthorizationError.NEEDS_EMAIL
        )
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
    # 只走邮件渠道：候选人 SQL 已排除体验账号（is_demo=1）与没有邮箱的账号；微信提醒已下线，不做任何微信推送。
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


# ------------------------------------------------------------------ V4.1 任务处理器注册（API 与 worker 进程 import 本模块即注册）

job_queue.register(job_queue.OP_EXTRACT, _job_extract, _job_extract_give_up, _job_retry_notice)
job_queue.register(job_queue.OP_GRADE, _job_grade, _job_grade_give_up, _job_retry_notice)
