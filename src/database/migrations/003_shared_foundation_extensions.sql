-- Migration 003: Shared Backend Foundation Extensions
-- Adds users.token_version, CONTENT_ADMIN role, auth_sessions, curriculum hierarchy, media_assets, idempotency_keys, and shared notification core tables

ALTER TABLE users
    ADD COLUMN token_version INT UNSIGNED NOT NULL DEFAULT 1 AFTER is_active;

ALTER TABLE users
    MODIFY COLUMN role ENUM('SCHOOL_ADMIN', 'TEACHER', 'STUDENT', 'CONTENT_ADMIN') NOT NULL;

CREATE TABLE IF NOT EXISTS auth_sessions (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    session_jti CHAR(36) NOT NULL,
    user_agent VARCHAR(255) DEFAULT NULL,
    ip_address VARCHAR(45) DEFAULT NULL,
    expires_at DATETIME(3) NOT NULL,
    revoked_at DATETIME(3) DEFAULT NULL,
    last_seen_at DATETIME(3) DEFAULT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_auth_sessions_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_auth_sessions_user FOREIGN KEY (school_id, user_id) REFERENCES users(school_id, id),
    CONSTRAINT uq_auth_session_jti UNIQUE (session_jti),
    INDEX idx_auth_sessions_user (school_id, user_id, revoked_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS curriculum_units (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    subject_id BIGINT UNSIGNED NOT NULL,
    class_id BIGINT UNSIGNED NOT NULL,
    title VARCHAR(200) NOT NULL,
    code VARCHAR(50) DEFAULT NULL,
    display_order INT UNSIGNED NOT NULL DEFAULT 1,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_curriculum_units_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_curriculum_units_subject FOREIGN KEY (school_id, subject_id) REFERENCES subjects(school_id, id),
    CONSTRAINT fk_curriculum_units_class FOREIGN KEY (school_id, class_id) REFERENCES classes(school_id, id),
    CONSTRAINT uq_curriculum_units_school_id UNIQUE (school_id, id),
    INDEX idx_curriculum_units_scope (school_id, class_id, subject_id, display_order)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS curriculum_chapters (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    unit_id BIGINT UNSIGNED NOT NULL,
    subject_id BIGINT UNSIGNED NOT NULL,
    class_id BIGINT UNSIGNED NOT NULL,
    title VARCHAR(200) NOT NULL,
    display_order INT UNSIGNED NOT NULL DEFAULT 1,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_curriculum_chapters_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_curriculum_chapters_unit FOREIGN KEY (school_id, unit_id) REFERENCES curriculum_units(school_id, id),
    CONSTRAINT fk_curriculum_chapters_subject FOREIGN KEY (school_id, subject_id) REFERENCES subjects(school_id, id),
    CONSTRAINT fk_curriculum_chapters_class FOREIGN KEY (school_id, class_id) REFERENCES classes(school_id, id),
    CONSTRAINT uq_curriculum_chapters_school_id UNIQUE (school_id, id),
    INDEX idx_curriculum_chapters_scope (school_id, class_id, subject_id, unit_id, display_order)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS curriculum_topics (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    chapter_id BIGINT UNSIGNED NOT NULL,
    title VARCHAR(200) NOT NULL,
    description TEXT DEFAULT NULL,
    display_order INT UNSIGNED NOT NULL DEFAULT 1,
    estimated_minutes SMALLINT UNSIGNED DEFAULT 45,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_curriculum_topics_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_curriculum_topics_chapter FOREIGN KEY (school_id, chapter_id) REFERENCES curriculum_chapters(school_id, id),
    CONSTRAINT uq_curriculum_topics_school_id UNIQUE (school_id, id),
    INDEX idx_curriculum_topics_chapter (school_id, chapter_id, display_order)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS learning_objectives (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    topic_id BIGINT UNSIGNED NOT NULL,
    code VARCHAR(50) DEFAULT NULL,
    objective_text VARCHAR(500) NOT NULL,
    bloom_level VARCHAR(30) DEFAULT NULL,
    display_order INT UNSIGNED NOT NULL DEFAULT 1,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_learning_objectives_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_learning_objectives_topic FOREIGN KEY (school_id, topic_id) REFERENCES curriculum_topics(school_id, id),
    CONSTRAINT uq_learning_objectives_school_id UNIQUE (school_id, id),
    INDEX idx_learning_objectives_topic (school_id, topic_id, display_order)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS media_assets (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    public_id CHAR(36) NOT NULL,
    school_id BIGINT UNSIGNED NOT NULL,
    uploaded_by BIGINT UNSIGNED NOT NULL,
    asset_type ENUM('IMAGE', 'PDF', 'VIDEO', 'AUDIO', 'DOCUMENT', 'AVATAR') NOT NULL,
    original_filename VARCHAR(255) NOT NULL,
    storage_provider VARCHAR(30) NOT NULL DEFAULT 'LOCAL_PRIVATE',
    storage_key VARCHAR(255) NOT NULL,
    mime_type VARCHAR(100) NOT NULL,
    expected_byte_size BIGINT UNSIGNED DEFAULT NULL,
    byte_size BIGINT UNSIGNED DEFAULT NULL,
    checksum CHAR(64) DEFAULT NULL,
    processing_status ENUM('PENDING_UPLOAD', 'PROCESSING', 'READY', 'FAILED', 'QUARANTINED', 'DELETED') NOT NULL DEFAULT 'PENDING_UPLOAD',
    scan_status ENUM('PENDING', 'CLEAN', 'QUARANTINED', 'FAILED') NOT NULL DEFAULT 'PENDING',
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_media_assets_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_media_assets_uploader FOREIGN KEY (school_id, uploaded_by) REFERENCES users(school_id, id),
    CONSTRAINT uq_media_assets_public_id UNIQUE (public_id),
    CONSTRAINT uq_media_assets_school_id UNIQUE (school_id, id),
    INDEX idx_media_assets_owner (school_id, uploaded_by, processing_status),
    INDEX idx_media_assets_checksum (school_id, checksum)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS idempotency_keys (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    endpoint_key VARCHAR(120) NOT NULL,
    idempotency_key VARCHAR(120) NOT NULL,
    request_hash CHAR(64) NOT NULL,
    response_status SMALLINT UNSIGNED NOT NULL,
    response_body JSON NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_idempotency_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_idempotency_user FOREIGN KEY (school_id, user_id) REFERENCES users(school_id, id),
    CONSTRAINT uq_idempotency_lookup UNIQUE (school_id, user_id, endpoint_key, idempotency_key)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS notifications (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    public_id CHAR(36) NOT NULL,
    school_id BIGINT UNSIGNED NOT NULL,
    recipient_user_id BIGINT UNSIGNED NOT NULL,
    category ENUM('TIMETABLE', 'ASSESSMENT', 'CLASSROOM', 'COMMUNICATION', 'SYSTEM', 'RESOURCE') NOT NULL DEFAULT 'SYSTEM',
    event_type VARCHAR(80) NOT NULL,
    title VARCHAR(255) NOT NULL,
    body TEXT NOT NULL,
    source_type VARCHAR(50) DEFAULT NULL,
    source_id BIGINT UNSIGNED DEFAULT NULL,
    action_path VARCHAR(255) DEFAULT NULL,
    source_event_id VARCHAR(120) DEFAULT NULL,
    is_read BOOLEAN NOT NULL DEFAULT FALSE,
    read_at DATETIME(3) DEFAULT NULL,
    expires_at DATETIME(3) DEFAULT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_notifications_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_notifications_recipient FOREIGN KEY (school_id, recipient_user_id) REFERENCES users(school_id, id),
    CONSTRAINT uq_notifications_public_id UNIQUE (public_id),
    CONSTRAINT uq_notifications_school_id UNIQUE (school_id, id),
    CONSTRAINT uq_notifications_dedup UNIQUE (school_id, source_event_id, recipient_user_id, event_type),
    INDEX idx_notifications_inbox (school_id, recipient_user_id, is_read, created_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS notification_deliveries (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    notification_id BIGINT UNSIGNED NOT NULL,
    channel ENUM('IN_APP', 'EMAIL', 'PUSH') NOT NULL DEFAULT 'IN_APP',
    delivery_status ENUM('PENDING', 'ATTEMPTED', 'DELIVERED', 'FAILED', 'SKIPPED_BY_PREFERENCE') NOT NULL DEFAULT 'DELIVERED',
    attempt_count SMALLINT UNSIGNED NOT NULL DEFAULT 1,
    last_error VARCHAR(255) DEFAULT NULL,
    delivered_at DATETIME(3) DEFAULT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_notif_deliveries_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_notif_deliveries_notif FOREIGN KEY (school_id, notification_id) REFERENCES notifications(school_id, id),
    INDEX idx_notif_deliveries_lookup (school_id, notification_id, channel)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS notification_preferences (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    channels_json JSON NOT NULL,
    categories_json JSON NOT NULL,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_notif_prefs_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_notif_prefs_user FOREIGN KEY (school_id, user_id) REFERENCES users(school_id, id),
    CONSTRAINT uq_notif_prefs_user UNIQUE (school_id, user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS announcements (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    public_id CHAR(36) NOT NULL,
    school_id BIGINT UNSIGNED NOT NULL,
    academic_year_id BIGINT UNSIGNED NOT NULL,
    created_by BIGINT UNSIGNED NOT NULL,
    title VARCHAR(255) NOT NULL,
    body TEXT NOT NULL,
    priority ENUM('LOW', 'NORMAL', 'HIGH', 'URGENT') NOT NULL DEFAULT 'NORMAL',
    audience_scope ENUM('SCHOOL_WIDE', 'TEACHERS', 'SECTION') NOT NULL DEFAULT 'SCHOOL_WIDE',
    section_id BIGINT UNSIGNED DEFAULT NULL,
    requires_acknowledgment BOOLEAN NOT NULL DEFAULT FALSE,
    is_published BOOLEAN NOT NULL DEFAULT TRUE,
    published_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    expires_at DATETIME(3) DEFAULT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_announcements_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_announcements_year FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years(school_id, id),
    CONSTRAINT fk_announcements_creator FOREIGN KEY (school_id, created_by) REFERENCES users(school_id, id),
    CONSTRAINT fk_announcements_section FOREIGN KEY (school_id, section_id) REFERENCES sections(school_id, id),
    CONSTRAINT uq_announcements_public_id UNIQUE (public_id),
    CONSTRAINT uq_announcements_school_id UNIQUE (school_id, id),
    INDEX idx_announcements_feed (school_id, is_published, published_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS announcement_acknowledgments (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    announcement_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    acknowledged_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_ann_ack_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_ann_ack_announcement FOREIGN KEY (school_id, announcement_id) REFERENCES announcements(school_id, id),
    CONSTRAINT fk_ann_ack_user FOREIGN KEY (school_id, user_id) REFERENCES users(school_id, id),
    CONSTRAINT uq_ann_ack_unique UNIQUE (school_id, announcement_id, user_id)
) ENGINE=InnoDB;
