import assert from "node:assert/strict";
import test from "node:test";

import { executeMutation } from "../../src/core/database/query.js";
import { getIsoWeekday, getSchoolDate } from "../../src/core/utils/date-timezone.js";
import {
    createSchoolSandbox,
    loginViaApi,
    requestJson,
    shutdownDb,
    startTestServer
} from "../modules/_helpers.js";

test("Master E2E Cross-Persona Workflow: Teacher -> MySQL -> Student -> MySQL -> Teacher", async (t) => {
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
    sandbox = await createSchoolSandbox("e2e-master");

    const teacherToken = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.teacher1.email
    });
    const studentToken = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.student1.email
    });

    const todayIso = getSchoolDate("Asia/Kolkata");
    const todayDow = getIsoWeekday(todayIso);

    await t.test("Complete Teaching Studio, Assessments, Live Class, Timetable & Progress persistence cycle", async () => {
        // 1. Teacher views dashboard, assigned classes, and student roster
        const tDash = await requestJson(server.baseUrl, "/api/v1/teacher/dashboard", { token: teacherToken });
        assert.equal(tDash.status, 200);
        assert.equal(tDash.json.data.teacher.email, sandbox.teacher1.email);

        const secRoster = await requestJson(server.baseUrl, `/api/v1/teacher/sections/${sandbox.section1Id}/students`, { token: teacherToken });
        assert.equal(secRoster.status, 200);
        assert.ok(secRoster.json.data.students.some((s) => s.studentId === sandbox.student1.id));

        // 2. Teacher seeds timetable period and creates+publishes a Lesson with secret teacherNotes
        await executeMutation(
            `INSERT INTO timetable_entries (
                school_id, academic_year_id, section_id, subject_id, teacher_id,
                day_of_week, period_number, start_time, end_time, room_name, effective_from, effective_to, is_active
             ) VALUES (?, ?, ?, ?, ?, ?, 1, '10:00:00', '10:45:00', 'Room 101', '2026-06-01', '2027-05-31', 1)`,
            [sandbox.schoolId, sandbox.academicYearId, sandbox.section1Id, sandbox.subject1Id, sandbox.teacher1.id, todayDow]
        );

        const lessonCreate = await requestJson(server.baseUrl, "/api/v1/teacher/lessons", {
            method: "POST",
            token: teacherToken,
            body: {
                academicYearId: sandbox.academicYearId,
                classId: sandbox.classId,
                subjectId: sandbox.subject1Id,
                primaryTopicId: sandbox.curriculum.topicId,
                title: "E2E Quadratic Intro"
            }
        });
        assert.equal(lessonCreate.status, 201);
        const lessonId = lessonCreate.json.data.lessonId;
        const stage1Id = lessonCreate.json.data.draft.stages[0].id;

        const addBlk = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/stages/${stage1Id}/blocks`, {
            method: "POST",
            token: teacherToken,
            body: {
                blockType: "TEXT",
                title: "Quadratic Formula",
                visibility: "ALL",
                contentData: { text: "Solve ax^2 + bx + c = 0.", teacherNotes: "TEACHER_PRIVATE_NOTE" }
            }
        });
        assert.equal(addBlk.status, 201);

        const pubLesson = await requestJson(server.baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/publish`, {
            method: "POST",
            token: teacherToken,
            body: { changeSummary: "E2E publish" }
        });
        assert.equal(pubLesson.status, 200);
        const publishedVersionId = pubLesson.json.data.publishedVersionId;

        // 3. Teacher creates, publishes, and activates an Assessment Assignment for section1
        const asmCreate = await requestJson(server.baseUrl, "/api/v1/teacher/assessments", {
            method: "POST",
            token: teacherToken,
            body: {
                academicYearId: sandbox.academicYearId,
                classId: sandbox.classId,
                subjectId: sandbox.subject1Id,
                assessmentType: "FORMATIVE",
                title: "E2E Quadratic Quiz",
                durationMinutes: 20,
                primaryTopicId: sandbox.curriculum.topicId
            }
        });
        assert.equal(asmCreate.status, 201);
        const asmId = asmCreate.json.data.assessment.id;
        const verId = asmCreate.json.data.assessment.currentDraftVersionId;
        const rev = asmCreate.json.data.version.revisionNumber;

        const saveVer = await requestJson(server.baseUrl, `/api/v1/assessments/${asmId}/versions/${verId}`, {
            method: "PUT",
            token: teacherToken,
            body: {
                expectedRevision: rev,
                title: "E2E Quadratic Quiz",
                questions: [{
                    question: {
                        topicId: sandbox.curriculum.topicId,
                        questionType: "MCQ",
                        promptData: {
                            questionText: "What is 5 + 5?",
                            options: [{ id: "opt1", text: "10" }, { id: "opt2", text: "12" }]
                        },
                        answerConfig: { correctOptionId: "opt1" },
                        marks: 4
                    }
                }]
            }
        });
        assert.equal(saveVer.status, 200);
        assert.equal((await requestJson(server.baseUrl, `/api/v1/assessments/${asmId}/versions/${verId}/publish`, { method: "POST", token: teacherToken, body: {} })).status, 200);

        const now = Date.now();
        const assignRes = await requestJson(server.baseUrl, `/api/v1/assessments/${asmId}/versions/${verId}/assignments`, {
            method: "POST",
            token: teacherToken,
            body: {
                sectionId: sandbox.section1Id,
                availableFrom: new Date(now - 60_000).toISOString(),
                availableUntil: new Date(now + 3600_000).toISOString(),
                assignmentStatus: "ACTIVE",
                attemptLimit: 1,
                resultReleaseMode: "MANUAL",
                includeCorrectAnswers: true
            }
        });
        assert.equal(assignRes.status, 201);
        const assignmentId = assignRes.json.data.assignment.id;

        // 4. Student logs in and sees ALL Teacher-created items in Dashboard, Learning, Timetable & Assessments
        const sDash = await requestJson(server.baseUrl, `/api/v1/student/dashboard?date=${todayIso}`, { token: studentToken });
        assert.equal(sDash.status, 200);
        assert.equal(sDash.json.data.accessStatus, "ACTIVE_ENROLLMENT");
        assert.ok(sDash.json.data.enrolledSubjects.some((s) => s.subjectId === sandbox.subject1Id));
        assert.ok(sDash.json.data.upcomingAssessments.some((a) => a.assignmentId === assignmentId));
        assert.equal(sDash.json.data.todayClasses.length, 1);

        // Student views chapters & published lesson; secret teacherNotes must be stripped
        const chapRes = await requestJson(server.baseUrl, `/api/v1/student/learning/subjects/${sandbox.subject1Id}/chapters`, { token: studentToken });
        assert.equal(chapRes.status, 200);
        assert.ok(chapRes.json.data.chapters.some((c) => c.chapterId === sandbox.curriculum.chapterId));

        const lessonDetail = await requestJson(server.baseUrl, `/api/v1/student/learning/lessons/${lessonId}`, { token: studentToken });
        assert.equal(lessonDetail.status, 200);
        assert.equal(JSON.stringify(lessonDetail.json.data).includes("TEACHER_PRIVATE_NOTE"), false);

        // Student marks lesson completed -> persisted in MySQL
        const progRes = await requestJson(server.baseUrl, `/api/v1/student/learning/lessons/${lessonId}/progress`, {
            method: "POST",
            token: studentToken,
            body: {
                publishedVersionId,
                stageId: stage1Id,
                eventType: "COMPLETED",
                clientEventId: `e2e-comp-${lessonId}`
            }
        });
        assert.equal(progRes.status, 200);
        assert.equal(progRes.json.data.progressState, "COMPLETED");

        // Student starts, saves, and submits assessment -> unreleased until teacher releases
        const startRes = await requestJson(server.baseUrl, `/api/v1/student/assessments/${assignmentId}/attempts`, {
            method: "POST",
            token: studentToken,
            body: {}
        });
        assert.equal(startRes.status, 201);
        const attemptId = startRes.json.data.attempt.id;
        const qvId = startRes.json.data.questions[0].questionVersionId;

        const saveAns = await requestJson(server.baseUrl, `/api/v1/student/attempts/${attemptId}/responses`, {
            method: "PUT",
            token: studentToken,
            body: { questionVersionId: qvId, responseData: { selectedOptionId: "opt1" } }
        });
        assert.equal(saveAns.status, 200);

        const submitRes = await requestJson(server.baseUrl, `/api/v1/student/attempts/${attemptId}/submit`, {
            method: "POST",
            token: studentToken,
            body: {}
        });
        assert.equal(submitRes.status, 200);
        assert.equal(submitRes.json.data.attempt.attemptStatus, "AUTO_GRADED");

        // Unreleased summary must still be gated until Teacher releases results
        const preRelease = await requestJson(server.baseUrl, `/api/v1/student/attempts/${attemptId}/summary`, { token: studentToken });
        assert.equal(preRelease.status, 403);
        assert.equal(preRelease.json.error.code, "RESULTS_NOT_RELEASED");

        // 5. Teacher views submission in MySQL and releases results
        const subsList = await requestJson(server.baseUrl, `/api/v1/teacher/assessment-assignments/${assignmentId}/submissions`, { token: teacherToken });
        assert.equal(subsList.status, 200);
        assert.equal(subsList.json.data.items.length, 1);
        assert.equal(subsList.json.data.items[0].attemptId, attemptId);

        const releaseRes = await requestJson(server.baseUrl, `/api/v1/teacher/assessment-assignments/${assignmentId}/release-results`, {
            method: "POST",
            token: teacherToken,
            body: {}
        });
        assert.equal(releaseRes.status, 200);

        // 6. Student now retrieves released score AND sees updated Progress metrics from MySQL
        const sSummary = await requestJson(server.baseUrl, `/api/v1/student/attempts/${attemptId}/summary`, { token: studentToken });
        assert.equal(sSummary.status, 200);
        assert.equal(sSummary.json.data.result.isReleased, true);
        assert.equal(Number(sSummary.json.data.result.marksAwarded), 4);

        const sProgress = await requestJson(server.baseUrl, "/api/v1/student/progress/overview", { token: studentToken });
        assert.equal(sProgress.status, 200);
        assert.equal(sProgress.json.data.overallMasteryStatus, "Demonstrated");
        assert.equal(Number(sProgress.json.data.metrics.releasedAssessmentAverage.value), 100);
        assert.equal(sProgress.json.data.lessonCounts.completed, 1);
        assert.equal(sProgress.json.data.metrics.officialAttendanceRate.sufficiencyStatus, "UNAVAILABLE");
    });
});
