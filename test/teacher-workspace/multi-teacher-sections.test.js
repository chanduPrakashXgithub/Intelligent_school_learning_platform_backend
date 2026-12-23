import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import bcrypt from "bcrypt";

import { executeMutation, executeQuery } from "../../src/core/database/query.js";
import {
    createSchoolSandbox,
    loginViaApi,
    requestJson,
    shutdownDb,
    startTestServer
} from "../modules/_helpers.js";

test("Multi-Teacher, Multi-Section Shared Curriculum & Isolated Lesson Delivery E2E Suite", async (t) => {
    let server = null;
    let sandbox = null;

    t.after(async () => {
        try { if (server) await server.close(); }
        finally {
            try { if (sandbox) await sandbox.cleanup(); }
            finally { await shutdownDb(); }
        }
    });

    server = await startTestServer();
    sandbox = await createSchoolSandbox("mt-ms");
    const sid = String(sandbox.schoolId);
    const uniq = crypto.randomUUID().slice(0, 6);

    // Create Course Admin + Class 8 Math + Sections A..E + Student A & Student D
    const hash = await bcrypt.hash("TestPassword@123", 4);
    const mkUser = async (name, email, role) => {
        const res = await executeMutation(
            `INSERT INTO users (school_id, name, email, password_hash, role, is_active) VALUES (?, ?, ?, ?, ?, 1)`,
            [sid, name, email, hash, role]
        );
        return { id: String(res.insertId), email };
    };

    const ca = await mkUser("Course Admin", `ca-${uniq}@school.test`, "CONTENT_ADMIN");
    await executeMutation(`INSERT INTO course_admin_profiles (school_id, user_id, is_school_wide, version) VALUES (?, ?, 1, 1)`, [sid, ca.id]);

    const t1 = await mkUser("Teacher One", `t1-${uniq}@school.test`, "TEACHER");
    const t2 = await mkUser("Teacher Two", `t2-${uniq}@school.test`, "TEACHER");
    const stuA = await mkUser("Student SecA", `stua-${uniq}@school.test`, "STUDENT");
    const stuD = await mkUser("Student SecD", `stud-${uniq}@school.test`, "STUDENT");

    const caToken = await loginViaApi(server.baseUrl, { schoolCode: sandbox.schoolCode, email: ca.email });
    const t1Token = await loginViaApi(server.baseUrl, { schoolCode: sandbox.schoolCode, email: t1.email });
    const t2Token = await loginViaApi(server.baseUrl, { schoolCode: sandbox.schoolCode, email: t2.email });
    const stuAToken = await loginViaApi(server.baseUrl, { schoolCode: sandbox.schoolCode, email: stuA.email });
    const stuDToken = await loginViaApi(server.baseUrl, { schoolCode: sandbox.schoolCode, email: stuD.email });

    // Course Admin creates Class 10 & Mathematics & Sections A, B, C, D, E (avoids collision with sandbox default Class 8)
    const c8 = await requestJson(server.baseUrl, "/api/v1/course-admin/academic/classes", {
        method: "POST", token: caToken, body: { name: "Class 10", displayOrder: 10 }
    });
    assert.equal(c8.status, 201, c8.text);
    const class8Id = c8.json.data.id;

    const math = await requestJson(server.baseUrl, "/api/v1/course-admin/courses", {
        method: "POST", token: caToken,
        body: { name: "Mathematics", code: `M8-${uniq}`, category: "STEM", status: "PUBLISHED", visibility: "SCHOOL" }
    });
    assert.equal(math.status, 201, math.text);
    const mathId = math.json.data.id;

    const sections = {};
    for (const name of ["A", "B", "C", "D", "E"]) {
        const s = await requestJson(server.baseUrl, "/api/v1/course-admin/academic/sections", {
            method: "POST", token: caToken,
            body: { classId: class8Id, academicYearId: String(sandbox.academicYearId), name }
        });
        assert.equal(s.status, 201, s.text);
        sections[name] = s.json.data.id;
    }

    // Enroll Student SecA in Section A, Student SecD in Section D
    await executeMutation(`INSERT INTO student_profiles (school_id, user_id, admission_number) VALUES (?, ?, ?)`, [sid, stuA.id, `ADMA-${uniq}`]);
    await executeMutation(`INSERT INTO student_profiles (school_id, user_id, admission_number) VALUES (?, ?, ?)`, [sid, stuD.id, `ADMD-${uniq}`]);
    await requestJson(server.baseUrl, "/api/v1/course-admin/enrollments", { method: "POST", token: caToken, body: { studentId: stuA.id, sectionId: sections.A, rollNumber: "1" } });
    await requestJson(server.baseUrl, "/api/v1/course-admin/enrollments", { method: "POST", token: caToken, body: { studentId: stuD.id, sectionId: sections.D, rollNumber: "1" } });

    // Assign Teacher 1 -> A, B, C; Teacher 2 -> D, E
    const a1 = await requestJson(server.baseUrl, "/api/v1/course-admin/teacher-assignments/bulk", {
        method: "POST", token: caToken, body: { teacherId: t1.id, courseId: mathId, sectionIds: [sections.A, sections.B, sections.C] }
    });
    const a2 = await requestJson(server.baseUrl, "/api/v1/course-admin/teacher-assignments/bulk", {
        method: "POST", token: caToken, body: { teacherId: t2.id, courseId: mathId, sectionIds: [sections.D, sections.E] }
    });
    assert.equal(a1.json.data.created.length, 3);
    assert.equal(a2.json.data.created.length, 2);

    // Create Unit -> Chapter -> Topic
    const unit = await requestJson(server.baseUrl, `/api/v1/course-admin/courses/${mathId}/units`, { method: "POST", token: caToken, body: { classId: class8Id, title: "Unit 1: Algebra" } });
    const ch = await requestJson(server.baseUrl, `/api/v1/course-admin/units/${unit.json.data.id}/chapters`, { method: "POST", token: caToken, body: { title: "Chapter 1: Linear Equations" } });
    const tp = await requestJson(server.baseUrl, `/api/v1/course-admin/chapters/${ch.json.data.id}/topics`, { method: "POST", token: caToken, body: { title: "Solving ax + b = c" } });
    const topicId = tp.json.data.id;

    // Upload & publish ONE approved resource, leave ONE unapproved/draft
    const approvedRes = await requestJson(server.baseUrl, "/api/v1/course-admin/content-ingestion/manual", {
        method: "POST", token: caToken,
        body: { subjectId: mathId, classId: class8Id, chapterId: ch.json.data.id, topicId, title: "Official Linear Equations Guide", contentText: "Linear equations have degree 1. Example: 2x + 4 = 10 implies x = 3." }
    });
    const approvedResId = approvedRes.json.data.id;
    await requestJson(server.baseUrl, `/api/v1/course-admin/content-library/${approvedResId}/publish`, { method: "POST", token: caToken, body: {} });

    const draftRes = await requestJson(server.baseUrl, "/api/v1/course-admin/content-ingestion/manual", {
        method: "POST", token: caToken,
        body: { subjectId: mathId, classId: class8Id, chapterId: ch.json.data.id, topicId, title: "UNPUBLISHED Secret Draft", contentText: "Must NOT be visible to teachers until Course Admin approves and publishes." }
    });
    const draftResId = draftRes.json.data.id;

    let t1LessonId = null;
    let t2LessonId = null;

    await t.test("both teachers see ONLY approved source, keep private notes isolated, and see correct sections", async () => {
        const mc1 = await requestJson(server.baseUrl, "/api/v1/teacher/workspace/my-courses", { token: t1Token });
        assert.equal(mc1.status, 200);
        assert.equal(mc1.json.data.courses[0].sections.map((s) => s.sectionName).sort().join(","), "A,B,C");

        const tr1 = await requestJson(server.baseUrl, `/api/v1/teacher/workspace/teaching-resources?subjectId=${mathId}`, { token: t1Token });
        assert.equal(tr1.status, 200);
        assert.ok(tr1.json.data.resources.some((r) => r.id === approvedResId));
        assert.equal(tr1.json.data.resources.some((r) => r.id === draftResId), false, "Unpublished resource must NOT appear");

        // Teacher 1 saves private note
        await requestJson(server.baseUrl, `/api/v1/teacher/workspace/teaching-resources/${approvedResId}/note`, {
            method: "PUT", token: t1Token, body: { noteText: "Teacher 1 private pacing note" }
        });

        const p1 = await requestJson(server.baseUrl, `/api/v1/teacher/workspace/teaching-resources/${approvedResId}/preview`, { token: t1Token });
        assert.equal(p1.json.data.resource.privateNote, "Teacher 1 private pacing note");
        assert.ok(p1.json.data.chunks.length >= 1);

        // Teacher 2 sees same approved source, NOT Teacher 1's private note
        const p2 = await requestJson(server.baseUrl, `/api/v1/teacher/workspace/teaching-resources/${approvedResId}/preview`, { token: t2Token });
        assert.equal(p2.status, 200);
        assert.equal(p2.json.data.resource.privateNote, "");
    });

    await t.test("teachers own independent lessons, cannot cross-access drafts, and publish ONLY to assigned sections", async () => {
        // Teacher 1 creates lesson & autosaves
        const l1 = await requestJson(server.baseUrl, "/api/v1/teacher/workspace/lessons", {
            method: "POST", token: t1Token,
            body: { subjectId: mathId, classId: class8Id, topicId, title: "T1 Step-by-Step Linear Equations", teachingStyle: "STEP_BY_STEP", sourceResourceIds: [approvedResId] }
        });
        assert.equal(l1.status, 201, l1.text);
        t1LessonId = l1.json.data.id;

        const save1 = await requestJson(server.baseUrl, `/api/v1/teacher/workspace/lessons/${t1LessonId}/autosave`, {
            method: "PUT", token: t1Token,
            body: {
                title: "T1 Step-by-Step Linear Equations",
                sections: [{ sectionType: "EXPLANATION", title: "Step Method", contentText: "Teacher 1 unique explanation for A, B, C.", origin: "TEACHER_AUTHORED" }]
            }
        });
        assert.equal(save1.status, 200);
        assert.equal(save1.json.data.autosaveRevision, 2);

        // Teacher 1 CANNOT publish to Teacher 2's Section D
        const denyPub = await requestJson(server.baseUrl, `/api/v1/teacher/workspace/lessons/${t1LessonId}/publish-sections`, {
            method: "POST", token: t1Token, body: { sectionIds: [sections.A, sections.D] }
        });
        assert.equal(denyPub.status, 403);
        assert.equal(denyPub.json.error.code, "SECTION_PUBLISH_DENIED");

        // Teacher 1 publishes to A, B, C
        const pub1 = await requestJson(server.baseUrl, `/api/v1/teacher/workspace/lessons/${t1LessonId}/publish-sections`, {
            method: "POST", token: t1Token, body: { sectionIds: [sections.A, sections.B, sections.C] }
        });
        assert.equal(pub1.status, 200, pub1.text);

        // Teacher 2 CANNOT open Teacher 1's private lesson
        const crossLesson = await requestJson(server.baseUrl, `/api/v1/teacher/workspace/lessons/${t1LessonId}`, { token: t2Token });
        assert.equal(crossLesson.status, 403);

        // Teacher 2 creates & publishes their own lesson to D, E
        const l2 = await requestJson(server.baseUrl, "/api/v1/teacher/workspace/lessons", {
            method: "POST", token: t2Token,
            body: { subjectId: mathId, classId: class8Id, topicId, title: "T2 Story-Based Linear Equations", teachingStyle: "STORY_BASED", sourceResourceIds: [approvedResId] }
        });
        t2LessonId = l2.json.data.id;
        await requestJson(server.baseUrl, `/api/v1/teacher/workspace/lessons/${t2LessonId}/autosave`, {
            method: "PUT", token: t2Token,
            body: { sections: [{ sectionType: "EXPLANATION", title: "Story Hook", contentText: "Teacher 2 unique story for D, E.", origin: "TEACHER_AUTHORED" }] }
        });
        const pub2 = await requestJson(server.baseUrl, `/api/v1/teacher/workspace/lessons/${t2LessonId}/publish-sections`, {
            method: "POST", token: t2Token, body: { sectionIds: [sections.D, sections.E] }
        });
        assert.equal(pub2.status, 200, pub2.text);
    });

    await t.test("students receive strictly their own section teacher's published lesson", async () => {
        const sAList = await requestJson(server.baseUrl, "/api/v1/student/learning/lessons", { token: stuAToken });
        assert.equal(sAList.status, 200, sAList.text);
        const sATitles = (sAList.json.data.lessons ?? sAList.json.data.items ?? []).map((l) => l.title);
        assert.ok(sATitles.includes("T1 Step-by-Step Linear Equations"), `Section A should see T1 lesson, got: ${JSON.stringify(sATitles)}`);
        assert.equal(sATitles.includes("T2 Story-Based Linear Equations"), false, "Section A must NOT see T2 lesson");

        // Direct ID probe from Section A to Teacher 2's lesson -> 403
        const sADirect = await requestJson(server.baseUrl, `/api/v1/student/learning/lessons/${t2LessonId}`, { token: stuAToken });
        assert.equal(sADirect.status, 403);
        assert.equal(sADirect.json.error.code, "LESSON_SECTION_ACCESS_DENIED");

        const sDList = await requestJson(server.baseUrl, "/api/v1/student/learning/lessons", { token: stuDToken });
        const sDTitles = (sDList.json.data.lessons ?? sDList.json.data.items ?? []).map((l) => l.title);
        assert.ok(sDTitles.includes("T2 Story-Based Linear Equations"), `Section D should see T2 lesson, got: ${JSON.stringify(sDTitles)}`);
        assert.equal(sDTitles.includes("T1 Step-by-Step Linear Equations"), false, "Section D must NOT see T1 lesson");

        // Direct ID probe from Section D to Teacher 1's lesson -> 403
        const sDDirect = await requestJson(server.baseUrl, `/api/v1/student/learning/lessons/${t1LessonId}`, { token: stuDToken });
        assert.equal(sDDirect.status, 403);
    });

    await t.test("source replacement flags BOTH teachers' lessons for review and sends notifications", async () => {
        const v2Buf = Buffer.from("Updated linear equations syllabus v2 with extra word problems.", "utf8");
        const upRes = await fetch(`${server.baseUrl}/api/v1/course-admin/content-ingestion/upload?inline=true`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${caToken}`,
                "Content-Type": "text/plain",
                "x-subject-id": mathId,
                "x-replace-resource-id": approvedResId,
                "x-filename": encodeURIComponent("linear-v2.txt"),
                "x-resource-title": "Official Linear Equations Guide"
            },
            body: v2Buf
        });
        assert.equal(upRes.status, 201);

        const d1 = await requestJson(server.baseUrl, `/api/v1/teacher/workspace/lessons/${t1LessonId}`, { token: t1Token });
        assert.equal(d1.json.data.sources[0].needsReview, true);

        const notifRows = await executeQuery(
            `SELECT COUNT(*) AS cnt FROM notifications WHERE school_id = ? AND event_type = 'SOURCE_MATERIAL_UPDATED'`,
            [sid]
        );
        assert.ok(Number(notifRows[0].cnt) >= 2, "Both teachers should receive SOURCE_MATERIAL_UPDATED notifications");
    });
});
