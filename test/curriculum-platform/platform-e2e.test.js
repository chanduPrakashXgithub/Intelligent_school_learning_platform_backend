import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import bcrypt from "bcrypt";

import { executeMutation, executeQuery } from "../../src/core/database/query.js";
import { extractSanitizedHtmlSections, isPrivateOrReservedIp, validateSafeExternalUrl } from "../../src/modules/content-ingestion/utils/ssrf-guard.js";
import { extractCsvTables, extractPdfContent } from "../../src/modules/content-ingestion/utils/extractors.js";
import { buildWebVttFromScenes, checkFfmpegAvailable } from "../../src/modules/lesson-studio/video-pipeline.service.js";
import {
    createSchoolSandbox,
    loginViaApi,
    requestJson,
    shutdownDb,
    startTestServer
} from "../modules/_helpers.js";

test("Curriculum Platform, Ingestion, SSRF, AI Studio, Video & Recordings E2E Suite", async (t) => {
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

    await t.test("SSRF guard blocks private/loopback IPs, unsafe schemes, and sanitizes HTML", async () => {
        for (const badIp of ["127.0.0.1", "10.0.0.1", "172.16.5.10", "192.168.1.5", "169.254.169.254", "::1", "fe80::1", "::ffff:127.0.0.1"]) {
            assert.equal(isPrivateOrReservedIp(badIp), true, `Expected private IP blocked: ${badIp}`);
        }
        assert.equal(isPrivateOrReservedIp("93.184.216.34"), false);

        for (const badUrl of ["file:///etc/passwd", "ftp://example.com/file", "http://localhost:5000/health", "http://127.0.0.1:3306", "http://169.254.169.254/latest/meta-data"]) {
            await assert.rejects(() => validateSafeExternalUrl(badUrl), /blocked|HTTP/i);
        }

        const sanitized = extractSanitizedHtmlSections(
            `<html><head><title>Linear Equations</title><script>alert(1)</script><style>.x{}</style></head><body><h1>Core Concept</h1><p>A linear equation has degree one and forms a straight line when plotted.</p><iframe src="https://evil.test"></iframe></body></html>`
        );
        assert.equal(sanitized.pageTitle, "Linear Equations");
        assert.ok(sanitized.sections.length >= 1);
        assert.ok(!JSON.stringify(sanitized).includes("alert(1)"));
        assert.ok(!JSON.stringify(sanitized).includes("iframe"));
    });

    await t.test("CSV parser & PDF extractor handle real content and honest OCR flagging", () => {
        const csvBuf = Buffer.from("Topic,Marks,Difficulty\nLinear Equations,10,Medium\nQuadratics,15,Hard\n", "utf8");
        const csv = extractCsvTables(csvBuf, "Blueprint");
        assert.equal(csv.chunks.length, 1);
        assert.deepEqual(csv.chunks[0].structuredJson.headers, ["Topic", "Marks", "Difficulty"]);
        assert.equal(csv.chunks[0].structuredJson.totalRows, 2);

        const scannedPdf = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Page >>\nendobj\n%%EOF", "latin1");
        const pdfRes = extractPdfContent(scannedPdf);
        assert.equal(pdfRes.requiresOcr, true);
        assert.ok(pdfRes.warnings[0].includes("OCR_PROVIDER_NOT_CONFIGURED"));

        const vtt = buildWebVttFromScenes([{ title: "Intro", narration: "Welcome students", durationSeconds: 8 }]);
        assert.ok(vtt.startsWith("WEBVTT"));
        assert.ok(vtt.includes("00:00:00.000 --> 00:00:08.000"));
    });

    server = await startTestServer();
    sandbox = await createSchoolSandbox("curr-plat");

    const uniq = crypto.randomUUID().slice(0, 6);
    const caHash = await bcrypt.hash("TestPassword@123", 4);
    const caRes = await executeMutation(
        `INSERT INTO users (school_id, name, email, password_hash, role, is_active) VALUES (?, 'Platform CA', ?, ?, 'CONTENT_ADMIN', 1)`,
        [String(sandbox.schoolId), `plat-ca-${uniq}@school.test`, caHash]
    );
    await executeMutation(
        `INSERT INTO course_admin_profiles (school_id, user_id, job_title, is_school_wide, version) VALUES (?, ?, 'Lead CA', 1, 1)`,
        [String(sandbox.schoolId), String(caRes.insertId)]
    );

    const caToken = await loginViaApi(server.baseUrl, { schoolCode: sandbox.schoolCode, email: `plat-ca-${uniq}@school.test` });
    const t1Token = await loginViaApi(server.baseUrl, { schoolCode: sandbox.schoolCode, email: sandbox.teacher1.email });
    const t2Token = await loginViaApi(server.baseUrl, { schoolCode: sandbox.schoolCode, email: sandbox.teacher2.email });
    const s1Token = await loginViaApi(server.baseUrl, { schoolCode: sandbox.schoolCode, email: sandbox.student1.email });
    const s3Token = await loginViaApi(server.baseUrl, { schoolCode: sandbox.schoolCode, email: sandbox.student3.email });

    await t.test("academic structure, class-subject mapping, curriculum versioning & bulk teacher assignment", async () => {
        const mapRes = await requestJson(server.baseUrl, "/api/v1/course-admin/academic/class-subject-mappings", {
            method: "POST",
            token: caToken,
            body: { academicYearId: String(sandbox.academicYearId), classId: String(sandbox.classId), subjectId: String(sandbox.subject1Id) }
        });
        assert.equal(mapRes.status, 201, mapRes.text);

        const dupMap = await requestJson(server.baseUrl, "/api/v1/course-admin/academic/class-subject-mappings", {
            method: "POST",
            token: caToken,
            body: { academicYearId: String(sandbox.academicYearId), classId: String(sandbox.classId), subjectId: String(sandbox.subject1Id) }
        });
        assert.equal(dupMap.status, 409);

        const pubV1 = await requestJson(server.baseUrl, "/api/v1/course-admin/curriculum/versions/publish", {
            method: "POST",
            token: caToken,
            body: { academicYearId: String(sandbox.academicYearId), classId: String(sandbox.classId), subjectId: String(sandbox.subject1Id), summary: "Initial approved syllabus" }
        });
        assert.equal(pubV1.status, 201);
        assert.equal(pubV1.json.data.versionNumber, 1);

        const bulkAssign = await requestJson(server.baseUrl, "/api/v1/course-admin/teacher-assignments/bulk", {
            method: "POST",
            token: caToken,
            body: { teacherId: String(sandbox.teacher1.id), courseId: String(sandbox.subject1Id), sectionIds: [String(sandbox.section1Id), String(sandbox.section2Id)] }
        });
        assert.equal(bulkAssign.status, 201, bulkAssign.text);
        assert.equal(bulkAssign.json.data.created.length + bulkAssign.json.data.skipped.length, 2);

        const overview = await requestJson(server.baseUrl, "/api/v1/course-admin/platform-overview", { token: caToken });
        assert.equal(overview.status, 200);
        assert.ok(overview.json.data.academicYears >= 1);
    });

    let manualResourceId = null;

    await t.test("content ingestion (manual, CSV upload, SSRF URL block), approval & publishing", async () => {
        // SSRF blocked via HTTP API
        const ssrfRes = await requestJson(server.baseUrl, "/api/v1/course-admin/content-ingestion/url/preview", {
            method: "POST",
            token: caToken,
            body: { url: "http://127.0.0.1:5000/health" }
        });
        assert.equal(ssrfRes.status, 403);

        // Manual content creation
        const manual = await requestJson(server.baseUrl, "/api/v1/course-admin/content-ingestion/manual", {
            method: "POST",
            token: caToken,
            body: {
                subjectId: String(sandbox.subject1Id),
                classId: String(sandbox.classId),
                chapterId: String(sandbox.curriculum.chapterId),
                topicId: String(sandbox.curriculum.topicId),
                title: "Linear Equations Approved Notes",
                contentText: "A linear equation in one variable has the form ax + b = c where a is nonzero. To solve for x, isolate the variable by performing inverse operations on both sides equally."
            }
        });
        assert.equal(manual.status, 201, manual.text);
        manualResourceId = manual.json.data.id;
        assert.ok(manual.json.data.chunks.length >= 1);

        // Approve & publish manual resource
        const pub = await requestJson(server.baseUrl, `/api/v1/course-admin/content-library/${manualResourceId}/publish`, {
            method: "POST",
            token: caToken,
            body: {}
        });
        assert.equal(pub.status, 200);
        assert.equal(pub.json.data.approvalStatus, "PUBLISHED");

        // Real CSV binary upload + inline extraction
        const csvPayload = Buffer.from("Concept,Example,Answer\nOne-step,x + 5 = 12,x = 7\nTwo-step,2x - 3 = 9,x = 6\n", "utf8");
        const upRes = await fetch(`${server.baseUrl}/api/v1/course-admin/content-ingestion/upload?inline=true`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${caToken}`,
                "Content-Type": "text/csv",
                "x-subject-id": String(sandbox.subject1Id),
                "x-class-id": String(sandbox.classId),
                "x-filename": encodeURIComponent("practice-table.csv"),
                "x-resource-title": "Linear Equations Practice CSV"
            },
            body: csvPayload
        });
        const upJson = await upRes.json();
        assert.equal(upRes.status, 201, JSON.stringify(upJson));
        assert.equal(upJson.data.resource.processingStatus, "EXTRACTION_COMPLETED");
        assert.ok(upJson.data.resource.downloadUrl);

        // Signed URL download works without JWT
        const dlRes = await fetch(`${server.baseUrl}${upJson.data.resource.downloadUrl}`);
        assert.equal(dlRes.status, 200);
        const dlText = await dlRes.text();
        assert.ok(dlText.includes("One-step"));
    });

    await t.test("teacher curriculum explorer, source-grounded AI generation, scope checks & video pipeline", async () => {
        const exp = await requestJson(server.baseUrl, "/api/v1/teacher/lesson-studio/curriculum-explorer", { token: t1Token });
        assert.equal(exp.status, 200, exp.text);
        assert.ok(exp.json.data.approvedResources.some((r) => r.id === manualResourceId));

        // Teacher 2 is NOT assigned to subject1 -> 403
        const denied = await requestJson(server.baseUrl, "/api/v1/teacher/lesson-studio/generate", {
            method: "POST",
            token: t2Token,
            body: { subjectId: String(sandbox.subject1Id), mode: "COMPLETE_LESSON", teachingStyle: "STEP_BY_STEP" }
        });
        assert.equal(denied.status, 403);

        // Teacher 1 generates grounded lesson with exact provenance
        const gen = await requestJson(server.baseUrl, "/api/v1/teacher/lesson-studio/generate", {
            method: "POST",
            token: t1Token,
            body: {
                subjectId: String(sandbox.subject1Id),
                topicId: String(sandbox.curriculum.topicId),
                mode: "COMPLETE_LESSON",
                teachingStyle: "STEP_BY_STEP",
                customInstructions: "Use clear steps for beginners"
            }
        });
        assert.equal(gen.status, 201, gen.text);
        assert.equal(gen.json.data.insufficientSource, false);
        assert.ok(gen.json.data.provenance.length >= 1);
        assert.ok(gen.json.data.output.sections.some((s) => s.origin === "SOURCE_DERIVED"));

        // Subject2 has NO approved sources -> honestly flags insufficientSource
        const emptyGen = await requestJson(server.baseUrl, "/api/v1/teacher/lesson-studio/generate", {
            method: "POST",
            token: t2Token,
            body: { subjectId: String(sandbox.subject2Id), mode: "TOPIC_EXPLANATION", teachingStyle: "SIMPLE_EXPLANATION" }
        });
        assert.equal(emptyGen.status, 201, emptyGen.text);
        assert.equal(emptyGen.json.data.insufficientSource, true);

        // Video storyboard + WebVTT + real ffmpeg MP4 render (if installed)
        const vidJob = await requestJson(server.baseUrl, "/api/v1/teacher/lesson-studio/videos", {
            method: "POST",
            token: t1Token,
            body: {
                subjectId: String(sandbox.subject1Id),
                title: "Solving Linear Equations Explainer",
                visualTheme: "NAVY_CREAM",
                scenes: [{ title: "Step 1", narration: "Isolate x on one side", durationSeconds: 4 }]
            }
        });
        assert.equal(vidJob.status, 201, vidJob.text);
        assert.ok(vidJob.json.data.subtitlesVtt.includes("WEBVTT"));

        const ffmpegOk = await checkFfmpegAvailable();
        if (ffmpegOk) {
            const rendered = await requestJson(server.baseUrl, `/api/v1/teacher/lesson-studio/videos/${vidJob.json.data.id}/render`, {
                method: "POST",
                token: t1Token,
                body: {}
            });
            assert.equal(rendered.status, 200, rendered.text);
            assert.equal(rendered.json.data.status, "COMPLETED");
            assert.ok(rendered.json.data.videoUrl);
            const mp4 = await fetch(`${server.baseUrl}${rendered.json.data.videoUrl}`);
            assert.equal(mp4.status, 200);
            const buf = Buffer.from(await mp4.arrayBuffer());
            assert.ok(buf.length > 500, "Rendered MP4 should be non-empty");
        }
    });

    await t.test("live classroom recording consent enforcement & student section isolation", async () => {
        const sessRes = await requestJson(server.baseUrl, "/api/v1/teacher/live-classroom/sessions", {
            method: "POST",
            token: t1Token,
            body: { sectionId: String(sandbox.section1Id), subjectId: String(sandbox.subject1Id), sessionTitle: "Linear Equations Live" }
        });
        assert.equal(sessRes.status, 201, sessRes.text);
        const sessionId = sessRes.json.data.session?.sessionId ?? sessRes.json.data.sessionId;

        // Without consent -> 403
        const noConsent = await requestJson(server.baseUrl, `/api/v1/teacher/lesson-studio/live-classroom/sessions/${sessionId}/recordings`, {
            method: "POST",
            token: t1Token,
            body: { title: "Class Recording", externalUrl: "https://example.org/rec1.mp4", consentConfirmed: false, visibility: "SECTION_STUDENTS" }
        });
        assert.equal(noConsent.status, 403);

        // With consent -> 201
        const okRec = await requestJson(server.baseUrl, `/api/v1/teacher/lesson-studio/live-classroom/sessions/${sessionId}/recordings`, {
            method: "POST",
            token: t1Token,
            body: { title: "Linear Equations Live Replay", externalUrl: "https://example.org/rec1.mp4", durationSeconds: 1800, consentConfirmed: true, visibility: "SECTION_STUDENTS" }
        });
        assert.equal(okRec.status, 201, okRec.text);

        // Student 1 (in section 1) sees recording
        const s1Recs = await requestJson(server.baseUrl, "/api/v1/student/live-classroom/recordings", { token: s1Token });
        assert.equal(s1Recs.status, 200);
        assert.ok(s1Recs.json.data.items.some((r) => r.title === "Linear Equations Live Replay"));

        // Student 3 (in section 2) does NOT see section 1's recording!
        const s3Recs = await requestJson(server.baseUrl, "/api/v1/student/live-classroom/recordings", { token: s3Token });
        assert.equal(s3Recs.status, 200);
        assert.equal(s3Recs.json.data.items.some((r) => r.title === "Linear Equations Live Replay"), false);

        // Attendance endpoint works for owning teacher
        const att = await requestJson(server.baseUrl, `/api/v1/teacher/lesson-studio/live-classroom/sessions/${sessionId}/attendance`, { token: t1Token });
        assert.equal(att.status, 200);
    });
});
