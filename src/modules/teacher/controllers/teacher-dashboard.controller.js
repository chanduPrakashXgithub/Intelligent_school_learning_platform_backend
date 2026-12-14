import { ApiResponse } from "../../../core/http/response.js";

import * as defaultService from "../services/teacher-dashboard.service.js";

/**
 * Extract authenticated identity strictly from middleware context.
 * Never trust schoolId, teacherId, or userId from client input.
 */
const getAuthenticatedContext = (req) => {
    return {
        schoolId: req.context.schoolId,
        teacherId: req.user.teacherId,
        userId: req.user.userId
    };
};

export const createDashboardController = (service = defaultService) => {
    /**
     * GET /api/v1/teacher/dashboard
     * Complete dashboard aggregation.
     */
    const getDashboard = async (req, res, next) => {
        try {
            const { schoolId, teacherId, userId } = getAuthenticatedContext(req);
            const {
                date,
                upcomingDays,
                taskLimit,
                notificationLimit
            } = req.validated.query;

            const dashboard = await service.assembleDashboard({
                schoolId,
                teacherId,
                userId,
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
     * GET /api/v1/teacher/dashboard/summary
     * Summary KPI counts and source health statuses.
     */
    const getSummaryDashboard = async (req, res, next) => {
        try {
            const { schoolId, teacherId, userId } = getAuthenticatedContext(req);
            const { date } = req.validated.query;

            const summary = await service.getDashboardSummary({
                schoolId,
                teacherId,
                userId,
                date
            });

            return ApiResponse.success(res, summary);
        } catch (error) {
            return next(error);
        }
    };

    /**
     * GET /api/v1/teacher/dashboard/today
     * Today's schedule, active assigned sections, and session metrics.
     */
    const getTodayDashboard = async (req, res, next) => {
        try {
            const { schoolId, teacherId } = getAuthenticatedContext(req);
            const { date } = req.validated.query;

            const baseContext = await service.getTeacherBaseContext({
                schoolId,
                teacherId,
                date
            });

            const today = await service.getTodaySchedule({
                schoolId,
                teacherId,
                date: baseContext.resolvedDate,
                schoolTimezone: baseContext.schoolTimezone
            });

            return ApiResponse.success(res, {
                date: baseContext.resolvedDate,
                timezone: baseContext.schoolTimezone,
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
     * Upcoming timetable commitments with bounded window and pagination.
     */
    const getUpcomingDashboard = async (req, res, next) => {
        try {
            const { schoolId, teacherId } = getAuthenticatedContext(req);
            const {
                fromDate,
                days,
                page,
                limit
            } = req.validated.query;

            const dateContext = await service.getTeacherDateContext({
                schoolId,
                teacherId,
                date: fromDate
            });

            const resolvedFromDate = fromDate ?? dateContext.resolvedDate;

            const upcoming = await service.getUpcomingSchedule({
                schoolId,
                teacherId,
                fromDate: resolvedFromDate,
                days,
                page,
                limit,
                schoolTimezone: dateContext.schoolTimezone
            });

            return ApiResponse.success(res, {
                fromDate: resolvedFromDate,
                toDate: upcoming.toDate,
                days,
                classes: upcoming.items,
                pagination: upcoming.pagination,
                sourceStatus: upcoming.sourceStatus
            });
        } catch (error) {
            return next(error);
        }
    };

    /**
     * GET /api/v1/teacher/dashboard/pending-work
     * Filtered, deduplicated and paginated teacher backlog.
     */
    const getPendingWorkDashboard = async (req, res, next) => {
        try {
            const { schoolId, teacherId } = getAuthenticatedContext(req);
            const {
                category,
                priority,
                page,
                limit
            } = req.validated.query;

            const pending = await service.getPendingTasks({
                schoolId,
                teacherId,
                category,
                priority,
                page,
                limit
            });

            return ApiResponse.success(res, {
                tasks: pending.tasks,
                metrics: pending.metrics,
                pagination: pending.pagination,
                sourceStatus: pending.sourceStatus
            });
        } catch (error) {
            return next(error);
        }
    };

    /**
     * GET /api/v1/teacher/dashboard/alerts
     * Filtered and paginated teacher notifications without mutating read state.
     */
    const getAlertsDashboard = async (req, res, next) => {
        try {
            const { schoolId, userId } = getAuthenticatedContext(req);
            const {
                unreadOnly,
                page,
                limit
            } = req.validated.query;

            const alerts = await service.getAlerts({
                schoolId,
                userId,
                unreadOnly: unreadOnly === "true",
                page,
                limit
            });

            return ApiResponse.success(res, {
                unreadCount: alerts.unreadCount,
                notifications: alerts.items,
                pagination: alerts.pagination,
                sourceStatus: alerts.sourceStatus
            });
        } catch (error) {
            return next(error);
        }
    };

    return {
        getDashboard,
        getSummaryDashboard,
        getTodayDashboard,
        getUpcomingDashboard,
        getPendingWorkDashboard,
        getAlertsDashboard
    };
};

const defaultController = createDashboardController();

export const getDashboard = defaultController.getDashboard;
export const getSummaryDashboard = defaultController.getSummaryDashboard;
export const getTodayDashboard = defaultController.getTodayDashboard;
export const getUpcomingDashboard = defaultController.getUpcomingDashboard;
export const getPendingWorkDashboard = defaultController.getPendingWorkDashboard;
export const getAlertsDashboard = defaultController.getAlertsDashboard;
