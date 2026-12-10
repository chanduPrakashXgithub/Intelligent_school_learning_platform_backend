-- Migration 009: Communication and Messaging Schema (Module 08)

CREATE TABLE IF NOT EXISTS communication_conversations (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    public_id CHAR(36) NOT NULL,
    school_id BIGINT UNSIGNED NOT NULL,
    conversation_type ENUM('DIRECT', 'CLASS_GROUP', 'GUARDIAN', 'SCHOOL_GROUP') NOT NULL,
    status ENUM('ACTIVE', 'ARCHIVED', 'CLOSED', 'RESTRICTED') NOT NULL DEFAULT 'ACTIVE',
    title VARCHAR(200) DEFAULT NULL,
    section_id BIGINT UNSIGNED DEFAULT NULL,
    created_by_user_id BIGINT UNSIGNED NOT NULL,
    last_message_id BIGINT UNSIGNED DEFAULT NULL,
    last_message_at DATETIME(3) DEFAULT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_cc_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_cc_section FOREIGN KEY (school_id, section_id) REFERENCES sections(school_id, id),
    CONSTRAINT fk_cc_creator FOREIGN KEY (school_id, created_by_user_id) REFERENCES users(school_id, id),
    CONSTRAINT uq_cc_public_id UNIQUE (public_id),
    CONSTRAINT uq_cc_school_id UNIQUE (school_id, id),
    INDEX idx_cc_school_type (school_id, conversation_type, status, last_message_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS communication_participants (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    conversation_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    participant_role ENUM('TEACHER', 'STUDENT', 'GUARDIAN', 'SCHOOL_ADMIN') NOT NULL,
    status ENUM('ACTIVE', 'LEFT', 'REMOVED') NOT NULL DEFAULT 'ACTIVE',
    is_muted BOOLEAN NOT NULL DEFAULT FALSE,
    is_archived BOOLEAN NOT NULL DEFAULT FALSE,
    joined_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    left_at DATETIME(3) DEFAULT NULL,
    CONSTRAINT fk_cp_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_cp_conv FOREIGN KEY (school_id, conversation_id) REFERENCES communication_conversations(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_cp_user FOREIGN KEY (school_id, user_id) REFERENCES users(school_id, id),
    CONSTRAINT uq_cp_conv_user UNIQUE (school_id, conversation_id, user_id),
    INDEX idx_cp_user_active (school_id, user_id, status)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS communication_messages (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    public_id CHAR(36) NOT NULL,
    school_id BIGINT UNSIGNED NOT NULL,
    conversation_id BIGINT UNSIGNED NOT NULL,
    sender_user_id BIGINT UNSIGNED NOT NULL,
    message_type ENUM('TEXT', 'SYSTEM', 'ANNOUNCEMENT_REFERENCE', 'ATTACHMENT') NOT NULL DEFAULT 'TEXT',
    body TEXT NOT NULL,
    reply_to_message_id BIGINT UNSIGNED DEFAULT NULL,
    client_idempotency_key VARCHAR(120) DEFAULT NULL,
    status ENUM('ACTIVE', 'REMOVED') NOT NULL DEFAULT 'ACTIVE',
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_cm_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_cm_conv FOREIGN KEY (school_id, conversation_id) REFERENCES communication_conversations(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_cm_sender FOREIGN KEY (school_id, sender_user_id) REFERENCES users(school_id, id),
    CONSTRAINT uq_cm_public_id UNIQUE (public_id),
    CONSTRAINT uq_cm_school_id UNIQUE (school_id, id),
    CONSTRAINT uq_cm_idempotency UNIQUE (school_id, sender_user_id, client_idempotency_key),
    INDEX idx_cm_conv_created (school_id, conversation_id, id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS communication_message_attachments (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    message_id BIGINT UNSIGNED NOT NULL,
    media_asset_id BIGINT UNSIGNED NOT NULL,
    display_name VARCHAR(255) NOT NULL,
    mime_type VARCHAR(100) NOT NULL,
    file_size_bytes BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_cma_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_cma_msg FOREIGN KEY (school_id, message_id) REFERENCES communication_messages(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_cma_media FOREIGN KEY (school_id, media_asset_id) REFERENCES media_assets(school_id, id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS communication_read_states (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    conversation_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    last_read_message_id BIGINT UNSIGNED DEFAULT NULL,
    last_read_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_crs_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_crs_conv FOREIGN KEY (school_id, conversation_id) REFERENCES communication_conversations(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_crs_user FOREIGN KEY (school_id, user_id) REFERENCES users(school_id, id),
    CONSTRAINT uq_crs_conv_user UNIQUE (conversation_id, user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS communication_message_reports (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    message_id BIGINT UNSIGNED NOT NULL,
    reported_by_user_id BIGINT UNSIGNED NOT NULL,
    reason_code VARCHAR(50) NOT NULL,
    explanation TEXT DEFAULT NULL,
    status ENUM('OPEN', 'UNDER_REVIEW', 'RESOLVED', 'DISMISSED') NOT NULL DEFAULT 'OPEN',
    reviewed_by_user_id BIGINT UNSIGNED DEFAULT NULL,
    reviewed_at DATETIME(3) DEFAULT NULL,
    resolution_note VARCHAR(500) DEFAULT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_cmr_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_cmr_msg FOREIGN KEY (school_id, message_id) REFERENCES communication_messages(school_id, id),
    CONSTRAINT fk_cmr_reporter FOREIGN KEY (school_id, reported_by_user_id) REFERENCES users(school_id, id),
    CONSTRAINT fk_cmr_reviewer FOREIGN KEY (school_id, reviewed_by_user_id) REFERENCES users(school_id, id),
    CONSTRAINT uq_cmr_school_id UNIQUE (school_id, id),
    INDEX idx_cmr_status (school_id, status, created_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS communication_audit_logs (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    actor_user_id BIGINT UNSIGNED NOT NULL,
    action VARCHAR(80) NOT NULL,
    entity_type VARCHAR(50) NOT NULL,
    entity_id BIGINT UNSIGNED NOT NULL,
    metadata_json JSON DEFAULT NULL,
    occurred_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_cal_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_cal_actor FOREIGN KEY (school_id, actor_user_id) REFERENCES users(school_id, id),
    INDEX idx_cal_entity (school_id, entity_type, entity_id, occurred_at)
) ENGINE=InnoDB;
