-- ================================================================
-- Evangadi Forum - Team database update
-- Apply this once on each existing MySQL database clone.
-- ================================================================

-- 1. User roles and account states
ALTER TABLE users
  ADD COLUMN role ENUM('user', 'moderator', 'admin')
    NOT NULL DEFAULT 'user';

ALTER TABLE users
  ADD COLUMN account_status ENUM('active', 'suspended', 'banned')
    NOT NULL DEFAULT 'active';

ALTER TABLE users
  ADD COLUMN suspended_until TIMESTAMP NULL;

ALTER TABLE users
  ADD COLUMN suspension_reason VARCHAR(255) NULL;

-- 2. Question moderation fields
ALTER TABLE questions
  ADD COLUMN moderation_status ENUM('visible', 'hidden', 'deleted')
    NOT NULL DEFAULT 'visible';

ALTER TABLE questions
  ADD COLUMN moderated_by INT NULL;

ALTER TABLE questions
  ADD COLUMN moderated_at TIMESTAMP NULL;

ALTER TABLE questions
  ADD CONSTRAINT fk_questions_moderated_by
    FOREIGN KEY (moderated_by) REFERENCES users(user_id)
    ON DELETE SET NULL;

-- 3. Answer moderation fields
ALTER TABLE answers
  ADD COLUMN moderation_status ENUM('visible', 'hidden', 'deleted')
    NOT NULL DEFAULT 'visible';

ALTER TABLE answers
  ADD COLUMN moderated_by INT NULL;

ALTER TABLE answers
  ADD COLUMN moderated_at TIMESTAMP NULL;

ALTER TABLE answers
  ADD CONSTRAINT fk_answers_moderated_by
    FOREIGN KEY (moderated_by) REFERENCES users(user_id)
    ON DELETE SET NULL;

-- 4. Moderation audit log
CREATE TABLE IF NOT EXISTS moderation_audit_logs (
  log_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  actor_id INT NOT NULL,
  target_type ENUM('question', 'answer', 'user', 'role') NOT NULL,
  target_id BIGINT UNSIGNED NOT NULL,
  action_type VARCHAR(64) NOT NULL,
  note VARCHAR(500) NULL,
  metadata JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (actor_id) REFERENCES users(user_id) ON DELETE CASCADE,
  INDEX idx_moderation_audit_target (target_type, target_id),
  INDEX idx_moderation_audit_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Reports
CREATE TABLE IF NOT EXISTS reports (
  report_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  reporter_id INT NOT NULL,
  target_type ENUM('question', 'answer', 'user') NOT NULL,
  target_id INT NOT NULL,
  reason ENUM('spam', 'harassment', 'inappropriate', 'incorrect', 'duplicate', 'other') NOT NULL,
  description TEXT NULL,
  status ENUM('pending', 'resolved', 'dismissed') NOT NULL DEFAULT 'pending',
  resolved_by INT NULL,
  resolved_at TIMESTAMP NULL,
  resolution_action ENUM('none', 'hide', 'delete', 'suspend', 'ban') NOT NULL DEFAULT 'none',
  resolution_note VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (reporter_id) REFERENCES users(user_id) ON DELETE CASCADE,
  FOREIGN KEY (resolved_by) REFERENCES users(user_id) ON DELETE SET NULL,
  INDEX idx_reports_status_created (status, created_at),
  UNIQUE KEY uniq_reporter_target (reporter_id, target_type, target_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Optional: promote one existing account to administrator
-- Replace the email address before running this statement.
-- UPDATE users SET role = 'admin' WHERE email = 'admin@example.com';
