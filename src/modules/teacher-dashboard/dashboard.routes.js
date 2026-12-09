
import { Router } from "express";

import { USER_ROLES } from "../../config/constants.js";

import { authenticate } from "../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../middlewares/authorize.middleware.js";
import { validate } from "../../middlewares/validate.middleware.js";

import {
    dashboardQuerySchema,
    todayQuerySchema,
    upcomingQuerySchema,
    pendingWorkQuerySchema,
    alertsQuerySchema
} from "./dashboard.validator.js";

import {
    getDashboard,
    getTodayDashboard,
    getUpcomingDashboard,
    getPendingWorkDashboard,
    getAlertsDashboard
} from "./dashboard.controller.js";

const router = Router();

/**
 * Shared security middleware.
 *
 * 1. Authenticate the JWT.
 * 2. Establish tenant context from authenticated identity.
 * 3. Restrict access to teachers.
 */
const teacherMiddleware = [
    authenticate,
    tenantContext,
    authorizeRole(USER_ROLES.TEACHER)
];

/**
 * GET /api/v1/teacher/dashboard
 * Complete dashboard aggregation.
 */
router.get(
    "/",
    ...teacherMiddleware,
    validate(dashboardQuerySchema),
    getDashboard
);

/**
 * GET /api/v1/teacher/dashboard/today
 * Today's timetable and metrics.
 */
router.get(
    "/today",
    ...teacherMiddleware,
    validate(todayQuerySchema),
    getTodayDashboard
);

/**
 * GET /api/v1/teacher/dashboard/upcoming
 * Upcoming timetable entries.
 */
router.get(
    "/upcoming",
    ...teacherMiddleware,
    validate(upcomingQuerySchema),
    getUpcomingDashboard
);

/**
 * GET /api/v1/teacher/dashboard/pending-work
 * Pending lesson preparation and grading tasks.
 */
router.get(
    "/pending-work",
    ...teacherMiddleware,
    validate(pendingWorkQuerySchema),
    getPendingWorkDashboard
);

/**
 * GET /api/v1/teacher/dashboard/alerts
 * Teacher notifications and unread count.
 */
router.get(
    "/alerts",
    ...teacherMiddleware,
    validate(alertsQuerySchema),
    getAlertsDashboard
);

export default router;
