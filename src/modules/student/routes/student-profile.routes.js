import { Router } from "express";

import { authenticate } from "../../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../../middlewares/authorize.middleware.js";
import { validate } from "../../../middlewares/validate.middleware.js";
import { USER_ROLES } from "../../../config/constants.js";

import {
    getStudentProfileSchema,
    updateStudentProfileSchema,
    studentAvatarUploadRequestSchema,
    studentAvatarCompleteSchema
} from "../validators/student-profile.validator.js";
import { studentProfileController } from "../controllers/student-profile.controller.js";

export function createStudentProfileRouter(controller = studentProfileController, middlewareOverrides = {}) {
    const router = Router();
    const auth = middlewareOverrides.authenticate ?? authenticate;
    const tenant = middlewareOverrides.tenantContext ?? tenantContext;
    const authorizeStudent = middlewareOverrides.authorizeStudent ?? authorizeRole(USER_ROLES.STUDENT);

    const guard = [auth, tenant, authorizeStudent];

    router.get("/profile", ...guard, validate(getStudentProfileSchema), controller.getProfile);
    router.patch("/profile", ...guard, validate(updateStudentProfileSchema), controller.updateProfile);
    router.get("/profile/privacy-summary", ...guard, validate(getStudentProfileSchema), controller.getPrivacySummary);

    router.post("/profile/image/upload-request", ...guard, validate(studentAvatarUploadRequestSchema), controller.requestAvatarUpload);
    router.post("/profile/image/complete", ...guard, validate(studentAvatarCompleteSchema), controller.completeAvatarUpload);
    router.delete("/profile/image", ...guard, validate(getStudentProfileSchema), controller.deleteAvatar);

    return router;
}

export default createStudentProfileRouter();
