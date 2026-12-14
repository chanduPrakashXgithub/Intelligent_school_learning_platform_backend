# Student Experience — Backend Specification

> **Status:** Student Experience Backend Modules M1–M10 implemented and verified (`131/131` automated tests passing across 22 suites); M11 Communication remains policy-gated/deferred.  
> **Related Frontend Specification:** `School_e_platform/docs/implementation/student-interface/` (on branch `docs/student-experience-2026-12-14`)  
> **Related Frontend Foundation:** `School_e_platform/frontend/src/` (on branch `feature/student-portal-phase-1`)

---

## 1. Purpose

This workstream exposes the existing academic platform to the authenticated `STUDENT` persona without disrupting or renumbering completed Teacher Modules `0`–`10`.

The backend already provides shared authentication for `STUDENT` users, student profile and enrollment tables (migration `004`), immutable published lesson versions (`006`), full student assessment attempt/submission/release APIs (`008`), and real-time student live-classroom APIs (`007`). Remaining work delivers the student context foundation, student dashboard read model, published lesson delivery with server-side teacher-content sanitization and progress persistence, student-scoped timetable, released-only student progress, student notifications and announcements, and safe student profile & preferences APIs.

---

## 2. Scope & Features

| Code | Capability | Implementation Scope |
|---|---|---|
| **M1** | Student Authentication & Enrollment Context | Verify shared `/api/v1/auth/*` for `STUDENT`, add shared `student-context` resolver and `GET /api/v1/student/enrollment`. |
| **M2** | Student Profile | Self-service profile read (`GET /api/v1/student/profile`), allowlisted edits (`preferredName`, `bio`), avatar upload/delete via `mediaService`, privacy governance summary. |
| **M3** | Student Dashboard Overview | `GET /api/v1/student/dashboard` aggregating real DB records via isolated adapters with explicit `sourceStatus` (`AVAILABLE`/`PARTIAL`/`UNAVAILABLE`). |
| **M4** | My Learning & Lesson Progress | Subject/topic discovery (`CURRENT` + `REVISION` scope), published-only lesson retrieval with server-side sanitization, signed media URLs, idempotent progress events, and resume endpoint. |
| **M5** | Assessments | Reuse existing 7 `/api/v1/student/assessments*` and `/api/v1/student/attempts*` routes; expand student & IDOR regression test coverage. |
| **M6** | Timetable | Section-scoped day/week/month schedules, occurrence detail, and school/class/section calendar event detail (excluding `TEACHER`-only events). |
| **M7** | Live Classes | Reuse `/api/v1/student/live-classroom/*` and `/live-classroom/*`; tighten `/student/live-classroom/*` role guard to `STUDENT` and enforce `academic_year_id` match on active enrollments. |
| **M8** | My Progress | Self-only progress overview, subject breakdown, and topic evidence using **released** assessment results only (`is_released = 1`), lesson progress, and classroom participation; official attendance remains `UNAVAILABLE`. |
| **M9** | Notifications & Announcements | Student-scoped notification inbox, unread count, read/read-all, student-scoped announcements (`SCHOOL_WIDE` + enrolled `SECTION`), acknowledgment, and notification preferences. |
| **M10** | Profile Settings & Preferences | Student-scoped UI/accessibility/dashboard preferences in `user_preferences`, password change, and active session inspection without calling `/teacher/*` APIs. |
| **M11** | Communication *(Policy-Gated)* | **Deferred** per `SE-DEC-07` until school safeguarding, recipient allowlists, moderation, and retention rules are formally approved. |

---

## 3. Backend Architecture Overview

The backend follows a **Modular Monolith** (`Node.js` ES modules, `Express 5`, `MySQL 8.4`, `Zod v4`, `HS256 JWT`):

```text
Request
  │
  ▼
requestIdMiddleware ➔ helmet ➔ cors ➔ express.json
  │
  ▼
/api/v1 Router (src/routes/v1/index.js)
  │
  ├── authenticate        (verifies HS256 JWT, active user & school, token_version, auth_sessions)
  ├── tenantContext       (binds req.context.schoolId; rejects client schoolId with 403 CLIENT_TENANT_OVERRIDE)
  ├── authorizeRole(...)  (enforces USER_ROLES.STUDENT on student endpoints)
  ├── validate(zodSchema) (strict body/query/params validation into req.validated)
  └── Controller ➔ Service ➔ Repository (parameterized SQL + WHERE school_id = ?)
```

### Important Directory Structure

```text
src/
  core/
    database/         # pool.js, query.js, transaction.js
    errors/           # AppError, ValidationError, UnauthorizedError, ForbiddenError, NotFoundError, ConflictError, ...
    http/             # response.js ({ success, data, meta: { requestId }, error })
    realtime/         # websocket-gateway.js (/ws/live-classroom, /ws/notifications)
    storage/          # storage.service.js (HMAC-signed local private media tickets)
    utils/            # date-timezone.js, idempotency.js
  database/
    migrations/       # 001..011 applied and verified
    seeds/            # 001_pilot_school_seed.sql
  middlewares/        # authenticate, authorize, tenant-context, validate, rate-limit, error-handler
  modules/
    auth/             # Shared auth (TEACHER, STUDENT, SCHOOL_ADMIN, CONTENT_ADMIN)
    assessments/      # Shared assessment engine & teacher/admin routes
    live-classroom/   # Shared live session engine & teacher/participant routes
    notifications/    # Shared notification/announcement engine & teacher/admin routes
    media/            # Shared media upload & signed GET download
    classes/          # Shared foundational class/section lookup routes
    health/           # Shared health endpoint
    teacher/          # Separated Teacher Module (index.js, routes, controllers, services, validators, repositories, adapters, utils)
    student/          # Separated Student Module (index.js, routes, controllers, services, validators, repositories, utils)
```

---

## 4. Authentication & Role Requirements

- Single shared authentication system (`/api/v1/auth/login`, `/api/v1/auth/me`) — no separate student auth mechanism.
- `authenticate` validates JWT signature, active user & school (`is_active = 1`), `token_version`, and `auth_sessions.revoked_at IS NULL`.
- `tenantContext` derives `req.context.schoolId` exclusively from the verified token.
- All student-only endpoints require `authorizeRole(USER_ROLES.STUDENT)`.
- `studentId` is derived exclusively from `req.user.userId`; client-supplied `studentId`, `userId`, `role`, or `schoolId` overrides are rejected or never trusted.
- Teachers cannot access `/api/v1/student/*` endpoints (`403 ROLE_ACCESS_DENIED`), and students cannot access `/api/v1/teacher/*` endpoints (`403 ROLE_ACCESS_DENIED`).

---

## 5. Database Overview

- **Reused Tables (`001`–`010`):** `schools`, `academic_years`, `classes`, `sections`, `subjects`, `users`, `auth_sessions`, `student_profiles`, `student_enrollments`, `teacher_subject_assignments`, `curriculum_units`, `curriculum_chapters`, `curriculum_topics`, `learning_objectives`, `lessons`, `lesson_versions`, `lesson_objectives`, `lesson_version_topics`, `lesson_stages`, `lesson_blocks`, `presentations`, `presentation_slides`, `slide_elements`, `lesson_block_media_refs`, `slide_element_media_refs`, `lesson_block_resource_refs`, `content_items`, `content_item_versions`, `lesson_schedules`, `timetable_entries`, `timetable_exceptions`, `calendar_events`, `classroom_sessions`, `classroom_session_participants`, `classroom_activity_instances`, `classroom_activity_responses`, `assessment_assignments`, `assessment_assignment_students`, `assessment_attempts`, `assessment_responses`, `assessment_results`, `notifications`, `notification_deliveries`, `notification_preferences`, `announcements`, `announcement_acknowledgments`, `user_preferences`, `media_assets`.
- **Applied Migration `011_student_experience.sql`:**
  - `student_lesson_progress` (per-student, per-published-lesson-version progress & resume position).
  - `student_lesson_progress_events` (idempotent event ledger keyed by `(school_id, student_id, client_event_id)`).
  - `student_profiles` safe self-profile columns (`preferred_name`, `bio`, `profile_media_asset_id`, `version`).
  - `student_profile_audit` (non-sensitive profile/preference/security audit log).

---

## 6. Implementation Sequence

1. **Stage 1–3:** Discovery, Inventory & Documentation Validation *(Current Gate)*
2. **Stage 4:** Migration `011` + `student-context` + `student-profile` + `student-dashboard` (`/enrollment`, `/dashboard`)
3. **Stage 5:** `student-learning` (catalogue, sanitizer, progress, resume) + `student-timetable` + Assessments & Live Classroom audit/hardening
4. **Stage 6:** `student-progress` + `student-notifications` + Profile/Preferences completion
5. **Stage 7–8:** Comprehensive Student, IDOR, Tenant & Teacher Regression Test Suite + Final Documentation Sync

---

## 7. Testing Instructions

Run from `E:\School_Learning_platform\backend`:

```powershell
npm test
npm run db:check
npm run migrate
npm run test:tenant
```

---

## 8. Related Technical Documents

| Document | Purpose |
|---|---|
| [STUDENT_MODULE_BACKEND_COMPLETION.md](./STUDENT_MODULE_BACKEND_COMPLETION.md) | Authoritative Student Module completion, API & frontend integration guide |
| [BACKEND_COMPLETION_AUDIT.md](./BACKEND_COMPLETION_AUDIT.md) | Feature-by-feature completion audit & gap closure verification |
| [FRONTEND_BACKEND_MAPPING.md](./FRONTEND_BACKEND_MAPPING.md) | Screen-to-endpoint-to-service-to-database mapping matrix |
| [BACKEND_MODULE_STRUCTURE.md](../../architecture/BACKEND_MODULE_STRUCTURE.md) | Separated Teacher / Student / Shared backend folder & import architecture |
| [IMPLEMENTATION_INVENTORY.md](./IMPLEMENTATION_INVENTORY.md) | Verified module-by-module status inventory & frontend-to-backend mapping |
| [PRODUCT_AND_MODULE_REQUIREMENTS.md](./PRODUCT_AND_MODULE_REQUIREMENTS.md) | Complete functional, UX, empty/loading/error, permission & acceptance specs per module |
| [API_SPECIFICATION.md](./API_SPECIFICATION.md) | Complete REST API contracts, Zod schemas, envelopes, pagination & error codes |
| [DATABASE_AND_SECURITY.md](./DATABASE_AND_SECURITY.md) | ER diagrams, table ownership, migration `011` design, RBAC & IDOR protections |
| [IMPLEMENTATION_PLAN_AND_TESTING.md](./IMPLEMENTATION_PLAN_AND_TESTING.md) | Phased engineering plan, file layout, test matrix & Definition of Done |
| [IMPLEMENTATION_PROGRESS.md](./IMPLEMENTATION_PROGRESS.md) | Continuously updated module status ledger (`NOT_STARTED` → `VERIFIED`) |
