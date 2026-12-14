# Backend Architecture & Module Structure (`Teacher` / `Student` / `Shared`)

> **Document Status:** Authoritative Architecture Specification  
> **Stack:** Node.js ES Modules (`"type": "module"`), Express `5.3.0`, MySQL `8.4` (`mysql2`), Zod `4.6.7`, HS256 JWT (`jsonwebtoken`), WebSockets (`node:crypto` + HTTP upgrade)  
> **Routing Entrypoint:** `src/routes/v1/index.js`

---

## 1. Architectural Principle

The backend is structured as a single **Modular Monolith** with strict domain separation across three architectural zones inside `src/`:

1. **Teacher Module (`src/modules/teacher/`):** Teacher-facing workflows, authoring, curriculum/lesson building, class management, timetable/calendar management, teaching analytics, teacher communication, and teacher dashboard/profile.
2. **Student Module (`src/modules/student/`):** Student-facing self-service workflows, enrollment resolution, student dashboard aggregation, published lesson delivery with server-side sanitization, student assessment/live-class route mounts, section-scoped timetable, released-only student progress analytics, student notifications/announcements, and student profile/preferences.
3. **Shared Infrastructure & Shared Domain Modules (`src/core/`, `src/middlewares/`, `src/config/`, `src/database/`, and `src/modules/<shared>/`):** Common security, DB pool/transactions, timezone/pagination helpers, signed media storage, WebSocket gateway, and genuinely multi-role business engines (`auth`, `assessments`, `live-classroom`, `notifications`, `media`, `classes`, `health`).

> **Rule:** Never duplicate authentication, JWT validation, DB connections, assessment scoring engines, live-classroom state machines, or notification delivery infrastructure across Teacher and Student folders. Keep common domains shared and enforce persona isolation via dedicated role-guarded route files and authorization checks.

---

## 2. Full Backend Directory Structure

```text
backend/
├── package.json
├── docs/
│   ├── architecture/
│   │   └── BACKEND_MODULE_STRUCTURE.md
│   └── modules/
│       ├── MODULE_0_SHARED_BACKEND_FOUNDATION/
│       ├── MODULE_1_TEACHER_DASHBOARD/
│       ├── MODULE_2_MY_CLASSES_AND_STUDENTS/
│       └── STUDENT_EXPERIENCE/
│           ├── README.md
│           ├── BACKEND_COMPLETION_AUDIT.md
│           ├── FRONTEND_BACKEND_MAPPING.md
│           ├── STUDENT_MODULE_BACKEND_COMPLETION.md
│           ├── PRODUCT_AND_MODULE_REQUIREMENTS.md
│           ├── API_SPECIFICATION.md
│           ├── DATABASE_AND_SECURITY.md
│           ├── IMPLEMENTATION_INVENTORY.md
│           ├── IMPLEMENTATION_PLAN_AND_TESTING.md
│           └── IMPLEMENTATION_PROGRESS.md
├── scripts/
│   ├── check-db.js
│   ├── migrate.js
│   ├── seed.js
│   └── test-tenant.js
├── src/
│   ├── app.js
│   ├── server.js
│   ├── config/
│   │   ├── constants.js
│   │   └── env.js
│   ├── core/
│   │   ├── database/          # pool.js, query.js, transaction.js
│   │   ├── errors/            # AppError subclasses (400, 401, 403, 404, 409, 422, 423, 429, 500)
│   │   ├── http/              # response.js (ApiResponse)
│   │   ├── realtime/          # websocket-gateway.js (/ws/live-classroom, /ws/notifications)
│   │   ├── storage/           # storage.service.js (HMAC signed media upload/download tickets)
│   │   └── utils/             # date-timezone.js, idempotency.js, media-validation.js, ...
│   ├── database/
│   │   ├── migrator.js
│   │   ├── migrations/        # 001_core_foundation.sql .. 011_student_experience.sql
│   │   └── seeds/             # 001_pilot_school_seed.sql
│   ├── middlewares/           # authenticate, authorizeRole, authorizeTeacherSectionAssignment, tenantContext, validate, rate-limit, request-id, error-handler
│   ├── routes/
│   │   └── v1/
│   │       └── index.js       # Central API v1 mounting point
│   └── modules/
│       ├── wiring.js          # Cross-module runtime adapter wiring (avoids circular imports)
│       ├── auth/              # Shared authentication & session lifecycle
│       ├── assessments/       # Shared assessment authoring/delivery engine (teacher/admin routes)
│       ├── live-classroom/    # Shared live session state machine & WS pub/sub (shared/teacher routes)
│       ├── notifications/     # Shared notification & announcement engine (teacher/admin routes)
│       ├── media/             # Shared upload intent, AV/completion & signed local storage streaming
│       ├── classes/           # Shared foundational section/class lookup routes
│       ├── health/            # Health check route & DB liveness probe
│       ├── teacher/           # TEACHER MODULE
│       └── student/           # STUDENT MODULE
└── test/
    ├── modules/               # Teacher & shared integration tests
    ├── student-experience/    # Student integration, IDOR, & module separation tests
    └── teacher-dashboard/     # Teacher dashboard unit, repo, validator & controller tests
```

---

## 3. Teacher Module Structure (`src/modules/teacher/`)

All teacher-specific workflows reside under `src/modules/teacher/`:

```text
src/modules/teacher/
├── index.js                              # Exports teacherRouter (/api/v1/teacher) & teacherRootRouter (/api/v1)
├── adapters/
│   ├── assessment.adapter.js             # Dashboard pending-grading read adapter
│   ├── classroom.adapter.js              # Dashboard live-session metrics adapter
│   ├── notification.adapter.js           # Dashboard alert & unread-count adapter
│   ├── preferences.adapter.js            # Teacher dashboard widget preference resolver
│   ├── studio.adapter.js                 # Dashboard recent-drafts & lesson metrics adapter
│   └── timetable.adapter.js              # Dashboard today/upcoming schedule adapter
├── routes/
│   ├── teacher-analytics.routes.js       # /teacher/analytics/*
│   ├── teacher-classes.routes.js         # /teacher/classes*, /teacher/sections*, /teacher/students*
│   ├── teacher-communication.routes.js   # /teacher/communication/*, /teacher/conversations/*
│   ├── teacher-dashboard.routes.js       # /teacher/dashboard/*
│   ├── teacher-profile.routes.js         # /teacher/profile*, /teacher/preferences, /teacher/account/*
│   ├── teacher-timetable.routes.js       # /teacher/timetable/*, /teacher/calendar/*
│   ├── teaching-resources.routes.js      # /teacher/resources*, /content-items*, /lessons/:lessonId/resource-attachments*
│   └── teaching-studio.routes.js         # /teacher/curriculum/*, /teacher/lessons*, /teacher/presentations*
├── controllers/                          # 8 matching teacher *.controller.js files
├── services/                             # 8 matching teacher *.service.js files
├── validators/                           # 8 matching teacher *.validator.js files
├── repositories/                         # 8 matching teacher *.repository.js files
└── utils/
    └── teacher-dashboard.helpers.js      # Dashboard aggregation & pagination helpers
```

---

## 4. Student Module Structure (`src/modules/student/`)

All student-specific routes, controllers, services, validators, repositories, and utilities reside under `src/modules/student/`:

```text
src/modules/student/
├── index.js                              # Exports unified studentRouter mounted at /api/v1/student
├── routes/
│   ├── student-assessment.routes.js      # /student/assessments*, /student/attempts* (delegates to shared assessmentsController)
│   ├── student-dashboard.routes.js       # /student/enrollment, /student/dashboard
│   ├── student-learning.routes.js        # /student/learning/*
│   ├── student-live-class.routes.js      # /student/live-classroom/sessions* (delegates to shared liveClassroomController)
│   ├── student-notification.routes.js    # /student/notifications*, /student/announcements*, /student/notification-preferences
│   ├── student-preferences.routes.js     # /student/preferences, /student/account/*
│   ├── student-profile.routes.js         # /student/profile*
│   ├── student-progress.routes.js        # /student/progress/*
│   └── student-timetable.routes.js       # /student/timetable/*
├── controllers/
│   ├── student-dashboard.controller.js
│   ├── student-learning.controller.js
│   ├── student-notification.controller.js
│   ├── student-profile.controller.js
│   ├── student-progress.controller.js
│   └── student-timetable.controller.js
├── services/
│   ├── student-context.service.js        # Server-authoritative student profile + active/revision enrollment resolver
│   ├── student-dashboard.service.js      # Promise.allSettled dashboard aggregator
│   ├── student-learning.service.js       # Enrollment-scoped catalogue, published version reader, idempotent progress
│   ├── student-profile.service.js        # Safe profile edits, privacy governance, student preferences, security
│   ├── student-progress.service.js       # Released-only student mastery & lesson progress aggregator
│   └── student-timetable.service.js      # Section-scoped day/week/month schedule & calendar events
├── repositories/
│   ├── student-context.repository.js
│   ├── student-learning.repository.js
│   ├── student-profile.repository.js
│   ├── student-progress.repository.js
│   └── student-timetable.repository.js
├── validators/
│   ├── student-dashboard.validator.js
│   ├── student-learning.validator.js
│   ├── student-profile.validator.js
│   ├── student-progress.validator.js
│   └── student-timetable.validator.js
└── utils/
    └── lesson-sanitizer.js               # Server-side allowlist sanitizer (strips teacher blocks, speaker notes, hidden slides, keys)
```

---

## 5. Shared Infrastructure & Shared Domain Ownership Rules

| Location | Owned By | Purpose & Examples |
|---|---|---|
| `src/core/`, `src/middlewares/`, `src/config/`, `src/database/` | Shared Infrastructure | JWT auth (`authenticate`), RBAC (`authorizeRole`), tenant isolation (`tenantContext`), validation (`validate`), rate limiting (`createRateLimiter`), DB pool/transactions (`withTransaction`), migrations (`001`–`011`), HMAC media tickets (`storageService`), WebSockets (`websocketGateway`). |
| `src/modules/auth/`, `classes/`, `health/`, `media/` | Shared Domain | Multi-role authentication, base class lookup, health probes, and shared media upload/signed download streaming. |
| `src/modules/assessments/` | Shared Domain Engine | Authoring, versioning, question bank, rubrics, grading, and release live in `assessmentsService`. **Teacher/Admin routes** remain in `assessments.routes.js`; **Student delivery routes** are mounted inside `src/modules/student/routes/student-assessment.routes.js`. |
| `src/modules/live-classroom/` | Shared Real-Time Engine | Live session state machine and WebSocket sync live in `liveClassroomService`. **Teacher & shared active-participant routes** remain in `classroom.routes.js`; **Student-only discovery/join/summary routes** are mounted inside `src/modules/student/routes/student-live-class.routes.js`. |
| `src/modules/notifications/` | Shared Notification Engine | Delivery, preferences, and announcement dispatch live in `notificationsService`. **Teacher/Admin routes** remain in `notifications.routes.js`; **Student inbox/announcement routes** are mounted inside `src/modules/student/routes/student-notification.routes.js`. |
| `src/modules/wiring.js` | Shared Composition | Injects runtime adapters (`assessments` + `analytics` into `teacher-classes`; `studio` + `live-classroom` into `teacher-timetable`; `notifications` into `assessments`) at startup to prevent circular imports. |

---

## 6. Central Route Registration & Public API Preservation

`src/routes/v1/index.js` mounts every module without altering any existing API path:

```javascript
router.use("/health", healthRoutes);
router.use("/auth", authRoutes);
router.use("/classes", classesRoutes);

router.use("/teacher", teacherRouter);
router.use("/teacher", mediaRoutes); // Preserves signed ticket URLs under /api/v1/teacher/media/storage/:token
router.use("/student", studentRouter);

router.use("/", teacherRootRouter);
router.use("/", liveClassroomRoutes);
router.use("/", assessmentsRoutes);
router.use("/", notificationsRoutes);
```

- Verified **298 unique endpoints** across `/api/v1` with **0 duplicate `METHOD + path` registrations** and **0 overlaps** between `teacherRouter` and `studentRouter`.

---

## 7. Conventions for Future Development

### Dependency & Import Rules
1. `teacher/*` and `student/*` import shared core helpers using `../../../core/...`, `../../../middlewares/...`, and `../../../config/...`.
2. **Direction rule:** `teacher/*` must NEVER import from `student/*`. `student/*` may import read-only published-content hydration helpers from `teacher/repositories/teaching-studio.repository.js` or shared engines (`assessments`, `live-classroom`, `notifications`, `media`, `auth`), never teacher-only mutable services or preferences.
3. Cross-module service calls in `teacher/` must continue using lazy adapters or `src/modules/wiring.js` to avoid circular dependencies.

### How to Add a New Teacher Feature
1. Add validator, repository, service, controller, and route files under `src/modules/teacher/{validators,repositories,services,controllers,routes}/teacher-<feature>.*.js`.
2. Protect routes with `[authenticate, tenantContext, authorizeRole(USER_ROLES.TEACHER), validate(schema)]`.
3. Register the router inside `src/modules/teacher/index.js`.
4. Add unit/integration tests under `test/modules/` or `test/teacher-dashboard/` and add the test file to `package.json`.

### How to Add a New Student Feature
1. Add files under `src/modules/student/{validators,repositories,services,controllers,routes}/student-<feature>.*.js`.
2. Resolve identity via `req.user.userId`, school via `req.context.schoolId`, and enrollment via `studentContextService`.
3. Protect routes with `[authenticate, tenantContext, authorizeRole(USER_ROLES.STUDENT), validate(schema)]`.
4. Register the router inside `src/modules/student/index.js`.
5. Add functional, authorization, and cross-student IDOR tests under `test/student-experience/` and update `docs/modules/STUDENT_EXPERIENCE/`.
