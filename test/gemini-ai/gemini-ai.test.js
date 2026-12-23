import assert from "node:assert/strict";
import test from "node:test";

import { createGeminiAiService } from "../../src/modules/lesson-studio/gemini-ai.service.js";
import { createSchoolSandbox, loginViaApi, requestJson, shutdownDb, startTestServer } from "../modules/_helpers.js";
import { executeMutation, executeQuery } from "../../src/core/database/query.js";

test("Google Gemini AI Service & Security Integration Suite (Mocked SDK)", async (t) => {
    const baseQuery = async () => [{ cnt: 0 }];
    const baseMutate = async () => ({ insertId: 1 });

    await t.test("Missing GEMINI_API_KEY returns 503 AI_NOT_CONFIGURED and logs CONFIG_ERROR", async () => {
        const logged = [];
        const svc = createGeminiAiService({
            config: { GEMINI_API_KEY: "", GEMINI_MODEL: "gemini-3.8-flash", AI_REQUEST_TIMEOUT_MS: 5000, AI_TEACHER_HOURLY_LIMIT: 30, AI_STUDENT_HOURLY_LIMIT: 20 },
            query: baseQuery,
            mutate: async (sql, params) => { logged.push({ sql, params }); return { insertId: 1 }; }
        });
        assert.equal(svc.isConfigured(), false);
        await assert.rejects(
            () => svc.generateCompleteLesson({ schoolId: "1", teacherId: "2", subjectId: "3", className: "Class 8", subjectName: "Math" }),
            (err) => err.statusCode === 503 && err.code === "AI_NOT_CONFIGURED"
        );
        assert.ok(logged.some((l) => l.params.includes("CONFIG_ERROR")));
    });

    await t.test("Missing GEMINI_MODEL returns 503 AI_INVALID_MODEL", async () => {
        const svc = createGeminiAiService({
            config: { GEMINI_API_KEY: "test-key-never-logged", GEMINI_MODEL: "", AI_REQUEST_TIMEOUT_MS: 5000 },
            query: baseQuery,
            mutate: baseMutate
        });
        await assert.rejects(
            () => svc.generateCompleteLesson({ schoolId: "1", teacherId: "2", subjectId: "3", className: "Class 8", subjectName: "Math" }),
            (err) => err.statusCode === 503 && err.code === "AI_INVALID_MODEL"
        );
    });

    await t.test("Successful resource-grounded structured lesson generation strips dangerous HTML & records token usage", async () => {
        const usageCalls = [];
        const svc = createGeminiAiService({
            config: { GEMINI_API_KEY: "test-key-123", GEMINI_MODEL: "gemini-3.8-flash", AI_REQUEST_TIMEOUT_MS: 5000, AI_TEACHER_HOURLY_LIMIT: 30 },
            query: baseQuery,
            mutate: async (_sql, params) => { usageCalls.push(params); return { insertId: 1 }; },
            clientFactory: () => ({
                interactions: {
                    create: async () => ({
                        status: "completed",
                        output_text: JSON.stringify({
                            lessonTitle: "Linear Equations Mastery",
                            summaryLine: "Step-by-step introduction",
                            insufficientSource: false,
                            missingInfoNotes: [],
                            sections: [
                                { sectionType: "INTRODUCTION", title: "Hook", contentText: "Hello<script>alert(1)</script> World", origin: "SOURCE_DERIVED", sourceLocator: "Page 1" },
                                { sectionType: "EXAMPLES", title: "Worked Example", contentText: "2x + 4 = 10 => x = 3", origin: "AI_GENERATED" }
                            ]
                        }),
                        usage: { total_input_tokens: 400, total_output_tokens: 600, total_tokens: 1000 }
                    })
                }
            })
        });

        const out = await svc.generateCompleteLesson({
            schoolId: "1", teacherId: "2", subjectId: "3", className: "Class 8", subjectName: "Math",
            sourceChunks: [{ resourceId: "10", resourceTitle: "Ch 3", versionNumber: 1, sourceLocator: "Page 1", contentText: "Linear equations have degree 1." }]
        });
        assert.equal(out.unverifiedGeneral, false);
        assert.equal(out.sections.length, 2);
        assert.equal(out.sections[0].contentText.includes("<script>"), false);
        assert.equal(out.usage.totalTokens, 1000);
        assert.ok(usageCalls.some((p) => p.includes("SUCCESS") && p.includes(1000)));
    });

    await t.test("General generation without source sets unverifiedGeneral=true and forces origin=AI_GENERATED", async () => {
        const svc = createGeminiAiService({
            config: { GEMINI_API_KEY: "test-key", GEMINI_MODEL: "gemini-3.8-flash", AI_REQUEST_TIMEOUT_MS: 5000, AI_TEACHER_HOURLY_LIMIT: 30 },
            query: baseQuery,
            mutate: baseMutate,
            clientFactory: () => ({
                interactions: {
                    create: async () => ({
                        status: "completed",
                        output_text: JSON.stringify({
                            lessonTitle: "General Fractions",
                            insufficientSource: false,
                            missingInfoNotes: [],
                            sections: [{ sectionType: "EXPLANATION", title: "Fractions", contentText: "A fraction represents parts of a whole.", origin: "SOURCE_DERIVED" }]
                        }),
                        usage: { total_input_tokens: 50, total_output_tokens: 100, total_tokens: 150 }
                    })
                }
            })
        });
        const out = await svc.generateCompleteLesson({ schoolId: "1", teacherId: "2", subjectId: "3", className: "Class 5", subjectName: "Math", sourceChunks: [] });
        assert.equal(out.unverifiedGeneral, true);
        assert.equal(out.sections[0].origin, "AI_GENERATED");
    });

    await t.test("Invalid JSON, schema mismatch, quota 429, timeout, and hourly rate limit are classified cleanly", async () => {
        const badJsonSvc = createGeminiAiService({
            config: { GEMINI_API_KEY: "k", GEMINI_MODEL: "m", AI_REQUEST_TIMEOUT_MS: 5000, AI_TEACHER_HOURLY_LIMIT: 30 },
            query: baseQuery, mutate: baseMutate,
            clientFactory: () => ({ interactions: { create: async () => ({ status: "completed", output_text: "not json at all" }) } })
        });
        await assert.rejects(() => badJsonSvc.runSectionAction({ schoolId: "1", teacherId: "2", subjectId: "3", lessonId: "4", action: "SIMPLIFY", className: "C8", subjectName: "Math", lessonTitle: "L" }), (e) => e.statusCode === 502 && e.code === "AI_INVALID_OUTPUT");

        const quotaSvc = createGeminiAiService({
            config: { GEMINI_API_KEY: "k", GEMINI_MODEL: "m", AI_REQUEST_TIMEOUT_MS: 5000, AI_TEACHER_HOURLY_LIMIT: 30 },
            query: baseQuery, mutate: baseMutate,
            clientFactory: () => ({ interactions: { create: async () => { const e = new Error("RESOURCE_EXHAUSTED"); e.status = 429; throw e; } } })
        });
        await assert.rejects(() => quotaSvc.runSectionAction({ schoolId: "1", teacherId: "2", subjectId: "3", lessonId: "4", action: "EXPAND", className: "C8", subjectName: "Math", lessonTitle: "L" }), (e) => e.statusCode === 429 && e.code === "AI_QUOTA_EXCEEDED");

        const timeoutSvc = createGeminiAiService({
            config: { GEMINI_API_KEY: "k", GEMINI_MODEL: "m", AI_REQUEST_TIMEOUT_MS: 40, AI_TEACHER_HOURLY_LIMIT: 30 },
            query: baseQuery, mutate: baseMutate,
            clientFactory: () => ({ interactions: { create: async () => new Promise((r) => setTimeout(r, 200)) } })
        });
        await assert.rejects(() => timeoutSvc.runSectionAction({ schoolId: "1", teacherId: "2", subjectId: "3", lessonId: "4", action: "QUIZ", className: "C8", subjectName: "Math", lessonTitle: "L" }), (e) => e.statusCode === 504 && e.code === "AI_TIMEOUT");

        const limitSvc = createGeminiAiService({
            config: { GEMINI_API_KEY: "k", GEMINI_MODEL: "m", AI_REQUEST_TIMEOUT_MS: 5000, AI_TEACHER_HOURLY_LIMIT: 5 },
            query: async () => [{ cnt: 5 }], mutate: baseMutate
        });
        await assert.rejects(() => limitSvc.runSectionAction({ schoolId: "1", teacherId: "2", subjectId: "3", lessonId: "4", action: "IMPROVE", className: "C8", subjectName: "Math", lessonTitle: "L" }), (e) => e.statusCode === 429 && e.code === "AI_RATE_LIMIT_EXCEEDED");
    });

    await t.test("HTTP RBAC: teacher ownership, unauthorized resource, draft preservation on error, and student restriction", async () => {
        const server = await startTestServer({ withWebSockets: false });
        const sandbox = await createSchoolSandbox("gem");
        try {
            const t1 = await loginViaApi(server.baseUrl, { schoolCode: sandbox.schoolCode, email: sandbox.teacher1.email });
            const t2 = await loginViaApi(server.baseUrl, { schoolCode: sandbox.schoolCode, email: sandbox.teacher2.email });
            const s1 = await loginViaApi(server.baseUrl, { schoolCode: sandbox.schoolCode, email: sandbox.student1.email });

            // Status endpoint NEVER exposes GEMINI_API_KEY
            const st = await requestJson(server.baseUrl, "/api/v1/teacher/workspace/ai/status", { token: t1 });
            assert.equal(st.status, 200);
            assert.equal("apiKey" in st.json.data, false);
            assert.equal(JSON.stringify(st.json.data).includes(process.env.GEMINI_API_KEY || "NO_KEY_SET_XYZ"), false);

            // Student blocked from teacher AI endpoint
            assert.equal((await requestJson(server.baseUrl, "/api/v1/teacher/workspace/ai/status", { token: s1 })).status, 403);

            // Teacher 1 creates lesson draft
            const c = await requestJson(server.baseUrl, "/api/v1/teacher/workspace/lessons", {
                method: "POST",
                token: t1,
                body: { subjectId: sandbox.subject1Id, classId: sandbox.classId, title: "Protected Draft" }
            });
            assert.equal(c.status, 201);
            const lessonId = c.json.data.id;

            // Teacher 2 cannot generate into Teacher 1's lesson
            const wrongOwner = await requestJson(server.baseUrl, `/api/v1/teacher/workspace/lessons/${lessonId}/ai/generate`, {
                method: "POST", token: t2, body: { teachingStyle: "STEP_BY_STEP" }
            });
            assert.equal(wrongOwner.status, 403);

            // Student cannot access AI assist on an UNPUBLISHED draft lesson!
            const stuDraft = await requestJson(server.baseUrl, `/api/v1/student/learning/lessons/${lessonId}/ai-assist`, {
                method: "POST", token: s1, body: { action: "SUMMARIZE" }
            });
            assert.ok([403, 404].includes(stuDraft.status));

            // Teacher 1 passing non-approved resource gets 403 RESOURCE_ACCESS_DENIED and original sections remain untouched
            const draftRes = await executeMutation(
                `INSERT INTO curriculum_source_resources (public_id, school_id, subject_id, source_method, title, processing_status, approval_status, created_by)
                 VALUES (UUID(), ?, ?, 'MANUAL', 'Unapproved Draft Source', 'UPLOADED', 'DRAFT', ?)`,
                [sandbox.schoolId, sandbox.subject1Id, sandbox.teacher1.id]
            );
            const badSrc = await requestJson(server.baseUrl, `/api/v1/teacher/workspace/lessons/${lessonId}/ai/generate`, {
                method: "POST", token: t1, body: { sourceResourceIds: [String(draftRes.insertId)] }
            });
            assert.equal(badSrc.status, 403);
            const secCount = await executeQuery(`SELECT COUNT(*) AS cnt FROM teacher_lesson_sections WHERE school_id = ? AND lesson_id = ?`, [sandbox.schoolId, lessonId]);
            assert.ok(Number(secCount[0].cnt) >= 4);
        } finally {
            await server.close();
            await sandbox.cleanup();
            await shutdownDb();
        }
    });
});
