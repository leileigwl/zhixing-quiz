"""数据库幂等列迁移与启动自愈测试"""

from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.core.db import (
    COLUMN_MIGRATIONS,
    SCHEMA_STATEMENTS,
    _ensure_column_migrations,
    recover_stale_jobs,
)


@pytest.mark.asyncio
async def test_ensure_column_migrations_adds_only_missing_columns():
    cursor = AsyncMock()
    # 模拟前 2 列不存在 (0)，其余列已存在 (1)
    remaining = max(0, len(COLUMN_MIGRATIONS) - 2)
    cursor.fetchone = AsyncMock(side_effect=[(0,), (0,)] + [(1,)] * remaining)

    await _ensure_column_migrations(cursor, "zhixing_quiz")

    alter_calls = [
        call.args[0]
        for call in cursor.execute.await_args_list
        if call.args[0].startswith("ALTER TABLE")
    ]
    assert len(alter_calls) == 2
    assert "`users` ADD COLUMN `streak_days`" in alter_calls[0]
    assert "`users` ADD COLUMN `last_practice_date`" in alter_calls[1]


def test_v4_tables_registered_and_v2_tables_gone():
    joined = "\n".join(SCHEMA_STATEMENTS)
    for tbl in (
        "users", "uploaded_files", "learning_sets", "learning_chapters", "study_questions",
        "practice_rounds", "study_answer_records", "study_review_cards", "study_tasks",
        "study_chapter_chunks", "study_jobs",
    ):
        assert f"CREATE TABLE IF NOT EXISTS {tbl} " in joined
    for old in ("domains", "quiz_sessions", "kb_documents", "user_knowledge_mastery", "subscribe_quotas"):
        assert f"CREATE TABLE IF NOT EXISTS {old} " not in joined
    assert all(table == "users" for table, _, _ in COLUMN_MIGRATIONS)


@pytest.mark.asyncio
async def test_ensure_column_migrations_is_idempotent_when_all_exist():
    cursor = AsyncMock()
    cursor.fetchone = AsyncMock(side_effect=[(1,)] * len(COLUMN_MIGRATIONS))

    await _ensure_column_migrations(cursor, "zhixing_quiz")

    alter_calls = [
        call.args[0]
        for call in cursor.execute.await_args_list
        if call.args[0].startswith("ALTER TABLE")
    ]
    assert alter_calls == []


@pytest.mark.asyncio
async def test_recover_stale_jobs_resets_study_tasks_chapters_rounds():
    cursor = AsyncMock()
    rowcounts = iter([2, 1, 3, 1])

    async def fake_execute(sql, *args):
        cursor.rowcount = next(rowcounts)

    cursor.execute = AsyncMock(side_effect=fake_execute)

    conn = MagicMock()
    conn.cursor.return_value.__aenter__ = AsyncMock(return_value=cursor)
    conn.cursor.return_value.__aexit__ = AsyncMock(return_value=False)

    pool = MagicMock()
    pool.acquire.return_value.__aenter__ = AsyncMock(return_value=conn)
    pool.acquire.return_value.__aexit__ = AsyncMock(return_value=False)

    mock_settings = MagicMock()
    mock_settings.enable_arq_queue = False

    with (
        patch("app.core.db.get_mysql_pool", return_value=pool),
        patch("app.core.db.get_settings", return_value=mock_settings),
    ):
        tasks, docs = await recover_stale_jobs()

    assert (tasks, docs) == (3, 4)
    executed_sqls = [call.args[0] for call in cursor.execute.await_args_list]
    assert any("UPDATE study_tasks SET status = 'failed'" in sql for sql in executed_sqls)
    assert any("extract_status = 'failed'" in sql for sql in executed_sqls)
    assert any("UPDATE practice_rounds SET status = 'draft'" in sql for sql in executed_sqls)
    assert any("UPDATE study_jobs SET status = 'failed'" in sql for sql in executed_sqls)

    mock_settings.enable_arq_queue = True
    with (
        patch("app.core.db.get_mysql_pool", return_value=pool),
        patch("app.core.db.get_settings", return_value=mock_settings),
    ):
        arq_tasks, arq_docs = await recover_stale_jobs()
    assert (arq_tasks, arq_docs) == (0, 0)


def test_users_table_has_nullable_unique_email():
    users_ddl = next(s for s in SCHEMA_STATEMENTS if "CREATE TABLE IF NOT EXISTS users" in s)
    assert "email VARCHAR(254) NULL" in users_ddl
    assert "UNIQUE KEY uk_users_email (email)" in users_ddl
    assert ("users", "email", "VARCHAR(254) NULL") in COLUMN_MIGRATIONS


@pytest.mark.asyncio
async def test_ensure_index_migrations_adds_missing_email_unique_index():
    from app.core.db import INDEX_MIGRATIONS, _ensure_index_migrations

    cursor = AsyncMock()
    cursor.fetchone = AsyncMock(side_effect=[(0,)] * len(INDEX_MIGRATIONS))
    await _ensure_index_migrations(cursor, "zhixing_quiz")
    alters = [c.args[0] for c in cursor.execute.await_args_list if c.args[0].startswith("ALTER")]
    assert alters[0] == "ALTER TABLE `users` ADD UNIQUE KEY `uk_users_email` (`email`)"
    assert len(alters) == len(INDEX_MIGRATIONS)  # V4.1 起还会补齐热点查询复合索引
    # V4.1 一键体验：到期清理按 (is_demo, demo_expires_at) 扫描
    assert "ALTER TABLE `users` ADD KEY `idx_users_demo_expiry` (`is_demo`, `demo_expires_at`)" in alters

    cursor = AsyncMock()
    cursor.fetchone = AsyncMock(side_effect=[(1,)] * len(INDEX_MIGRATIONS))
    await _ensure_index_migrations(cursor, "zhixing_quiz")
    assert not [c for c in cursor.execute.await_args_list if c.args[0].startswith("ALTER")]
