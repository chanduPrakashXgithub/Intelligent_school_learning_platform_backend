# Student Module — Authoritative Backend Completion Document

> **Authoritative Sign-Off Status:** `BACKEND COMPLETE — READY FOR FRONTEND` *(for all 12 core Student Dashboard capabilities M1–M10; M11 Communication remains policy-gated/deferred per `SE-DEC-07`)*  
> **Completed Date:** 2026-12-14  
> **Backend Repository:** `E:/School_Learning_platform/backend` (`https://github.com/chanduPrakashXgithub/Intelligent_school_learning_platform_backend`, branch `feature/student-experience-backend`)  
> **Aligned Frontend Sources:** `E:/School_Learning_platform` (`origin/docs/student-experience-2026-12-14` & `origin/feature/student-portal-phase-1`)  
> **Supporting Documents:**  
> [README.md](./README.md) · [BACKEND_COMPLETION_AUDIT.md](./BACKEND_COMPLETION_AUDIT.md) · [FRONTEND_BACKEND_MAPPING.md](./FRONTEND_BACKEND_MAPPING.md) · [API_SPECIFICATION.md](./API_SPECIFICATION.md) · [DATABASE_AND_SECURITY.md](./DATABASE_AND_SECURITY.md) · [PRODUCT_AND_MODULE_REQUIREMENTS.md](./PRODUCT_AND_MODULE_REQUIREMENTS.md) · [IMPLEMENTATION_INVENTORY.md](./IMPLEMENTATION_INVENTORY.md) · [IMPLEMENTATION_PLAN_AND_TESTING.md](./IMPLEMENTATION_PLAN_AND_TESTING.md) · [IMPLEMENTATION_PROGRESS.md](./IMPLEMENTATION_PROGRESS.md) · [BACKEND_MODULE_STRUCTURE.md](../../architecture/BACKEND_MODULE_STRUCTURE.md)

---

## 1. Executive Summary

The Student Module backend is **fully implemented, modularly separated from Teacher workflows, tested, and ready for Student Dashboard frontend integration**.

### What It Provides
- **Shared Identity & Server-Authoritative Student Context (`/api/v1/auth/*`, `/api/v1/student/enrollment`):** Single shared HS256 JWT authentication supporting `STUDENT` alongside `TEACHER`, `SCHOOL_ADMIN`, and `CONTENT_ADMIN`, plus active/revision enrollment resolution across `student_profiles` and `student_enrollments`.
- **Resilient Student Dashboard Aggregator (`GET /api/v1/student/dashboard`):** Parallel `Promise.allSettled` read model aggregating live database records for `enrolledSubjects`, `todayClasses`, `upcomingClasses`, `continueLearning`, `upcomingAssessments`, `liveSessions`, `recentNotifications`, `unreadNotificationsCount`, and `progressSummary` with explicit per-source availability flags (`AVAILABLE` / `PARTIAL` / `UNAVAILABLE`).
- **My Learning & Lesson Player (`GET /api/v1/student/learning/*`, `POST .../progress`):** Enrollment-scoped subject, chapter, topic, and published-only lesson browsing (`CURRENT` + `REVISION` scopes), fail-closed server-side sanitization (`lesson-sanitizer.js` stripping `TEACHER` blocks, `teacherNotes`, hidden presentation slides, `speakerNotes`, and `correctAnswerOrRules`), HMAC-signed private media download URLs, and idempotent lesson progress persistence.
- **Student Assessments (`7` endpoints under `/api/v1/student/assessments*` & `/attempts*`):** Eligibility enforcement, active delivery windows, autosaved responses, idempotent transactional submission, auto-evaluation, and strict release-gate protection (`403 RESULTS_NOT_RELEASED`).
- **Student Timetable (`/api/v1/student/timetable/*`):** Section-scoped daily, weekly, and monthly timetables, occurrence details, timetable exception precedence (`CANCELLED`, `RESCHEDULED`, `SUBSTITUTED`, `ROOM_CHANGED`), school/class/section calendar events (excluding `TEACHER`-only events), and lesson/live-session overlays in school-local timezone.
- **Live Classes (`/api/v1/student/live-classroom/*`, `/api/v1/live-classroom/*`, `WS /ws/live-classroom`):** Strict `STUDENT`-only route guards, active-year section enrollment verification, waiting room/admission handling, live slide snapshot, polls/Q&A/chat, and end-of-session summaries.
- **My Progress (`/api/v1/student/progress/*`):** Self-only analytics derived strictly from released assessment results (`is_released = 1`), published lesson completion records, and live-classroom activity participation, with official attendance explicitly flagged `UNAVAILABLE` (`OFFICIAL_ATTENDANCE_OUT_OF_SCOPE`).
- **Notifications & Announcements (`/api/v1/student/notifications*`, `/announcements*`, `/notification-preferences`, `WS /ws/notifications`):** Recipient-isolated inbox, unread counts, single/bulk mark-read, school-wide & active-section announcements with acknowledgment, and notification category preferences.
- **Safe Student Profile, Avatar, Preferences & Account Security (`/api/v1/student/profile*`, `/preferences`, `/account/*`):** Institutional fields remain read-only; private family/medical fields are excluded; only `preferredName`, `bio`, avatar uploads, UI/accessibility/dashboard preferences, and self-service password changes are permitted.
- **Clean Architecture Separation:** All Teacher code lives under `src/modules/teacher/`, all Student code lives under `src/modules/student/`, and common infrastructure and multi-role engines remain shared cleanly without duplication.

### Key Architectural Decisions
- **Modular Monolith Separation:** Extracted `student-assessment.routes.js` and `student-live-class.routes.js` into `src/modules/student/routes/` (delegating to shared `assessmentsController` and `liveClassroomController`) and separated `student-preferences.routes.js` from `student-profile.routes.js`. Zero routes are duplicated across `298` registered `/api/v1` endpoints.
- **Zero Mock Data:** Every number, list, metric, and state comes from live MySQL tables; unavailable capabilities (`officialAttendance`, `learningScope=UNLOCKED`) return explicit schema-level status indicators rather than fabricated defaults.

---

## 2. Final Feature Completion Matrix

| Module | Planned Functionality | Implemented Functionality | Key APIs | Verification Tests | Status |
|---|---|---|---|---|---|
| **M1: Auth & Student Context** | Shared login, JWT verify, `/auth/me`, active account/school guard, student profile & active/revision enrollments | Complete | `POST /auth/login`, `GET /auth/me`, `GET /student/enrollment` | `student-auth-profile-preferences.test.js`, `module-separation-and-routing.test.js` | `VERIFIED` |
| **M2: Student Profile** | Safe profile read, allowlisted edit (`preferredName`, `bio`), optimistic locking, avatar lifecycle, privacy governance | Complete | `GET/PATCH /student/profile`, `GET /student/profile/privacy-summary`, `POST/DELETE /student/profile/image*` | `student-auth-profile-preferences.test.js` | `VERIFIED` |
| **M3: Student Dashboard** | Live summary read model, enrolled subjects, classes, resume, assessments, live sessions, notifications, progress, `sources` | Complete | `GET /student/dashboard`, `GET /student/enrollment` | `student-timetable-notifications-dashboard.test.js` | `VERIFIED` |
| **M4: My Learning** | Subjects, chapters, topics, published-only lessons (`CURRENT`/`REVISION`), sanitization, signed media, progress & resume | Complete | `GET /student/learning/{subjects,subjects/:id/chapters,subjects/:id/topics,lessons,lessons/:id,resume}`, `POST .../progress` | `student-learning-progress.test.js` | `VERIFIED` |
| **M5: Assessments** | Eligible assignment list, detail, start/resume attempt, save responses, idempotent submit, released summary | Complete | `GET/POST/PUT /student/assessments*` & `/student/attempts*` (7 endpoints) | `assessments-analytics.test.js`, `student-assessments-classroom-idor.test.js` | `VERIFIED` |
| **M6: Timetable** | Daily/weekly/monthly schedules, occurrence & event detail, exceptions, holidays, timezone isolation | Complete | `GET /student/timetable/{day,week,month,occurrences/:id,events/:id}` | `student-timetable-notifications-dashboard.test.js` | `VERIFIED` |
| **M7: Live Classes** | Section-eligible live session discovery, join/waiting room, live snapshot, poll/Q&A/chat, summary, WS updates | Complete | `GET/POST /student/live-classroom/*`, `/live-classroom/sessions/:id/*`, `WS /ws/live-classroom` | `live-classroom.test.js`, `student-assessments-classroom-idor.test.js` | `VERIFIED` |
| **M8: My Progress** | Windowed overview, subject breakdown, topic mastery, released-only scores, lesson & classroom rates, unavailable attendance | Complete | `GET /student/progress/{overview,subjects,topics/:topicId}` | `student-learning-progress.test.js` | `VERIFIED` |
| **M9: Notifications & Announcements** | Recipient inbox, unread count, read/read-all, school/section announcements, acknowledge, preferences | Complete | `/student/notifications*`, `/student/announcements*`, `/student/notification-preferences`, `WS /ws/notifications` | `student-timetable-notifications-dashboard.test.js` | `VERIFIED` |
| **M10: Settings & Security** | UI/accessibility/dashboard preferences, security summary, password change, active sessions | Complete | `GET/PATCH /student/preferences`, `GET/POST /student/account/*` | `student-auth-profile-preferences.test.js`, `module-separation-and-routing.test.js` | `VERIFIED` |
| **M11: Communication *(P2 Policy-Gated)*** | Student-to-teacher messaging | Deferred | None mounted | N/A | `BLOCKED` |

---

## 3. Backend Architecture

### Middleware Pipeline & Layering
Every HTTP request flows through a uniform pipeline:
- **Global (`src/app.js`):** `requestIdMiddleware` → `helmet` → `cors` → `express.json({ limit: "1mb" })` → `express.urlencoded` → `/api/v1` router → 404 fallback → `errorHandler`.
- **Module Routing (`src/routes/v1/index.js`):**
  - `router.use("/teacher", teacherRouter)` and `router.use("/", teacherRootRouter)` (`src/modules/teacher/index.js`)
  - `router.use("/student", studentRouter)` (`src/modules/student/index.js`)
  - Shared routers: `/health`, `/auth`, `/classes`, `/teacher` (`mediaRoutes` signed storage stream), `/` (`liveClassroomRoutes`, `assessmentsRoutes`, `notificationsRoutes`).
- **Route Guard Chain (every Student endpoint):**
  1. `authenticate`: Verifies HS256 JWT (`JWT_SECRET`), checks active user (`u.is_active = 1`), active school (`s.is_active = 1`), matching `u.token_version`, and unrevoked `auth_sessions` row.
  2. `tenantContext`: Binds `req.context = { schoolId: req.user.schoolId }` and rejects client `schoolId` / `x-school-id` overrides (`403 CLIENT_TENANT_OVERRIDE`).
  3. `authorizeRole(USER_ROLES.STUDENT)`: Enforces `STUDENT` role (`403 ROLE_ACCESS_DENIED` otherwise).
  4. Rate limiting (where applicable: lesson progress writes, password changes, assessment responses/submissions, media requests).
  5. `validate(zodSchema)`: Strict Zod validation (`.strict()`) rejecting unknown body, param, or query keys (`400 VALIDATION_ERROR`).
  6. `Controller` → `Service` → `Repository` (parameterized `mysql2` queries scoped by `school_id = ?`).

```mermaid
flowchart LR
    Client["Student Web Client"] -->|HTTP + Bearer JWT| Express["Express 5 App (src/app.js)"]
    Client -->|WS Upgrade ?token=JWT| WS["WebSocket Gateway (/ws/live-classroom, /ws/notifications)"]
    Express --> V1["v1 Router (src/routes/v1/index.js)"]
    V1 -->|/student/*| SR["studentRouter (src/modules/student/index.js)"]
    SR --> AuthChain["authenticate -> tenantContext -> authorizeRole(STUDENT) -> validate(Zod)"]
    AuthChain --> StudentCtrl["Student Controllers"]
    StudentCtrl --> StudentSvc["Student Services & student-context"]
    StudentCtrl --> SharedEngines["Shared Domain Services (assessments, liveClassroom, notifications)"]
    StudentSvc --> Repos["Parameterized Repositories (mysql2 Pool / withTransaction)"]
    SharedEngines --> Repos
    Repos --> MySQL[("MySQL 8.4 DB")]
```

---

## 4. Final Database Structure

### Reused Platform Tables (`001`–`010`)
- **Identity & Academic Structure:** `schools`, `academic_years`, `classes`, `sections`, `subjects`, `users`, `auth_sessions`, `user_preferences`, `teacher_subject_assignments`.
- **Students & Enrollments (`004`):** `student_profiles` (`school_id`, `user_id`, `admission_number`, `guardian_*`, `emergency_*`, `address_line`, `blood_group`), `student_enrollments` (`school_id`, `student_id`, `academic_year_id`, `class_id`, `section_id`, `roll_number`, `status` [`ACTIVE`, `PROMOTED`, `TRANSFERRED`, `WITHDRAWN`, `COMPLETED`]).
- **Curriculum & Lessons (`003`, `006`):** `curriculum_units`, `curriculum_chapters`, `curriculum_topics`, `learning_objectives`, `lessons`, `lesson_versions`, `lesson_objectives`, `lesson_version_topics`, `lesson_stages`, `lesson_blocks`, `presentations`, `presentation_slides`, `slide_elements`, `lesson_block_media_refs`, `slide_element_media_refs`, `lesson_block_resource_refs`, `content_items`, `content_item_versions`, `media_assets`.
- **Timetable & Live Classroom (`005`, `007`):** `timetable_entries`, `timetable_exceptions`, `calendar_events`, `lesson_schedules`, `classroom_sessions`, `classroom_session_participants`, `classroom_session_state`, `classroom_activity_instances`, `classroom_activity_responses`, `classroom_questions`, `classroom_chat_messages`.
- **Assessments & Notifications (`003`, `008`):** `assessment_assignments`, `assessment_assignment_students`, `assessment_attempts`, `assessment_responses`, `assessment_grades`, `assessment_results`, `notifications`, `notification_deliveries`, `notification_preferences`, `announcements`, `announcement_acknowledgments`.

### Added Schema (`011_student_experience.sql`)
1. `student_lesson_progress`: `UNIQUE(school_id, student_id, lesson_version_id)`; tracks `progress_state` (`NOT_STARTED | IN_PROGRESS | COMPLETED`), `last_stage_id`, `last_block_id`, `last_position_json`, `completed_stage_ids_json`, `started_at`, `last_activity_at`, `completed_at`; foreign keys to `schools`, `users`, `lessons`, `lesson_versions`, `lesson_stages`, `lesson_blocks`.
2. `student_lesson_progress_events`: `UNIQUE(school_id, student_id, client_event_id)`; stores `request_hash`, `event_type`, `response_json` for atomic idempotency.
3. `student_profiles` extensions: `preferred_name VARCHAR(120) NULL`, `bio VARCHAR(300) NULL`, `profile_media_asset_id BIGINT UNSIGNED NULL`, `version INT UNSIGNED NOT NULL DEFAULT 1`. Note: composite FK `fk_student_profiles_media` omits `ON DELETE SET NULL` due to MySQL 8.4 rule on `NOT NULL school_id`; avatar deletion unlinks `profile_media_asset_id` first inside application code before deleting `media_assets`.
4. `student_profile_audit`: immutable audit log for student self-profile updates, avatar changes, preferences, and password changes.

```mermaid
erDiagram
    users ||--o| student_profiles : "has profile"
    users ||--o{ student_enrollments : "enrolled via"
    schools ||--o{ student_enrollments : "scopes"
    academic_years ||--o{ student_enrollments : "year"
    classes ||--o{ student_enrollments : "class"
    sections ||--o{ student_enrollments : "section"
    users ||--o{ student_lesson_progress : "tracks"
    lesson_versions ||--o{ student_lesson_progress : "version"
    student_lesson_progress ||--o{ student_lesson_progress_events : "records idempotently"
    users ||--o{ assessment_attempts : "attempts"
    assessment_attempts ||--o| assessment_results : "produces (gated by is_released)"
    users ||--o{ classroom_session_participants : "joins"
    users ||--o{ notifications : "receives"
    users ||--o{ announcement_acknowledgments : "acknowledges"
    users ||--o{ user_preferences : "stores"
```

---

## 5. Complete API Reference

**Base URL:** `/api/v1`  
**Standard Envelope:** `{ "success": true, "data": { ... }, "meta": { "requestId": "uuid" }, "error": null }`  
**Error Envelope:** `{ "success": false, "data": null, "meta": { "requestId": "uuid" }, "error": { "code": "...", "message": "...", "details": ... } }`  
*(Full per-field schemas live in [API_SPECIFICATION.md](./API_SPECIFICATION.md); summary below reflects exact implemented endpoints.)*

### 5.1 Shared Auth & Identity (Student Persona)
| Method | Endpoint | Auth / Role | Request | Response `data` |
|---|---|---|---|---|
| `POST` | `/api/v1/auth/login` | Public | `{ schoolCode, email, password }` | `{ accessToken, expiresIn, user: { id, schoolId, schoolCode, role: "STUDENT", name, email } }` |
| `GET` | `/api/v1/auth/me` | JWT (Any) | — | `{ user, school }` |
| `GET` | `/api/v1/student/enrollment` | `STUDENT` | — | `{ student, school, activeEnrollment, previousEnrollments, accessStatus }` |

### 5.2 Student Dashboard
| Method | Endpoint | Auth / Role | Query | Response `data` |
|---|---|---|---|---|
| `GET` | `/api/v1/student/dashboard` | `STUDENT` | `date?` (`YYYY-MM-DD`), `upcomingDays?` (`1..14`) | `{ student, schoolTimezone, date, accessStatus, activeEnrollment, enrolledSubjects, todayClasses, upcomingClasses, continueLearning, upcomingAssessments, liveSessions, recentNotifications, unreadNotificationsCount, progressSummary, sources, generatedAt }` |

### 5.3 My Learning & Lesson Progress
| Method | Endpoint | Auth / Role | Params / Query / Body | Response `data` |
|---|---|---|---|---|
| `GET` | `/api/v1/student/learning/subjects` | `STUDENT` | `?learningScope=CURRENT\|REVISION\|ALL` | `{ accessStatus, subjects[] }` |
| `GET` | `/api/v1/student/learning/subjects/:subjectId/chapters` | `STUDENT` | `:subjectId`, `?learningScope=...` | `{ accessStatus, subject, chapters[] }` |
| `GET` | `/api/v1/student/learning/subjects/:subjectId/topics` | `STUDENT` | `:subjectId`, `?learningScope=...` | `{ accessStatus, subject, chapters[], topics[] }` |
| `GET` | `/api/v1/student/learning/lessons` | `STUDENT` | `?subjectId&topicId&learningScope&status&search&page&limit` | `{ accessStatus, lessons[], pagination }` |
| `GET` | `/api/v1/student/learning/lessons/:lessonId` | `STUDENT` | `:lessonId` | `{ lesson, objectives[], topics[], stages[] (sanitized + mediaUrls), progress }` |
| `POST` | `/api/v1/student/learning/lessons/:lessonId/progress` | `STUDENT` | `{ publishedVersionId, stageId?, blockId?, position?, eventType, clientEventId }` | `{ progressId, lessonId, publishedVersionId, progressState, completionPercentage, completedStageIds, lastStageId, lastBlockId, lastPosition, startedAt, lastActivityAt, completedAt, idempotentReplay }` |
| `GET` | `/api/v1/student/learning/resume` | `STUDENT` | — | `{ item: { lessonId, publishedVersionId, title, ..., lastStageId, lastBlockId, lastPosition } | null }` |

### 5.4 Assessments
| Method | Endpoint | Auth / Role | Request | Notes |
|---|---|---|---|---|
| `GET` | `/api/v1/student/assessments` | `STUDENT` | `?status&subjectId&page&limit` | Lists eligible assignments only |
| `GET` | `/api/v1/student/assessments/:assignmentId` | `STUDENT` | `:assignmentId` | Instructions, timing, own attempts |
| `POST` | `/api/v1/student/assessments/:assignmentId/attempts` | `STUDENT` | `:assignmentId` | Enforces window + `max_attempts` |
| `GET` | `/api/v1/student/attempts/:attemptId/resume` | `STUDENT` | `:attemptId` | Questions without answer keys + saved answers |
| `PUT` | `/api/v1/student/attempts/:attemptId/responses` | `STUDENT` | `{ questionVersionId, responseData, expectedRevision? }` | Autosaves single response |
| `POST` | `/api/v1/student/attempts/:attemptId/submit` | `STUDENT` | Optional `Idempotency-Key` | Transactional submit + auto-scoring |
| `GET` | `/api/v1/student/attempts/:attemptId/summary` | `STUDENT` | `:attemptId` | `403 RESULTS_NOT_RELEASED` until released |

### 5.5 Timetable
| Method | Endpoint | Auth / Role | Query / Params | Response `data` |
|---|---|---|---|---|
| `GET` | `/api/v1/student/timetable/day` | `STUDENT` | `?date&subjectId` | `{ date, timezone, accessStatus, section, occurrences[], calendarEvents[], overlayStatus }` |
| `GET` | `/api/v1/student/timetable/week` | `STUDENT` | `?date&fromDate&days&subjectId` | `{ fromDate, toDate, timezone, accessStatus, section, days[], calendarEvents[], overlayStatus }` |
| `GET` | `/api/v1/student/timetable/month` | `STUDENT` | `?year&month&date&subjectId` | `{ month, fromDate, toDate, timezone, accessStatus, section, days[], calendarEvents[], overlayStatus }` |
| `GET` | `/api/v1/student/timetable/occurrences/:occurrenceId` | `STUDENT` | `:occurrenceId` (`<entryId>_<YYYY-MM-DD>` or `<entryId>&date=...`) | Single occurrence + lesson/live overlay |
| `GET` | `/api/v1/student/timetable/events/:eventId` | `STUDENT` | `:eventId` | School/class/section event (`403` for `TEACHER` or other sections) |

### 5.6 Live Classes (Student Discovery & Participant Lifecycle)
| Method | Endpoint | Auth / Role | Notes |
|---|---|---|---|
| `GET` | `/api/v1/student/live-classroom/sessions` | `STUDENT` | Active enrolled section + `academic_year_id` scoped |
| `POST` | `/api/v1/student/live-classroom/sessions/:sessionId/join` | `STUDENT` | Active enrollment check + waiting room handling |
| `GET` | `/api/v1/student/live-classroom/sessions/:sessionId/summary` | `STUDENT` | Student-safe post-session summary |
| `GET/POST` | `/api/v1/live-classroom/sessions/:sessionId/{snapshot,reconnect,leave,activities,questions,messages}` | `TEACHER, STUDENT` | Participant operations; `/activities/:activityId/responses` is `STUDENT`-only |
| `WS` | `/ws/live-classroom?token=...&sessionId=...` | `TEACHER, STUDENT` | Real-time classroom event stream |

### 5.7 My Progress
| Method | Endpoint | Auth / Role | Query / Params | Response `data` |
|---|---|---|---|---|
| `GET` | `/api/v1/student/progress/overview` | `STUDENT` | `?from&to&subjectId` | `{ window, accessStatus, activeEnrollment, overallMasteryStatus, metrics, recentAssessments[], recentLessons[] }` |
| `GET` | `/api/v1/student/progress/subjects` | `STUDENT` | `?from&to` | `{ window, subjects[] }` |
| `GET` | `/api/v1/student/progress/topics/:topicId` | `STUDENT` | `:topicId`, `?from&to` | `{ window, topic, masteryStatus, assessmentEvidence, lessons[], objectives[] }` |

### 5.8 Notifications & Announcements
| Method | Endpoint | Auth / Role | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/student/notifications` | `STUDENT` | Own paginated notifications |
| `GET` | `/api/v1/student/notifications/unread-count` | `STUDENT` | `{ unreadCount }` |
| `GET` | `/api/v1/student/notifications/:notificationId` | `STUDENT` | Own notification details (`404` for other user/school) |
| `POST` | `/api/v1/student/notifications/:notificationId/read` | `STUDENT` | Mark notification read |
| `POST` | `/api/v1/student/notifications/read-all` | `STUDENT` | Mark all or category read |
| `GET` | `/api/v1/student/announcements` | `STUDENT` | Published, unexpired `SCHOOL_WIDE` + active-section `SECTION` announcements |
| `GET` | `/api/v1/student/announcements/:announcementId` | `STUDENT` | Announcement detail (`404` for `TEACHERS` or other sections) |
| `POST` | `/api/v1/student/announcements/:announcementId/acknowledge` | `STUDENT` | Record acknowledgment |
| `GET/PATCH` | `/api/v1/student/notification-preferences` | `STUDENT` | Read/update own notification channel/category preferences (`SYSTEM` & `IN_APP` protected) |
| `WS` | `/ws/notifications?token=...` | Any authenticated | Real-time notification push |

### 5.9 Student Profile, Preferences & Account Security
| Method | Endpoint | Auth / Role | Purpose |
|---|---|---|---|
| `GET/PATCH` | `/api/v1/student/profile` | `STUDENT` | Safe profile read; PATCH allowlists `preferredName`, `bio`, optional `expectedVersion` |
| `GET` | `/api/v1/student/profile/privacy-summary` | `STUDENT` | Read-only institutional vs restricted vs self-editable fields |
| `POST` | `/api/v1/student/profile/image/upload-request` | `STUDENT` | Create `AVATAR` upload ticket (`mediaService`) |
| `POST` | `/api/v1/student/profile/image/complete` | `STUDENT` | Verify upload & link `profile_media_asset_id` |
| `DELETE` | `/api/v1/student/profile/image` | `STUDENT` | Unlink & delete avatar |
| `GET/PATCH` | `/api/v1/student/preferences` | `STUDENT` | Student `ui.*`, `accessibility.*`, `student.dashboard.widgets` in `user_preferences` |
| `GET` | `/api/v1/student/account/security-summary` | `STUDENT` | Password updated timestamp & active session count |
| `POST` | `/api/v1/student/account/security/change-password` | `STUDENT` | Verifies current password, updates hash, increments `token_version`, revokes other sessions |
| `GET` | `/api/v1/student/account/sessions` | `STUDENT` | Lists active sessions (`isCurrentSession` indicated) |

---

## 6. Business Logic Highlights

1. **Identity & Enrollment Resolution (`student-context.service.js`):** Queries `users`, `schools`, `student_profiles`, `student_enrollments` ordered with `ACTIVE` primary priority and prior `PROMOTED`/`COMPLETED` enrollments in `previousEnrollments[]` (`WITHDRAWN` excluded). Sets `accessStatus: "ACTIVE_ENROLLMENT" | "NO_ACTIVE_ENROLLMENT"`.
2. **Dashboard Aggregation (`student-dashboard.service.js`):** Executes 8 source lookups via `Promise.allSettled`: today timetable, upcoming timetable, resume learning item, `enrolledSubjects[]`, assessments, live sessions, notifications, and progress overview. Failures in any optional source set `sources.<domain>` to `"UNAVAILABLE"` or `"PARTIAL"` without crashing the response.
3. **Lesson Visibility & Server-Side Sanitization (`student-learning.service.js`, `lesson-sanitizer.js`):**
   - Only `lessons.status = 'ACTIVE' AND lessons.current_published_version_id IS NOT NULL` paired with `lesson_versions.version_status = 'PUBLISHED'` are visible.
   - Section subject restrictions come from `teacher_subject_assignments` / non-cancelled `lesson_schedules` (if none exist at section level, all subjects in that class/year are permitted).
   - `sanitizePublishedLessonForStudent` removes blocks with `visibility === 'TEACHER'`, strips `teacherNotes`, removes `correctAnswerOrRules`, drops hidden presentation slides (`isHidden = true`), and removes `speakerNotes`.
4. **Progress Calculation Consistency:**
   - **Lesson completion %:** `100` if `progressState === "COMPLETED"`, else `Math.min(100, Math.round(completedStageIds.length / totalStagesCount * 100))` when `totalStagesCount > 0`, else `0`.
   - **My Progress (`student-progress.service.js`):** Uses released results ONLY (`is_released = 1 AND result_status = 'RELEASED'`) for `releasedAssessmentAverage` and topic evidence; derives `overallMasteryStatus` (`Demonstrated >= 75%`, `Developing 50–74.99%`, `Needs review < 50%`, `Not assessed` when `sampleSize === 0`); explicitly returns `officialAttendanceRate: { sufficiencyStatus: "UNAVAILABLE", reason: "OFFICIAL_ATTENDANCE_OUT_OF_SCOPE" }`.
5. **Timetable Exceptions & Timezone:** Computes date boundaries in `schools.timezone` using `src/core/utils/date-timezone.js`; applies `timetable_exceptions` (`CANCELLED`, `RESCHEDULED`, `SUBSTITUTED`, `ROOM_CHANGED`) and `calendar_events` (`blocks_regular_classes = 1`) cleanly while filtering out `TEACHER`-scoped calendar events.

---

## 7. Security Implementation

- **Zero Client Trust:** `studentId` comes solely from `req.user.userId`; `schoolId` comes from `req.context.schoolId`. Strict Zod `.strict()` schemas reject client attempts to inject `studentId`, `role`, `masteryScore`, `completionPercentage`, or `occurredAt`.
- **RBAC Separation:** Dedicated `teacherRouter`/`teacherRootRouter` (`USER_ROLES.TEACHER`) and `studentRouter` (`USER_ROLES.STUDENT`) prevent cross-persona endpoint access (`403 ROLE_ACCESS_DENIED`).
- **IDOR Prevention Tested & Verified:**
  - Student A cannot read/submit/resume Student B's assessment attempts (`404 NOT_FOUND`).
  - Student A cannot read or mark Student B's notifications (`404 NOT_FOUND`).
  - Student in Section A cannot join Section B live classroom sessions (`403 STUDENT_NOT_ENROLLED`), read Section B announcements (`404 NOT_FOUND`), or view Section B timetable occurrences/events (`403 FORBIDDEN`).
  - Unreleased assessment results return `403 RESULTS_NOT_RELEASED`; draft lessons return `404`; out-of-scope lessons/subjects return `403`.
- **Transactions & Concurrency:** Lesson progress events (`student_lesson_progress_events` + `student_lesson_progress`), assessment submissions, and password changes execute inside `withTransaction` (`SERIALIZABLE` or row locks via `FOR UPDATE` where needed) + optimistic versioning (`student_profiles.version`).

---

## 8. Final File Structure

### Student Module (`src/modules/student/`)
- `src/modules/student/index.js` — Exports unified `studentRouter` mounted at `/api/v1/student`.
- `routes/` (`9` files): `student-assessment.routes.js`, `student-dashboard.routes.js`, `student-learning.routes.js`, `student-live-class.routes.js`, `student-notification.routes.js`, `student-preferences.routes.js`, `student-profile.routes.js`, `student-progress.routes.js`, `student-timetable.routes.js`.
- `controllers/` (`6` files): `student-dashboard.controller.js`, `student-learning.controller.js`, `student-notification.controller.js`, `student-profile.controller.js`, `student-progress.controller.js`, `student-timetable.controller.js`.
- `services/` (`6` files): `student-context.service.js`, `student-dashboard.service.js`, `student-learning.service.js`, `student-profile.service.js`, `student-progress.service.js`, `student-timetable.service.js`.
- `repositories/` (`5` files): `student-context.repository.js`, `student-learning.repository.js`, `student-profile.repository.js`, `student-progress.repository.js`, `student-timetable.repository.js`.
- `validators/` (`5` files): `student-dashboard.validator.js`, `student-learning.validator.js`, `student-profile.validator.js`, `student-progress.validator.js`, `student-timetable.validator.js`.
- `utils/lesson-sanitizer.js`.

### Teacher Module (`src/modules/teacher/`) & Shared Modules (`src/modules/`)
- `src/modules/teacher/`: `index.js`, `adapters/` (`6`), `routes/` (`8`), `controllers/` (`8`), `services/` (`8`), `repositories/` (`8`), `validators/` (`8`), `utils/teacher-dashboard.helpers.js` (`47` files total).
- Shared domain modules (`src/modules/`): `auth/`, `assessments/`, `live-classroom/`, `notifications/`, `media/`, `classes/`, `health/`, plus `wiring.js`.
- Student tests (`test/student-experience/`): `student-auth-profile-preferences.test.js`, `student-learning-progress.test.js`, `student-timetable-notifications-dashboard.test.js`, `student-assessments-classroom-idor.test.js`, `module-separation-and-routing.test.js`.

---

## 9. Test & Verification Results

All checks below were executed after the final code edit on `2026-12-14`:

| Verification Suite | Command | Total | Passed | Failed | Skipped / Blocked |
|---|---|---:|---:|---:|---:|
| **Full Backend Suite (22 files: Foundation + Teacher + Student)** | `npm test` | 131 | 131 | 0 | 0 |
| **Dedicated Student Experience & Separation Suites (5 files)** | `node --test test/student-experience/*.test.js` *(explicit 5-file list)* | 19 | 19 | 0 | 0 |
| **Database Connectivity & Transaction Check** | `npm run db:check` | 1 | 1 | 0 | 0 |
| **Database Migrations Check (`001`–`011`)** | `npm run migrate` | 11 | 11 | 0 | 0 |
| **Multi-Tenant Isolation Check** | `npm run test:tenant` | 1 | 1 | 0 | 0 |
| **JS Syntax Verification (`src/`, `test/`, `scripts/`)** | `node --check` loop | All `.js` files | All | 0 | 0 |
| **Express App Route Uniqueness Audit** | `node -e` route stack walker on `app.router.stack` | 298 routes | 298 | 0 | 0 |

---

## 10. Environment & Setup

### Required Environment Variables (`src/config/env.js`)
- `NODE_ENV` (`development` | `production` | `test`, default `development`)
- `PORT` (number `1..65535`, default `5000`)
- `CORS_ORIGINS` (comma-separated origin allowlist, default `http://localhost:3000`)
- `DB_HOST`, `DB_PORT` (default `3306`), `DB_USER`, `DB_PASSWORD`, `DB_NAME`
- `JWT_SECRET` (minimum 32 characters)
- `JWT_EXPIRES_IN` (default `15m`)

### Setup, Migration & Run Commands (`E:\School_Learning_platform\backend`)
```powershell
npm install
npm run migrate       # Applies 001..011 SQL migrations in MySQL 8.4
npm run seed          # Optional: seeds pilot school data
npm run db:check      # Verifies DB connectivity and transaction rollback
npm run dev           # Starts server with watch mode on PORT (default 5000)
npm test              # Runs full 131-test automated suite (requires local MySQL)
```

---

## 11. Known Limitations

1. **Student Communication Deferred (`M11` / `SE-DEC-07`):** No `/api/v1/student/conversations*` endpoints are mounted yet. Deliberately gated until school safeguarding, student-to-staff recipient allowlists, moderation, and retention policies are signed off.
2. **Official Attendance Out of Scope (`DOQ-012`):** The platform has no formal daily attendance register module; `officialAttendance` / `officialAttendanceRate` intentionally return `status: "UNAVAILABLE"`, `reason: "OFFICIAL_ATTENDANCE_OUT_OF_SCOPE"`. Do not display `0%` attendance.
3. **`learningScope=UNLOCKED` MVP Scope (`SE-DEC-04`):** Returns an empty `{ lessons: [], pagination }` array until cross-grade adaptive prerequisite unlocking is added.
4. **Local Media Storage AV Scan (`auth-media-storage`):** Uploaded assets use local storage + HMAC signed streaming (`/api/v1/teacher/media/storage/:token`) cleanly; production cloud object storage / ClamAV daemon integration can swap into `src/core/storage/storage.service.js` without changing student APIs.

---

## 12. Frontend Integration Guide

- **Base URL:** `http://<host>:<PORT>/api/v1` (configure via frontend `VITE_API_BASE_URL`).
- **Headers:** `Authorization: Bearer <accessToken>`, `Content-Type: application/json`, optional `X-Request-ID`, optional `Idempotency-Key` on assessment submission. Never send `schoolId` or `x-school-id` from the client.
- **Role Guarding:** Read `user.role === "STUDENT"` from `POST /api/v1/auth/login` or `GET /api/v1/auth/me` before routing to `/student/*`.

### Endpoints Grouped by Student Portal Page
- **Portal Shell & Auth:** `POST /auth/login`, `GET /auth/me`, `GET /student/enrollment`, `GET /student/notifications/unread-count`, `GET /student/preferences`.
- **Dashboard (`/student/dashboard`):** `GET /student/dashboard?date=YYYY-MM-DD&upcomingDays=7`.
- **My Learning (`/student/learning`, `/student/lessons/:lessonId`):**
  - `GET /student/learning/subjects?learningScope=CURRENT|REVISION|ALL`
  - `GET /student/learning/subjects/:subjectId/chapters`
  - `GET /student/learning/subjects/:subjectId/topics`
  - `GET /student/learning/lessons?subjectId=&topicId=&learningScope=&status=&search=&page=&limit=`
  - `GET /student/learning/lessons/:lessonId`
  - `POST /student/learning/lessons/:lessonId/progress`
  - `GET /student/learning/resume`
- **Assessments (`/student/assessments`, `/student/attempts/:attemptId`):**
  - `GET /student/assessments`, `GET /student/assessments/:assignmentId`, `POST /student/assessments/:assignmentId/attempts`, `GET /student/attempts/:attemptId/resume`, `PUT /student/attempts/:attemptId/responses`, `POST /student/attempts/:attemptId/submit`, `GET /student/attempts/:attemptId/summary`.
- **Timetable (`/student/timetable`):** `GET /student/timetable/{day,week,month,occurrences/:occurrenceId,events/:eventId}`.
- **Live Classes (`/student/live-classroom`):** `GET /student/live-classroom/sessions`, `POST /student/live-classroom/sessions/:sessionId/join`, `GET /student/live-classroom/sessions/:sessionId/summary`, `/live-classroom/sessions/:sessionId/*`, `WS /ws/live-classroom`.
- **My Progress (`/student/progress`):** `GET /student/progress/{overview,subjects,topics/:topicId}`.
- **Notifications (`/student/notifications`):** `/student/notifications*`, `/student/announcements*`, `/student/notification-preferences`, `WS /ws/notifications`.
- **Profile & Settings (`/student/profile`):** `GET/PATCH /student/profile`, `/student/profile/privacy-summary`, `/student/profile/image*`, `GET/PATCH /student/preferences`, `/student/account/*`.

### Core TypeScript Consumer Interfaces
```ts
export interface ApiEnvelope<T> {
  success: boolean;
  data: T | null;
  meta: { requestId: string };
  error: { code: string; message: string; details?: unknown } | null;
}

export interface StudentEnrollmentSummary {
  enrollmentId: string;
  academicYearId: string;
  academicYearName: string;
  classId: string;
  className: string;
  sectionId: string;
  sectionName: string;
  rollNumber: string | null;
  status: string;
  enrolledAt: string;
}

export interface EnrolledSubjectSummary {
  subjectId: string;
  name: string;
  code: string;
  publishedLessonCount: number;
  topicCount: number;
  completedLessonsCount: number;
  inProgressLessonsCount: number;
}

export interface StudentDashboardPayload {
  student: { userId: string; name: string; preferredName: string | null; admissionNumber: string | null };
  schoolTimezone: string;
  date: string;
  accessStatus: "ACTIVE_ENROLLMENT" | "NO_ACTIVE_ENROLLMENT";
  activeEnrollment: StudentEnrollmentSummary | null;
  enrolledSubjects: EnrolledSubjectSummary[];
  todayClasses: unknown[];
  upcomingClasses: unknown[];
  continueLearning: unknown | null;
  upcomingAssessments: unknown[];
  liveSessions: unknown[];
  recentNotifications: unknown[];
  unreadNotificationsCount: number | null;
  progressSummary: {
    overallMasteryStatus: string | null;
    releasedAssessmentsAverage: number | null;
    releasedAssessmentsCount: number | null;
    completedLessonsCount: number | null;
    inProgressLessonsCount: number | null;
    officialAttendance: { status: "UNAVAILABLE"; reason: string };
  };
  sources: Record<"timetable" | "learning" | "assessments" | "liveClassroom" | "notifications" | "progress", "AVAILABLE" | "PARTIAL" | "UNAVAILABLE">;
  generatedAt: string;
}
```

### Handling Empty, Loading & Error States
1. Check `data.accessStatus === "NO_ACTIVE_ENROLLMENT"` → show an unassigned-enrollment state; do not assume `activeEnrollment` is non-null.
2. Check `data.sources.<widget>` on `/student/dashboard` → render a graceful retry banner for `"UNAVAILABLE"` widgets rather than substituting zeros.
3. On `progressSummary.officialAttendance.status === "UNAVAILABLE"` → hide or mark official attendance as unavailable (`"OFFICIAL_ATTENDANCE_OUT_OF_SCOPE"`).
4. Handle `401` (`AUTH_TOKEN_*`, `AUTH_ACCOUNT_INACTIVE`) by clearing session state and redirecting to `/login`; handle `403` (`ROLE_ACCESS_DENIED`, `RESULTS_NOT_RELEASED`, `LESSON_ACCESS_DENIED`) with specific non-destructive notices.

---

## 13. Final Sign-Off

**Decision:** **`BACKEND COMPLETE — READY FOR FRONTEND`**

**Evidence:**
1. All 12 core Student Dashboard capabilities (`M1`–`M10`) are implemented in `src/modules/student/` and shared domain services with zero mock/placeholder endpoints (`M11` Communication is transparently documented as policy-gated/deferred per `SE-DEC-07`).
2. Both Teacher (`src/modules/teacher/`) and Student (`src/modules/student/`) modules are cleanly separated while preserving `298/298` unique `/api/v1` endpoints and shared core infrastructure.
3. Database schema migrations `001`–`011` and multi-tenant isolation checks pass against live MySQL `8.4`.
4. Full backend verification passes with zero failures: `npm test` (`131/131`), dedicated Student Experience & separation suites (`19/19`), `npm run db:check`, `npm run migrate`, `npm run test:tenant`, and `node --check`.
