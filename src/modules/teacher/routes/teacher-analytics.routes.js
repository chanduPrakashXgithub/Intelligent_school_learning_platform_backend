import { Router } from "express";

import { authenticate } from "../../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../../middlewares/authorize.middleware.js";
import { validate } from "../../../middlewares/validate.middleware.js";
import { USER_ROLES } from "../../../config/constants.js";

import {
    overviewQuerySchema,
    paginatedAnalyticsQuerySchema,
    sectionAnalyticsSchema,
    sectionStudentsAnalyticsSchema,
    studentAnalyticsSchema,
    topicDetailAnalyticsSchema,
    assignmentDetailAnalyticsSchema,
    trendsAnalyticsSchema,
    metadataSchema
} from "../validators/teacher-analytics.validator.js";

import { analyticsController } from "../controllers/teacher-analytics.controller.js";

export function createAnalyticsRouter(controller = analyticsController, middlewareOverrides = {}) {
    const router = Router();
    const auth = middlewareOverrides.authenticate ?? authenticate;
    const tenant = middlewareOverrides.tenantContext ?? tenantContext;
    const authorizeTeacher = middlewareOverrides.authorizeTeacher ?? authorizeRole(USER_ROLES.TEACHER);

    const guard = [auth, tenant, authorizeTeacher];

    router.get("/overview", ...guard, validate(overviewQuerySchema), controller.getOverview);
    router.get("/classes", ...guard, validate(paginatedAnalyticsQuerySchema), controller.getClassesRollup);
    router.get("/classes/:classId/sections/:sectionId", ...guard, validate(sectionAnalyticsSchema), controller.getSectionBreakdown);
    router.get("/classes/:classId/sections/:sectionId/students", ...guard, validate(sectionStudentsAnalyticsSchema), controller.getSectionStudents);
    router.get("/students/:studentId", ...guard, validate(studentAnalyticsSchema), controller.getStudentProfile);
    router.get("/topics", ...guard, validate(paginatedAnalyticsQuerySchema), controller.getTopicsAnalytics);
    router.get("/topics/:topicId", ...guard, validate(topicDetailAnalyticsSchema), controller.getTopicDrilldown);
    router.get("/assessments", ...guard, validate(paginatedAnalyticsQuerySchema), controller.getAssessmentsAnalytics);
    router.get("/assessments/:assignmentId", ...guard, validate(assignmentDetailAnalyticsSchema), controller.getAssignmentDrilldown);
    router.get("/review-queue", ...guard, validate(paginatedAnalyticsQuerySchema), controller.getReviewQueue);
    router.get("/trends", ...guard, validate(trendsAnalyticsSchema), controller.getTrends);
    router.get("/metric-definitions", ...guard, validate(metadataSchema), controller.getMetricDefinitions);
    router.get("/data-status", ...guard, validate(metadataSchema), controller.getDataStatus);

    return router;
}

export default createAnalyticsRouter();
