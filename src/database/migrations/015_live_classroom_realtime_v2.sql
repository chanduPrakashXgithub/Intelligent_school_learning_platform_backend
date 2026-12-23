-- Migration 015: Real-Time Live Classroom v2
-- Adds scheduling metadata, video provider config, student permissions,
-- Teaching Studio presentation sync state, media/raise-hand participant state,
-- auditable attendance events, and recording egress metadata.
-- Strictly additive and backwards-compatible with Migrations 001..014.

ALTER TABLE classroom_sessions
    ADD COLUMN description TEXT DEFAULT NULL AFTER session_title,
    ADD COLUMN meeting_instructions TEXT DEFAULT NULL AFTER description,
    ADD COLUMN topic_id BIGINT UNSIGNED DEFAULT NULL AFTER subject_id,
    ADD COLUMN expected_duration_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 45 AFTER scheduled_start_at,
    ADD COLUMN video_provider ENUM('WEBRTC_MESH', 'LIVEKIT', 'JITSI') NOT NULL DEFAULT 'WEBRTC_MESH' AFTER timezone,
    ADD COLUMN provider_room_name VARCHAR(160) DEFAULT NULL AFTER video_provider,
    ADD COLUMN recording_enabled BOOLEAN NOT NULL DEFAULT FALSE AFTER provider_room_name,
    ADD COLUMN allow_student_mic BOOLEAN NOT NULL DEFAULT TRUE AFTER recording_enabled,
    ADD COLUMN allow_student_camera BOOLEAN NOT NULL DEFAULT TRUE AFTER allow_student_mic,
    ADD COLUMN allow_student_screen_share BOOLEAN NOT NULL DEFAULT FALSE AFTER allow_student_camera,
    ADD CONSTRAINT fk_cs_topic FOREIGN KEY (school_id, topic_id) REFERENCES curriculum_topics(school_id, id),
    ADD INDEX idx_cs_provider_room (school_id, provider_room_name);

ALTER TABLE classroom_session_state
    ADD COLUMN presentation_mode ENUM('CAMERA', 'LESSON_STUDIO', 'SCREEN_SHARE', 'VIDEO') NOT NULL DEFAULT 'CAMERA' AFTER presentation_status,
    ADD COLUMN active_section_index INT UNSIGNED NOT NULL DEFAULT 0 AFTER current_slide_id,
    ADD COLUMN active_presenter_user_id BIGINT UNSIGNED DEFAULT NULL AFTER active_section_index,
    ADD COLUMN screen_sharing_user_id BIGINT UNSIGNED DEFAULT NULL AFTER active_presenter_user_id,
    ADD COLUMN zoom_level SMALLINT UNSIGNED NOT NULL DEFAULT 100 AFTER screen_sharing_user_id;

ALTER TABLE classroom_session_participants
    ADD COLUMN is_mic_muted BOOLEAN NOT NULL DEFAULT TRUE AFTER connection_status,
    ADD COLUMN is_camera_off BOOLEAN NOT NULL DEFAULT TRUE AFTER is_mic_muted,
    ADD COLUMN is_hand_raised BOOLEAN NOT NULL DEFAULT FALSE AFTER is_camera_off,
    ADD COLUMN hand_raised_at DATETIME(3) DEFAULT NULL AFTER is_hand_raised,
    ADD COLUMN can_speak BOOLEAN NOT NULL DEFAULT TRUE AFTER hand_raised_at,
    ADD COLUMN total_duration_seconds INT UNSIGNED NOT NULL DEFAULT 0 AFTER last_seen_at,
    ADD COLUMN rejoin_count INT UNSIGNED NOT NULL DEFAULT 0 AFTER total_duration_seconds,
    ADD COLUMN attendance_status ENUM('PRESENT', 'PARTIAL', 'ABSENT', 'EXCUSED') DEFAULT NULL AFTER rejoin_count;

CREATE TABLE IF NOT EXISTS classroom_attendance_events (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    session_id BIGINT UNSIGNED NOT NULL,
    participant_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    event_type ENUM('JOIN', 'LEAVE', 'REJOIN', 'REMOVED', 'SESSION_END') NOT NULL,
    occurred_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    metadata_json JSON DEFAULT NULL,
    CONSTRAINT fk_cae_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_cae_session FOREIGN KEY (school_id, session_id) REFERENCES classroom_sessions(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_cae_participant FOREIGN KEY (school_id, participant_id) REFERENCES classroom_session_participants(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_cae_user FOREIGN KEY (school_id, user_id) REFERENCES users(school_id, id),
    INDEX idx_cae_session_user (school_id, session_id, user_id, occurred_at)
) ENGINE=InnoDB;

ALTER TABLE classroom_recordings
    ADD COLUMN provider_egress_id VARCHAR(160) DEFAULT NULL AFTER storage_key,
    ADD COLUMN error_message VARCHAR(500) DEFAULT NULL AFTER status;
