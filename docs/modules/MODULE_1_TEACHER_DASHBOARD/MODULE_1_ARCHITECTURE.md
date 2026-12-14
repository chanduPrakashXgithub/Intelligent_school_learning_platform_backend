# Module 1 — Teacher Dashboard: Backend Architecture & Service Design

> **Document Status**: Authoritative Architecture Specification  
> **Pattern**: Read-Oriented Aggregation Layer (Modular Monolith)  
> **Module Location (`src/modules/teacher/`)**: Teacher Dashboard routes, controller, service, validator, repository, helpers, and adapters reside under `src/modules/teacher/` and are exported via `src/modules/teacher/index.js` (see [BACKEND_MODULE_STRUCTURE.md](../../architecture/BACKEND_MODULE_STRUCTURE.md)).

---

## 1. Architectural Philosophy

The Teacher Dashboard operates as a **read-oriented projection service**. It does not own core database tables or mutate operational business records. Instead, it aggregates data across multiple authoritative domains and presents a unified summary tailored to the authenticated teacher.

```
                  ┌────────────────────────────────────────┐
                  │      Express Router: /teacher/dashboard │
                  └───────────────────┬────────────────────┘
                                      │
                                      ▼
                  ┌────────────────────────────────────────┐
                  │      Teacher Dashboard Controller      │
                  └───────────────────┬────────────────────┘
                                      │
                                      ▼
                  ┌────────────────────────────────────────┐
                  │       Dashboard Aggregation Service    │
                  └──────┬────────────┬────────────┬───────┘
                         │            │            │
            ┌────────────┘            │            └────────────┐
            ▼                         ▼                         ▼
┌───────────────────────┐ ┌───────────────────────┐ ┌───────────────────────┐
│  Dashboard Repository │ │   Timetable Adapter   │ │ Assessment / Studio   │
│  (Existing Records:   │ │  (Schedule & Slot     │ │ (Lessons & Grading    │
│  Users, Assignments)  │ │   Occurrences)        │ │  Tasks)               │
└───────────────────────┘ └───────────────────────┘ └───────────────────────┘
```

---

## 2. Layered Responsibilities

### 2.1 Routes (`dashboard.routes.js`)
- Declares endpoints under `/api/v1/teacher/dashboard`.
- Chains the mandatory middleware pipeline:
  1. `authenticate`: Verifies JWT; loads `req.user`.
  2. `tenantContext`: Enforces server-authoritative `req.context.schoolId`.
  3. `authorizeRole(USER_ROLES.TEACHER)`: Restricts access to teachers.
  4. `validate(schema)`: Validates query parameters.
- Dispatches requests to controller handler functions.

### 2.2 Controller (`dashboard.controller.js`)
- Extracts validated parameters from `req.validated.query`.
- Extracts authenticated identity from `req.user.teacherId` and `req.context.schoolId`.
- Calls the corresponding service method.
- Returns standardized output using `ApiResponse.success(res, data)`.
- Handles exceptions by forwarding them to Express `next(error)`.

### 2.3 Service (`dashboard.service.js`)
- Coordinates the parallel execution of data retrieval across domain adapters using `Promise.allSettled()`.
- Calculates metric summaries (`todayClasses`, `completedClasses`, `upcomingClasses`, etc.).
- Maps domain statuses (`SUCCESS`, `UNAVAILABLE`, `PARTIAL`) to the response `sources` object.
- Formats normalized task items and notification previews.

### 2.4 Repository (`dashboard.repository.js`)
- Executes direct parameterized SQL queries against existing database tables (`users`, `schools`, `academic_years`, `teacher_assignments`).
- Enforces `WHERE school_id = ?` on every query.

### 2.5 Domain Adapters (`adapters/*.adapter.js`)
- Encapsulates integration contracts with external modules (Timetable, Studio, Assessment, Notification).
- Isolates dashboard logic from upstream schema changes.
- Implements graceful fallback when upstream tables or modules are not yet installed.

---

## 3. Resilient Aggregation Pattern (`Promise.allSettled`)

```javascript
export async function assembleDashboard({ schoolId, teacherId, date, upcomingDays, taskLimit, notificationLimit }) {
    // 1. Fetch local base context (Must succeed)
    const context = await getTeacherBaseContext(schoolId, teacherId);

    // 2. Fetch independent widgets in parallel
    const [timetableResult, studioResult, assessmentResult, notificationResult] = await Promise.allSettled([
        timetableAdapter.getDailySchedule(schoolId, teacherId, date),
        studioAdapter.getLessonPreparationSummary(schoolId, teacherId),
        assessmentAdapter.getPendingGradingTasks(schoolId, teacherId, taskLimit),
        notificationAdapter.getTeacherAlerts(schoolId, teacherId, notificationLimit)
    ]);

    // 3. Assemble payload and annotate source statuses
    const sources = {
        timetable: timetableResult.status === 'fulfilled' ? 'SUCCESS' : 'UNAVAILABLE',
        teachingStudio: studioResult.status === 'fulfilled' ? 'SUCCESS' : 'UNAVAILABLE',
        assessment: assessmentResult.status === 'fulfilled' ? 'SUCCESS' : 'UNAVAILABLE',
        notifications: notificationResult.status === 'fulfilled' ? 'SUCCESS' : 'UNAVAILABLE'
    };

    return {
        teacher: context.teacher,
        schoolTimezone: context.schoolTimezone,
        academicYear: context.academicYear,
        summary: computeMetrics({ timetableResult, studioResult, assessmentResult, notificationResult }),
        todayClasses: timetableResult.status === 'fulfilled' ? timetableResult.value.items : [],
        upcomingClasses: [],
        tasks: assessmentResult.status === 'fulfilled' ? assessmentResult.value.tasks : [],
        notifications: notificationResult.status === 'fulfilled' ? notificationResult.value.items : [],
        generatedAt: new Date().toISOString(),
        sources
    };
}
```
