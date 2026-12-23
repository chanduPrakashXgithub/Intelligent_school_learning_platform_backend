import assert from "node:assert/strict";
import test from "node:test";
import jwt from "jsonwebtoken";

import { executeQuery } from "../../src/core/database/query.js";
import { createVideoProviderService } from "../../src/modules/live-classroom/video-provider.service.js";
import {
    createRawWsClient,
    createSchoolSandbox,
    loginViaApi,
    requestJson,
    shutdownDb,
    startTestServer
} from "../modules/_helpers.js";

test("Live Classroom v2: Provider Tokens, Teaching Studio Sync, PDF/PPTX Export, Attendance & WebRTC Signaling", async (t) => {
    let server = null;
    let sandbox = null;
    let wsTeacher = null;
    let wsStudent = null;

    t.after(async () => {
        try {
            if (wsTeacher) await wsTeacher.close();
            if (wsStudent) await wsStudent.close();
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
    sandbox = await createSchoolSandbox("lcv2");

    const teacher1Token = await loginViaApi(server.baseUrl, { schoolCode: sandbox.schoolCode, email: sandbox.teacher1.email });
    const teacher2Token = await loginViaApi(server.baseUrl, { schoolCode: sandbox.schoolCode, email: sandbox.teacher2.email });
    const student1Token = await loginViaApi(server.baseUrl, { schoolCode: sandbox.schoolCode, email: sandbox.student1.email });
    const student3Token = await loginViaApi(server.baseUrl, { schoolCode: sandbox.schoolCode, email: sandbox.student3.email });

    await t.test("Video provider adapter generates valid LiveKit HS256 grants & falls back to WEBRTC_MESH", () => {
        const mesh = createVideoProviderService({ VIDEO_PROVIDER: "auto", JWT_SECRET: "a".repeat(32) });
        const meshInfo = mesh.getProviderInfo();
        assert.equal(meshInfo.provider, "WEBRTC_MESH");
        assert.equal(meshInfo.supportsRecording, false);

        const lkSecret = "livekit-test-secret-must-be-long-enough-12345";
        const lk = createVideoProviderService({
            VIDEO_PROVIDER: "auto",
            LIVEKIT_URL: "wss://live.example.com",
            LIVEKIT_API_KEY: "lk_key_1",
            LIVEKIT_API_SECRET: lkSecret,
            LIVE_RECORDING_ENABLED: "true",
            JWT_SECRET: "a".repeat(32)
        });
        assert.equal(lk.getProviderInfo().provider, "LIVEKIT");
        assert.equal(lk.getProviderInfo().supportsRecording, true);

        const stuTok = lk.createParticipantToken({
            schoolId: "1", sessionId: "42", userId: "99", userName: "Alice", role: "STUDENT",
            permissions: { allowStudentMic: true, allowStudentCamera: true, allowStudentScreenShare: false }
        });
        const decoded = jwt.verify(stuTok.accessToken, lkSecret);
        assert.equal(decoded.video.roomAdmin, false);
        assert.equal(decoded.video.roomJoin, true);
        assert.deepEqual(decoded.video.canPublishSources, ["camera", "microphone"]);
    });

    // Create Teaching Studio Workspace lesson for teacher1
    const createWsLesson = await requestJson(server.baseUrl, "/api/v1/teacher/workspace/lessons", {
        method: "POST",
        token: teacher1Token,
        body: {
            subjectId: sandbox.subject1Id,
            classId: sandbox.classId,
            title: "Quadratic Equations Live Deck",
            teachingStyle: "VISUAL_LEARNING"
        }
    });
    assert.equal(createWsLesson.status, 201);
    const studioLessonId = createWsLesson.json.data.id;

    await requestJson(server.baseUrl, `/api/v1/teacher/workspace/lessons/${studioLessonId}/autosave`, {
        method: "PUT",
        token: teacher1Token,
        body: {
            title: "Quadratic Equations Live Deck",
            sections: [
                { sectionType: "INTRODUCTION", title: "Why Quadratics Matter", contentText: "Parabolas appear in bridges and projectiles.", origin: "TEACHER_AUTHORED" },
                { sectionType: "MATH_EXAMPLE", title: "Solving x^2 - 5x + 6 = 0", contentText: "Factor as (x - 2)(x - 3) = 0, so x = 2 or x = 3.", origin: "TEACHER_AUTHORED" }
            ]
        }
    });

    await t.test("Scenario B: Export Teaching Studio lesson as valid PDF & PPTX with ownership enforcement", async () => {
        const pdfRes = await fetch(`${server.baseUrl}/api/v1/teacher/workspace/lessons/${studioLessonId}/export?format=pdf`, {
            headers: { Authorization: `Bearer ${teacher1Token}` }
        });
        assert.equal(pdfRes.status, 200);
        assert.equal(pdfRes.headers.get("content-type"), "application/pdf");
        const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
        assert.equal(pdfBuf.subarray(0, 5).toString("ascii"), "%PDF-");

        const pptxRes = await fetch(`${server.baseUrl}/api/v1/teacher/workspace/lessons/${studioLessonId}/export?format=pptx`, {
            headers: { Authorization: `Bearer ${teacher1Token}` }
        });
        assert.equal(pptxRes.status, 200);
        assert.ok(pptxRes.headers.get("content-type")?.includes("presentationml"));
        const pptxBuf = Buffer.from(await pptxRes.arrayBuffer());
        assert.equal(pptxBuf.subarray(0, 2).toString("ascii"), "PK");

        // Teacher 2 cannot export Teacher 1's private lesson
        const forbiddenExport = await fetch(`${server.baseUrl}/api/v1/teacher/workspace/lessons/${studioLessonId}/export?format=pdf`, {
            headers: { Authorization: `Bearer ${teacher2Token}` }
        });
        assert.equal(forbiddenExport.status, 403);
    });

    let sessionId;
    await t.test("Scenario A/D: Schedule session, detect conflict, enforce RBAC, attach studio lesson", async () => {
        const futureStart = new Date(Date.now() + 3600_000).toISOString();
        const s1 = await requestJson(server.baseUrl, "/api/v1/teacher/live-classroom/sessions", {
            method: "POST",
            token: teacher1Token,
            body: {
                sectionId: sandbox.section1Id,
                subjectId: sandbox.subject1Id,
                sessionTitle: "Quadratics Live Class",
                description: "Interactive session with screen share and Teaching Studio deck",
                scheduledStartAt: futureStart,
                expectedDurationMinutes: 45,
                allowStudentMic: true,
                allowStudentCamera: true,
                allowStudentScreenShare: false
            }
        });
        assert.equal(s1.status, 201);
        sessionId = s1.json.data.sessionId;

        // Overlapping session for same teacher/section returns 409 SCHEDULE_CONFLICT
        const overlap = await requestJson(server.baseUrl, "/api/v1/teacher/live-classroom/sessions", {
            method: "POST",
            token: teacher1Token,
            body: {
                sectionId: sandbox.section1Id,
                subjectId: sandbox.subject1Id,
                sessionTitle: "Overlapping Class",
                scheduledStartAt: new Date(Date.parse(futureStart) + 15 * 60_000).toISOString(),
                expectedDurationMinutes: 45
            }
        });
        assert.equal(overlap.status, 409);

        // Start session
        const started = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/start`, {
            method: "POST",
            token: teacher1Token,
            body: {}
        });
        assert.equal(started.status, 200);

        // Attach Teaching Studio lesson directly inside live classroom
        const attached = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/presentation/attach-lesson`, {
            method: "POST",
            token: teacher1Token,
            body: { lessonId: studioLessonId, startPresenting: true }
        });
        assert.equal(attached.status, 200);
        assert.equal(attached.json.data.studioSections.length, 2);

        // Security checks (Scenario D): unrelated section student3 & teacher2 blocked; student1 cannot control
        assert.equal((await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/join`, { method: "POST", token: student3Token, body: {} })).status, 403);
        assert.equal((await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/presentation/mode`, { method: "POST", token: teacher2Token, body: { mode: "CAMERA" } })).status, 403);
        assert.equal((await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/presentation/mode`, { method: "POST", token: student1Token, body: { mode: "CAMERA" } })).status, 403);
        assert.equal((await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/end`, { method: "POST", token: student1Token, body: {} })).status, 403);
    });

    await t.test("Scenario C/E: Join + mediaToken, WebRTC signaling relay, raise hand, mute enforcement, rejoin attendance, honest recording check", async () => {
        const joinRes = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/join`, {
            method: "POST",
            token: student1Token,
            body: {}
        });
        assert.equal(joinRes.status, 200);
        assert.ok(joinRes.json.data.mediaToken?.provider);
        const st1PartId = joinRes.json.data.participantId;

        wsTeacher = createRawWsClient(`${server.wsBaseUrl}/ws/live-classroom?sessionId=${sessionId}`, teacher1Token);
        wsStudent = createRawWsClient(`${server.wsBaseUrl}/ws/live-classroom?sessionId=${sessionId}`, student1Token);
        await wsTeacher.connect();
        await wsStudent.connect();
        await wsStudent.waitForEvent((m) => m.eventType === "SYNC.SNAPSHOT");

        // Real WebRTC offer relay from teacher -> student in same room
        wsTeacher.sendJson({ type: "RTC.OFFER", targetUserId: String(sandbox.student1.id), payload: { type: "offer", sdp: "v=0-test-sdp" } });
        const relayedOffer = await wsStudent.waitForEvent((m) => m.eventType === "RTC.OFFER");
        assert.equal(relayedOffer.payload.sdp, "v=0-test-sdp");

        // Real RTC.TRACK_META broadcast relays separate cameraStreamId + screenStreamId to students in same room
        wsTeacher.sendJson({
            type: "RTC.TRACK_META",
            payload: {
                cameraStreamId: "cam-stream-001",
                screenStreamId: "scr-stream-002",
                micEnabled: true,
                cameraEnabled: true,
                screenEnabled: true
            }
        });
        const relayedMeta = await wsStudent.waitForEvent((m) => m.eventType === "RTC.TRACK_META");
        assert.equal(relayedMeta.payload.cameraStreamId, "cam-stream-001");
        assert.equal(relayedMeta.payload.screenStreamId, "scr-stream-002");
        assert.equal(relayedMeta.payload.screenEnabled, true);
        assert.equal(relayedMeta.payload.micEnabled, true);

        // Synchronize presentation section index
        const modeRes = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/presentation/mode`, {
            method: "POST",
            token: teacher1Token,
            body: { mode: "LESSON_STUDIO", activeSectionIndex: 1, zoomLevel: 115 }
        });
        assert.equal(modeRes.status, 200);
        const modeEvt = await wsStudent.waitForEvent((m) => m.eventType === "PRESENTATION_MODE_CHANGED");
        assert.equal(modeEvt.payload.activeSectionIndex, 1);

        // Raise hand & teacher lowers it
        assert.equal((await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/hand`, { method: "POST", token: student1Token, body: { raised: true } })).status, 200);
        assert.equal((await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/hand`, { method: "POST", token: teacher1Token, body: { raised: false, targetUserId: String(sandbox.student1.id) } })).status, 200);

        // Teacher mutes student -> student blocked from unmuting
        assert.equal((await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/participants/${st1PartId}/mute`, { method: "POST", token: teacher1Token, body: { canSpeak: false, muteMic: true } })).status, 200);
        const unmuteBlocked = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/media-state`, { method: "POST", token: student1Token, body: { isMicMuted: false } });
        assert.equal(unmuteBlocked.status, 403);

        // Honest recording check (no LiveKit Egress configured -> 422 RECORDING_PROVIDER_UNAVAILABLE)
        const recBlocked = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/recordings/start`, {
            method: "POST",
            token: teacher1Token,
            body: { consentConfirmed: true }
        });
        assert.equal(recBlocked.status, 422);
        assert.equal(recBlocked.json.error.code, "RECORDING_PROVIDER_UNAVAILABLE");

        // Leave & rejoin does NOT duplicate participant row; increments rejoin_count!
        assert.equal((await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/leave`, { method: "POST", token: student1Token, body: {} })).status, 200);
        assert.equal((await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/join`, { method: "POST", token: student1Token, body: {} })).status, 200);

        const pRows = await executeQuery(
            `SELECT COUNT(*) AS cnt, MAX(rejoin_count) AS rejoins FROM classroom_session_participants WHERE school_id = ? AND session_id = ? AND user_id = ?`,
            [sandbox.schoolId, sessionId, sandbox.student1.id]
        );
        assert.equal(Number(pRows[0].cnt), 1);
        assert.ok(Number(pRows[0].rejoins) >= 1);

        // End session & fetch attendance report
        assert.equal((await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/end`, { method: "POST", token: teacher1Token, body: {} })).status, 200);
        const att = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/attendance`, { token: teacher1Token });
        assert.equal(att.status, 200);
        assert.equal(att.json.data.summary.totalJoined, 1);
        assert.ok(att.json.data.events.some((e) => e.eventType === "REJOIN"));
        assert.ok(att.json.data.events.some((e) => e.eventType === "SESSION_END"));
    });
});
