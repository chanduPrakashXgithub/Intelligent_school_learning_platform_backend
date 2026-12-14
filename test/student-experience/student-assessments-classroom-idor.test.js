import assert from "node:assert/strict";
import test from "node:test";

import {
    createSchoolSandbox,
    loginViaApi,
    requestJson,
    shutdownDb,
    startTestServer
} from "../modules/_helpers.js";

test("Student Assessments Lifecycle, Live Classroom Guard & Cross-Tenant/Cross-Student IDOR Suite", async (t) => {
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
    sandbox = await createSchoolSandbox("se-idor");

    const teacher1Token = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.teacher1.email
    });
    const student1Token = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.student1.email
    });
    const student2Token = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.student2.email
    });
    const student3Token = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.student3.email
    });
    const otherSchoolTeacherToken = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolBCode,
        email: sandbox.otherSchoolTeacher.email
    });

    await t.test("Assessments student list, save, resume, submit idempotency, release gate, and IDOR", async () => {
        const asmCreate = await requestJson(server.baseUrl, "/api/v1/teacher/assessments", {
            method: "POST",
            token: teacher1Token,
            body: {
                academicYearId: sandbox.academicYearId,
                classId: sandbox.classId,
                subjectId: sandbox.subject1Id,
                assessmentType: "FORMATIVE",
                title: "IDOR Verification Quiz",
                durationMinutes: 30,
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
                title: "IDOR Verification Quiz",
                questions: [{
                    question: {
                        topicId: sandbox.curriculum.topicId,
                        questionType: "MCQ",
                        promptData: {
                            questionText: "What is 3 * 3?",
                            options: [{ id: "a", text: "9" }, { id: "b", text: "6" }]
                        },
                        answerConfig: { correctOptionId: "a" },
                        marks: 2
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
                attemptLimit: 1,
                resultReleaseMode: "MANUAL",
                includeCorrectAnswers: true
            }
        });
        assert.equal(assignRes.status, 201);
        const assignmentId = assignRes.json.data.assignment.id;

        // Student 1 lists assessments; Student 3 (other section) gets empty
        const s1List = await requestJson(server.baseUrl, "/api/v1/student/assessments", { token: student1Token });
        assert.equal(s1List.status, 200);
        assert.equal(s1List.json.data.items.length, 1);

        const s3List = await requestJson(server.baseUrl, "/api/v1/student/assessments", { token: student3Token });
        assert.equal(s3List.status, 200);
        assert.equal(s3List.json.data.items.length, 0);

        // Start attempt -> answerKey NOT leaked
        const startRes = await requestJson(server.baseUrl, `/api/v1/student/assessments/${assignmentId}/attempts`, {
            method: "POST",
            token: student1Token,
            body: {}
        });
        assert.equal(startRes.status, 201);
        const attemptId = startRes.json.data.attempt.id;
        const qvId = startRes.json.data.questions[0].questionVersionId;
        assert.equal(startRes.json.data.questions[0].answerConfig, undefined);

        // Save response -> resume -> verify saved response
        const saveRes = await requestJson(server.baseUrl, `/api/v1/student/attempts/${attemptId}/responses`, {
            method: "PUT",
            token: student1Token,
            body: { questionVersionId: qvId, responseData: { selectedOptionId: "a" } }
        });
        assert.equal(saveRes.status, 200);

        const resumeRes = await requestJson(server.baseUrl, `/api/v1/student/attempts/${attemptId}/resume`, {
            token: student1Token
        });
        assert.equal(resumeRes.status, 200);
        assert.equal(resumeRes.json.data.questions[0].response.responseData.selectedOptionId, "a");

        // Student 2 IDOR on Student 1's attempt -> 404
        const s2Resume = await requestJson(server.baseUrl, `/api/v1/student/attempts/${attemptId}/resume`, {
            token: student2Token
        });
        assert.equal(s2Resume.status, 404);
        const s2Save = await requestJson(server.baseUrl, `/api/v1/student/attempts/${attemptId}/responses`, {
            method: "PUT",
            token: student2Token,
            body: { questionVersionId: qvId, responseData: { selectedOptionId: "b" } }
        });
        assert.equal(s2Save.status, 404);
        const s2Submit = await requestJson(server.baseUrl, `/api/v1/student/attempts/${attemptId}/submit`, {
            method: "POST",
            token: student2Token,
            body: {}
        });
        assert.equal(s2Submit.status, 404);

        // Idempotent submit
        const sub1 = await requestJson(server.baseUrl, `/api/v1/student/attempts/${attemptId}/submit`, {
            method: "POST",
            token: student1Token,
            headers: { "Idempotency-Key": "submit-key-1" },
            body: {}
        });
        assert.equal(sub1.status, 200);
        const subReplay = await requestJson(server.baseUrl, `/api/v1/student/attempts/${attemptId}/submit`, {
            method: "POST",
            token: student1Token,
            headers: { "Idempotency-Key": "submit-key-1" },
            body: {}
        });
        assert.equal(subReplay.status, 200);

        // Duplicate submit without same idempotency key rejected
        const subDup = await requestJson(server.baseUrl, `/api/v1/student/attempts/${attemptId}/submit`, {
            method: "POST",
            token: student1Token,
            body: {}
        });
        assert.equal(subDup.status, 409);

        // Summary blocked until released
        const unrel = await requestJson(server.baseUrl, `/api/v1/student/attempts/${attemptId}/summary`, {
            token: student1Token
        });
        assert.equal(unrel.status, 403);
        assert.equal(unrel.json.error.code, "RESULTS_NOT_RELEASED");

        await requestJson(server.baseUrl, `/api/v1/teacher/assessment-assignments/${assignmentId}/release-results`, {
            method: "POST",
            token: teacher1Token,
            body: {}
        });
        const rel = await requestJson(server.baseUrl, `/api/v1/student/attempts/${attemptId}/summary`, {
            token: student1Token
        });
        assert.equal(rel.status, 200);
        assert.equal(rel.json.data.result.marksAwarded, 2);

        // Student 2 cannot read Student 1's released summary
        const s2Summary = await requestJson(server.baseUrl, `/api/v1/student/attempts/${attemptId}/summary`, {
            token: student2Token
        });
        assert.equal(s2Summary.status, 404);
    });

    await t.test("Live classroom student-only guard, cross-section & cross-school isolation", async () => {
        const sessCreate = await requestJson(server.baseUrl, "/api/v1/teacher/live-classroom/sessions", {
            method: "POST",
            token: teacher1Token,
            body: {
                sectionId: sandbox.section1Id,
                subjectId: sandbox.subject1Id,
                sessionTitle: "Student Guard Live Session",
                waitingRoomEnabled: false
            }
        });
        assert.equal(sessCreate.status, 201);
        const sessionId = sessCreate.json.data.sessionId;

        // Teacher cannot hit /student/live-classroom/*
        const teacherOnStudentLive = await requestJson(server.baseUrl, "/api/v1/student/live-classroom/sessions", {
            token: teacher1Token
        });
        assert.equal(teacherOnStudentLive.status, 403);
        assert.equal(teacherOnStudentLive.json.error.code, "ROLE_ACCESS_DENIED");

        // Student 1 lists and joins; Student 3 (section 2) cannot join
        const s1List = await requestJson(server.baseUrl, "/api/v1/student/live-classroom/sessions", {
            token: student1Token
        });
        assert.equal(s1List.status, 200);
        assert.equal(s1List.json.data.sessions.length, 1);

        const s3List = await requestJson(server.baseUrl, "/api/v1/student/live-classroom/sessions", {
            token: student3Token
        });
        assert.equal(s3List.status, 200);
        assert.equal(s3List.json.data.sessions.length, 0);

        const s3Join = await requestJson(server.baseUrl, `/api/v1/student/live-classroom/sessions/${sessionId}/join`, {
            method: "POST",
            token: student3Token,
            body: {}
        });
        assert.equal(s3Join.status, 403);

        const s1Join = await requestJson(server.baseUrl, `/api/v1/student/live-classroom/sessions/${sessionId}/join`, {
            method: "POST",
            token: student1Token,
            body: {}
        });
        assert.equal(s1Join.status, 200);

        // Student cannot invoke teacher control endpoints
        const studentStart = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/start`, {
            method: "POST",
            token: student1Token,
            body: {}
        });
        assert.equal(studentStart.status, 403);

        // Cross-school isolation: School B user cannot access School A session
        assert.ok(otherSchoolTeacherToken);
        const crossSchoolSession = await requestJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}`, {
            token: otherSchoolTeacherToken
        });
        assert.equal(crossSchoolSession.status, 404);
    });
});
