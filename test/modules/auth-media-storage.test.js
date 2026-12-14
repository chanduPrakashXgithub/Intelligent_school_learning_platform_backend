import assert from "node:assert/strict";
import test from "node:test";

import { executeQuery } from "../../src/core/database/query.js";
import {
    createSchoolSandbox,
    loginViaApi,
    requestJson,
    shutdownDb,
    startTestServer
} from "./_helpers.js";

const VALID_PNG_BYTES = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89
]);

test("Module 00 Auth Sessions, Password Security & Media Storage Integration", async (t) => {
    const server = await startTestServer();
    const sandbox = await createSchoolSandbox("m00");

    t.after(async () => {
        await server.close();
        await sandbox.cleanup();
        await shutdownDb();
    });

    const teacherToken1 = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.teacher1.email
    });
    const teacher2Token = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.teacher2.email
    });
    const adminToken = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.admin.email
    });
    const otherSchoolToken = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolBCode,
        email: sandbox.otherSchoolTeacher.email
    });

    await t.test("auth sessions list, /auth/me, logout-all revocation, and password change work end-to-end", async () => {
        const meRes = await requestJson(server.baseUrl, "/api/v1/auth/me", { token: teacherToken1 });
        assert.equal(meRes.status, 200);
        assert.equal(meRes.json.data.user.userId, sandbox.teacher1.id);
        assert.equal(meRes.json.data.tenant.schoolId, sandbox.schoolId);

        const sessRes = await requestJson(server.baseUrl, "/api/v1/auth/sessions", { token: teacherToken1 });
        assert.equal(sessRes.status, 200);
        assert.ok(sessRes.json.data.sessions.length >= 1);

        const badPw = await requestJson(server.baseUrl, "/api/v1/auth/change-password", {
            method: "POST",
            token: teacherToken1,
            body: {
                currentPassword: "WrongPassword@999",
                newPassword: "NewPassword@1234"
            }
        });
        assert.equal(badPw.status, 401);

        const okPw = await requestJson(server.baseUrl, "/api/v1/auth/change-password", {
            method: "POST",
            token: teacherToken1,
            body: {
                currentPassword: "TestPassword@123",
                newPassword: "NewPassword@1234"
            }
        });
        assert.equal(okPw.status, 200);

        // Old token is revoked immediately after password change
        const revokedMe = await requestJson(server.baseUrl, "/api/v1/auth/me", { token: teacherToken1 });
        assert.equal(revokedMe.status, 401);
        assert.equal(revokedMe.json.error.code, "AUTH_TOKEN_INVALID");

        const freshToken = await loginViaApi(server.baseUrl, {
            schoolCode: sandbox.schoolCode,
            email: sandbox.teacher1.email,
            password: "NewPassword@1234"
        });

        const logoutAll = await requestJson(server.baseUrl, "/api/v1/auth/logout-all", {
            method: "POST",
            token: freshToken,
            body: {}
        });
        assert.equal(logoutAll.status, 200);

        const postLogoutMe = await requestJson(server.baseUrl, "/api/v1/auth/me", { token: freshToken });
        assert.equal(postLogoutMe.status, 401);

        // Reset password back so subtest 2 stays independent and test expired session
        const afterResetLogin = await loginViaApi(server.baseUrl, {
            schoolCode: sandbox.schoolCode,
            email: sandbox.teacher1.email,
            password: "NewPassword@1234"
        });
        const revertPw = await requestJson(server.baseUrl, "/api/v1/auth/change-password", {
            method: "POST",
            token: afterResetLogin,
            body: {
                currentPassword: "NewPassword@1234",
                newPassword: "TestPassword@123"
            }
        });
        assert.equal(revertPw.status, 200);

        const expiredTestToken = await loginViaApi(server.baseUrl, {
            schoolCode: sandbox.schoolCode,
            email: sandbox.teacher1.email
        });
        const sessionsAfterLogin = await requestJson(server.baseUrl, "/api/v1/auth/sessions", { token: expiredTestToken });
        const latestJti = sessionsAfterLogin.json.data.sessions[0].sessionJti;
        await executeQuery(
            `UPDATE auth_sessions SET expires_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 5 MINUTE) WHERE session_jti = ?`,
            [latestJti]
        );
        const expiredRes = await requestJson(server.baseUrl, "/api/v1/auth/me", { token: expiredTestToken });
        assert.equal(expiredRes.status, 401);
    });

    await t.test("media upload lifecycle, MIME validation, magic-bytes quarantine, RBAC, and cleanup", async () => {
        const freshTeacherToken = await loginViaApi(server.baseUrl, {
            schoolCode: sandbox.schoolCode,
            email: sandbox.teacher1.email
        });

        // 1. Incompatible MIME vs assetType rejected with 422
        const badTypeRes = await requestJson(server.baseUrl, "/api/v1/teacher/media/upload-requests", {
            method: "POST",
            token: freshTeacherToken,
            body: {
                assetType: "IMAGE",
                originalFilename: "fake.pdf",
                mimeType: "application/pdf",
                expectedByteSize: 1024
            }
        });
        assert.equal(badTypeRes.status, 422);
        assert.equal(badTypeRes.json.error.code, "INVALID_MEDIA_MIME_TYPE");

        // 2. Idempotent upload request
        const idemKey = "media-idem-1";
        const req1 = await requestJson(server.baseUrl, "/api/v1/teacher/media/upload-requests", {
            method: "POST",
            token: freshTeacherToken,
            headers: { "Idempotency-Key": idemKey },
            body: {
                assetType: "IMAGE",
                originalFilename: "diagram.png",
                mimeType: "image/png",
                expectedByteSize: VALID_PNG_BYTES.length
            }
        });
        assert.equal(req1.status, 201);
        const mediaId = req1.json.data.mediaAssetId;
        const rawUploadUrl = req1.json.data.uploadUrl;
        const uploadPath = rawUploadUrl.startsWith("http") ? new URL(rawUploadUrl).pathname : rawUploadUrl;

        const reqReplay = await requestJson(server.baseUrl, "/api/v1/teacher/media/upload-requests", {
            method: "POST",
            token: freshTeacherToken,
            headers: { "Idempotency-Key": idemKey },
            body: {
                assetType: "IMAGE",
                originalFilename: "diagram.png",
                mimeType: "image/png",
                expectedByteSize: VALID_PNG_BYTES.length
            }
        });
        assert.equal(reqReplay.status, 201);
        assert.equal(reqReplay.json.data.mediaAssetId, mediaId);

        // 3. Empty binary PUT returns 400 VALIDATION_ERROR
        const emptyPutRes = await fetch(`${server.baseUrl}${uploadPath}`, {
            method: "PUT",
            headers: { "Content-Type": "application/octet-stream" }
        });
        assert.equal(emptyPutRes.status, 400);

        // 4. Valid binary PUT + complete
        const putRes = await fetch(`${server.baseUrl}${uploadPath}`, {
            method: "PUT",
            headers: { "Content-Type": "image/png" },
            body: VALID_PNG_BYTES
        });
        assert.equal(putRes.status, 200);

        const completeRes = await requestJson(server.baseUrl, `/api/v1/teacher/media/${mediaId}/complete`, {
            method: "POST",
            token: freshTeacherToken,
            body: {}
        });
        assert.equal(completeRes.status, 200);
        assert.equal(completeRes.json.data.processingStatus, "READY");
        assert.equal(completeRes.json.data.scanStatus, "CLEAN");

        // 5. Same-school SCHOOL_ADMIN can read media status; teacher2 and School B cannot
        const adminRead = await requestJson(server.baseUrl, `/api/v1/teacher/media/${mediaId}`, { token: adminToken });
        assert.equal(adminRead.status, 200);
        assert.equal(adminRead.json.data.mediaAssetId, mediaId);

        const otherTeacherRead = await requestJson(server.baseUrl, `/api/v1/teacher/media/${mediaId}`, { token: teacher2Token });
        assert.equal(otherTeacherRead.status, 403);

        const crossTenantRead = await requestJson(server.baseUrl, `/api/v1/teacher/media/${mediaId}`, { token: otherSchoolToken });
        assert.equal(crossTenantRead.status, 404);

        // 6. Spoofed PDF with PNG bytes gets quarantined
        const spoofReq = await requestJson(server.baseUrl, "/api/v1/teacher/media/upload-requests", {
            method: "POST",
            token: freshTeacherToken,
            body: {
                assetType: "PDF",
                originalFilename: "spoof.pdf",
                mimeType: "application/pdf",
                expectedByteSize: VALID_PNG_BYTES.length
            }
        });
        assert.equal(spoofReq.status, 201);
        const spoofRawUrl = spoofReq.json.data.uploadUrl;
        const spoofPutPath = spoofRawUrl.startsWith("http") ? new URL(spoofRawUrl).pathname : spoofRawUrl;
        await fetch(`${server.baseUrl}${spoofPutPath}`, {
            method: "PUT",
            headers: { "Content-Type": "application/pdf" },
            body: VALID_PNG_BYTES
        });
        const spoofComplete = await requestJson(server.baseUrl, `/api/v1/teacher/media/${spoofReq.json.data.mediaAssetId}/complete`, {
            method: "POST",
            token: freshTeacherToken,
            body: {}
        });
        assert.equal(spoofComplete.status, 422);
        assert.equal(spoofComplete.json.error.code, "MEDIA_MIME_MISMATCH");

        const del1 = await requestJson(server.baseUrl, `/api/v1/teacher/media/${mediaId}`, {
            method: "DELETE",
            token: freshTeacherToken
        });
        assert.equal(del1.status, 200);
        const del2 = await requestJson(server.baseUrl, `/api/v1/teacher/media/${spoofReq.json.data.mediaAssetId}`, {
            method: "DELETE",
            token: freshTeacherToken
        });
        assert.equal(del2.status, 200);
    });
});
