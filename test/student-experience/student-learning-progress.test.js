import assert from "node:assert/strict";
import test from "node:test";

import { executeMutation } from "../../src/core/database/query.js";
import {
    createSchoolSandbox,
    loginViaApi,
    requestJson,
    shutdownDb,
    startTestServer
} from "../modules/_helpers.js";

const VALID_PNG_BYTES = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89
]);

test("Student My Learning, Sanitizer, Idempotent Lesson Progress & Released-Only Student Progress Suite", async (t) => {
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
    sandbox = await createSchoolSandbox("se-learn");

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

    // Upload a ready image asset
    const upReq = await requestJson(server.baseUrl, "/api/v1/teacher/media/upload-requests", {
        method: "POST",
        token: teacher1Token,
        body: {
            assetType: "IMAGE",
            originalFilename: "graph.png",
            mimeType: "image/png",
            expectedByteSize: VALID_PNG_BYTES.length
        }
    });
    assert.equal(upReq.status, 201);
    const mediaId = upReq.json.data.mediaAssetId;
    await fetch(`${server.baseUrl}${upReq.json.data.uploadUrl}`, {
        method: "PUT",
        headers: { "Content-Type": "image/png" },
        body: VALID_PNG_BYTES
    });
    await requestJson(server.baseUrl, `/api/v1/teacher/media/${mediaId}/complete`, {
        method: "POST",
        token: teacher1Token,
        body: {}
    });

    // Teacher 1 creates a DRAFT lesson (never published) and a PUBLISHED lesson with teacher-only & student-visible content
    const draftOnlyRes = await requestJson(server.baseUrl, "/api/v1/teacher/lessons", {
        method: "POST",
        token: teacher1Token,
        body: {
            academicYearId: sandbox.academicYearId,
            classId: sandbox.classId,
            subjectId: sandbox.subject1Id,
            primaryTopicId: sandbox.curriculum.topicId,
            title: "Unpublished Draft Lesson",
            durationMinutes: 30
        }
    });
    assert.equal(draftOnlyRes.status, 201);
    const draftOnlyLessonId = draftOnlyRes.json.data.lessonId;

    const pubLessonRes = await requestJson(server.baseUrl, "/api/v1/teacher/lessons", {
        method: "POST",
        token: teacher1Token,
        body: {
            academicYearId: sandbox.academicYearId,
            classId: sandbox.classId,
            subjectId: sandbox.subject1Id,
            primaryTopicId: sandbox.curriculum.topicId,
            title: "Linear Equations Mastery",
            durationMinutes: 45,
            objectives: [{ curriculumObjectiveId: sandbox.curriculum.objectiveId, text: "Solve linear equations" }]
        }
    });
    assert.equal(pubLessonRes.status, 201);
    const lessonId = pubLessonRes.json.data.lessonId;
    const stages = pubLessonRes.json.data.draft.stages;
    const stage1Id = stages[0].id;
    const stage2Id = stages[1].id;

    // Add TEACHER-only block
    const teacherBlkRes = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/stages/${stage1Id}/blocks`, {
        method: "POST",
        token: teacher1Token,
        body: {
            blockType: "TEXT",
            title: "Secret Teacher Script",
            visibility: "TEACHER",
            contentData: { text: "ONLY_FOR_TEACHER_EYES", teacherNotes: "DO_NOT_SHOW" }
        }
    });
    assert.equal(teacherBlkRes.status, 201);
    const teacherBlockId = teacherBlkRes.json.data.blockId;

    // Add STUDENT-visible knowledge check block with teacherNotes & correctAnswerOrRules
    const studentBlkRes = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/stages/${stage1Id}/blocks`, {
        method: "POST",
        token: teacher1Token,
        body: {
            blockType: "KNOWLEDGE_CHECK",
            title: "Quick Check",
            visibility: "STUDENT",
            contentData: {
                teacherNotes: "SECRET_HINT",
                mediaAssetId: mediaId,
                activity: {
                    instructions: "Select the value of x for 2x = 6",
                    interactionType: "POLL",
                    interactionConfig: { options: ["2", "3"] },
                    evaluationMode: "AUTO",
                    correctAnswerOrRules: { correctOption: "3" }
                }
            },
            mediaAssetIds: [mediaId]
        }
    });
    assert.equal(studentBlkRes.status, 201);
    const studentBlockId = studentBlkRes.json.data.blockId;

    // Add PRESENTATION with visible slide (has speakerNotes) + hidden slide
    const presBlkRes = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/stages/${stage2Id}/blocks`, {
        method: "POST",
        token: teacher1Token,
        body: { blockType: "PRESENTATION", title: "Deck", visibility: "ALL" }
    });
    assert.equal(presBlkRes.status, 201);
    const presId = presBlkRes.json.data.presentationId;

    const visSlideRes = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/presentations/${presId}/slides`, {
        method: "POST",
        token: teacher1Token,
        body: { title: "Visible Slide", speakerNotes: "SECRET_SPEAKER_NOTE", isHidden: false }
    });
    assert.equal(visSlideRes.status, 201);

    const hidSlideRes = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/presentations/${presId}/slides`, {
        method: "POST",
        token: teacher1Token,
        body: { title: "Hidden Teacher Slide", speakerNotes: "HIDDEN_NOTE", isHidden: true }
    });
    assert.equal(hidSlideRes.status, 201);

    // Publish lesson
    const publishRes = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/publish`, {
        method: "POST",
        token: teacher1Token,
        body: { changeSummary: "Initial publish" }
    });
    assert.equal(publishRes.status, 200);
    const publishedVersionId = publishRes.json.data.publishedVersionId;

    // Teacher 2 publishes a Science lesson (subject2) for classId -> outside student1's section1 subject scope
    const sciLessonRes = await requestJson(server.baseUrl, "/api/v1/teacher/lessons", {
        method: "POST",
        token: teacher2Token,
        body: {
            academicYearId: sandbox.academicYearId,
            classId: sandbox.classId,
            subjectId: sandbox.subject2Id,
            title: "Science Only For Section B"
        }
    });
    assert.equal(sciLessonRes.status, 201);
    const sciLessonId = sciLessonRes.json.data.lessonId;
    const sciStageId = sciLessonRes.json.data.draft.stages[0].id;
    const sciBlkRes = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${sciLessonId}/draft/stages/${sciStageId}/blocks`, {
        method: "POST",
        token: teacher2Token,
        body: {
            blockType: "TEXT",
            title: "Science Intro",
            visibility: "ALL",
            contentData: { text: "Welcome to Science" }
        }
    });
    assert.equal(sciBlkRes.status, 201);
    const sciPubRes = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${sciLessonId}/draft/publish`, {
        method: "POST",
        token: teacher2Token,
        body: {}
    });
    assert.equal(sciPubRes.status, 200);

    await t.test("Catalogue discovery, draft/scope enforcement, and server-side sanitization", async () => {
        const subRes = await requestJson(server.baseUrl, "/api/v1/student/learning/subjects", { token: student1Token });
        assert.equal(subRes.status, 200);
        assert.equal(subRes.json.data.subjects.length, 1);
        assert.equal(subRes.json.data.subjects[0].subjectId, sandbox.subject1Id);

        const topicsRes = await requestJson(
            server.baseUrl,
            `/api/v1/student/learning/subjects/${sandbox.subject1Id}/topics`,
            { token: student1Token }
        );
        assert.equal(topicsRes.status, 200);
        assert.ok(topicsRes.json.data.topics.some((tp) => tp.topicId === sandbox.curriculum.topicId));
        assert.ok(Array.isArray(topicsRes.json.data.chapters));
        assert.ok(topicsRes.json.data.chapters.some((ch) => ch.chapterId === sandbox.curriculum.chapterId));

        const chaptersRes = await requestJson(
            server.baseUrl,
            `/api/v1/student/learning/subjects/${sandbox.subject1Id}/chapters`,
            { token: student1Token }
        );
        assert.equal(chaptersRes.status, 200);
        assert.equal(chaptersRes.json.data.subject.subjectId, sandbox.subject1Id);
        assert.ok(chaptersRes.json.data.chapters.some((ch) =>
            ch.chapterId === sandbox.curriculum.chapterId
            && ch.publishedLessonCount >= 1
            && Array.isArray(ch.topics)
            && ch.topics.some((tp) => tp.topicId === sandbox.curriculum.topicId)
        ));

        // Out-of-scope subject chapters denied for student1
        const sciChaptersRes = await requestJson(
            server.baseUrl,
            `/api/v1/student/learning/subjects/${sandbox.subject2Id}/chapters`,
            { token: student1Token }
        );
        assert.equal(sciChaptersRes.status, 403);

        // Unlocked scope returns empty list in MVP
        const unlockedRes = await requestJson(
            server.baseUrl,
            "/api/v1/student/learning/lessons?learningScope=UNLOCKED",
            { token: student1Token }
        );
        assert.equal(unlockedRes.status, 200);
        assert.equal(unlockedRes.json.data.lessons.length, 0);

        const lessonsRes = await requestJson(server.baseUrl, "/api/v1/student/learning/lessons", { token: student1Token });
        assert.equal(lessonsRes.status, 200);
        assert.equal(lessonsRes.json.data.lessons.length, 1);
        assert.equal(lessonsRes.json.data.lessons[0].lessonId, lessonId);
        assert.equal(lessonsRes.json.data.lessons[0].progressState, "NOT_STARTED");

        // Unpublished draft lesson returns 404
        const draftAccess = await requestJson(
            server.baseUrl,
            `/api/v1/student/learning/lessons/${draftOnlyLessonId}`,
            { token: student1Token }
        );
        assert.equal(draftAccess.status, 404);

        // Out-of-scope subject lesson returns 403 LESSON_ACCESS_DENIED
        const sciAccess = await requestJson(
            server.baseUrl,
            `/api/v1/student/learning/lessons/${sciLessonId}`,
            { token: student1Token }
        );
        assert.equal(sciAccess.status, 403);
        assert.equal(sciAccess.json.error.code, "LESSON_ACCESS_DENIED");

        // Student 3 in section2 cannot access Math lesson
        const s3Access = await requestJson(
            server.baseUrl,
            `/api/v1/student/learning/lessons/${lessonId}`,
            { token: student3Token }
        );
        assert.equal(s3Access.status, 403);

        // Student 1 gets sanitized published lesson
        const detailRes = await requestJson(
            server.baseUrl,
            `/api/v1/student/learning/lessons/${lessonId}`,
            { token: student1Token }
        );
        assert.equal(detailRes.status, 200);
        const bodyStr = JSON.stringify(detailRes.json.data);
        assert.equal(bodyStr.includes("ONLY_FOR_TEACHER_EYES"), false);
        assert.equal(bodyStr.includes("SECRET_HINT"), false);
        assert.equal(bodyStr.includes("correctAnswerOrRules"), false);
        assert.equal(bodyStr.includes("SECRET_SPEAKER_NOTE"), false);
        assert.equal(bodyStr.includes("Hidden Teacher Slide"), false);
        assert.ok(bodyStr.includes("/api/v1/teacher/media/storage/"));
    });

    await t.test("Idempotent lesson progress persistence, target validation, and resume", async () => {
        // Reject client-supplied completionPercentage
        const forgedPct = await requestJson(server.baseUrl, `/api/v1/student/learning/lessons/${lessonId}/progress`, {
            method: "POST",
            token: student1Token,
            body: {
                publishedVersionId,
                eventType: "STARTED",
                clientEventId: "evt-forged",
                completionPercentage: 100
            }
        });
        assert.equal(forgedPct.status, 400);

        // Reject TEACHER-only block target
        const teacherTarget = await requestJson(server.baseUrl, `/api/v1/student/learning/lessons/${lessonId}/progress`, {
            method: "POST",
            token: student1Token,
            body: {
                publishedVersionId,
                stageId: stage1Id,
                blockId: teacherBlockId,
                eventType: "PROGRESS",
                clientEventId: "evt-teacher-blk"
            }
        });
        assert.equal(teacherTarget.status, 422);
        assert.equal(teacherTarget.json.error.code, "INVALID_PROGRESS_TARGET");

        // Stale publishedVersionId returns 409 PROGRESS_VERSION_CONFLICT
        const staleVer = await requestJson(server.baseUrl, `/api/v1/student/learning/lessons/${lessonId}/progress`, {
            method: "POST",
            token: student1Token,
            body: {
                publishedVersionId: "999999",
                eventType: "STARTED",
                clientEventId: "evt-stale"
            }
        });
        assert.equal(staleVer.status, 409);
        assert.equal(staleVer.json.error.code, "PROGRESS_VERSION_CONFLICT");

        // Valid STARTED + STAGE_COMPLETED + idempotent replay + conflict
        const startEvt = await requestJson(server.baseUrl, `/api/v1/student/learning/lessons/${lessonId}/progress`, {
            method: "POST",
            token: student1Token,
            body: {
                publishedVersionId,
                stageId: stage1Id,
                blockId: studentBlockId,
                position: { slideNumber: 1, scrollRatio: 0.4 },
                eventType: "STAGE_COMPLETED",
                clientEventId: "evt-stage-1"
            }
        });
        assert.equal(startEvt.status, 200);
        assert.equal(startEvt.json.data.progressState, "IN_PROGRESS");
        assert.equal(startEvt.json.data.idempotentReplay, false);
        assert.ok(startEvt.json.data.completionPercentage > 0 && startEvt.json.data.completionPercentage < 100);

        const replayEvt = await requestJson(server.baseUrl, `/api/v1/student/learning/lessons/${lessonId}/progress`, {
            method: "POST",
            token: student1Token,
            body: {
                publishedVersionId,
                stageId: stage1Id,
                blockId: studentBlockId,
                position: { slideNumber: 1, scrollRatio: 0.4 },
                eventType: "STAGE_COMPLETED",
                clientEventId: "evt-stage-1"
            }
        });
        assert.equal(replayEvt.status, 200);
        assert.equal(replayEvt.json.data.idempotentReplay, true);

        const conflictEvt = await requestJson(server.baseUrl, `/api/v1/student/learning/lessons/${lessonId}/progress`, {
            method: "POST",
            token: student1Token,
            body: {
                publishedVersionId,
                stageId: stage2Id,
                eventType: "STAGE_COMPLETED",
                clientEventId: "evt-stage-1"
            }
        });
        assert.equal(conflictEvt.status, 409);
        assert.equal(conflictEvt.json.error.code, "IDEMPOTENCY_CONFLICT");

        const resumeRes = await requestJson(server.baseUrl, "/api/v1/student/learning/resume", { token: student1Token });
        assert.equal(resumeRes.status, 200);
        assert.equal(resumeRes.json.data.item.lessonId, lessonId);
        assert.equal(resumeRes.json.data.item.lastStageId, stage1Id);
        assert.equal(resumeRes.json.data.item.lastBlockId, studentBlockId);

        // Complete lesson
        const compEvt = await requestJson(server.baseUrl, `/api/v1/student/learning/lessons/${lessonId}/progress`, {
            method: "POST",
            token: student1Token,
            body: {
                publishedVersionId,
                stageId: stage2Id,
                eventType: "COMPLETED",
                clientEventId: "evt-complete-1"
            }
        });
        assert.equal(compEvt.status, 200);
        assert.equal(compEvt.json.data.progressState, "COMPLETED");
        assert.equal(compEvt.json.data.completionPercentage, 100);
    });

    await t.test("My Progress enforces released-only assessment scores and unavailable official attendance", async () => {
        // Create assessment, assign to section1, student1 submits -> GRADED (unreleased) -> verify hidden -> release -> verify visible
        const asmCreate = await requestJson(server.baseUrl, "/api/v1/teacher/assessments", {
            method: "POST",
            token: teacher1Token,
            body: {
                academicYearId: sandbox.academicYearId,
                classId: sandbox.classId,
                subjectId: sandbox.subject1Id,
                assessmentType: "FORMATIVE",
                title: "Progress Evidence Quiz",
                durationMinutes: 20,
                primaryTopicId: sandbox.curriculum.topicId
            }
        });
        assert.equal(asmCreate.status, 201);
        const asmId = asmCreate.json.data.assessment.id;
        const verId = asmCreate.json.data.assessment.currentDraftVersionId;
        const rev = asmCreate.json.data.version.revisionNumber;

        const saveVerRes = await requestJson(server.baseUrl, `/api/v1/assessments/${asmId}/versions/${verId}`, {
            method: "PUT",
            token: teacher1Token,
            body: {
                expectedRevision: rev,
                title: "Progress Evidence Quiz",
                questions: [{
                    question: {
                        topicId: sandbox.curriculum.topicId,
                        questionType: "TRUE_FALSE",
                        promptData: { questionText: "2 + 2 = 4?" },
                        answerConfig: { correctAnswer: true },
                        marks: 4
                    }
                }]
            }
        });
        assert.equal(saveVerRes.status, 200);
        const pubVerRes = await requestJson(server.baseUrl, `/api/v1/assessments/${asmId}/versions/${verId}/publish`, {
            method: "POST",
            token: teacher1Token,
            body: {}
        });
        assert.equal(pubVerRes.status, 200);

        const now = Date.now();
        const assignRes = await requestJson(server.baseUrl, `/api/v1/assessments/${asmId}/versions/${verId}/assignments`, {
            method: "POST",
            token: teacher1Token,
            body: {
                sectionId: sandbox.section1Id,
                availableFrom: new Date(now - 60_000).toISOString(),
                availableUntil: new Date(now + 3600_000).toISOString(),
                assignmentStatus: "ACTIVE",
                resultReleaseMode: "MANUAL"
            }
        });
        assert.equal(assignRes.status, 201);
        const assignmentId = assignRes.json.data.assignment.id;

        const startAttempt = await requestJson(server.baseUrl, `/api/v1/student/assessments/${assignmentId}/attempts`, {
            method: "POST",
            token: student1Token,
            body: {}
        });
        assert.equal(startAttempt.status, 201);
        const attemptId = startAttempt.json.data.attempt.id;
        const qvId = startAttempt.json.data.questions[0].questionVersionId;

        await requestJson(server.baseUrl, `/api/v1/student/attempts/${attemptId}/submit`, {
            method: "POST",
            token: student1Token,
            body: { responses: [{ questionVersionId: qvId, responseData: { answer: true } }] }
        });

        // Before release: score MUST NOT appear in progress overview or topic progress
        const beforeRelease = await requestJson(server.baseUrl, "/api/v1/student/progress/overview", { token: student1Token });
        assert.equal(beforeRelease.status, 200);
        assert.equal(beforeRelease.json.data.metrics.releasedAssessmentAverage.sufficiencyStatus, "NOT_ASSESSED");
        assert.equal(beforeRelease.json.data.metrics.releasedAssessmentAverage.value, null);
        assert.equal(beforeRelease.json.data.metrics.officialAttendanceRate.sourceAvailability, "UNAVAILABLE");
        assert.equal(beforeRelease.json.data.metrics.officialAttendanceRate.reason, "OFFICIAL_ATTENDANCE_OUT_OF_SCOPE");
        assert.equal(beforeRelease.json.data.recentAssessments[0].isReleased, false);
        assert.equal(beforeRelease.json.data.recentAssessments[0].marksAwarded, null);
        assert.equal(beforeRelease.json.data.lessonCounts.completed, 1);

        // Release results
        await requestJson(server.baseUrl, `/api/v1/teacher/assessment-assignments/${assignmentId}/release-results`, {
            method: "POST",
            token: teacher1Token,
            body: {}
        });

        const afterRelease = await requestJson(server.baseUrl, "/api/v1/student/progress/overview", { token: student1Token });
        assert.equal(afterRelease.status, 200);
        assert.equal(afterRelease.json.data.metrics.releasedAssessmentAverage.value, 100);
        assert.equal(afterRelease.json.data.overallMasteryStatus, "Demonstrated");

        const subjProg = await requestJson(server.baseUrl, "/api/v1/student/progress/subjects", { token: student1Token });
        assert.equal(subjProg.status, 200);
        assert.equal(subjProg.json.data.subjects[0].releasedAssessmentAverage.value, 100);

        const topicProg = await requestJson(
            server.baseUrl,
            `/api/v1/student/progress/topics/${sandbox.curriculum.topicId}`,
            { token: student1Token }
        );
        assert.equal(topicProg.status, 200);
        assert.equal(topicProg.json.data.assessmentEvidence.value, 100);

        // Student 3 (Science section) denied on Math topic
        const s3Topic = await requestJson(
            server.baseUrl,
            `/api/v1/student/progress/topics/${sandbox.curriculum.topicId}`,
            { token: student3Token }
        );
        assert.equal(s3Topic.status, 403);
    });
});
