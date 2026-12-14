import assert from "node:assert/strict";
import test from "node:test";

import { executeMutation, executeQuery } from "../../src/core/database/query.js";
import {
    createRawWsClient,
    createSchoolSandbox,
    loginViaApi,
    requestJson,
    shutdownDb,
    startTestServer
} from "./_helpers.js";

const VALID_PNG_BYTES = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89
]);

test("Module 08 Communication & Notifications + Module 10 Profile & Preferences Integration", async (t) => {
    let server = null;
    let sandbox = null;
    let wsTeacher1 = null;
    let wsStudent1 = null;

    t.after(async () => {
        try {
            if (wsTeacher1) await wsTeacher1.close();
            if (wsStudent1) await wsStudent1.close();
            if (server) await server.close();
        } finally {
            try {
                if (sandbox) await sandbox.cleanup();
            } finally {
                await shutdownDb();
            }
        }
    });

    server = await startTestServer({ withWebSockets: true });
    sandbox = await createSchoolSandbox("m08m10");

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
    const adminToken = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.admin.email
    });

    await t.test("Mod 08 Notifications, WS push, preferences skip-tracking, and sanitized announcements", async () => {
        // Teacher disables EMAIL channel while keeping IN_APP enabled -> triggers SKIPPED_BY_PREFERENCE delivery record
        const prefRes = await requestJson(server.baseUrl, "/api/v1/teacher/notification-preferences", {
            method: "PATCH",
            token: teacher1Token,
            body: { channels: { EMAIL: false }, categories: { COMMUNICATION: true } }
        });
        assert.equal(prefRes.status, 200);

        // Cannot disable mandatory SYSTEM notifications or IN_APP channel
        assert.equal((await requestJson(server.baseUrl, "/api/v1/teacher/notification-preferences", {
            method: "PATCH",
            token: teacher1Token,
            body: { categories: { SYSTEM: false } }
        })).status, 422);

        // Connect WebSocket client on /ws/notifications for teacher1 & student1
        wsTeacher1 = createRawWsClient(`${server.wsBaseUrl}/ws/notifications`, teacher1Token);
        wsStudent1 = createRawWsClient(`${server.wsBaseUrl}/ws/notifications`, student1Token);
        await wsTeacher1.connect();
        await wsStudent1.connect();

        const syncEvt = await wsTeacher1.waitForEvent((m) => m.eventType === "NOTIFICATION.SYNC");
        assert.equal(typeof syncEvt.payload.unreadCount, "number");

        // Admin publishes sanitized announcement -> strips <script> & pushes real-time WS NOTIFICATION.CREATED to teacher1
        const annRes = await requestJson(server.baseUrl, "/api/v1/admin/announcements", {
            method: "POST",
            token: adminToken,
            body: {
                title: "<b>Staff Meeting</b> Tomorrow",
                body: "<script>alert(1)</script>Assemble at 08:30 IST in Hall B.",
                priority: "HIGH",
                audienceScope: "TEACHERS",
                requiresAcknowledgment: true
            }
        });
        assert.equal(annRes.status, 201);
        const announcementId = annRes.json.data.id;

        const wsNotif = await wsTeacher1.waitForEvent((m) => m.eventType === "NOTIFICATION.CREATED");
        assert.equal(wsNotif.payload.eventType, "ANNOUNCEMENT_PUBLISHED");

        // Verify unread notifications via REST + unreadOnly=true + dashboard alerts
        const listUnread = await requestJson(
            server.baseUrl,
            "/api/v1/teacher/notifications?unreadOnly=true",
            { token: teacher1Token }
        );
        assert.equal(listUnread.status, 200);
        assert.ok(listUnread.json.data.items.length >= 1);
        const notifId = listUnread.json.data.items[0].id;

        // Verify EMAIL SKIPPED_BY_PREFERENCE row recorded in notification_deliveries
        const delivRows = await executeQuery(
            `SELECT channel, delivery_status FROM notification_deliveries WHERE school_id = ? AND notification_id = ?`,
            [sandbox.schoolId, notifId]
        );
        assert.ok(delivRows.some((d) => d.channel === "IN_APP" && d.delivery_status === "DELIVERED"));
        assert.ok(delivRows.some((d) => d.channel === "EMAIL" && d.delivery_status === "SKIPPED_BY_PREFERENCE"));

        const dashAlerts = await requestJson(server.baseUrl, "/api/v1/teacher/dashboard/alerts", { token: teacher1Token });
        assert.equal(dashAlerts.status, 200);
        assert.ok(dashAlerts.json.data.unreadCount >= 1);

        // Acknowledge announcement & mark read
        assert.equal((await requestJson(
            server.baseUrl,
            `/api/v1/teacher/announcements/${announcementId}/acknowledge`,
            { method: "POST", token: teacher1Token, body: {} }
        )).status, 200);
        assert.equal((await requestJson(
            server.baseUrl,
            `/api/v1/teacher/notifications/${notifId}/read`,
            { method: "POST", token: teacher1Token, body: {} }
        )).status, 200);

        // Expired announcement returns 404
        const expAnn = await requestJson(server.baseUrl, "/api/v1/admin/announcements", {
            method: "POST",
            token: adminToken,
            body: {
                title: "Past Notice",
                body: "Already expired notice",
                audienceScope: "SCHOOL_WIDE",
                expiresAt: new Date(Date.now() - 60_000).toISOString()
            }
        });
        assert.equal(expAnn.status, 201);
        assert.equal((await requestJson(
            server.baseUrl,
            `/api/v1/teacher/announcements/${expAnn.json.data.id}`,
            { token: teacher1Token }
        )).status, 404);
    });

    await t.test("Mod 08 Direct & Class messaging, recipient boundaries, guardian unavailability, and participant withdrawal sync", async () => {
        const overviewRes = await requestJson(server.baseUrl, "/api/v1/teacher/communication/overview", {
            token: teacher1Token
        });
        assert.equal(overviewRes.status, 200);
        assert.equal(typeof overviewRes.json.data.activeConversations, "number");
        assert.equal(typeof overviewRes.json.data.unreadMessages, "number");

        const guardianList = await requestJson(server.baseUrl, "/api/v1/teacher/communication/recipients/guardians", {
            token: teacher1Token
        });
        assert.equal(guardianList.status, 200);
        assert.ok(guardianList.json.data.items.some((g) => g.studentId === sandbox.student1.id && g.guardianName === "Parent Name"));

        const guardianThreadRes = await requestJson(server.baseUrl, "/api/v1/teacher/conversations", {
            method: "POST",
            token: teacher1Token,
            body: {
                conversationType: "GUARDIAN",
                recipientUserId: sandbox.student1.id,
                initialMessage: "Attempt guardian thread"
            }
        });
        assert.equal(guardianThreadRes.status, 403);
        assert.equal(guardianThreadRes.json.error.code, "GUARDIAN_MESSAGING_UNAVAILABLE");

        // Direct conversation with student1 works; with unassigned student3 is 403!
        const crossStuConv = await requestJson(server.baseUrl, "/api/v1/teacher/conversations", {
            method: "POST",
            token: teacher1Token,
            body: {
                conversationType: "DIRECT",
                recipientUserId: sandbox.student3.id,
                initialMessage: "Hello unauthorized"
            }
        });
        assert.equal(crossStuConv.status, 403);

        const convRes = await requestJson(server.baseUrl, "/api/v1/teacher/conversations", {
            method: "POST",
            token: teacher1Token,
            body: {
                conversationType: "DIRECT",
                recipientUserId: sandbox.student1.id,
                initialMessage: "Please bring your geometry notebook tomorrow."
            }
        });
        assert.equal(convRes.status, 201);
        const convId = convRes.json.data.conversationId;

        // Teacher2 cannot view or send messages to Teacher1's direct conversation
        assert.equal((await requestJson(
            server.baseUrl,
            `/api/v1/teacher/conversations/${convId}`,
            { token: teacher2Token }
        )).status, 404);

        // Class message broadcasts to enrolled active students; when student2 is withdrawn, next broadcast marks them LEFT
        const classMsg1 = await requestJson(server.baseUrl, "/api/v1/teacher/class-messages", {
            method: "POST",
            token: teacher1Token,
            body: { sectionId: sandbox.section1Id, title: "Class Reminder", body: "Homework sheet uploaded." }
        });
        assert.equal(classMsg1.status, 201);
        assert.equal(classMsg1.json.data.recipientCount, 2);
        const classConvId = classMsg1.json.data.conversationId;

        await executeMutation(
            `UPDATE student_enrollments SET status = 'WITHDRAWN' WHERE school_id = ? AND student_id = ?`,
            [sandbox.schoolId, sandbox.student2.id]
        );
        const classMsg2 = await requestJson(server.baseUrl, "/api/v1/teacher/class-messages", {
            method: "POST",
            token: teacher1Token,
            body: { sectionId: sandbox.section1Id, body: "Second broadcast after withdrawal." }
        });
        assert.equal(classMsg2.status, 201);
        assert.equal(classMsg2.json.data.recipientCount, 1);

        const partRows = await executeQuery(
            `SELECT status FROM communication_participants WHERE school_id = ? AND conversation_id = ? AND user_id = ?`,
            [sandbox.schoolId, classConvId, sandbox.student2.id]
        );
        assert.equal(partRows[0].status, "LEFT");
    });

    await t.test("Mod 10 Profile optimistic lock, XSS rejection, avatar upload, preferences -> Dashboard integration", async () => {
        const profGet = await requestJson(server.baseUrl, "/api/v1/teacher/profile", { token: teacher1Token });
        assert.equal(profGet.status, 200);
        const curVersion = profGet.json.data.profile.version;

        // Pure HTML tag bio returns 400 VALIDATION_ERROR
        const xssBio = await requestJson(server.baseUrl, "/api/v1/teacher/profile", {
            method: "PATCH",
            token: teacher1Token,
            body: { professionalBiography: "<script>alert(1)</script>" }
        });
        assert.equal(xssBio.status, 400);

        // Stale expectedVersion returns 409 PROFILE_VERSION_CONFLICT with currentVersion in details!
        const okUpd = await requestJson(server.baseUrl, "/api/v1/teacher/profile", {
            method: "PATCH",
            token: teacher1Token,
            body: {
                professionalBiography: "Senior Mathematics Educator with 10 years experience.",
                qualifications: "M.Sc. Mathematics, B.Ed.",
                expectedVersion: curVersion
            }
        });
        assert.equal(okUpd.status, 200);

        const staleUpd = await requestJson(server.baseUrl, "/api/v1/teacher/profile", {
            method: "PATCH",
            token: teacher1Token,
            body: {
                professionalBiography: "Conflicting update",
                expectedVersion: curVersion
            }
        });
        assert.equal(staleUpd.status, 409);
        assert.equal(staleUpd.json.error.code, "PROFILE_VERSION_CONFLICT");
        assert.equal(staleUpd.json.error.details.currentVersion, curVersion + 1);

        // Avatar upload -> PUT -> complete -> signed downloadUrl present on profile -> delete avatar
        const avReq = await requestJson(server.baseUrl, "/api/v1/teacher/profile/image/upload-request", {
            method: "POST",
            token: teacher1Token,
            body: { originalFilename: "avatar.png", mimeType: "image/png", expectedByteSize: VALID_PNG_BYTES.length }
        });
        assert.equal(avReq.status, 201);
        await fetch(`${server.baseUrl}${avReq.json.data.uploadUrl}`, {
            method: "PUT",
            headers: { "Content-Type": "image/png" },
            body: VALID_PNG_BYTES
        });
        const avComplete = await requestJson(server.baseUrl, "/api/v1/teacher/profile/image/complete", {
            method: "POST",
            token: teacher1Token,
            body: { mediaAssetId: avReq.json.data.mediaAssetId }
        });
        assert.equal(avComplete.status, 200);
        assert.ok(avComplete.json.data.downloadUrl);

        assert.equal((await requestJson(server.baseUrl, "/api/v1/teacher/profile/image", {
            method: "DELETE",
            token: teacher1Token
        })).status, 200);

        // Preferences persistence reflects inside Dashboard (/api/v1/teacher/dashboard)
        const patchPref = await requestJson(server.baseUrl, "/api/v1/teacher/preferences", {
            method: "PATCH",
            token: teacher1Token,
            body: {
                "ui.theme": "dark",
                "dashboard.widgets": {
                    layoutMode: "COMPACT",
                    visibleWidgets: ["SUMMARY", "TODAY_CLASSES", "ALERTS"],
                    defaultUpcomingDays: 14,
                    compactMode: true
                }
            }
        });
        assert.equal(patchPref.status, 200);

        const dashRes = await requestJson(server.baseUrl, "/api/v1/teacher/dashboard", { token: teacher1Token });
        assert.equal(dashRes.status, 200);
        assert.equal(dashRes.json.data.preferences.layoutMode, "COMPACT");
        assert.equal(dashRes.json.data.preferences.compactMode, true);
        assert.deepEqual(dashRes.json.data.preferences.visibleWidgets, ["SUMMARY", "TODAY_CLASSES", "ALERTS"]);
    });
});
