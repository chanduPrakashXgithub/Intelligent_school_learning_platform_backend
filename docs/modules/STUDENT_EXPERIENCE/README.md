# Student Experience — Backend Specification

> Status: Proposed backend workstream; student-specific APIs are not yet complete.
> Related frontend specification: School_e_platform/docs/implementation/student-interface/

## 1. Purpose

This workstream exposes the existing academic platform to the authenticated student persona. It does not replace or renumber teacher Modules 0–10.

The backend already has shared student authentication, enrollment/profile foundations, assessment attempt APIs and live-classroom participation APIs. Remaining work is to create secure student read models and student-scoped routes for learning content, lesson progress, timetable, progress, notifications, profile and approved communication.

## 2. Verified current state

- STUDENT is a valid user role.
- Shared login creates a JWT for a valid student user.
- Authentication revalidates user, school, role, token version and session.
- Tenant context derives schoolId from the verified JWT.
- student_profiles and student_enrollments exist from migration 004.
- Published lesson versions, lesson stages, content blocks and lesson schedules exist.
- Assessment assignment, student attempt, save, resume, submit and result-summary APIs exist.
- Student live-classroom listing, joining, participation, questions and chat are implemented.
- Notifications, announcements, communication, analytics, timetable and profile domains exist, but current HTTP route guards are mostly teacher-only.

### Existing student-capable APIs

| Capability | Existing route | Status |
|---|---|---|
| Assessment list | GET /api/v1/student/assessments | Implemented |
| Assignment detail | GET /api/v1/student/assessments/:assignmentId | Implemented |
| Start attempt | POST /api/v1/student/assessments/:assignmentId/attempts | Implemented |
| Resume attempt | GET /api/v1/student/attempts/:attemptId/resume | Implemented |
| Save response | PUT /api/v1/student/attempts/:attemptId/responses | Implemented |
| Submit attempt | POST /api/v1/student/attempts/:attemptId/submit | Implemented |
| Attempt summary | GET /api/v1/student/attempts/:attemptId/summary | Implemented; result release enforced |
| Student live sessions | GET /api/v1/student/live-classroom/sessions | Implemented |
| Join live session | POST /api/v1/student/live-classroom/sessions/:sessionId/join | Implemented |
| Live session summary | GET /api/v1/student/live-classroom/sessions/:sessionId/summary | Implemented |
| Classroom interactions | /api/v1/live-classroom/sessions routes | Student operations are role-guarded and session/enrollment-scoped |

Reuse and regression-test these routes; do not duplicate their business logic.

### Existing domain capabilities with student route gaps

- Teaching Studio stores immutable published lesson versions and student visibility metadata. A dedicated student delivery API is missing.
- Timetable stores assignments, sections, schedules, exceptions and school timezone. Dedicated student-scoped timetable routes are missing.
- Assessment and analytics services can calculate student evidence, but analytics routes are teacher-oriented. A self-only student progress API is missing.
- Notifications and announcements exist, but current routes are teacher/admin-specific.
- Communication tables include STUDENT participant role, but current HTTP routes are teacher-only. Guardian accounts are not supported.
- Profile and user preferences exist, but profile routes/services are teacher-specific.

## 3. Proposed module boundaries

Do not create one large student module that owns every domain's tables.

| Proposed module | Responsibility | Data ownership |
|---|---|---|
| student-dashboard | Compose dashboard read model | No new domain tables |
| student-learning | Authorized subject/topic/lesson catalogue and published lesson delivery | Read curriculum, enrollment, lesson and content domains |
| student-learning-progress | Persist lesson progress and resume state | New progress tables, if approved |
| student-timetable | Read schedules for authenticated student's active section | Read timetable domain |
| student-progress | Self-only progress and evidence projections | Read assessment/analytics domains |
| student-notifications | Student notification and announcement routes | Reuse notifications domain |
| student-profile | Safe self profile/preferences | Reuse users/student_profiles/user_preferences |
| student-communication | Student participant APIs | Reuse communication domain; policy approval required |

Each new module follows the existing vertical slice: routes, validator, controller, service and repository. Use adapters to call peer domain services. Do not directly mutate another module's owned tables.

## 4. Security invariants

1. Authentication and tenant context precede role authorization and validation.
2. Student routes use authorizeRole(USER_ROLES.STUDENT).
3. Derive studentId only from req.user.userId. Never accept it as actor identity from query, route params or body.
4. Derive schoolId only from req.context.schoolId. Reject client-supplied tenant identifiers.
5. Every repository query constrains school_id.
6. Every student resource query proves eligible enrollment or explicit access grant.
7. Use composite tenant foreign keys for new school-scoped tables.
8. Cross-tenant resources return 404 to prevent enumeration.
9. Within-school but out-of-scope resources follow the domain's 403/404 privacy policy.
10. Published lesson content is sanitized server-side. Remove TEACHER-only blocks, speaker notes, unpublished drafts, answer keys and teacher controls.
11. Assessment result release, attempt deadlines and eligibility remain server-authoritative.
12. Use parameterized SQL and strict Zod schemas.
13. Never trust client-supplied progress percentage, mastery, grade, eligibility, completion or timer values.
14. Rate-limit progress writes, assessment operations and communication as appropriate.
15. Exclude guardian/emergency details from the default student self-profile response.

## 5. Enrollment context

The authenticated student identity is a users record with role STUDENT. student_profiles contains school admission identity and demographic/contact fields. student_enrollments links a student to a section and academic year.

The enrollment context endpoint returns student identity, school/timezone, active enrollment (class, section, academic year), relevant previous enrollment summaries and access status.

It must not return a selectable list that permits a student to impersonate another student. If no active enrollment exists, return a valid no-active-enrollment state.

The existing unique constraint uq_student_enrollment_year (school_id, student_id, academic_year_id) permits only one enrollment per student per academic year. Preserve it unless a formally approved requirement supports multiple concurrent sections.

## 6. Proposed API specification

All paths below are proposed additions unless explicitly listed as existing above. Finalize Zod schemas and response models before implementation.

### 6.1 Dashboard and enrollment

GET /api/v1/student/enrollment

Returns the authenticated student's current and relevant historical enrollment context:
- student identity
- school identity and timezone
- activeEnrollment or null
- previousEnrollments
- accessStatus

GET /api/v1/student/dashboard

Returns a read-model projection:
- student identity and active enrollment summary
- today's scheduled lessons
- upcoming classes
- continue-learning item
- upcoming assessment assignments
- eligible live sessions
- recent notifications
- learning progress summary with source status

Use Promise.allSettled or equivalent adapter isolation. One optional source failure must not take down the dashboard. Each source declares AVAILABLE, PARTIAL or UNAVAILABLE. Do not fabricate zeros for unavailable data.

### 6.2 Learning catalogue and lesson delivery

GET /api/v1/student/learning/subjects

Returns distinct subjects associated with current enrollment and permitted revision scope.

GET /api/v1/student/learning/subjects/:subjectId/topics

Returns topics and learning objectives available through the student's permitted academic scope.

GET /api/v1/student/learning/lessons

Optional filters: subjectId, topicId, learningScope CURRENT | REVISION | UNLOCKED, status NOT_STARTED | IN_PROGRESS | COMPLETED, page and limit.

The repository derives eligible enrollments and explicit unlock grants on the server. A client query never grants access.

GET /api/v1/student/learning/lessons/:lessonId

Returns the authorized published lesson version only: version identity, title, description, duration, objectives, ordered stages, student-visible blocks, safe media references and progress state.

Server-side sanitizer strips blocks with visibility TEACHER, speaker notes, draft data, answer keys, teacher-only activity configuration and hidden slides. Validate nested content against an allowlist. Never return a teacher draft as fallback.

POST /api/v1/student/learning/lessons/:lessonId/progress

Proposed request: publishedVersionId, stageId, blockId, position, eventType STARTED | PROGRESS | STAGE_COMPLETED | COMPLETED, and clientEventId for idempotency.

Validate version, stage and block against the authorized published lesson and record server time. Do not accept authoritative completionPercentage or masteryScore or client timestamps.

GET /api/v1/student/learning/resume

Returns the most recently active eligible lesson and saved position.

### 6.3 Timetable

Proposed endpoints:
- GET /api/v1/student/timetable/day?date=YYYY-MM-DD
- GET /api/v1/student/timetable/week?date=YYYY-MM-DD
- GET /api/v1/student/timetable/month?year=YYYY&month=MM

Return only schedules for the student's eligible section and academic year. Use school timezone and existing exception/holiday precedence. Do not expose teacher private notes or unrelated section schedules.

### 6.4 Student progress

Proposed endpoints:
- GET /api/v1/student/progress/overview?from=&to=
- GET /api/v1/student/progress/subjects
- GET /api/v1/student/progress/topics/:topicId

Reuse assessment and analytics service methods where possible. Only the authenticated student may be queried. Filter assessment evidence by result release policy. Include formula/source/sufficiency metadata. Attendance remains UNAVAILABLE under current decision DOQ-012.

### 6.5 Notifications and announcements

Proposed endpoints:
- GET /api/v1/student/notifications
- GET /api/v1/student/notifications/unread-count
- GET /api/v1/student/notifications/:notificationId
- POST /api/v1/student/notifications/:notificationId/read
- POST /api/v1/student/notifications/read-all
- GET /api/v1/student/announcements
- GET /api/v1/student/announcements/:announcementId
- POST /api/v1/student/announcements/:announcementId/acknowledge

Reuse notifications services/repositories. Scope recipient records to req.user.userId. Announcement visibility evaluates school, class and section audience scope.

### 6.6 Student profile and preferences

Proposed endpoints:
- GET /api/v1/student/profile
- PATCH /api/v1/student/profile only for explicitly approved editable fields
- GET /api/v1/student/preferences
- PATCH /api/v1/student/preferences

Use student_profiles and user_preferences. Define a field allowlist. Admission number, roll number, class, section and academic year are school-managed. Exclude guardian phone/email, emergency contact, home address and blood group from the default student profile response.

### 6.7 Communication — policy gated

Proposed endpoints:
- GET /api/v1/student/conversations
- POST /api/v1/student/conversations
- GET /api/v1/student/conversations/:conversationId
- GET /api/v1/student/conversations/:conversationId/messages
- POST /api/v1/student/conversations/:conversationId/messages
- POST /api/v1/student/conversations/:conversationId/read
- POST /api/v1/student/messages/:messageId/report

Do not expose until the school approves student-to-teacher contact policy, safeguarding/moderation, reporting escalation, attachment controls and retention. No student-to-student direct messages in initial scope. No guardian account support.

## 7. Data model and migration requirements

### Existing tables to reuse

users, schools, academic_years, classes, sections, subjects, student_profiles, student_enrollments, teacher_assignments, teacher_subject_assignments, curriculum_units, curriculum_chapters, curriculum_topics, learning_objectives, lessons, lesson_versions, lesson_stages, lesson_blocks, lesson_schedules, assessment_assignments, assessment_assignment_students, assessment_attempts, assessment_responses, assessment_results, classroom_sessions, classroom_session_participants, notifications, announcements, communication_conversations, communication_participants and user_preferences.

### New tables likely required

#### student_lesson_progress

Proposed fields:
- id BIGINT UNSIGNED
- school_id
- student_id
- lesson_id
- lesson_version_id
- last_stage_id nullable
- last_block_id nullable
- progress_state NOT_STARTED | IN_PROGRESS | COMPLETED
- started_at, last_activity_at, completed_at
- created_at, updated_at
- optional optimistic version

Constraints:
- Composite FKs for student, lesson/version and stage/block relationships.
- Unique (school_id, student_id, lesson_version_id) if one progress row per student per immutable version is approved.
- Index (school_id, student_id, last_activity_at) for resume.
- Index (school_id, student_id, progress_state) for catalogue.

#### student_lesson_progress_events

Optional, recommended if audit/replay is required:
- id, school_id, student_id, progress_id
- client_event_id
- event_type
- validated event payload or minimal position snapshot
- occurred_at server timestamp

Unique idempotency key scoped to (school_id, student_id, client_event_id).

#### student_learning_access_grants

Required only if teacher-unlocked future learning is approved:
- id, school_id, student_id or enrollment_id
- typed target reference
- granted by authorized teacher/admin
- starts_at, expires_at, revoked_at
- audit metadata

Use typed target tables or enforce target references in service transactions. Avoid an unvalidated polymorphic foreign key.

Do not create a new migration until progress and access-grant requirements are confirmed. Use the next sequential migration number from the actual migration ledger, not older draft references.

## 8. Service integration

- Student dashboard calls learning, assessment, classroom, timetable, notification and progress read adapters.
- Student learning reads published versions through a Teaching Studio service interface or documented read-only query.
- Student assessment routes remain owned by Assessment Management.
- Student live-classroom routes remain owned by Live Classroom.
- Student notifications routes call Notification service.
- Student communication routes call Communication service.
- Student profile routes use existing profile governance patterns but not teacher-only field allowlists.
- Student progress reads released assessment results and concept evidence from Analytics/Assessment services.

## 9. Response conventions

Continue the envelope { success, data, meta: { requestId }, error }.
- Serialize BIGINT identifiers as strings.
- Use ISO-8601 timestamps and dates according to existing conventions.
- Include pagination metadata for lists.
- Include sourceStatus for aggregated read models.
- Use machine-readable errors such as ENROLLMENT_REQUIRED, LESSON_ACCESS_DENIED, LESSON_NOT_PUBLISHED, RESULTS_NOT_RELEASED, ATTEMPT_NOT_ELIGIBLE and STUDENT_SCOPE_DENIED.
- Never return raw SQL errors, stacks or internal filesystem paths.

## 10. Open decisions

| ID | Decision | Recommendation |
|---|---|---|
| SE-DEC-01 | Multiple active section enrollments per academic year? | Preserve current unique constraint until confirmed. |
| SE-DEC-02 | What counts as lesson completion? | Define stage/block rules and required knowledge checks first. |
| SE-DEC-03 | Progress per published version or logical lesson? | Per immutable published version. |
| SE-DEC-04 | How is future learning unlocked? | Explicit audited teacher/admin grant; disable in MVP until approved. |
| SE-DEC-05 | Which curriculum levels are student-visible? | Only levels attached to published/authorized content. |
| SE-DEC-06 | Which profile fields can students edit? | Minimal allowlist; school-managed fields read-only. |
| SE-DEC-07 | Who can students message? | Authorized staff only after safeguarding approval. |
| SE-DEC-08 | Is announcement acknowledgment required? | Reuse existing requirement and enforce audience scope. |
| SE-DEC-09 | Official attendance display? | Keep unavailable until a separate Attendance owner/module exists. |
| SE-DEC-10 | AI-generated explanations in first release? | No; use authored content and approved variants. |

## 11. Security acceptance checklist

- Student A cannot read Student B profile, progress, lesson state, notifications, attempts or messages.
- School A cannot enumerate School B resources.
- A student cannot submit a different studentId to impersonate another account.
- Student cannot open unpublished or teacher-only lessons.
- Student cannot read speaker notes, teacher-only blocks, answer keys or unpublished results.
- Student cannot join a classroom without eligible enrollment.
- Student cannot access another section's timetable.
- Student cannot alter assessment eligibility, timer, score or result release.
- Student cannot mark a lesson complete by sending a fabricated percentage.
- Notification read operations are scoped to recipient.
- Profile response excludes restricted guardian/emergency details.
- Every endpoint validates strict input and constrains school_id.

## 12. Backend Definition of Done

- Every new route has strict Zod validation and STUDENT authorization.
- Student identity is derived from authenticated context.
- Queries are tenant- and enrollment/access-scoped.
- Existing assessment and classroom APIs are reused and regression-tested.
- Published lesson delivery sanitizes teacher-only content server-side.
- Lesson progress is idempotent, version-aware and server-timestamped.
- Dashboard source failures are explicit.
- No attendance or mastery value is fabricated.
- Unit, integration, negative authorization and tenant-isolation tests pass.
- Existing teacher APIs and baseline tests remain green.
- Documentation and backend progress ledger are synchronized after implementation.
