-- Migration 006: Teaching Studio and Shared Content/Resources Schema
-- Creates content_items, content_item_versions, lessons, lesson_versions, stages, blocks, presentations, locks, schedules, and Mod 09 workspaces

CREATE TABLE IF NOT EXISTS content_items (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    public_id CHAR(36) NOT NULL,
    school_id BIGINT UNSIGNED NOT NULL,
    subject_id BIGINT UNSIGNED NOT NULL,
    topic_id BIGINT UNSIGNED DEFAULT NULL,
    ownership_type ENUM('PLATFORM', 'SUBJECT', 'SCHOOL', 'TEACHER_SHARED', 'TEACHER_PRIVATE') NOT NULL,
    owner_teacher_id BIGINT UNSIGNED DEFAULT NULL,
    visibility ENUM('PRIVATE', 'SCHOOL', 'SUBJECT', 'ASSIGNED_SCOPE', 'PLATFORM') NOT NULL DEFAULT 'PRIVATE',
    resource_type ENUM('DOCUMENT', 'PDF', 'WORKSHEET', 'IMAGE', 'VIDEO', 'AUDIO', 'PRESENTATION', 'DIAGRAM', 'CHART', 'INTERACTIVE', 'EXTERNAL_LINK', 'REFERENCE') NOT NULL,
    title VARCHAR(255) NOT NULL,
    description TEXT DEFAULT NULL,
    keywords_json JSON DEFAULT NULL,
    language VARCHAR(30) NOT NULL DEFAULT 'en',
    difficulty_level VARCHAR(30) DEFAULT NULL,
    license_info VARCHAR(255) DEFAULT NULL,
    approval_status ENUM('DRAFT', 'PENDING_REVIEW', 'APPROVED', 'REJECTED', 'WITHDRAWN', 'ARCHIVED') NOT NULL DEFAULT 'DRAFT',
    current_published_version_id BIGINT UNSIGNED DEFAULT NULL,
    is_archived BOOLEAN NOT NULL DEFAULT FALSE,
    created_by BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_ci_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_ci_subject FOREIGN KEY (school_id, subject_id) REFERENCES subjects(school_id, id),
    CONSTRAINT fk_ci_topic FOREIGN KEY (school_id, topic_id) REFERENCES curriculum_topics(school_id, id),
    CONSTRAINT fk_ci_owner FOREIGN KEY (school_id, owner_teacher_id) REFERENCES users(school_id, id),
    CONSTRAINT fk_ci_creator FOREIGN KEY (school_id, created_by) REFERENCES users(school_id, id),
    CONSTRAINT uq_ci_public_id UNIQUE (public_id),
    CONSTRAINT uq_ci_school_id UNIQUE (school_id, id),
    INDEX idx_ci_search (school_id, approval_status, visibility, subject_id, is_archived),
    INDEX idx_ci_owner (school_id, owner_teacher_id, is_archived)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS content_item_versions (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    public_id CHAR(36) NOT NULL,
    school_id BIGINT UNSIGNED NOT NULL,
    content_item_id BIGINT UNSIGNED NOT NULL,
    version_number INT UNSIGNED NOT NULL,
    version_status ENUM('DRAFT', 'PUBLISHED', 'ARCHIVED') NOT NULL DEFAULT 'DRAFT',
    content_data JSON DEFAULT NULL,
    media_asset_id BIGINT UNSIGNED DEFAULT NULL,
    change_summary VARCHAR(500) DEFAULT NULL,
    created_by BIGINT UNSIGNED NOT NULL,
    published_by BIGINT UNSIGNED DEFAULT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    published_at DATETIME(3) DEFAULT NULL,
    CONSTRAINT fk_civ_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_civ_item FOREIGN KEY (school_id, content_item_id) REFERENCES content_items(school_id, id),
    CONSTRAINT fk_civ_media FOREIGN KEY (school_id, media_asset_id) REFERENCES media_assets(school_id, id),
    CONSTRAINT fk_civ_creator FOREIGN KEY (school_id, created_by) REFERENCES users(school_id, id),
    CONSTRAINT fk_civ_publisher FOREIGN KEY (school_id, published_by) REFERENCES users(school_id, id),
    CONSTRAINT uq_civ_public_id UNIQUE (public_id),
    CONSTRAINT uq_civ_school_id UNIQUE (school_id, id),
    CONSTRAINT uq_civ_item_id UNIQUE (content_item_id, id),
    CONSTRAINT uq_civ_school_item_id UNIQUE (school_id, content_item_id, id),
    CONSTRAINT uq_civ_num UNIQUE (content_item_id, version_number)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS lessons (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    public_id CHAR(36) NOT NULL,
    school_id BIGINT UNSIGNED NOT NULL,
    academic_year_id BIGINT UNSIGNED NOT NULL,
    created_by BIGINT UNSIGNED NOT NULL,
    class_id BIGINT UNSIGNED NOT NULL,
    subject_id BIGINT UNSIGNED NOT NULL,
    primary_topic_id BIGINT UNSIGNED DEFAULT NULL,
    title VARCHAR(255) NOT NULL,
    description TEXT DEFAULT NULL,
    status ENUM('ACTIVE', 'ARCHIVED') NOT NULL DEFAULT 'ACTIVE',
    current_draft_version_id BIGINT UNSIGNED DEFAULT NULL,
    current_published_version_id BIGINT UNSIGNED DEFAULT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_lessons_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_lessons_year FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years(school_id, id),
    CONSTRAINT fk_lessons_creator FOREIGN KEY (school_id, created_by) REFERENCES users(school_id, id),
    CONSTRAINT fk_lessons_class FOREIGN KEY (school_id, class_id) REFERENCES classes(school_id, id),
    CONSTRAINT fk_lessons_subject FOREIGN KEY (school_id, subject_id) REFERENCES subjects(school_id, id),
    CONSTRAINT fk_lessons_topic FOREIGN KEY (school_id, primary_topic_id) REFERENCES curriculum_topics(school_id, id),
    CONSTRAINT uq_lessons_public_id UNIQUE (public_id),
    CONSTRAINT uq_lessons_school_id UNIQUE (school_id, id),
    INDEX idx_lessons_teacher_list (school_id, created_by, status, updated_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS lesson_versions (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    public_id CHAR(36) NOT NULL,
    school_id BIGINT UNSIGNED NOT NULL,
    lesson_id BIGINT UNSIGNED NOT NULL,
    version_number INT UNSIGNED NOT NULL,
    revision_number INT UNSIGNED NOT NULL DEFAULT 1,
    version_status ENUM('DRAFT', 'PUBLISHED', 'ARCHIVED') NOT NULL DEFAULT 'DRAFT',
    draft_slot TINYINT UNSIGNED GENERATED ALWAYS AS (CASE WHEN version_status = 'DRAFT' THEN 1 ELSE NULL END) STORED,
    title_snapshot VARCHAR(255) NOT NULL,
    description_snapshot TEXT DEFAULT NULL,
    duration_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 45,
    change_summary VARCHAR(500) DEFAULT NULL,
    created_by BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    published_by BIGINT UNSIGNED DEFAULT NULL,
    published_at DATETIME(3) DEFAULT NULL,
    CONSTRAINT fk_lv_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_lv_lesson FOREIGN KEY (school_id, lesson_id) REFERENCES lessons(school_id, id),
    CONSTRAINT fk_lv_creator FOREIGN KEY (school_id, created_by) REFERENCES users(school_id, id),
    CONSTRAINT fk_lv_publisher FOREIGN KEY (school_id, published_by) REFERENCES users(school_id, id),
    CONSTRAINT uq_lv_public_id UNIQUE (public_id),
    CONSTRAINT uq_lv_school_id UNIQUE (school_id, id),
    CONSTRAINT uq_lv_lesson_id UNIQUE (lesson_id, id),
    CONSTRAINT uq_lv_school_lesson_id UNIQUE (school_id, lesson_id, id),
    CONSTRAINT uq_lv_version_num UNIQUE (lesson_id, version_number),
    CONSTRAINT uq_lv_single_draft UNIQUE (lesson_id, draft_slot)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS lesson_objectives (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    lesson_version_id BIGINT UNSIGNED NOT NULL,
    curriculum_objective_id BIGINT UNSIGNED DEFAULT NULL,
    objective_text_snapshot VARCHAR(500) NOT NULL,
    source_type ENUM('CURRICULUM', 'CUSTOM') NOT NULL DEFAULT 'CUSTOM',
    sort_order INT UNSIGNED NOT NULL DEFAULT 1,
    CONSTRAINT fk_lo_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_lo_lv FOREIGN KEY (school_id, lesson_version_id) REFERENCES lesson_versions(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_lo_curr_obj FOREIGN KEY (school_id, curriculum_objective_id) REFERENCES learning_objectives(school_id, id),
    INDEX idx_lo_version (school_id, lesson_version_id, sort_order)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS lesson_version_topics (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    lesson_version_id BIGINT UNSIGNED NOT NULL,
    topic_id BIGINT UNSIGNED NOT NULL,
    is_primary BOOLEAN NOT NULL DEFAULT FALSE,
    CONSTRAINT fk_lvt_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_lvt_lv FOREIGN KEY (school_id, lesson_version_id) REFERENCES lesson_versions(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_lvt_topic FOREIGN KEY (school_id, topic_id) REFERENCES curriculum_topics(school_id, id),
    CONSTRAINT uq_lvt_unique UNIQUE (lesson_version_id, topic_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS lesson_stages (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    public_id CHAR(36) NOT NULL,
    school_id BIGINT UNSIGNED NOT NULL,
    lesson_version_id BIGINT UNSIGNED NOT NULL,
    stage_type VARCHAR(50) NOT NULL,
    title VARCHAR(200) NOT NULL,
    description TEXT DEFAULT NULL,
    sort_order INT UNSIGNED NOT NULL,
    estimated_duration_minutes SMALLINT UNSIGNED DEFAULT 10,
    stage_config JSON DEFAULT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_ls_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_ls_lv FOREIGN KEY (school_id, lesson_version_id) REFERENCES lesson_versions(school_id, id) ON DELETE CASCADE,
    CONSTRAINT uq_ls_public_id UNIQUE (public_id),
    CONSTRAINT uq_ls_school_id UNIQUE (school_id, id),
    INDEX idx_ls_lv_order (school_id, lesson_version_id, sort_order)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS lesson_blocks (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    public_id CHAR(36) NOT NULL,
    school_id BIGINT UNSIGNED NOT NULL,
    lesson_stage_id BIGINT UNSIGNED NOT NULL,
    block_type ENUM('TEXT', 'IMAGE', 'VIDEO', 'AUDIO', 'FORMULA', 'DIAGRAM', 'CHART', 'PDF', 'EXTERNAL_LINK', 'PRESENTATION', 'ANIMATION', 'INTERACTIVE_ACTIVITY', 'KNOWLEDGE_CHECK') NOT NULL,
    title VARCHAR(200) NOT NULL,
    visibility ENUM('ALL', 'TEACHER', 'STUDENT') NOT NULL DEFAULT 'ALL',
    sort_order INT UNSIGNED NOT NULL,
    duration_minutes SMALLINT UNSIGNED DEFAULT 5,
    content_data JSON DEFAULT NULL,
    display_config JSON DEFAULT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_lb_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_lb_stage FOREIGN KEY (school_id, lesson_stage_id) REFERENCES lesson_stages(school_id, id) ON DELETE CASCADE,
    CONSTRAINT uq_lb_public_id UNIQUE (public_id),
    CONSTRAINT uq_lb_school_id UNIQUE (school_id, id),
    INDEX idx_lb_stage_order (school_id, lesson_stage_id, sort_order)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS presentations (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    public_id CHAR(36) NOT NULL,
    school_id BIGINT UNSIGNED NOT NULL,
    lesson_block_id BIGINT UNSIGNED NOT NULL,
    title VARCHAR(200) NOT NULL,
    canvas_width SMALLINT UNSIGNED NOT NULL DEFAULT 1280,
    canvas_height SMALLINT UNSIGNED NOT NULL DEFAULT 720,
    theme_config JSON DEFAULT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_pres_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_pres_block FOREIGN KEY (school_id, lesson_block_id) REFERENCES lesson_blocks(school_id, id) ON DELETE CASCADE,
    CONSTRAINT uq_pres_public_id UNIQUE (public_id),
    CONSTRAINT uq_pres_school_id UNIQUE (school_id, id),
    CONSTRAINT uq_pres_block UNIQUE (school_id, lesson_block_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS presentation_slides (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    public_id CHAR(36) NOT NULL,
    school_id BIGINT UNSIGNED NOT NULL,
    presentation_id BIGINT UNSIGNED NOT NULL,
    slide_number INT UNSIGNED NOT NULL,
    title VARCHAR(200) DEFAULT NULL,
    layout VARCHAR(50) NOT NULL DEFAULT 'DEFAULT',
    background_config JSON DEFAULT NULL,
    transition_config JSON DEFAULT NULL,
    speaker_notes TEXT DEFAULT NULL,
    is_hidden BOOLEAN NOT NULL DEFAULT FALSE,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_psl_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_psl_pres FOREIGN KEY (school_id, presentation_id) REFERENCES presentations(school_id, id) ON DELETE CASCADE,
    CONSTRAINT uq_psl_public_id UNIQUE (public_id),
    CONSTRAINT uq_psl_school_id UNIQUE (school_id, id),
    INDEX idx_psl_order (school_id, presentation_id, slide_number)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS slide_elements (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    public_id CHAR(36) NOT NULL,
    school_id BIGINT UNSIGNED NOT NULL,
    slide_id BIGINT UNSIGNED NOT NULL,
    element_type ENUM('TEXT', 'IMAGE', 'SHAPE', 'LINE', 'DIAGRAM', 'FORMULA', 'VIDEO') NOT NULL,
    x INT NOT NULL DEFAULT 0,
    y INT NOT NULL DEFAULT 0,
    width INT UNSIGNED NOT NULL DEFAULT 200,
    height INT UNSIGNED NOT NULL DEFAULT 100,
    rotation DECIMAL(6,2) NOT NULL DEFAULT 0,
    layer_order INT UNSIGNED NOT NULL DEFAULT 1,
    element_data JSON DEFAULT NULL,
    style_config JSON DEFAULT NULL,
    animation_config JSON DEFAULT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_se_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_se_slide FOREIGN KEY (school_id, slide_id) REFERENCES presentation_slides(school_id, id) ON DELETE CASCADE,
    CONSTRAINT uq_se_public_id UNIQUE (public_id),
    CONSTRAINT uq_se_school_id UNIQUE (school_id, id),
    INDEX idx_se_slide_layer (school_id, slide_id, layer_order)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS lesson_edit_locks (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    lesson_version_id BIGINT UNSIGNED NOT NULL,
    locked_by BIGINT UNSIGNED NOT NULL,
    lock_token_hash CHAR(64) NOT NULL,
    acquired_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    expires_at DATETIME(3) NOT NULL,
    last_heartbeat_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_lel_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_lel_lv FOREIGN KEY (school_id, lesson_version_id) REFERENCES lesson_versions(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_lel_user FOREIGN KEY (school_id, locked_by) REFERENCES users(school_id, id),
    CONSTRAINT uq_lel_version UNIQUE (school_id, lesson_version_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS lesson_block_resource_refs (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    lesson_block_id BIGINT UNSIGNED NOT NULL,
    content_item_id BIGINT UNSIGNED NOT NULL,
    content_item_version_id BIGINT UNSIGNED NOT NULL,
    usage_type VARCHAR(50) NOT NULL DEFAULT 'REFERENCE',
    display_config JSON DEFAULT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_lbrr_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_lbrr_block FOREIGN KEY (school_id, lesson_block_id) REFERENCES lesson_blocks(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_lbrr_civ FOREIGN KEY (school_id, content_item_id, content_item_version_id) REFERENCES content_item_versions(school_id, content_item_id, id),
    INDEX idx_lbrr_item (school_id, content_item_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS lesson_block_media_refs (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    lesson_block_id BIGINT UNSIGNED NOT NULL,
    media_asset_id BIGINT UNSIGNED NOT NULL,
    CONSTRAINT fk_lbmr_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_lbmr_block FOREIGN KEY (school_id, lesson_block_id) REFERENCES lesson_blocks(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_lbmr_media FOREIGN KEY (school_id, media_asset_id) REFERENCES media_assets(school_id, id),
    CONSTRAINT uq_lbmr_unique UNIQUE (lesson_block_id, media_asset_id),
    INDEX idx_lbmr_media (school_id, media_asset_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS slide_element_media_refs (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    slide_element_id BIGINT UNSIGNED NOT NULL,
    media_asset_id BIGINT UNSIGNED NOT NULL,
    CONSTRAINT fk_semr_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_semr_element FOREIGN KEY (school_id, slide_element_id) REFERENCES slide_elements(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_semr_media FOREIGN KEY (school_id, media_asset_id) REFERENCES media_assets(school_id, id),
    CONSTRAINT uq_semr_unique UNIQUE (slide_element_id, media_asset_id),
    INDEX idx_semr_media (school_id, media_asset_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS lesson_schedules (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    public_id CHAR(36) NOT NULL,
    school_id BIGINT UNSIGNED NOT NULL,
    academic_year_id BIGINT UNSIGNED NOT NULL,
    lesson_id BIGINT UNSIGNED NOT NULL,
    lesson_version_id BIGINT UNSIGNED NOT NULL,
    teacher_assignment_id BIGINT UNSIGNED NOT NULL,
    teacher_id BIGINT UNSIGNED NOT NULL,
    class_id BIGINT UNSIGNED NOT NULL,
    section_id BIGINT UNSIGNED NOT NULL,
    subject_id BIGINT UNSIGNED NOT NULL,
    starts_at DATETIME(3) NOT NULL,
    ends_at DATETIME(3) NOT NULL,
    duration_minutes SMALLINT UNSIGNED NOT NULL,
    schedule_status ENUM('SCHEDULED', 'CANCELLED', 'COMPLETED') NOT NULL DEFAULT 'SCHEDULED',
    created_by BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_lsch_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_lsch_year FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years(school_id, id),
    CONSTRAINT fk_lsch_lv FOREIGN KEY (school_id, lesson_id, lesson_version_id) REFERENCES lesson_versions(school_id, lesson_id, id),
    CONSTRAINT fk_lsch_ta FOREIGN KEY (teacher_assignment_id) REFERENCES teacher_assignments(id),
    CONSTRAINT fk_lsch_teacher FOREIGN KEY (school_id, teacher_id) REFERENCES users(school_id, id),
    CONSTRAINT fk_lsch_class FOREIGN KEY (school_id, class_id) REFERENCES classes(school_id, id),
    CONSTRAINT fk_lsch_section FOREIGN KEY (school_id, section_id) REFERENCES sections(school_id, id),
    CONSTRAINT fk_lsch_subject FOREIGN KEY (school_id, subject_id) REFERENCES subjects(school_id, id),
    CONSTRAINT fk_lsch_creator FOREIGN KEY (school_id, created_by) REFERENCES users(school_id, id),
    CONSTRAINT uq_lsch_public_id UNIQUE (public_id),
    CONSTRAINT uq_lsch_school_id UNIQUE (school_id, id),
    CONSTRAINT chk_lsch_times CHECK (ends_at > starts_at),
    INDEX idx_lsch_teacher_time (school_id, teacher_id, schedule_status, starts_at),
    INDEX idx_lsch_section_time (school_id, section_id, schedule_status, starts_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS teacher_resource_collections (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    owner_teacher_id BIGINT UNSIGNED NOT NULL,
    title VARCHAR(150) NOT NULL,
    description VARCHAR(500) DEFAULT NULL,
    display_order INT UNSIGNED NOT NULL DEFAULT 1,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_trc_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_trc_owner FOREIGN KEY (school_id, owner_teacher_id) REFERENCES users(school_id, id),
    CONSTRAINT uq_trc_school_id UNIQUE (school_id, id),
    INDEX idx_trc_owner (school_id, owner_teacher_id, display_order)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS teacher_resource_collection_items (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    collection_id BIGINT UNSIGNED NOT NULL,
    content_item_id BIGINT UNSIGNED NOT NULL,
    display_order INT UNSIGNED NOT NULL DEFAULT 1,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_trci_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_trci_coll FOREIGN KEY (school_id, collection_id) REFERENCES teacher_resource_collections(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_trci_ci FOREIGN KEY (school_id, content_item_id) REFERENCES content_items(school_id, id) ON DELETE CASCADE,
    CONSTRAINT uq_trci_unique UNIQUE (collection_id, content_item_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS teacher_resource_favorites (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    teacher_id BIGINT UNSIGNED NOT NULL,
    content_item_id BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_trf_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_trf_teacher FOREIGN KEY (school_id, teacher_id) REFERENCES users(school_id, id),
    CONSTRAINT fk_trf_ci FOREIGN KEY (school_id, content_item_id) REFERENCES content_items(school_id, id) ON DELETE CASCADE,
    CONSTRAINT uq_trf_unique UNIQUE (school_id, teacher_id, content_item_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS resource_review_requests (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    content_item_id BIGINT UNSIGNED NOT NULL,
    content_item_version_id BIGINT UNSIGNED NOT NULL,
    submitted_by BIGINT UNSIGNED NOT NULL,
    review_status ENUM('PENDING_REVIEW', 'APPROVED', 'REJECTED') NOT NULL DEFAULT 'PENDING_REVIEW',
    reviewer_id BIGINT UNSIGNED DEFAULT NULL,
    feedback VARCHAR(1000) DEFAULT NULL,
    reviewed_at DATETIME(3) DEFAULT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_rrr_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_rrr_civ FOREIGN KEY (school_id, content_item_id, content_item_version_id) REFERENCES content_item_versions(school_id, content_item_id, id),
    CONSTRAINT fk_rrr_submitter FOREIGN KEY (school_id, submitted_by) REFERENCES users(school_id, id),
    CONSTRAINT fk_rrr_reviewer FOREIGN KEY (school_id, reviewer_id) REFERENCES users(school_id, id),
    CONSTRAINT uq_rrr_school_id UNIQUE (school_id, id),
    INDEX idx_rrr_status (school_id, review_status, created_at)
) ENGINE=InnoDB;
