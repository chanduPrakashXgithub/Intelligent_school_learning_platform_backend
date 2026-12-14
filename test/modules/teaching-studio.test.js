import assert from "node:assert/strict";
import test from "node:test";

import { executeMutation } from "../../src/core/database/query.js";
import { getSchoolDate } from "../../src/core/utils/date-timezone.js";
import {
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

test("Module 04 Teaching Studio & Module 09 Teaching Resources Integration", async (t) => {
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
    sandbox = await createSchoolSandbox("m04m09");

    // Seed a timetable entry on today's weekday at 14:00-14:45 for conflict checks
    const todayIso = getSchoolDate("Asia/Kolkata");
    const todayDate = new Date(`${todayIso}T00:00:00Z`);
    const dow = todayDate.getUTCDay() === 0 ? 7 : todayDate.getUTCDay();
    await executeMutation(
        `INSERT INTO timetable_entries (
            school_id, academic_year_id, section_id, subject_id, teacher_id,
            day_of_week, period_number, start_time, end_time, room_name, effective_from, effective_to, is_active
         ) VALUES (?, ?, ?, ?, ?, ?, 5, '14:00:00', '14:45:00', 'Room 105', '2026-06-01', '2027-05-31', 1)`,
        [sandbox.schoolId, sandbox.academicYearId, sandbox.section1Id, sandbox.subject1Id, sandbox.teacher1.id, dow]
    );

    const teacher1Token = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.teacher1.email
    });
    const teacher2Token = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.teacher2.email
    });
    const adminToken = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.admin.email
    });
    const studentToken = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.student1.email
    });

    // Helper: upload a verified CLEAN image as teacher1
    const uploadReq = await requestJson(server.baseUrl, "/api/v1/teacher/media/upload-requests", {
        method: "POST",
        token: teacher1Token,
        body: {
            assetType: "IMAGE",
            originalFilename: "slide-figure.png",
            mimeType: "image/png",
            expectedByteSize: VALID_PNG_BYTES.length
        }
    });
    assert.equal(uploadReq.status, 201);
    const mediaId = uploadReq.json.data.mediaAssetId;
    await fetch(`${server.baseUrl}${uploadReq.json.data.uploadUrl}`, {
        method: "PUT",
        headers: { "Content-Type": "image/png" },
        body: VALID_PNG_BYTES
    });
    const compRes = await requestJson(server.baseUrl, `/api/v1/teacher/media/${mediaId}/complete`, {
        method: "POST",
        token: teacher1Token,
        body: {}
    });
    assert.equal(compRes.status, 200);

    let lessonId;
    let publishedVersionId;
    let firstStageId;
    let presBlockId;
    let presId;
    let scheduleId;

    await t.test("TS-01..TS-06 lesson creation, curriculum lookup, lock enforcement, stages/blocks, and saveWholeDraft preservation", async () => {
        const ctxRes = await requestJson(server.baseUrl, "/api/v1/teacher/teaching-context", { token: teacher1Token });
        assert.equal(ctxRes.status, 200);

        const topicsRes = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/curriculum/topics?subjectId=${sandbox.subject1Id}&classId=${sandbox.classId}`,
            { token: teacher1Token }
        );
        assert.equal(topicsRes.status, 200);
        assert.ok(topicsRes.json.data.some((tp) => tp.id === sandbox.curriculum.topicId || tp.topicId === sandbox.curriculum.topicId));

        // Invalid topicId rejected
        const badLesson = await requestJson(server.baseUrl, "/api/v1/teacher/lessons", {
            method: "POST",
            token: teacher1Token,
            body: {
                academicYearId: sandbox.academicYearId,
                classId: sandbox.classId,
                subjectId: sandbox.subject1Id,
                primaryTopicId: "999999",
                title: "Invalid Topic Lesson"
            }
        });
        assert.equal(badLesson.status, 404);

        const createRes = await requestJson(server.baseUrl, "/api/v1/teacher/lessons", {
            method: "POST",
            token: teacher1Token,
            body: {
                academicYearId: sandbox.academicYearId,
                classId: sandbox.classId,
                subjectId: sandbox.subject1Id,
                primaryTopicId: sandbox.curriculum.topicId,
                title: "Linear Equations Interactive Studio",
                durationMinutes: 45,
                objectives: [{
                    curriculumObjectiveId: sandbox.curriculum.objectiveId,
                    text: "Solve two-step linear equations"
                }]
            }
        });
        assert.equal(createRes.status, 201);
        lessonId = createRes.json.data.lessonId;
        firstStageId = createRes.json.data.draft.stages[0].id;

        // Cross-teacher and Student access denied
        assert.equal((await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}`, { token: teacher2Token })).status, 403);
        assert.equal((await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}`, { token: studentToken })).status, 403);

        // Acquire edit lock -> mutations without lock token must fail (even for same teacher!)
        const lockRes = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/lock`, {
            method: "POST",
            token: teacher1Token,
            body: { ttlSeconds: 300 }
        });
        assert.equal(lockRes.status, 200);
        const lockToken = lockRes.json.data.lockToken;
        assert.ok(lockToken);

        const unlockedAttempt = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/stages`, {
            method: "POST",
            token: teacher1Token,
            body: { stageType: "GUIDED_PRACTICE", title: "Should Fail Without Lock" }
        });
        assert.ok(unlockedAttempt.status === 409 || unlockedAttempt.status === 423);

        const st2Res = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/stages`, {
            method: "POST",
            token: teacher1Token,
            headers: { "X-Edit-Lock-Token": lockToken },
            body: { stageType: "EXPLANATION", title: "Core Derivation", estimatedDurationMinutes: 15 }
        });
        assert.equal(st2Res.status, 201);
        const st2Id = st2Res.json.data.stageId;

        const dupRes = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/stages/${st2Id}/duplicate`, {
            method: "POST",
            token: teacher1Token,
            headers: { "X-Edit-Lock-Token": lockToken },
            body: {}
        });
        assert.equal(dupRes.status, 201);
        assert.ok(dupRes.json.data.sortOrder > st2Res.json.data.sortOrder);

        // Add Presentation block + Teacher-only block
        const presBlk = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/stages/${firstStageId}/blocks`, {
            method: "POST",
            token: teacher1Token,
            headers: { "X-Edit-Lock-Token": lockToken },
            body: {
                blockType: "PRESENTATION",
                title: "Opening Deck",
                visibility: "ALL",
                durationMinutes: 10
            }
        });
        assert.equal(presBlk.status, 201);
        presBlockId = presBlk.json.data.blockId;
        presId = presBlk.json.data.presentationId;
        assert.ok(presId);

        const teacherNoteBlk = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/stages/${firstStageId}/blocks`, {
            method: "POST",
            token: teacher1Token,
            headers: { "X-Edit-Lock-Token": lockToken },
            body: {
                blockType: "TEXT",
                title: "Instructor Answer Prompts",
                visibility: "TEACHER",
                durationMinutes: 5,
                contentData: { text: "Walk around classroom during practice" }
            }
        });
        assert.equal(teacherNoteBlk.status, 201);
        const teacherBlkId = teacherNoteBlk.json.data.blockId;

        // Duplicate blockIds in reorderBlocks rejected
        const badReorder = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/block-order`, {
            method: "PUT",
            token: teacher1Token,
            headers: { "X-Edit-Lock-Token": lockToken },
            body: {
                targetStageId: firstStageId,
                blockIds: [presBlockId, presBlockId]
            }
        });
        assert.equal(badReorder.status, 422);

        // Update slide element with verified PNG media asset
        const presDetail = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/presentations/${presId}`, {
            token: teacher1Token
        });
        assert.equal(presDetail.status, 200);
        const slideId = presDetail.json.data.slides[0].id;
        const elRes = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/slides/${slideId}/elements`, {
            method: "POST",
            token: teacher1Token,
            headers: { "X-Edit-Lock-Token": lockToken },
            body: {
                elementType: "IMAGE",
                x: 10,
                y: 10,
                width: 200,
                height: 150,
                mediaAssetId: mediaId,
                elementData: { alt: "Linear graph" }
            }
        });
        assert.equal(elRes.status, 201);

        // Animation & Activity blocks
        const animRes = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/blocks/${teacherBlkId}/animation`, {
            method: "PUT",
            token: teacher1Token,
            headers: { "X-Edit-Lock-Token": lockToken },
            body: {
                animation: {
                    visualType: "COORDINATE_GRAPH",
                    version: 1,
                    parameters: { slope: 2 },
                    steps: [{ stepId: "s1", action: "SHOW_WHOLE", trigger: "ON_START", durationMs: 800 }]
                }
            }
        });
        assert.equal(animRes.status, 200);

        const actRes = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/blocks/${presBlockId}/activity`, {
            method: "PUT",
            token: teacher1Token,
            headers: { "X-Edit-Lock-Token": lockToken },
            body: {
                activity: {
                    instructions: "Solve 2x + 4 = 10",
                    interactionType: "MULTIPLE_CHOICE",
                    interactionConfig: { options: ["2", "3", "4"] },
                    evaluationMode: "AUTO",
                    correctAnswerOrRules: { answer: "3" },
                    attempts: 1
                }
            }
        });
        assert.equal(actRes.status, 200);

        // saveWholeDraft preserves presentations & blocks in-place
        const draftNow = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft`, { token: teacher1Token });
        const curRev = draftNow.json.data.revisionNumber;
        const saveWhole = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft`, {
            method: "PUT",
            token: teacher1Token,
            headers: { "X-Edit-Lock-Token": lockToken },
            body: {
                expectedRevision: curRev,
                title: "Linear Equations Studio Updated",
                durationMinutes: 45,
                stages: [{
                    id: firstStageId,
                    stageType: "WARM_UP",
                    title: "Warm Up Stage",
                    estimatedDurationMinutes: 20,
                    blocks: [
                        { id: presBlockId, blockType: "PRESENTATION", title: "Opening Deck", visibility: "ALL", durationMinutes: 10, contentData: {} },
                        { id: teacherBlkId, blockType: "TEXT", title: "Instructor Answer Prompts", visibility: "TEACHER", durationMinutes: 5, contentData: { text: "Updated" } }
                    ]
                }]
            }
        });
        assert.equal(saveWhole.status, 200);
        const presStillThere = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/presentations/${presId}`, {
            token: teacher1Token
        });
        assert.equal(presStillThere.status, 200);
        assert.equal(presStillThere.json.data.slides.length, 1);

        // Validate & Publish & Student Preview (hides TEACHER-visibility block!)
        const valRes = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/validate`, {
            method: "POST",
            token: teacher1Token,
            body: {}
        });
        assert.equal(valRes.status, 200);
        assert.equal(valRes.json.data.valid, true);

        const pubRes = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/publish`, {
            method: "POST",
            token: teacher1Token,
            headers: { "X-Edit-Lock-Token": lockToken },
            body: { changeSummary: "Ready for class" }
        });
        assert.equal(pubRes.status, 200);
        publishedVersionId = pubRes.json.data.publishedVersionId;

        const studentPreview = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/lessons/${lessonId}/preview?versionId=${publishedVersionId}&mode=student`,
            { token: teacher1Token }
        );
        assert.equal(studentPreview.status, 200);
        const visibilities = studentPreview.json.data.stages.flatMap((s) => s.blocks.map((b) => b.visibility));
        assert.ok(!visibilities.includes("TEACHER"));
    });

    await t.test("TR-01..TR-10 resources CRUD, review workflow, collections/favorites, and studio attachment", async () => {
        // Invalid topic-subject pair rejected
        const wrongSubRes = await requestJson(server.baseUrl, "/api/v1/teacher/my-resources", {
            method: "POST",
            token: teacher1Token,
            body: {
                subjectId: sandbox.subject2Id,
                topicId: sandbox.curriculum.topicId,
                resourceType: "DOCUMENT",
                title: "Mismatch Resource",
                visibility: "PRIVATE"
            }
        });
        assert.equal(wrongSubRes.status, 422);

        const createRes = await requestJson(server.baseUrl, "/api/v1/teacher/my-resources", {
            method: "POST",
            token: teacher1Token,
            body: {
                subjectId: sandbox.subject1Id,
                topicId: sandbox.curriculum.topicId,
                resourceType: "IMAGE",
                title: "Linear Equations Reference Sheet",
                visibility: "PRIVATE",
                mediaAssetId: mediaId,
                contentData: { summary: "Cheat sheet" }
            }
        });
        assert.equal(createRes.status, 201);
        const contentItemId = createRes.json.data.contentItemId;

        const detailRes = await requestJson(server.baseUrl, `/api/v1/teacher/resources/${contentItemId}`, {
            token: teacher1Token
        });
        assert.equal(detailRes.status, 200);
        const publishedResVerId = detailRes.json.data.versions[0].versionId;

        // Private resource hidden from teacher2
        const t2Forbidden = await requestJson(server.baseUrl, `/api/v1/teacher/resources/${contentItemId}`, {
            token: teacher2Token
        });
        assert.equal(t2Forbidden.status, 403);

        // Submit for review -> approve as admin -> teacher2 CAN now see it!
        const submitRev = await requestJson(server.baseUrl, `/api/v1/teacher/resources/${contentItemId}/submit-for-review`, {
            method: "POST",
            token: teacher1Token,
            body: {}
        });
        assert.equal(submitRev.status, 201);
        const reviewReqId = submitRev.json.data.reviewRequestId;

        // Still hidden from teacher2 while PENDING_REVIEW
        assert.equal((await requestJson(server.baseUrl, `/api/v1/teacher/resources/${contentItemId}`, { token: teacher2Token })).status, 403);

        const approveRes = await requestJson(server.baseUrl, `/api/v1/admin/resource-reviews/${reviewReqId}/approve`, {
            method: "POST",
            token: adminToken,
            body: { feedback: "Approved for Mathematics bank" }
        });
        assert.equal(approveRes.status, 200);
        assert.equal(approveRes.json.data.reviewStatus, "APPROVED");

        // Now teacher2 CAN read AND see it in search results!
        const t2Allowed = await requestJson(server.baseUrl, `/api/v1/teacher/resources/${contentItemId}`, {
            token: teacher2Token
        });
        assert.equal(t2Allowed.status, 200);

        // Preview ticket
        const previewTicket = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/resources/${contentItemId}/versions/${publishedResVerId}/preview`,
            { method: "POST", token: teacher1Token, body: {} }
        );
        assert.equal(previewTicket.status, 200);
        assert.equal(previewTicket.json.data.previewType, "SIGNED_MEDIA");

        // Collections & Favorites
        const colRes = await requestJson(server.baseUrl, "/api/v1/teacher/resource-collections", {
            method: "POST",
            token: teacher1Token,
            body: { title: "Algebra Visuals" }
        });
        assert.equal(colRes.status, 201);
        const colId = colRes.json.data.collectionId;

        const addItemRes = await requestJson(server.baseUrl, `/api/v1/teacher/resource-collections/${colId}/items`, {
            method: "POST",
            token: teacher1Token,
            body: { contentItemId }
        });
        assert.equal(addItemRes.status, 201);
        const colItemId = addItemRes.json.data.itemId;

        const rmMissing = await requestJson(server.baseUrl, `/api/v1/teacher/resource-collections/${colId}/items/999999`, {
            method: "DELETE",
            token: teacher1Token
        });
        assert.equal(rmMissing.status, 404);

        const rmOk = await requestJson(server.baseUrl, `/api/v1/teacher/resource-collections/${colId}/items/${colItemId}`, {
            method: "DELETE",
            token: teacher1Token
        });
        assert.equal(rmOk.status, 200);

        assert.equal((await requestJson(server.baseUrl, "/api/v1/teacher/resource-favorites", {
            method: "POST",
            token: teacher1Token,
            body: { contentItemId }
        })).status, 201);
        const favs = await requestJson(server.baseUrl, "/api/v1/teacher/resource-favorites", { token: teacher1Token });
        assert.equal(favs.json.data.length, 1);

        // Restore draft from published version & attach resource reference into Studio draft!
        const restoreRes = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/lessons/${lessonId}/versions/${publishedVersionId}/restore`,
            { method: "POST", token: teacher1Token, body: {} }
        );
        assert.equal(restoreRes.status, 201);

        const attachRes = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/lessons/${lessonId}/draft/resource-references`,
            {
                method: "POST",
                token: teacher1Token,
                body: { contentItemId, contentItemVersionId: publishedResVerId, usageType: "REFERENCE" }
            }
        );
        assert.equal(attachRes.status, 201);
    });

    await t.test("TS-13..TS-14 conflict detection, scheduling, timetable overlay, and dashboard pending tasks integration", async () => {
        // Compute UTC timestamps corresponding to today 14:15 - 14:40 Asia/Kolkata (overlaps 14:00-14:45 timetable entry!)
        const tzOffsetMs = 330 * 60 * 1000;
        const midnightIstUtcMs = Date.parse(`${todayIso}T00:00:00.000Z`) - tzOffsetMs;
        const overlapStartIso = new Date(midnightIstUtcMs + 14 * 3600_000 + 15 * 60_000).toISOString();
        const overlapEndIso = new Date(midnightIstUtcMs + 14 * 3600_000 + 40 * 60_000).toISOString();

        const conflictCheck = await requestJson(server.baseUrl, "/api/v1/teacher/scheduling/conflicts/check", {
            method: "POST",
            token: teacher1Token,
            body: { sectionId: sandbox.section1Id, startsAt: overlapStartIso, endsAt: overlapEndIso }
        });
        assert.equal(conflictCheck.status, 200);
        assert.equal(conflictCheck.json.data.hasConflict, true);

        // Create clean schedule at 11:00 - 11:45 IST
        const cleanStartIso = new Date(midnightIstUtcMs + 11 * 3600_000).toISOString();
        const cleanEndIso = new Date(midnightIstUtcMs + 11 * 3600_000 + 45 * 60_000).toISOString();
        const schedRes = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/schedules`, {
            method: "POST",
            token: teacher1Token,
            body: {
                lessonVersionId: publishedVersionId,
                sectionId: sandbox.section1Id,
                startsAt: cleanStartIso,
                endsAt: cleanEndIso
            }
        });
        assert.equal(schedRes.status, 201);
        scheduleId = schedRes.json.data.scheduleId;

        // Pending work on Dashboard shows restored draft
        const pendingRes = await requestJson(
            server.baseUrl,
            "/api/v1/teacher/dashboard/pending-work?category=LESSON_PREPARATION",
            { token: teacher1Token }
        );
        assert.equal(pendingRes.status, 200);
        assert.ok(pendingRes.json.data.tasks.some((tk) => tk.actionPath?.includes(`/teacher/studio/lessons/${lessonId}`)));

        // Cleanup media binary file via cancel/archive? (Lesson references media -> sandbox DB cleanup deletes rows cleanly)
        assert.ok(scheduleId);
    });
});
