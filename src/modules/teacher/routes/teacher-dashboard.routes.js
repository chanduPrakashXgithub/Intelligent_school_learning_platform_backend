import { Router } from "express";

import { USER_ROLES } from "../../../config/constants.js";

import { authenticate } from "../../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../../middlewares/authorize.middleware.js";
import { validate } from "../../../middlewares/validate.middleware.js";

import {
    dashboardQuerySchema,
    summaryQuerySchema,
    todayQuerySchema,
    upcomingQuerySchema,
    pendingWorkQuerySchema,
    alertsQuerySchema
} from "../validators/teacher-dashboard.validator.js";

import * as defaultController from "../controllers/teacher-dashboard.controller.js";

/**
 * Build Teacher Dashboard router with optional controller DI for HTTP tests.
 */
export function createTeacherDashboardRouter(
    controller = defaultController,
    middlewareOverrides = {}
) {
    const router = Router();

    const teacherMiddleware = [
        middlewareOverrides.authenticate ?? authenticate,
        middlewareOverrides.tenantContext ?? tenantContext,
        middlewareOverrides.authorizeTeacher ?? authorizeRole(USER_ROLES.TEACHER)
    ];

    router.get(
        "/",
        ...teacherMiddleware,
        validate(dashboardQuerySchema),
        controller.getDashboard
    );

    router.get(
        "/summary",
        ...teacherMiddleware,
        validate(summaryQuerySchema),
        controller.getSummaryDashboard
    );

    router.get(
        "/today",
        ...teacherMiddleware,
        validate(todayQuerySchema),
        controller.getTodayDashboard
    );

    router.get(
        "/upcoming",
        ...teacherMiddleware,
        validate(upcomingQuerySchema),
        controller.getUpcomingDashboard
    );

    router.get(
        "/pending-work",
        ...teacherMiddleware,
        validate(pendingWorkQuerySchema),
        controller.getPendingWorkDashboard
    );

    router.get(
        "/alerts",
        ...teacherMiddleware,
        validate(alertsQuerySchema),
        controller.getAlertsDashboard
    );

    return router;
}

export default createTeacherDashboardRouter();
