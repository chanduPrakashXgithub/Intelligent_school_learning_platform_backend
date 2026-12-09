
import {
    getTeacherProfileAndSchool,
    getActiveAcademicYear,
    getTeacherAssignedSections
} from "./dashboard.repository.js";

import {
    getDailySchedule,
    getUpcomingSchedule as fetchUpcomingSchedule,
    getTodayMetrics
} from "./adapters/timetable.adapter.js";

import {
    getLessonMetrics,
    getRecentDrafts
} from "./adapters/studio.adapter.js";

import {
    getGradingMetrics,
    getPendingGradingTasks
} from "./adapters/assessment.adapter.js";

import {
    getUnreadCount,
    getRecentAlerts
} from "./adapters/notification.adapter.js";

const DEFAULT_TIMEZONE = "Asia/Kolkata";

const getSchoolDate = (timeZone, date = new Date()) => {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }).formatToParts(date);

    const values = Object.fromEntries(
        parts.map(({ type, value }) => [type, value])
    );

    return `${values.year}-${values.month}-${values.day}`;
};

/**
 * Returns null for rejected promises and explicitly unavailable adapters.
 * Supports both raw adapter values and { status, data } adapter results.
 */
const getAvailableValue = (result) => {
    if (result.status === "rejected") {
        return null;
    }

    const value = result.value;

    if (
        value &&
        typeof value === "object" &&
        value.status === "UNAVAILABLE"
    ) {
        return null;
    }

    if (
        value &&
        typeof value === "object" &&
        value.status === "PARTIAL"
    ) {
        return value.data ?? null;
    }

    if (
        value &&
        typeof value === "object" &&
        Object.hasOwn(value, "data")
    ) {
        return value.data;
    }

    return value;
};

const getOperationStatus = (result) => {
    if (result.status === "rejected") {
        return "UNAVAILABLE";
    }

    const value = result.value;

    if (value?.status === "UNAVAILABLE") {
        return "UNAVAILABLE";
    }

    if (value?.status === "PARTIAL") {
        return "PARTIAL";
    }

    return "SUCCESS";
};

/**
 * Combines statuses for operations belonging to the same source.
 *
 * All unavailable -> UNAVAILABLE
 * All successful  -> SUCCESS
 * Mixed results   -> PARTIAL
 */
const combineSourceStatuses = (statuses) => {
    if (statuses.every((status) => status === "UNAVAILABLE")) {
        return "UNAVAILABLE";
    }

    if (statuses.every((status) => status === "SUCCESS")) {
        return "SUCCESS";
    }

    return "PARTIAL";
};

const getArray = (value) => {
    if (Array.isArray(value)) {
        return value;
    }

    if (Array.isArray(value?.items)) {
        return value.items;
    }

    if (Array.isArray(value?.tasks)) {
        return value.tasks;
    }

    return [];
};

const getNumber = (value, key) => {
    if (
        value &&
        typeof value[key] === "number" &&
        Number.isFinite(value[key])
    ) {
        return value[key];
    }

    return null;
};

/**
 * Only include draft records that contain enough identity and display
 * information to form a normalized task.
 *
 * actionPath is a fixed internal route, never supplied by an adapter.
 */
const normalizeDraftTasks = (drafts) => {
    return drafts
        .filter((draft) => draft?.id != null && draft?.title)
        .map((draft) => ({
            publicId: String(draft.publicId ?? draft.id),
            title: draft.title,
            category: "LESSON_PREPARATION",
            sourceModule: "TEACHING_STUDIO",
            dueAt: draft.dueAt ?? null,
            priority: draft.priority ?? "MEDIUM",
            status: "OPEN",
            actionPath: "/teacher/studio/create"
        }));
};

const getMetricIfAvailable = (sourceStatus, value, key) => {
    if (sourceStatus === "UNAVAILABLE") {
        return null;
    }

    return getNumber(value, key);
};

/**
 * Dependency injection makes the service independently testable.
 * Production uses the real repository and adapter implementations.
 */
export const createDashboardService = (dependencies = {}) => {
    const repository = {
        getTeacherProfileAndSchool,
        getActiveAcademicYear,
        getTeacherAssignedSections,
        ...dependencies.repository
    };

    const adapters = {
        getDailySchedule,
        getUpcomingSchedule: fetchUpcomingSchedule,
        getTodayMetrics,
        getLessonMetrics,
        getRecentDrafts,
        getGradingMetrics,
        getPendingGradingTasks,
        getUnreadCount,
        getRecentAlerts,
        ...dependencies.adapters
    };

    /**
     * Load mandatory local context.
     *
     * The authenticated teacher and school IDs must be passed by
     * the controller from req.user and req.context.
     */
    const getTeacherBaseContext = async ({
        schoolId,
        teacherId,
        date
    }) => {
        const [profile, academicYear] = await Promise.all([
            repository.getTeacherProfileAndSchool(schoolId, teacherId),
            repository.getActiveAcademicYear(schoolId)
        ]);

        if (!profile) {
            throw new Error(
                "Authenticated teacher context could not be resolved"
            );
        }

        const schoolTimezone = DEFAULT_TIMEZONE;
        const resolvedDate = date ?? getSchoolDate(schoolTimezone);

        const assignedSections = academicYear
            ? await repository.getTeacherAssignedSections(
                schoolId,
                teacherId,
                academicYear.academicYearId,
                resolvedDate
            )
            : [];

        return {
            teacher: {
                id: String(profile.teacherId),
                name: profile.teacherName,
                email: profile.teacherEmail
            },
            schoolTimezone,
            academicYear: academicYear
                ? {
                    id: String(academicYear.academicYearId),
                    name: academicYear.academicYearName
                }
                : null,
            assignedSections,
            resolvedDate
        };
    };

    /**
     * Today's timetable and timetable metrics.
     */
    const getTodaySchedule = async ({
        schoolId,
        teacherId,
        date
    }) => {
        const results = await Promise.allSettled([
            adapters.getDailySchedule(schoolId, teacherId, date),
            adapters.getTodayMetrics(schoolId, teacherId, date)
        ]);

        const [scheduleResult, metricsResult] = results;

        const schedule = getAvailableValue(scheduleResult);
        const metrics = getAvailableValue(metricsResult);

        return {
            items: getArray(schedule),
            metrics,
            sourceStatus: combineSourceStatuses(
                results.map(getOperationStatus)
            )
        };
    };

    /**
     * Upcoming timetable occurrences.
     */
    const getUpcomingSchedule = async ({
        schoolId,
        teacherId,
        fromDate,
        days
    }) => {
        const result = await Promise.allSettled([
            adapters.getUpcomingSchedule(
                schoolId,
                teacherId,
                fromDate,
                days
            )
        ]);

        const value = getAvailableValue(result[0]);

        return {
            items: getArray(value),
            sourceStatus: getOperationStatus(result[0])
        };
    };

    /**
     * Combine Teaching Studio drafts and assessment grading tasks.
     */
    const getPendingTasks = async ({
        schoolId,
        teacherId,
        limit
    }) => {
        const results = await Promise.allSettled([
            adapters.getLessonMetrics(schoolId, teacherId),
            adapters.getRecentDrafts(schoolId, teacherId, limit),
            adapters.getGradingMetrics(schoolId, teacherId),
            adapters.getPendingGradingTasks(schoolId, teacherId, limit)
        ]);

        const [
            lessonMetricsResult,
            draftsResult,
            gradingMetricsResult,
            gradingTasksResult
        ] = results;

        const lessonMetrics = getAvailableValue(lessonMetricsResult);
        const drafts = getAvailableValue(draftsResult);
        const gradingMetrics = getAvailableValue(gradingMetricsResult);
        const gradingTasks = getAvailableValue(gradingTasksResult);

        const teachingStudioStatus = combineSourceStatuses([
            getOperationStatus(lessonMetricsResult),
            getOperationStatus(draftsResult)
        ]);

        const assessmentStatus = combineSourceStatuses([
            getOperationStatus(gradingMetricsResult),
            getOperationStatus(gradingTasksResult)
        ]);

        const tasks = [
            ...normalizeDraftTasks(getArray(drafts)),
            ...getArray(gradingTasks)
        ].slice(0, limit);

        const sourceStatus = combineSourceStatuses([
            teachingStudioStatus,
            assessmentStatus
        ]);

        const metrics = {
            draftLessons: getMetricIfAvailable(
                teachingStudioStatus,
                lessonMetrics,
                "draftLessons"
            ),
            pendingGrading: getMetricIfAvailable(
                assessmentStatus,
                gradingMetrics,
                "pendingGrading"
            )
        };

        return {
            tasks,
            lessonMetrics,
            gradingMetrics,
            teachingStudioStatus,
            assessmentStatus,
            sourceStatus,
            metrics
        };
    };

    /**
     * Fetch unread notification count and recent alerts.
     */
    const getAlerts = async ({
        schoolId,
        userId,
        limit
    }) => {
        const results = await Promise.allSettled([
            adapters.getUnreadCount(schoolId, userId),
            adapters.getRecentAlerts(schoolId, userId, limit)
        ]);

        const [countResult, alertsResult] = results;

        const unreadCount = getAvailableValue(countResult);
        const alerts = getAvailableValue(alertsResult);

        return {
            unreadCount:
                typeof unreadCount === "number" ? unreadCount : null,
            items: getArray(alerts),
            sourceStatus: combineSourceStatuses(
                results.map(getOperationStatus)
            )
        };
    };

    /**
     * Main dashboard aggregation function.
     */
    const assembleDashboard = async ({
        schoolId,
        teacherId,
        date,
        upcomingDays = 7,
        taskLimit = 10,
        notificationLimit = 5
    }) => {
        // Step 1: Base context is mandatory.
        const context = await getTeacherBaseContext({
            schoolId,
            teacherId,
            date
        });

        const resolvedDate = context.resolvedDate;

        // Step 2: Run independent dashboard features in parallel.
        const results = await Promise.allSettled([
            getTodaySchedule({
                schoolId,
                teacherId,
                date: resolvedDate
            }),
            getUpcomingSchedule({
                schoolId,
                teacherId,
                fromDate: resolvedDate,
                days: upcomingDays
            }),
            getPendingTasks({
                schoolId,
                teacherId,
                limit: taskLimit
            }),
            getAlerts({
                schoolId,
                userId: teacherId,
                limit: notificationLimit
            })
        ]);

        const [
            todayResult,
            upcomingResult,
            pendingResult,
            alertsResult
        ] = results;

        // Step 3: Convert failed feature fetchers into safe fallbacks.
        const today =
            todayResult.status === "fulfilled"
                ? todayResult.value
                : {
                    items: [],
                    metrics: null,
                    sourceStatus: "UNAVAILABLE"
                };

        const upcoming =
            upcomingResult.status === "fulfilled"
                ? upcomingResult.value
                : {
                    items: [],
                    sourceStatus: "UNAVAILABLE"
                };

        const pending =
            pendingResult.status === "fulfilled"
                ? pendingResult.value
                : {
                    tasks: [],
                    lessonMetrics: null,
                    gradingMetrics: null,
                    teachingStudioStatus: "UNAVAILABLE",
                    assessmentStatus: "UNAVAILABLE"
                };

        const alerts =
            alertsResult.status === "fulfilled"
                ? alertsResult.value
                : {
                    unreadCount: null,
                    items: [],
                    sourceStatus: "UNAVAILABLE"
                };

        // Step 4: Derive source health.
        const timetableStatus = combineSourceStatuses([
            today.sourceStatus,
            upcoming.sourceStatus
        ]);

        const sources = {
            timetable: timetableStatus,
            teachingStudio: pending.teachingStudioStatus,
            assessment: pending.assessmentStatus,
            notifications: alerts.sourceStatus
        };

        // Step 5: Derive metrics without confusing unavailable with zero.
        const todayClasses = getMetricIfAvailable(
            today.sourceStatus,
            today.metrics,
            "todayClasses"
        );

        const upcomingClasses = getMetricIfAvailable(
            today.sourceStatus,
            today.metrics,
            "upcomingClasses"
        );

        const draftLessons = getMetricIfAvailable(
            sources.teachingStudio,
            pending.lessonMetrics,
            "draftLessons"
        );

        const pendingGrading = getMetricIfAvailable(
            sources.assessment,
            pending.gradingMetrics,
            "pendingGrading"
        );

        const unreadNotifications =
            alerts.sourceStatus === "UNAVAILABLE"
                ? null
                : alerts.unreadCount;

        // Pending tasks is a combined metric. If either source is unavailable,
        // we cannot claim that the total is complete.
        const pendingTasks =
            draftLessons !== null && pendingGrading !== null
                ? draftLessons + pendingGrading
                : null;

        // completedClasses belongs to the Live Classroom domain.
        // No Live Classroom adapter exists in the current implementation.
        const completedClasses = null;

        // Step 6: Return the dashboard data payload.
        return {
            teacher: context.teacher,
            schoolTimezone: context.schoolTimezone,
            academicYear: context.academicYear,

            summary: {
                todayClasses,
                completedClasses,
                upcomingClasses,
                pendingTasks,
                unreadNotifications,
                draftLessons,
                pendingGrading
            },

            todayClasses: today.items,
            upcomingClasses: upcoming.items,
            tasks: pending.tasks,
            notifications: alerts.items,

            generatedAt: new Date().toISOString(),

            sources
        };
    };

    return {
        getTeacherBaseContext,
        getTodaySchedule,
        getUpcomingSchedule,
        getPendingTasks,
        getAlerts,
        assembleDashboard
    };
};

// Production service instance.
const dashboardService = createDashboardService();

export const getTeacherBaseContext =
    dashboardService.getTeacherBaseContext;

export const getTodaySchedule =
    dashboardService.getTodaySchedule;

export const getUpcomingSchedule =
    dashboardService.getUpcomingSchedule;

export const getPendingTasks =
    dashboardService.getPendingTasks;

export const getAlerts =
    dashboardService.getAlerts;

export const assembleDashboard =
    dashboardService.assembleDashboard;
