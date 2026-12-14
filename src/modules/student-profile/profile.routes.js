import { Router } from "express";

import { authenticate } from "../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../middlewares/authorize.middleware.js";
import { validate } from "../../middlewares/validate.middleware.js";
import { createRateLimiter } from "../../middlewares/rate-limit.middleware.js";
import { USER_ROLES } from "../../config/constants.js";
import { env } from "../../config/env.js";

import {
    getStudentProfileSchema,
    updateStudentProfileSchema,
    studentAvatarUploadRequestSchema,
    studentAvatarCompleteSchema,
    updateStudentPreferencesSchema,
    studentChangePasswordSchema
} from "./profile.validator.js";
import { studentProfileController } from "./profile.controller.js";

export function createStudentProfileRouter(controller = studentProfileController, middlewareOverrides = {}) {
    const router = Router();
    const auth = middlewareOverrides.authenticate ?? authenticate;
    const tenant = middlewareOverrides.tenantContext ?? tenantContext;
    const authorizeStudent = middlewareOverrides.authorizeStudent ?? authorizeRole(USER_ROLES.STUDENT);
    const passwordChangeLimiter = middlewareOverrides.passwordChangeLimiter ?? createRateLimiter({
        windowMs: 15 * 60_000,
        maxRequests: env.NODE_ENV === "production" ? 10 : 500,
        keyPrefix: "student-password-change"
    });

    const guard = [auth, tenant, authorizeStudent];

    router.get("/profile", ...guard, validate(getStudentProfileSchema), controller.getProfile);
    router.patch("/profile", ...guard, validate(updateStudentProfileSchema), controller.updateProfile);
    router.get("/profile/privacy-summary", ...guard, validate(getStudentProfileSchema), controller.getPrivacySummary);

    router.post("/profile/image/upload-request", ...guard, validate(studentAvatarUploadRequestSchema), controller.requestAvatarUpload);
    router.post("/profile/image/complete", ...guard, validate(studentAvatarCompleteSchema), controller.completeAvatarUpload);
    router.delete("/profile/image", ...guard, validate(getStudentProfileSchema), controller.deleteAvatar);

    router.get("/preferences", ...guard, validate(getStudentProfileSchema), controller.getPreferences);
    router.patch("/preferences", ...guard, validate(updateStudentPreferencesSchema), controller.updatePreferences);

    router.get("/account/security-summary", ...guard, validate(getStudentProfileSchema), controller.getAccountSecuritySummary);
    router.post("/account/security/change-password", ...guard, passwordChangeLimiter, validate(studentChangePasswordSchema), controller.changeAccountPassword);
    router.get("/account/sessions", ...guard, validate(getStudentProfileSchema), controller.getAccountSessions);

    return router;
}

export default createStudentProfileRouter();
