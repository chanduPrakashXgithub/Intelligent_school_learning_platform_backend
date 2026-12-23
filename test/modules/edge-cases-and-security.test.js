import assert from "node:assert/strict";
import test from "node:test";

import { executeQuery } from "../../src/core/database/query.js";
import app from "../../src/app.js";
import {
    createSchoolSandbox,
    loginViaApi,
    requestJson,
    shutdownDb,
    startTestServer
} from "./_helpers.js";

test("Edge Cases, Security Hardening, Audit Purity & Route Uniqueness Suite", async (t) => {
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

    server = await startTestServer();
    sandbox = await createSchoolSandbox("edge");

    const teacher1Token = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.teacher1.email
    });
    const teacher2Token = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.teacher2.email
    });
    const student1Token = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.student1.email
    });

    await t.test("Express router contains no duplicate method+path route registrations under /api/v1", () => {
        const seen = new Set();
        const duplicates = [];

        const probePrefixes = [
            "/teacher/dashboard",
            "/teacher/analytics",
            "/dashboard",
            "/analytics",
            "/lesson-studio",
            "/workspace",
            "/teacher",
            "/student",
            "/course-admin",
            "/health",
            "/auth",
            "/classes"
        ];

        function resolveLayerMountPrefix(layer) {
            if (typeof layer.matchers?.[0] !== "function") return "";
            for (const candidate of probePrefixes) {
                const matched = layer.matchers[0](candidate);
                if (matched && matched.path === candidate) {
                    return candidate;
                }
            }
            return "";
        }

        function collectFromRouter(routerStack, prefix) {
            for (const layer of routerStack || []) {
                if (layer.route) {
                    const routePath = layer.route.path === "/" ? "" : layer.route.path;
                    const fullPath = `${prefix}${routePath}` || "/";
                    const methods = Object.keys(layer.route.methods).filter((m) => layer.route.methods[m]);
                    for (const m of methods) {
                        const key = `${m.toUpperCase()} ${fullPath}`;
                        if (seen.has(key)) duplicates.push(key);
                        seen.add(key);
                    }
                } else if (layer.name === "router" && layer.handle?.stack) {
                    const childPrefix = resolveLayerMountPrefix(layer);
                    collectFromRouter(layer.handle.stack, `${prefix}${childPrefix}`);
                }
            }
        }

        const v1Mount = (app.router?.stack || []).find(
            (l) => l.name === "router" && l.matchers?.[0]?.("/api/v1")?.path === "/api/v1"
        );
        assert.ok(v1Mount, "Expected /api/v1 router mounted on app");
        collectFromRouter(v1Mount.handle.stack, "/api/v1");
        assert.ok(seen.size >= 90, `Expected full Teacher route surface, got ${seen.size}`);
        assert.deepEqual(duplicates, [], `Unexpected duplicate routes: ${duplicates.join(", ")}`);
    });

    await t.test("Communication messages, HTML stripping, PATCH, read checkpoints, abuse reports & recipients", async () => {
        const stuRecip = await requestJson(server.baseUrl, "/api/v1/teacher/communication/recipients/students?search=' OR 1=1 --", {
            token: teacher1Token
        });
        assert.equal(stuRecip.status, 200);
        assert.equal(stuRecip.json.data.items.length, 0);

        const secRecip = await requestJson(server.baseUrl, "/api/v1/teacher/communication/recipients/sections", {
            token: teacher1Token
        });
        assert.equal(secRecip.status, 200);
        assert.ok(secRecip.json.data.items.some((s) => s.sectionId === sandbox.section1Id));

        // Start direct conversation with student1
        const convRes = await requestJson(server.baseUrl, "/api/v1/teacher/conversations", {
            method: "POST",
            token: teacher1Token,
            body: {
                conversationType: "DIRECT",
                recipientUserId: sandbox.student1.id,
                initialMessage: "<script>alert('xss')</script>Check homework problem 4."
            }
        });
        assert.equal(convRes.status, 201);
        const convId = convRes.json.data.conversationId;

        // Send a second message with Idempotency-Key & HTML sanitization
        const idemKey = `msg-idem-${Date.now()}`;
        const send1 = await requestJson(server.baseUrl, `/api/v1/teacher/conversations/${convId}/messages`, {
            method: "POST",
            token: teacher1Token,
            headers: { "Idempotency-Key": idemKey },
            body: {
                body: "<b>Reminder:</b> show all working steps.<script>evil()</script>"
            }
        });
        assert.equal(send1.status, 201);
        assert.equal(send1.json.data.body.includes("<script>"), false);
        assert.equal(send1.json.data.body.includes("<b>"), false);
        assert.ok(send1.json.data.body.includes("show all working steps."));

        // Same Idempotency-Key + same payload replays cleanly
        const replay = await requestJson(server.baseUrl, `/api/v1/teacher/conversations/${convId}/messages`, {
            method: "POST",
            token: teacher1Token,
            headers: { "Idempotency-Key": idemKey },
            body: {
                body: "<b>Reminder:</b> show all working steps.<script>evil()</script>"
            }
        });
        assert.equal(replay.json.data.messageId, send1.json.data.messageId);

        // Same Idempotency-Key + different payload -> 409 conflict
        const conflict = await requestJson(server.baseUrl, `/api/v1/teacher/conversations/${convId}/messages`, {
            method: "POST",
            token: teacher1Token,
            headers: { "Idempotency-Key": idemKey },
            body: { body: "Different payload!" }
        });
        assert.equal(conflict.status, 409);

        // List messages & mark read
        const msgList = await requestJson(server.baseUrl, `/api/v1/teacher/conversations/${convId}/messages`, {
            token: teacher1Token
        });
        assert.equal(msgList.status, 200);
        assert.equal(msgList.json.data.items.length, 2);

        const markRead = await requestJson(server.baseUrl, `/api/v1/teacher/conversations/${convId}/read`, {
            method: "POST",
            token: teacher1Token,
            body: { lastReadMessageId: send1.json.data.messageId }
        });
        assert.equal(markRead.status, 200);
        assert.equal(markRead.json.data.unreadCount, 0);

        // Update mute preference on conversation; non-participant teacher2 gets 404
        assert.equal((await requestJson(server.baseUrl, `/api/v1/teacher/conversations/${convId}`, {
            method: "PATCH",
            token: teacher1Token,
            body: { isMuted: true }
        })).json.data.isMuted, true);

        assert.equal((await requestJson(server.baseUrl, `/api/v1/teacher/conversations/${convId}`, {
            method: "PATCH",
            token: teacher2Token,
            body: { isMuted: true }
        })).status, 404);

        // Report message works for participant and returns 404 for non-participant
        const reportRes = await requestJson(server.baseUrl, `/api/v1/teacher/messages/${send1.json.data.messageId}/report`, {
            method: "POST",
            token: teacher1Token,
            body: { reasonCode: "OTHER", explanation: "Test audit report" }
        });
        assert.equal(reportRes.status, 201);
        assert.equal(reportRes.json.data.status, "OPEN");

        assert.equal((await requestJson(server.baseUrl, `/api/v1/teacher/messages/${send1.json.data.messageId}/report`, {
            method: "POST",
            token: teacher2Token,
            body: { reasonCode: "SPAM" }
        })).status, 404);
    });

    await t.test("Analytics metric-definitions, invalid window guards, and student role denial", async () => {
        const defs = await requestJson(server.baseUrl, "/api/v1/teacher/analytics/metric-definitions", {
            token: teacher1Token
        });
        assert.equal(defs.status, 200);
        assert.equal(defs.json.data.metrics.length, 7);

        // Reversed date range & > 366-day range rejected cleanly with 400
        assert.equal((await requestJson(
            server.baseUrl,
            "/api/v1/teacher/analytics/overview?from=2026-12-10&to=2026-12-01",
            { token: teacher1Token }
        )).status, 400);

        assert.equal((await requestJson(
            server.baseUrl,
            "/api/v1/teacher/analytics/overview?from=2025-01-01&to=2026-06-01",
            { token: teacher1Token }
        )).status, 400);

        // Student cannot access analytics or profile endpoints
        assert.equal((await requestJson(server.baseUrl, "/api/v1/teacher/analytics/overview", { token: student1Token })).status, 403);
        assert.equal((await requestJson(server.baseUrl, "/api/v1/teacher/profile", { token: student1Token })).status, 403);
    });

    await t.test("Teacher Profile governance, timezone isolation, mass-assignment block, and password audit purity", async () => {
        const assignmentsRes = await requestJson(server.baseUrl, "/api/v1/teacher/profile/assignments", {
            token: teacher1Token
        });
        assert.equal(assignmentsRes.status, 200);
        assert.ok(assignmentsRes.json.data.assignments.length >= 1);

        const privacyRes = await requestJson(server.baseUrl, "/api/v1/teacher/profile/privacy-summary", {
            token: teacher1Token
        });
        assert.equal(privacyRes.status, 200);
        assert.ok(Array.isArray(privacyRes.json.data.readOnlyInstitutionalFields));

        // Mass-assignment & tenant-override defense on PATCH /profile
        const tenantOverrideRes = await requestJson(server.baseUrl, "/api/v1/teacher/profile", {
            method: "PATCH",
            token: teacher1Token,
            body: { schoolId: "999", professionalBiography: "Tampered" }
        });
        assert.equal(tenantOverrideRes.status, 403);
        assert.equal(tenantOverrideRes.json.error.code, "CLIENT_TENANT_OVERRIDE");

        for (const badBody of [
            { role: "SCHOOL_ADMIN" },
            { isActive: false },
            { email: "hacked@example.com" },
            { name: "Renamed Teacher" }
        ]) {
            const res = await requestJson(server.baseUrl, "/api/v1/teacher/profile", {
                method: "PATCH",
                token: teacher1Token,
                body: badBody
            });
            assert.equal(res.status, 400);
            assert.equal(res.json.error.code, "VALIDATION_ERROR");
        }

        // Personal UI timezone preference persists without changing schools.timezone
        const prefRes = await requestJson(server.baseUrl, "/api/v1/teacher/preferences", {
            method: "PATCH",
            token: teacher1Token,
            body: { "ui.displayTimezone": "America/New_York" }
        });
        assert.equal(prefRes.status, 200);
        assert.equal(prefRes.json.data.preferences["ui.displayTimezone"], "America/New_York");
        assert.equal(prefRes.json.data.schoolTimezone, "Asia/Kolkata");

        assert.equal((await requestJson(server.baseUrl, "/api/v1/teacher/preferences", {
            method: "PATCH",
            token: teacher1Token,
            body: { "unknown.key": "hacked" }
        })).status, 400);

        const secSummary = await requestJson(server.baseUrl, "/api/v1/teacher/account/security-summary", {
            token: teacher1Token
        });
        assert.equal(secSummary.status, 200);
        assert.ok(secSummary.json.data.activeSessionsCount >= 1);

        const sessionsRes = await requestJson(server.baseUrl, "/api/v1/teacher/account/sessions", {
            token: teacher1Token
        });
        assert.equal(sessionsRes.status, 200);

        // Wrong currentPassword -> 401; reuse -> 409; valid change -> revokes old JWT & logs clean audit
        assert.equal((await requestJson(server.baseUrl, "/api/v1/teacher/account/security/change-password", {
            method: "POST",
            token: teacher1Token,
            body: { currentPassword: "WrongPassword@999", newPassword: "NewStrongPass@999" }
        })).status, 401);

        assert.equal((await requestJson(server.baseUrl, "/api/v1/teacher/account/security/change-password", {
            method: "POST",
            token: teacher1Token,
            body: { currentPassword: "TestPassword@123", newPassword: "TestPassword@123" }
        })).status, 409);

        const newSecret = "NewStrongPass@2027!";
        const chgRes = await requestJson(server.baseUrl, "/api/v1/teacher/account/security/change-password", {
            method: "POST",
            token: teacher1Token,
            body: { currentPassword: "TestPassword@123", newPassword: newSecret }
        });
        assert.equal(chgRes.status, 200);
        assert.equal(chgRes.json.data.passwordChanged, true);

        // Old token invalidated immediately
        assert.equal((await requestJson(server.baseUrl, "/api/v1/teacher/profile", {
            token: teacher1Token
        })).status, 401);

        // Login with new password succeeds
        const newToken = await loginViaApi(server.baseUrl, {
            schoolCode: sandbox.schoolCode,
            email: sandbox.teacher1.email,
            password: newSecret
        });
        assert.equal((await requestJson(server.baseUrl, "/api/v1/teacher/profile", { token: newToken })).status, 200);

        // teacher_profile_audit never stores plaintext password
        const audits = await executeQuery(
            `SELECT action, CAST(change_metadata AS CHAR) AS metaText
             FROM teacher_profile_audit
             WHERE school_id = ? AND user_id = ?`,
            [sandbox.schoolId, sandbox.teacher1.id]
        );
        const pwdAudit = audits.find((a) => a.action === "PASSWORD_CHANGED");
        assert.ok(pwdAudit);
        assert.equal(pwdAudit.metaText.includes(newSecret), false);
        assert.equal(pwdAudit.metaText.includes("TestPassword@123"), false);
    });
});
