-- Admin foundation migration
ALTER TABLE users
  ADD COLUMN role ENUM('user', 'moderator', 'admin') NOT NULL DEFAULT 'user' AFTER password_hash,
  ADD COLUMN account_status ENUM('active', 'suspended', 'banned') NOT NULL DEFAULT 'active' AFTER role,
  ADD COLUMN suspended_until TIMESTAMP NULL AFTER account_status,
  ADD COLUMN suspension_reason VARCHAR(255) NULL AFTER suspended_until;

ALTER TABLE questions
  ADD COLUMN moderation_status ENUM('visible', 'hidden', 'deleted') NOT NULL DEFAULT 'visible' AFTER content,
  ADD COLUMN moderated_by INT NULL AFTER moderation_status,
  ADD COLUMN moderated_at TIMESTAMP NULL AFTER moderated_by,
  ADD CONSTRAINT fk_questions_moderated_by FOREIGN KEY (moderated_by) REFERENCES users(user_id) ON DELETE SET NULL;

ALTER TABLE answers
  ADD COLUMN moderation_status ENUM('visible', 'hidden', 'deleted') NOT NULL DEFAULT 'visible' AFTER content,
  ADD COLUMN moderated_by INT NULL AFTER moderation_status,
  ADD COLUMN moderated_at TIMESTAMP NULL AFTER moderated_by,
  ADD CONSTRAINT fk_answers_moderated_by FOREIGN KEY (moderated_by) REFERENCES users(user_id) ON DELETE SET NULL;

CREATE TABLE moderation_audit_logs (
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
