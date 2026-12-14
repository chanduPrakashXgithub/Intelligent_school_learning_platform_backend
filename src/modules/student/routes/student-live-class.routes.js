import { Router } from "express";

import { authenticate } from "../../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../../middlewares/authorize.middleware.js";
import { validate } from "../../../middlewares/validate.middleware.js";
import { USER_ROLES } from "../../../config/constants.js";

import {
    listSessionsSchema,
    sessionIdParamSchema
} from "../../live-classroom/classroom.validator.js";
import { liveClassroomController } from "../../live-classroom/classroom.controller.js";

export function createStudentLiveClassRouter(controller = liveClassroomController, middlewareOverrides = {}) {
    const router = Router();
    const auth = middlewareOverrides.authenticate ?? authenticate;
    const tenant = middlewareOverrides.tenantContext ?? tenantContext;
    const authorizeStudent = middlewareOverrides.authorizeStudent ?? authorizeRole(USER_ROLES.STUDENT);

    const guard = [auth, tenant, authorizeStudent];

    router.get("/live-classroom/sessions", ...guard, validate(listSessionsSchema), controller.listSessions);
    router.post("/live-classroom/sessions/:sessionId/join", ...guard, validate(sessionIdParamSchema), controller.joinSession);
    router.get("/live-classroom/sessions/:sessionId/summary", ...guard, validate(sessionIdParamSchema), controller.getSessionSummary);

    return router;
}

export default createStudentLiveClassRouter();
