import { Router } from "express";

import { authenticate } from "../../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../../middlewares/authorize.middleware.js";
import { validate } from "../../../middlewares/validate.middleware.js";
import { createRateLimiter } from "../../../middlewares/rate-limit.middleware.js";
import { USER_ROLES } from "../../../config/constants.js";
import { env } from "../../../config/env.js";

import {
    assignmentParamSchema,
    attemptParamSchema,
    studentListAssessmentsSchema,
    studentSaveResponseSchema,
    studentSubmitAttemptSchema
} from "../../assessments/assessments.validator.js";
import { assessmentsController } from "../../assessments/assessments.controller.js";

export function createStudentAssessmentRouter(controller = assessmentsController, middlewareOverrides = {}) {
    const router = Router();
    const auth = middlewareOverrides.authenticate ?? authenticate;
    const tenant = middlewareOverrides.tenantContext ?? tenantContext;
    const authorizeStudent = middlewareOverrides.authorizeStudent ?? authorizeRole(USER_ROLES.STUDENT);
    const attemptRateLimiter = middlewareOverrides.attemptRateLimiter ?? createRateLimiter({
        windowMs: 60_000,
        maxRequests: env.NODE_ENV === "production" ? 120 : 1000,
        keyPrefix: "student-assessment-attempt"
    });

    const guard = [auth, tenant, authorizeStudent];

    router.get("/assessments", ...guard, validate(studentListAssessmentsSchema), controller.listStudentAssessments);
    router.get("/assessments/:assignmentId", ...guard, validate(assignmentParamSchema), controller.getStudentAssignmentDetails);
    router.post("/assessments/:assignmentId/attempts", ...guard, attemptRateLimiter, validate(assignmentParamSchema), controller.startStudentAttempt);
    router.get("/attempts/:attemptId/resume", ...guard, validate(attemptParamSchema), controller.resumeStudentAttempt);
    router.put("/attempts/:attemptId/responses", ...guard, attemptRateLimiter, validate(studentSaveResponseSchema), controller.saveStudentResponse);
    router.post("/attempts/:attemptId/submit", ...guard, attemptRateLimiter, validate(studentSubmitAttemptSchema), controller.submitStudentAttempt);
    router.get("/attempts/:attemptId/summary", ...guard, validate(attemptParamSchema), controller.getStudentAttemptSummary);

    return router;
}

export default createStudentAssessmentRouter();
