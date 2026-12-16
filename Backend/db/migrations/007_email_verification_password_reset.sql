-- ================================================================
-- Email verification and password reset foundation.
--
--   users.email_verified_at  when the address was proven (NULL = not yet)
--   users.token_version      bumped on password reset to end old sessions
--   auth_tokens              single-use, expiring email-link tokens; only
--                            the SHA-256 hash of a token is ever stored
--
-- Every user that exists when this runs is treated as verified, so no
-- existing user, moderator or admin is locked out. Users who register
-- after the verification feature ships start unverified.
--
-- Safe to run more than once: each step is applied only if it is missing,
-- and a re-run never marks a user as verified. Written for MySQL 5.7, where
-- ADD COLUMN IF NOT EXISTS does not exist, and tested on MySQL 5.7.24 only; on
-- MySQL 8 or MariaDB run the check query in migrations/README.md afterwards. No rows are deleted, and no
-- existing column (including updated_at) is rewritten.
--
-- How the backfill stays safe: the column is added with
-- DEFAULT CURRENT_TIMESTAMP, which gives every existing row the migration
-- time in the same atomic ALTER (so there is no moment where existing users
-- are unverified). The default is then reset to NULL, so new rows start
-- unverified. If the run stops between those two steps, running it again
-- finishes the job.
--
-- Run against the database named in backend/.env, after taking a backup.
-- Do NOT run schema.sql on an existing database (it drops the tables).
-- Apply this BEFORE deploying code that reads these columns.
-- ================================================================

-- 1. users.email_verified_at (existing rows are backfilled by the ALTER)
SET @column_exists := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE()
    AND table_name = 'users'
    AND column_name = 'email_verified_at'
);
SET @statement := IF(
  @column_exists = 0,
  'ALTER TABLE users ADD COLUMN email_verified_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP',
  'SELECT ''users.email_verified_at already exists'' AS info'
);
PREPARE migration_step FROM @statement;
EXECUTE migration_step;
DEALLOCATE PREPARE migration_step;

-- 2. New users must start unverified: replace the temporary default with
--    an explicit DEFAULT NULL. (DROP DEFAULT would leave no default at all
--    and make every INSERT that omits the column fail in strict mode.)
--    Runs only while a default is still present, so it also finishes an
--    interrupted run and never touches data.
SET @default_present := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE()
    AND table_name = 'users'
    AND column_name = 'email_verified_at'
    AND column_default IS NOT NULL
);
SET @statement := IF(
  @default_present > 0,
  'ALTER TABLE users MODIFY COLUMN email_verified_at TIMESTAMP NULL DEFAULT NULL',
  'SELECT ''users.email_verified_at has no default'' AS info'
);
PREPARE migration_step FROM @statement;
EXECUTE migration_step;
DEALLOCATE PREPARE migration_step;

-- 3. users.token_version (0 for everyone; a JWT without the claim counts as 0)
SET @column_exists := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE()
    AND table_name = 'users'
    AND column_name = 'token_version'
);
SET @statement := IF(
  @column_exists = 0,
  'ALTER TABLE users ADD COLUMN token_version INT NOT NULL DEFAULT 0',
  'SELECT ''users.token_version already exists'' AS info'
);
PREPARE migration_step FROM @statement;
EXECUTE migration_step;
DEALLOCATE PREPARE migration_step;

-- 4. Email-link tokens.
--    token_hash is the SHA-256 of the emailed token (64 hex characters).
--    expires_at has an explicit default on purpose: on MySQL 5.7 a bare
--    TIMESTAMP NOT NULL silently gets ON UPDATE CURRENT_TIMESTAMP. The
--    application always sets expires_at; a row without one expires at once.
CREATE TABLE IF NOT EXISTS auth_tokens (
  token_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  purpose ENUM('verify_email', 'reset_password') NOT NULL,
  token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  expires_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  used_at TIMESTAMP NULL DEFAULT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE,
  UNIQUE KEY uniq_auth_tokens_hash (token_hash),
  INDEX idx_auth_tokens_user_purpose (user_id, purpose, used_at),
  INDEX idx_auth_tokens_expires (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
