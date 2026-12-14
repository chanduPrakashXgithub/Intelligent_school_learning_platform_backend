
import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";

import bcrypt from "bcrypt";
import app from "../src/app.js";
import { closeDatabasePool } from "../src/core/database/pool.js";
import { executeMutation } from "../src/core/database/query.js";

test("Teacher Dashboard API Integration Test Suite", async (t) => {
    let server;
    let baseUrl;
    let teacherToken;
    let adminToken;

    // Start the application on an available port.
    await t.test("server boots and listens", async () => {
        await new Promise((resolve, reject) => {
            server = http.createServer(app);

            server.once("error", reject);

            server.listen(0, () => {
                const port = server.address().port;
                baseUrl = `http://localhost:${port}`;
                resolve();
            });
        });

        assert.ok(baseUrl);
    });

    // Authenticate the pilot teacher and admin.
    await t.test("teacher and admin login successfully", async () => {
        const teacherResponse = await fetch(
            `${baseUrl}/api/v1/auth/login`,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    schoolCode: "PILOT-001",
                    email: "teacher@pilotschool.example",
                    password: "Teacher@12345"
                })
            }
        );

        const teacherJson = await teacherResponse.json();

        assert.equal(teacherResponse.status, 200);
        assert.equal(teacherJson.data.user.role, "TEACHER");

        teacherToken = teacherJson.data.accessToken;

        const adminResponse = await fetch(
            `${baseUrl}/api/v1/auth/login`,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    schoolCode: "PILOT-001",
                    email: "admin@pilotschool.example",
                    password: "Admin@12345"
                })
            }
        );

        const adminJson = await adminResponse.json();

        assert.equal(adminResponse.status, 200);
        assert.equal(adminJson.data.user.role, "SCHOOL_ADMIN");

        adminToken = adminJson.data.accessToken;
    });

    // Test 1: Missing authentication.
    await t.test("unauthenticated dashboard request returns 401", async () => {
        const response = await fetch(
            `${baseUrl}/api/v1/teacher/dashboard`
        );

        const json = await response.json();

        assert.equal(response.status, 401);
        assert.equal(json.success, false);
        assert.equal(json.error?.code, "AUTH_TOKEN_MISSING");
    });

    // Test 2: Non-teacher role cannot access dashboard.
    await t.test("admin role is denied access to teacher dashboard", async () => {
        const response = await fetch(
            `${baseUrl}/api/v1/teacher/dashboard`,
            {
                headers: {
                    Authorization: `Bearer ${adminToken}`
                }
            }
        );

        const json = await response.json();

        assert.equal(response.status, 403);
        assert.equal(json.success, false);
        assert.equal(json.error?.code, "ROLE_ACCESS_DENIED");
    });

    // Test 3: Client cannot override tenant through query parameters.
    await t.test("client schoolId query override returns 403", async () => {
        const response = await fetch(
            `${baseUrl}/api/v1/teacher/dashboard?schoolId=999`,
            {
                headers: {
                    Authorization: `Bearer ${teacherToken}`
                }
            }
        );

        const json = await response.json();

        assert.equal(response.status, 403);
        assert.equal(json.error?.code, "CLIENT_TENANT_OVERRIDE");
    });

    // Test 4: Client cannot override tenant through headers.
    await t.test("client x-school-id header override returns 403", async () => {
        const response = await fetch(
            `${baseUrl}/api/v1/teacher/dashboard`,
            {
                headers: {
                    Authorization: `Bearer ${teacherToken}`,
                    "x-school-id": "999"
                }
            }
        );

        const json = await response.json();

        assert.equal(response.status, 403);
        assert.equal(json.error?.code, "CLIENT_TENANT_OVERRIDE");
    });

    // Test 5: Invalid date is rejected.
    await t.test("invalid dashboard date returns 400", async () => {
        const response = await fetch(
            `${baseUrl}/api/v1/teacher/dashboard?date=2026-02-30`,
            {
                headers: {
                    Authorization: `Bearer ${teacherToken}`
                }
            }
        );

        const json = await response.json();

        assert.equal(response.status, 400);
        assert.equal(json.success, false);
        assert.equal(json.error?.code, "VALIDATION_ERROR");
    });

    // Test 6: Valid teacher can access the dashboard.
    await t.test("authenticated teacher receives dashboard response", async () => {
        const response = await fetch(
            `${baseUrl}/api/v1/teacher/dashboard`,
            {
                headers: {
                    Authorization: `Bearer ${teacherToken}`
                }
            }
        );

        const json = await response.json();

        assert.equal(response.status, 200);
        assert.equal(json.success, true);
        assert.equal(json.error, null);

        assert.ok(json.meta?.requestId);

        assert.ok(json.data.teacher);
        assert.ok(json.data.academicYear);
        assert.ok(json.data.summary);

        assert.ok(Array.isArray(json.data.todayClasses));
        assert.ok(Array.isArray(json.data.upcomingClasses));
        assert.ok(Array.isArray(json.data.tasks));
        assert.ok(Array.isArray(json.data.notifications));

        assert.ok(json.data.sources);
        assert.equal(json.data.sources.timetable, "SUCCESS");
        assert.equal(json.data.sources.teachingStudio, "SUCCESS");
        assert.equal(json.data.sources.assessment, "SUCCESS");
        assert.equal(json.data.sources.notifications, "SUCCESS");
        assert.equal(typeof json.data.summary.todayClasses, "number");
        assert.equal(typeof json.data.summary.completedClasses, "number");
        assert.equal(typeof json.data.summary.upcomingClasses, "number");
        assert.equal(typeof json.data.summary.pendingTasks, "number");
        assert.equal(typeof json.data.summary.unreadNotifications, "number");
        assert.equal(typeof json.data.summary.draftLessons, "number");
        assert.equal(typeof json.data.summary.pendingGrading, "number");
        assert.ok(Array.isArray(json.data.quickActions));
        assert.equal(json.data.quickActions.length, 4);
        assert.equal(json.data.quickActions.find((a) => a.key === "START_LIVE_CLASS")?.enabled, true);
        assert.equal(json.data.preferences?.layoutMode, "STANDARD");
    });

    // Test 6b: GET /api/v1/teacher/dashboard/summary endpoint verification.
    await t.test("authenticated teacher receives summary dashboard response", async () => {
        const response = await fetch(
            `${baseUrl}/api/v1/teacher/dashboard/summary`,
            {
                headers: {
                    Authorization: `Bearer ${teacherToken}`
                }
            }
        );

        const json = await response.json();

        assert.equal(response.status, 200);
        assert.equal(json.success, true);
        assert.ok(json.data.teacher);
        assert.equal(json.data.schoolTimezone, "Asia/Kolkata");
        assert.ok(json.data.summary);
        assert.equal(json.data.sources?.timetable, "SUCCESS");
        assert.equal(json.data.sources?.teachingStudio, "SUCCESS");
        assert.equal(json.data.sources?.assessment, "SUCCESS");
        assert.equal(json.data.sources?.notifications, "SUCCESS");
        assert.equal(typeof json.data.summary.todayClasses, "number");
        assert.equal(typeof json.data.summary.completedClasses, "number");
        assert.equal(typeof json.data.summary.upcomingClasses, "number");
        assert.equal(typeof json.data.summary.pendingTasks, "number");
        assert.equal(typeof json.data.summary.unreadNotifications, "number");
        assert.equal("tasks" in json.data, false);
    });

    // Test 7: Verify request ID response header if provided.
    await t.test("dashboard response includes request ID", async () => {
        const response = await fetch(
            `${baseUrl}/api/v1/teacher/dashboard`,
            {
                headers: {
                    Authorization: `Bearer ${teacherToken}`
                }
            }
        );

        const json = await response.json();

        assert.ok(json.meta?.requestId);
        assert.ok(
            response.headers.get("x-request-id") ||
            json.meta.requestId
        );
    });

    // Test 8: GET /api/v1/teacher/dashboard/today endpoint verification.
    await t.test("authenticated teacher receives today dashboard response", async () => {
        const response = await fetch(
            `${baseUrl}/api/v1/teacher/dashboard/today`,
            {
                headers: {
                    Authorization: `Bearer ${teacherToken}`
                }
            }
        );

        const json = await response.json();

        assert.equal(response.status, 200);
        assert.equal(json.success, true);
        assert.ok(json.meta?.requestId);
        assert.ok(json.data.date);
        assert.equal(json.data.timezone, "Asia/Kolkata");
        assert.ok(json.data.academicYear);
        assert.ok(Array.isArray(json.data.assignedSections));
        assert.ok(Array.isArray(json.data.classes));
        assert.equal(typeof json.data.metrics.todayClasses, "number");
        assert.equal(typeof json.data.metrics.completedClasses, "number");
        assert.equal(json.data.sourceStatus, "SUCCESS");
    });

    // Test 9: GET /api/v1/teacher/dashboard/upcoming endpoint verification.
    await t.test("authenticated teacher receives upcoming dashboard response with pagination", async () => {
        const response = await fetch(
            `${baseUrl}/api/v1/teacher/dashboard/upcoming?days=14&page=1&limit=10`,
            {
                headers: {
                    Authorization: `Bearer ${teacherToken}`
                }
            }
        );

        const json = await response.json();

        assert.equal(response.status, 200);
        assert.equal(json.success, true);
        assert.ok(json.meta?.requestId);
        assert.ok(json.data.fromDate);
        assert.ok(json.data.toDate);
        assert.equal(json.data.days, 14);
        assert.ok(Array.isArray(json.data.classes));
        assert.equal(json.data.pagination.page, 1);
        assert.equal(json.data.pagination.limit, 10);
        assert.equal(json.data.sourceStatus, "SUCCESS");
    });

    // Test 10: GET /api/v1/teacher/dashboard/pending-work endpoint verification.
    await t.test("authenticated teacher receives pending work response with filters and metrics", async () => {
        const response = await fetch(
            `${baseUrl}/api/v1/teacher/dashboard/pending-work?category=ASSESSMENT_GRADING&priority=HIGH`,
            {
                headers: {
                    Authorization: `Bearer ${teacherToken}`
                }
            }
        );

        const json = await response.json();

        assert.equal(response.status, 200);
        assert.equal(json.success, true);
        assert.ok(json.meta?.requestId);
        assert.ok(Array.isArray(json.data.tasks));
        assert.ok(json.data.pagination);
        assert.equal(typeof json.data.metrics?.draftLessons, "number");
        assert.equal(typeof json.data.metrics?.pendingGrading, "number");
        assert.equal(json.data.sourceStatus, "SUCCESS");
    });

    // Test 11: GET /api/v1/teacher/dashboard/alerts endpoint verification.
    await t.test("authenticated teacher receives alerts response with pagination and unreadCount", async () => {
        const response = await fetch(
            `${baseUrl}/api/v1/teacher/dashboard/alerts?unreadOnly=false&page=1&limit=5`,
            {
                headers: {
                    Authorization: `Bearer ${teacherToken}`
                }
            }
        );

        const json = await response.json();

        assert.equal(response.status, 200);
        assert.equal(json.success, true);
        assert.ok(json.meta?.requestId);
        assert.equal(typeof json.data.unreadCount, "number");
        assert.ok(Array.isArray(json.data.notifications));
        assert.equal(json.data.pagination.page, 1);
        assert.equal(json.data.pagination.limit, 5);
        assert.equal(json.data.sourceStatus, "SUCCESS");
    });

    // Test 12: Sub-endpoints enforce tenant isolation against client override.
    await t.test("sub-endpoints reject client schoolId query override with 403", async () => {
        const subEndpoints = [
            "/api/v1/teacher/dashboard/summary?schoolId=999",
            "/api/v1/teacher/dashboard/today?schoolId=999",
            "/api/v1/teacher/dashboard/upcoming?schoolId=999",
            "/api/v1/teacher/dashboard/pending-work?schoolId=999",
            "/api/v1/teacher/dashboard/alerts?schoolId=999"
        ];

        for (const endpoint of subEndpoints) {
            const response = await fetch(`${baseUrl}${endpoint}`, {
                headers: { Authorization: `Bearer ${teacherToken}` }
            });
            const json = await response.json();
            assert.equal(response.status, 403);
            assert.equal(json.error?.code, "CLIENT_TENANT_OVERRIDE");
        }
    });

    // Test 13: Sub-endpoints enforce teacher role authorization.
    await t.test("sub-endpoints reject non-teacher roles with 403", async () => {
        const subEndpoints = [
            "/api/v1/teacher/dashboard/summary",
            "/api/v1/teacher/dashboard/today",
            "/api/v1/teacher/dashboard/upcoming",
            "/api/v1/teacher/dashboard/pending-work",
            "/api/v1/teacher/dashboard/alerts"
        ];

        for (const endpoint of subEndpoints) {
            const response = await fetch(`${baseUrl}${endpoint}`, {
                headers: { Authorization: `Bearer ${adminToken}` }
            });
            const json = await response.json();
            assert.equal(response.status, 403);
            assert.equal(json.error?.code, "ROLE_ACCESS_DENIED");
        }
    });

    // Test 14: Student role cannot access dashboard, and unassigned teacher receives safe empty dashboard.
    await t.test("student receives 403 and unassigned teacher receives 200 with empty assignedSections", async () => {
        const suffix = `${process.pid}.${Date.now()}`;
        const studentEmail = `temp.student.${suffix}@pilotschool.example`;
        const unassignedEmail = `temp.unassigned.${suffix}@pilotschool.example`;
        const hash = await bcrypt.hash("TempPass@12345", 10);

        const createdIds = [];

        try {
            const sRes = await executeMutation(
                `INSERT INTO users (school_id, name, email, password_hash, role, is_active)
                 VALUES (1, 'Temp Student', ?, ?, 'STUDENT', 1)`,
                [studentEmail, hash]
            );
            createdIds.push(sRes.insertId);

            const tRes = await executeMutation(
                `INSERT INTO users (school_id, name, email, password_hash, role, is_active)
                 VALUES (1, 'Unassigned Teacher', ?, ?, 'TEACHER', 1)`,
                [unassignedEmail, hash]
            );
            createdIds.push(tRes.insertId);

            const studentLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    schoolCode: "PILOT-001",
                    email: studentEmail,
                    password: "TempPass@12345"
                })
            });
            const studentToken = (await studentLogin.json()).data.accessToken;

            const studentDash = await fetch(`${baseUrl}/api/v1/teacher/dashboard`, {
                headers: { Authorization: `Bearer ${studentToken}` }
            });
            assert.equal(studentDash.status, 403);
            assert.equal((await studentDash.json()).error?.code, "ROLE_ACCESS_DENIED");

            const unassignedLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    schoolCode: "PILOT-001",
                    email: unassignedEmail,
                    password: "TempPass@12345"
                })
            });
            const unassignedToken = (await unassignedLogin.json()).data.accessToken;

            const emptyToday = await fetch(`${baseUrl}/api/v1/teacher/dashboard/today`, {
                headers: { Authorization: `Bearer ${unassignedToken}` }
            });
            assert.equal(emptyToday.status, 200);
            const emptyTodayJson = await emptyToday.json();
            assert.deepEqual(emptyTodayJson.data.assignedSections, []);

            const emptyDash = await fetch(`${baseUrl}/api/v1/teacher/dashboard`, {
                headers: { Authorization: `Bearer ${unassignedToken}` }
            });
            assert.equal(emptyDash.status, 200);
            const emptyDashJson = await emptyDash.json();
            assert.equal(emptyDashJson.data.quickActions.find((a) => a.key === "START_LIVE_CLASS")?.enabled, false);
        } finally {
            for (const id of createdIds) {
                await executeMutation("DELETE FROM users WHERE id = ?", [id]);
            }
        }
    });

    // Test 15: Client teacherId query override & out-of-bounds pagination rejected cleanly.
    await t.test("client identity overrides and out-of-bounds pagination return 400 VALIDATION_ERROR", async () => {
        for (const badPath of [
            "/api/v1/teacher/dashboard?teacherId=1",
            "/api/v1/teacher/dashboard/upcoming?limit=51",
            "/api/v1/teacher/dashboard/alerts?page=0",
            "/api/v1/teacher/dashboard/pending-work?category=UNKNOWN"
        ]) {
            const res = await fetch(`${baseUrl}${badPath}`, {
                headers: { Authorization: `Bearer ${teacherToken}` }
            });
            const json = await res.json();
            assert.equal(res.status, 400);
            assert.equal(json.error?.code, "VALIDATION_ERROR");
        }
    });

    // Always close the server and database pool.
    t.after(async () => {
        if (server?.listening) {
            await new Promise((resolve, reject) => {
                server.close((error) => {
                    if (error) reject(error);
                    else resolve();
                });
            });
        }

        await closeDatabasePool();
    });
});
