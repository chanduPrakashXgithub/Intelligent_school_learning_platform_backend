# Student Experience — Database, Privacy and Security Design

> Status: Proposed. Existing schema must be reused where possible; new migrations require approved decisions.

## 1. Data ownership

| Data | Authoritative owner | Student access |
|---|---|---|
| User identity and role | Shared Auth/Foundation | Own identity only |
| School and timezone | School/Foundation | Own school display data |
| Class/section/academic year | Academic Foundation | Current and permitted historical enrollment only |
| Student profile | Student profile data in migration 004 | Approved self-profile fields only |
| Enrollment | Student enrollment data in migration 004 | Own enrollment summary |
| Curriculum | Curriculum/Teaching Studio | Only curriculum attached to accessible learning |
| Published lesson versions | Teaching Studio | Published, authorized, student-sanitized content |
| Lesson progress | Proposed Student Learning Progress | Own progress only |
| Assessment attempts/results | Assessment Management | Own attempts; released results only |
| Classroom participation | Live Classroom | Own eligible sessions and own participation |
| Timetable | Timetable domain | Enrolled section only |
| Notifications | Notifications domain | Own recipient records |
| Messages | Communication domain | Active participant conversations only, if approved |
| Preferences | Shared user preferences | Own approved keys |

## 2. Existing schema

Migration 004 creates:
- student_profiles: one profile per school/user; admission number unique within school.
- student_enrollments: links student to section and academic year; status values ACTIVE, TRANSFERRED, GRADUATED, WITHDRAWN and INACTIVE.
- teacher_subject_assignments.

Migrations 003 and 005–010 add curriculum, media, timetable, lesson, classroom, assessment, analytics, notification and communication structures.

Do not recreate existing tables or assume old planning documents describe the current schema. Inspect actual migration DDL before designing a new migration.

## 3. Proposed student lesson progress schema

A new student_lesson_progress table is likely required if lesson progress/resume is to persist.

Proposed columns:
- id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY
- school_id BIGINT UNSIGNED NOT NULL
- student_id BIGINT UNSIGNED NOT NULL
- lesson_id BIGINT UNSIGNED NOT NULL
- lesson_version_id BIGINT UNSIGNED NOT NULL
- last_stage_id BIGINT UNSIGNED NULL
- last_block_id BIGINT UNSIGNED NULL
- progress_state ENUM('NOT_STARTED','IN_PROGRESS','COMPLETED')
- started_at DATETIME(3) NULL
- last_activity_at DATETIME(3) NULL
- completed_at DATETIME(3) NULL
- version INT UNSIGNED NOT NULL DEFAULT 1
- created_at and updated_at

Constraints and indexes:
- Composite school/student foreign key to users.
- Composite school/lesson/version foreign key to lesson_versions.
- Composite school/stage/block foreign keys where supported by the existing unique keys.
- Unique (school_id, student_id, lesson_version_id), if one record per immutable published version is approved.
- Index (school_id, student_id, last_activity_at).
- Index (school_id, student_id, progress_state).

The service must verify the lesson version is PUBLISHED and accessible before writing progress. A new published version receives a distinct progress record; do not silently merge version progress.

### Optional progress events

If audit/replay is required, add student_lesson_progress_events with:
- school_id, student_id, progress_id
- client_event_id
- event_type
- minimal validated event data
- occurred_at server timestamp

Unique idempotency key scoped to (school_id, student_id, client_event_id).

## 4. Proposed learning access grants

Teacher-unlocked future learning requires an explicit grant model. If approved, store:
- school_id
- student_id or enrollment_id
- typed target reference
- granted_by user ID
- starts_at, expires_at, revoked_at
- created_at and audit metadata

Avoid an unvalidated polymorphic target foreign key. Use typed target tables or service-level transactional validation. Grant and revoke actions must require teacher/admin authorization and be audited.

Do not build this for the student MVP unless the product owner confirms it is required.

## 5. Enrollment rules

- Current learning is derived from an active enrollment in the current academic year.
- Revision is derived from valid historical enrollment records and accessible published content.
- Unlocked learning requires an explicit grant.
- A client-supplied section, class, school or student ID cannot expand access.
- No active enrollment produces a clear restricted/no-enrollment state.
- Withdrawn or inactive enrollment does not provide current-section access.
- Preserve uq_student_enrollment_year until multi-section enrollment rules are approved.

## 6. Published lesson privacy

The student lesson delivery service must:
- Load the immutable published version.
- Confirm current/revision/unlocked access.
- Return only student-safe blocks.
- Strip visibility=TEACHER blocks.
- Strip speaker_notes and hidden slides.
- Strip draft metadata, edit locks and teacher controls.
- Strip answer keys, scoring rubrics and internal evaluation configuration.
- Verify media asset visibility and provide safe signed access.
- Validate block types and nested payloads against an allowlist.
- Never fall back to the current draft if a published version is missing.

## 7. Assessment privacy

- Derive student identity from authenticated user.
- Check assignment eligibility and enrollment snapshot.
- Keep attempt deadline, attempt count and response acceptance server-authoritative.
- Never expose answer keys or teacher rubric guidance before permitted release.
- Return results only when assignment result release rules permit.
- Represent pending manual grading as pending, not zero.
- Ensure attempts and responses are scoped by school, assignment and student.

## 8. Student profile privacy

Default student profile response should contain only:
- user display name and email if approved
- admission number and roll number as read-only identifiers
- current class/section/academic year
- approved profile image if supported

Do not expose guardian phone/email, emergency contact, home address or blood group in the general student profile by default. If a school needs a specific field, require explicit product/privacy approval and role-based field policy.

Students cannot modify school-managed admission, roll, class, section or enrollment fields.

## 9. Multi-tenant and IDOR protection

Every student-owned query includes school_id and authenticated student identity. For related data, verify the entire relationship chain:
- student → enrollment → section → class/academic year
- student → assignment eligibility → assessment attempt → result
- student → classroom participant/enrollment → session
- student → notification recipient
- student → conversation participant

Cross-tenant resource IDs return 404. Same-school but unauthorized resources follow the established domain privacy policy. Never rely on obscurity of BIGINT IDs.

## 10. Sensitive and unavailable data

- Official attendance remains unavailable under DOQ-012 until an attendance domain is commissioned.
- Guardian user accounts remain out of scope under DOQ-014.
- Do not derive attendance from timetable participation or live classroom events.
- Do not fabricate progress from page opens.
- Do not infer mastery from lesson completion alone.
- Do not expose analytics metrics without evidence, formula and sufficiency status.

## 11. Migration and security review gate

Before adding migrations:
1. Confirm lesson completion semantics.
2. Confirm per-version progress model.
3. Confirm idempotency/event retention needs.
4. Confirm future learning grant requirement.
5. Inspect existing migration checksums and next migration sequence.
6. Add composite foreign keys and tenant indexes.
7. Add deterministic seed data for multiple students and schools.
8. Add migration, rollback/recovery and tenant-isolation tests.
9. Review PII retention and deletion behaviour.

No schema migration should be created solely to mirror a frontend mockup.
