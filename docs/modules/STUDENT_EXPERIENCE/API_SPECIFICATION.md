# Student Experience — API Specification

> **Status:** Implemented and verified API contracts (`131/131` passing tests across 22 test files; `19/19` Student Experience suites). Existing vs. Modified vs. Implemented vs. Policy-Gated endpoints are explicitly labelled.  
> **Base Prefix:** `/api/v1`

---

## 1. Global API Conventions

Every response adheres to the platform envelope:

```json
{
  "success": true,
  "data": {},
  "meta": { "requestId": "uuid-v4" },
  "error": null
}
```

### Mandatory Rules
1. **Middleware Chain:** Every `/student/*` route executes `authenticate` → `tenantContext` → `authorizeRole(USER_ROLES.STUDENT)` → `validate(schema)` (rate limiters applied on mutations/attempts).
2. **Server-Authoritative Identity:** `studentId` is read exclusively from `req.user.userId`; `schoolId` from `req.context.schoolId`. Any client-supplied `schoolId` triggers `403 CLIENT_TENANT_OVERRIDE`.
3. **Strict Zod Validation:** All schemas use `.strict()` on `body`, `params`, and `query`. Unknown keys return `400 VALIDATION_ERROR`.
4. **Serialization:** All `BIGINT` IDs serialize as strings (`"101"`). Dates are `YYYY-MM-DD`; timestamps are UTC ISO-8601.
5. **Pagination:** Paginated endpoints return `pagination: { page, limit, total, totalPages, hasNextPage, hasPreviousPage }`.

---

## 2. Endpoint Classification Summary

| Category | Status | Notes |
|---|---|---|
| Shared Auth (`/auth/*`) | **EXISTING** | Supports `STUDENT` role (`login`, `me`, `change-password`, `logout-all`, `sessions`). |
| Assessments (`/student/assessments*`, `/student/attempts*`) | **EXISTING (Reorganized Mount)** | 7 endpoints mounted in `src/modules/student/routes/student-assessment.routes.js`, backed by shared `src/modules/assessments/`. |
| Live Classroom (`/student/live-classroom/*`, `/live-classroom/*`) | **MODIFIED (Guard/Query/Mount)** | `/student/live-classroom/*` mounted in `src/modules/student/routes/student-live-class.routes.js` with `STUDENT`-only guard + `academic_year_id` check. |
| Enrollment & Dashboard (`/student/enrollment`, `/student/dashboard`) | **IMPLEMENTED** | Implemented in `src/modules/student/` (`student-dashboard.*`, `student-context.*`). |
| My Learning & Progress (`/student/learning/*`) | **IMPLEMENTED** | Implemented in `src/modules/student/` (`student-learning.*`). |
| Timetable (`/student/timetable/*`) | **IMPLEMENTED** | Implemented in `src/modules/student/` (`student-timetable.*`). |
| Progress Analytics (`/student/progress/*`) | **IMPLEMENTED** | Implemented in `src/modules/student/` (`student-progress.*`). |
| Notifications & Announcements (`/student/notifications*`, `/student/announcements*`, `/student/notification-preferences`) | **IMPLEMENTED** | Implemented in `src/modules/student/` (`student-notification.*`) + shared `notificationsService`. |
| Profile, Avatar, Preferences & Security (`/student/profile*`, `/student/preferences`, `/student/account/*`) | **IMPLEMENTED** | Profile mounted in `student-profile.routes.js`; preferences & account mounted in `student-preferences.routes.js`. |
| Communication (`/student/conversations*`, `/student/messages/*`) | **PLANNED / POLICY-GATED** | Not mounted until safeguarding/moderation policy is approved (`SE-DEC-07`). |

---

## 3. Existing & Modified Student Endpoints

### 3.1 Assessments *(EXISTING — mounted in `src/modules/student/routes/student-assessment.routes.js`, shared service `src/modules/assessments/`)*

| Method | Path | Role | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/student/assessments` | `STUDENT` | List eligible non-cancelled assignments (`query`: `status`, `subjectId`, `page`, `limit`). |
| `GET` | `/api/v1/student/assessments/:assignmentId` | `STUDENT` | Assignment details + student's own attempts. |
| `POST` | `/api/v1/student/assessments/:assignmentId/attempts` | `STUDENT` | Start attempt inside window & attempt limit. |
| `GET` | `/api/v1/student/attempts/:attemptId/resume` | `STUDENT` | Resume `IN_PROGRESS` attempt with sanitized questions & saved responses. |
| `PUT` | `/api/v1/student/attempts/:attemptId/responses` | `STUDENT` | Save response (`questionVersionId`, `responseData`, optional `expectedRevision`). |
| `POST` | `/api/v1/student/attempts/:attemptId/submit` | `STUDENT` | Submit attempt transactionally (supports `Idempotency-Key` header). |
| `GET` | `/api/v1/student/attempts/:attemptId/summary` | `STUDENT` | Released result summary; returns `403 RESULTS_NOT_RELEASED` if unreleased. |

### 3.2 Live Classroom *(MODIFIED GUARD — mounted in `src/modules/student/routes/student-live-class.routes.js`, shared service `src/modules/live-classroom/`)*

| Method | Path | Role | Modification |
|---|---|---|---|
| `GET` | `/api/v1/student/live-classroom/sessions` | `STUDENT` *(tightened from `TEACHER, STUDENT`)* | Filters sessions to active enrolled section + matching `academic_year_id`. |
| `POST` | `/api/v1/student/live-classroom/sessions/:sessionId/join` | `STUDENT` *(tightened from `TEACHER, STUDENT`)* | Verifies active enrollment in session's `section_id` and `academic_year_id`. |
| `GET` | `/api/v1/student/live-classroom/sessions/:sessionId/summary` | `STUDENT` *(tightened from `TEACHER, STUDENT`)* | Student-safe summary; `officialAttendanceStatus: "UNAVAILABLE"`. |
| `*` | `/api/v1/live-classroom/sessions/:sessionId/*` & `/ws/live-classroom` | `TEACHER, STUDENT` | Shared participant endpoints (`snapshot`, `reconnect`, `leave`, `activities/:activityId/responses` [`STUDENT`], `questions`, `messages`). |

---

## 4. New Student Endpoints

### 4.1 Enrollment & Dashboard (`src/modules/student/routes/student-dashboard.routes.js`)

#### `GET /api/v1/student/enrollment` *(NEW)*
- **Auth / Role:** `STUDENT`
- **Query / Params:** Empty (`strict`)
- **200 Response `data`:**
```json
{
  "student": {
    "userId": "42",
    "name": "Aarav Sharma",
    "preferredName": "Aarav",
    "email": "aarav@pilotschool.example",
    "admissionNumber": "ADM-2026-014"
  },
  "school": {
    "schoolId": "1",
    "schoolCode": "PILOT-001",
    "schoolName": "Pilot School",
    "timezone": "Asia/Kolkata"
  },
  "activeEnrollment": {
    "enrollmentId": "15",
    "academicYearId": "1",
    "academicYearName": "2026-2027",
    "classId": "8",
    "className": "Class 8",
    "sectionId": "15",
    "sectionName": "A",
    "rollNumber": "14",
    "status": "ACTIVE",
    "enrolledAt": "2026-06-02"
  },
  "previousEnrollments": [],
  "accessStatus": "ACTIVE_ENROLLMENT"
}
```
- **No-enrollment state:** `activeEnrollment: null`, `accessStatus: "NO_ACTIVE_ENROLLMENT"`.

#### `GET /api/v1/student/dashboard` *(NEW)*
- **Auth / Role:** `STUDENT`
- **Query (strict):**
  - `date` (optional `YYYY-MM-DD`, defaults to current school-local date)
  - `upcomingDays` (optional int `1..14`, default `7`)
- **200 Response `data`:**
```json
{
  "student": {
    "userId": "42",
    "name": "Aarav Sharma",
    "preferredName": "Aarav",
    "admissionNumber": "ADM-2026-014"
  },
  "schoolTimezone": "Asia/Kolkata",
  "date": "2026-12-14",
  "accessStatus": "ACTIVE_ENROLLMENT",
  "activeEnrollment": {
    "enrollmentId": "15",
    "academicYearId": "1",
    "academicYearName": "2026-2027",
    "classId": "8",
    "className": "Class 8",
    "sectionId": "15",
    "sectionName": "A",
    "rollNumber": "14"
  },
  "enrolledSubjects": [
    {
      "subjectId": "1",
      "name": "Mathematics",
      "code": "MATH",
      "publishedLessonCount": 4,
      "topicCount": 2,
      "completedLessonsCount": 1,
      "inProgressLessonsCount": 1
    }
  ],
  "todayClasses": [],
  "upcomingClasses": [],
  "continueLearning": {
    "lessonId": "9",
    "publishedVersionId": "12",
    "title": "Linear Equations in One Variable",
    "subjectId": "1",
    "subjectName": "Mathematics",
    "progressState": "IN_PROGRESS",
    "completionPercentage": 50,
    "lastStageId": "31",
    "lastBlockId": "84",
    "lastActivityAt": "2026-12-14T07:10:00.000Z"
  },
  "upcomingAssessments": [],
  "liveSessions": [],
  "recentNotifications": [],
  "unreadNotificationsCount": 2,
  "progressSummary": {
    "releasedAssessmentsAverage": null,
    "releasedAssessmentsCount": 0,
    "completedLessonsCount": 1,
    "inProgressLessonsCount": 1,
    "officialAttendance": {
      "status": "UNAVAILABLE",
      "reason": "OFFICIAL_ATTENDANCE_OUT_OF_SCOPE"
    }
  },
  "sources": {
    "timetable": "AVAILABLE",
    "learning": "AVAILABLE",
    "assessments": "AVAILABLE",
    "liveClassroom": "AVAILABLE",
    "notifications": "AVAILABLE",
    "progress": "AVAILABLE"
  },
  "generatedAt": "2026-12-14T07:30:00.000Z"
}
```

---

### 4.2 My Learning & Lesson Progress (`src/modules/student/routes/student-learning.routes.js`)

#### `GET /api/v1/student/learning/subjects` *(NEW)*
- **Query (strict):** `learningScope` (`CURRENT` | `REVISION` | `ALL`, default `CURRENT`)
- **200 Response `data`:**
  - `accessStatus`: `"ACTIVE_ENROLLMENT"` | `"NO_ACTIVE_ENROLLMENT"`
  - `subjects[]`: `{ subjectId, name, code, publishedLessonCount, topicCount, completedLessonsCount, inProgressLessonsCount }`

#### `GET /api/v1/student/learning/subjects/:subjectId/chapters` *(NEW)*
- **Controller / Service:** `src/modules/student/controllers/student-learning.controller.js` (`listSubjectChapters`) → `src/modules/student/services/student-learning.service.js`
- **Params:** `subjectId` (positive integer string)
- **Query (strict):** `learningScope` (`CURRENT` | `REVISION` | `ALL`, default `CURRENT`)
- **200 Response `data`:**
  - `accessStatus`: `"ACTIVE_ENROLLMENT"` | `"NO_ACTIVE_ENROLLMENT"`
  - `subject`: `{ subjectId, name, code }`
  - `chapters[]`: `{ chapterId, title, displayOrder, unitId, unitTitle, unitOrder, classId, topicCount, publishedLessonCount, completedLessonsCount, topics[] }`
- **Errors:** `404` if subject does not exist in school; `403 SUBJECT_ACCESS_DENIED` if outside student's permitted section subject scope.

#### `GET /api/v1/student/learning/subjects/:subjectId/topics` *(NEW)*
- **Params:** `subjectId` (positive integer string)
- **Query (strict):** `learningScope` (`CURRENT` | `REVISION` | `ALL`, default `CURRENT`)
- **200 Response `data`:**
  - `accessStatus`: `"ACTIVE_ENROLLMENT"` | `"NO_ACTIVE_ENROLLMENT"`
  - `subject`: `{ subjectId, name, code }`
  - `chapters[]`: grouped chapters with nested `topics[]`
  - `topics[]`: `{ topicId, title, description, estimatedMinutes, displayOrder, chapterId, chapterTitle, chapterOrder, unitId, unitTitle, unitOrder, publishedLessonCount, completedLessonsCount, objectives[] }`
- **Errors:** `404` if subject does not exist in school; `403 SUBJECT_ACCESS_DENIED` if outside student's permitted scope.

#### `GET /api/v1/student/learning/lessons` *(NEW)*
- **Query (strict):**
  - `subjectId` (optional positive ID)
  - `topicId` (optional positive ID)
  - `learningScope` (`CURRENT` | `REVISION` | `UNLOCKED` | `ALL`, default `CURRENT`)
  - `status` (`NOT_STARTED` | `IN_PROGRESS` | `COMPLETED` | `ALL`, default `ALL`)
  - `search` (optional trimmed string max 100)
  - `page` (int `1..10000`, default `1`), `limit` (int `1..100`, default `20`)
- **Note:** `learningScope = UNLOCKED` returns `{ lessons: [], pagination }` in MVP (`SE-DEC-04`).
- **200 Response `data`:**
  - `lessons[]`: `{ lessonId, publicId, publishedVersionId, versionNumber, title, description, durationMinutes, classId, className, subjectId, subjectName, subjectCode, primaryTopicId, primaryTopicTitle, learningScope, progressState, completionPercentage, lastActivityAt, completedAt }`
  - `pagination`

#### `GET /api/v1/student/learning/lessons/:lessonId` *(NEW)*
- **Params:** `lessonId` (positive ID)
- **Behavior:** Loads `current_published_version_id` (`version_status = 'PUBLISHED'`) only; verifies student's current or revision enrollment covers `(lesson.class_id, lesson.academic_year_id)`; sanitizes blocks/slides/notes/answer keys; attaches signed download URLs for ready/clean media.
- **200 Response `data`:**
  - `lesson`: `{ lessonId, publicId, publishedVersionId, versionNumber, title, description, durationMinutes, publishedAt, classId, className, subjectId, subjectName, learningScope }`
  - `objectives[]`, `topics[]`
  - `stages[]`: ordered by `sortOrder`; each contains sanitized student-visible `blocks[]` (`visibility IN ('ALL', 'STUDENT')`) with `presentation` (hidden slides & `speakerNotes` removed) and `mediaRefs` (with `downloadUrl` when `READY` + `CLEAN`).
  - `progress`: `{ progressState, completionPercentage, lastStageId, lastBlockId, lastPosition, completedStageIds[], startedAt, lastActivityAt, completedAt }`
- **Errors:** `404 RESOURCE_NOT_FOUND` if missing/cross-tenant/no published version; `403 LESSON_ACCESS_DENIED` if published in school but outside student's permitted enrollment scope.

#### `POST /api/v1/student/learning/lessons/:lessonId/progress` *(NEW)*
- **Params:** `lessonId` (positive ID)
- **Body (strict):**
```json
{
  "publishedVersionId": "12",
  "stageId": "31",
  "blockId": "84",
  "position": { "slideNumber": 2, "playbackMs": 14500, "scrollRatio": 0.6 },
  "eventType": "STAGE_COMPLETED",
  "clientEventId": "evt-7f9a1c20-001"
}
```
- **Validation Rules:**
  - `publishedVersionId`: required positive ID (must match lesson's `current_published_version_id`; stale version returns `409 PROGRESS_VERSION_CONFLICT`).
  - `eventType`: enum `STARTED | PROGRESS | STAGE_COMPLETED | COMPLETED`.
  - `stageId`: required when `eventType` is `STAGE_COMPLETED`, optional otherwise; must belong to `publishedVersionId`.
  - `blockId`: optional positive ID; must belong to `publishedVersionId` (and `stageId` if both given) and have `visibility !== 'TEACHER'`.
  - `position`: optional strict object `{ slideNumber?: int>=1, playbackMs?: int>=0, scrollRatio?: number 0..1 }`.
  - `clientEventId`: required string (`1..120`).
  - Rejects unknown fields (including `completionPercentage`, `masteryScore`, `occurredAt`, `studentId`).
- **200 Response `data`:**
  - `{ progressId, lessonId, publishedVersionId, progressState, completionPercentage, completedStageIds, lastStageId, lastBlockId, lastPosition, startedAt, lastActivityAt, completedAt, idempotentReplay }`
- **Errors:** `409 PROGRESS_VERSION_CONFLICT`, `409 IDEMPOTENCY_CONFLICT`, `422 INVALID_PROGRESS_TARGET`, `403 LESSON_ACCESS_DENIED`, `404 RESOURCE_NOT_FOUND`.

#### `GET /api/v1/student/learning/resume` *(NEW)*
- **200 Response `data`:** Most recently active eligible published lesson + saved stage/block/position (`{ item: { ... } | null }`).

---

### 4.3 Timetable (`src/modules/student/routes/student-timetable.routes.js`)

#### `GET /api/v1/student/timetable/day` *(NEW)*
- **Query (strict):** `date` (optional `YYYY-MM-DD`, defaults to school today), `subjectId` (optional positive ID).
- **200 Response `data`:** `{ date, timezone, accessStatus, section, occurrences[], calendarEvents[], overlayStatus }`.
- **Occurrence DTO:** `{ occurrenceId, scheduleId, date, dayOfWeek, periodNumber, startTime, endTime, startsAt, endsAt, timezone, classId, className, sectionId, sectionName, subjectId, subjectName, subjectCode, teacherName, room, scheduleStatus, isActive, isSubstituted, exception, lessonId, lessonVersionId, lessonStatus, liveSessionId, sessionStatus }`.

#### `GET /api/v1/student/timetable/week` *(NEW)*
- **Query (strict):** `date` (optional `YYYY-MM-DD`), `fromDate` (optional `YYYY-MM-DD`), `days` (optional int `1..14`), `subjectId` (optional positive ID).
- **200 Response `data`:** `{ fromDate, toDate, timezone, accessStatus, section, days: [{ date, dayOfWeek, occurrences[], calendarEvents[] }], calendarEvents[], overlayStatus }`.

#### `GET /api/v1/student/timetable/month` *(NEW)*
- **Query (strict):** `year` (optional 4-digit year), `month` (optional `YYYY-MM` or int `1..12`), `date` (optional `YYYY-MM-DD`), `subjectId` (optional positive ID).
- **200 Response `data`:** `{ month, fromDate, toDate, timezone, accessStatus, section, days: [{ date, classesCount, cancelledCount, eventsCount }], calendarEvents[], overlayStatus }`.

#### `GET /api/v1/student/timetable/occurrences/:occurrenceId` *(NEW)*
- **Params:** `occurrenceId` (`<entryId>_<YYYY-MM-DD>` or numeric entryId with optional `?date=YYYY-MM-DD`).
- **Errors:** `404` if missing/cross-tenant; `403` if entry belongs to another section in same school.

#### `GET /api/v1/student/timetable/events/:eventId` *(NEW)*
- **Params:** `eventId` (positive ID).
- **Security:** Rejects unpublished events (`404`) and `TEACHER`-scoped or other-class/section events (`403`).

---

### 4.4 My Progress (`src/modules/student/routes/student-progress.routes.js`)

#### `GET /api/v1/student/progress/overview` *(NEW)*
- **Query (strict):** `from` (optional `YYYY-MM-DD`), `to` (optional `YYYY-MM-DD`), `subjectId` (optional positive ID).
- **200 Response `data`:**
  - `window`: `{ from, to, timezone }`
  - `accessStatus`, `activeEnrollment`
  - `overallMasteryStatus`: `"Demonstrated" | "Developing" | "Needs review" | "Not assessed"`
  - `metrics`:
    - `releasedAssessmentAverage` (strictly `is_released = 1 AND result_status = 'RELEASED'`)
    - `assessmentCompletionRate` (submitted / eligible assigned)
    - `lessonCompletionRate` (completed lessons / total published accessible lessons)
    - `classroomParticipationRate` (student's responses / joined session activities)
    - `officialAttendanceRate`: `{ value: null, numerator: null, denominator: null, sampleSize: 0, sufficiencyStatus: "UNAVAILABLE", sourceAvailability: "UNAVAILABLE", reason: "OFFICIAL_ATTENDANCE_OUT_OF_SCOPE", formulaKey: "OFFICIAL_ATTENDANCE_RATE" }`
  - `recentAssessments[]` (released scores shown; unreleased/pending grading shown with `resultStatus: "PENDING_MANUAL_GRADING"` or `"NOT_RELEASED"` and `marksAwarded: null, percentage: null`)
  - `recentLessons[]` (from `student_lesson_progress`)

#### `GET /api/v1/student/progress/subjects` *(NEW)*
- **Query (strict):** `from` (optional `YYYY-MM-DD`), `to` (optional `YYYY-MM-DD`).
- **200 Response `data`:** `{ window, subjects: [{ subjectId, subjectName, subjectCode, masteryStatus, releasedAssessmentAverage, lessonsCompleted, lessonsInProgress, lessonsTotal, topicCount }] }`.

#### `GET /api/v1/student/progress/topics/:topicId` *(NEW)*
- **Params:** `topicId` (positive ID)
- **Query (strict):** `from`, `to` (optional `YYYY-MM-DD`).
- **200 Response `data`:** `{ window, topic: { topicId, topicTitle, chapterTitle, unitTitle, subjectId, subjectName }, masteryStatus, assessmentEvidence: <MetricEnvelope>, lessons: [{ lessonId, title, progressState, completionPercentage }], objectives: [] }`.

---

### 4.5 Notifications & Announcements (`src/modules/student/routes/student-notification.routes.js`)

| Method | Path | Role | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/student/notifications` | `STUDENT` | Paginated notifications (`status`, `unreadOnly`, `category`, `page`, `limit`). |
| `GET` | `/api/v1/student/notifications/unread-count` | `STUDENT` | `{ unreadCount }`. |
| `GET` | `/api/v1/student/notifications/:notificationId` | `STUDENT` | Own notification details (`404` if other user/school). |
| `POST` | `/api/v1/student/notifications/:notificationId/read` | `STUDENT` | Mark own notification read (`404` if other user/school). |
| `POST` | `/api/v1/student/notifications/read-all` | `STUDENT` | Mark all (or by `category`) read; returns `{ updatedCount, unreadCount }`. |
| `GET` | `/api/v1/student/announcements` | `STUDENT` | List published, unexpired `SCHOOL_WIDE` + active-section `SECTION` announcements (`TEACHERS` excluded). |
| `GET` | `/api/v1/student/announcements/:announcementId` | `STUDENT` | Announcement detail (`404` if `TEACHERS` or other section). |
| `POST` | `/api/v1/student/announcements/:announcementId/acknowledge` | `STUDENT` | Record acknowledgment (`announcement_acknowledgments`). |
| `GET` | `/api/v1/student/notification-preferences` | `STUDENT` | Read own `notification_preferences`. |
| `PATCH` | `/api/v1/student/notification-preferences` | `STUDENT` | Update own `channels`/`categories` (`SYSTEM` & `IN_APP` cannot be disabled). |

---

### 4.6 Student Profile & Settings (`student-profile.routes.js` & `student-preferences.routes.js`)

| Method | Path | Role | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/student/profile` | `STUDENT` | Safe identity, school, active/previous enrollments, `preferredName`, `bio`, `avatar`, `version`. Excludes guardian/emergency/address/bloodGroup. |
| `PATCH` | `/api/v1/student/profile` | `STUDENT` | Update allowlisted `preferredName`, `bio`, optional `expectedVersion` (`409 PROFILE_VERSION_CONFLICT`). |
| `GET` | `/api/v1/student/profile/privacy-summary` | `STUDENT` | Field governance metadata (`readOnlyInstitutionalFields`, `restrictedFields`, `selfEditableFields`, `selfEditablePreferences`). |
| `POST` | `/api/v1/student/profile/image/upload-request` | `STUDENT` | Request signed upload URL for `AVATAR` (`mediaService`). |
| `POST` | `/api/v1/student/profile/image/complete` | `STUDENT` | Finalize avatar upload & link `profile_media_asset_id`. |
| `DELETE` | `/api/v1/student/profile/image` | `STUDENT` | Unlink and delete own student avatar. |
| `GET` | `/api/v1/student/preferences` | `STUDENT` | Read student preferences (`ui.theme`, `ui.language`, `ui.dateFormat`, `ui.timeFormat`, `ui.displayTimezone`, `accessibility.highContrast`, `accessibility.reducedMotion`, `student.dashboard.widgets`). |
| `PATCH` | `/api/v1/student/preferences` | `STUDENT` | Update allowlisted student preferences in `user_preferences`. |
| `GET` | `/api/v1/student/account/security-summary` | `STUDENT` | Active sessions summary (`authService.getUserSessionsSummary`). |
| `POST` | `/api/v1/student/account/security/change-password` | `STUDENT` | Change password (`authService.changeUserPassword`) + audit log. |
| `GET` | `/api/v1/student/account/sessions` | `STUDENT` | Active sessions list. |

---

### 4.7 Communication *(PLANNED / POLICY-GATED — NOT MOUNTED)*

Endpoints `/api/v1/student/conversations*` and `/api/v1/student/messages/:messageId/report` are **deferred** until school safeguarding, recipient allowlists, moderation, and retention rules are approved (`SE-DEC-07`).

---

## 5. Standard Error Codes

| HTTP | Code | When Returned |
|---|---|---|
| `400` | `VALIDATION_ERROR` | Strict Zod validation failure (missing/invalid/unknown fields, including client `studentId` in strict schemas). |
| `401` | `AUTH_TOKEN_MISSING` / `AUTH_TOKEN_INVALID` / `AUTH_TOKEN_EXPIRED` / `AUTH_ACCOUNT_INACTIVE` | Missing, malformed, expired, revoked, or inactive user/school JWT. |
| `403` | `ROLE_ACCESS_DENIED` | Non-student calling student route or student calling teacher/admin route. |
| `403` | `CLIENT_TENANT_OVERRIDE` | Client supplied `schoolId` / `x-school-id` in headers, query, params, or body. |
| `403` | `LESSON_ACCESS_DENIED` | Published lesson exists in school but is outside student's permitted enrollment scope. |
| `403` | `RESULTS_NOT_RELEASED` | Student attempted to view unreleased assessment summary. |
| `403` | `STUDENT_NOT_ENROLLED` / `PARTICIPANT_NOT_ADMITTED` / `PARTICIPANT_REMOVED` | Student ineligible for live classroom session or waiting room. |
| `404` | `RESOURCE_NOT_FOUND` | Missing resource, cross-tenant resource, unpublished draft lesson, or another student's private record. |
| `409` | `PROGRESS_VERSION_CONFLICT` / `PROFILE_VERSION_CONFLICT` / `IDEMPOTENCY_CONFLICT` | Stale version or conflicting idempotent replay. |
| `422` | `INVALID_PROGRESS_TARGET` | Stage/block ID does not belong to authorized published lesson version or is `TEACHER`-only. |
| `429` | `RATE_LIMIT_EXCEEDED` | Rate limiter threshold exceeded. |
