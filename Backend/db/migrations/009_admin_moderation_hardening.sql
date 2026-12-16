-- ================================================================
-- Admin and moderator report lifecycle hardening.
--
--   reports.status            gains 'under_review' (a moderator claimed it)
--   reports.under_review_by   who claimed it (SET NULL if that user is deleted)
--   reports.under_review_at   when it was claimed
--   indexes                   report lookup by target, audit by actor, users
--                             by role and status
--
-- Previously numbered 008_admin_moderation_hardening.sql; renumbered because
-- 008_answer_comments.sql already used 008. If you ran the old file, running
-- this one again is harmless.
--
-- Safe to run more than once: each step is applied only if it is missing.
-- Written for MySQL 5.7 (no ADD COLUMN IF NOT EXISTS / ADD INDEX IF NOT
-- EXISTS), using the same information_schema pattern as migration 007.
-- No rows are deleted or rewritten: widening the ENUM keeps every existing
-- status value.
--
-- Requires: migration 003 (reports and moderation_audit_logs tables).
-- Privileges: ALTER, INDEX and REFERENCES on the forum database.
-- Run against the database named in backend/.env, after taking a backup.
-- Do NOT run schema.sql on an existing database (it drops the tables).
-- Apply this BEFORE deploying code that reads these columns.
-- ================================================================

-- 1. reports.status accepts 'under_review'
SET @needs_status := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE()
    AND table_name = 'reports'
    AND column_name = 'status'
    AND column_type NOT LIKE '%''under_review''%'
);
SET @statement := IF(
  @needs_status > 0,
  'ALTER TABLE reports MODIFY COLUMN status ENUM(''pending'',''under_review'',''resolved'',''dismissed'') NOT NULL DEFAULT ''pending''',
  'SELECT ''reports.status already accepts under_review'' AS info'
);
PREPARE migration_step FROM @statement;
EXECUTE migration_step;
DEALLOCATE PREPARE migration_step;

-- 2. reports.under_review_by
SET @column_exists := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE()
    AND table_name = 'reports'
    AND column_name = 'under_review_by'
);
SET @statement := IF(
  @column_exists = 0,
  'ALTER TABLE reports ADD COLUMN under_review_by INT NULL AFTER status',
  'SELECT ''reports.under_review_by already exists'' AS info'
);
PREPARE migration_step FROM @statement;
EXECUTE migration_step;
DEALLOCATE PREPARE migration_step;

-- 3. reports.under_review_at
SET @column_exists := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE()
    AND table_name = 'reports'
    AND column_name = 'under_review_at'
);
SET @statement := IF(
  @column_exists = 0,
  'ALTER TABLE reports ADD COLUMN under_review_at TIMESTAMP NULL DEFAULT NULL AFTER under_review_by',
  'SELECT ''reports.under_review_at already exists'' AS info'
);
PREPARE migration_step FROM @statement;
EXECUTE migration_step;
DEALLOCATE PREPARE migration_step;

-- 4. Reports by target and status (the overview and report review use it)
SET @index_exists := (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE()
    AND table_name = 'reports'
    AND index_name = 'idx_reports_target_status'
);
SET @statement := IF(
  @index_exists = 0,
  'ALTER TABLE reports ADD INDEX idx_reports_target_status (target_type, target_id, status)',
  'SELECT ''idx_reports_target_status already exists'' AS info'
);
PREPARE migration_step FROM @statement;
EXECUTE migration_step;
DEALLOCATE PREPARE migration_step;

-- 5. under_review_by refers to a user; deleting that user clears the claim
SET @fk_exists := (
  SELECT COUNT(*) FROM information_schema.key_column_usage
  WHERE table_schema = DATABASE()
    AND table_name = 'reports'
    AND column_name = 'under_review_by'
    AND referenced_table_name = 'users'
);
SET @statement := IF(
  @fk_exists = 0,
  'ALTER TABLE reports ADD CONSTRAINT fk_reports_under_review_by FOREIGN KEY (under_review_by) REFERENCES users(user_id) ON DELETE SET NULL',
  'SELECT ''reports.under_review_by foreign key already exists'' AS info'
);
PREPARE migration_step FROM @statement;
EXECUTE migration_step;
DEALLOCATE PREPARE migration_step;

-- 6. Audit entries by actor, newest first
SET @index_exists := (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE()
    AND table_name = 'moderation_audit_logs'
    AND index_name = 'idx_moderation_audit_actor_created'
);
SET @statement := IF(
  @index_exists = 0,
  'ALTER TABLE moderation_audit_logs ADD INDEX idx_moderation_audit_actor_created (actor_id, created_at)',
  'SELECT ''idx_moderation_audit_actor_created already exists'' AS info'
);
PREPARE migration_step FROM @statement;
EXECUTE migration_step;
DEALLOCATE PREPARE migration_step;

-- 7. Users by role and status (overview counts and the user filters)
SET @index_exists := (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE()
    AND table_name = 'users'
    AND index_name = 'idx_users_role_status'
);
SET @statement := IF(
  @index_exists = 0,
  'ALTER TABLE users ADD INDEX idx_users_role_status (role, account_status)',
  'SELECT ''idx_users_role_status already exists'' AS info'
);
PREPARE migration_step FROM @statement;
EXECUTE migration_step;
DEALLOCATE PREPARE migration_step;
