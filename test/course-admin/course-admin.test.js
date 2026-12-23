import assert from "node:assert/strict";
import crypto from "node:crypto";
import net from "node:net";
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

async function createCourseAdminUser(schoolId, email, { isSchoolWide = true, password = "TestPassword@123" } = {}) {
    const hash = await bcrypt.hash(password, 4);
    const res = await executeMutation(
        `INSERT INTO users (school_id, name, email, password_hash, role, is_active)
         VALUES (?, 'Test Course Admin', ?, ?, 'CONTENT_ADMIN', 1)`,
        [String(schoolId), email, hash]
    );
    const userId = String(res.insertId);
    await executeMutation(
        `INSERT INTO course_admin_profiles (school_id, user_id, job_title, department, is_school_wide, version)
         VALUES (?, ?, 'Curriculum Lead', 'Academics', ?, 1)`,
        [String(schoolId), userId, isSchoolWide ? 1 : 0]
    );
    return { id: userId, email, password };
}

test("Course Admin (CONTENT_ADMIN) Module Integration, Scope & Security Suite", async (t) => {
    let server = null;
    let sandboxA = null;
    let sandboxB = null;
    let schoolWideAdmin = null;
    let scopedAdmin = null;
    let schoolBAdmin = null;

    t.after(async () => {
        try {
            if (server) await server.close();
        } finally {
            try {
                if (sandboxA) await sandboxA.cleanup();
                if (sandboxB) await sandboxB.cleanup();
            } finally {
                await shutdownDb();
            }
        }
    });

    server = await startTestServer({ withWebSockets: true });
    sandboxA = await createSchoolSandbox("ca-a");
    sandboxB = await createSchoolSandbox("ca-b");

    const uniq = crypto.randomUUID().slice(0, 6);
    schoolWideAdmin = await createCourseAdminUser(sandboxA.schoolId, `ca-wide-${uniq}@school.test`, { isSchoolWide: true });
    scopedAdmin = await createCourseAdminUser(sandboxA.schoolId, `ca-scoped-${uniq}@school.test`, { isSchoolWide: false });
    schoolBAdmin = await createCourseAdminUser(sandboxB.schoolId, `ca-b-${uniq}@school.test`, { isSchoolWide: true });

    const adminToken = await loginViaApi(server.baseUrl, { schoolCode: sandboxA.schoolCode, email: schoolWideAdmin.email });
    const scopedToken = await loginViaApi(server.baseUrl, { schoolCode: sandboxA.schoolCode, email: scopedAdmin.email });
    const schoolBToken = await loginViaApi(server.baseUrl, { schoolCode: sandboxB.schoolCode, email: schoolBAdmin.email });
    const teacherToken = await loginViaApi(server.baseUrl, { schoolCode: sandboxA.schoolCode, email: sandboxA.teacher1.email });
    const studentToken = await loginViaApi(server.baseUrl, { schoolCode: sandboxA.schoolCode, email: sandboxA.student1.email });

    await t.test("enforces strict RBAC and tenant override rejection", async () => {
        // Teacher and Student cannot access Course Admin routes
        const tRes = await requestJson(server.baseUrl, "/api/v1/course-admin/dashboard", { token: teacherToken });
        assert.equal(tRes.status, 403);
        const sRes = await requestJson(server.baseUrl, "/api/v1/course-admin/courses", { token: studentToken });
        assert.equal(sRes.status, 403);

        // Course Admin cannot access Teacher or Student portal routes
        const caTeacher = await requestJson(server.baseUrl, "/api/v1/teacher/dashboard", { token: adminToken });
        assert.equal(caTeacher.status, 403);
        const caStudent = await requestJson(server.baseUrl, "/api/v1/student/dashboard", { token: adminToken });
        assert.equal(caStudent.status, 403);

        // Client schoolId override rejected
        const overrideRes = await requestJson(server.baseUrl, `/api/v1/course-admin/courses?schoolId=${sandboxB.schoolId}`, { token: adminToken });
        assert.equal(overrideRes.status, 403);
        assert.equal(overrideRes.json?.error?.code, "CLIENT_TENANT_OVERRIDE");
    });

    let courseAId = null;
    let courseBId = null;
    let unitId = null;
    let chapterId = null;
    let topicId = null;
    let lessonId = null;
    let teacherAssignmentId = null;

    await t.test("course CRUD, duplicate code prevention, publish/unpublish lifecycle", async () => {
        const createA = await requestJson(server.baseUrl, "/api/v1/course-admin/courses", {
            method: "POST",
            token: adminToken,
            body: { name: "Robotics Foundations", code: `ROB-${uniq}`, category: "STEM", description: "Intro robotics", status: "DRAFT", visibility: "SCHOOL" }
        });
        assert.equal(createA.status, 201, createA.text);
        courseAId = createA.json.data.id;
        assert.equal(createA.json.data.status, "DRAFT");

        // Duplicate code rejected with 409
        const dup = await requestJson(server.baseUrl, "/api/v1/course-admin/courses", {
            method: "POST",
            token: adminToken,
            body: { name: "Robotics Dup", code: `ROB-${uniq}`, status: "DRAFT", visibility: "SCHOOL" }
        });
        assert.equal(dup.status, 409);

        // Create second course for scope tests
        const createB = await requestJson(server.baseUrl, "/api/v1/course-admin/courses", {
            method: "POST",
            token: adminToken,
            body: { name: "Music Theory", code: `MUS-${uniq}`, category: "Arts", status: "PUBLISHED", visibility: "SCHOOL" }
        });
        assert.equal(createB.status, 201);
        courseBId = createB.json.data.id;

        // Publish Course A
        const pub = await requestJson(server.baseUrl, `/api/v1/course-admin/courses/${courseAId}/publish`, { method: "POST", token: adminToken, body: {} });
        assert.equal(pub.status, 200);
        assert.equal(pub.json.data.status, "PUBLISHED");

        // Cross-tenant Course Admin from School B gets 404
        const cross = await requestJson(server.baseUrl, `/api/v1/course-admin/courses/${courseAId}`, { token: schoolBToken });
        assert.equal(cross.status, 404);
    });

    await t.test("scoped Course Admin can manage only explicitly assigned courses", async () => {
        // Grant scopedAdmin access ONLY to courseAId
        await executeMutation(
            `INSERT INTO course_admin_course_scopes (school_id, user_id, subject_id, can_publish, can_assign_teachers, can_manage_enrollments, is_active)
             VALUES (?, ?, ?, 1, 1, 1, 1)`,
            [String(sandboxA.schoolId), scopedAdmin.id, courseAId]
        );

        const ok = await requestJson(server.baseUrl, `/api/v1/course-admin/courses/${courseAId}`, { token: scopedToken });
        assert.equal(ok.status, 200);

        const denied = await requestJson(server.baseUrl, `/api/v1/course-admin/courses/${courseBId}`, { token: scopedToken });
        assert.equal(denied.status, 403);
        assert.equal(denied.json?.error?.code, "COURSE_SCOPE_DENIED");

        const createDenied = await requestJson(server.baseUrl, "/api/v1/course-admin/courses", {
            method: "POST",
            token: scopedToken,
            body: { name: "Unauthorized Course", code: `UN-${uniq}`, status: "DRAFT", visibility: "SCHOOL" }
        });
        assert.equal(createDenied.status, 403);
        assert.equal(createDenied.json?.error?.code, "COURSE_CREATE_DENIED");
    });

    await t.test("curriculum hierarchy CRUD and safe delete dependency checks", async () => {
        const uRes = await requestJson(server.baseUrl, `/api/v1/course-admin/courses/${courseAId}/units`, {
            method: "POST",
            token: adminToken,
            body: { classId: String(sandboxA.classId), title: "Unit 1: Sensors", code: "U1", displayOrder: 1 }
        });
        assert.equal(uRes.status, 201, uRes.text);
        unitId = uRes.json.data.id;

        const chRes = await requestJson(server.baseUrl, `/api/v1/course-admin/units/${unitId}/chapters`, {
            method: "POST",
            token: adminToken,
            body: { title: "Chapter 1: Proximity", displayOrder: 1 }
        });
        assert.equal(chRes.status, 201, chRes.text);
        chapterId = chRes.json.data.id;

        const tpRes = await requestJson(server.baseUrl, `/api/v1/course-admin/chapters/${chapterId}/topics`, {
            method: "POST",
            token: adminToken,
            body: { title: "Ultrasonic Sensors", estimatedMinutes: 40, displayOrder: 1 }
        });
        assert.equal(tpRes.status, 201, tpRes.text);
        topicId = tpRes.json.data.id;

        const objRes = await requestJson(server.baseUrl, `/api/v1/course-admin/topics/${topicId}/objectives`, {
            method: "POST",
            token: adminToken,
            body: { code: "LO-1", objectiveText: "Explain ultrasonic echo timing", bloomLevel: "UNDERSTAND" }
        });
        assert.equal(objRes.status, 201, objRes.text);

        // Cannot delete unit while it has chapters
        const delFail = await requestJson(server.baseUrl, `/api/v1/course-admin/units/${unitId}`, { method: "DELETE", token: adminToken });
        assert.equal(delFail.status, 409);

        const tree = await requestJson(server.baseUrl, `/api/v1/course-admin/courses/${courseAId}/curriculum`, { token: adminToken });
        assert.equal(tree.status, 200);
        assert.equal(tree.json.data.units[0].chapters[0].topics[0].objectives.length, 1);
    });

    await t.test("lesson creation, stage/block authoring, publish and teacher assignment workflows", async () => {
        const lRes = await requestJson(server.baseUrl, "/api/v1/course-admin/lessons", {
            method: "POST",
            token: adminToken,
            body: { courseId: courseAId, classId: String(sandboxA.classId), primaryTopicId: topicId, title: "Intro to Ultrasonic Sensing", durationMinutes: 45 }
        });
        assert.equal(lRes.status, 201, lRes.text);
        lessonId = lRes.json.data.id;
        const firstStageId = lRes.json.data.stages[0].id;

        const bRes = await requestJson(server.baseUrl, `/api/v1/course-admin/lessons/${lessonId}/stages/${firstStageId}/blocks`, {
            method: "POST",
            token: adminToken,
            body: { blockType: "TEXT", title: "How sound reflects", bodyText: "Ultrasound waves bounce off obstacles." }
        });
        assert.equal(bRes.status, 201, bRes.text);
        assert.equal(bRes.json.data.stages[0].blocks.length, 1);

        const pubRes = await requestJson(server.baseUrl, `/api/v1/course-admin/lessons/${lessonId}/publish`, { method: "POST", token: adminToken, body: {} });
        assert.equal(pubRes.status, 200);
        assert.equal(pubRes.json.data.isPublished, true);

        // Assign teacher to course & section
        const assignRes = await requestJson(server.baseUrl, "/api/v1/course-admin/teacher-assignments", {
            method: "POST",
            token: adminToken,
            body: { teacherId: String(sandboxA.teacher1.id), courseId: courseAId, sectionId: String(sandboxA.section1Id) }
        });
        assert.equal(assignRes.status, 201, assignRes.text);
        teacherAssignmentId = assignRes.json.data.id;

        // Duplicate teacher assignment rejected with 409
        const dupAssign = await requestJson(server.baseUrl, "/api/v1/course-admin/teacher-assignments", {
            method: "POST",
            token: adminToken,
            body: { teacherId: String(sandboxA.teacher1.id), courseId: courseAId, sectionId: String(sandboxA.section1Id) }
        });
        assert.equal(dupAssign.status, 409);

        assert.ok(teacherAssignmentId);
    });

    await t.test("resource creation, teacher review approval, announcement, analytics, profile & audit logs", async () => {
        const resCreate = await requestJson(server.baseUrl, "/api/v1/course-admin/resources", {
            method: "POST",
            token: adminToken,
            body: { courseId: courseAId, title: "Sensor Pinout Sheet", resourceType: "PDF", visibility: "SCHOOL", approvalStatus: "APPROVED" }
        });
        assert.equal(resCreate.status, 201, resCreate.text);

        // Teacher creates private resource & submits for review, Course Admin approves it
        const teacherRes = await requestJson(server.baseUrl, "/api/v1/teacher/my-resources", {
            method: "POST",
            token: teacherToken,
            body: { subjectId: courseAId, resourceType: "WORKSHEET", title: "Lab Worksheet 1", visibility: "PRIVATE" }
        });
        assert.equal(teacherRes.status, 201, teacherRes.text);
        const teacherItemId = teacherRes.json.data.contentItemId ?? teacherRes.json.data.id;

        const submitRev = await requestJson(server.baseUrl, `/api/v1/teacher/resources/${teacherItemId}/submit-for-review`, {
            method: "POST",
            token: teacherToken,
            body: {}
        });
        assert.ok(submitRev.status === 200 || submitRev.status === 201, submitRev.text);

        const queue = await requestJson(server.baseUrl, "/api/v1/course-admin/resource-reviews?status=PENDING_REVIEW", { token: adminToken });
        assert.equal(queue.status, 200);
        const revItem = queue.json.data.items.find((r) => String(r.contentItemId) === String(teacherItemId));
        assert.ok(revItem, "Submitted resource should appear in Course Admin review queue");

        const approve = await requestJson(server.baseUrl, `/api/v1/course-admin/resource-reviews/${revItem.id}/approve`, {
            method: "POST",
            token: adminToken,
            body: { feedback: "Great lab worksheet, approved for school library." }
        });
        assert.equal(approve.status, 200);

        // Announcement
        const ann = await requestJson(server.baseUrl, "/api/v1/course-admin/announcements", {
            method: "POST",
            token: adminToken,
            body: { title: "New Robotics Course Live", body: "Robotics Foundations is now published for Class 1.", audienceScope: "SCHOOL_WIDE", priority: "HIGH", publishNow: true }
        });
        assert.equal(ann.status, 201, ann.text);

        // Duplicate student enrollment check (student1 is already enrolled in academicYear)
        const dupEnr = await requestJson(server.baseUrl, "/api/v1/course-admin/enrollments", {
            method: "POST",
            token: adminToken,
            body: { studentId: String(sandboxA.student1.id), sectionId: String(sandboxA.section1Id) }
        });
        assert.equal(dupEnr.status, 409);

        // Analytics & Dashboard reflect persisted data
        const dash = await requestJson(server.baseUrl, "/api/v1/course-admin/dashboard", { token: adminToken });
        assert.equal(dash.status, 200);
        assert.ok(dash.json.data.summary.coursesPublished >= 2);
        assert.ok(dash.json.data.summary.lessonsPublished >= 1);

        const analytics = await requestJson(server.baseUrl, "/api/v1/course-admin/analytics", { token: adminToken });
        assert.equal(analytics.status, 200);
        assert.ok(analytics.json.data.courses.some((c) => c.id === courseAId && c.publishedLessons >= 1));

        // Optimistic profile version conflict check
        const prof = await requestJson(server.baseUrl, "/api/v1/course-admin/profile", { token: adminToken });
        assert.equal(prof.status, 200);
        const upd = await requestJson(server.baseUrl, "/api/v1/course-admin/profile", {
            method: "PATCH",
            token: adminToken,
            body: { jobTitle: "Senior Curriculum Lead", expectedVersion: prof.json.data.version }
        });
        assert.equal(upd.status, 200);
        const stale = await requestJson(server.baseUrl, "/api/v1/course-admin/profile", {
            method: "PATCH",
            token: adminToken,
            body: { jobTitle: "Stale Write", expectedVersion: prof.json.data.version }
        });
        assert.equal(stale.status, 409);

        // Audit logs recorded
        const logs = await requestJson(server.baseUrl, "/api/v1/course-admin/audit-logs", { token: adminToken });
        assert.equal(logs.status, 200);
        assert.ok(logs.json.data.items.length >= 5);
        const actions = new Set(logs.json.data.items.map((l) => l.action));
        assert.ok(actions.has("COURSE_CREATED"));
        assert.ok(actions.has("LESSON_PUBLISHED"));
        assert.ok(actions.has("RESOURCE_REVIEW_APPROVED"));

        // Verify notifications table received approval notification for teacher
        const notifs = await executeQuery(
            `SELECT COUNT(*) AS cnt FROM notifications WHERE school_id = ? AND recipient_user_id = ? AND event_type = 'RESOURCE_APPROVED'`,
            [String(sandboxA.schoolId), String(sandboxA.teacher1.id)]
        );
        assert.ok(Number(notifs[0].cnt) >= 1);
    });

    await t.test("WebSocket gateway safely ignores abrupt client TCP abort during async auth handshake", async () => {
        await new Promise((resolve) => {
            const key = crypto.randomBytes(16).toString("base64");
            const socket = net.connect(server.port, "127.0.0.1", () => {
                socket.write(
                    `GET /ws/notifications?token=${encodeURIComponent(adminToken)} HTTP/1.1\r\n` +
                    `Host: 127.0.0.1:${server.port}\r\n` +
                    `Upgrade: websocket\r\nConnection: Upgrade\r\n` +
                    `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
                );
                setTimeout(() => socket.resetAndDestroy(), 2);
            });
            socket.on("error", () => {});
            setTimeout(resolve, 80);
        });

        // Server remains completely healthy immediately afterward
        const health = await requestJson(server.baseUrl, "/api/v1/health");
        assert.equal(health.status, 200);
    });
});
