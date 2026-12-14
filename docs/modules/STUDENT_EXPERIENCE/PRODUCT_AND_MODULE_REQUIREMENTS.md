# Student Experience — Product & Module Requirements

> **Source Alignment:** Derived from `School_e_platform` (`origin/docs/student-experience-2026-12-14` & `origin/feature/student-portal-phase-1`) and verified against `Intelligent_school_learning_platform_backend` schema and existing modules.  
> **Core Principle:** *"Measure evidence of learning and concept understanding, not only whether a student opened a page."*

---

## 1. Global Non-Functional & UX Requirements

Across every Student Dashboard module:
1. **Standard Envelope:** All API responses return `{ success, data, meta: { requestId }, error }`.
2. **Timezone Consistency:** All school-local dates (`YYYY-MM-DD`) and schedule boundaries are computed in the school's authoritative IANA `schools.timezone` (default `Asia/Kolkata`), while stored timestamps serialize as UTC ISO-8601.
3. **No Fabricated Metrics:** Missing or unavailable data (e.g., official attendance under `DOQ-012`) must return explicit `UNAVAILABLE` / `NOT_ASSESSED` / `INSUFFICIENT_DATA` states — never `0` or mock numbers.
4. **Frontend States Expected:** Every module must support:
   - **Loading state:** Initial skeleton/spinner without flashing stale cross-user data.
   - **Empty state:** Clear contextual guidance (e.g., no active enrollment, no classes scheduled today, no unread notifications).
   - **Error & retry state:** Explicit `error.code` and retry trigger without breaking unaffected dashboard panels.
   - **Permission / Unavailable state:** Clear handling for `401` (re-login), `403` (role mismatch / enrollment required / results unreleased), and `404` (resource not found or cross-tenant).

---

## 2. Module-by-Module Requirements

### Module 1 — Student Authentication & Identity (`SE-01`)

- **Purpose:** Authenticate students through the single platform sign-in flow and resolve verified identity, school tenancy, and active/historical enrollment scope.
- **User Journey:** Student signs in at `/login` with `schoolCode`, `email`, and `password` → frontend verifies session via `GET /api/v1/auth/me` → navigates to `/student/dashboard` → frontend fetches `GET /api/v1/student/enrollment`.
- **Required Features & Data:**
  - `POST /api/v1/auth/login` issues HS256 JWT (`userId`, `schoolId`, `role: 'STUDENT'`, `tokenVersion`, `sessionJti`) and records `auth_sessions`.
  - `GET /api/v1/auth/me` returns verified `user` (`userId`, `schoolId`, `role`, `teacherId: null`, `sessionJti`) and `tenant` (`schoolId`).
  - `GET /api/v1/student/enrollment` returns student identity, school metadata & timezone, `activeEnrollment` (`enrollmentId`, `academicYearId`, `academicYearName`, `classId`, `className`, `sectionId`, `sectionName`, `rollNumber`, `status`), `previousEnrollments[]`, and `accessStatus` (`ACTIVE_ENROLLMENT` | `NO_ACTIVE_ENROLLMENT`).
- **Business Rules & Permissions:**
  - Inactive student accounts (`users.is_active = 0`) or inactive schools (`schools.is_active = 0`) are rejected (`401`).
  - Teachers/Admins cannot call `/api/v1/student/*` (`403 ROLE_ACCESS_DENIED`); Students cannot call `/api/v1/teacher/*` (`403 ROLE_ACCESS_DENIED`).
  - `studentId` and `schoolId` are never accepted from client payloads.
- **Empty / Error States:** If a student has no `ACTIVE` enrollment in a current `academic_year`, `/enrollment` returns `200` with `activeEnrollment: null` and `accessStatus: "NO_ACTIVE_ENROLLMENT"`.
- **Acceptance Criteria:** Student login succeeds; `auth/me` validates role; revoked/disabled accounts fail with `401`; cross-role requests return `403`.

---

### Module 2 — Student Profile (`SE-11` Part 1)

- **Purpose:** Allow students to view their institutional academic identity and safely edit approved personal profile fields without exposing restricted guardian/medical/address records or altering school-managed data.
- **User Journey:** Student opens `/student/profile` → views name, email, admission number, roll number, class/section/academic year, and optional avatar/bio → edits `preferredName`, `bio`, or uploads a new avatar.
- **Required Data & Business Rules:**
  - **Read-only school-managed fields:** `name`, `email`, `role`, `admissionNumber`, `rollNumber`, `className`, `sectionName`, `academicYearName`, `enrollmentStatus`, `schoolName`, `schoolTimezone`.
  - **Excluded sensitive fields (never returned by default):** `guardian_name`, `guardian_relationship`, `guardian_phone`, `guardian_email`, `emergency_contact`, `address`, `blood_group`.
  - **Student-editable allowlist:** `preferredName` (max 150 chars, HTML-stripped), `bio` (max 500 chars, HTML-stripped), and `profileAvatar` (`AVATAR` image upload via `mediaService`, max 5 MB, JPEG/PNG/WebP).
  - Optimistic concurrency via `expectedVersion` (`409 PROFILE_VERSION_CONFLICT`).
- **Acceptance Criteria:** Restricted fields are absent from `GET /student/profile`; attempts to PATCH `admissionNumber`, `rollNumber`, `sectionId`, `role`, or `schoolId` fail with `400 VALIDATION_ERROR` or `403 CLIENT_TENANT_OVERRIDE`.

---

### Module 3 — Student Dashboard Overview (`SE-02`)

- **Purpose:** Provide an operational learning cockpit summarizing what the student needs to do today and next, grounded strictly in real database records.
- **User Journey:** Student lands on `/student/dashboard` → sees active class/section header, today's schedule, continue-learning card, upcoming assessments, live sessions, unread notifications, and released progress summary.
- **Required Data:**
  - `student` & `schoolTimezone` & `activeEnrollment` (or `null` + `accessStatus: "NO_ACTIVE_ENROLLMENT"`).
  - `todayClasses[]` (active timetable slots for school-local date).
  - `upcomingClasses[]` (next scheduled slots over configurable window).
  - `continueLearning` (most recently active published lesson from `student_lesson_progress`, or `null`).
  - `upcomingAssessments[]` (eligible `SCHEDULED`/`ACTIVE` assignments sorted by `availableUntil`).
  - `liveSessions[]` (eligible `WAITING`/`LIVE`/`CREATED` classroom sessions for active section).
  - `recentNotifications[]` + `unreadNotificationsCount`.
  - `progressSummary` (released assessment average, completed/in-progress lesson counts, `officialAttendance: { status: "UNAVAILABLE", reason: "OFFICIAL_ATTENDANCE_OUT_OF_SCOPE" }`).
  - `sources` map (`timetable`, `learning`, `assessments`, `liveClassroom`, `notifications`, `progress`) reporting `AVAILABLE`, `PARTIAL`, or `UNAVAILABLE`.
- **Business Rules:** Adapter failures are isolated via `Promise.allSettled`; one unavailable adapter marks only that source `UNAVAILABLE` without failing the dashboard or fabricating zeros.
- **Empty / Error States:** Student with `NO_ACTIVE_ENROLLMENT` receives a valid `200` payload with empty arrays for section-scoped panels and explicit `accessStatus`.
- **Acceptance Criteria:** Zero fabricated data; real DB records only; section isolation enforced; resilient to partial source failure.

---

### Module 4 — My Learning & Lesson Player (`SE-03`, `SE-04`)

- **Purpose:** Enable students to discover enrolled subjects, topics, and published lessons, view sanitized lesson content, and persist idempotent version-aware learning progress and resume state.
- **User Journey:** Student opens `/student/learning` → browses enrolled subjects and topics → opens a published lesson at `/student/lessons/:lessonId` → navigates stages/blocks/slides → progress and resume position persist automatically → clicks "Continue Learning" from dashboard or `/student/learning`.
- **Required Features & Business Rules:**
  - **Scope enforcement (`SE-DEC-04` / `SE-DEC-05`):**
    - `CURRENT`: `lessons` with `status = 'ACTIVE'`, `current_published_version_id IS NOT NULL`, matching student's active enrollment `(class_id, academic_year_id)`.
    - `REVISION`: published active lessons matching the student's historical `GRADUATED` / `TRANSFERRED` / past-year `ACTIVE` enrollments (`WITHDRAWN` / `INACTIVE` excluded).
    - `UNLOCKED`: returns empty (`[]`) in MVP (`SE-DEC-04` — future unlock grants not enabled).
  - **Published-only & Server-Side Sanitization (`lesson-sanitizer.js`):**
    - Always load `current_published_version_id` (`version_status = 'PUBLISHED'`); **never** fall back to `current_draft_version_id`.
    - Strip all `lesson_blocks` with `visibility = 'TEACHER'`.
    - Strip `contentData.teacherNotes`, `contentData.activity.correctAnswerOrRules`, and internal evaluation keys.
    - Strip `presentation_slides` with `is_hidden = true` and strip `speakerNotes` from all visible slides.
    - Generate short-lived signed download URLs (`mediaService.createSignedDownloadUrl`) for ready/clean `mediaRefs` and slide element media assets.
  - **Progress & Completion Semantics (`SE-DEC-02`, `SE-DEC-03`):**
    - Tracked per `(school_id, student_id, lesson_version_id)`.
    - Valid `eventType`: `STARTED`, `PROGRESS`, `STAGE_COMPLETED`, `COMPLETED`.
    - `publishedVersionId`, `stageId`, and `blockId` are validated against the authorized published version tree.
    - `clientEventId` provides idempotency (`uq_slpe_idempotency`). Same `clientEventId` + identical payload returns the existing state without duplication; same `clientEventId` + different payload returns `409 IDEMPOTENCY_CONFLICT`.
    - Server computes `completionPercentage` from validated `completedStageIds.length / totalStages * 100` (never trusts client percentages or timestamps).
- **Acceptance Criteria:** Draft lessons return `404`; out-of-scope class/year lessons return `403`/`404`; teacher blocks, speaker notes, hidden slides, and answer keys never appear in student payloads; progress saves are idempotent.

---

### Module 5 — Assessments (`SE-05`)

- **Purpose:** Allow students to discover assigned assessments, start/resume timed attempts, autosave responses, submit attempts, and view released results and feedback.
- **Existing Implementation:** Fully implemented in `src/modules/assessments/*`:
  - `GET /api/v1/student/assessments`
  - `GET /api/v1/student/assessments/:assignmentId`
  - `POST /api/v1/student/assessments/:assignmentId/attempts`
  - `GET /api/v1/student/attempts/:attemptId/resume`
  - `PUT /api/v1/student/attempts/:attemptId/responses`
  - `POST /api/v1/student/attempts/:attemptId/submit`
  - `GET /api/v1/student/attempts/:attemptId/summary`
- **Business Rules:** Server-enforced eligibility (`assessment_assignment_students.eligibility_status = 'ELIGIBLE'`), time windows (`available_from`..`available_until`), `attempt_limit`, `deadline_at`, transactional auto-grading, idempotent submit, and `403 RESULTS_NOT_RELEASED` before release.
- **Acceptance Criteria:** All 7 endpoints verified with positive, negative-window, cross-student IDOR, duplicate-submission, and unreleased-result tests.

---

### Module 6 — Timetable (`SE-06`)

- **Purpose:** Provide students with a read-only view of their enrolled section's daily, weekly, and monthly class timetable, including exceptions, school/class/section holidays, and overlays for scheduled lessons and live sessions.
- **Required Data & Business Rules:**
  - Strictly scoped to the student's active enrollment `(section_id, class_id, academic_year_id)`.
  - Applies `timetable_exceptions` (`CANCELLED`, `RESCHEDULED`, `SUBSTITUTED`, `ROOM_CHANGED`) and `calendar_events` (`HOLIDAY`, `CLOSURE`, `EXAM`, `EVENT`) in `schools.timezone`.
  - Only `calendar_events` with `is_published = 1` and `scope = 'SCHOOL_WIDE'`, `scope = 'CLASS' AND class_id = active.classId`, or `scope = 'SECTION' AND section_id = active.sectionId` are visible. `TEACHER`-scoped calendar events are **never** exposed.
  - Exposes safe teacher display name (`teacherName`), subject, room, time window, and safe lesson/live-session reference IDs.
  - Client cannot pass an arbitrary `sectionId` to view another section's timetable (rejected by strict Zod schema or scoped exclusively to active enrollment).
- **Empty / Error States:** Student without active enrollment receives `200` with empty `occurrences` / `days` and `accessStatus: "NO_ACTIVE_ENROLLMENT"`.
- **Acceptance Criteria:** Holidays override slots as `HOLIDAY_CLOSURE`; exceptions adjust times/rooms/substitute teacher names; other sections' schedules/events are inaccessible (`403`/`404`).

---

### Module 7 — Live Classes (`SE-07`)

- **Purpose:** Enable students to list, join, and participate in live classroom sessions belonging to their active enrolled section.
- **Existing Implementation:** `src/modules/live-classroom/*` (`/api/v1/student/live-classroom/*`, `/api/v1/live-classroom/sessions/:sessionId/*`, `/ws/live-classroom`).
- **Required Hardening:**
  - Restrict `/api/v1/student/live-classroom/*` routes strictly to `USER_ROLES.STUDENT` (`studentGuard`).
  - Verify `se.academic_year_id = cs.academic_year_id` alongside `se.status = 'ACTIVE'` in student session listing and joining.
- **Acceptance Criteria:** Eligible students join (or enter waiting room), sync presentation without teacher notes/hidden slides, submit activity responses/questions/chat; non-enrolled students get `403`; teachers cannot hit `/student/live-classroom/*` (`403`).

---

### Module 8 — My Progress (`SE-08`)

- **Purpose:** Present honest, evidence-backed learning progress and concept mastery to the authenticated student.
- **Required Data & Business Rules:**
  - **Released assessments only:** Queries `assessment_results` ONLY where `ares.is_released = 1 AND ares.result_status = 'RELEASED'` (unreleased `GRADED` or `WITHHELD` results are excluded from scores, averages, and topic mastery).
  - **Pending manual grading:** Assessments submitted with pending grading appear as status `PENDING_MANUAL_GRADING` / `NOT_RELEASED`, not scored `0`.
  - **Lesson engagement:** Derived from `student_lesson_progress` (`NOT_STARTED`, `IN_PROGRESS`, `COMPLETED`, `completedStagesCount`).
  - **Classroom participation:** Derived from `classroom_activity_responses` vs eligible `classroom_activity_instances` in sessions the student joined.
  - **Sufficiency & Metric Envelopes:** Reuse `buildMetricEnvelope` & `classifyStudentStatus` (`Demonstrated >= 75%`, `Developing 50–74.99%`, `Needs review < 50%`, `Not assessed` when `sampleSize === 0`). Never treat 0 evidence as 0% failure.
  - **Official attendance:** Explicitly `{ value: null, sufficiencyStatus: "UNAVAILABLE", sourceAvailability: "UNAVAILABLE", reason: "OFFICIAL_ATTENDANCE_OUT_OF_SCOPE", formulaKey: "OFFICIAL_ATTENDANCE_RATE" }`.
- **Acceptance Criteria:** Unreleased assessment scores never leak into overview, subject, or topic endpoints; student cannot query peer or another student's data.

---

### Module 9 — Notifications & Announcements (`SE-09`)

- **Purpose:** Deliver personal notifications and school/section announcements to the authenticated student.
- **Required Data & Business Rules:**
  - Notifications scoped strictly to `recipient_user_id = req.user.userId` and `school_id = req.context.schoolId`.
  - Announcements scoped to `is_published = 1`, non-expired, and `audience_scope = 'SCHOOL_WIDE' OR (audience_scope = 'SECTION' AND section_id = activeEnrollment.sectionId)`. `TEACHERS`-scoped announcements are **never** accessible to students (`404`).
  - Supports mark single notification read, mark all read, acknowledge announcement, and read/update notification preferences (enforcing mandatory `SYSTEM` category and `IN_APP` channel).
- **Acceptance Criteria:** Student A cannot read or mark Student B's notifications; `TEACHERS` or other-section announcements return `404`.

---

### Module 10 — Profile Settings & Preferences (`SE-11` Part 2)

- **Purpose:** Allow students to manage UI/accessibility/dashboard preferences and account security settings without invoking `/teacher/*` APIs.
- **Required Data & Business Rules:**
  - Allowlisted preference keys in `user_preferences`: `ui.theme`, `ui.language`, `ui.dateFormat`, `ui.timeFormat`, `ui.displayTimezone`, `accessibility.highContrast`, `accessibility.reducedMotion`, `student.dashboard.widgets`.
  - Account security endpoints (`security-summary`, `change-password`, `sessions`) delegate to `authService` (`changeUserPassword`, `getUserSessionsSummary`).
  - Changing password bumps `token_version` and revokes active `auth_sessions` in a transaction.
- **Acceptance Criteria:** Preferences persist cleanly per `(school_id, user_id)`; unknown preference keys rejected by strict Zod schema; teacher preferences remain completely unaffected.
