import assert from "node:assert/strict";
import test from "node:test";
import jwt from "jsonwebtoken";

import { env } from "../../src/config/env.js";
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

test("Student Auth, Enrollment Context, Profile, Preferences & Security Suite", async (t) => {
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
    sandbox = await createSchoolSandbox("se-auth-prof");

    const student1Token = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.student1.email
    });
    const teacher1Token = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.teacher1.email
    });
    const adminToken = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.admin.email
    });

    await t.test("Authentication, role isolation, token validation, and inactive account checks", async () => {
        const meRes = await requestJson(server.baseUrl, "/api/v1/auth/me", { token: student1Token });
        assert.equal(meRes.status, 200);
        assert.equal(meRes.json.data.user.role, "STUDENT");
        assert.equal(meRes.json.data.user.userId, sandbox.student1.id);
        assert.equal(meRes.json.data.user.teacherId, null);
        assert.equal(meRes.json.data.tenant.schoolId, sandbox.schoolId);

        // Missing & invalid & expired tokens
        const noAuth = await requestJson(server.baseUrl, "/api/v1/student/enrollment");
        assert.equal(noAuth.status, 401);

        const badJwt = await requestJson(server.baseUrl, "/api/v1/student/enrollment", { token: "invalid.jwt.token" });
        assert.equal(badJwt.status, 401);

        const expiredJwt = jwt.sign(
            { userId: sandbox.student1.id, schoolId: sandbox.schoolId, role: "STUDENT", tokenVersion: 1 },
            env.JWT_SECRET,
            { algorithm: "HS256", expiresIn: "-10s", issuer: "school-learning-platform", audience: "school-learning-platform-api" }
        );
        const expiredRes = await requestJson(server.baseUrl, "/api/v1/student/enrollment", { token: expiredJwt });
        assert.equal(expiredRes.status, 401);
        assert.equal(expiredRes.json.error.code, "AUTH_TOKEN_EXPIRED");

        // Role isolation: Teacher & Admin rejected on /student/*; Student rejected on /teacher/*
        const teacherOnStudent = await requestJson(server.baseUrl, "/api/v1/student/enrollment", { token: teacher1Token });
        assert.equal(teacherOnStudent.status, 403);
        assert.equal(teacherOnStudent.json.error.code, "ROLE_ACCESS_DENIED");

        const adminOnStudent = await requestJson(server.baseUrl, "/api/v1/student/profile", { token: adminToken });
        assert.equal(adminOnStudent.status, 403);

        const studentOnTeacher = await requestJson(server.baseUrl, "/api/v1/teacher/profile", { token: student1Token });
        assert.equal(studentOnTeacher.status, 403);
        assert.equal(studentOnTeacher.json.error.code, "ROLE_ACCESS_DENIED");

        // Client tenant override rejected
        const tenantOverride = await requestJson(server.baseUrl, `/api/v1/student/enrollment?schoolId=${sandbox.schoolBId}`, {
            token: student1Token
        });
        assert.equal(tenantOverride.status, 403);
        assert.equal(tenantOverride.json.error.code, "CLIENT_TENANT_OVERRIDE");
    });

    await t.test("Enrollment resolution: active, historical revision, withdrawn excluded, and no-active-enrollment", async () => {
        const enrRes = await requestJson(server.baseUrl, "/api/v1/student/enrollment", { token: student1Token });
        assert.equal(enrRes.status, 200);
        assert.equal(enrRes.json.data.accessStatus, "ACTIVE_ENROLLMENT");
        assert.equal(enrRes.json.data.activeEnrollment.sectionId, sandbox.section1Id);
        assert.equal(enrRes.json.data.activeEnrollment.classId, sandbox.classId);
        assert.equal(enrRes.json.data.school.timezone, "Asia/Kolkata");

        // Create a past academic year with GRADUATED and WITHDRAWN enrollments for student2
        const pastAy = await executeMutation(
            `INSERT INTO academic_years (school_id, name, start_date, end_date, is_current)
             VALUES (?, '2025-2026', '2025-06-01', '2026-05-31', 0)`,
            [sandbox.schoolId]
        );
        const pastSec = await executeMutation(
            `INSERT INTO sections (school_id, class_id, academic_year_id, name) VALUES (?, ?, ?, 'A')`,
            [sandbox.schoolId, sandbox.classId, String(pastAy.insertId)]
        );
        await executeMutation(
            `INSERT INTO student_enrollments (school_id, student_id, section_id, academic_year_id, roll_number, status)
             VALUES (?, ?, ?, ?, '102', 'GRADUATED')`,
            [sandbox.schoolId, sandbox.student2.id, String(pastSec.insertId), String(pastAy.insertId)]
        );
        // Mark student2's current enrollment WITHDRAWN to test NO_ACTIVE_ENROLLMENT
        await executeMutation(
            `UPDATE student_enrollments SET status = 'WITHDRAWN' WHERE school_id = ? AND id = ?`,
            [sandbox.schoolId, sandbox.student2.enrollmentId]
        );
        const student2Token = await loginViaApi(server.baseUrl, {
            schoolCode: sandbox.schoolCode,
            email: sandbox.student2.email
        });
        const s2Enr = await requestJson(server.baseUrl, "/api/v1/student/enrollment", { token: student2Token });
        assert.equal(s2Enr.status, 200);
        assert.equal(s2Enr.json.data.accessStatus, "NO_ACTIVE_ENROLLMENT");
        assert.equal(s2Enr.json.data.activeEnrollment, null);
        assert.equal(s2Enr.json.data.previousEnrollments.length, 1);
        assert.equal(s2Enr.json.data.previousEnrollments[0].status, "GRADUATED");

        // Restore student2 active enrollment for subsequent suites if needed
        await executeMutation(
            `UPDATE student_enrollments SET status = 'ACTIVE' WHERE school_id = ? AND id = ?`,
            [sandbox.schoolId, sandbox.student2.enrollmentId]
        );
    });

    await t.test("Student profile privacy, allowlisted updates, optimistic locking, and avatar lifecycle", async () => {
        const getProf = await requestJson(server.baseUrl, "/api/v1/student/profile", { token: student1Token });
        assert.equal(getProf.status, 200);
        const data = getProf.json.data;
        assert.equal(data.identity.userId, sandbox.student1.id);
        assert.equal(data.identity.role, "STUDENT");
        assert.ok(data.identity.admissionNumber);

        // Restricted guardian/emergency fields MUST NOT be exposed
        const serialized = JSON.stringify(data);
        assert.equal(serialized.includes("guardianName"), false);
        assert.equal(serialized.includes("guardianPhone"), false);
        assert.equal(serialized.includes("9876543210"), false);
        assert.equal(serialized.includes("emergencyContact"), false);
        assert.equal(serialized.includes("bloodGroup"), false);

        // Reject attempts to overwrite protected fields
        const tamperRes = await requestJson(server.baseUrl, "/api/v1/student/profile", {
            method: "PATCH",
            token: student1Token,
            body: { preferredName: "Hack", admissionNumber: "NEW-ADM" }
        });
        assert.equal(tamperRes.status, 400);

        const patchRes = await requestJson(server.baseUrl, "/api/v1/student/profile", {
            method: "PATCH",
            token: student1Token,
            body: {
                preferredName: "<b>Stu</b> One",
                bio: "Studying <script>alert(1)</script> algebra",
                expectedVersion: data.profile.version
            }
        });
        assert.equal(patchRes.status, 200);
        assert.equal(patchRes.json.data.profile.preferredName, "Stu One");
        assert.equal(patchRes.json.data.profile.bio, "Studying algebra");
        assert.equal(patchRes.json.data.profile.version, data.profile.version + 1);

        // Stale expectedVersion returns 409 PROFILE_VERSION_CONFLICT
        const conflictRes = await requestJson(server.baseUrl, "/api/v1/student/profile", {
            method: "PATCH",
            token: student1Token,
            body: { preferredName: "Stale", expectedVersion: data.profile.version }
        });
        assert.equal(conflictRes.status, 409);
        assert.equal(conflictRes.json.error.code, "PROFILE_VERSION_CONFLICT");

        // Avatar upload -> PUT -> complete -> signed download -> delete
        const upReq = await requestJson(server.baseUrl, "/api/v1/student/profile/image/upload-request", {
            method: "POST",
            token: student1Token,
            body: {
                originalFilename: "avatar.png",
                mimeType: "image/png",
                expectedByteSize: VALID_PNG_BYTES.length
            }
        });
        assert.equal(upReq.status, 201);
        const mediaId = upReq.json.data.mediaAssetId;

        const putRes = await fetch(`${server.baseUrl}${upReq.json.data.uploadUrl}`, {
            method: "PUT",
            headers: { "Content-Type": "image/png" },
            body: VALID_PNG_BYTES
        });
        assert.equal(putRes.status, 200);

        const compRes = await requestJson(server.baseUrl, "/api/v1/student/profile/image/complete", {
            method: "POST",
            token: student1Token,
            body: { mediaAssetId: mediaId }
        });
        assert.equal(compRes.status, 200);
        assert.ok(compRes.json.data.downloadUrl);

        const dlRes = await fetch(`${server.baseUrl}${compRes.json.data.downloadUrl}`);
        assert.equal(dlRes.status, 200);

        const delRes = await requestJson(server.baseUrl, "/api/v1/student/profile/image", {
            method: "DELETE",
            token: student1Token
        });
        assert.equal(delRes.status, 200);
        assert.equal(delRes.json.data.deleted, true);

        const privRes = await requestJson(server.baseUrl, "/api/v1/student/profile/privacy-summary", { token: student1Token });
        assert.equal(privRes.status, 200);
        assert.ok(privRes.json.data.restrictedFieldsExcludedFromSelfProfile.includes("guardianPhone"));
    });

    await t.test("Student preferences, security summary, password change & disabled account enforcement", async () => {
        const prefGet = await requestJson(server.baseUrl, "/api/v1/student/preferences", { token: student1Token });
        assert.equal(prefGet.status, 200);
        assert.equal(prefGet.json.data.preferences["ui.theme"], "system");

        const prefPatch = await requestJson(server.baseUrl, "/api/v1/student/preferences", {
            method: "PATCH",
            token: student1Token,
            body: {
                "ui.theme": "dark",
                "accessibility.highContrast": true,
                "student.dashboard.widgets": {
                    layoutMode: "COMPACT",
                    visibleWidgets: ["TODAY_CLASSES", "CONTINUE_LEARNING"],
                    compactMode: true
                }
            }
        });
        assert.equal(prefPatch.status, 200);
        assert.equal(prefPatch.json.data.preferences["ui.theme"], "dark");
        assert.equal(prefPatch.json.data.preferences["accessibility.highContrast"], true);

        const badPref = await requestJson(server.baseUrl, "/api/v1/student/preferences", {
            method: "PATCH",
            token: student1Token,
            body: { "unknown.key": true }
        });
        assert.equal(badPref.status, 400);

        const secRes = await requestJson(server.baseUrl, "/api/v1/student/account/security-summary", { token: student1Token });
        assert.equal(secRes.status, 200);
        assert.ok(secRes.json.data.activeSessionsCount >= 1);

        const sessRes = await requestJson(server.baseUrl, "/api/v1/student/account/sessions", { token: student1Token });
        assert.equal(sessRes.status, 200);

        const chgPwd = await requestJson(server.baseUrl, "/api/v1/student/account/security/change-password", {
            method: "POST",
            token: student1Token,
            body: {
                currentPassword: "TestPassword@123",
                newPassword: "NewStudent@2026!"
            }
        });
        assert.equal(chgPwd.status, 200);

        // Old token revoked immediately
        const oldTokenCheck = await requestJson(server.baseUrl, "/api/v1/student/profile", { token: student1Token });
        assert.equal(oldTokenCheck.status, 401);

        // New password works, then disable user -> rejected
        const newStudentToken = await loginViaApi(server.baseUrl, {
            schoolCode: sandbox.schoolCode,
            email: sandbox.student1.email,
            password: "NewStudent@2026!"
        });
        await executeMutation(`UPDATE users SET is_active = 0 WHERE school_id = ? AND id = ?`, [sandbox.schoolId, sandbox.student1.id]);
        const disabledCheck = await requestJson(server.baseUrl, "/api/v1/student/profile", { token: newStudentToken });
        assert.equal(disabledCheck.status, 401);
        assert.equal(disabledCheck.json.error.code, "AUTH_ACCOUNT_INACTIVE");
    });
});
