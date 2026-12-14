# Student Experience — API Specification

> Status: Proposed contracts. Existing routes are identified separately; new routes must be implemented and tested before frontend integration.

## 1. API conventions

Base prefix: /api/v1

Successful and failed responses use the existing envelope:
{ success, data, meta: { requestId }, error }

Rules:
- BIGINT identifiers serialize as strings.
- Use ISO-8601 dates/timestamps.
- Paginated lists return page, limit, total, totalPages, hasNextPage and hasPreviousPage.
- Student identity comes only from req.user.userId.
- School context comes only from req.context.schoolId.
- Every endpoint uses strict Zod validation.
- All new student endpoints require authenticate, tenantContext and authorizeRole(STUDENT).

## 2. Existing student APIs — reuse

| Method | Path | Purpose |
|---|---|---|
| GET | /student/assessments | List own assessment assignments |
| GET | /student/assessments/:assignmentId | Assignment details |
| POST | /student/assessments/:assignmentId/attempts | Start eligible attempt |
| GET | /student/attempts/:attemptId/resume | Resume own attempt |
| PUT | /student/attempts/:attemptId/responses | Save own response |
| POST | /student/attempts/:attemptId/submit | Submit own attempt |
| GET | /student/attempts/:attemptId/summary | Own result summary subject to release |
| GET | /student/live-classroom/sessions | List eligible student sessions |
| POST | /student/live-classroom/sessions/:sessionId/join | Join eligible session |
| GET | /student/live-classroom/sessions/:sessionId/summary | Student-safe session summary |

Existing live classroom interaction routes also include student participation. Review the exact validators and service authorization before using them in the UI.

## 3. Proposed new endpoints

### 3.1 Enrollment

GET /student/enrollment

Response data:
- student: { userId, name }
- school: { schoolId, name, timezone }
- activeEnrollment: { enrollmentId, academicYearId, academicYearName, classId, className, sectionId, sectionName } or null
- previousEnrollments: limited historical enrollment summaries
- accessStatus: ACTIVE_ENROLLMENT | NO_ACTIVE_ENROLLMENT | ACCOUNT_RESTRICTED

### 3.2 Dashboard

GET /student/dashboard

Optional query: date (school-local YYYY-MM-DD; defaults to current school-local date).

Response data:
- student and active enrollment summary
- todayClasses[]
- upcomingClasses[]
- continueLearning: null or authorized lesson/progress summary
- upcomingAssessments[]
- liveSessions[]
- recentNotifications[]
- progressSummary
- sources: per-source AVAILABLE | PARTIAL | UNAVAILABLE
- generatedAt

No attendance percentage is included while the official attendance source is unavailable.

### 3.3 Learning catalogue

GET /student/learning/subjects

Response: subjects[] with subjectId, name, code, availableTopicCount and learningSummary.

GET /student/learning/subjects/:subjectId/topics

Response: topics[] with topicId, title, chapter, unit, availableLessonCount and progressState.

GET /student/learning/lessons

Query:
- subjectId optional positive integer string
- topicId optional positive integer string
- learningScope optional CURRENT | REVISION | UNLOCKED
- status optional NOT_STARTED | IN_PROGRESS | COMPLETED
- page default 1
- limit default 20, max 100

Response: lessons[] with lessonId, publishedVersionId, title, subject/topic summary, durationMinutes, learningScope, progressState and lastActivityAt; plus pagination.

GET /student/learning/lessons/:lessonId

Response:
- lesson identity and publishedVersionId
- title, description, durationMinutes
- objectives[]
- stages[] ordered by sortOrder
- each stage contains student-safe blocks[] ordered by sortOrder
- media references and safe presentation data
- progress summary

Never return draft versions, teacher-only blocks, speaker notes, answer keys or hidden slide content.

### 3.4 Learning progress

POST /student/learning/lessons/:lessonId/progress

Request:
- publishedVersionId (required)
- stageId (required for stage/block events)
- blockId (optional)
- position (optional structured location)
- eventType: STARTED | PROGRESS | STAGE_COMPLETED | COMPLETED
- clientEventId (required idempotency identifier)

The server validates that the student may access the lesson and that all supplied version/stage/block IDs belong to the authorized published version. Server time is authoritative. Client cannot submit masteryScore or completionPercentage.

GET /student/learning/resume

Response: most recently active eligible lesson, published version, saved stage/block/position and lastActivityAt; null if none.

### 3.5 Timetable

GET /student/timetable/day?date=YYYY-MM-DD
GET /student/timetable/week?date=YYYY-MM-DD
GET /student/timetable/month?year=YYYY&month=MM

Response:
- schoolTimezone
- date/window
- entries[] with schedule/occurrence identity, subject, teacher display name where permitted, room, startsAt, endsAt, status and safe lesson/live-session references
- calendar exceptions/holidays relevant to the enrolled section

No arbitrary sectionId filter may broaden access.

### 3.6 Progress

GET /student/progress/overview?from=YYYY-MM-DD&to=YYYY-MM-DD
GET /student/progress/subjects
GET /student/progress/topics/:topicId

Response includes:
- window and timezone
- subject/topic evidence summaries
- released assessment evidence only
- lesson progress only when the progress domain is implemented
- metrics with formulaKey, value, numerator, denominator, sampleSize, sufficiencyStatus and sourceAvailability
- unavailableReasons where applicable

No peer comparisons, teacher-only review queues or official attendance values.

### 3.7 Notifications and announcements

GET /student/notifications
GET /student/notifications/unread-count
GET /student/notifications/:notificationId
POST /student/notifications/:notificationId/read
POST /student/notifications/read-all
GET /student/announcements
GET /student/announcements/:announcementId
POST /student/announcements/:announcementId/acknowledge

All notification queries and mutations are scoped to authenticated recipient. Announcement queries evaluate school/class/section audience scope and expiry.

### 3.8 Profile and preferences

GET /student/profile
PATCH /student/profile
GET /student/preferences
PATCH /student/preferences

PATCH schemas must allow only explicitly approved student-editable fields. School-managed fields such as admission number, roll number, class, section and academic year are never writable by students.

### 3.9 Communication — policy gated

GET /student/conversations
POST /student/conversations
GET /student/conversations/:conversationId
GET /student/conversations/:conversationId/messages
POST /student/conversations/:conversationId/messages
POST /student/conversations/:conversationId/read
POST /student/messages/:messageId/report

Do not mount these routes until school safeguarding policy, authorized recipient rules, moderation, reporting and retention are approved.

## 4. Standard error codes

| HTTP | Code | Meaning |
|---|---|---|
| 401 | AUTH_TOKEN_MISSING / AUTH_TOKEN_INVALID | Authentication required/invalid |
| 403 | ROLE_ACCESS_DENIED | Non-student role |
| 403 | CLIENT_TENANT_OVERRIDE | Client attempted to choose tenant |
| 403 | ENROLLMENT_REQUIRED | Feature requires active enrollment |
| 403 | LESSON_ACCESS_DENIED | Lesson outside student scope |
| 404 | RESOURCE_NOT_FOUND | Missing or cross-tenant resource |
| 409 | PROGRESS_VERSION_CONFLICT | Progress refers to stale/invalid published version |
| 409 | IDEMPOTENCY_CONFLICT | Same idempotency key reused with different payload |
| 403 | RESULTS_NOT_RELEASED | Result release policy has not permitted access |
| 403 | ATTEMPT_NOT_ELIGIBLE | Assignment/attempt not available to student |
| 429 | RATE_LIMIT_EXCEEDED | Request rate exceeded |

## 5. Contract verification requirements

Before frontend consumption:
- Match every response to the actual service return shape.
- Validate all route parameters and query fields with strict Zod schemas.
- Confirm student identity is never accepted as caller-supplied input.
- Confirm tenant and enrollment scope in repository queries.
- Add contract tests for both success and negative authorization paths.
- Update this document if actual route paths differ.
