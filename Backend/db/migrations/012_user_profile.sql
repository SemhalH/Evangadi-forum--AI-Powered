-- User profile fields
-- Safe to run more than once. Existing accounts keep their default values.

SET @avatar_exists := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE()
    AND table_name = 'users'
    AND column_name = 'avatar_url'
);
SET @avatar_sql := IF(
  @avatar_exists = 0,
  'ALTER TABLE users ADD COLUMN avatar_url VARCHAR(2048) NULL DEFAULT NULL',
  'SELECT ''users.avatar_url already exists'' AS info'
);
PREPARE migration_step FROM @avatar_sql;
EXECUTE migration_step;
DEALLOCATE PREPARE migration_step;

SET @bio_exists := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE()
    AND table_name = 'users'
    AND column_name = 'bio'
);
SET @bio_sql := IF(
  @bio_exists = 0,
  'ALTER TABLE users ADD COLUMN bio VARCHAR(500) NULL DEFAULT NULL',
  'SELECT ''users.bio already exists'' AS info'
);
PREPARE migration_step FROM @bio_sql;
EXECUTE migration_step;
DEALLOCATE PREPARE migration_step;
