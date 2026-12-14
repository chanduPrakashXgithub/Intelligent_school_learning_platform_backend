-- Migration 011: Student Experience Backend Foundations
-- Adds student_lesson_progress, student_lesson_progress_events, student_profile_audit,
-- and safe self-profile columns on student_profiles.
--
-- Rollback (manual):
--   DROP TABLE IF EXISTS student_profile_audit;
--   ALTER TABLE student_profiles DROP FOREIGN KEY fk_sp_avatar, DROP COLUMN version, DROP COLUMN profile_media_asset_id, DROP COLUMN bio, DROP COLUMN preferred_name;
--   DROP TABLE IF EXISTS student_lesson_progress_events;
--   DROP TABLE IF EXISTS student_lesson_progress;

CREATE TABLE IF NOT EXISTS student_lesson_progress (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    student_id BIGINT UNSIGNED NOT NULL,
    lesson_id BIGINT UNSIGNED NOT NULL,
    lesson_version_id BIGINT UNSIGNED NOT NULL,
    last_stage_id BIGINT UNSIGNED DEFAULT NULL,
    last_block_id BIGINT UNSIGNED DEFAULT NULL,
    progress_state ENUM('NOT_STARTED', 'IN_PROGRESS', 'COMPLETED') NOT NULL DEFAULT 'IN_PROGRESS',
    completed_stage_ids_json JSON DEFAULT NULL,
    last_position_json JSON DEFAULT NULL,
    started_at DATETIME(3) DEFAULT NULL,
    last_activity_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    completed_at DATETIME(3) DEFAULT NULL,
    version INT UNSIGNED NOT NULL DEFAULT 1,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_slp_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_slp_student FOREIGN KEY (school_id, student_id) REFERENCES users(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_slp_lv FOREIGN KEY (school_id, lesson_id, lesson_version_id) REFERENCES lesson_versions(school_id, lesson_id, id),
    CONSTRAINT fk_slp_stage FOREIGN KEY (school_id, last_stage_id) REFERENCES lesson_stages(school_id, id),
    CONSTRAINT fk_slp_block FOREIGN KEY (school_id, last_block_id) REFERENCES lesson_blocks(school_id, id),
    CONSTRAINT uq_slp_school_id UNIQUE (school_id, id),
    CONSTRAINT uq_slp_student_version UNIQUE (school_id, student_id, lesson_version_id),
    INDEX idx_slp_resume (school_id, student_id, last_activity_at),
    INDEX idx_slp_state (school_id, student_id, progress_state)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS student_lesson_progress_events (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    student_id BIGINT UNSIGNED NOT NULL,
    progress_id BIGINT UNSIGNED NOT NULL,
    lesson_id BIGINT UNSIGNED NOT NULL,
    lesson_version_id BIGINT UNSIGNED NOT NULL,
    client_event_id VARCHAR(120) NOT NULL,
    request_hash CHAR(64) NOT NULL,
    event_type ENUM('STARTED', 'PROGRESS', 'STAGE_COMPLETED', 'COMPLETED') NOT NULL,
    stage_id BIGINT UNSIGNED DEFAULT NULL,
    block_id BIGINT UNSIGNED DEFAULT NULL,
    position_json JSON DEFAULT NULL,
    occurred_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_slpe_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_slpe_student FOREIGN KEY (school_id, student_id) REFERENCES users(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_slpe_progress FOREIGN KEY (school_id, progress_id) REFERENCES student_lesson_progress(school_id, id) ON DELETE CASCADE,
    CONSTRAINT uq_slpe_idempotency UNIQUE (school_id, student_id, client_event_id),
    INDEX idx_slpe_progress (school_id, progress_id, occurred_at)
) ENGINE=InnoDB;

ALTER TABLE student_profiles
    ADD COLUMN preferred_name VARCHAR(150) DEFAULT NULL AFTER admission_number,
    ADD COLUMN bio VARCHAR(500) DEFAULT NULL AFTER preferred_name,
    ADD COLUMN profile_media_asset_id BIGINT UNSIGNED DEFAULT NULL AFTER address,
    ADD COLUMN version INT UNSIGNED NOT NULL DEFAULT 1 AFTER profile_media_asset_id,
    ADD CONSTRAINT fk_sp_avatar FOREIGN KEY (school_id, profile_media_asset_id) REFERENCES media_assets(school_id, id);

CREATE TABLE IF NOT EXISTS student_profile_audit (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    actor_user_id BIGINT UNSIGNED NOT NULL,
    action VARCHAR(80) NOT NULL,
    entity_type VARCHAR(50) NOT NULL,
    entity_id BIGINT UNSIGNED DEFAULT NULL,
    change_metadata JSON DEFAULT NULL,
    occurred_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_spa_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_spa_user FOREIGN KEY (school_id, user_id) REFERENCES users(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_spa_actor FOREIGN KEY (school_id, actor_user_id) REFERENCES users(school_id, id) ON DELETE CASCADE,
    INDEX idx_spa_user_time (school_id, user_id, occurred_at)
) ENGINE=InnoDB;
