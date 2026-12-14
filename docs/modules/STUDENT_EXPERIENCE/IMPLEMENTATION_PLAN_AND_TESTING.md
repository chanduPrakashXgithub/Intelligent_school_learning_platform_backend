# Student Experience — Backend Implementation Plan and Testing

> **Status:** Approved implementation blueprint after repository audit and documentation validation.

---

## 1. Guiding Architecture

1. Follow the existing vertical-slice module pattern: `*.routes.js` → `*.validator.js` → `*.controller.js` → `*.service.js` → `*.repository.js`.
2. Reuse `assessments` and `live-classroom` services/routes rather than duplicating them.
3. Keep `student-context` as a lightweight shared resolver for `req.user.userId` + `req.context.schoolId` enrollment context.
4. Keep `student-dashboard` read-only and adapter-isolated (`Promise.allSettled`).
5. Never mutate another module's tables directly across module boundaries (use service adapters or read-only projections).

---

## 2. Backend Development Phases & File Plan

### Phase 1 — Database Migration & Shared Student Context (`M1`)
- **Migration:** `src/database/migrations/011_student_experience.sql`
- **Test helper update:** Update `cleanupSchoolsByIds` in `test/modules/_helpers.js` for new tables/FKs.
- **Module:** `src/modules/student-context/`
  - `student-context.repository.js`
  - `student-context.service.js` (resolves student identity, school timezone, `activeEnrollment`, `previousEnrollments`, `accessStatus`)

### Phase 2 — Student Profile & Preferences (`M2`, `M10`)
- **Module:** `src/modules/student-profile/`
  - `profile.routes.js`, `profile.validator.js`, `profile.controller.js`, `profile.service.js`, `profile.repository.js`
  - Reuses `mediaService` (`AVATAR` upload/download/delete) and `authService` (`changeUserPassword`, `getUserSessionsSummary`).

### Phase 3 — My Learning & Lesson Progress (`M4`)
- **Module:** `src/modules/student-learning/`
  - `learning.routes.js`, `learning.validator.js`, `learning.controller.js`, `learning.service.js`, `learning.repository.js`, `lesson-sanitizer.js`
  - Reuses `studioRepository.hydrateVersionTree` (or equivalent read-only version hydration) + `mediaService.createSignedDownloadUrl`, sanitizing server-side before returning to students.

### Phase 4 — Student Timetable (`M6`)
- **Module:** `src/modules/student-timetable/`
  - `timetable.routes.js`, `timetable.validator.js`, `timetable.controller.js`, `timetable.service.js`, `timetable.repository.js`
  - Enforces active section/class/year scoping, school timezone, exception precedence, holiday/closure blocking, and `SCHOOL_WIDE`/`CLASS`/`SECTION` calendar events only.

### Phase 5 — Live Classroom & Assessments Verification (`M5`, `M7`)
- Tighten `/student/live-classroom/*` route guards in `src/modules/live-classroom/classroom.routes.js` to `studentGuard`.
- Enforce `se.academic_year_id = cs.academic_year_id` in `classroom.repository.js` / `classroom.service.js`.
- Verify all 7 `/student/assessments*` and `/student/attempts*` routes with expanded student/IDOR tests.

### Phase 6 — My Progress & Student Notifications (`M8`, `M9`)
- **Module:** `src/modules/student-progress/`
  - `progress.routes.js`, `progress.validator.js`, `progress.controller.js`, `progress.service.js`, `progress.repository.js`
- **Module:** `src/modules/student-notifications/`
  - `notifications.routes.js`, `notifications.validator.js`, `notifications.controller.js`
  - Extends `notificationsRepository` / `notificationsService` with student-scoped announcement queries (`SCHOOL_WIDE` + active-section `SECTION`).

### Phase 7 — Student Dashboard Overview (`M3`)
- **Module:** `src/modules/student-dashboard/`
  - `dashboard.routes.js`, `dashboard.validator.js`, `dashboard.controller.js`, `dashboard.service.js`
  - Mounts `GET /api/v1/student/enrollment` and `GET /api/v1/student/dashboard`, wiring read adapters to timetable, learning, assessments, live-classroom, notifications, and progress.
- **Router Registration:** Mount all student routers in `src/routes/v1/index.js`.

---

## 3. Testing Strategy & Required Test Matrix

Create dedicated automated test suites under `test/student-experience/` (and wire them into `npm test` in `package.json`):
1. `test/student-experience/student-auth-profile-preferences.test.js`
   - Student login, `/auth/me`, inactive account rejection, cross-role isolation (`TEACHER` vs `STUDENT`), `/student/enrollment` (active vs no-enrollment), `/student/profile` read/edit/version-conflict, restricted fields omitted, avatar upload/delete, `/student/preferences` persistence, password change & session revocation.
2. `test/student-experience/student-learning-progress.test.js`
   - Subject/topic discovery (`CURRENT` vs `REVISION` vs `UNLOCKED`), draft lesson blocked (`404`), out-of-scope class blocked (`403`), sanitizer removes `TEACHER` blocks, `teacherNotes`, `correctAnswerOrRules`, `speakerNotes`, hidden slides; signed media URLs generated; idempotent progress events (`STARTED`, `PROGRESS`, `STAGE_COMPLETED`, `COMPLETED`), `409 PROGRESS_VERSION_CONFLICT`, `409 IDEMPOTENCY_CONFLICT`, client `completionPercentage` rejected, `/resume` accuracy, and `/student/progress/*` released-only enforcement + unavailable attendance.
3. `test/student-experience/student-timetable-notifications-dashboard.test.js`
   - Section-scoped day/week/month timetable, `CANCELLED`/`RESCHEDULED`/`SUBSTITUTED`/`ROOM_CHANGED` exceptions, holiday blocking, `TEACHER`-scoped calendar event hidden (`403`), cross-section occurrence denied (`403`), student notifications inbox/read/read-all/cross-student `404`, student announcements (`SCHOOL_WIDE` & own `SECTION` ok; `TEACHERS` & other `SECTION` `404`), `/student/dashboard` live data & partial-source resilience.
4. `test/student-experience/student-assessments-classroom-idor.test.js`
   - Full student assessments lifecycle (`GET /student/assessments`, detail, start, resume, standalone `PUT /responses`, submit, idempotent re-submit, unreleased `403 RESULTS_NOT_RELEASED`, released summary, Student B IDOR blocked with `404`), live classroom student guard (`TEACHER` rejected on `/student/live-classroom/*`), cross-section join rejected (`403`), cross-school (`School B`) returns `404`, `CLIENT_TENANT_OVERRIDE` returns `403`.

---

## 4. Definition of Done (Per Module)

A module moves to `VERIFIED` only when:
1. Routes, strict Zod validator, controller, service, and parameterized school-scoped repository exist.
2. Student identity is derived strictly from `req.user.userId` and `req.context.schoolId`.
3. Positive, negative validation, role-isolation, cross-student IDOR, and cross-tenant tests pass against MySQL.
4. Existing teacher tests (`112/112` baseline) and `db:check` / `migrate` / `test:tenant` pass with zero regressions.
5. `API_SPECIFICATION.md`, `DATABASE_AND_SECURITY.md`, `IMPLEMENTATION_INVENTORY.md`, and `IMPLEMENTATION_PROGRESS.md` reflect the verified implementation.
