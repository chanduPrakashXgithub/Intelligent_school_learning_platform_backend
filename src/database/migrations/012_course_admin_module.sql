-- Migration 012: Course Admin (CONTENT_ADMIN) Module Foundations
-- Extends subjects with course catalog metadata, adds course_admin_profiles,
-- course_admin_course_scopes (explicit course-level authorization), and
-- course_admin_audit_logs.
--
-- Fully additive and backwards-compatible with existing Teacher & Student modules.
-- Existing subjects default to status='PUBLISHED' and visibility='SCHOOL'.
--
-- Rollback (manual):
--   DROP TABLE IF EXISTS course_admin_audit_logs;
--   DROP TABLE IF EXISTS course_admin_course_scopes;
--   DROP TABLE IF EXISTS course_admin_profiles;
--   ALTER TABLE subjects
--     DROP INDEX idx_subjects_school_status,
--     DROP FOREIGN KEY fk_subjects_owner,
--     DROP COLUMN updated_at,
--     DROP COLUMN owner_user_id,
--     DROP COLUMN visibility,
--     DROP COLUMN status,
--     DROP COLUMN category,
--     DROP COLUMN description;

ALTER TABLE subjects
    ADD COLUMN description TEXT DEFAULT NULL AFTER code,
    ADD COLUMN category VARCHAR(100) DEFAULT NULL AFTER description,
    ADD COLUMN status ENUM('DRAFT', 'PUBLISHED', 'ARCHIVED') NOT NULL DEFAULT 'PUBLISHED' AFTER category,
    ADD COLUMN visibility ENUM('PRIVATE', 'SCHOOL', 'ALL_CLASSES') NOT NULL DEFAULT 'SCHOOL' AFTER status,
    ADD COLUMN owner_user_id BIGINT UNSIGNED DEFAULT NULL AFTER visibility,
    ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER created_at,
    ADD CONSTRAINT fk_subjects_owner FOREIGN KEY (school_id, owner_user_id) REFERENCES users(school_id, id),
    ADD INDEX idx_subjects_school_status (school_id, status, category);

CREATE TABLE IF NOT EXISTS course_admin_profiles (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    job_title VARCHAR(120) DEFAULT 'Course Administrator',
    department VARCHAR(120) DEFAULT NULL,
    bio VARCHAR(500) DEFAULT NULL,
    profile_media_asset_id BIGINT UNSIGNED DEFAULT NULL,
    is_school_wide BOOLEAN NOT NULL DEFAULT FALSE,
    version INT UNSIGNED NOT NULL DEFAULT 1,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_cap_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_cap_user FOREIGN KEY (school_id, user_id) REFERENCES users(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_cap_avatar FOREIGN KEY (school_id, profile_media_asset_id) REFERENCES media_assets(school_id, id),
    CONSTRAINT uq_cap_school_id UNIQUE (school_id, id),
    CONSTRAINT uq_cap_school_user UNIQUE (school_id, user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS course_admin_course_scopes (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    subject_id BIGINT UNSIGNED NOT NULL,
    can_publish BOOLEAN NOT NULL DEFAULT TRUE,
    can_assign_teachers BOOLEAN NOT NULL DEFAULT TRUE,
    can_manage_enrollments BOOLEAN NOT NULL DEFAULT TRUE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    granted_by BIGINT UNSIGNED DEFAULT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_cacs_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_cacs_user FOREIGN KEY (school_id, user_id) REFERENCES users(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_cacs_subject FOREIGN KEY (school_id, subject_id) REFERENCES subjects(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_cacs_grantor FOREIGN KEY (school_id, granted_by) REFERENCES users(school_id, id),
    CONSTRAINT uq_cacs_user_subject UNIQUE (school_id, user_id, subject_id),
    INDEX idx_cacs_lookup (school_id, user_id, is_active)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS course_admin_audit_logs (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    public_id CHAR(36) NOT NULL,
    school_id BIGINT UNSIGNED NOT NULL,
    actor_user_id BIGINT UNSIGNED NOT NULL,
    action VARCHAR(80) NOT NULL,
    entity_type VARCHAR(50) NOT NULL,
    entity_id BIGINT UNSIGNED DEFAULT NULL,
    details_json JSON DEFAULT NULL,
    request_id VARCHAR(64) DEFAULT NULL,
    occurred_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_caal_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_caal_actor FOREIGN KEY (school_id, actor_user_id) REFERENCES users(school_id, id),
    CONSTRAINT uq_caal_public_id UNIQUE (public_id),
    INDEX idx_caal_actor_time (school_id, actor_user_id, occurred_at),
    INDEX idx_caal_entity (school_id, entity_type, entity_id)
) ENGINE=InnoDB;
