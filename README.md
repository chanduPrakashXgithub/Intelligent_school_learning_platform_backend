# School Learning Platform Backend

The backend is an Express 5 API using MySQL 8.4, Zod, JWT, bcrypt, and
server-authoritative school tenancy.

## Setup

1. Copy `.env.example` to `.env` and set the MySQL and JWT values.
2. Install dependencies with `npm install`.
3. Create the database configured by `DB_NAME`.
4. Run `npm run migrate`.
5. Run `npm run seed` for the pilot school data.
6. Start the API with `npm start` or `npm run dev`.

The seed (`001_pilot_school_seed.sql` + `002_dev_rich_seed.js`) creates `PILOT-001` with:
- Admin: `admin@pilotschool.example` / `Admin@12345`
- Primary Teacher (`Class 1 Section A`): `teacher@pilotschool.example` / `Teacher@12345`
- Secondary Teacher (`SOC`/`EVS` on `Class 1 A` & `Class 2 A`): `anita.sharma@pilotschool.example` / `Teacher@12345`
- Primary Student (`Class 1 Section A`, Roll 1): `student@pilotschool.example` / `Student@12345`
- Additional Section Peers (`Class 1 A` + `Class 2 A`): `aarav.verma@pilotschool.example`, `diya.patel@pilotschool.example`, `kabir.nair@pilotschool.example`, `meera.iyer@pilotschool.example`, and `rohan.kapoor@pilotschool.example` (password `Student@12345`)
- Rich Development Dataset: 8 subjects (`MATH`, `SCI`, `ENG`, `SOC`, `CS`, `PHY`, `ART`, `EVS`), curriculum units/chapters/topics/objectives, Mon–Sat timetable + exception + calendar events, 10 Studio lessons (8 published + 2 drafts) + 4 schedules, 4 resources + collection, 5 assessments (completed/released, pending manual grading, in-progress resume, awaiting release, upcoming scheduled), 4 live classroom sessions (`COMPLETED`, `LIVE`, `WAITING`, `CREATED`), announcements, direct/class messages, and notifications.

Change all pilot credentials before using a shared environment.

## API

- `GET /health` checks the HTTP process.
- `GET /api/v1/health` checks the HTTP process and database.
- `POST /api/v1/auth/login` returns a JWT.
- `GET /api/v1/auth/me` validates the JWT and resolves school context.
- `GET /api/v1/classes/sections/:sectionId` demonstrates role and
  teacher-section assignment authorization.

Every successful and failed response includes `meta.requestId`, and every
tenant-scoped query requires `school_id` from the authenticated token.

## Phase completion

| Phase | Status | Evidence |
| --- | --- | --- |
| Phase 1 - Core Runtime & Tooling | Complete | Express bootstrap, environment Zod schema, `/api/v1`, response/error helpers, request IDs, and request validation |
| Phase 2 - Database & Multi-Tenancy | Complete | MySQL pool, transaction helper, tenant-scoped repositories, migration lock/history, idempotent seed, and composite tenant foreign keys |
| Phase 3 - Security, Authentication & Verification | Complete | JWT claim/database checks, bcrypt passwords, RBAC, teacher assignment middleware, security/validation tests, and this documentation |

## Verification

- `npm test` runs the dependency-free security and validation tests.
- `npm run db:check` verifies MySQL connectivity and rollback behavior.
- `npm run test:tenant` verifies cross-school repository isolation after at
  least two schools exist.
