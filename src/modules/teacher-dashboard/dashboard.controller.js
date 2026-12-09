
import { ApiResponse } from "../../core/http/response.js";

import {
    assembleDashboard,
    getTeacherBaseContext,
    getTodaySchedule,
    getUpcomingSchedule,
    getPendingTasks,
    getAlerts
} from "./dashboard.service.js";

/**
 * Extract authenticated identity.
 *
 * These values must come from authentication middleware.
 * Never accept schoolId or teacherId from request query/body.
 */
const getAuthenticatedContext = (req) => {
    return {
        schoolId: req.context.schoolId,
        teacherId: req.user.teacherId,
        userId: req.user.userId
    };
};

/**
 * Pagination helper.
 *
 * Note: This currently paginates the items returned by the service.
 * When upstream modules are implemented, database-level pagination
 * should be handled by their adapters/repositories.
 */
const paginateItems = (items, page, limit) => {
    const total = items.length;
    const totalPages = Math.ceil(total / limit);
    const offset = (page - 1) * limit;

    return {
        items: items.slice(offset, offset + limit),
        pagination: {
            page,
            limit,
            total,
            totalPages,
            hasNextPage: page < totalPages,
            hasPreviousPage: page > 1
        }
    };
};

/**
 * GET /api/v1/teacher/dashboard
 *
 * Returns the aggregated teacher dashboard.
 */
export const getDashboard = async (req, res, next) => {
    try {
        const { schoolId, teacherId } = getAuthenticatedContext(req);
        const {
            date,
            upcomingDays,
            taskLimit,
            notificationLimit
        } = req.validated.query;

        const dashboard = await assembleDashboard({
            schoolId,
            teacherId,
            date,
            upcomingDays,
            taskLimit,
            notificationLimit
        });

        return ApiResponse.success(res, dashboard);
    } catch (error) {
        return next(error);
    }
};

/**
 * GET /api/v1/teacher/dashboard/today
 *
 * Returns today's schedule and metrics.
 */
export const getTodayDashboard = async (req, res, next) => {
    try {
        const { schoolId, teacherId } = getAuthenticatedContext(req);
        const { date } = req.validated.query;

        const baseContext = await getTeacherBaseContext({
            schoolId,
            teacherId,
            date
        });

        const today = await getTodaySchedule({
            schoolId,
            teacherId,
            date: baseContext.resolvedDate
        });

        return ApiResponse.success(res, {
            date: baseContext.resolvedDate,
            timezone: baseContext.schoolTimezone ?? baseContext.timezone,
            academicYear: baseContext.academicYear,
            assignedSections: baseContext.assignedSections,
            classes: today.items,
            metrics: today.metrics,
            sourceStatus: today.sourceStatus
        });
    } catch (error) {
        return next(error);
    }
};

/**
 * GET /api/v1/teacher/dashboard/upcoming
 *
 * Returns upcoming timetable entries.
 */
export const getUpcomingDashboard = async (req, res, next) => {
    try {
        const { schoolId, teacherId } = getAuthenticatedContext(req);

        const {
            fromDate,
            days,
            page,
            limit
        } = req.validated.query;

        const baseContext = await getTeacherBaseContext({
            schoolId,
            teacherId,
            date: fromDate
        });

        const upcoming = await getUpcomingSchedule({
            schoolId,
            teacherId,
            fromDate: fromDate ?? baseContext.resolvedDate,
            days
        });

        const result = paginateItems(
            upcoming.items,
            page,
            limit
        );

        return ApiResponse.success(res, {
            fromDate: fromDate ?? baseContext.resolvedDate,
            days,
            classes: result.items,
            pagination: result.pagination,
            sourceStatus: upcoming.sourceStatus
        });
    } catch (error) {
        return next(error);
    }
};

/**
 * GET /api/v1/teacher/dashboard/pending-work
 *
 * Returns pending lesson preparation and grading tasks.
 */
export const getPendingWorkDashboard = async (req, res, next) => {
    try {
        const { schoolId, teacherId } = getAuthenticatedContext(req);

        const {
            category,
            priority,
            page,
            limit
        } = req.validated.query;

        // Fetch the maximum supported task batch before applying filters.
        const pending = await getPendingTasks({
            schoolId,
            teacherId,
            limit: 50
        });

        let tasks = pending.tasks;

        if (category) {
            tasks = tasks.filter(
                (task) => task.category === category
            );
        }

        if (priority) {
            tasks = tasks.filter(
                (task) => task.priority === priority
            );
        }

        const result = paginateItems(
            tasks,
            page,
            limit
        );

        return ApiResponse.success(res, {
            tasks: result.items,
            metrics: pending.metrics,
            pagination: result.pagination,
            sourceStatus: pending.sourceStatus
        });
    } catch (error) {
        return next(error);
    }
};

/**
 * GET /api/v1/teacher/dashboard/alerts
 *
 * Returns teacher notifications and unread count.
 */
export const getAlertsDashboard = async (req, res, next) => {
    try {
        const {
            schoolId,
            userId
        } = getAuthenticatedContext(req);

        const {
            unreadOnly,
            page,
            limit
        } = req.validated.query;

        const alerts = await getAlerts({
            schoolId,
            userId,
            limit: 20
        });

        let notifications = alerts.items;

        if (unreadOnly) {
            notifications = notifications.filter((notification) => {
                return (
                    notification.isRead === false ||
                    notification.isRead === 0
                );
            });
        }

        const result = paginateItems(
            notifications,
            page,
            limit
        );

        return ApiResponse.success(res, {
            unreadCount: alerts.unreadCount,
            notifications: result.items,
            pagination: result.pagination,
            sourceStatus: alerts.sourceStatus
        });
    } catch (error) {
        return next(error);
    }
};
