-- 知行快刷 V4.1 · 热点查询复合索引（可重复执行、只加不删）
-- 应用启动时 app/core/db.py 的 INDEX_MIGRATIONS 也会幂等补齐同一批索引；
-- 表大时建议上线前在低峰期手动先跑本脚本（INPLACE + LOCK=NONE，在线加索引不锁写）：
--   docker compose -p zhixing-quiz-prod exec -T mysql mysql -uroot -p"$MYSQL_PASSWORD" zhixing_quiz < deploy/sql/v41-indexes.sql
-- 新表 study_jobs / study_chapter_chunks 由应用 CREATE TABLE IF NOT EXISTS 自动创建，无需手动建。
-- 每段：查 INFORMATION_SCHEMA 是否已有 → 没有才 ALTER（MySQL 8 没有 ADD INDEX IF NOT EXISTS）。

SET @zq_sql = (SELECT IF(COUNT(*) = 0,
  'ALTER TABLE `learning_chapters` ADD KEY `idx_learning_chapters_set_status` (`set_id`, `extract_status`), ALGORITHM=INPLACE, LOCK=NONE',
  'SELECT 1') FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'learning_chapters' AND INDEX_NAME = 'idx_learning_chapters_set_status');
PREPARE zq_stmt FROM @zq_sql;
EXECUTE zq_stmt;
DEALLOCATE PREPARE zq_stmt;

SET @zq_sql = (SELECT IF(COUNT(*) = 0,
  'ALTER TABLE `learning_sets` ADD KEY `idx_learning_sets_user_material` (`user_id`, `material_file_id`), ALGORITHM=INPLACE, LOCK=NONE',
  'SELECT 1') FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'learning_sets' AND INDEX_NAME = 'idx_learning_sets_user_material');
PREPARE zq_stmt FROM @zq_sql;
EXECUTE zq_stmt;
DEALLOCATE PREPARE zq_stmt;

SET @zq_sql = (SELECT IF(COUNT(*) = 0,
  'ALTER TABLE `study_review_cards` ADD KEY `idx_study_review_user_set` (`user_id`, `set_id`, `status`), ALGORITHM=INPLACE, LOCK=NONE',
  'SELECT 1') FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'study_review_cards' AND INDEX_NAME = 'idx_study_review_user_set');
PREPARE zq_stmt FROM @zq_sql;
EXECUTE zq_stmt;
DEALLOCATE PREPARE zq_stmt;

SET @zq_sql = (SELECT IF(COUNT(*) = 0,
  'ALTER TABLE `practice_rounds` ADD KEY `idx_practice_rounds_user_status` (`user_id`, `status`, `updated_at`), ALGORITHM=INPLACE, LOCK=NONE',
  'SELECT 1') FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'practice_rounds' AND INDEX_NAME = 'idx_practice_rounds_user_status');
PREPARE zq_stmt FROM @zq_sql;
EXECUTE zq_stmt;
DEALLOCATE PREPARE zq_stmt;

SET @zq_sql = (SELECT IF(COUNT(*) = 0,
  'ALTER TABLE `study_answer_records` ADD KEY `idx_study_answer_user_error` (`user_id`, `is_error`), ALGORITHM=INPLACE, LOCK=NONE',
  'SELECT 1') FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'study_answer_records' AND INDEX_NAME = 'idx_study_answer_user_error');
PREPARE zq_stmt FROM @zq_sql;
EXECUTE zq_stmt;
DEALLOCATE PREPARE zq_stmt;
