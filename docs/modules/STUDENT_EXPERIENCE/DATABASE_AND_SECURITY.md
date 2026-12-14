# Student Experience — Database, Privacy and Security Design

> **Status:** Existing tables `001`–`011` applied and verified against MySQL 8.4 (`npm run migrate` + `npm run db:check`).

---

## 1. Data Ownership Matrix

| Domain Data | Authoritative Owner | Student Access Policy |
|---|---|---|
| User identity & role | `auth` (`users`, `auth_sessions`) | Own active `STUDENT` identity only |
| School & timezone | Foundation (`schools`) | Own school display metadata & `timezone` |
| Class / section / year | Foundation (`academic_years`, `classes`, `sections`) | Current active & permitted historical enrollments only |
| Student profile | `student-profile` (`student_profiles`, `004` + `011`) | Approved self-fields only; guardian/emergency/address/bloodGroup excluded |
| Enrollment | `student_enrollments` (`004`) | Own active and historical enrollments |
| Curriculum | `teaching-studio` (`curriculum_*`, `learning_objectives`) | Only curriculum attached to accessible subjects/lessons |
| Published lessons | `teaching-studio` (`lessons`, `lesson_versions`, `lesson_stages`, `lesson_blocks`, `presentations`) | Published (`version_status = 'PUBLISHED'`) only, sanitized server-side |
| Lesson progress | `student-learning` (`student_lesson_progress`, `student_lesson_progress_events` — *Proposed `011`*) | Own progress per immutable published version |
| Assessment attempts & results | `assessments` (`assessment_*`, `008`) | Own attempts; scores/answers only when `is_released = 1` |
| Live classroom | `live-classroom` (`classroom_*`, `007`) | Own active-section sessions & own participation |
| Timetable & calendar | `teacher-timetable` (`timetable_*`, `calendar_events`, `005`) | Active enrolled section only; `SCHOOL_WIDE`/`CLASS`/`SECTION` events only |
| Notifications & announcements | `notifications` (`003`) | Own `recipient_user_id`; `SCHOOL_WIDE` + active-section `SECTION` announcements |
| Preferences | `user_preferences` (`010`) | Own allowlisted UI/accessibility/dashboard keys |

---

## 2. Entity-Relationship Diagram (Student Scope)

```mermaid
erDiagram
    schools ||--o{ users : "has"
    schools ||--o{ academic_years : "defines"
    schools ||--o{ classes : "defines"
    academic_years ||--o{ sections : "scopes"
    classes ||--o{ sections : "contains"
    users ||--o| student_profiles : "has profile"
    users ||--o{ student_enrollments : "enrolled via"
    sections ||--o{ student_enrollments : "rosters"
    academic_years ||--o{ student_enrollments : "year"
    subjects ||--o{ lessons : "categorizes"
    classes ||--o{ lessons : "targets"
    lessons ||--o{ lesson_versions : "versions"
    lesson_versions ||--o{ lesson_stages : "contains"
    lesson_stages ||--o{ lesson_blocks : "contains"
    users ||--o{ student_lesson_progress : "tracks"
    lesson_versions ||--o{ student_lesson_progress : "pinned version"
    student_lesson_progress ||--o{ student_lesson_progress_events : "audits"
    users ||--o{ assessment_attempts : "takes"
    assessment_attempts ||--o| assessment_results : "produces"
    users ||--o{ notifications : "receives"
    users ||--o{ user_preferences : "configures"
```

---

## 3. Existing Schema Verified (`001`–`010`)

- **`student_profiles` (`004`):** `(id, school_id, user_id, admission_number, gender, date_of_birth, blood_group, guardian_name, guardian_relationship, guardian_phone, guardian_email, emergency_contact, address, created_at, updated_at)`. Unique `(school_id, user_id)` and `(school_id, admission_number)`.
- **`student_enrollments` (`004`):** `(id, school_id, student_id, section_id, academic_year_id, roll_number, status ENUM('ACTIVE','TRANSFERRED','GRADUATED','WITHDRAWN','INACTIVE'), enrolled_at)`. Unique `uq_student_enrollment_year (school_id, student_id, academic_year_id)`.
- **`lessons` & `lesson_versions` (`006`):** `lessons.current_published_version_id` points to immutable `lesson_versions` (`version_status = 'PUBLISHED'`). `lesson_stages` and `lesson_blocks` cascade from `lesson_versions`; `lesson_blocks.visibility` is `ENUM('ALL','TEACHER','STUDENT')`. `presentation_slides` has `speaker_notes` and `is_hidden`.
- **`timetable_entries`, `timetable_exceptions`, `calendar_events` (`005`):** Section-scoped weekly slots, date exceptions, and calendar events (`scope ENUM('SCHOOL_WIDE','CLASS','SECTION','TEACHER')`).
- **`assessment_assignments`, `assessment_assignment_students`, `assessment_attempts`, `assessment_results` (`008`):** Eligibility snapshot, attempt attempts, and `is_released` / `result_status` gate.
- **`notifications`, `announcements`, `announcement_acknowledgments` (`003`):** Recipient-scoped alerts and `audience_scope ENUM('SCHOOL_WIDE','TEACHERS','SECTION')` announcements.
- **`user_preferences` (`010`):** Generic key-value JSON preferences per `(school_id, user_id, preference_key)`.

---

## 4. Applied Schema Migration (`011_student_experience.sql`) — *APPLIED & VERIFIED*

### 4.1 `student_lesson_progress` *(APPLIED)*
- **Columns:** `id`, `school_id`, `student_id`, `lesson_id`, `lesson_version_id`, `last_stage_id` (nullable), `last_block_id` (nullable), `progress_state ENUM('NOT_STARTED','IN_PROGRESS','COMPLETED')`, `completed_stage_ids_json JSON`, `last_position_json JSON`, `started_at DATETIME(3)`, `last_activity_at DATETIME(3)`, `completed_at DATETIME(3)`, `version INT UNSIGNED DEFAULT 1`, `created_at`, `updated_at`.
- **Foreign Keys:**
  - `fk_slp_school (school_id) -> schools(id)`
  - `fk_slp_student (school_id, student_id) -> users(school_id, id) ON DELETE CASCADE`
  - `fk_slp_lv (school_id, lesson_id, lesson_version_id) -> lesson_versions(school_id, lesson_id, id)`
  - `fk_slp_stage (school_id, last_stage_id) -> lesson_stages(school_id, id)`
  - `fk_slp_block (school_id, last_block_id) -> lesson_blocks(school_id, id)`
- **Unique & Indexes:**
  - `uq_slp_school_id (school_id, id)`
  - `uq_slp_student_version (school_id, student_id, lesson_version_id)`
  - `idx_slp_resume (school_id, student_id, last_activity_at)`
  - `idx_slp_state (school_id, student_id, progress_state)`

### 4.2 `student_lesson_progress_events` *(APPLIED)*
- **Columns:** `id`, `school_id`, `student_id`, `progress_id`, `lesson_id`, `lesson_version_id`, `client_event_id VARCHAR(120)`, `request_hash CHAR(64)`, `event_type ENUM('STARTED','PROGRESS','STAGE_COMPLETED','COMPLETED')`, `stage_id`, `block_id`, `position_json JSON`, `occurred_at DATETIME(3)`.
- **Foreign Keys & Constraints:**
  - `fk_slpe_school`, `fk_slpe_student`, `fk_slpe_progress (school_id, progress_id) -> student_lesson_progress(school_id, id) ON DELETE CASCADE`
  - `uq_slpe_idempotency UNIQUE (school_id, student_id, client_event_id)`
  - `idx_slpe_progress (school_id, progress_id, occurred_at)`

### 4.3 `student_profiles` Extension & `student_profile_audit` *(APPLIED)*
- `ALTER TABLE student_profiles`: add `preferred_name VARCHAR(150) NULL`, `bio VARCHAR(500) NULL`, `profile_media_asset_id BIGINT UNSIGNED NULL`, `version INT UNSIGNED NOT NULL DEFAULT 1`, and `CONSTRAINT fk_sp_avatar FOREIGN KEY (school_id, profile_media_asset_id) REFERENCES media_assets(school_id, id)`.
- `CREATE TABLE student_profile_audit`: mirrors `teacher_profile_audit` (`id`, `school_id`, `user_id`, `actor_user_id`, `action`, `entity_type`, `entity_id`, `change_metadata`, `occurred_at`) with `ON DELETE CASCADE` on user FKs.
- **Rollback Strategy:** Documented manual rollback SQL comments inside `011_student_experience.sql` (drop `student_profile_audit`, drop `fk_sp_avatar` and added columns on `student_profiles`, drop `student_lesson_progress_events`, drop `student_lesson_progress`).

---

## 5. Role-Based Access Control, Tenant & IDOR Isolation

1. **Authentication & Tenant Context:** `authenticate` verifies active user/school, `role`, `token_version`, and `auth_sessions`; `tenantContext` rejects client `schoolId` (`403 CLIENT_TENANT_OVERRIDE`).
2. **Role Separation:** `authorizeRole(USER_ROLES.STUDENT)` blocks `TEACHER`, `SCHOOL_ADMIN`, and `CONTENT_ADMIN` from student routes (`403 ROLE_ACCESS_DENIED`).
3. **Enrollment Scoping:**
   - Current access requires `se.status = 'ACTIVE'` AND `ay.is_current = 1`.
   - Revision access allows `se.status IN ('ACTIVE', 'GRADUATED', 'TRANSFERRED')` in non-current academic years (`WITHDRAWN` / `INACTIVE` denied).
   - `student_learning_access_grants` (teacher-unlocked future lessons) is NOT included in MVP (`SE-DEC-04`).
4. **Published Lesson Sanitization:** `lesson-sanitizer.js` removes `TEACHER` blocks, `teacherNotes`, `activity.correctAnswerOrRules`, `speakerNotes`, and hidden presentation slides; never falls back to drafts.
5. **Assessment & Progress Privacy:** `student-progress` filters strictly on `ares.is_released = 1 AND ares.result_status = 'RELEASED'`. Official attendance remains `UNAVAILABLE` (`DOQ-012`).
6. **Student Profile Privacy:** Default `GET /student/profile` omits `guardian_*`, `emergency_contact`, `address`, and `blood_group`.
7. **Cross-Tenant & Cross-Student IDOR:** Every query constrains `WHERE school_id = ?` and derives `student_id = req.user.userId`. Cross-tenant IDs always return `404`.
