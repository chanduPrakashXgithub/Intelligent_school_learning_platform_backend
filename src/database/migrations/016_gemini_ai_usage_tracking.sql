-- Migration 016: Gemini AI Usage Tracking & Quota Protection
-- Never stores API keys or sensitive credentials.

CREATE TABLE IF NOT EXISTS ai_usage_logs (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    user_role ENUM('TEACHER', 'STUDENT', 'CONTENT_ADMIN', 'ADMIN') NOT NULL DEFAULT 'TEACHER',
    operation_type VARCHAR(60) NOT NULL,
    provider_name VARCHAR(40) NOT NULL DEFAULT 'GEMINI',
    model_name VARCHAR(120) NOT NULL,
    subject_id BIGINT UNSIGNED DEFAULT NULL,
    lesson_id BIGINT UNSIGNED DEFAULT NULL,
    topic_id BIGINT UNSIGNED DEFAULT NULL,
    input_tokens INT UNSIGNED NOT NULL DEFAULT 0,
    output_tokens INT UNSIGNED NOT NULL DEFAULT 0,
    thought_tokens INT UNSIGNED NOT NULL DEFAULT 0,
    total_tokens INT UNSIGNED NOT NULL DEFAULT 0,
    estimated_cost_usd DECIMAL(10, 6) NOT NULL DEFAULT 0.000000,
    duration_ms INT UNSIGNED NOT NULL DEFAULT 0,
    status ENUM('SUCCESS', 'FAILED', 'RATE_LIMITED', 'QUOTA_EXCEEDED', 'TIMEOUT', 'CONFIG_ERROR') NOT NULL DEFAULT 'SUCCESS',
    error_category VARCHAR(80) DEFAULT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_aiul_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_aiul_user FOREIGN KEY (school_id, user_id) REFERENCES users(school_id, id),
    INDEX idx_aiul_user_time (school_id, user_id, created_at),
    INDEX idx_aiul_school_time (school_id, created_at),
    INDEX idx_aiul_op_status (school_id, operation_type, status)
) ENGINE=InnoDB;
