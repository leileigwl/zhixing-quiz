-- 知行快刷 V4.0 · Slice 4：下线 V2 旧表（不可逆！）
-- V4 代码已不再创建 / 读写这些表；应用启动不会自动执行本脚本。
-- 执行前必须：
--   1) bash deploy/backup-mysql.sh 做一次全量备份，并确认 gzip -t 通过；
--   2) 由项目负责人明确确认后，手动执行：
--      docker compose -p zhixing-quiz-prod exec -T mysql mysql -uroot -p"$MYSQL_PASSWORD" zhixing_quiz < deploy/sql/v4-drop-v2-tables.sql
-- 外键依赖顺序：子表在前。

SET FOREIGN_KEY_CHECKS = 0;
DROP TABLE IF EXISTS image_generation_logs;
DROP TABLE IF EXISTS reports;
DROP TABLE IF EXISTS answer_records;
DROP TABLE IF EXISTS review_cards;
DROP TABLE IF EXISTS questions;
DROP TABLE IF EXISTS user_knowledge_mastery;
DROP TABLE IF EXISTS quiz_tasks;
DROP TABLE IF EXISTS quiz_sessions;
DROP TABLE IF EXISTS kb_documents;
DROP TABLE IF EXISTS subscribe_quotas;
DROP TABLE IF EXISTS domains;
SET FOREIGN_KEY_CHECKS = 1;
