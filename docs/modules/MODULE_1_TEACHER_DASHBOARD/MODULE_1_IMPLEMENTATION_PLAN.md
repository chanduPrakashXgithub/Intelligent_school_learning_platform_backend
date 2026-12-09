# Module 1 — Teacher Dashboard: Detailed Implementation Plan & Architecture Review

> **Document Status**: Authoritative Technical Planning Specification  
> **Target Audience**: Lead Engineer, Backend Developers, Technical Reviewers  
> **Platform Version**: v1.0.0-alpha  
> **Module Type**: Read-Oriented Aggregation Layer (Modular Monolith)

---

## 1. Executive Summary

Module 1 (**Teacher Dashboard**) serves as the daily operational cockpit for educators in the School Learning Platform. It aggregates real-time academic commitments, today's teaching timetable, upcoming lesson preparation items, pending evaluation tasks, and urgent school alerts into a single, unified workspace.

### Core Architectural Mandate
In strict accordance with the platform's modular monolith principles:
- **Zero New Core Database Tables**: The dashboard module owns **no private relational business entities** in Phase 1. It operates strictly as a read-oriented projection over authoritative platform domain modules (Timetable, Teaching Studio, Assessment Management, Notification Service, and User Management).
- **Server-Authoritative Identity**: The teacher's identity (`teacherId`) and institutional boundary (`schoolId`) are derived exclusively from the cryptographically verified JWT token established in Module 0. Client-supplied tenant or user identifiers are completely ignored or rejected.
- **Resilient Aggregation**: Partial service degradation in non-critical upstream modules (e.g., temporary notification service unavailability) will degrade gracefully, returning available timetable and task metrics with explicit source status annotations (`"UNAVAILABLE"`), rather than failing the entire dashboard.

---

## 2. Module Objective

The objective of Module 1 is to provide a high-performance, secure, and aggregated REST API that allows authenticated teachers to immediately answer five critical daily questions upon logging in:
1. *What is my schedule for today?* (Ordered class sessions, room allocations, subjects, and completion statuses).
2. *What is my teaching workload in the coming days?* (Upcoming classes and scheduled lessons).
3. *What pending responsibilities require my immediate attention?* (Submissions awaiting grading and draft lessons).
4. *Are there urgent alerts or announcements?* (Unread system notices and class messages).
5. *What are my overall teaching metrics for the active academic year?* (Completed classes, pending tasks, draft lessons).

---

## 3. Architecture Overview

```
                                  Client Request
                       GET /api/v1/teacher/dashboard
                                        │
                                        ▼
 ┌─────────────────────────────────────────────────────────────────────────────┐
 │                         Global Middleware Pipeline                          │
 │  [requestIdMiddleware] ➔ [authenticate] ➔ [tenantContext] ➔ [authorizeRole] │
 └──────────────────────────────────────┬──────────────────────────────────────┘
                                        │
                                        ▼
 ┌─────────────────────────────────────────────────────────────────────────────┐
 │                         Teacher Dashboard Controller                        │
 │         Extracts: req.user (teacherId, schoolId), req.validated.query       │
 └──────────────────────────────────────┬──────────────────────────────────────┘
                                        │
                                        ▼
 ┌─────────────────────────────────────────────────────────────────────────────┐
 │                           Dashboard Aggregator                              │
 │                 src/modules/teacher-dashboard/dashboard.service.js          │
 └──────┬───────────────────┬───────────────────┬───────────────────┬──────────┘
        │                   │                   │                   │
        │ (Parallel Fetch)  │ (Parallel Fetch)  │ (Parallel Fetch)  │ (Parallel Fetch)
        ▼                   ▼                   ▼                   ▼
 ┌──────────────┐    ┌──────────────┐    ┌──────────────┐    ┌──────────────┐
 │  Timetable   │    │   Teaching   │    │  Assessment  │    │ Notification │
 │   Adapter    │    │Studio Adapter│    │   Adapter    │    │   Adapter    │
 └──────┬───────┘    └──────┬───────┘    └──────┬───────┘    └──────┬───────┘
        │                   │                   │                   │
        ▼                   ▼                   ▼                   ▼
 ┌──────────────┐    ┌──────────────┐    ┌──────────────┐    ┌──────────────┐
 │  Timetable   │    │   Lessons    │    │ Assessments  │    │Notifications │
 │   Entities   │    │  & Versions  │    │ & Submissions│    │  & Alerts    │
 └──────────────┘    └──────────────┘    └──────────────┘    └──────────────┘
```

The service layer implements **Parallel Aggregation** using `Promise.allSettled()`. This guarantees that an outage in a non-essential upstream dependency (such as the notification service) does not cause the core timetable or task panels to fail.

---

## 4. Existing Foundation Components Reused from Module 0

Module 1 directly imports and reuses the hardened infrastructure established in [Module 0](file:///E:/School_Learning_platform/backend/docs/modules/MODULE_0_SHARED_BACKEND_FOUNDATION/MODULE_0_OVERVIEW.md):

1. **Authentication Gateway** ([authenticate.middleware.js](file:///E:/School_Learning_platform/backend/src/middlewares/authenticate.middleware.js)):
   - Verifies JWT (HS256) signature, issuer, and audience.
   - Confirms user and school active status in MySQL.
   - Populates `req.user = { userId, schoolId, role: 'TEACHER', teacherId }`.
2. **School Tenant Isolation** ([tenant-context.middleware.js](file:///E:/School_Learning_platform/backend/src/middlewares/tenant-context.middleware.js)):
   - Binds `req.context.schoolId` strictly from token claims.
   - Scans and rejects any client-supplied `schoolId` parameter with HTTP 403 `CLIENT_TENANT_OVERRIDE`.
3. **Role Authorization** ([authorize.middleware.js](file:///E:/School_Learning_platform/backend/src/middlewares/authorize.middleware.js)):
   - Restricts dashboard endpoints via `authorizeRole(USER_ROLES.TEACHER)`.
4. **Standardized Response Helper** ([response.js](file:///E:/School_Learning_platform/backend/src/core/http/response.js)):
   - Serializes output into `{ success: true, data: ..., meta: { requestId }, error: null }`.
5. **Centralized Error Interceptor** ([error-handler.middleware.js](file:///E:/School_Learning_platform/backend/src/middlewares/error-handler.middleware.js)):
   - Catches domain exceptions (`AppError`, `NotFoundError`, `ForbiddenError`) and formats standardized error envelopes.
6. **Request Validation** ([validate.middleware.js](file:///E:/School_Learning_platform/backend/src/middlewares/validate.middleware.js)):
   - Executes Zod schema validation across query parameters (`date`, `upcomingDays`, `limit`, `page`).
7. **Database Connection Pool** ([pool.js](file:///E:/School_Learning_platform/backend/src/core/database/pool.js), [query.js](file:///E:/School_Learning_platform/backend/src/core/database/query.js)):
   - Executes parameterized SQL prepared statements via `executeQuery(sql, params)`.

---

## 5. Feature Breakdown (TD-01 to TD-10)

### TD-01 — Dashboard Overview (Metrics Aggregation)
- **Objective**: Deliver consolidated numerical metrics summarizing the teacher's immediate workload.
- **Metric Definitions**:
  1. `todayClasses`: Total applicable timetable slots scheduled for the selected school date (excluding cancelled slots).
  2. `completedClasses`: Classes where a live delivery session was completed for the selected date.
  3. `upcomingClasses`: Uncompleted timetable slots scheduled for the remainder of today and the upcoming period.
  4. `pendingTasks`: Total active tasks assigned to the teacher (grading + lesson preparation).
  5. `unreadNotifications`: Count of unread alerts addressed to the teacher.
  6. `draftLessons`: Total unfinalized lesson drafts authored by the teacher in Teaching Studio.
  7. `pendingGrading`: Count of student assessment submissions awaiting grading by the teacher.
- **Aggregation Strategy**: Direct SQL `COUNT()` aggregation scoped by `(school_id, teacher_id)`. Never load raw rows into memory to count them in Node.js.
- **Zero vs Unavailable Rule**: If a source module fails or is unavailable, its metric must return `null` and its source state must be marked `"UNAVAILABLE"`. It must **never** return a misleading `0`.

### TD-02 — Today's Classes
- **Objective**: Retrieve the teacher's scheduled teaching timetable for the current school day.
- **Authoritative Source**: Timetable Module (`timetable_entries` / timetable service).
- **Timezone Resolution**: Input date is resolved in the school's configured timezone (`schools.timezone`, default: `Asia/Kolkata`).
- **Session Status Classification**:
  - `SCHEDULED`: Timetable slot exists; start time is in the future.
  - `IN_PROGRESS`: Scheduled start time has arrived and session is active.
  - `COMPLETED`: Teacher completed the live classroom session.
  - `CANCELLED`: Timetable slot marked cancelled by administrative exception.
- **Ordering**: Ascending by `startsAt` time.

### TD-03 — Upcoming Lessons
- **Objective**: Display lessons scheduled for delivery or in active preparation within the next $N$ days (default: 7 days).
- **Authoritative Source**: Teaching Studio (`lessons`, `lesson_versions`, `lesson_schedules`).
- **Status Filter**: Distinguish working `DRAFT` versions from immutable published `PUBLISHED` versions.
- **Pagination**: Bounded pagination (`limit: 10`, max: 50).

### TD-04 — Pending Work (Normalized Task Queue)
- **Objective**: Consolidate disparate actionable items into a single, predictable task feed.
- **Task Categorization**:
  - `ASSESSMENT_GRADING`: Student assessment submissions awaiting manual rubric grading.
  - `LESSON_PREPARATION`: Scheduled upcoming classes that currently lack an attached published lesson version.
  - `ADMIN_NOTICE`: Mandatory administrative acknowledgement tasks.
- **Normalized Contract**:
  ```json
  {
    "publicId": "task-uuid",
    "title": "Grade Class 8A Mathematics Mid-Term",
    "category": "ASSESSMENT_GRADING",
    "sourceModule": "ASSESSMENT",
    "dueAt": "2026-11-18T12:00:00.000Z",
    "priority": "HIGH",
    "status": "OPEN",
    "actionPath": "/teacher/assessments/midterm-1/submissions"
  }
  ```
- **Security Rule**: `actionPath` must always be constructed from an allowlisted internal route map, never from raw untrusted user input.

### TD-05 — Alerts & Notifications
- **Objective**: Display recent, high-priority notifications and alerts.
- **Authoritative Source**: Notification Service (`notifications`).
- **Filtering**: Recent unread notifications for the teacher, prioritized by severity (`URGENT`, `WARNING`, `INFO`).
- **Read State**: Does not mutate notification read states on dashboard load; mutation occurs only when the teacher clicks the notification.

### TD-06 — Quick Actions
- **Objective**: Provide rapid navigation shortcuts to frequent teacher workflows.
- **Architectural Decision**: Quick Actions require **0 new backend endpoints**. They are permission-aware frontend navigation routes defined in the UI design system:
  1. *Prepare Lesson* $\rightarrow$ `/teacher/studio/create`
  2. *Start Live Class* $\rightarrow$ `/teacher/classroom/start`
  3. *Review Grading* $\rightarrow$ `/teacher/assessments/grading`
  4. *View Timetable* $\rightarrow$ `/teacher/timetable`
- Backend responsibility is strictly to ensure the teacher's active assignments and role permit these capabilities.

### TD-07 — Consolidated Dashboard Summary
- **Objective**: Provide a high-performance, single-call HTTP endpoint: `GET /api/v1/teacher/dashboard`.
- **Composition**: Executes parallel reads for TD-01 (Summary), TD-02 (Today), TD-03 (Upcoming), TD-04 (Tasks), and TD-05 (Alerts).
- **Source Health Monitoring**: Emits a `sources` envelope indicating the operational health of each underlying domain:
  ```json
  "sources": {
    "timetable": "SUCCESS",
    "teachingStudio": "SUCCESS",
    "assessment": "SUCCESS",
    "notifications": "SUCCESS"
  }
  ```

### TD-08 — Dashboard Preferences
- **Evaluation**: The Product Requirements Document (PRD) confirms that for Phase 1 pilot deployment, all teachers share a uniform operational layout. Custom widget reordering, hiding, and resizing are out of scope.
- **Architectural Decision**: **DEFERRED**. Introducing a `teacher_dashboard_preferences` table in Phase 1 would create unnecessary schema bloat and premature optimization.

### TD-09 — Performance Optimization
- **Query Bounding**: All list queries enforce strict `LIMIT` bounds.
- **Set-Based Aggregation**: Metric counts execute indexed `COUNT()` queries; rows are never streamed into Node.js memory for counting.
- **Index Alignment**: Relies on composite indexes `(school_id, teacher_id, is_active)`.
- **Infrastructure Simplicity**: Redis caching is intentionally omitted for Phase 1. Database response times on indexed MySQL tables are sub-10ms for pilot school scale.

### TD-10 — Acceptance Testing Suite
- **Scope**: Comprehensive verification across Authentication, Authorization, Tenant Boundary Enforcement, Functional Aggregation, and Source Failure Resilience.

---

## 6. Data Ownership and Dependency Matrix

| Dashboard Feature | Authoritative Domain Owner | Consumed Relational Records | Module Status | Integration Strategy |
| :--- | :--- | :--- | :--- | :--- |
| **Welcome / Context** | User Management & Institution | `users`, `schools`, `academic_years` | **Implemented (Module 0)** | Direct indexed repository query |
| **Active Teaching Scope** | Teacher Assignment | `teacher_assignments`, `sections`, `classes` | **Implemented (Module 0)** | Direct indexed repository query |
| **Today's Timetable** | Timetable Module | `timetable_entries`, `timetable_exceptions` | *Pending (Module 6)* | Internal Timetable Adapter / Stub Interface |
| **Live Session Status** | Live Classroom | `classroom_sessions` | *Pending (Module 3)* | Live Classroom Adapter / Stub Interface |
| **Lesson Preparation** | Teaching Studio | `lessons`, `lesson_versions`, `lesson_schedules` | *Pending (Module 2)* | Teaching Studio Adapter / Stub Interface |
| **Pending Grading** | Assessment Management | `assessments`, `student_assessment_attempts` | *Pending (Module 5)* | Assessment Adapter / Stub Interface |
| **Alerts & Notices** | Notification Service | `notifications`, `announcements` | *Pending (Module 8)* | Notification Adapter / Stub Interface |

---

## 7. Database Schema Analysis

### Verified Existing Tables Reused in Module 1:
1. `schools`: Supplies `id`, `name`, `code`, and default timezone.
2. `academic_years`: Supplies active calendar year where `school_id = ? AND is_current = 1`.
3. `classes`: Grade level names (e.g., `Class 8`).
4. `sections`: Section letters (e.g., `Section A`).
5. `subjects`: Subject names (e.g., `Mathematics`).
6. `users`: Teacher name, email, and active status.
7. `teacher_assignments`: Teacher's authorized sections (`school_id, teacher_id, section_id, is_active = 1`).

### Target Schema for Upstream Dependencies (Documented for Interface Alignment):
- **Timetable (`timetable_entries`)**: Expected columns: `id, school_id, teacher_id, section_id, subject_id, day_of_week, start_time, end_time, room_name, is_active`.
- **Teaching Studio (`lessons`, `lesson_versions`)**: Expected columns: `id, school_id, teacher_id, subject_id, status (DRAFT/PUBLISHED), updated_at`.
- **Assessments (`assessments`, `student_assessment_attempts`)**: Expected columns: `id, school_id, teacher_id, section_id, status (SUBMITTED/GRADED)`.
- **Notifications (`notifications`)**: Expected columns: `id, school_id, user_id, title, category, priority, is_read, created_at`.

---

## 8. Expected API Design & Contracts

All endpoints reside under the authenticated `/api/v1/teacher/dashboard` path.

### 8.1 Primary Consolidated Endpoint: `GET /api/v1/teacher/dashboard`

- **Purpose**: Retrieve the consolidated dashboard payload in a single HTTP request.
- **Headers Required**: `Authorization: Bearer <JWT>`
- **Query Parameters**:
  - `date` (string, optional): ISO date `YYYY-MM-DD` (defaults to current date in school timezone).
  - `upcomingDays` (integer, optional, default: 7, min: 1, max: 30).
  - `taskLimit` (integer, optional, default: 10, min: 1, max: 50).
  - `notificationLimit` (integer, optional, default: 5, min: 1, max: 20).

#### Response Schema (HTTP 200 OK):
```json
{
  "success": true,
  "data": {
    "teacher": {
      "id": "3",
      "name": "Pilot Teacher",
      "email": "teacher@pilotschool.example"
    },
    "schoolTimezone": "Asia/Kolkata",
    "academicYear": {
      "id": "1",
      "name": "2026-2027"
    },
    "summary": {
      "todayClasses": 3,
      "completedClasses": 1,
      "upcomingClasses": 2,
      "pendingTasks": 4,
      "unreadNotifications": 2,
      "draftLessons": 1,
      "pendingGrading": 3
    },
    "todayClasses": [
      {
        "scheduleId": "sched-101",
        "subject": "Mathematics",
        "class": "Class 8",
        "section": "A",
        "room": "Room 204",
        "startsAt": "2026-11-16T03:30:00.000Z",
        "endsAt": "2026-11-16T04:15:00.000Z",
        "scheduleStatus": "SCHEDULED",
        "sessionStatus": null
      }
    ],
    "upcomingClasses": [],
    "tasks": [
      {
        "publicId": "task-grading-1",
        "title": "Grade Class 8A Math Quiz 1",
        "category": "ASSESSMENT_GRADING",
        "sourceModule": "ASSESSMENT",
        "dueAt": "2026-11-18T12:00:00.000Z",
        "priority": "HIGH",
        "status": "OPEN",
        "actionPath": "/teacher/assessments/1/submissions"
      }
    ],
    "notifications": [
      {
        "id": "notif-1",
        "title": "Staff meeting scheduled for 4:00 PM",
        "category": "ANNOUNCEMENT",
        "priority": "INFO",
        "isRead": false,
        "createdAt": "2026-11-16T08:00:00.000Z"
      }
    ],
    "generatedAt": "2026-11-16T15:20:00.000Z",
    "sources": {
      "timetable": "SUCCESS",
      "teachingStudio": "SUCCESS",
      "assessment": "SUCCESS",
      "notifications": "SUCCESS"
    }
  },
  "meta": {
    "requestId": "48af4820-aebd-4acc-8918-0689d1c6b527"
  },
  "error": null
}
```

### 8.2 Supporting Modular Endpoints

1. `GET /api/v1/teacher/dashboard/today`
   - *Query*: `date=YYYY-MM-DD`
   - *Returns*: Complete list of timetable occurrences for the requested date.
2. `GET /api/v1/teacher/dashboard/upcoming`
   - *Query*: `fromDate=YYYY-MM-DD&days=7&page=1&limit=20`
   - *Returns*: Paginated upcoming teaching commitments.
3. `GET /api/v1/teacher/dashboard/pending-work`
   - *Query*: `category=ASSESSMENT_GRADING&priority=HIGH&page=1&limit=20`
   - *Returns*: Normalized list of pending tasks.
4. `GET /api/v1/teacher/dashboard/alerts`
   - *Query*: `unreadOnly=true&page=1&limit=20`
   - *Returns*: Paginated list of notifications and alerts.

---

## 9. Proposed Backend Architecture

```
backend/src/modules/teacher-dashboard/
├── dashboard.routes.js          # Route declarations & middleware binding
├── dashboard.controller.js      # HTTP request parsing & ApiResponse formatting
├── dashboard.service.js         # Parallel aggregation orchestrator (Promise.allSettled)
├── dashboard.repository.js      # Direct SQL queries on users, schools, academic_years, assignments
├── dashboard.validator.js       # Zod schemas for query parameters
└── adapters/                    # Decoupled upstream domain adapters
    ├── timetable.adapter.js     # Timetable module integration contract
    ├── studio.adapter.js        # Teaching Studio module integration contract
    ├── assessment.adapter.js    # Assessment module integration contract
    └── notification.adapter.js  # Notification service integration contract
```

### Decoupled Adapter Pattern
Because Modules 2, 3, 5, 6, and 8 have not been implemented yet, the dashboard uses **Domain Adapters**:
- Each adapter defines the precise interface required by the dashboard.
- In Phase 1, the adapter checks if the underlying database table exists:
  - If the table exists, it executes the real query.
  - If the table does not yet exist, it returns a gracefully degraded state (`status: "UNAVAILABLE"` or safe default) without crashing the application.
- When an upstream module is implemented later, **zero lines of dashboard controller or route code need to be modified**; only the adapter implementation is wired to the new module's service.

---

## 10. File-by-File Implementation Plan

### 10.1 New Files to Create

| File Path | Responsibility | Key Exports / Functions |
| :--- | :--- | :--- |
| `src/modules/teacher-dashboard/dashboard.routes.js` | Express router registering endpoints | Master dashboard router mounted to `/api/v1/teacher/dashboard` |
| `src/modules/teacher-dashboard/dashboard.controller.js` | Request extraction & response dispatch | `getDashboardSummary`, `getTodayClasses`, `getUpcomingClasses`, `getPendingWork`, `getAlerts` |
| `src/modules/teacher-dashboard/dashboard.service.js` | Parallel aggregation & failure tolerance | `assembleDashboard()`, `aggregateMetrics()`, `resolveSchoolTimezone()` |
| `src/modules/teacher-dashboard/dashboard.repository.js` | Data queries for existing platform records | `getTeacherContext()`, `getActiveAcademicYear()`, `getAssignedSections()` |
| `src/modules/teacher-dashboard/dashboard.validator.js` | Input validation schemas | `dashboardQuerySchema`, `todayQuerySchema`, `upcomingQuerySchema` |
| `src/modules/teacher-dashboard/adapters/timetable.adapter.js` | Timetable data integration | `getTeacherSchedule(schoolId, teacherId, date)` |
| `src/modules/teacher-dashboard/adapters/studio.adapter.js` | Teaching Studio integration | `getLessonPreparationSummary(schoolId, teacherId)` |
| `src/modules/teacher-dashboard/adapters/assessment.adapter.js` | Assessment & grading integration | `getPendingGradingTasks(schoolId, teacherId)` |
| `src/modules/teacher-dashboard/adapters/notification.adapter.js`| Notification service integration | `getTeacherAlerts(schoolId, userId, limit)` |
| `test/dashboard.test.js` | Automated test suite for Module 1 | Comprehensive test cases covering auth, tenancy, aggregation |

### 10.2 Existing Files to Modify (Zero Breaking Changes)

| File Path | Required Modification | Rationale |
| :--- | :--- | :--- |
| `src/routes/v1/index.js` | Mount dashboard router: `router.use("/teacher/dashboard", dashboardRoutes);` | Exposes Module 1 endpoints under `/api/v1` namespace |
| `package.json` | Add `test/dashboard.test.js` to `npm test` script | Includes dashboard tests in continuous automated verification |

---

## 11. SQL Query and Aggregation Strategy

### Query 1: Active Teacher Context & Academic Year
```sql
SELECT 
    u.id AS teacher_id,
    u.name AS teacher_name,
    u.email AS teacher_email,
    s.id AS school_id,
    s.name AS school_name,
    COALESCE(s.timezone, 'Asia/Kolkata') AS school_timezone,
    ay.id AS academic_year_id,
    ay.name AS academic_year_name
FROM users u
INNER JOIN schools s ON s.id = u.school_id
LEFT JOIN academic_years ay ON ay.school_id = s.id AND ay.is_current = 1
WHERE u.id = ? 
  AND u.school_id = ? 
  AND u.is_active = 1
LIMIT 1;
```

### Query 2: Teacher's Active Assigned Sections
```sql
SELECT 
    ta.section_id,
    c.name AS class_name,
    sec.name AS section_name
FROM teacher_assignments ta
INNER JOIN sections sec ON sec.id = ta.section_id AND sec.school_id = ta.school_id
INNER JOIN classes c ON c.id = sec.class_id AND c.school_id = sec.school_id
WHERE ta.school_id = ?
  AND ta.teacher_id = ?
  AND ta.is_active = 1
  AND (ta.start_date IS NULL OR ta.start_date <= CURRENT_DATE)
  AND (ta.end_date IS NULL OR ta.end_date >= CURRENT_DATE);
```

---

## 12. Authentication, Authorization & Tenant Isolation Flow

```
1. Request arrives with Authorization: Bearer <JWT>
2. authenticate middleware:
   - Verifies JWT signature (HS256)
   - Checks users.is_active = 1 and schools.is_active = 1 in MySQL
   - Sets req.user = { userId: "3", schoolId: "1", role: "TEACHER", teacherId: "3" }
3. tenantContext middleware:
   - Validates that client did NOT supply schoolId in headers, query, or body
   - Sets req.context = { schoolId: "1" }
4. authorizeRole(USER_ROLES.TEACHER) middleware:
   - Ensures req.user.role === 'TEACHER' (returns 403 otherwise)
5. Dashboard Service execution:
   - Queries MySQL strictly with WHERE school_id = req.context.schoolId AND teacher_id = req.user.teacherId
   - Zero possibility of cross-teacher or cross-school leakage
```

---

## 13. Implementation Sequence & Staged Work Breakdown

```
Stage A: Requirements & Adapter Contracts
   ├── Task 1.1: Finalize integration contracts for Timetable, Studio, Assessment, and Notifications
   └── Task 1.2: Establish dashboard validator schemas (Zod)

Stage B: Data Layer & Core Service
   ├── Task 1.3: Implement dashboard.repository.js for user, school, academic year, and assignments
   ├── Task 1.4: Implement decoupled domain adapters with graceful degradation
   └── Task 1.5: Implement dashboard.service.js with Promise.allSettled parallel aggregation

Stage C: HTTP Controllers & Route Integration
   ├── Task 1.6: Implement dashboard.controller.js with standardized ApiResponse serialization
   ├── Task 1.7: Register routes in dashboard.routes.js with complete middleware stack
   └── Task 1.8: Mount dashboard routes in src/routes/v1/index.js

Stage D: Testing & Verification
   ├── Task 1.9: Write test/dashboard.test.js (Unit, auth, tenant isolation, and HTTP contracts)
   └── Task 1.10: Run full npm test suite and verify 0 regressions
```

---

## 14. Unresolved Decisions & Open Decisions

| Dimension | Question | Why It Matters | Recommended Default | Consequences of Alternative |
| :--- | :--- | :--- | :--- | :--- |
| **Upcoming Time Window** | How many days should the upcoming classes and lessons widget display? | Balances operational visibility against payload size. | **7 days** (`upcomingDays=7`, max: 30) | A 30-day window increases query time; a 1-day window duplicates the "Today" widget. |
| **School Timezone Source** | How is the school timezone resolved if `schools.timezone` column is not in Phase 0 schema? | Prevents date calculation drift across local midnight. | Fallback to **`Asia/Kolkata`** in repository query until timezone column is added. | Hardcoded UTC would cause morning classes (e.g. 9:00 AM IST) to appear on the wrong date. |
| **Missing Module Behavior** | How should the dashboard behave when upstream tables (e.g. `timetable_entries`) do not exist yet? | Allows Module 1 to be implemented and tested without waiting for all 10 modules. | **Graceful adapter stub**: return empty array and mark `sources.<module> = "UNAVAILABLE"`. | Failing the whole dashboard prevents testing; creating dummy tables creates schema clutter. |
| **Dashboard Preferences** | Should teachers be able to customize, hide, or reorder widgets? | Scope management. | **DEFERRED** (Phase 10). Standard cockpit for all teachers in Phase 1. | Designing preference tables now violates the "No New Core Tables" rule. |

---

## 15. Acceptance Criteria

Before Module 1 can be considered complete:
1. `GET /api/v1/teacher/dashboard` returns HTTP 200 with standard response envelope for an authenticated teacher.
2. Unauthenticated requests return HTTP 401 (`AUTH_TOKEN_MISSING` / `AUTH_TOKEN_INVALID`).
3. Non-teacher roles (e.g. Student) receive HTTP 403 (`ROLE_ACCESS_DENIED`).
4. Attempting to supply `?schoolId=999` returns HTTP 403 (`CLIENT_TENANT_OVERRIDE`).
5. A teacher only receives timetable entries and tasks matching their authenticated `teacher_id` and assigned sections.
6. If an upstream dependency fails, the dashboard returns surviving sections and marks the failed source as `"UNAVAILABLE"`.
7. `npm test` executes cleanly with all existing and new dashboard tests passing.
8. Zero new core database tables are introduced for the dashboard.

---

## 16. Architecture Review Verdict

$$\mathbf{VERDICT: \quad APPROVED \quad FOR \quad IMPLEMENTATION}$$

The architecture and requirements for **Module 1 — Teacher Dashboard** are fully defined, compliant with Module 0 foundations, strictly isolated by school tenancy, and ready for you to implement.
