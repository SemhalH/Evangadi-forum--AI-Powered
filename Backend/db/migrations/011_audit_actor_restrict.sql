-- ================================================================
-- Keep moderation audit entries when a moderator or administrator account
-- is deleted.
--
-- moderation_audit_logs.actor_id was ON DELETE CASCADE: deleting a user
-- silently deleted every audit entry they had written, and MySQL does not
-- run the append-only triggers (migration 010) for cascaded deletes. This
-- replaces that foreign key with ON DELETE RESTRICT, so a user who has
-- audit entries cannot be deleted; deactivate (ban) the account instead.
-- The application never deletes users, so no feature is affected.
--
-- Safe to run more than once: the key is replaced only while it is not
-- already RESTRICT. The existing actor_id index is kept. No rows change.
-- Privileges: ALTER and REFERENCES on the forum database.
-- Run after 009 and 010, after taking a backup.
-- ================================================================

-- The current key's name differs between databases (schema.sql left it
-- unnamed, so MySQL called it moderation_audit_logs_ibfk_1): look it up.
SET @cascading_fk := (
  SELECT rc.constraint_name
  FROM information_schema.referential_constraints rc
  JOIN information_schema.key_column_usage k
    ON k.constraint_schema = rc.constraint_schema
   AND k.constraint_name = rc.constraint_name
   AND k.table_name = rc.table_name
  WHERE rc.constraint_schema = DATABASE()
    AND rc.table_name = 'moderation_audit_logs'
    AND rc.referenced_table_name = 'users'
    AND k.column_name = 'actor_id'
    AND rc.delete_rule NOT IN ('RESTRICT', 'NO ACTION')
  LIMIT 1
);
-- 1. Drop the cascading key. (MySQL 5.7 cannot drop and add a foreign key in
--    one ALTER when the table is copied, so this takes two steps; if step 2
--    fails, running the file again adds the missing key.)
SET @statement := IF(
  @cascading_fk IS NOT NULL,
  CONCAT('ALTER TABLE moderation_audit_logs DROP FOREIGN KEY `', @cascading_fk, '`'),
  'SELECT ''no cascading actor_id foreign key to drop'' AS info'
);
PREPARE migration_step FROM @statement;
EXECUTE migration_step;
DEALLOCATE PREPARE migration_step;

-- 2. Add the restricting key, unless one is already there.
SET @restrict_exists := (
  SELECT COUNT(*)
  FROM information_schema.referential_constraints rc
  JOIN information_schema.key_column_usage k
    ON k.constraint_schema = rc.constraint_schema
   AND k.constraint_name = rc.constraint_name
   AND k.table_name = rc.table_name
  WHERE rc.constraint_schema = DATABASE()
    AND rc.table_name = 'moderation_audit_logs'
    AND rc.referenced_table_name = 'users'
    AND k.column_name = 'actor_id'
    AND rc.delete_rule IN ('RESTRICT', 'NO ACTION')
);
SET @statement := IF(
  @restrict_exists = 0,
  'ALTER TABLE moderation_audit_logs ADD CONSTRAINT fk_moderation_audit_actor FOREIGN KEY (actor_id) REFERENCES users(user_id) ON DELETE RESTRICT',
  'SELECT ''moderation_audit_logs.actor_id already restricts deletes'' AS info'
);
PREPARE migration_step FROM @statement;
EXECUTE migration_step;
DEALLOCATE PREPARE migration_step;
