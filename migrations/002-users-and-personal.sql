-- Migration 002: Independent user accounts, sessions, roles and personal workspaces

CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(64) PRIMARY KEY,
  email VARCHAR(191) NOT NULL,
  username VARCHAR(80) NULL,
  password_hash VARCHAR(255) NOT NULL,
  full_name VARCHAR(200) NOT NULL DEFAULT '',
  phone VARCHAR(60) NOT NULL DEFAULT '',
  role ENUM('admin', 'editor', 'viewer', 'personal') NOT NULL DEFAULT 'personal',
  team_access TINYINT(1) NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  email_verified TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  last_login_at DATETIME(3) NULL,
  UNIQUE KEY uq_users_email (email),
  UNIQUE KEY uq_users_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci ROW_FORMAT=DYNAMIC;

CREATE TABLE IF NOT EXISTS user_sessions (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL,
  namespace ENUM('team', 'personal') NOT NULL DEFAULT 'personal',
  token_hash CHAR(64) NOT NULL,
  ip VARCHAR(100) NOT NULL DEFAULT '',
  user_agent VARCHAR(255) NOT NULL DEFAULT '',
  expires_at DATETIME(3) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_seen_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_user_sessions_token (token_hash),
  INDEX idx_user_sessions_user (user_id, namespace),
  INDEX idx_user_sessions_expires (expires_at),
  CONSTRAINT fk_user_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci ROW_FORMAT=DYNAMIC;

CREATE TABLE IF NOT EXISTS personal_accounts (
  user_id VARCHAR(64) PRIMARY KEY,
  email VARCHAR(191) NOT NULL,
  pin_hash VARCHAR(255) NOT NULL,
  full_name VARCHAR(200) NOT NULL DEFAULT '',
  phone VARCHAR(60) NOT NULL DEFAULT '',
  username VARCHAR(80) NOT NULL DEFAULT '',
  username_key VARCHAR(80) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_personal_accounts_email (email),
  UNIQUE KEY uq_personal_accounts_username (username_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci ROW_FORMAT=DYNAMIC;

CREATE TABLE IF NOT EXISTS personal_companies (
  user_id VARCHAR(64) NOT NULL,
  id VARCHAR(80) NOT NULL,
  revision INT NOT NULL DEFAULT 0,
  company_name VARCHAR(255) NOT NULL DEFAULT '',
  company_name_key VARCHAR(191) NULL,
  floor_count INT NOT NULL DEFAULT 0,
  body LONGTEXT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (user_id, id),
  UNIQUE KEY uq_personal_company_name (user_id, company_name_key),
  CONSTRAINT fk_personal_companies_account FOREIGN KEY (user_id) REFERENCES personal_accounts(user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci ROW_FORMAT=DYNAMIC;

CREATE TABLE IF NOT EXISTS personal_history (
  user_id VARCHAR(64) NOT NULL,
  company_id VARCHAR(80) NOT NULL,
  revision INT NOT NULL,
  saved_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  body LONGTEXT NOT NULL,
  PRIMARY KEY (user_id, company_id, revision),
  CONSTRAINT fk_personal_history_company FOREIGN KEY (user_id, company_id) REFERENCES personal_companies(user_id, id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci ROW_FORMAT=DYNAMIC;
