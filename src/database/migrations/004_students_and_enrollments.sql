-- Migration 004: My Classes and Students + auth_sessions delete cascade
-- Extends auth_sessions FK so deleting test users cascades cleanly, then creates student_profiles, student_enrollments, teacher_subject_assignments

ALTER TABLE auth_sessions
    DROP FOREIGN KEY fk_auth_sessions_user;

ALTER TABLE auth_sessions
    ADD CONSTRAINT fk_auth_sessions_user
    FOREIGN KEY (school_id, user_id) REFERENCES users(school_id, id) ON DELETE CASCADE;

CREATE TABLE IF NOT EXISTS student_profiles (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    admission_number VARCHAR(50) NOT NULL,
    gender ENUM('MALE', 'FEMALE', 'OTHER') DEFAULT NULL,
    date_of_birth DATE DEFAULT NULL,
    blood_group VARCHAR(10) DEFAULT NULL,
    guardian_name VARCHAR(150) DEFAULT NULL,
    guardian_relationship VARCHAR(50) DEFAULT NULL,
    guardian_phone VARCHAR(20) DEFAULT NULL,
    guardian_email VARCHAR(255) DEFAULT NULL,
    emergency_contact VARCHAR(20) DEFAULT NULL,
    address TEXT DEFAULT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_student_profiles_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_student_profiles_user FOREIGN KEY (school_id, user_id) REFERENCES users(school_id, id) ON DELETE CASCADE,
    CONSTRAINT uq_student_profiles_school_id UNIQUE (school_id, id),
    CONSTRAINT uq_student_profiles_user UNIQUE (school_id, user_id),
    CONSTRAINT uq_student_profiles_admission UNIQUE (school_id, admission_number),
    INDEX idx_student_profiles_school_user (school_id, user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS student_enrollments (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    student_id BIGINT UNSIGNED NOT NULL,
    section_id BIGINT UNSIGNED NOT NULL,
    academic_year_id BIGINT UNSIGNED NOT NULL,
    roll_number VARCHAR(30) DEFAULT NULL,
    status ENUM('ACTIVE', 'TRANSFERRED', 'GRADUATED', 'WITHDRAWN', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
    enrolled_at DATE NOT NULL DEFAULT (CURRENT_DATE),
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_student_enrollments_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_student_enrollments_student FOREIGN KEY (school_id, student_id) REFERENCES users(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_student_enrollments_section FOREIGN KEY (school_id, section_id) REFERENCES sections(school_id, id),
    CONSTRAINT fk_student_enrollments_academic_year FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years(school_id, id),
    CONSTRAINT uq_student_enrollments_school_id UNIQUE (school_id, id),
    CONSTRAINT uq_student_enrollment_year UNIQUE (school_id, student_id, academic_year_id),
    INDEX idx_student_enrollment_roster (school_id, section_id, status),
    INDEX idx_student_enrollment_lookup (school_id, student_id, status)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS teacher_subject_assignments (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    teacher_id BIGINT UNSIGNED NOT NULL,
    section_id BIGINT UNSIGNED NOT NULL,
    subject_id BIGINT UNSIGNED NOT NULL,
    academic_year_id BIGINT UNSIGNED NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    start_date DATE DEFAULT NULL,
    end_date DATE DEFAULT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_tsa_school FOREIGN KEY (school_id) REFERENCES schools(id),
    CONSTRAINT fk_tsa_teacher FOREIGN KEY (school_id, teacher_id) REFERENCES users(school_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_tsa_section FOREIGN KEY (school_id, section_id) REFERENCES sections(school_id, id),
    CONSTRAINT fk_tsa_subject FOREIGN KEY (school_id, subject_id) REFERENCES subjects(school_id, id),
    CONSTRAINT fk_tsa_academic_year FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years(school_id, id),
    CONSTRAINT uq_tsa_school_id UNIQUE (school_id, id),
    CONSTRAINT uq_teacher_section_subject UNIQUE (school_id, teacher_id, section_id, subject_id),
    CONSTRAINT chk_tsa_dates CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date),
    INDEX idx_tsa_lookup (school_id, teacher_id, section_id, is_active)
) ENGINE=InnoDB;
