import { Router } from "express";

import { authenticate } from "../../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../../middlewares/authorize.middleware.js";
import { validate } from "../../../middlewares/validate.middleware.js";
import { createRateLimiter } from "../../../middlewares/rate-limit.middleware.js";
import { USER_ROLES } from "../../../config/constants.js";

import {
    getProfileSchema,
    updateProfileSchema,
    avatarUploadRequestSchema,
    avatarCompleteSchema,
    updatePreferencesSchema,
    securityChangePasswordSchema
} from "../validators/teacher-profile.validator.js";

import { teacherProfileController } from "../controllers/teacher-profile.controller.js";

export function createTeacherProfileRouter(controller = teacherProfileController, middlewareOverrides = {}) {
    const router = Router();
    const auth = middlewareOverrides.authenticate ?? authenticate;
    const tenant = middlewareOverrides.tenantContext ?? tenantContext;
    const authorizeTeacher = middlewareOverrides.authorizeTeacher ?? authorizeRole(USER_ROLES.TEACHER);
    const passwordChangeLimiter = middlewareOverrides.passwordChangeLimiter ?? createRateLimiter({
        windowMs: 15 * 60_000,
        maxRequests: 10,
        keyPrefix: "teacher-password-change"
    });

    const guard = [auth, tenant, authorizeTeacher];

    router.get("/profile", ...guard, validate(getProfileSchema), controller.getProfile);
    router.patch("/profile", ...guard, validate(updateProfileSchema), controller.updateProfile);
    router.get("/profile/assignments", ...guard, validate(getProfileSchema), controller.getAssignments);
    router.get("/profile/privacy-summary", ...guard, validate(getProfileSchema), controller.getPrivacySummary);

    router.post("/profile/image/upload-request", ...guard, validate(avatarUploadRequestSchema), controller.requestAvatarUpload);
    router.post("/profile/image/complete", ...guard, validate(avatarCompleteSchema), controller.completeAvatarUpload);
    router.delete("/profile/image", ...guard, validate(getProfileSchema), controller.deleteAvatar);

    router.get("/preferences", ...guard, validate(getProfileSchema), controller.getPreferences);
    router.patch("/preferences", ...guard, validate(updatePreferencesSchema), controller.updatePreferences);

    router.get("/account/security-summary", ...guard, validate(getProfileSchema), controller.getAccountSecuritySummary);
    router.post("/account/security/change-password", ...guard, passwordChangeLimiter, validate(securityChangePasswordSchema), controller.changeAccountPassword);
    router.get("/account/sessions", ...guard, validate(getProfileSchema), controller.getAccountSessions);

    return router;
}

export default createTeacherProfileRouter();
