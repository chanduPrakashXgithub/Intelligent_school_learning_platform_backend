import assert from "node:assert/strict";
import test from "node:test";

import { getSchoolDate } from "../../src/core/utils/date-timezone.js";
import {
    createSchoolSandbox,
    loginViaApi,
    requestJson,
    shutdownDb,
    startTestServer
} from "./_helpers.js";

test("Module 06 Assessments (12 Types) & Module 07 Analytics & Mod 02 Summary Integration", async (t) => {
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
    sandbox = await createSchoolSandbox("m06m07");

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
    const student2Token = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.student2.email
    });
    const adminToken = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.admin.email
    });

    let assessmentId;
    let versionId;
    let assignmentId;
    let attemptId;
    let longRespId;

    await t.test("AM-01..AM-08 rubric + 12-type assessment authoring, validation, bank isolation, and publish", async () => {
        const rubricRes = await requestJson(server.baseUrl, "/api/v1/teacher/assessment-rubrics", {
            method: "POST",
            token: teacher1Token,
            body: {
                title: "Math Explanation Rubric",
                criteria: [
                    { criterionId: "method", title: "Method Steps", maxMarks: 3 },
                    { criterionId: "clarity", title: "Final Statement", maxMarks: 2 }
                ]
            }
        });
        assert.equal(rubricRes.status, 201);
        const rubricVersionId = rubricRes.json.data.id;

        // Private bank question created by teacher2 in subject2
        const t2BankRes = await requestJson(server.baseUrl, "/api/v1/teacher/question-bank", {
            method: "POST",
            token: teacher2Token,
            body: {
                subjectId: sandbox.subject2Id,
                classId: sandbox.classId,
                questionType: "TRUE_FALSE",
                promptData: { questionText: "Water boils at 100C?" },
                answerConfig: { correctAnswer: true },
                marks: 1
            }
        });
        assert.equal(t2BankRes.status, 201);
        const t2QvId = t2BankRes.json.data.latestVersion.id;

        const createRes = await requestJson(server.baseUrl, "/api/v1/teacher/assessments", {
            method: "POST",
            token: teacher1Token,
            body: {
                academicYearId: sandbox.academicYearId,
                classId: sandbox.classId,
                subjectId: sandbox.subject1Id,
                assessmentType: "FORMATIVE",
                title: "Complete 12-Type Algebra Assessment",
                durationMinutes: 45,
                passingMarks: 5,
                primaryTopicId: sandbox.curriculum.topicId,
                settings: { shuffleOptions: false, showQuestionResultsOnSubmit: false }
            }
        });
        assert.equal(createRes.status, 201);
        assessmentId = createRes.json.data.assessment.id;
        versionId = createRes.json.data.assessment.currentDraftVersionId;
        const draftRev = createRes.json.data.version.revisionNumber;

        // Passing marks > total marks on update rejected after questions exist or during saveWhole
        // Importing teacher2's bank question into teacher1's assessment rejected (403)
        const crossBankImport = await requestJson(server.baseUrl, `/api/v1/assessments/${assessmentId}/versions/${versionId}/questions`, {
            method: "POST",
            token: teacher1Token,
            body: { questionVersionId: t2QvId }
        });
        assert.equal(crossBankImport.status, 403);

        // Save all 12 question types in v1 DRAFT
        const twelveQuestions = [
            {
                question: {
                    topicId: sandbox.curriculum.topicId,
                    questionType: "MCQ",
                    promptData: {
                        questionText: "Solve 2x = 6",
                        options: [
                            { id: "o1", text: "3", isCorrect: true },
                            { id: "o2", text: "4", isCorrect: false }
                        ]
                    },
                    answerConfig: { correctOptionId: "o1" },
                    marks: 2
                }
            },
            {
                question: {
                    topicId: sandbox.curriculum.topicId,
                    questionType: "MULTI_SELECT",
                    promptData: {
                        questionText: "Select solutions of x^2 = 4",
                        options: [
                            { id: "m1", text: "2" },
                            { id: "m2", text: "-2" },
                            { id: "m3", text: "4" }
                        ]
                    },
                    answerConfig: { correctOptionIds: ["m1", "m2"] },
                    marks: 2
                }
            },
            {
                question: {
                    topicId: sandbox.curriculum.topicId,
                    questionType: "TRUE_FALSE",
                    promptData: { questionText: "x + 0 = x is an identity" },
                    answerConfig: { correctAnswer: true },
                    marks: 1
                }
            },
            {
                question: {
                    topicId: sandbox.curriculum.topicId,
                    questionType: "FILL_BLANKS",
                    promptData: { questionText: "An equation of degree 1 is called a ___ equation" },
                    answerConfig: { blanks: [{ blankId: "b1", acceptedAnswers: ["linear"] }] },
                    evaluationConfig: { mode: "AUTO" },
                    marks: 1
                }
            },
            {
                question: {
                    topicId: sandbox.curriculum.topicId,
                    questionType: "MATCHING",
                    promptData: {
                        questionText: "Match equation to solution",
                        leftItems: [{ id: "l1", text: "x+1=4" }, { id: "l2", text: "2x=10" }],
                        rightItems: [{ id: "r1", text: "3" }, { id: "r2", text: "5" }]
                    },
                    answerConfig: { pairs: { l1: "r1", l2: "r2" } },
                    marks: 2
                }
            },
            {
                question: {
                    topicId: sandbox.curriculum.topicId,
                    questionType: "SHORT_ANSWER",
                    promptData: { questionText: "What is 5 - 5?" },
                    answerConfig: { acceptedAnswers: ["0", "zero"] },
                    evaluationConfig: { mode: "AUTO_EXACT" },
                    marks: 1
                }
            },
            {
                question: {
                    topicId: sandbox.curriculum.topicId,
                    questionType: "LONG_ANSWER",
                    rubricVersionId,
                    promptData: { questionText: "Explain why balancing both sides preserves equality" },
                    marks: 5
                }
            },
            {
                question: {
                    topicId: sandbox.curriculum.topicId,
                    questionType: "NUMERICAL",
                    promptData: { questionText: "Value of 7 / 2" },
                    answerConfig: { expectedValue: 3.5, tolerance: 0.05 },
                    marks: 1
                }
            },
            {
                question: {
                    topicId: sandbox.curriculum.topicId,
                    questionType: "IMAGE_BASED",
                    promptData: {
                        questionText: "Does the plotted line have negative slope?",
                        mediaUrl: "https://example.com/slope.png"
                    },
                    answerConfig: { evaluationSubtype: "TRUE_FALSE", correctAnswer: false },
                    marks: 1
                }
            },
            {
                question: {
                    topicId: sandbox.curriculum.topicId,
                    questionType: "AUDIO_BASED",
                    promptData: {
                        questionText: "Listen to the word problem: Is x = 5?",
                        mediaUrl: "https://example.com/audio.mp3",
                        options: [{ id: "a1", text: "Yes" }, { id: "a2", text: "No" }]
                    },
                    answerConfig: { evaluationSubtype: "MCQ", correctOptionId: "a1" },
                    marks: 1
                }
            },
            {
                question: {
                    topicId: sandbox.curriculum.topicId,
                    questionType: "ORDERING",
                    promptData: {
                        questionText: "Order steps to solve 2x + 3 = 7",
                        items: [{ id: "s1", text: "Subtract 3" }, { id: "s2", text: "Divide by 2" }]
                    },
                    answerConfig: { correctOrder: ["s1", "s2"] },
                    marks: 2
                }
            },
            {
                question: {
                    topicId: sandbox.curriculum.topicId,
                    questionType: "INTERACTIVE",
                    promptData: { interactionType: "NUMBER_LINE_SLIDER", questionText: "Place marker on 5" },
                    answerConfig: { expectedValue: 5 },
                    marks: 1
                }
            }
        ];

        const saveRes = await requestJson(server.baseUrl, `/api/v1/assessments/${assessmentId}/versions/${versionId}`, {
            method: "PUT",
            token: teacher1Token,
            body: {
                expectedRevision: draftRev,
                title: "Complete 12-Type Algebra Assessment",
                passingMarks: 10,
                questions: twelveQuestions
            }
        });
        assert.equal(saveRes.status, 200);
        assert.equal(saveRes.json.data.questions.length, 12);
        assert.equal(saveRes.json.data.version.totalMarks, 20);

        const pubRes = await requestJson(server.baseUrl, `/api/v1/assessments/${assessmentId}/versions/${versionId}/publish`, {
            method: "POST",
            token: teacher1Token,
            body: { changeSummary: "Published 12-type suite" }
        });
        assert.equal(pubRes.status, 200);
        assert.equal(pubRes.json.data.version.versionStatus, "PUBLISHED");
    });

    await t.test("AM-09..AM-15 assignment, student delivery, sanitization, grading, release, and pending work", async () => {
        const assignRes = await requestJson(server.baseUrl, `/api/v1/assessments/${assessmentId}/versions/${versionId}/assignments`, {
            method: "POST",
            token: teacher1Token,
            body: {
                sectionId: sandbox.section1Id,
                availableFrom: new Date(Date.now() - 60_000).toISOString(),
                availableUntil: new Date(Date.now() + 3_600_000).toISOString(),
                assignmentStatus: "ACTIVE",
                resultReleaseMode: "MANUAL",
                includeCorrectAnswers: true,
                includeTeacherFeedback: true,
                exemptStudentIds: [sandbox.student2.id]
            }
        });
        assert.equal(assignRes.status, 201);
        assignmentId = assignRes.json.data.assignment.id;

        // Exempt student2 is denied
        const s2Detail = await requestJson(server.baseUrl, `/api/v1/student/assessments/${assignmentId}`, {
            token: student2Token
        });
        assert.equal(s2Detail.status, 404);

        // Eligible student1 receives notification and starts attempt
        const s1Notifs = await requestJson(server.baseUrl, "/api/v1/teacher/notifications", { token: teacher1Token });
        assert.equal(s1Notifs.status, 200);

        const startAttempt = await requestJson(server.baseUrl, `/api/v1/student/assessments/${assignmentId}/attempts`, {
            method: "POST",
            token: student1Token,
            body: {}
        });
        assert.equal(startAttempt.status, 201);
        attemptId = startAttempt.json.data.attempt.id;

        // Verify sanitization stripped `isCorrect` on MCQ options & no answerConfig leaked before release
        const qs = startAttempt.json.data.questions;
        assert.equal(qs.length, 12);
        const mcqQ = qs.find((q) => q.questionType === "MCQ");
        assert.equal("answerConfig" in mcqQ, false);
        assert.equal("isCorrect" in mcqQ.promptData.options[0], false);

        // Prepare answers for all 12 questions
        const qByType = new Map(qs.map((q) => [q.questionType, q.questionVersionId]));
        const answers = [
            { questionVersionId: qByType.get("MCQ"), responseData: { selectedOptionId: "o1" } },
            { questionVersionId: qByType.get("MULTI_SELECT"), responseData: { selectedOptionIds: ["m1", "m2"] } },
            { questionVersionId: qByType.get("TRUE_FALSE"), responseData: { selectedAnswer: true } },
            { questionVersionId: qByType.get("FILL_BLANKS"), responseData: { blanks: { b1: "linear" } } },
            { questionVersionId: qByType.get("MATCHING"), responseData: { pairs: { l1: "r1", l2: "r2" } } },
            { questionVersionId: qByType.get("SHORT_ANSWER"), responseData: { text: "zero" } },
            { questionVersionId: qByType.get("LONG_ANSWER"), responseData: { text: "Applying the same inverse operation to both sides keeps equality." } },
            { questionVersionId: qByType.get("NUMERICAL"), responseData: { value: 3.5 } },
            { questionVersionId: qByType.get("IMAGE_BASED"), responseData: { selectedAnswer: false } },
            { questionVersionId: qByType.get("AUDIO_BASED"), responseData: { selectedOptionId: "a1" } },
            { questionVersionId: qByType.get("ORDERING"), responseData: { orderedIds: ["s1", "s2"] } },
            { questionVersionId: qByType.get("INTERACTIVE"), responseData: { value: 5 } }
        ];

        const submitRes = await requestJson(server.baseUrl, `/api/v1/student/attempts/${attemptId}/submit`, {
            method: "POST",
            token: student1Token,
            body: { responses: answers }
        });
        assert.equal(submitRes.status, 200);
        assert.equal(submitRes.json.data.attempt.attemptStatus, "PENDING_MANUAL_GRADING");

        // Unreleased summary must return 403 RESULTS_NOT_RELEASED!
        const unreleasedSummary = await requestJson(server.baseUrl, `/api/v1/student/attempts/${attemptId}/summary`, {
            token: student1Token
        });
        assert.equal(unreleasedSummary.status, 403);
        assert.equal(unreleasedSummary.json.error.code, "RESULTS_NOT_RELEASED");

        // Dashboard pending-work shows pending grading with canonical submissions path
        const pendingWork = await requestJson(
            server.baseUrl,
            "/api/v1/teacher/dashboard/pending-work?category=ASSESSMENT_GRADING",
            { token: teacher1Token }
        );
        assert.equal(pendingWork.status, 200);
        assert.ok(pendingWork.json.data.tasks.some((tk) => tk.actionPath === `/teacher/assessment-assignments/${assignmentId}/submissions`));

        // Teacher inspects attempt review and grades LONG_ANSWER
        const reviewRes = await requestJson(server.baseUrl, `/api/v1/teacher/assessment-attempts/${attemptId}`, {
            token: teacher1Token
        });
        assert.equal(reviewRes.status, 200);
        const longItem = reviewRes.json.data.items.find((it) => it.questionType === "LONG_ANSWER");
        longRespId = longItem.studentResponse.id;

        // Invalid rubric criterion rejected with 422
        const badRubricGrade = await requestJson(server.baseUrl, `/api/v1/teacher/assessment-responses/${longRespId}/grade`, {
            method: "PUT",
            token: teacher1Token,
            body: {
                marksAwarded: 4,
                rubricBreakdown: [{ criterionId: "nonexistent", marksAwarded: 2 }]
            }
        });
        assert.equal(badRubricGrade.status, 422);

        const goodGrade = await requestJson(server.baseUrl, `/api/v1/teacher/assessment-responses/${longRespId}/grade`, {
            method: "PUT",
            token: teacher1Token,
            body: {
                marksAwarded: 4,
                feedback: "Clear explanation",
                rubricBreakdown: [
                    { criterionId: "method", marksAwarded: 3 },
                    { criterionId: "clarity", marksAwarded: 1 }
                ]
            }
        });
        assert.equal(goodGrade.status, 200);
        assert.equal(goodGrade.json.data.attemptSummary.finalScore, 19);

        // Finalize under MANUAL mode -> stays GRADED (not prematurely released even if releaseIfAllowed passed!)
        const finRes = await requestJson(server.baseUrl, `/api/v1/teacher/assessment-attempts/${attemptId}/finalize-grade`, {
            method: "POST",
            token: teacher1Token,
            body: { releaseIfAllowed: true }
        });
        assert.equal(finRes.status, 200);
        assert.equal(finRes.json.data.result.resultStatus, "GRADED");
        assert.equal(Boolean(finRes.json.data.result.isReleased), false);

        // Explicit release-results -> student can now view summary with answer key & feedback
        const relRes = await requestJson(server.baseUrl, `/api/v1/teacher/assessment-assignments/${assignmentId}/release-results`, {
            method: "POST",
            token: teacher1Token,
            body: {}
        });
        assert.equal(relRes.status, 200);
        assert.equal(relRes.json.data.releasedCount, 1);

        const releasedSummary = await requestJson(server.baseUrl, `/api/v1/student/attempts/${attemptId}/summary`, {
            token: student1Token
        });
        assert.equal(releasedSummary.status, 200);
        assert.equal(releasedSummary.json.data.result.isReleased, true);
        assert.equal(releasedSummary.json.data.result.marksAwarded, 19);

        // Admin monitoring endpoint works cleanly
        const monRes = await requestJson(server.baseUrl, "/api/v1/admin/assessments/monitoring", { token: adminToken });
        assert.equal(monRes.status, 200);
        assert.ok(monRes.json.data.items.length >= 1);
    });

    await t.test("TA-01..TA-10 analytics endpoints, drilldowns, freshness, and Mod 02 academic summary integration", async () => {
        const todayIso = getSchoolDate("Asia/Kolkata");

        const freshRes = await requestJson(server.baseUrl, "/api/v1/teacher/analytics/data-status", { token: teacher1Token });
        assert.equal(freshRes.status, 200);
        assert.ok(freshRes.json.data.sources.assessments.recordCount >= 1);

        const ovRes = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/analytics/overview?from=${todayIso}&to=${todayIso}`,
            { token: teacher1Token }
        );
        assert.equal(ovRes.status, 200);
        assert.equal(ovRes.json.data.metrics.assessmentAverage.value, 95);
        assert.equal(ovRes.json.data.metrics.officialAttendanceRate.sourceAvailability, "UNAVAILABLE");

        assert.equal((await requestJson(server.baseUrl, "/api/v1/teacher/analytics/classes", { token: teacher1Token })).status, 200);
        assert.equal((await requestJson(
            server.baseUrl,
            `/api/v1/teacher/analytics/classes/${sandbox.classId}/sections/${sandbox.section1Id}`,
            { token: teacher1Token }
        )).status, 200);
        assert.equal((await requestJson(
            server.baseUrl,
            `/api/v1/teacher/analytics/classes/${sandbox.classId}/sections/${sandbox.section1Id}/students`,
            { token: teacher1Token }
        )).status, 200);

        const stuAnalyticsOk = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/analytics/students/${sandbox.student1.id}`,
            { token: teacher1Token }
        );
        assert.equal(stuAnalyticsOk.status, 200);
        assert.equal((await requestJson(
            server.baseUrl,
            `/api/v1/teacher/analytics/students/${sandbox.student3.id}`,
            { token: teacher1Token }
        )).status, 403);

        // Topic drilldown allowed for owner/subject teacher1, forbidden for subject2-only teacher2
        assert.equal((await requestJson(
            server.baseUrl,
            `/api/v1/teacher/analytics/topics/${sandbox.curriculum.topicId}`,
            { token: teacher1Token }
        )).status, 200);
        assert.equal((await requestJson(
            server.baseUrl,
            `/api/v1/teacher/analytics/topics/${sandbox.curriculum.topicId}`,
            { token: teacher2Token }
        )).status, 403);

        assert.equal((await requestJson(
            server.baseUrl,
            `/api/v1/teacher/analytics/assessments/${assignmentId}?from=${todayIso}&to=${todayIso}`,
            { token: teacher1Token }
        )).status, 200);
        assert.equal((await requestJson(server.baseUrl, "/api/v1/teacher/analytics/review-queue", { token: teacher1Token })).status, 200);
        assert.equal((await requestJson(server.baseUrl, "/api/v1/teacher/analytics/trends", { token: teacher1Token })).status, 200);

        // Module 02 academic summary integration reflects real graded assessment!
        const acSummary = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/students/${sandbox.student1.id}/academic-summary`,
            { token: teacher1Token }
        );
        assert.equal(acSummary.status, 200);
        assert.equal(acSummary.json.data.sourceStatus.assessment, "AVAILABLE");
        assert.equal(acSummary.json.data.sourceStatus.attendance, "UNAVAILABLE");
        assert.equal(acSummary.json.data.overallGrade.averagePercentage, 95);
    });
});
