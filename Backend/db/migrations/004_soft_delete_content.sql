-- Soft deletion for questions and answers
ALTER TABLE questions
  ADD COLUMN is_deleted TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN deleted_at TIMESTAMP NULL,
  ADD INDEX idx_questions_deleted (is_deleted, deleted_at);

ALTER TABLE answers
  ADD COLUMN is_deleted TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN deleted_at TIMESTAMP NULL,
  ADD INDEX idx_answers_deleted (is_deleted, deleted_at);
