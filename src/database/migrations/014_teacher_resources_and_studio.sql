-- Migration 014: Teacher Teaching Resources Notes, Structured Lesson Sections,
-- Style Metadata, Autosave Revisions & Explicit Section-Level Lesson Publications.
--
-- Strictly additive & backwards-compatible with Migrations 001..013.

CREATE TABLE IF NOT EXISTS teacher_resource_notes (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    teacher_id BIGINT UNSIGNED NOT NULL,
    resource_id BIGINT UNSIGNED NOT NULL,
    note_text TEXT NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_trn_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_trn_teacher FOREIGN KEY (school_id, teacher_id) REFERENCES users(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_trn_res FOREIGN KEY (school_id, resource_id) REFERENCES curriculum_source_resources(school_id, id) ON DELETE CASCADE,
    CONSTRAINT uq_trn_teacher_res UNIQUE (school_id, teacher_id, resource_id),
    INDEX idx_trn_teacher (school_id, teacher_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS teacher_lesson_profiles (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    lesson_id BIGINT UNSIGNED NOT NULL,
    teacher_id BIGINT UNSIGNED NOT NULL,
    teaching_style VARCHAR(80) NOT NULL DEFAULT 'STEP_BY_STEP',
    explanation_depth ENUM('SIMPLE', 'STANDARD', 'DEEP') NOT NULL DEFAULT 'STANDARD',
    language VARCHAR(30) NOT NULL DEFAULT 'en',
    teaching_tone VARCHAR(60) NOT NULL DEFAULT 'ENCOURAGING',
    lesson_duration_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 45,
    workflow_status ENUM('DRAFT', 'READY_FOR_REVIEW', 'SUBMITTED', 'APPROVED', 'PUBLISHED', 'ARCHIVED', 'NEEDS_SOURCE_REVIEW') NOT NULL DEFAULT 'DRAFT',
    style_config_json JSON DEFAULT NULL,
    autosave_revision INT UNSIGNED NOT NULL DEFAULT 1,
    last_autosaved_at DATETIME(3) DEFAULT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_tlp_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_tlp_lesson FOREIGN KEY (school_id, lesson_id) REFERENCES lessons(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_tlp_teacher FOREIGN KEY (school_id, teacher_id) REFERENCES users(school_id, id) ON DELETE CASCADE,
    CONSTRAINT uq_tlp_lesson UNIQUE (school_id, lesson_id),
    INDEX idx_tlp_teacher_status (school_id, teacher_id, workflow_status)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS teacher_lesson_sections (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    public_id CHAR(36) NOT NULL,
    school_id BIGINT UNSIGNED NOT NULL,
    lesson_id BIGINT UNSIGNED NOT NULL,
    section_type VARCHAR(50) NOT NULL DEFAULT 'EXPLANATION',
    title VARCHAR(255) NOT NULL,
    content_text MEDIUMTEXT NOT NULL,
    origin ENUM('SOURCE_DERIVED', 'AI_GENERATED', 'TEACHER_AUTHORED') NOT NULL DEFAULT 'TEACHER_AUTHORED',
    source_resource_id BIGINT UNSIGNED DEFAULT NULL,
    source_version_number INT UNSIGNED DEFAULT NULL,
    source_locator VARCHAR(120) DEFAULT NULL,
    sort_order INT UNSIGNED NOT NULL DEFAULT 1,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_tls_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_tls_lesson FOREIGN KEY (school_id, lesson_id) REFERENCES lessons(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_tls_src_res FOREIGN KEY (school_id, source_resource_id) REFERENCES curriculum_source_resources(school_id, id),
    CONSTRAINT uq_tls_public_id UNIQUE (public_id),
    INDEX idx_tls_lesson_order (school_id, lesson_id, sort_order)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS lesson_publications (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    lesson_id BIGINT UNSIGNED NOT NULL,
    lesson_version_id BIGINT UNSIGNED NOT NULL,
    section_id BIGINT UNSIGNED NOT NULL,
    teacher_id BIGINT UNSIGNED NOT NULL,
    status ENUM('PUBLISHED', 'UNPUBLISHED', 'ARCHIVED') NOT NULL DEFAULT 'PUBLISHED',
    published_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_lp_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_lp_lesson FOREIGN KEY (school_id, lesson_id) REFERENCES lessons(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_lp_ver FOREIGN KEY (school_id, lesson_id, lesson_version_id) REFERENCES lesson_versions(school_id, lesson_id, id),
    CONSTRAINT fk_lp_section FOREIGN KEY (school_id, section_id) REFERENCES sections(school_id, id),
    CONSTRAINT fk_lp_teacher FOREIGN KEY (school_id, teacher_id) REFERENCES users(school_id, id),
    CONSTRAINT uq_lp_lesson_section UNIQUE (school_id, lesson_id, section_id),
    INDEX idx_lp_section_status (school_id, section_id, status),
    INDEX idx_lp_teacher (school_id, teacher_id, status)
) ENGINE=InnoDB;
