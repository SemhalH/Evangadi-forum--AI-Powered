-- ================================================================
-- Duplicate PDF detection: SHA-256 fingerprint per user's document.
--
-- Safe to run more than once: each change is applied only if it is
-- missing. No rows are deleted or rewritten; existing documents keep
-- file_hash NULL until db/backfill-file-hashes.js fills it in.
-- Run against the database named in backend/.env. Do NOT run
-- schema.sql on an existing database (it drops the tables).
-- ================================================================

-- 1. The fingerprint column
SET @column_exists := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE()
    AND table_name = 'documents'
    AND column_name = 'file_hash'
);
SET @statement := IF(
  @column_exists = 0,
  'ALTER TABLE documents ADD COLUMN file_hash CHAR(64) NULL AFTER byte_size',
  'SELECT ''documents.file_hash already exists'' AS info'
);
PREPARE migration_step FROM @statement;
EXECUTE migration_step;
DEALLOCATE PREPARE migration_step;

-- 2. One copy of a PDF per user (NULL fingerprints never collide)
SET @index_exists := (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE()
    AND table_name = 'documents'
    AND index_name = 'uniq_documents_user_file_hash'
);
SET @statement := IF(
  @index_exists = 0,
  'ALTER TABLE documents ADD UNIQUE KEY uniq_documents_user_file_hash (user_id, file_hash)',
  'SELECT ''uniq_documents_user_file_hash already exists'' AS info'
);
PREPARE migration_step FROM @statement;
EXECUTE migration_step;
DEALLOCATE PREPARE migration_step;
