-- Migration 010: Teacher Profile, User Preferences (TD-08), Audit Logs and Analytics Definitions (Modules 10 and 07)

CREATE TABLE IF NOT EXISTS teacher_profiles (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    professional_biography TEXT DEFAULT NULL,
    qualifications VARCHAR(500) DEFAULT NULL,
    profile_media_asset_id BIGINT UNSIGNED DEFAULT NULL,
    version INT UNSIGNED NOT NULL DEFAULT 1,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_tp_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_tp_user FOREIGN KEY (school_id, user_id) REFERENCES users(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_tp_avatar FOREIGN KEY (school_id, profile_media_asset_id) REFERENCES media_assets(school_id, id),
    CONSTRAINT uq_tp_school_user UNIQUE (school_id, user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS user_preferences (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    preference_key VARCHAR(100) NOT NULL,
    preference_value JSON NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_up_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_up_user FOREIGN KEY (school_id, user_id) REFERENCES users(school_id, id) ON DELETE CASCADE,
    CONSTRAINT uq_up_user_key UNIQUE (school_id, user_id, preference_key),
    INDEX idx_up_user (school_id, user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS teacher_profile_audit (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    actor_user_id BIGINT UNSIGNED NOT NULL,
    action VARCHAR(80) NOT NULL,
    entity_type VARCHAR(50) NOT NULL,
    entity_id BIGINT UNSIGNED DEFAULT NULL,
    change_metadata JSON DEFAULT NULL,
    occurred_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_tpa_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_tpa_user FOREIGN KEY (school_id, user_id) REFERENCES users(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_tpa_actor FOREIGN KEY (school_id, actor_user_id) REFERENCES users(school_id, id) ON DELETE CASCADE,
    INDEX idx_tpa_user_time (school_id, user_id, occurred_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS analytics_audit_logs (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    public_id CHAR(36) NOT NULL,
    school_id BIGINT UNSIGNED NOT NULL,
    actor_user_id BIGINT UNSIGNED NOT NULL,
    action_type VARCHAR(80) NOT NULL,
    target_type VARCHAR(50) NOT NULL,
    target_reference_id BIGINT UNSIGNED DEFAULT NULL,
    request_id VARCHAR(64) DEFAULT NULL,
    metadata JSON DEFAULT NULL,
    occurred_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_anl_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_anl_actor FOREIGN KEY (school_id, actor_user_id) REFERENCES users(school_id, id),
    INDEX idx_anl_actor (school_id, actor_user_id, occurred_at)
) ENGINE=InnoDB;
