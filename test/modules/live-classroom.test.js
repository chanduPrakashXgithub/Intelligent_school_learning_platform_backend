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

test("Module 05 Live Classroom Real-Time & REST Lifecycle Integration", async (t) => {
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
    sandbox = await createSchoolSandbox("m05");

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
    const student3Token = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.student3.email
    });

    // Create & publish a minimal lesson with a PRESENTATION stage+block so Live Classroom can sync slides/blocks!
    const createLessonRes = await requestJson(server.baseUrl, "/api/v1/teacher/lessons", {
        method: "POST",
        token: teacher1Token,
        body: {
            academicYearId: sandbox.academicYearId,
            classId: sandbox.classId,
            subjectId: sandbox.subject1Id,
            primaryTopicId: sandbox.curriculum.topicId,
            title: "Live Lesson Presentation",
            durationMinutes: 45
        }
    });
    assert.equal(createLessonRes.status, 201);
    const lessonId = createLessonRes.json.data.lessonId;
    const stage1Id = createLessonRes.json.data.draft.stages[0].id;

    const presBlkRes = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/stages/${stage1Id}/blocks`, {
        method: "POST",
        token: teacher1Token,
        body: { blockType: "PRESENTATION", title: "Live Deck", visibility: "ALL", durationMinutes: 15 }
    });
    assert.equal(presBlkRes.status, 201);
    const blockId = presBlkRes.json.data.blockId;
    const presId = presBlkRes.json.data.presentationId;

    const slide2Res = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/presentations/${presId}/slides`, {
        method: "POST",
        token: teacher1Token,
        body: { title: "Slide 2 Worked Example", layout: "DEFAULT" }
    });
    assert.equal(slide2Res.status, 201);
    const slide2Id = slide2Res.json.data.slideId;

    const pubRes = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/publish`, {
        method: "POST",
        token: teacher1Token,
        body: { changeSummary: "Published for live test" }
    });
    assert.equal(pubRes.status, 200);
    const lessonVersionId = pubRes.json.data.publishedVersionId;

    let sessionId;
    let currentRevision = 0;

    await t.test("LC-01..LC-05 session creation, update, waiting room admit, and RBAC/section validation", async () => {
        const launchOpts = await requestJson(server.baseUrl, "/api/v1/teacher/live-classroom/launch-options", {
            token: teacher1Token
        });
        assert.equal(launchOpts.status, 200);

        // Unassigned subject for section1 returns 403; mismatched lessonVersionId returns 422
        const wrongSub = await requestJson(server.baseUrl, "/api/v1/teacher/live-classroom/sessions", {
            method: "POST",
            token: teacher1Token,
            body: {
                sectionId: sandbox.section1Id,
                subjectId: sandbox.subject2Id,
                lessonId,
                lessonVersionId,
                sessionTitle: "Wrong Subject Live Session"
            }
        });
        assert.equal(wrongSub.status, 403);

        const missingVer = await requestJson(server.baseUrl, "/api/v1/teacher/live-classroom/sessions", {
            method: "POST",
            token: teacher1Token,
            body: {
                sectionId: sandbox.section1Id,
                subjectId: sandbox.subject1Id,
                lessonId,
                sessionTitle: "Missing Version Live Session"
            }
        });
        assert.equal(missingVer.status, 422);

        const createSess = await requestJson(server.baseUrl, "/api/v1/teacher/live-classroom/sessions", {
            method: "POST",
            token: teacher1Token,
            body: {
                sectionId: sandbox.section1Id,
                subjectId: sandbox.subject1Id,
                lessonId,
                lessonVersionId,
                sessionTitle: "Period 1 Linear Algebra Live",
                waitingRoomEnabled: true
            }
        });
        assert.equal(createSess.status, 201);
        sessionId = createSess.json.data.sessionId;

        // PATCH session metadata
        const patchSess = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}`, {
            method: "PATCH",
            token: teacher1Token,
            body: { sessionTitle: "Period 1 Linear Algebra Updated" }
        });
        assert.equal(patchSess.status, 200);
        assert.equal(patchSess.json.data.sessionTitle, "Period 1 Linear Algebra Updated");

        // Open lobby -> Student 1 joins WAITING room -> blocked from chat -> Teacher admits -> Teacher starts LIVE!
        const openRes = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/open`, {
            method: "POST",
            token: teacher1Token,
            body: {}
        });
        assert.equal(openRes.status, 200);
        assert.equal(openRes.json.data.sessionStatus, "WAITING");

        // Unrelated section student3 cannot join
        const crossSecJoin = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/join`, {
            method: "POST",
            token: student3Token,
            body: {}
        });
        assert.equal(crossSecJoin.status, 403);

        // Student1 joins waiting room -> cannot post chat BEFORE admission!
        const st1Join = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/join`, {
            method: "POST",
            token: student1Token,
            body: {}
        });
        assert.equal(st1Join.status, 200);
        assert.equal(st1Join.json.data.participantStatus, "WAITING");
        const st1ParticipantId = st1Join.json.data.participantId;

        const waitingChatBlocked = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/messages`, {
            method: "POST",
            token: student1Token,
            body: { messageType: "CHAT", messageText: "Hi before admit" }
        });
        assert.equal(waitingChatBlocked.status, 403);

        // Teacher admits Student 1
        const admitRes = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/participants/${st1ParticipantId}/admit`, {
            method: "POST",
            token: teacher1Token,
            body: {}
        });
        assert.equal(admitRes.status, 200);
        assert.equal(admitRes.json.data.status, "JOINED");

        const startRes = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/start`, {
            method: "POST",
            token: teacher1Token,
            body: {}
        });
        assert.equal(startRes.status, 200);
        assert.equal(startRes.json.data.sessionStatus, "LIVE");

        const snapRes = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/snapshot`, {
            token: teacher1Token
        });
        assert.equal(snapRes.status, 200);
        currentRevision = snapRes.json.data.presentationState.stateRevision;

        // Unrelated teacher2 cannot control teacher1 session
        assert.equal((await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/end`, {
            method: "POST",
            token: teacher2Token,
            body: {}
        })).status, 403);
    });

    await t.test("LC-06..LC-12 WebSocket sync, presentation navigation, activities, Q&A, chat, reconnect, and end", async () => {
        // Connect teacher & student over real RFC-6455 WebSocket gateway
        wsTeacher = createRawWsClient(`${server.wsBaseUrl}/ws/live-classroom?sessionId=${sessionId}`, teacher1Token);
        wsStudent = createRawWsClient(`${server.wsBaseUrl}/ws/live-classroom?sessionId=${sessionId}`, student1Token);
        await wsTeacher.connect();
        await wsStudent.connect();

        const initSnap = await wsStudent.waitForEvent((m) => m.eventType === "SYNC.SNAPSHOT");
        assert.ok(initSnap.payload);

        // Navigate presentation to Slide 2 -> verify optimistic revision check & WS broadcast received by student!
        const navRes = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/presentation/goto`, {
            method: "POST",
            token: teacher1Token,
            body: {
                expectedRevision: currentRevision,
                stageId: stage1Id,
                blockId,
                slideId: slide2Id
            }
        });
        assert.equal(navRes.status, 200);

        const slideEvt = await wsStudent.waitForEvent((m) => m.eventType === "PRESENTATION_NAVIGATED" || m.type === "PRESENTATION_NAVIGATED");
        assert.equal(slideEvt.payload.currentSlideId, slide2Id);
        const lastSeq = slideEvt.seq;

        // Start interactive poll activity -> prevent duplicate active activity -> student submits ONCE -> duplicate rejected when !allowMultiple
        const actStart = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/activities/${blockId}/start`, {
            method: "POST",
            token: teacher1Token,
            body: {
                activityType: "POLL",
                activityConfig: { question: "What is x in 2x = 6?", options: ["2", "3", "4"], allowMultiple: false }
            }
        });
        assert.equal(actStart.status, 201);
        const activityId = actStart.json.data.activityId;

        const concurrentAct = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/activities/${blockId}/start`, {
            method: "POST",
            token: teacher1Token,
            body: { activityType: "POLL", activityConfig: { question: "Second poll" } }
        });
        assert.equal(concurrentAct.status, 409);

        // Teacher cannot submit a student activity response
        const teacherSubmitForbidden = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/activities/${activityId}/responses`, {
            method: "POST",
            token: teacher1Token,
            body: { responsePayload: { selectedOption: "3" } }
        });
        assert.equal(teacherSubmitForbidden.status, 403);

        const stuSubmit = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/activities/${activityId}/responses`, {
            method: "POST",
            token: student1Token,
            body: { responsePayload: { selectedOption: "3" } }
        });
        assert.equal(stuSubmit.status, 201);

        const dupSubmit = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/activities/${activityId}/responses`, {
            method: "POST",
            token: student1Token,
            body: { responsePayload: { selectedOption: "2" } }
        });
        assert.equal(dupSubmit.status, 409);

        await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/activities/${activityId}/close`, {
            method: "POST",
            token: teacher1Token,
            body: {}
        });

        // Student Q&A + Chat + WS SYNC.RESUME delta check
        const qRes = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/questions`, {
            method: "POST",
            token: student1Token,
            body: { questionText: "Can you repeat step 2?", visibility: "CLASS" }
        });
        assert.equal(qRes.status, 201);

        const chatRes = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/messages`, {
            method: "POST",
            token: student1Token,
            body: { messageType: "CHAT", messageText: "Got it, thank you!" }
        });
        assert.equal(chatRes.status, 201);

        wsStudent.sendJson({ type: "SYNC.RESUME", lastAppliedSequence: lastSeq });
        const resumeEvt = await wsStudent.waitForEvent((m) => m.eventType === "SYNC.EVENTS" || m.eventType === "SYNC.SNAPSHOT");
        assert.ok(resumeEvt.payload);

        // WS disconnect sets connection_status = DISCONNECTED
        await wsStudent.close();
        wsStudent = null;
        await new Promise((r) => setTimeout(r, 150));
        const pRows = await executeQuery(
            `SELECT connection_status FROM classroom_session_participants WHERE school_id = ? AND session_id = ? AND user_id = ?`,
            [sandbox.schoolId, sessionId, sandbox.student1.id]
        );
        assert.equal(pRows[0].connection_status, "DISCONNECTED");

        // End session & read history/summary
        const endRes = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/end`, {
            method: "POST",
            token: teacher1Token,
            body: {}
        });
        assert.equal(endRes.status, 200);
        assert.equal(endRes.json.data.sessionStatus, "COMPLETED");

        const histRes = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/history`, {
            token: teacher1Token
        });
        assert.equal(histRes.status, 200);
        assert.ok(histRes.json.data.events.length >= 4);

        const summaryRes = await requestJson(server.baseUrl, `/api/v1/student/live-classroom/sessions/${sessionId}/summary`, {
            token: student1Token
        });
        assert.equal(summaryRes.status, 200);
    });
});
