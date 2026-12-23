import assert from "node:assert/strict";
import test from "node:test";

import app from "../../src/app.js";
import { teacherRouter, teacherRootRouter } from "../../src/modules/teacher/index.js";
import { studentRouter } from "../../src/modules/student/index.js";
import {
    createSchoolSandbox,
    loginViaApi,
    requestJson,
    shutdownDb,
    startTestServer
} from "../modules/_helpers.js";

function extractLayerPrefix(layer) {
    if (typeof layer.match === "function") {
        // Root-mounted (`router.use("/", sub)`) matches an arbitrary probe path; prefixed mounts do not.
        if (layer.match("/__route_probe__")) {
            return "";
        }
        for (const candidate of ["/dashboard", "/analytics", "/lesson-studio", "/workspace", "/health", "/auth", "/classes", "/teacher", "/student", "/course-admin"]) {
            if (layer.match(candidate)) {
                return candidate;
            }
        }
    }
    return "";
}

function collectMountedRoutes(routerStack, prefix = "", out = []) {
    for (const layer of routerStack || []) {
        if (layer.route) {
            const path = `${prefix}${layer.route.path === "/" ? "" : layer.route.path}` || "/";
            const methods = Object.keys(layer.route.methods).filter((m) => layer.route.methods[m]);
            for (const method of methods) {
                out.push(`${method.toUpperCase()} ${path}`);
            }
        } else if (layer.name === "router" && layer.handle?.stack) {
            const segment = extractLayerPrefix(layer);
            const nextPrefix = `${prefix}${segment}`.replace(/\/+/g, "/");
            collectMountedRoutes(layer.handle.stack, nextPrefix, out);
        }
    }
    return out;
}

test("Module Separation, Route Uniqueness & Role Boundary Verification Suite", async (t) => {
    let server = null;
    let sandbox = null;

    t.after(async () => {
        try {
            if (server) await server.close();
        } finally {
            try {
                if (sandbox) await sandbox.cleanup();
            } finally {
                await shutdownDb();
            }
        }
    });

    await t.test("Teacher and Student routers export valid Express middlewares without duplicate routes", () => {
        assert.equal(typeof teacherRouter, "function");
        assert.equal(typeof teacherRootRouter, "function");
        assert.equal(typeof studentRouter, "function");

        const stack = app.router?.stack ?? app._router?.stack;
        assert.ok(Array.isArray(stack) && stack.length > 0, "Express app router stack should be initialized");

        const studentRoutes = collectMountedRoutes(studentRouter.stack, "/api/v1/student");
        assert.equal(new Set(studentRoutes).size, studentRoutes.length, "Student router must not register duplicate routes");
        assert.ok(studentRoutes.includes("GET /api/v1/student/dashboard"));
        assert.ok(studentRoutes.includes("GET /api/v1/student/learning/subjects/:subjectId/chapters"));
        assert.ok(studentRoutes.includes("GET /api/v1/student/assessments"));
        assert.ok(studentRoutes.includes("GET /api/v1/student/live-classroom/sessions"));
        assert.ok(studentRoutes.includes("GET /api/v1/student/preferences"));
        assert.ok(studentRoutes.includes("POST /api/v1/student/account/security/change-password"));

        const teacherMountedRoutes = collectMountedRoutes(teacherRouter.stack, "/api/v1/teacher");
        const teacherRootRoutes = collectMountedRoutes(teacherRootRouter.stack, "/api/v1");
        const combinedTeacher = [...teacherMountedRoutes, ...teacherRootRoutes];
        assert.equal(new Set(combinedTeacher).size, combinedTeacher.length, "Teacher routers must not register duplicate routes");
        assert.ok(teacherMountedRoutes.includes("GET /api/v1/teacher/dashboard"));
        assert.ok(teacherMountedRoutes.includes("GET /api/v1/teacher/analytics/overview"));
        assert.ok(teacherRootRoutes.includes("GET /api/v1/teacher/communication/overview"));
        assert.ok(teacherRootRoutes.includes("GET /api/v1/teacher/resources"));

        // Confirm no route overlaps between studentRouter and teacher routers
        const overlap = studentRoutes.filter((r) => combinedTeacher.includes(r));
        assert.deepEqual(overlap, []);
    });

    server = await startTestServer();
    sandbox = await createSchoolSandbox("se-mod-sep");

    const teacherToken = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.teacher1.email
    });
    const studentToken = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.student1.email
    });

    await t.test("Teacher and Student HTTP endpoints remain intact and strictly isolated after folder separation", async () => {
        // Teacher endpoints work for teacher, reject student
        for (const teacherPath of [
            "/api/v1/teacher/dashboard",
            "/api/v1/teacher/profile",
            "/api/v1/teacher/classes",
            "/api/v1/teacher/assessments",
            "/api/v1/teacher/live-classroom/sessions",
            "/api/v1/teacher/analytics/overview",
            "/api/v1/teacher/communication/overview",
            "/api/v1/teacher/resources"
        ]) {
            const tRes = await requestJson(server.baseUrl, teacherPath, { token: teacherToken });
            assert.equal(tRes.status, 200, `Teacher expected 200 on ${teacherPath}, got ${tRes.status}`);

            const sRes = await requestJson(server.baseUrl, teacherPath, { token: studentToken });
            assert.equal(sRes.status, 403, `Student expected 403 on ${teacherPath}, got ${sRes.status}`);
        }

        // Student endpoints work for student, reject teacher
        for (const studentPath of [
            "/api/v1/student/dashboard",
            "/api/v1/student/profile",
            "/api/v1/student/preferences",
            "/api/v1/student/learning/subjects",
            "/api/v1/student/assessments",
            "/api/v1/student/live-classroom/sessions",
            "/api/v1/student/progress/overview",
            "/api/v1/student/notifications",
            "/api/v1/student/timetable/day"
        ]) {
            const sRes = await requestJson(server.baseUrl, studentPath, { token: studentToken });
            assert.equal(sRes.status, 200, `Student expected 200 on ${studentPath}, got ${sRes.status}`);

            const tRes = await requestJson(server.baseUrl, studentPath, { token: teacherToken });
            assert.equal(tRes.status, 403, `Teacher expected 403 on ${studentPath}, got ${tRes.status}`);
        }
    });
});
