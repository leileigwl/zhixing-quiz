"""V4.0 学习工作台数据访问层：仅参数化 SQL 与事务，不放业务逻辑。

所有读写都带 user_id 条件，确保多用户数据隔离。
"""

from __future__ import annotations

import json
from contextlib import asynccontextmanager
from datetime import datetime
from typing import Any, Optional

import aiomysql

from app.core.db import get_mysql_pool
from app.core.exceptions import ServiceUnavailableError


def _pool() -> aiomysql.Pool:
    pool = get_mysql_pool()
    if pool is None:
        raise ServiceUnavailableError("数据库暂不可用，请稍后重试")
    return pool


@asynccontextmanager
async def _cursor(dict_rows: bool = True):
    async with _pool().acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor if dict_rows else aiomysql.Cursor) as cur:
            yield cur


@asynccontextmanager
async def transaction():
    """显式事务：yield DictCursor；异常回滚。"""
    async with _pool().acquire() as conn:
        await conn.begin()
        try:
            async with conn.cursor(aiomysql.DictCursor) as cur:
                yield cur
            await conn.commit()
        except BaseException:
            await conn.rollback()
            raise


def _loads(value: Any, default: Any) -> Any:
    if value is None or value == "":
        return default
    if isinstance(value, (list, dict)):
        return value
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return default


def _dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False)


# ------------------------------------------------------------------ uploaded_files


async def find_file_by_sha(user_id: int, sha256: str) -> Optional[dict]:
    async with _cursor() as cur:
        await cur.execute(
            "SELECT file_id, file_name, file_type, parsed_text FROM uploaded_files "
            "WHERE user_id = %s AND sha256 = %s AND parsed_text IS NOT NULL "
            "ORDER BY id DESC LIMIT 1",
            (user_id, sha256),
        )
        return await cur.fetchone()


async def create_file(
    file_id: str, user_id: int, sha256: str, file_name: str, file_type: str,
    file_size: int, storage_path: str, parsed_text: str,
) -> None:
    async with _cursor() as cur:
        await cur.execute(
            "INSERT INTO uploaded_files (file_id, user_id, sha256, file_name, file_type, "
            "file_size, storage_path, parsed_text) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
            (file_id, user_id, sha256, file_name, file_type, file_size, storage_path, parsed_text),
        )


# ------------------------------------------------------------------ learning_sets / chapters


async def create_set_with_chapters(
    *, set_id: str, user_id: int, title: str, source_mode: str, is_starter: bool,
    material_file_id: Optional[str], answer_file_id: Optional[str],
    chapters: list[dict],
) -> None:
    """chapters: [{chapter_id, order_index, title, handout_markdown, answer_text, chunks?}]

    V4.1：chunks（章内分块元数据）与章节同一事务写入，要么整本书都切好、要么都没有。
    """
    async with transaction() as cur:
        await cur.execute(
            "INSERT INTO learning_sets (set_id, user_id, title, source_mode, is_starter, "
            "chapter_count, material_file_id, answer_file_id) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
            (set_id, user_id, title, source_mode, int(is_starter), len(chapters),
             material_file_id, answer_file_id),
        )
        for ch in chapters:
            await cur.execute(
                "INSERT INTO learning_chapters (chapter_id, set_id, user_id, order_index, title, "
                "handout_markdown, answer_text) VALUES (%s, %s, %s, %s, %s, %s, %s)",
                (ch["chapter_id"], set_id, user_id, ch["order_index"], ch["title"],
                 ch["handout_markdown"], ch.get("answer_text")),
            )
            if ch.get("chunks"):
                await insert_chunks(cur, chapter_id=ch["chapter_id"], set_id=set_id, user_id=user_id,
                                    chunks=ch["chunks"])


async def insert_chunks(cur, *, chapter_id: str, set_id: str, user_id: int, chunks: list) -> None:
    """chunks: chunker_service.Chunk 列表（只存偏移量与哈希，不复制正文）。"""
    await cur.executemany(
        "INSERT INTO study_chapter_chunks (chapter_id, set_id, user_id, seq, section_title, start_offset, "
        "end_offset, token_estimate, content_hash) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)",
        [(chapter_id, set_id, user_id, c.seq, c.section_title[:255], c.start, c.end, c.token_estimate,
          c.content_hash) for c in chunks],
    )


async def save_chunks(*, chapter_id: str, set_id: str, user_id: int, chunks: list) -> None:
    """懒回填（V4.1 之前导入的章节没有分块元数据）：先删后插，幂等。"""
    async with transaction() as cur:
        await cur.execute("DELETE FROM study_chapter_chunks WHERE chapter_id = %s", (chapter_id,))
        if chunks:
            await insert_chunks(cur, chapter_id=chapter_id, set_id=set_id, user_id=user_id, chunks=chunks)


async def list_chunks(chapter_id: str) -> list[dict]:
    async with _cursor() as cur:
        await cur.execute(
            "SELECT seq, section_title, start_offset, end_offset, token_estimate, content_hash "
            "FROM study_chapter_chunks WHERE chapter_id = %s ORDER BY seq",
            (chapter_id,),
        )
        return list(await cur.fetchall())


async def chunk_stats(user_id: int, set_id: str) -> list[dict]:
    """章节树：每章每小节的块数 / token（一次 GROUP BY，不逐章查询）。"""
    async with _cursor() as cur:
        await cur.execute(
            "SELECT chapter_id, section_title, MIN(seq) AS first_seq, COUNT(*) AS chunk_count, "
            "SUM(token_estimate) AS token_estimate FROM study_chapter_chunks "
            "WHERE set_id = %s AND user_id = %s GROUP BY chapter_id, section_title ORDER BY chapter_id, first_seq",
            (set_id, user_id),
        )
        return list(await cur.fetchall())


async def find_set_by_files(
    user_id: int, material_file_id: str, answer_file_id: Optional[str]
) -> Optional[dict]:
    """同一用户重复上传同一份文件（sha256 命中同一 file_id）→ 复用已有学习集。"""
    async with _cursor() as cur:
        await cur.execute(
            "SELECT set_id, title, source_mode FROM learning_sets WHERE user_id = %s AND material_file_id = %s "
            "AND answer_file_id <=> %s ORDER BY id DESC LIMIT 1",
            (user_id, material_file_id, answer_file_id),
        )
        return await cur.fetchone()


async def claim_unlinked_sample_set(
    user_id: int, title: str, material_file_id: str, answer_file_id: Optional[str]
) -> Optional[dict]:
    """V4.1 早期预置的示例学习集没挂 file_id：导入同一份示例时认领它（补上 file_id），返回该学习集。"""
    async with transaction() as cur:
        await cur.execute(
            "SELECT set_id, title, source_mode FROM learning_sets WHERE user_id = %s AND title = %s "
            "AND is_starter = 0 AND material_file_id IS NULL ORDER BY id DESC LIMIT 1 FOR UPDATE",
            (user_id, title),
        )
        row = await cur.fetchone()
        if row is None:
            return None
        await cur.execute(
            "UPDATE learning_sets SET material_file_id = %s, answer_file_id = %s WHERE set_id = %s AND user_id = %s",
            (material_file_id, answer_file_id, row["set_id"], user_id),
        )
        return row


async def list_chapter_states(user_id: int, set_id: str) -> list[dict]:
    async with _cursor() as cur:
        await cur.execute(
            "SELECT chapter_id, order_index, title, extract_status, extract_error, "
            "CHAR_LENGTH(handout_markdown) AS char_count FROM learning_chapters "
            "WHERE set_id = %s AND user_id = %s ORDER BY order_index",
            (set_id, user_id),
        )
        return list(await cur.fetchall())


async def get_chapters_content(user_id: int, chapter_ids: list[str]) -> list[dict]:
    if not chapter_ids:
        return []
    placeholders = ", ".join(["%s"] * len(chapter_ids))
    async with _cursor() as cur:
        await cur.execute(
            "SELECT chapter_id, set_id, order_index, title, handout_markdown, answer_text, extract_status "
            f"FROM learning_chapters WHERE user_id = %s AND chapter_id IN ({placeholders}) ORDER BY order_index",
            (user_id, *chapter_ids),
        )
        return list(await cur.fetchall())


async def claim_starter_seed(user_id: int) -> bool:
    """原子占位：每个用户只预置一次《学习方法指南》。"""
    async with _cursor() as cur:
        await cur.execute(
            "UPDATE users SET starter_seeded = 1 WHERE id = %s AND starter_seeded = 0", (user_id,)
        )
        return cur.rowcount == 1


async def has_starter_set(user_id: int) -> bool:
    async with _cursor() as cur:
        await cur.execute(
            "SELECT 1 FROM learning_sets WHERE user_id = %s AND is_starter = 1 LIMIT 1", (user_id,)
        )
        return (await cur.fetchone()) is not None


async def list_sets(
    user_id: int, *, limit: Optional[int] = None, after: Optional[tuple[datetime, int]] = None
) -> list[dict]:
    """默认返回全部（兼容旧前端）；传 limit 时 keyset 分页：按 (sort_at, id) 倒序，after 为上一页最后一条。

    相关子查询分别走 idx_learning_chapters_set_status / idx_study_review_user_set（V4.1 补的复合索引）。
    """
    where = ""
    args: list[Any] = [user_id]
    if after is not None:
        where = (" AND (COALESCE(s.last_studied_at, s.created_at) < %s OR "
                 "(COALESCE(s.last_studied_at, s.created_at) = %s AND s.id < %s))")
        args += [after[0], after[0], after[1]]
    tail = ""
    if limit is not None:
        tail = " LIMIT %s"
        args.append(limit)
    async with _cursor() as cur:
        await cur.execute(
            """
            SELECT s.id AS _id, COALESCE(s.last_studied_at, s.created_at) AS _sort_at,
                   s.set_id, s.title, s.source_mode, s.is_starter, s.chapter_count,
                   s.last_studied_at, s.created_at,
                   (SELECT COUNT(*) FROM learning_chapters c
                     WHERE c.set_id = s.set_id AND c.extract_status = 'ready') AS ready_chapters,
                   (SELECT COUNT(*) FROM learning_chapters c
                     WHERE c.set_id = s.set_id AND EXISTS (
                       SELECT 1 FROM practice_rounds pr
                        WHERE pr.chapter_id = c.chapter_id AND pr.status = 'completed')) AS practiced_chapters,
                   (SELECT COUNT(*) FROM study_review_cards r
                     WHERE r.set_id = s.set_id AND r.user_id = s.user_id AND r.status = 'active') AS error_count
            FROM learning_sets s
            WHERE s.user_id = %s"""
            + where
            + " ORDER BY COALESCE(s.last_studied_at, s.created_at) DESC, s.id DESC"
            + tail,
            tuple(args),
        )
        return list(await cur.fetchall())


async def get_set(user_id: int, set_id: str) -> Optional[dict]:
    async with _cursor() as cur:
        await cur.execute(
            "SELECT set_id, user_id, title, source_mode, is_starter, chapter_count, "
            "last_studied_at, created_at FROM learning_sets WHERE set_id = %s AND user_id = %s",
            (set_id, user_id),
        )
        return await cur.fetchone()


async def list_chapters(user_id: int, set_id: str) -> list[dict]:
    async with _cursor() as cur:
        await cur.execute(
            """
            SELECT c.chapter_id, c.order_index, c.title, c.extract_status, c.granularity,
                   CHAR_LENGTH(c.handout_markdown) AS char_count,
                   (SELECT COUNT(*) FROM study_questions q
                     WHERE q.chapter_id = c.chapter_id AND q.status = 'active') AS question_count,
                   (SELECT COUNT(*) FROM practice_rounds r
                     WHERE r.chapter_id = c.chapter_id AND r.status = 'completed') AS rounds_completed
            FROM learning_chapters c
            WHERE c.set_id = %s AND c.user_id = %s
            ORDER BY c.order_index
            """,
            (set_id, user_id),
        )
        return list(await cur.fetchall())


async def delete_set(user_id: int, set_id: str) -> bool:
    async with transaction() as cur:
        await cur.execute(
            "DELETE FROM study_review_cards WHERE user_id = %s AND set_id = %s", (user_id, set_id)
        )
        await cur.execute(
            "DELETE FROM learning_sets WHERE set_id = %s AND user_id = %s", (set_id, user_id)
        )
        return cur.rowcount > 0


async def touch_set(user_id: int, set_id: str) -> None:
    async with _cursor() as cur:
        await cur.execute(
            "UPDATE learning_sets SET last_studied_at = NOW() WHERE set_id = %s AND user_id = %s",
            (set_id, user_id),
        )


async def get_chapter(user_id: int, chapter_id: str) -> Optional[dict]:
    async with _cursor() as cur:
        await cur.execute(
            """
            SELECT c.chapter_id, c.set_id, c.user_id, c.order_index, c.title, c.handout_markdown,
                   c.answer_text, c.extract_status, c.extract_mode, c.granularity, c.extract_prompt,
                   c.extract_error, c.etag_version, s.title AS set_title, s.source_mode
            FROM learning_chapters c JOIN learning_sets s ON s.set_id = c.set_id
            WHERE c.chapter_id = %s AND c.user_id = %s
            """,
            (chapter_id, user_id),
        )
        return await cur.fetchone()


async def update_chapter_extract_state(
    chapter_id: str, status: str, *, mode: Optional[str] = None, granularity: Optional[str] = None,
    prompt: Optional[str] = None, error: Optional[str] = None,
) -> None:
    async with _cursor() as cur:
        await cur.execute(
            "UPDATE learning_chapters SET extract_status = %s, "
            "extract_mode = COALESCE(%s, extract_mode), granularity = COALESCE(%s, granularity), "
            "extract_prompt = COALESCE(%s, extract_prompt), extract_error = %s, "
            "etag_version = etag_version + 1 WHERE chapter_id = %s",
            (status, mode, granularity, prompt, error, chapter_id),
        )


async def claim_chapter_for_extract(
    chapter_id: str, user_id: int, allowed: tuple[str, ...] = ("outlined", "failed", "preview")
) -> bool:
    """原子地把 outlined/failed/preview 章节置为 extracting，防重复触发（整书批量只认 outlined/failed）。"""
    placeholders = ", ".join(["%s"] * len(allowed))
    async with _cursor() as cur:
        await cur.execute(
            "UPDATE learning_chapters SET extract_status = 'extracting', extract_error = NULL "
            f"WHERE chapter_id = %s AND user_id = %s AND extract_status IN ({placeholders})",
            (chapter_id, user_id, *allowed),
        )
        return cur.rowcount == 1


# ------------------------------------------------------------------ questions


def _question_row(row: dict) -> dict:
    row = dict(row)
    # 存量数据里可能有旧分值：统一按每个采分点 1 分返回
    row["rubrics"] = [{**r, "score": 1.0} for r in _loads(row.pop("rubrics_json", None), []) if isinstance(r, dict)]
    return row


async def replace_questions(
    *, chapter_id: str, set_id: str, user_id: int, status: str, questions: list[dict],
    keep_uids: bool = False,
) -> None:
    """用新题目替换该章节的 preview 题；confirm 时（status=active）也会归档旧 active 题。

    questions: [{question_uid, order_index, stem, rubrics, standard_answer, source_anchor, source_origin}]
    """
    async with transaction() as cur:
        await cur.execute(
            "DELETE FROM study_questions WHERE chapter_id = %s AND user_id = %s AND status = 'preview'",
            (chapter_id, user_id),
        )
        if status == "active":
            uids = [q["question_uid"] for q in questions] if keep_uids else []
            if uids:
                placeholders = ", ".join(["%s"] * len(uids))
                await cur.execute(
                    "UPDATE study_questions SET status = 'archived' WHERE chapter_id = %s AND user_id = %s "
                    f"AND status = 'active' AND question_uid NOT IN ({placeholders})",
                    (chapter_id, user_id, *uids),
                )
            else:
                await cur.execute(
                    "UPDATE study_questions SET status = 'archived' WHERE chapter_id = %s "
                    "AND user_id = %s AND status = 'active'",
                    (chapter_id, user_id),
                )
        for q in questions:
            await cur.execute(
                "INSERT INTO study_questions (question_uid, chapter_id, set_id, user_id, order_index, stem, "
                "rubrics_json, standard_answer, source_anchor, source_origin, status) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) "
                "ON DUPLICATE KEY UPDATE order_index = VALUES(order_index), stem = VALUES(stem), "
                "rubrics_json = VALUES(rubrics_json), standard_answer = VALUES(standard_answer), "
                "source_anchor = VALUES(source_anchor), status = VALUES(status)",
                (q["question_uid"], chapter_id, set_id, user_id, q["order_index"], q["stem"],
                 _dumps(q["rubrics"]), q["standard_answer"], q.get("source_anchor") or "",
                 q.get("source_origin") or "extracted", status),
            )
        if status == "active":
            await cur.execute(
                "UPDATE learning_chapters SET extract_status = 'ready', extract_error = NULL, "
                "etag_version = etag_version + 1 WHERE chapter_id = %s AND user_id = %s",
                (chapter_id, user_id),
            )


async def list_questions(user_id: int, chapter_id: str, status: str = "active") -> list[dict]:
    async with _cursor() as cur:
        await cur.execute(
            "SELECT question_uid, chapter_id, set_id, order_index, stem, rubrics_json, standard_answer, "
            "source_anchor, source_origin FROM study_questions "
            "WHERE chapter_id = %s AND user_id = %s AND status = %s ORDER BY order_index, id",
            (chapter_id, user_id, status),
        )
        return [_question_row(r) for r in await cur.fetchall()]


async def get_questions_by_uids(user_id: int, uids: list[str]) -> list[dict]:
    if not uids:
        return []
    placeholders = ", ".join(["%s"] * len(uids))
    async with _cursor() as cur:
        await cur.execute(
            "SELECT question_uid, chapter_id, set_id, order_index, stem, rubrics_json, standard_answer, "
            "source_anchor, source_origin FROM study_questions "
            f"WHERE user_id = %s AND question_uid IN ({placeholders})",
            (user_id, *uids),
        )
        rows = {r["question_uid"]: _question_row(r) for r in await cur.fetchall()}
    return [rows[u] for u in uids if u in rows]


# ------------------------------------------------------------------ rounds


def _round_row(row: Optional[dict]) -> Optional[dict]:
    if row is None:
        return None
    row = dict(row)
    row["question_uids"] = _loads(row.pop("question_uids_json", None), [])
    row["draft"] = _loads(row.pop("draft_json", None), {})
    for key in ("total_score", "max_score"):
        if row.get(key) is not None:
            row[key] = float(row[key])
    return row


_ROUND_COLS = (
    "round_id, chapter_id, user_id, round_number, mode, status, question_uids_json, draft_json, "
    "total_score, max_score, wrong_count, submitted_at, completed_at, created_at"
)


async def list_rounds(user_id: int, chapter_id: str) -> list[dict]:
    async with _cursor() as cur:
        await cur.execute(
            f"SELECT {_ROUND_COLS} FROM practice_rounds WHERE chapter_id = %s AND user_id = %s "
            "ORDER BY round_number DESC",
            (chapter_id, user_id),
        )
        return [_round_row(r) for r in await cur.fetchall()]


async def get_round(user_id: int, round_id: str) -> Optional[dict]:
    async with _cursor() as cur:
        await cur.execute(
            f"SELECT {_ROUND_COLS} FROM practice_rounds WHERE round_id = %s AND user_id = %s",
            (round_id, user_id),
        )
        return _round_row(await cur.fetchone())


async def last_completed_error_uids(user_id: int, chapter_id: str) -> Optional[set[str]]:
    async with _cursor() as cur:
        await cur.execute(
            "SELECT round_id FROM practice_rounds WHERE chapter_id = %s AND user_id = %s "
            "AND status = 'completed' ORDER BY round_number DESC LIMIT 1",
            (chapter_id, user_id),
        )
        row = await cur.fetchone()
        if not row:
            return None
        await cur.execute(
            "SELECT question_uid FROM study_answer_records WHERE round_id = %s AND is_error = 1",
            (row["round_id"],),
        )
        return {r["question_uid"] for r in await cur.fetchall()}


async def create_round(
    *, round_id: str, chapter_id: str, user_id: int, mode: str, question_uids: list[str]
) -> int:
    async with transaction() as cur:
        await cur.execute(
            "SELECT COALESCE(MAX(round_number), 0) AS n FROM practice_rounds "
            "WHERE chapter_id = %s AND user_id = %s FOR UPDATE",
            (chapter_id, user_id),
        )
        number = int((await cur.fetchone())["n"]) + 1
        await cur.execute(
            "INSERT INTO practice_rounds (round_id, chapter_id, user_id, round_number, mode, status, "
            "question_uids_json, draft_json) VALUES (%s, %s, %s, %s, %s, 'draft', %s, '{}')",
            (round_id, chapter_id, user_id, number, mode, _dumps(question_uids)),
        )
        return number


async def find_draft_round(user_id: int, chapter_id: str) -> Optional[dict]:
    async with _cursor() as cur:
        await cur.execute(
            f"SELECT {_ROUND_COLS} FROM practice_rounds WHERE chapter_id = %s AND user_id = %s "
            "AND status IN ('draft', 'grading') ORDER BY round_number DESC LIMIT 1",
            (chapter_id, user_id),
        )
        return _round_row(await cur.fetchone())


async def save_draft(user_id: int, round_id: str, draft: dict) -> bool:
    async with _cursor() as cur:
        await cur.execute(
            "UPDATE practice_rounds SET draft_json = %s WHERE round_id = %s AND user_id = %s "
            "AND status = 'draft'",
            (_dumps(draft), round_id, user_id),
        )
        return cur.rowcount == 1


async def mark_round_grading(user_id: int, round_id: str, draft: dict) -> bool:
    """幂等交卷：仅 draft → grading 成功一次。"""
    async with _cursor() as cur:
        await cur.execute(
            "UPDATE practice_rounds SET status = 'grading', draft_json = %s, submitted_at = NOW() "
            "WHERE round_id = %s AND user_id = %s AND status = 'draft'",
            (_dumps(draft), round_id, user_id),
        )
        return cur.rowcount == 1


async def reopen_failed_round(user_id: int, round_id: str) -> bool:
    """死信重放：failed → grading（草稿仍在，重新批改）。"""
    async with _cursor() as cur:
        await cur.execute(
            "UPDATE practice_rounds SET status = 'grading' WHERE round_id = %s AND user_id = %s "
            "AND status = 'failed'",
            (round_id, user_id),
        )
        return cur.rowcount == 1


async def set_round_status(round_id: str, status: str) -> None:
    async with _cursor() as cur:
        await cur.execute(
            "UPDATE practice_rounds SET status = %s WHERE round_id = %s", (status, round_id)
        )


async def save_answer_record(
    *, round_id: str, question_uid: str, user_id: int, user_answer: str, checks: list[dict],
    score: float, max_score: float, grader: str, auto_wrong: bool,
) -> None:
    async with _cursor() as cur:
        await cur.execute(
            "INSERT INTO study_answer_records (round_id, question_uid, user_id, user_answer, "
            "rubric_checks_json, score, max_score, grader, auto_wrong, is_error) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s) "
            "ON DUPLICATE KEY UPDATE user_answer = VALUES(user_answer), "
            "rubric_checks_json = VALUES(rubric_checks_json), score = VALUES(score), "
            "max_score = VALUES(max_score), grader = VALUES(grader), auto_wrong = VALUES(auto_wrong), "
            "is_error = VALUES(auto_wrong) OR manual_error_flag",
            (round_id, question_uid, user_id, user_answer, _dumps(checks), score, max_score,
             grader, int(auto_wrong), int(auto_wrong)),
        )


async def complete_round(round_id: str) -> None:
    async with _cursor() as cur:
        await cur.execute(
            """
            UPDATE practice_rounds r
            JOIN (SELECT round_id, SUM(score) s, SUM(max_score) m, SUM(is_error) w
                    FROM study_answer_records WHERE round_id = %s GROUP BY round_id) a
              ON a.round_id = r.round_id
            SET r.status = 'completed', r.total_score = a.s, r.max_score = a.m,
                r.wrong_count = a.w, r.completed_at = NOW()
            WHERE r.round_id = %s
            """,
            (round_id, round_id),
        )


async def list_answer_records(round_id: str) -> list[dict]:
    async with _cursor() as cur:
        await cur.execute(
            "SELECT question_uid, user_answer, rubric_checks_json, score, max_score, grader, "
            "auto_wrong, manual_error_flag, is_error FROM study_answer_records WHERE round_id = %s",
            (round_id,),
        )
        rows = []
        for r in await cur.fetchall():
            r = dict(r)
            r["checks"] = _loads(r.pop("rubric_checks_json", None), [])
            r["score"] = float(r["score"])
            r["max_score"] = float(r["max_score"])
            for key in ("auto_wrong", "manual_error_flag", "is_error"):
                r[key] = bool(r[key])
            rows.append(r)
        return rows


async def set_manual_flag(user_id: int, round_id: str, question_uid: str, flagged: bool) -> Optional[bool]:
    """返回新的 is_error；记录不存在返回 None。"""
    async with transaction() as cur:
        await cur.execute(
            "SELECT auto_wrong FROM study_answer_records WHERE round_id = %s AND question_uid = %s "
            "AND user_id = %s FOR UPDATE",
            (round_id, question_uid, user_id),
        )
        row = await cur.fetchone()
        if row is None:
            return None
        is_error = bool(row["auto_wrong"]) or flagged
        await cur.execute(
            "UPDATE study_answer_records SET manual_error_flag = %s, is_error = %s "
            "WHERE round_id = %s AND question_uid = %s",
            (int(flagged), int(is_error), round_id, question_uid),
        )
        await cur.execute(
            "UPDATE practice_rounds SET wrong_count = (SELECT COALESCE(SUM(is_error), 0) "
            "FROM study_answer_records WHERE round_id = %s) WHERE round_id = %s",
            (round_id, round_id),
        )
        return is_error


# ------------------------------------------------------------------ review cards


def _card_row(row: Optional[dict]) -> Optional[dict]:
    if row is None:
        return None
    row = dict(row)
    row["ease_factor"] = float(row["ease_factor"])
    return row


async def get_card(user_id: int, question_uid: str, cur=None) -> Optional[dict]:
    sql = (
        "SELECT user_id, question_uid, chapter_id, set_id, repetition, interval_days, ease_factor, "
        "good_streak, status, next_review_at, last_reviewed_at FROM study_review_cards "
        "WHERE user_id = %s AND question_uid = %s"
    )
    if cur is not None:
        await cur.execute(sql + " FOR UPDATE", (user_id, question_uid))
        return _card_row(await cur.fetchone())
    async with _cursor() as c:
        await c.execute(sql, (user_id, question_uid))
        return _card_row(await c.fetchone())


async def upsert_card(cur, *, user_id: int, question_uid: str, chapter_id: str, set_id: str,
                      state: dict) -> None:
    await cur.execute(
        "INSERT INTO study_review_cards (user_id, question_uid, chapter_id, set_id, repetition, "
        "interval_days, ease_factor, good_streak, status, next_review_at, last_reviewed_at) "
        "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) "
        "ON DUPLICATE KEY UPDATE repetition = VALUES(repetition), interval_days = VALUES(interval_days), "
        "ease_factor = VALUES(ease_factor), good_streak = VALUES(good_streak), status = VALUES(status), "
        "next_review_at = VALUES(next_review_at), last_reviewed_at = VALUES(last_reviewed_at)",
        (user_id, question_uid, chapter_id, set_id, state["repetition"], state["interval_days"],
         state["ease_factor"], state["good_streak"], state["status"], state["next_review_at"],
         state.get("last_reviewed_at")),
    )


async def list_due_cards(
    user_id: int, now: datetime, limit: int = 50, after: Optional[tuple[datetime, int]] = None
) -> list[dict]:
    """到期卡：走 idx_study_review_due (user_id, status, next_review_at)；keyset 游标 (next_review_at, id)。

    复习过程中卡片的 next_review_at 会被改到未来，用 OFFSET 翻页会跳过 / 重复，所以用 keyset。
    """
    cursor_sql = ""
    args: list[Any] = [user_id, now]
    if after is not None:
        cursor_sql = " AND (r.next_review_at > %s OR (r.next_review_at = %s AND r.id > %s))"
        args += [after[0], after[0], after[1]]
    args.append(limit)
    async with _cursor() as cur:
        await cur.execute(
            """
            SELECT r.id AS _id, r.question_uid, r.chapter_id, r.set_id, r.next_review_at, r.repetition,
                   q.stem, c.title AS chapter_title, s.title AS set_title
            FROM study_review_cards r
            JOIN study_questions q ON q.question_uid = r.question_uid
            JOIN learning_chapters c ON c.chapter_id = r.chapter_id
            JOIN learning_sets s ON s.set_id = r.set_id
            WHERE r.user_id = %s AND r.status = 'active' AND q.status = 'active' AND r.next_review_at <= %s"""
            + cursor_sql
            + " ORDER BY r.next_review_at, r.id LIMIT %s",
            tuple(args),
        )
        return list(await cur.fetchall())


async def review_summary(user_id: int, now: datetime) -> dict:
    async with _cursor() as cur:
        await cur.execute(
            "SELECT "
            "COALESCE(SUM(status = 'active' AND next_review_at <= %s), 0) AS due, "
            "COALESCE(SUM(status = 'active'), 0) AS active, "
            "COALESCE(SUM(status = 'mastered'), 0) AS mastered "
            "FROM study_review_cards WHERE user_id = %s",
            (now, user_id),
        )
        row = await cur.fetchone() or {}
        return {k: int(row.get(k) or 0) for k in ("due", "active", "mastered")}


async def recent_drafts(user_id: int, limit: int = 5) -> list[dict]:
    async with _cursor() as cur:
        await cur.execute(
            """
            SELECT r.round_id, r.round_number, r.status, r.updated_at, c.chapter_id, c.title AS chapter_title,
                   s.set_id, s.title AS set_title
            FROM practice_rounds r
            JOIN learning_chapters c ON c.chapter_id = r.chapter_id
            JOIN learning_sets s ON s.set_id = c.set_id
            WHERE r.user_id = %s AND r.status IN ('draft', 'grading')
            ORDER BY r.updated_at DESC LIMIT %s
            """,
            (user_id, limit),
        )
        return list(await cur.fetchall())


# ------------------------------------------------------------------ tasks


async def create_task(task_id: str, user_id: int, task_type: str, target_id: str, total: int) -> None:
    async with _cursor() as cur:
        await cur.execute(
            "INSERT INTO study_tasks (task_id, user_id, task_type, target_id, status, progress_total, "
            "stage_message) VALUES (%s, %s, %s, %s, 'pending', %s, '排队中')",
            (task_id, user_id, task_type, target_id, total),
        )


async def update_task(
    task_id: str, *, status: Optional[str] = None, done: Optional[int] = None,
    total: Optional[int] = None, message: Optional[str] = None, error: Optional[str] = None,
) -> None:
    async with _cursor() as cur:
        await cur.execute(
            "UPDATE study_tasks SET status = COALESCE(%s, status), progress_done = COALESCE(%s, progress_done), "
            "progress_total = COALESCE(%s, progress_total), stage_message = COALESCE(%s, stage_message), "
            "error_message = COALESCE(%s, error_message) WHERE task_id = %s",
            (status, done, total, message, (error or None) and error[:500], task_id),
        )


async def get_task(user_id: int, task_id: str) -> Optional[dict]:
    async with _cursor() as cur:
        await cur.execute(
            "SELECT task_id, task_type, target_id, status, progress_done, progress_total, stage_message, "
            "error_message FROM study_tasks WHERE task_id = %s AND user_id = %s",
            (task_id, user_id),
        )
        return await cur.fetchone()


# ------------------------------------------------------------------ user prefs


async def get_preferences(user_id: int) -> dict:
    async with _cursor() as cur:
        await cur.execute(
            "SELECT default_granularity, review_reminder_enabled, email, is_demo FROM users WHERE id = %s",
            (user_id,),
        )
        row = await cur.fetchone() or {}
    is_demo = bool(row.get("is_demo"))
    has_email = bool((row.get("email") or "").strip())
    return {
        "default_granularity": row.get("default_granularity") or "medium",
        # 体验账号 / 没邮箱的账号即使库里残留 1 也按关闭展示（cron 同样不会发）
        "review_reminder_enabled": bool(row.get("review_reminder_enabled")) and has_email and not is_demo,
        "is_demo": is_demo,
        "reminder_available": has_email and not is_demo,
    }


async def set_review_reminder(user_id: int, enabled: bool) -> None:
    async with _cursor() as cur:
        await cur.execute(
            "UPDATE users SET review_reminder_enabled = %s WHERE id = %s", (int(enabled), user_id)
        )


async def list_reminder_candidates(now: datetime, today) -> list[dict]:
    """开启提醒、有邮箱、今天还没提醒过、且有到期卡的用户（含到期数与来源学习集）。"""
    async with _cursor() as cur:
        await cur.execute(
            """
            SELECT u.id AS user_id, u.email, COUNT(*) AS due_count,
                   GROUP_CONCAT(DISTINCT s.title ORDER BY s.title SEPARATOR '\n') AS sources
            FROM users u
            JOIN study_review_cards r ON r.user_id = u.id
            JOIN study_questions q ON q.question_uid = r.question_uid AND q.status = 'active'
            JOIN learning_sets s ON s.set_id = r.set_id
            WHERE u.review_reminder_enabled = 1 AND u.is_demo = 0
              AND u.email IS NOT NULL AND u.email <> ''
              AND (u.last_review_reminder_date IS NULL OR u.last_review_reminder_date < %s)
              AND r.status = 'active' AND r.next_review_at <= %s
            GROUP BY u.id, u.email
            """,
            (today, now),
        )
        return list(await cur.fetchall())


async def claim_reminder_day(user_id: int, today) -> bool:
    """原子占位：同一用户同一天只提醒一次（多 worker 并发安全）。"""
    async with _cursor() as cur:
        await cur.execute(
            "UPDATE users SET last_review_reminder_date = %s WHERE id = %s "
            "AND (last_review_reminder_date IS NULL OR last_review_reminder_date < %s)",
            (today, user_id, today),
        )
        return cur.rowcount == 1


async def list_chapter_ids(user_id: int, set_id: str) -> list[str]:
    async with _cursor() as cur:
        await cur.execute(
            "SELECT chapter_id FROM learning_chapters WHERE set_id = %s AND user_id = %s",
            (set_id, user_id),
        )
        return [r["chapter_id"] for r in await cur.fetchall()]


async def get_default_granularity(user_id: int) -> str:
    async with _cursor() as cur:
        await cur.execute("SELECT default_granularity FROM users WHERE id = %s", (user_id,))
        row = await cur.fetchone()
        return (row or {}).get("default_granularity") or "medium"


async def set_default_granularity(user_id: int, value: str) -> None:
    async with _cursor() as cur:
        await cur.execute(
            "UPDATE users SET default_granularity = %s WHERE id = %s", (value, user_id)
        )


async def user_practice_stats(user_id: int) -> dict:
    """「我的」档案统计：完成轮次、过关作答数、平均得分率（0-100）。"""
    async with _cursor() as cur:
        await cur.execute(
            "SELECT COUNT(*) AS n, COALESCE(SUM(total_score), 0) AS s, COALESCE(SUM(max_score), 0) AS m "
            "FROM practice_rounds WHERE user_id = %s AND status = 'completed'",
            (user_id,),
        )
        rounds = await cur.fetchone() or {}
        await cur.execute(
            "SELECT COUNT(*) AS n FROM study_answer_records WHERE user_id = %s AND is_error = 0",
            (user_id,),
        )
        passed = await cur.fetchone() or {}
    max_score = float(rounds.get("m") or 0)
    return {
        "rounds_completed": int(rounds.get("n") or 0),
        "answers_passed": int(passed.get("n") or 0),
        "average_accuracy": round(float(rounds.get("s") or 0) / max_score * 100) if max_score else 0,
    }
