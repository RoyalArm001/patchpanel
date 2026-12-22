-- Migration 003: Live presence, view-only PDF sharing, automatic backups and audit log

CREATE TABLE IF NOT EXISTS live_presence (
  scope VARCHAR(128) NOT NULL,
  actor_id VARCHAR(128) NOT NULL,
  client_id VARCHAR(80) NOT NULL,
  seen_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (scope, actor_id, client_id),
  INDEX idx_live_presence_seen (seen_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci ROW_FORMAT=DYNAMIC;

CREATE TABLE IF NOT EXISTS view_links (
  token CHAR(64) PRIMARY KEY,
  scope VARCHAR(128) NOT NULL,
  company_id VARCHAR(80) NOT NULL,
  title VARCHAR(500) NOT NULL,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  pdf LONGBLOB NOT NULL,
  INDEX idx_view_links_project (scope, company_id),
  INDEX idx_view_links_expires (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci ROW_FORMAT=DYNAMIC;

CREATE TABLE IF NOT EXISTS automatic_backups (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  access_data LONGTEXT NOT NULL,
  INDEX idx_automatic_backups_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci ROW_FORMAT=DYNAMIC;

CREATE TABLE IF NOT EXISTS automatic_backup_projects (
  backup_id BIGINT NOT NULL,
  space ENUM('shared', 'account') NOT NULL,
  user_id VARCHAR(64) NOT NULL,
  company_id VARCHAR(80) NOT NULL,
  revision INT NOT NULL,
  body LONGTEXT NOT NULL,
  PRIMARY KEY (backup_id, space, user_id, company_id),
  INDEX idx_auto_backup_proj_ver (space, user_id, company_id, revision),
  CONSTRAINT fk_auto_backup_projects_backup FOREIGN KEY (backup_id) REFERENCES automatic_backups(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci ROW_FORMAT=DYNAMIC;

CREATE TABLE IF NOT EXISTS audit_log (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  space ENUM('shared', 'account') NOT NULL,
  owner VARCHAR(128) NOT NULL DEFAULT '',
  actor VARCHAR(200) NOT NULL,
  ip VARCHAR(100) NOT NULL DEFAULT '',
  action VARCHAR(100) NOT NULL,
  target VARCHAR(200) NOT NULL DEFAULT '',
  INDEX idx_audit_log_owner (space, owner, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci ROW_FORMAT=DYNAMIC;
