import assert from "node:assert/strict";
import test from "node:test";

import { executeMutation } from "../../src/core/database/query.js";
import {
    createSchoolSandbox,
    loginViaApi,
    requestJson,
    shutdownDb,
    startTestServer
} from "./_helpers.js";

test("Module 02 My Classes & Students Complete Integration", async (t) => {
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
    sandbox = await createSchoolSandbox("m02");

    // Add a withdrawn student (distinct from section2's student3 due to unique student-year enrollment constraint) to section1
    const withdrawnRes = await executeMutation(
        `INSERT INTO users (school_id, name, email, password_hash, role, is_active, token_version)
         VALUES (?, 'Withdrawn Student', ?, 'hash', 'STUDENT', 1, 1)`,
        [sandbox.schoolId, `withdrawn-${Date.now()}@test.example`]
    );
    const withdrawnStudentId = String(withdrawnRes.insertId);
    await executeMutation(
        `INSERT INTO student_enrollments (school_id, student_id, section_id, academic_year_id, roll_number, status, enrolled_at)
         VALUES (?, ?, ?, ?, '199', 'WITHDRAWN', '2026-06-05')`,
        [sandbox.schoolId, withdrawnStudentId, sandbox.section1Id, sandbox.academicYearId]
    );

    const teacher1Token = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.teacher1.email
    });
    const teacher2Token = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.teacher2.email
    });
    const studentToken = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.student1.email
    });
    const adminToken = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.admin.email
    });
    const otherSchoolToken = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolBCode,
        email: sandbox.otherSchoolTeacher.email
    });

    await t.test("RBAC and tenant guards reject non-teacher roles and client schoolId overrides", async () => {
        for (const badToken of [studentToken, adminToken]) {
            const res = await requestJson(server.baseUrl, "/api/v1/teacher/classes", { token: badToken });
            assert.equal(res.status, 403);
        }
        const overrideRes = await requestJson(server.baseUrl, `/api/v1/teacher/classes?schoolId=${sandbox.schoolBId}`, {
            token: teacher1Token
        });
        assert.equal(overrideRes.status, 403);
        assert.equal(overrideRes.json.error.code, "CLIENT_TENANT_OVERRIDE");

        const crossTenant = await requestJson(server.baseUrl, `/api/v1/teacher/classes/${sandbox.classId}`, {
            token: otherSchoolToken
        });
        assert.equal(crossTenant.status, 404);
    });

    await t.test("MC-01..MC-04 list classes, class details, sections, and authorized subjects", async () => {
        const listRes = await requestJson(server.baseUrl, "/api/v1/teacher/classes", { token: teacher1Token });
        assert.equal(listRes.status, 200);
        assert.equal(listRes.json.data.length, 1);
        assert.equal(listRes.json.data[0].classId, sandbox.classId);

        const detailRes = await requestJson(server.baseUrl, `/api/v1/teacher/classes/${sandbox.classId}`, {
            token: teacher1Token
        });
        assert.equal(detailRes.status, 200);
        assert.equal(detailRes.json.data.assignedSections.length, 1);
        assert.equal(detailRes.json.data.assignedSections[0].sectionId, sandbox.section1Id);
        assert.equal(detailRes.json.data.assignedSections[0].enrolledStudentsCount, 2);

        const secRes = await requestJson(server.baseUrl, `/api/v1/teacher/classes/${sandbox.classId}/sections`, {
            token: teacher1Token
        });
        assert.equal(secRes.status, 200);
        assert.equal(secRes.json.data[0].sectionId, sandbox.section1Id);

        const subRes = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/classes/${sandbox.classId}/sections/${sandbox.section1Id}/subjects`,
            { token: teacher1Token }
        );
        assert.equal(subRes.status, 200);
        assert.equal(subRes.json.data.length, 1);
        assert.equal(subRes.json.data[0].subjectId, sandbox.subject1Id);

        // Teacher 1 cannot inspect Teacher 2's section 2 subjects
        const unauthSub = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/classes/${sandbox.classId}/sections/${sandbox.section2Id}/subjects`,
            { token: teacher1Token }
        );
        assert.equal(unauthSub.status, 403);
    });

    await t.test("MC-05..MC-08 section roster sorting, student search, cross-teacher IDOR, and academic summary", async () => {
        const rosterAsc = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/sections/${sandbox.section1Id}/students?sortBy=rollNumber&sortOrder=asc&limit=1&page=1`,
            { token: teacher1Token }
        );
        assert.equal(rosterAsc.status, 200);
        assert.equal(rosterAsc.json.data.students.length, 1);
        assert.equal(rosterAsc.json.data.pagination.total, 2);
        assert.equal(rosterAsc.json.data.students[0].rollNumber, "101");

        // Ensure ER_FIELD_IN_ORDER_BY_NOT_IN_SELECT bug stays fixed across all sort modes
        for (const sortBy of ["rollNumber", "name", "admissionNumber"]) {
            const sortRes = await requestJson(
                server.baseUrl,
                `/api/v1/teacher/sections/${sandbox.section1Id}/students?sortBy=${sortBy}&sortOrder=desc`,
                { token: teacher1Token }
            );
            assert.equal(sortRes.status, 200);
            assert.equal(sortRes.json.data.students.length, 2);
        }

        // Cross-section SQL injection probe & isolation check
        const searchRes = await requestJson(
            server.baseUrl,
            "/api/v1/teacher/students?q=' OR 1=1 --",
            { token: teacher1Token }
        );
        assert.equal(searchRes.status, 200);
        assert.equal(searchRes.json.data.students.length, 0);

        const allSearchRes = await requestJson(server.baseUrl, "/api/v1/teacher/students", { token: teacher1Token });
        assert.equal(allSearchRes.status, 200);
        const idsSeen = allSearchRes.json.data.students.map((s) => s.studentId);
        assert.ok(idsSeen.includes(sandbox.student1.id));
        assert.ok(idsSeen.includes(sandbox.student2.id));
        assert.ok(!idsSeen.includes(sandbox.student3.id));

        // Teacher 1 cannot access Student 3 profile (enrolled in Teacher 2's section 2) or withdrawn student
        const crossTeacherProfile = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/students/${sandbox.student3.id}`,
            { token: teacher1Token }
        );
        assert.equal(crossTeacherProfile.status, 403);
        const withdrawnProfile = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/students/${withdrawnStudentId}`,
            { token: teacher1Token }
        );
        assert.equal(withdrawnProfile.status, 403);

        // Teacher 2 CAN access Student 3 profile (active enrollment in section2)
        const activeProfile = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/students/${sandbox.student3.id}`,
            { token: teacher2Token }
        );
        assert.equal(activeProfile.status, 200);
        assert.equal(activeProfile.json.data.studentId, sandbox.student3.id);

        const profile1 = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/students/${sandbox.student1.id}`,
            { token: teacher1Token }
        );
        assert.equal(profile1.status, 200);
        assert.equal(profile1.json.data.studentId, sandbox.student1.id);

        const summaryRes = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/students/${sandbox.student1.id}/academic-summary`,
            { token: teacher1Token }
        );
        assert.equal(summaryRes.status, 200);
        assert.equal(summaryRes.json.data.sourceStatus.attendance, "UNAVAILABLE");
        assert.equal(summaryRes.json.data.sourceStatus.assessment, "AVAILABLE");
    });
});
