CREATE TABLE IF NOT EXISTS reports (
  report_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  reporter_id INT NOT NULL,
  target_type ENUM('question','answer','user') NOT NULL,
  target_id INT NOT NULL,
  reason ENUM('spam','harassment','inappropriate','incorrect','duplicate','other') NOT NULL,
  description TEXT NULL,
  status ENUM('pending','resolved','dismissed') NOT NULL DEFAULT 'pending',
  resolved_by INT NULL,
  resolved_at TIMESTAMP NULL,
  resolution_action ENUM('none','hide','delete','suspend','ban') NOT NULL DEFAULT 'none',
  resolution_note VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (reporter_id) REFERENCES users(user_id) ON DELETE CASCADE,
  FOREIGN KEY (resolved_by) REFERENCES users(user_id) ON DELETE SET NULL,
  INDEX idx_reports_status_created (status, created_at),
  UNIQUE KEY uniq_reporter_target (reporter_id, target_type, target_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
