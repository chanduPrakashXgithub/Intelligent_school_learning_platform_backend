import { Router } from "express";

import { authenticate } from "../../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../../middlewares/authorize.middleware.js";
import { validate } from "../../../middlewares/validate.middleware.js";
import { USER_ROLES } from "../../../config/constants.js";

import {
    studentProgressOverviewSchema,
    studentProgressSubjectsSchema,
    studentProgressTopicSchema
} from "../validators/student-progress.validator.js";
import { studentProgressController } from "../controllers/student-progress.controller.js";

export function createStudentProgressRouter(controller = studentProgressController, middlewareOverrides = {}) {
    const router = Router();
    const auth = middlewareOverrides.authenticate ?? authenticate;
    const tenant = middlewareOverrides.tenantContext ?? tenantContext;
    const authorizeStudent = middlewareOverrides.authorizeStudent ?? authorizeRole(USER_ROLES.STUDENT);

    const guard = [auth, tenant, authorizeStudent];

    router.get("/progress/overview", ...guard, validate(studentProgressOverviewSchema), controller.getOverview);
    router.get("/progress/subjects", ...guard, validate(studentProgressSubjectsSchema), controller.getSubjectsProgress);
    router.get("/progress/topics/:topicId", ...guard, validate(studentProgressTopicSchema), controller.getTopicProgress);

    return router;
}

export default createStudentProgressRouter();
