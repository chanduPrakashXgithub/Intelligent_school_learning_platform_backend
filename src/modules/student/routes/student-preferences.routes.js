import { Router } from "express";

import { authenticate } from "../../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../../middlewares/authorize.middleware.js";
import { validate } from "../../../middlewares/validate.middleware.js";
import { createRateLimiter } from "../../../middlewares/rate-limit.middleware.js";
import { USER_ROLES } from "../../../config/constants.js";
import { env } from "../../../config/env.js";

import {
    getStudentProfileSchema,
    updateStudentPreferencesSchema,
    studentChangePasswordSchema
} from "../validators/student-profile.validator.js";
import { studentProfileController } from "../controllers/student-profile.controller.js";

export function createStudentPreferencesRouter(controller = studentProfileController, middlewareOverrides = {}) {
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

    router.get("/preferences", ...guard, validate(getStudentProfileSchema), controller.getPreferences);
    router.patch("/preferences", ...guard, validate(updateStudentPreferencesSchema), controller.updatePreferences);

    router.get("/account/security-summary", ...guard, validate(getStudentProfileSchema), controller.getAccountSecuritySummary);
    router.post("/account/security/change-password", ...guard, passwordChangeLimiter, validate(studentChangePasswordSchema), controller.changeAccountPassword);
    router.get("/account/sessions", ...guard, validate(getStudentProfileSchema), controller.getAccountSessions);

    return router;
}

export default createStudentPreferencesRouter();
