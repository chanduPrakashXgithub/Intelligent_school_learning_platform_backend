# Module 1 — Teacher Dashboard: Developer Implementation Sequence

> **Document Status**: Authoritative Developer Task Sequence  
> **Workflow Stage**: Implementation Planning (Stage A to E)

---

## Stage A: Validation Schemas & Adapter Interfaces
* **Objective**: Define input contracts and decoupled integration adapter interfaces.
* **Tasks**:
  1. Create `src/modules/teacher-dashboard/dashboard.validator.js`:
     - Define `dashboardQuerySchema` validating `date` (YYYY-MM-DD), `upcomingDays` (1–30), `taskLimit` (1–50), `notificationLimit` (1–20).
     - Define `todayQuerySchema`, `upcomingQuerySchema`, `pendingWorkQuerySchema`, `alertsQuerySchema`.
  2. Create adapter stub files under `src/modules/teacher-dashboard/adapters/`:
     - `timetable.adapter.js`
     - `studio.adapter.js`
     - `assessment.adapter.js`
     - `notification.adapter.js`
* **Dependencies**: Module 0 (`Zod`, constants).
* **Completion Criteria**: Validator schemas pass unit tests; adapters export stub methods returning graceful fallback objects.

---

## Stage B: Repository & Base Context Queries
* **Objective**: Build direct database queries retrieving teacher display info, school timezone, active academic year, and active section assignments.
* **Tasks**:
  1. Create `src/modules/teacher-dashboard/dashboard.repository.js`:
     - Implement `getTeacherProfileAndSchool(schoolId, teacherId)`.
     - Implement `getActiveAcademicYear(schoolId)`.
     - Implement `getTeacherAssignedSections(schoolId, teacherId)`.
* **Dependencies**: Module 0 (`executeQuery`, MySQL connection pool).
* **Completion Criteria**: Repository functions return correct records for pilot teacher `teacher@pilotschool.example` (id 3) in School 1.

---

## Stage C: Aggregation Service & Resilient Composition
* **Objective**: Implement parallel execution logic using `Promise.allSettled()` and metric calculation.
* **Tasks**:
  1. Create `src/modules/teacher-dashboard/dashboard.service.js`:
     - Implement `assembleDashboard(params)`.
     - Implement individual feature fetchers (`getTodaySchedule`, `getUpcomingSchedule`, `getPendingTasks`, `getAlerts`).
     - Implement source health status mapping (`SUCCESS`, `UNAVAILABLE`, `PARTIAL`).
* **Dependencies**: Stage A & Stage B.
* **Completion Criteria**: Unit test confirms that a rejected adapter promise does not crash `assembleDashboard()`, but marks `sources.<module> = "UNAVAILABLE"`.

---

## Stage D: Controllers, Routing & Application Mounting
* **Objective**: Expose REST endpoints under `/api/v1/teacher/dashboard`.
* **Tasks**:
  1. Create `src/modules/teacher-dashboard/dashboard.controller.js`:
     - Implement controller handlers with `ApiResponse.success(res, data)`.
  2. Create `src/modules/teacher-dashboard/dashboard.routes.js`:
     - Apply middleware chain: `authenticate`, `tenantContext`, `authorizeRole(USER_ROLES.TEACHER)`, `validate(schema)`.
     - Register `GET /`, `GET /today`, `GET /upcoming`, `GET /pending-work`, `GET /alerts`.
  3. Mount in `src/routes/v1/index.js`:
     - Add `router.use("/teacher/dashboard", dashboardRoutes);`.
* **Dependencies**: Stage C, Module 0 router.
* **Completion Criteria**: Starting the server allows HTTP calls to `/api/v1/teacher/dashboard`.

---

## Stage E: Comprehensive Automated Testing & Verification
* **Objective**: Implement end-to-end test suite verifying all acceptance criteria.
* **Tasks**:
  1. Create `test/dashboard.test.js`:
     - Test unauthenticated request returns 401 `AUTH_TOKEN_MISSING`.
     - Test student role returns 403 `ROLE_ACCESS_DENIED`.
     - Test client tenant override `?schoolId=999` returns 403 `CLIENT_TENANT_OVERRIDE`.
     - Test valid teacher login returns 200 OK with expected JSON structure.
     - Test query parameter validation rejects invalid date strings with 400 `VALIDATION_ERROR`.
  2. Add `test/dashboard.test.js` to `package.json` `"test"` script.
  3. Run `npm test` and verify all tests pass.
* **Dependencies**: Stage D.
* **Completion Criteria**: 100% test pass rate with zero regressions on Module 0.
