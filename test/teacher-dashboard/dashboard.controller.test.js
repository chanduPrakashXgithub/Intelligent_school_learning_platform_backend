import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import express from "express";

import { requestIdMiddleware } from "../../src/middlewares/request-id.middleware.js";
import { errorHandler } from "../../src/middlewares/error-handler.middleware.js";
import { NotFoundError } from "../../src/core/errors/not-found.error.js";
import { USER_ROLES } from "../../src/config/constants.js";
import { tenantContext } from "../../src/middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../src/middlewares/authorize.middleware.js";
import { createDashboardService } from "../../src/modules/teacher/services/teacher-dashboard.service.js";
import { createDashboardController } from "../../src/modules/teacher/controllers/teacher-dashboard.controller.js";
import { createTeacherDashboardRouter } from "../../src/modules/teacher/routes/teacher-dashboard.routes.js";

test("Teacher Dashboard HTTP Controller & End-to-End Contract Suite (Realistic Datasets & Bug Regressions)", async (t) => {
    let server;
    let baseUrl;
    let activeUser = {
        userId: "300",
        schoolId: "1",
        role: USER_ROLES.TEACHER,
        teacherId: "3"
    };
    let missingTeacherMode = false;
    let simulateDbFailure = false;

    const sixtyDrafts = Array.from({ length: 60 }, (_, idx) => ({
        id: `d-${idx + 1}`,
        title: `Draft ${idx + 1}`,
        priority: "LOW"
    }));
    const fiveGrading = Array.from({ length: 5 }, (_, idx) => ({
        publicId: `g-${idx + 1}`,
        title: `Grade Exam ${idx + 1}`,
        priority: "HIGH",
        actionPath: `/teacher/assessments/${idx + 1}/submissions`
    }));
    const mixedAlerts = Array.from({ length: 30 }, (_, idx) => ({
        id: `a-${idx + 1}`,
        title: `Notice ${idx + 1}`,
        category: "ANNOUNCEMENT",
        priority: "INFO",
        isRead: idx % 2 === 0 // 15 read, 15 unread
    }));

    const service = createDashboardService({
        repository: {
            getTeacherProfileAndSchool: async () => {
                if (simulateDbFailure) {
                    throw new Error("ECONNREFUSED mysql://internal:secret@localhost:3306");
                }
                if (missingTeacherMode) {
                    return null;
                }
                return {
                    teacherId: 3,
                    teacherName: "Live Mock Teacher",
                    teacherEmail: "teacher@school.example",
                    schoolId: 1,
                    schoolName: "Pilot School",
                    schoolCode: "PILOT-001",
                    schoolTimezone: "America/New_York"
                };
            },
            getActiveAcademicYear: async () => ({
                academicYearId: 1,
                academicYearName: "2026-2027"
            }),
            getTeacherAssignedSections: async () => [
                { sectionId: "1", sectionName: "A", classId: "1", className: "Class 1" }
            ]
        },
        adapters: {
            getDailySchedule: async () => [
                { scheduleId: "s-cancelled", subject: "Art", scheduleStatus: "CANCELLED", startsAt: "2026-12-09T09:00:00Z" },
                { scheduleId: "s-valid", subject: "Math", class: "Class 1", section: "A", startsAt: "2026-12-09T10:00:00Z" }
            ],
            getUpcomingSchedule: async () => [
                { scheduleId: "u-1", subject: "Math", startsAt: "2026-12-10T10:00:00Z" },
                { scheduleId: "u-2", subject: "Math", startsAt: "2026-12-11T10:00:00Z" }
            ],
            getTodayMetrics: async () => ({ todayClasses: 1, upcomingClasses: 2 }),
            getTodaySessionMetrics: async () => ({ completedClasses: 1 }),
            getLessonMetrics: async () => ({ draftLessons: 60 }),
            getRecentDrafts: async () => sixtyDrafts,
            getGradingMetrics: async () => ({ pendingGrading: 5 }),
            getPendingGradingTasks: async () => fiveGrading,
            getUnreadCount: async (schoolId, userId) => {
                assert.equal(userId, "300");
                return 15;
            },
            getRecentAlerts: async () => mixedAlerts,
            resolveDashboardPreferences: async () => ({
                status: "DEFERRED",
                data: null
            })
        }
    });

    const controller = createDashboardController(service);
    const fakeAuth = (req, res, next) => {
        req.user = Object.freeze({ ...activeUser });
        next();
    };

    const app = express();
    app.use(requestIdMiddleware);
    app.use(express.json());
    app.use(
        "/api/v1/teacher/dashboard",
        createTeacherDashboardRouter(controller, {
            authenticate: fakeAuth,
            tenantContext,
            authorizeTeacher: authorizeRole(USER_ROLES.TEACHER)
        })
    );
    app.use((req, res, next) => next(new NotFoundError("Not found")));
    app.use(errorHandler);

    await new Promise((resolve) => {
        server = http.createServer(app);
        server.listen(0, () => {
            baseUrl = `http://127.0.0.1:${server.address().port}`;
            resolve();
        });
    });

    t.after(async () => {
        server?.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
    });

    await t.test("BUG-TD-01 & BUG-TD-02 regression: /alerts?unreadOnly=false returns read alerts, paginates page 2, and never mutates isRead", async () => {
        const res = await fetch(`${baseUrl}/api/v1/teacher/dashboard/alerts?unreadOnly=false&page=1&limit=50`);
        const json = await res.json();

        assert.equal(res.status, 200);
        assert.equal(json.data.unreadCount, 15);
        assert.equal(json.data.notifications.length, 30);
        assert.equal(json.data.pagination.total, 30);
        assert.equal(json.data.notifications.some((n) => n.isRead === true), true);
        assert.equal(json.data.notifications.some((n) => n.isRead === false), true);

        const page2Res = await fetch(`${baseUrl}/api/v1/teacher/dashboard/alerts?unreadOnly=false&page=2&limit=10`);
        const page2Json = await page2Res.json();
        assert.equal(page2Res.status, 200);
        assert.equal(page2Json.data.notifications.length, 10);
        assert.equal(page2Json.data.pagination.hasNextPage, true);
        assert.equal(page2Json.data.pagination.hasPreviousPage, true);
        assert.equal(mixedAlerts[1].isRead, false);
    });

    await t.test("BUG-TD-03 regression: /pending-work?category=ASSESSMENT_GRADING returns all 5 grading tasks despite 60 drafts", async () => {
        const res = await fetch(`${baseUrl}/api/v1/teacher/dashboard/pending-work?category=ASSESSMENT_GRADING&priority=HIGH&page=1&limit=10`);
        const json = await res.json();

        assert.equal(res.status, 200);
        assert.equal(json.data.tasks.length, 5);
        assert.equal(json.data.pagination.total, 5);
        assert.equal(json.data.metrics.draftLessons, 60);
        assert.equal(json.data.metrics.pendingGrading, 5);
    });

    await t.test("GET /today excludes CANCELLED classes and uses non-IST schools.timezone", async () => {
        const res = await fetch(`${baseUrl}/api/v1/teacher/dashboard/today?date=2026-12-09`);
        const json = await res.json();

        assert.equal(res.status, 200);
        assert.equal(json.data.timezone, "America/New_York");
        assert.equal(json.data.classes.length, 1);
        assert.equal(json.data.classes[0].scheduleId, "s-valid");
        assert.equal(json.data.metrics.completedClasses, 1);
    });

    await t.test("GET /upcoming returns explicit toDate window and bounded pagination", async () => {
        const res = await fetch(`${baseUrl}/api/v1/teacher/dashboard/upcoming?fromDate=2026-12-10&days=5&page=1&limit=1`);
        const json = await res.json();

        assert.equal(res.status, 200);
        assert.equal(json.data.fromDate, "2026-12-10");
        assert.equal(json.data.toDate, "2026-12-14");
        assert.equal(json.data.classes.length, 1);
        assert.equal(json.data.pagination.total, 2);
        assert.equal(json.data.pagination.hasNextPage, true);
    });

    await t.test("GET / and /summary pass distinct userId=300 and include completedClasses + quickActions + preferences", async () => {
        const res = await fetch(`${baseUrl}/api/v1/teacher/dashboard`);
        const json = await res.json();

        assert.equal(res.status, 200);
        assert.equal(json.data.schoolTimezone, "America/New_York");
        assert.equal(json.data.summary.completedClasses, 1);
        assert.equal(json.data.summary.unreadNotifications, 15);
        assert.equal(json.data.summary.pendingTasks, 65);
        assert.ok(Array.isArray(json.data.quickActions));
        assert.equal(json.data.preferences.layoutMode, "STANDARD");

        const sumRes = await fetch(`${baseUrl}/api/v1/teacher/dashboard/summary`);
        const sumJson = await sumRes.json();
        assert.equal(sumRes.status, 200);
        assert.equal(sumJson.data.summary.pendingTasks, 65);
        assert.equal(sumJson.data.summary.completedClasses, 1);
    });

    await t.test("BUG-TD-06 & security: missing teacher returns 404 NOT_FOUND and STUDENT role / client overrides return 403", async () => {
        missingTeacherMode = true;
        try {
            const notFoundRes = await fetch(`${baseUrl}/api/v1/teacher/dashboard`);
            const notFoundJson = await notFoundRes.json();
            assert.equal(notFoundRes.status, 404);
            assert.equal(notFoundJson.error?.code, "NOT_FOUND");
        } finally {
            missingTeacherMode = false;
        }

        const prevRole = activeUser;
        activeUser = { userId: "50", schoolId: "1", role: USER_ROLES.STUDENT, teacherId: null };
        try {
            const studentRes = await fetch(`${baseUrl}/api/v1/teacher/dashboard/summary`);
            assert.equal(studentRes.status, 403);
            assert.equal((await studentRes.json()).error?.code, "ROLE_ACCESS_DENIED");
        } finally {
            activeUser = prevRole;
        }

        const teacherOverrideRes = await fetch(`${baseUrl}/api/v1/teacher/dashboard?teacherId=999`);
        assert.equal(teacherOverrideRes.status, 400);
        assert.equal((await teacherOverrideRes.json()).error?.code, "VALIDATION_ERROR");

        const schoolOverrideRes = await fetch(`${baseUrl}/api/v1/teacher/dashboard/summary?schoolId=999`);
        assert.equal(schoolOverrideRes.status, 403);
        assert.equal((await schoolOverrideRes.json()).error?.code, "CLIENT_TENANT_OVERRIDE");

        simulateDbFailure = true;
        try {
            const dbErrRes = await fetch(`${baseUrl}/api/v1/teacher/dashboard/summary`);
            const dbErrJson = await dbErrRes.json();
            assert.equal(dbErrRes.status, 500);
            assert.equal(dbErrJson.error?.code, "INTERNAL_SERVER_ERROR");
            assert.equal(dbErrJson.error?.message, "Internal server error");
            assert.equal(JSON.stringify(dbErrJson).includes("ECONNREFUSED"), false);
            assert.equal(JSON.stringify(dbErrJson).includes("secret"), false);
        } finally {
            simulateDbFailure = false;
        }
    });
});
