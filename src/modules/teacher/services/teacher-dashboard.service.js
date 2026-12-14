import { NotFoundError } from "../../../core/errors/not-found.error.js";

import {
    getTeacherProfileAndSchool,
    getActiveAcademicYear,
    getTeacherAssignedSections
} from "../repositories/teacher-dashboard.repository.js";

import {
    getDailySchedule,
    getUpcomingSchedule as fetchUpcomingSchedule,
    getTodayMetrics
} from "../adapters/timetable.adapter.js";

import {
    getLessonMetrics,
    getRecentDrafts
} from "../adapters/studio.adapter.js";

import {
    getGradingMetrics,
    getPendingGradingTasks
} from "../adapters/assessment.adapter.js";

import {
    getUnreadCount,
    getRecentAlerts
} from "../adapters/notification.adapter.js";

import {
    getTodaySessionMetrics
} from "../adapters/classroom.adapter.js";

import {
    resolveDashboardPreferences,
    validateDashboardPreferences,
    DEFAULT_DASHBOARD_PREFERENCES
} from "../adapters/preferences.adapter.js";

import {
    DEFAULT_TIMEZONE,
    resolveSafeTimezone,
    getSchoolDate,
    addDaysIsoDate,
    buildPaginationMeta,
    paginateItems,
    normalizeScheduleItems,
    normalizeDraftTasks,
    normalizeGradingTasks,
    deduplicateAndSortTasks,
    normalizeAlertItems,
    buildQuickActions
} from "../utils/teacher-dashboard.helpers.js";

export { DEFAULT_TIMEZONE };

const getAvailableValue = (result) => {
    if (result.status === "rejected") {
        return null;
    }

    const value = result.value;

    if (
        value &&
        typeof value === "object" &&
        (value.status === "UNAVAILABLE" || value.status === "DEFERRED")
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

const hasExplicitTotal = (value) => {
    return (
        value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        typeof value.total === "number" &&
        Number.isFinite(value.total) &&
        value.total >= 0
    );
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

const getMetricIfAvailable = (sourceStatus, value, key) => {
    if (sourceStatus === "UNAVAILABLE") {
        return null;
    }

    return getNumber(value, key);
};

const formatTeacherProfile = (profile) => ({
    id: String(profile.teacherId),
    name: profile.teacherName,
    email: profile.teacherEmail
});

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
        getTodaySessionMetrics,
        resolveDashboardPreferences,
        ...dependencies.adapters
    };

    /**
     * Lightweight teacher + school timezone context without loading full
     * academic year or section assignments when unnecessary (e.g., /upcoming).
     */
    const getTeacherDateContext = async ({
        schoolId,
        teacherId,
        date
    }) => {
        const profile = await repository.getTeacherProfileAndSchool(
            schoolId,
            teacherId
        );

        if (!profile) {
            throw new NotFoundError(
                "Authenticated teacher context could not be resolved"
            );
        }

        const schoolTimezone = resolveSafeTimezone(profile.schoolTimezone);
        const resolvedDate = date ?? getSchoolDate(schoolTimezone);

        return {
            teacher: formatTeacherProfile(profile),
            schoolTimezone,
            resolvedDate
        };
    };

    /**
     * Load mandatory local teacher, school timezone, academic year & sections.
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
            throw new NotFoundError(
                "Authenticated teacher context could not be resolved"
            );
        }

        const schoolTimezone = resolveSafeTimezone(profile.schoolTimezone);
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
            teacher: formatTeacherProfile(profile),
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
     * Today's timetable and session completion metrics.
     */
    const getTodaySchedule = async ({
        schoolId,
        teacherId,
        date,
        schoolTimezone = DEFAULT_TIMEZONE
    }) => {
        const results = await Promise.allSettled([
            adapters.getDailySchedule(schoolId, teacherId, date),
            adapters.getTodayMetrics(schoolId, teacherId, date),
            adapters.getTodaySessionMetrics(schoolId, teacherId, date)
        ]);

        const [scheduleResult, metricsResult, sessionMetricsResult] = results;

        const schedule = getAvailableValue(scheduleResult);
        const metrics = getAvailableValue(metricsResult);
        const sessionMetrics = getAvailableValue(sessionMetricsResult);

        const normalizedItems = normalizeScheduleItems(
            getArray(schedule),
            schoolTimezone
        );

        const timetableStatuses = [
            getOperationStatus(scheduleResult),
            getOperationStatus(metricsResult)
        ];

        const classroomCompleted = getMetricIfAvailable(
            getOperationStatus(sessionMetricsResult),
            sessionMetrics,
            "completedClasses"
        );

        const mergedMetrics = metrics
            ? {
                ...metrics,
                completedClasses:
                    classroomCompleted !== null
                        ? classroomCompleted
                        : getNumber(metrics, "completedClasses")
            }
            : classroomCompleted !== null
                ? { completedClasses: classroomCompleted }
                : null;

        return {
            items: normalizedItems,
            metrics: mergedMetrics,
            completedClasses: classroomCompleted,
            sourceStatus: combineSourceStatuses(timetableStatuses)
        };
    };

    /**
     * Upcoming timetable occurrences with explicit date window and pagination.
     */
    const getUpcomingSchedule = async ({
        schoolId,
        teacherId,
        fromDate,
        days = 7,
        page = 1,
        limit = 20,
        schoolTimezone = DEFAULT_TIMEZONE
    }) => {
        const toDate = addDaysIsoDate(fromDate, days - 1);

        const [result] = await Promise.allSettled([
            adapters.getUpcomingSchedule(
                schoolId,
                teacherId,
                fromDate,
                days,
                { toDate, page, limit }
            )
        ]);

        const sourceStatus = getOperationStatus(result);
        const value = getAvailableValue(result);
        const normalized = normalizeScheduleItems(
            getArray(value),
            schoolTimezone
        );

        const paged = hasExplicitTotal(value)
            ? {
                items: normalized,
                pagination: buildPaginationMeta(value.total, page, limit)
            }
            : paginateItems(normalized, page, limit);

        return {
            items: paged.items,
            total: paged.pagination.total,
            pagination: paged.pagination,
            toDate,
            sourceStatus
        };
    };

    /**
     * Combine, deduplicate, filter, sort and paginate Teaching Studio drafts
     * and assessment grading tasks without premature slicing.
     */
    const getPendingTasks = async ({
        schoolId,
        teacherId,
        category,
        priority,
        page = 1,
        limit = 20
    }) => {
        const includeDrafts = !category || category === "LESSON_PREPARATION";
        const includeGrading = !category || category === "ASSESSMENT_GRADING";

        const adapterOptions = { category, priority, page, limit };

        const [
            lessonMetricsResult,
            draftsResult,
            gradingMetricsResult,
            gradingTasksResult
        ] = await Promise.allSettled([
            adapters.getLessonMetrics(schoolId, teacherId),
            includeDrafts
                ? adapters.getRecentDrafts(
                    schoolId,
                    teacherId,
                    null,
                    adapterOptions
                )
                : Promise.resolve([]),
            adapters.getGradingMetrics(schoolId, teacherId),
            includeGrading
                ? adapters.getPendingGradingTasks(
                    schoolId,
                    teacherId,
                    null,
                    adapterOptions
                )
                : Promise.resolve([])
        ]);

        const lessonMetrics = getAvailableValue(lessonMetricsResult);
        const draftsValue = getAvailableValue(draftsResult);
        const gradingMetrics = getAvailableValue(gradingMetricsResult);
        const gradingValue = getAvailableValue(gradingTasksResult);

        const teachingStudioStatus = includeDrafts
            ? combineSourceStatuses([
                getOperationStatus(lessonMetricsResult),
                getOperationStatus(draftsResult)
            ])
            : getOperationStatus(lessonMetricsResult);

        const assessmentStatus = includeGrading
            ? combineSourceStatuses([
                getOperationStatus(gradingMetricsResult),
                getOperationStatus(gradingTasksResult)
            ])
            : getOperationStatus(gradingMetricsResult);

        const sourceStatus = combineSourceStatuses([
            teachingStudioStatus,
            assessmentStatus
        ]);

        const normalizedDrafts = includeDrafts
            ? normalizeDraftTasks(getArray(draftsValue))
            : [];
        const normalizedGrading = includeGrading
            ? normalizeGradingTasks(getArray(gradingValue))
            : [];

        let combined = deduplicateAndSortTasks([
            ...normalizedDrafts,
            ...normalizedGrading
        ]);

        if (category) {
            combined = combined.filter((task) => task.category === category);
        }

        if (priority) {
            combined = combined.filter((task) => task.priority === priority);
        }

        const singleSourcePrePaginated =
            category === "LESSON_PREPARATION" && hasExplicitTotal(draftsValue)
                ? {
                    items: combined,
                    pagination: buildPaginationMeta(draftsValue.total, page, limit)
                }
                : category === "ASSESSMENT_GRADING" && hasExplicitTotal(gradingValue)
                    ? {
                        items: combined,
                        pagination: buildPaginationMeta(gradingValue.total, page, limit)
                    }
                    : paginateItems(combined, page, limit);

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
            tasks: singleSourcePrePaginated.items,
            pagination: singleSourcePrePaginated.pagination,
            lessonMetrics,
            gradingMetrics,
            teachingStudioStatus,
            assessmentStatus,
            sourceStatus,
            metrics
        };
    };

    /**
     * Fetch unread notification count and paginated alerts without mutating state.
     */
    const getAlerts = async ({
        schoolId,
        userId,
        unreadOnly = true,
        page = 1,
        limit = 20
    }) => {
        const onlyUnread = unreadOnly !== false && unreadOnly !== "false";
        const adapterOptions = { unreadOnly: onlyUnread, page, limit };

        const results = await Promise.allSettled([
            adapters.getUnreadCount(schoolId, userId),
            adapters.getRecentAlerts(
                schoolId,
                userId,
                limit,
                adapterOptions
            )
        ]);

        const [countResult, alertsResult] = results;

        const unreadCount = getAvailableValue(countResult);
        const alertsValue = getAvailableValue(alertsResult);

        let notifications = normalizeAlertItems(getArray(alertsValue));

        if (onlyUnread) {
            notifications = notifications.filter(
                (notification) => notification.isRead === false
            );
        }

        const paginated = hasExplicitTotal(alertsValue)
            ? {
                items: notifications,
                pagination: buildPaginationMeta(alertsValue.total, page, limit)
            }
            : paginateItems(notifications, page, limit);

        return {
            unreadCount:
                typeof unreadCount === "number" ? unreadCount : null,
            items: paginated.items,
            pagination: paginated.pagination,
            sourceStatus: combineSourceStatuses(
                results.map(getOperationStatus)
            )
        };
    };

    /**
     * Consolidated dashboard assembly using Promise.allSettled resilience.
     */
    const assembleDashboard = async ({
        schoolId,
        teacherId,
        userId = teacherId,
        date,
        upcomingDays = 7,
        taskLimit = 10,
        notificationLimit = 5
    }) => {
        const context = await getTeacherBaseContext({
            schoolId,
            teacherId,
            date
        });

        const resolvedDate = context.resolvedDate;

        const [
            todayResult,
            upcomingResult,
            pendingResult,
            alertsResult,
            preferencesResult
        ] = await Promise.allSettled([
            getTodaySchedule({
                schoolId,
                teacherId,
                date: resolvedDate,
                schoolTimezone: context.schoolTimezone
            }),
            getUpcomingSchedule({
                schoolId,
                teacherId,
                fromDate: resolvedDate,
                days: upcomingDays,
                page: 1,
                limit: 20,
                schoolTimezone: context.schoolTimezone
            }),
            getPendingTasks({
                schoolId,
                teacherId,
                page: 1,
                limit: taskLimit
            }),
            getAlerts({
                schoolId,
                userId: userId ?? teacherId,
                unreadOnly: true,
                page: 1,
                limit: notificationLimit
            }),
            adapters.resolveDashboardPreferences(
                schoolId,
                userId ?? teacherId
            )
        ]);

        const today =
            todayResult.status === "fulfilled"
                ? todayResult.value
                : {
                    items: [],
                    metrics: null,
                    completedClasses: null,
                    sourceStatus: "UNAVAILABLE"
                };

        const upcoming =
            upcomingResult.status === "fulfilled"
                ? upcomingResult.value
                : {
                    items: [],
                    total: 0,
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

        const preferencesValue =
            preferencesResult.status === "fulfilled"
                ? preferencesResult.value?.data
                : null;
        const { preferences } = validateDashboardPreferences(
            preferencesValue ?? DEFAULT_DASHBOARD_PREFERENCES
        );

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

        const todayClasses = getMetricIfAvailable(
            today.sourceStatus,
            today.metrics,
            "todayClasses"
        );

        const upcomingClassesFromToday = getMetricIfAvailable(
            today.sourceStatus,
            today.metrics,
            "upcomingClasses"
        );
        const upcomingClasses =
            upcomingClassesFromToday !== null
                ? upcomingClassesFromToday
                : upcoming.sourceStatus !== "UNAVAILABLE"
                    ? upcoming.total
                    : null;

        const completedClasses =
            today.completedClasses ??
            getMetricIfAvailable(
                today.sourceStatus,
                today.metrics,
                "completedClasses"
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

        const pendingTasks =
            draftLessons !== null && pendingGrading !== null
                ? draftLessons + pendingGrading
                : null;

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
            quickActions: buildQuickActions(context.assignedSections.length > 0),
            preferences,

            generatedAt: new Date().toISOString(),

            sources
        };
    };

    /**
     * Lightweight KPI & source health summary endpoint support (Design Doc Sec 8.4).
     * Executes only count/metric operations without fetching full feed arrays.
     */
    const getDashboardSummary = async ({
        schoolId,
        teacherId,
        userId = teacherId,
        date
    }) => {
        const [profile, academicYear] = await Promise.all([
            repository.getTeacherProfileAndSchool(schoolId, teacherId),
            repository.getActiveAcademicYear(schoolId)
        ]);

        if (!profile) {
            throw new NotFoundError(
                "Authenticated teacher context could not be resolved"
            );
        }

        const schoolTimezone = resolveSafeTimezone(profile.schoolTimezone);
        const resolvedDate = date ?? getSchoolDate(schoolTimezone);
        const resolvedUserId = userId ?? teacherId;

        const [
            todayMetricsResult,
            sessionMetricsResult,
            lessonMetricsResult,
            gradingMetricsResult,
            unreadCountResult
        ] = await Promise.allSettled([
            adapters.getTodayMetrics(schoolId, teacherId, resolvedDate),
            adapters.getTodaySessionMetrics(schoolId, teacherId, resolvedDate),
            adapters.getLessonMetrics(schoolId, teacherId),
            adapters.getGradingMetrics(schoolId, teacherId),
            adapters.getUnreadCount(schoolId, resolvedUserId)
        ]);

        const timetableStatus = getOperationStatus(todayMetricsResult);
        const studioStatus = getOperationStatus(lessonMetricsResult);
        const assessmentStatus = getOperationStatus(gradingMetricsResult);
        const notificationsStatus = getOperationStatus(unreadCountResult);

        const todayMetrics = getAvailableValue(todayMetricsResult);
        const sessionMetrics = getAvailableValue(sessionMetricsResult);
        const lessonMetrics = getAvailableValue(lessonMetricsResult);
        const gradingMetrics = getAvailableValue(gradingMetricsResult);
        const unreadRaw = getAvailableValue(unreadCountResult);

        const todayClasses = getMetricIfAvailable(
            timetableStatus,
            todayMetrics,
            "todayClasses"
        );
        const upcomingClasses = getMetricIfAvailable(
            timetableStatus,
            todayMetrics,
            "upcomingClasses"
        );
        const completedClasses = getMetricIfAvailable(
            getOperationStatus(sessionMetricsResult),
            sessionMetrics,
            "completedClasses"
        ) ?? getMetricIfAvailable(
            timetableStatus,
            todayMetrics,
            "completedClasses"
        );
        const draftLessons = getMetricIfAvailable(
            studioStatus,
            lessonMetrics,
            "draftLessons"
        );
        const pendingGrading = getMetricIfAvailable(
            assessmentStatus,
            gradingMetrics,
            "pendingGrading"
        );
        const unreadNotifications =
            notificationsStatus === "UNAVAILABLE" ||
            typeof unreadRaw !== "number"
                ? null
                : unreadRaw;
        const pendingTasks =
            draftLessons !== null && pendingGrading !== null
                ? draftLessons + pendingGrading
                : null;

        return {
            teacher: formatTeacherProfile(profile),
            schoolTimezone,
            academicYear: academicYear
                ? {
                    id: String(academicYear.academicYearId),
                    name: academicYear.academicYearName
                }
                : null,
            date: resolvedDate,
            summary: {
                todayClasses,
                completedClasses,
                upcomingClasses,
                pendingTasks,
                unreadNotifications,
                draftLessons,
                pendingGrading
            },
            generatedAt: new Date().toISOString(),
            sources: {
                timetable: timetableStatus,
                teachingStudio: studioStatus,
                assessment: assessmentStatus,
                notifications: notificationsStatus
            }
        };
    };

    return {
        getTeacherDateContext,
        getTeacherBaseContext,
        getTodaySchedule,
        getUpcomingSchedule,
        getPendingTasks,
        getAlerts,
        assembleDashboard,
        getDashboardSummary
    };
};

const dashboardService = createDashboardService();

export const getTeacherDateContext = dashboardService.getTeacherDateContext;
export const getTeacherBaseContext = dashboardService.getTeacherBaseContext;
export const getTodaySchedule = dashboardService.getTodaySchedule;
export const getUpcomingSchedule = dashboardService.getUpcomingSchedule;
export const getPendingTasks = dashboardService.getPendingTasks;
export const getAlerts = dashboardService.getAlerts;
export const assembleDashboard = dashboardService.assembleDashboard;
export const getDashboardSummary = dashboardService.getDashboardSummary;
