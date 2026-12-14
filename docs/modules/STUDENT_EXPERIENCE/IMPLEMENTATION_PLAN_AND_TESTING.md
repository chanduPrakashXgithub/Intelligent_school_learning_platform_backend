# Student Experience — Backend Implementation Plan and Testing

> Status: Proposed delivery sequence. Do not begin implementation until API/data decisions are reviewed.

## 1. Guiding approach

Build a student access layer on top of the completed shared platform. Do not rewrite existing student assessment and classroom capabilities. Do not duplicate domain-owned tables or business logic.

For each phase:
1. Inspect the owning module and existing contracts.
2. Finalize API and data contract.
3. Write or update tests.
4. Implement repository/service/controller/validator/routes.
5. Run module tests and full regression suite.
6. Audit tenant isolation, student ownership and privacy.
7. Update documentation and progress ledger.

## 2. Implementation sequence

### Phase 0 — Contract and access audit

- Confirm product decisions SE-DEC-01 through SE-DEC-10.
- Audit student login, role claims, active enrollment, school context and session revocation.
- Add route-level test coverage for existing student assessment and classroom endpoints.
- Define student response envelopes and source availability.
- Document route ownership and mount paths.
- Record current teacher test baseline.

Exit: approved contracts and unambiguous role/identity model.

### Phase 1 — Student API foundation

- Add reusable student authorization guard pattern where useful.
- Add student context resolver deriving actor from req.user.userId.
- Add active enrollment resolver with school timezone and no-enrollment state.
- Add test helpers/fixtures for multiple students, sections and schools.
- Do not add a second login/token mechanism.

Exit: context resolves correctly; cross-student and cross-tenant tests pass.

### Phase 2 — Published learning catalogue and lesson delivery

- Implement student subject/topic discovery.
- Implement eligible lesson catalogue with CURRENT/REVISION/UNLOCKED scope.
- Implement published lesson detail by immutable version.
- Implement server-side student content sanitizer.
- Add access-grant mechanism only if approved.
- Add student lesson progress schema after completion rules are agreed.
- Implement progress event validation, idempotency and resume read model.

Exit: only authorized published content is visible; client cannot forge progress.

### Phase 3 — Student dashboard

- Compose enrollment, schedule, resume, assessments, live sessions, progress and notification adapters.
- Use Promise.allSettled-style partial failure handling.
- Include source status for each optional source.
- Avoid duplicating source domain queries and formulas.

Exit: dashboard works with complete, partial and unavailable upstream services.

### Phase 4 — Assessment and live-classroom integration

- Keep existing student assessment and classroom endpoints authoritative.
- Review payloads for student-safe fields.
- Add contract corrections only where tests reveal gaps.
- Add student route tests for attempt lifecycle and classroom participation.
- Verify teacher controls are inaccessible to students.

Exit: permitted assessment and classroom flows work without duplicated domain services.

### Phase 5 — Timetable, progress and notifications

- Add section-scoped student timetable read models.
- Add self-only progress/subject/topic views.
- Enforce released assessment results only.
- Keep official attendance explicitly unavailable.
- Add student notifications and announcement read/acknowledgment routes using existing services.

Exit: data is self-scoped, source-backed and timezone-correct.

### Phase 6 — Profile and governed communication

- Implement student profile read and safe preference endpoints.
- Define field-level update allowlist.
- Add student communication only after policy approval.
- Add rate limiting, reporting and moderation controls.

Exit: profile privacy verified; messaging has school safeguarding approval.

### Phase 7 — Security audit and production readiness

- Run full tests and database migration checks.
- Audit mounted routes for duplicate method/path and role guards.
- Run cross-school and cross-student IDOR tests.
- Test no enrollment, withdrawn enrollment, expired grants, unpublished lessons and unreleased results.
- Update progress ledger, technical decisions and module docs.

Exit: no teacher regressions and no unauthorized student access.

## 3. Suggested module folders

~~~text
src/modules/
  student-dashboard/
    dashboard.routes.js
    dashboard.validator.js
    dashboard.controller.js
    dashboard.service.js
    dashboard.repository.js
    adapters/
  student-learning/
    learning.routes.js
    learning.validator.js
    learning.controller.js
    learning.service.js
    learning.repository.js
    lesson-sanitizer.js
  student-progress/
    progress.routes.js
    progress.validator.js
    progress.controller.js
    progress.service.js
    progress.repository.js
  student-timetable/
    timetable.routes.js
    timetable.validator.js
    timetable.controller.js
    timetable.service.js
    timetable.repository.js
  student-notifications/
    notifications.routes.js
    notifications.validator.js
    notifications.controller.js
    notifications.service.js
    notifications.repository.js
  student-profile/
    profile.routes.js
    profile.validator.js
    profile.controller.js
    profile.service.js
    profile.repository.js
  student-communication/  # only after policy approval
    communication.routes.js
    communication.validator.js
    communication.controller.js
    communication.service.js
    communication.repository.js
~~~

These are proposed boundaries. If the existing owning module safely supports student operations, add student routes there instead of duplicating a module. Assessments and Live Classroom already contain student routes.

## 4. Test fixture requirements

Create deterministic fixtures containing:
- School A and School B.
- At least two students in School A and one in School B.
- Active and inactive users.
- Active, previous, withdrawn and missing enrollments.
- Multiple classes, sections and academic years.
- Assigned and unrelated teachers.
- Published and draft lesson versions.
- Student-visible and teacher-only blocks.
- Active, future, expired and revoked grants if grants are implemented.
- Assessment assignments in scheduled, active, closed and cancelled states.
- Released and unreleased results.
- Live sessions for authorized and unauthorized sections.
- Notifications for multiple recipients.

## 5. Required backend test matrix

| Area | Scenario | Expected |
|---|---|---|
| Authentication | No token | 401 |
| Role | Teacher calls student-only route | 403 |
| Role | Student calls teacher-only route | 403 |
| Tenant | Client supplies schoolId override | 403 CLIENT_TENANT_OVERRIDE |
| Identity | Student A supplies Student B ID | Actor remains Student A; reject impersonation |
| Tenant | Student A requests School B resource | 404 |
| Enrollment | No active enrollment | Explicit no-enrollment response |
| Enrollment | Withdrawn enrollment tries current content | No current-section access |
| Learning | Published authorized lesson | 200 sanitized payload |
| Learning | Draft lesson | 403/404 |
| Learning | Teacher-only block requested | Block absent from payload |
| Learning | Ungranted future content | 403/404 |
| Progress | Valid progress event | Saved with server timestamp |
| Progress | Retry same clientEventId | Idempotent; no duplicate |
| Progress | Client submits mastery/completion percentage | Rejected or ignored by strict schema |
| Progress | New published version | Separate version-aware state |
| Dashboard | One source unavailable | Partial response and sourceStatus |
| Assessment | Student lists assignments | Only eligible own assignments |
| Assessment | Start outside availability window | Rejected |
| Assessment | Resume own attempt | Allowed |
| Assessment | Resume another student's attempt | 403/404 |
| Assessment | Result unreleased | 403 RESULTS_NOT_RELEASED |
| Classroom | Join own eligible section | Allowed subject to waiting room |
| Classroom | Join other section | 403/404 |
| Classroom | Student invokes teacher control | 403 |
| Timetable | Student lists schedule | Own section only |
| Timetable | Student requests another section | 403/404 |
| Notifications | Student reads own notification | Allowed |
| Notifications | Student reads another user's notification | 403/404 |
| Profile | Student reads own profile | Approved fields only |
| Profile | Student changes admission/roll number | Rejected |
| Communication | Messaging disabled by policy | No student route mounted or explicit unavailable |
| Communication | Unauthorized recipient | Rejected |

## 6. Regression commands

Run from backend repository after each phase:

~~~powershell
npm test
npm run db:check
npm run migrate
npm run test:tenant
~~~

Use actual scripts in package.json and configured local MySQL environment. Do not claim database verification from unit tests alone.

## 7. Release gate

A phase is not complete merely because the happy path works. Require strict schema validation, role and ownership tests, cross-tenant isolation tests, source data correctness checks, teacher regression tests, and synchronized documentation.

Do not mark student portal modules complete in the teacher Module 0–10 table. Create a separate Student Experience progress table when implementation begins.
