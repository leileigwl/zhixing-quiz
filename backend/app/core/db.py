"""MySQL 连接池、V4 学习工作台建表 DDL、幂等列迁移与启动自愈（V2 旧表已在 Slice 4 下线，不再创建）。"""

from __future__ import annotations

from typing import Final

import aiomysql
import structlog

from app.core.config import get_settings

logger = structlog.get_logger()

_pool: aiomysql.Pool | None = None

SCHEMA_STATEMENTS: Final[list[str]] = [
    """
    CREATE TABLE IF NOT EXISTS users (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        openid VARCHAR(64) NOT NULL,
        email VARCHAR(254) NULL,
        nickname VARCHAR(100) NOT NULL DEFAULT '学习者',
        avatar_url VARCHAR(500) NOT NULL DEFAULT '',
        total_xp INT NOT NULL DEFAULT 0,
        streak_days INT NOT NULL DEFAULT 0,
        last_practice_date DATE NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uk_users_openid (openid),
        UNIQUE KEY uk_users_email (email)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
]

# ------------------------------------------------------------------ V4.0 学习工作台（与 V2 表并存，Slice 4 再下线旧表）
_V4_TABLE_OPTS = "ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"

V4_SCHEMA_STATEMENTS: Final[list[str]] = [
    f"""
    CREATE TABLE IF NOT EXISTS uploaded_files (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        file_id VARCHAR(64) NOT NULL,
        user_id BIGINT UNSIGNED NOT NULL,
        sha256 CHAR(64) NOT NULL,
        file_name VARCHAR(255) NOT NULL,
        file_type VARCHAR(10) NOT NULL,
        file_size INT NOT NULL DEFAULT 0,
        storage_path VARCHAR(500) NOT NULL DEFAULT '',
        parsed_text LONGTEXT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uk_uploaded_files_file_id (file_id),
        KEY idx_uploaded_files_user_sha (user_id, sha256),
        CONSTRAINT fk_uploaded_files_user_id FOREIGN KEY (user_id) REFERENCES users (id)
            ON DELETE CASCADE ON UPDATE CASCADE
    ) {_V4_TABLE_OPTS}
    """,
    f"""
    CREATE TABLE IF NOT EXISTS learning_sets (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        set_id VARCHAR(64) NOT NULL,
        user_id BIGINT UNSIGNED NOT NULL,
        title VARCHAR(255) NOT NULL,
        source_mode VARCHAR(20) NOT NULL DEFAULT 'single_article',
        is_starter TINYINT(1) NOT NULL DEFAULT 0,
        chapter_count INT NOT NULL DEFAULT 0,
        material_file_id VARCHAR(64) NULL,
        answer_file_id VARCHAR(64) NULL,
        last_studied_at DATETIME NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uk_learning_sets_set_id (set_id),
        KEY idx_learning_sets_user_studied (user_id, last_studied_at),
        CONSTRAINT fk_learning_sets_user_id FOREIGN KEY (user_id) REFERENCES users (id)
            ON DELETE CASCADE ON UPDATE CASCADE
    ) {_V4_TABLE_OPTS}
    """,
    f"""
    CREATE TABLE IF NOT EXISTS learning_chapters (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        chapter_id VARCHAR(64) NOT NULL,
        set_id VARCHAR(64) NOT NULL,
        user_id BIGINT UNSIGNED NOT NULL,
        order_index INT NOT NULL,
        title VARCHAR(255) NOT NULL,
        handout_markdown LONGTEXT NOT NULL,
        answer_text LONGTEXT NULL,
        extract_status VARCHAR(16) NOT NULL DEFAULT 'outlined',
        extract_mode VARCHAR(16) NULL,
        granularity VARCHAR(10) NULL,
        extract_prompt VARCHAR(500) NULL,
        extract_error VARCHAR(500) NULL,
        etag_version INT NOT NULL DEFAULT 1,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uk_learning_chapters_chapter_id (chapter_id),
        UNIQUE KEY uk_learning_chapters_set_order (set_id, order_index),
        KEY idx_learning_chapters_user (user_id),
        CONSTRAINT fk_learning_chapters_set_id FOREIGN KEY (set_id) REFERENCES learning_sets (set_id)
            ON DELETE CASCADE ON UPDATE CASCADE
    ) {_V4_TABLE_OPTS}
    """,
    f"""
    CREATE TABLE IF NOT EXISTS study_questions (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        question_uid VARCHAR(96) NOT NULL,
        chapter_id VARCHAR(64) NOT NULL,
        set_id VARCHAR(64) NOT NULL,
        user_id BIGINT UNSIGNED NOT NULL,
        order_index INT NOT NULL DEFAULT 0,
        stem TEXT NOT NULL,
        rubrics_json JSON NOT NULL,
        standard_answer MEDIUMTEXT NOT NULL,
        source_anchor TEXT NULL,
        source_origin VARCHAR(24) NOT NULL DEFAULT 'extracted',
        status VARCHAR(12) NOT NULL DEFAULT 'preview',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uk_study_questions_uid (question_uid),
        KEY idx_study_questions_chapter (chapter_id, status, order_index),
        CONSTRAINT fk_study_questions_chapter_id FOREIGN KEY (chapter_id)
            REFERENCES learning_chapters (chapter_id) ON DELETE CASCADE ON UPDATE CASCADE
    ) {_V4_TABLE_OPTS}
    """,
    f"""
    CREATE TABLE IF NOT EXISTS practice_rounds (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        round_id VARCHAR(64) NOT NULL,
        chapter_id VARCHAR(64) NOT NULL,
        user_id BIGINT UNSIGNED NOT NULL,
        round_number INT NOT NULL,
        mode VARCHAR(16) NOT NULL DEFAULT 'full',
        status VARCHAR(12) NOT NULL DEFAULT 'draft',
        question_uids_json JSON NOT NULL,
        draft_json MEDIUMTEXT NULL,
        total_score DECIMAL(8, 2) NULL,
        max_score DECIMAL(8, 2) NULL,
        wrong_count INT NOT NULL DEFAULT 0,
        submitted_at DATETIME NULL,
        completed_at DATETIME NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uk_practice_rounds_round_id (round_id),
        UNIQUE KEY uk_practice_rounds_number (chapter_id, user_id, round_number),
        CONSTRAINT fk_practice_rounds_chapter_id FOREIGN KEY (chapter_id)
            REFERENCES learning_chapters (chapter_id) ON DELETE CASCADE ON UPDATE CASCADE
    ) {_V4_TABLE_OPTS}
    """,
    f"""
    CREATE TABLE IF NOT EXISTS study_answer_records (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        round_id VARCHAR(64) NOT NULL,
        question_uid VARCHAR(96) NOT NULL,
        user_id BIGINT UNSIGNED NOT NULL,
        user_answer MEDIUMTEXT NULL,
        rubric_checks_json JSON NULL,
        score DECIMAL(8, 2) NOT NULL DEFAULT 0,
        max_score DECIMAL(8, 2) NOT NULL DEFAULT 0,
        grader VARCHAR(16) NOT NULL DEFAULT 'llm',
        auto_wrong TINYINT(1) NOT NULL DEFAULT 0,
        manual_error_flag TINYINT(1) NOT NULL DEFAULT 0,
        is_error TINYINT(1) NOT NULL DEFAULT 0,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uk_study_answer_round_q (round_id, question_uid),
        KEY idx_study_answer_user (user_id),
        CONSTRAINT fk_study_answer_round_id FOREIGN KEY (round_id)
            REFERENCES practice_rounds (round_id) ON DELETE CASCADE ON UPDATE CASCADE
    ) {_V4_TABLE_OPTS}
    """,
    f"""
    CREATE TABLE IF NOT EXISTS study_review_cards (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id BIGINT UNSIGNED NOT NULL,
        question_uid VARCHAR(96) NOT NULL,
        chapter_id VARCHAR(64) NOT NULL,
        set_id VARCHAR(64) NOT NULL,
        repetition INT NOT NULL DEFAULT 0,
        interval_days INT NOT NULL DEFAULT 1,
        ease_factor DECIMAL(5, 3) NOT NULL DEFAULT 2.500,
        good_streak INT NOT NULL DEFAULT 0,
        status VARCHAR(12) NOT NULL DEFAULT 'active',
        next_review_at DATETIME NOT NULL,
        last_reviewed_at DATETIME NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uk_study_review_user_q (user_id, question_uid),
        KEY idx_study_review_due (user_id, status, next_review_at),
        CONSTRAINT fk_study_review_question FOREIGN KEY (question_uid)
            REFERENCES study_questions (question_uid) ON DELETE CASCADE ON UPDATE CASCADE
    ) {_V4_TABLE_OPTS}
    """,
    f"""
    CREATE TABLE IF NOT EXISTS study_tasks (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        task_id VARCHAR(64) NOT NULL,
        user_id BIGINT UNSIGNED NOT NULL,
        task_type VARCHAR(20) NOT NULL,
        target_id VARCHAR(64) NOT NULL,
        status VARCHAR(12) NOT NULL DEFAULT 'pending',
        progress_done INT NOT NULL DEFAULT 0,
        progress_total INT NOT NULL DEFAULT 0,
        stage_message VARCHAR(255) NOT NULL DEFAULT '',
        error_message VARCHAR(500) NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uk_study_tasks_task_id (task_id),
        KEY idx_study_tasks_user_status (user_id, status)
    ) {_V4_TABLE_OPTS}
    """,
    # ---------------------------------------------------------------- V4.1 整书切分 / 队列可靠性
    f"""
    CREATE TABLE IF NOT EXISTS study_chapter_chunks (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        chapter_id VARCHAR(64) NOT NULL,
        set_id VARCHAR(64) NOT NULL,
        user_id BIGINT UNSIGNED NOT NULL,
        seq INT NOT NULL,
        section_title VARCHAR(255) NOT NULL DEFAULT '',
        start_offset INT NOT NULL,
        end_offset INT NOT NULL,
        token_estimate INT NOT NULL,
        content_hash CHAR(64) NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uk_study_chunks_chapter_seq (chapter_id, seq),
        KEY idx_study_chunks_set (set_id),
        KEY idx_study_chunks_user_hash (user_id, content_hash),
        CONSTRAINT fk_study_chunks_chapter_id FOREIGN KEY (chapter_id)
            REFERENCES learning_chapters (chapter_id) ON DELETE CASCADE ON UPDATE CASCADE
    ) {_V4_TABLE_OPTS}
    """,
    f"""
    CREATE TABLE IF NOT EXISTS study_jobs (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        job_id VARCHAR(64) NOT NULL,
        idem_key CHAR(64) NOT NULL,
        user_id BIGINT UNSIGNED NOT NULL,
        op VARCHAR(24) NOT NULL,
        queue VARCHAR(8) NOT NULL DEFAULT 'high',
        set_id VARCHAR(64) NULL,
        target_id VARCHAR(64) NOT NULL,
        task_id VARCHAR(64) NULL,
        payload_json JSON NOT NULL,
        status VARCHAR(12) NOT NULL DEFAULT 'queued',
        attempts INT NOT NULL DEFAULT 0,
        max_attempts INT NOT NULL DEFAULT 3,
        last_error VARCHAR(500) NULL,
        next_run_at DATETIME NULL,
        started_at DATETIME NULL,
        finished_at DATETIME NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uk_study_jobs_job_id (job_id),
        UNIQUE KEY uk_study_jobs_idem (idem_key),
        KEY idx_study_jobs_user_status (user_id, status, id),
        KEY idx_study_jobs_set_target (set_id, target_id, id),
        KEY idx_study_jobs_status_next (status, next_run_at),
        CONSTRAINT fk_study_jobs_user_id FOREIGN KEY (user_id) REFERENCES users (id)
            ON DELETE CASCADE ON UPDATE CASCADE
    ) {_V4_TABLE_OPTS}
    """,
]

SCHEMA_STATEMENTS.extend(V4_SCHEMA_STATEMENTS)



# 幂等补充 users 表新增列（存量库从 V1/V2 升级时补齐）
COLUMN_MIGRATIONS: Final[list[tuple[str, str, str]]] = [
    ("users", "streak_days", "INT NOT NULL DEFAULT 0"),
    ("users", "last_practice_date", "DATE NULL"),
    ("users", "email", "VARCHAR(254) NULL"),
    ("users", "default_granularity", "VARCHAR(10) NOT NULL DEFAULT 'medium'"),
    ("users", "starter_seeded", "TINYINT(1) NOT NULL DEFAULT 0"),
    ("users", "review_reminder_enabled", "TINYINT(1) NOT NULL DEFAULT 0"),
    ("users", "last_review_reminder_date", "DATE NULL"),
    # V4.1 一键体验：临时账号标记与到期时间（到期后 worker 连同学习数据级联删除）
    ("users", "is_demo", "TINYINT(1) NOT NULL DEFAULT 0"),
    ("users", "demo_expires_at", "DATETIME NULL"),
]

# 幂等补充存量表索引：(表, 索引名, 索引定义)；须排在 COLUMN_MIGRATIONS 之后执行
INDEX_MIGRATIONS: Final[list[tuple[str, str, str]]] = [
    ("users", "uk_users_email", "UNIQUE KEY `uk_users_email` (`email`)"),
    ("users", "idx_users_demo_expiry", "KEY `idx_users_demo_expiry` (`is_demo`, `demo_expires_at`)"),
    # V4.1 热点查询复合索引（与 deploy/sql/v41-indexes.sql 保持一致；启动时幂等补齐）
    # 学习集列表 ready_chapters 聚合 / 整书进度：按 set 聚合章节状态
    ("learning_chapters", "idx_learning_chapters_set_status",
     "KEY `idx_learning_chapters_set_status` (`set_id`, `extract_status`)"),
    # 重复上传复用：按 (user, material_file_id) 找已有学习集
    ("learning_sets", "idx_learning_sets_user_material",
     "KEY `idx_learning_sets_user_material` (`user_id`, `material_file_id`)"),
    # 学习集列表 error_count 聚合：按 (user, set, status) 数活跃错题卡
    ("study_review_cards", "idx_study_review_user_set",
     "KEY `idx_study_review_user_set` (`user_id`, `set_id`, `status`)"),
    # 「继续上次」草稿 / 个人统计：按 (user, status) 找轮次，updated_at 排序
    ("practice_rounds", "idx_practice_rounds_user_status",
     "KEY `idx_practice_rounds_user_status` (`user_id`, `status`, `updated_at`)"),
    # 个人统计 answers_passed：按 (user, is_error) 计数
    ("study_answer_records", "idx_study_answer_user_error",
     "KEY `idx_study_answer_user_error` (`user_id`, `is_error`)"),
]


async def _ensure_column_migrations(cursor, db_name: str) -> None:
    """幂等补充存量表新增列（兼容 MySQL 8.0，不重复添加已存在列）。"""
    for table_name, column_name, column_def in COLUMN_MIGRATIONS:
        await cursor.execute(
            "SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS "
            "WHERE TABLE_SCHEMA = %s AND TABLE_NAME = %s AND COLUMN_NAME = %s",
            (db_name, table_name, column_name),
        )
        row = await cursor.fetchone()
        if not row or row[0] == 0:
            await cursor.execute(
                f"ALTER TABLE `{table_name}` ADD COLUMN `{column_name}` {column_def}"
            )
            logger.info(
                "mysql_column_migrated",
                table=table_name,
                column=column_name,
            )


async def _ensure_index_migrations(cursor, db_name: str) -> None:
    """幂等补充存量表新增索引（INFORMATION_SCHEMA.STATISTICS 检查后再 ALTER）。"""
    for table_name, index_name, index_def in INDEX_MIGRATIONS:
        await cursor.execute(
            "SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS "
            "WHERE TABLE_SCHEMA = %s AND TABLE_NAME = %s AND INDEX_NAME = %s",
            (db_name, table_name, index_name),
        )
        row = await cursor.fetchone()
        if not row or row[0] == 0:
            await cursor.execute(f"ALTER TABLE `{table_name}` ADD {index_def}")
            logger.info("mysql_index_migrated", table=table_name, index=index_name)


async def init_mysql() -> None:
    """初始化数据库与 V4 学习工作台表。"""
    global _pool

    if _pool is not None:
        return

    settings = get_settings()

    bootstrap_conn = await aiomysql.connect(
        host=settings.mysql_host,
        port=settings.mysql_port,
        user=settings.mysql_user,
        password=settings.mysql_password,
        charset=settings.mysql_charset,
        autocommit=True,
    )
    try:
        async with bootstrap_conn.cursor() as cursor:
            await cursor.execute(
                f"CREATE DATABASE IF NOT EXISTS `{settings.mysql_database}` "
                f"CHARACTER SET {settings.mysql_charset} COLLATE utf8mb4_unicode_ci"
            )
    finally:
        bootstrap_conn.close()

    _pool = await aiomysql.create_pool(
        host=settings.mysql_host,
        port=settings.mysql_port,
        user=settings.mysql_user,
        password=settings.mysql_password,
        db=settings.mysql_database,
        charset=settings.mysql_charset,
        minsize=settings.mysql_pool_minsize,
        maxsize=settings.mysql_pool_maxsize,
        autocommit=True,
    )

    async with _pool.acquire() as conn:
        async with conn.cursor() as cursor:
            await cursor.execute("SELECT GET_LOCK('zhixing_quiz_schema_init', 30)")
            try:
                for statement in SCHEMA_STATEMENTS:
                    await cursor.execute(statement)
                await _ensure_column_migrations(cursor, settings.mysql_database)
                await _ensure_index_migrations(cursor, settings.mysql_database)
            finally:
                await cursor.execute("SELECT RELEASE_LOCK('zhixing_quiz_schema_init')")

    logger.info("mysql_v4_initialized", database=settings.mysql_database)


async def recover_stale_jobs() -> tuple[int, int]:
    """服务启动时回收因进程重启中断的 V4 异步任务（进程内后台模式）；启用 ARQ 时交给队列，不误杀。

    返回 (回收的任务数, 回滚的章节/轮次数)。
    """
    pool = get_mysql_pool()
    if pool is None:
        return 0, 0
    if get_settings().enable_arq_queue:
        return 0, 0

    async with pool.acquire() as conn:
        async with conn.cursor() as cursor:
            await cursor.execute(
                "UPDATE study_tasks SET status = 'failed', stage_message = '服务重启导致任务中断', "
                "error_message = '服务重启导致任务中断，请重新发起' WHERE status IN ('pending', 'running')"
            )
            stale_tasks = cursor.rowcount
            await cursor.execute(
                "UPDATE learning_chapters SET extract_status = 'failed', "
                "extract_error = '服务重启导致解析中断，请重新解析' WHERE extract_status = 'extracting'"
            )
            stale_chapters = cursor.rowcount
            # 批改中断的轮次回到草稿，用户可再次交卷（草稿内容仍在）
            await cursor.execute(
                "UPDATE practice_rounds SET status = 'draft', submitted_at = NULL WHERE status = 'grading'"
            )
            stale_rounds = cursor.rowcount
            # V4.1 任务状态机：进程内模式下重启即丢失在途任务，标记失败（用户可在进度页重试 / replay）
            await cursor.execute(
                "UPDATE study_jobs SET status = 'failed', last_error = '服务重启导致任务中断', "
                "finished_at = NOW() WHERE status IN ('queued', 'running')"
            )
            stale_tasks += cursor.rowcount

    if stale_tasks or stale_chapters or stale_rounds:
        logger.warning(
            "stale_jobs_recovered", tasks=stale_tasks, chapters=stale_chapters, rounds=stale_rounds
        )
    return stale_tasks, stale_chapters + stale_rounds


def get_mysql_pool() -> aiomysql.Pool | None:
    return _pool


async def close_mysql_pool() -> None:
    global _pool

    if _pool is None:
        return

    _pool.close()
    await _pool.wait_closed()
    _pool = None
    logger.info("mysql_pool_closed")
