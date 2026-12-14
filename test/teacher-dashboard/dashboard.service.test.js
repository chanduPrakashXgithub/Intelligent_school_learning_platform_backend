import test from "node:test";
import assert from "node:assert/strict";

import { NotFoundError } from "../../src/core/errors/not-found.error.js";
import { createDashboardService } from "../../src/modules/teacher/services/teacher-dashboard.service.js";
import {
    getSchoolDate,
    addDaysIsoDate,
    resolveSafeTimezone,
    buildPaginationMeta
} from "../../src/modules/teacher/utils/teacher-dashboard.helpers.js";

const unavailable = {
    status: "UNAVAILABLE",
    data: null,
    reason: "UPSTREAM_MODULE_NOT_IMPLEMENTED"
};

const createRepositoryMocks = (overrides = {}) => ({
    getTeacherProfileAndSchool: async () => ({
        teacherId: 3,
        teacherName: "Pilot Teacher",
        teacherEmail: "teacher@pilotschool.example",
        schoolId: 1,
        schoolName: "Pilot School",
        schoolCode: "PILOT-001",
        schoolTimezone: "Asia/Kolkata"
    }),

    getActiveAcademicYear: async () => ({
        academicYearId: 1,
        academicYearName: "2026-2027",
        startDate: "2026-06-01",
        endDate: "2027-05-31"
    }),

    getTeacherAssignedSections: async () => [
        {
            sectionId: 1,
            sectionName: "A",
            classId: 1,
            className: "Class 1",
            academicYearId: 1
        }
    ],

    ...overrides
});

const createUnavailableAdapterMocks = (overrides = {}) => ({
    getDailySchedule: async () => unavailable,
    getUpcomingSchedule: async () => unavailable,
    getTodayMetrics: async () => unavailable,
    getTodaySessionMetrics: async () => unavailable,
    getLessonMetrics: async () => unavailable,
    getRecentDrafts: async () => unavailable,
    getGradingMetrics: async () => unavailable,
    getPendingGradingTasks: async () => unavailable,
    getUnreadCount: async () => unavailable,
    getRecentAlerts: async () => unavailable,
    resolveDashboardPreferences: async () => ({
        status: "DEFERRED",
        data: {
            layoutMode: "STANDARD",
            visibleWidgets: [
                "SUMMARY",
                "TODAY_CLASSES",
                "UPCOMING_CLASSES",
                "PENDING_WORK",
                "ALERTS",
                "QUICK_ACTIONS"
            ],
            defaultUpcomingDays: 7,
            compactMode: false
        }
    }),
    ...overrides
});

test(
    "assembleDashboard returns teacher context when all upstream modules are unavailable",
    async () => {
        const service = createDashboardService({
            repository: createRepositoryMocks(),
            adapters: createUnavailableAdapterMocks()
        });

        const result = await service.assembleDashboard({
            schoolId: "1",
            teacherId: "3",
            userId: "3",
            date: "2026-11-23"
        });

        assert.deepEqual(result.teacher, {
            id: "3",
            name: "Pilot Teacher",
            email: "teacher@pilotschool.example"
        });

        assert.equal(result.schoolTimezone, "Asia/Kolkata");

        assert.deepEqual(result.academicYear, {
            id: "1",
            name: "2026-2027"
        });

        assert.deepEqual(result.summary, {
            todayClasses: null,
            completedClasses: null,
            upcomingClasses: null,
            pendingTasks: null,
            unreadNotifications: null,
            draftLessons: null,
            pendingGrading: null
        });

        assert.deepEqual(result.todayClasses, []);
        assert.deepEqual(result.upcomingClasses, []);
        assert.deepEqual(result.tasks, []);
        assert.deepEqual(result.notifications, []);
        assert.equal(result.quickActions.length, 4);
        assert.equal(result.quickActions.find((a) => a.key === "START_LIVE_CLASS")?.enabled, true);
        assert.equal(result.preferences.layoutMode, "STANDARD");

        assert.deepEqual(result.sources, {
            timetable: "UNAVAILABLE",
            teachingStudio: "UNAVAILABLE",
            assessment: "UNAVAILABLE",
            notifications: "UNAVAILABLE"
        });

        assert.ok(result.generatedAt);
        assert.ok(Number.isFinite(Date.parse(result.generatedAt)));
    }
);

test(
    "assembleDashboard disables section-bound quickActions when teacher has 0 assigned sections",
    async () => {
        const service = createDashboardService({
            repository: createRepositoryMocks({
                getTeacherAssignedSections: async () => []
            }),
            adapters: createUnavailableAdapterMocks()
        });

        const result = await service.assembleDashboard({
            schoolId: "1",
            teacherId: "3",
            userId: "3",
            date: "2026-11-23"
        });

        assert.equal(result.quickActions.find((a) => a.key === "PREPARE_LESSON")?.enabled, true);
        assert.equal(result.quickActions.find((a) => a.key === "VIEW_TIMETABLE")?.enabled, true);
        assert.equal(result.quickActions.find((a) => a.key === "START_LIVE_CLASS")?.enabled, false);
        assert.equal(result.quickActions.find((a) => a.key === "REVIEW_GRADING")?.enabled, false);
    }
);

test(
    "a rejected notification operation does not crash dashboard aggregation",
    async () => {
        let receivedNotificationUserId = null;

        const adapters = createUnavailableAdapterMocks({
            getDailySchedule: async () => [
                {
                    scheduleId: "schedule-1",
                    subject: "Math",
                    class: "Class 1",
                    section: "A",
                    startsAt: "2026-11-23T09:00:00.000Z"
                }
            ],
            getUpcomingSchedule: async () => [
                {
                    scheduleId: "schedule-2",
                    subject: "Math",
                    class: "Class 1",
                    section: "A",
                    startsAt: "2026-11-24T09:00:00.000Z"
                }
            ],
            getTodayMetrics: async () => ({
                todayClasses: 2,
                upcomingClasses: 1
            }),
            getTodaySessionMetrics: async () => ({
                completedClasses: 1
            }),
            getLessonMetrics: async () => ({
                draftLessons: 2,
                publishedLessons: 1
            }),
            getRecentDrafts: async () => [],
            getGradingMetrics: async () => ({
                pendingGrading: 3
            }),
            getPendingGradingTasks: async () => [
                {
                    publicId: "grading-1",
                    title: "Grade Mathematics Assessment",
                    category: "ASSESSMENT_GRADING",
                    sourceModule: "ASSESSMENT",
                    dueAt: null,
                    priority: "HIGH",
                    status: "OPEN",
                    actionPath: "/teacher/assessments/1/submissions"
                }
            ],
            getUnreadCount: async (schoolId, userId) => {
                receivedNotificationUserId = userId;
                return 4;
            },
            getRecentAlerts: async () => {
                throw new Error("Notification service unavailable");
            }
        });

        const service = createDashboardService({
            repository: createRepositoryMocks(),
            adapters
        });

        const result = await service.assembleDashboard({
            schoolId: "1",
            teacherId: "3",
            userId: "99",
            date: "2026-11-23"
        });

        assert.equal(receivedNotificationUserId, "99");
        assert.equal(result.summary.todayClasses, 2);
        assert.equal(result.summary.completedClasses, 1);
        assert.equal(result.summary.upcomingClasses, 1);
        assert.equal(result.summary.draftLessons, 2);
        assert.equal(result.summary.pendingGrading, 3);
        assert.equal(result.summary.pendingTasks, 5);
        assert.equal(result.summary.unreadNotifications, 4);

        assert.equal(result.sources.timetable, "SUCCESS");
        assert.equal(result.sources.teachingStudio, "SUCCESS");
        assert.equal(result.sources.assessment, "SUCCESS");
        assert.equal(result.sources.notifications, "PARTIAL");

        assert.deepEqual(result.notifications, []);
        assert.equal(result.tasks.length, 1);
    }
);

test(
    "assembleDashboard throws NotFoundError when mandatory teacher context is missing",
    async () => {
        const repository = createRepositoryMocks({
            getTeacherProfileAndSchool: async () => null
        });

        const service = createDashboardService({
            repository,
            adapters: createUnavailableAdapterMocks()
        });

        await assert.rejects(
            service.assembleDashboard({
                schoolId: "1",
                teacherId: "999",
                date: "2026-11-23"
            }),
            (err) =>
                err instanceof NotFoundError &&
                err.statusCode === 404 &&
                /Authenticated teacher context could not be resolved/.test(err.message)
        );
    }
);

test(
    "getTodaySchedule excludes CANCELLED and inactive slots, sorts chronologically, and strips unknown columns",
    async () => {
        const service = createDashboardService({
            repository: createRepositoryMocks(),
            adapters: createUnavailableAdapterMocks({
                getDailySchedule: async () => [
                    {
                        scheduleId: "slot-late",
                        subjectName: "Science",
                        className: "Class 5",
                        sectionName: "A",
                        startsAt: "2026-12-09T11:00:00Z",
                        internalSecretColumn: "do-not-expose"
                    },
                    {
                        scheduleId: "slot-cancelled",
                        subjectName: "History",
                        scheduleStatus: "CANCELLED",
                        startsAt: "2026-12-09T09:00:00Z"
                    },
                    {
                        scheduleId: "slot-inactive",
                        subjectName: "Art",
                        isActive: false,
                        startsAt: "2026-12-09T08:00:00Z"
                    },
                    {
                        scheduleId: "slot-early",
                        subjectName: "Math",
                        className: "Class 5",
                        sectionName: "A",
                        roomName: "Room 101",
                        startsAt: "2026-12-09T08:30:00Z",
                        endsAt: "2026-12-09T09:15:00Z"
                    }
                ],
                getTodayMetrics: async () => ({
                    todayClasses: 2,
                    upcomingClasses: 2
                })
            })
        });

        const result = await service.getTodaySchedule({
            schoolId: "1",
            teacherId: "3",
            date: "2026-12-09",
            schoolTimezone: "Asia/Kolkata"
        });

        assert.equal(result.items.length, 2);
        assert.equal(result.items[0].scheduleId, "slot-early");
        assert.equal(result.items[1].scheduleId, "slot-late");
        assert.equal("internalSecretColumn" in result.items[1], false);
    }
);

test(
    "getPendingTasks filters category/priority BEFORE slicing, deduplicates items, and sanitizes grading tasks & actionPaths",
    async () => {
        const sixtyDrafts = Array.from({ length: 60 }, (_, idx) => ({
            id: `draft-${idx + 1}`,
            title: `Draft Lesson ${idx + 1}`,
            priority: "LOW"
        }));

        const gradingTasks = [
            {
                publicId: "grade-1",
                title: "Grade Algebra Quiz",
                priority: "HIGH",
                dueAt: "2026-12-10T10:00:00Z",
                actionPath: "https://evil.example/phish",
                studentEmail: "secret.student@school.example"
            },
            {
                publicId: "grade-1",
                title: "Grade Algebra Quiz Duplicate",
                priority: "HIGH"
            },
            {
                publicId: "grade-2",
                title: "Grade Geometry Worksheet",
                priority: "HIGH",
                dueAt: "2026-12-09T10:00:00Z",
                actionPath: "/teacher/assessments/42/submissions"
            }
        ];

        const service = createDashboardService({
            repository: createRepositoryMocks(),
            adapters: createUnavailableAdapterMocks({
                getLessonMetrics: async () => ({ draftLessons: 60 }),
                getRecentDrafts: async () => sixtyDrafts,
                getGradingMetrics: async () => ({ pendingGrading: 2 }),
                getPendingGradingTasks: async () => gradingTasks
            })
        });

        // Previously limit:50 truncated grading tasks after 60 drafts!
        const filtered = await service.getPendingTasks({
            schoolId: "1",
            teacherId: "3",
            category: "ASSESSMENT_GRADING",
            priority: "HIGH",
            page: 1,
            limit: 10
        });

        assert.equal(filtered.tasks.length, 2);
        assert.equal(filtered.pagination.total, 2);
        assert.equal(filtered.tasks[0].publicId, "grade-2"); // earlier dueAt
        assert.equal(filtered.tasks[0].actionPath, "/teacher/assessments/42/submissions");
        assert.equal(filtered.tasks[1].publicId, "grade-1");
        assert.equal(filtered.tasks[1].actionPath, "/teacher/assessments/grading"); // unsafe URL sanitized
        assert.equal("studentEmail" in filtered.tasks[1], false);
        assert.equal(filtered.metrics.draftLessons, 60);
        assert.equal(filtered.metrics.pendingGrading, 2);

        // Unfiltered sorts HIGH grading before LOW drafts across full dataset
        const mixed = await service.getPendingTasks({
            schoolId: "1",
            teacherId: "3",
            page: 1,
            limit: 20
        });
        assert.equal(mixed.pagination.total, 62);
        assert.equal(mixed.tasks[0].publicId, "grade-2");
        assert.equal(mixed.tasks[2].category, "LESSON_PREPARATION");
        assert.equal(mixed.tasks[2].actionPath, "/teacher/studio/lessons/draft-1");
    }
);

test(
    "getAlerts respects unreadOnly=false vs unreadOnly=true, supports >20 pagination, and does not mutate read status",
    async () => {
        const mixedAlerts = Array.from({ length: 25 }, (_, i) => ({
            id: `alert-${i + 1}`,
            title: `Alert ${i + 1}`,
            category: "SYSTEM",
            priority: "INFO",
            isRead: i % 2 === 0, // 13 read, 12 unread
            createdAt: "2026-12-09T08:00:00Z",
            internalSecret: "hidden"
        }));

        const service = createDashboardService({
            repository: createRepositoryMocks(),
            adapters: createUnavailableAdapterMocks({
                getUnreadCount: async () => 12,
                getRecentAlerts: async () => mixedAlerts
            })
        });

        const allPage1 = await service.getAlerts({
            schoolId: "1",
            userId: "3",
            unreadOnly: false,
            page: 1,
            limit: 25
        });

        assert.equal(allPage1.items.length, 25);
        assert.equal(allPage1.pagination.total, 25);
        assert.equal(allPage1.items.some((a) => a.isRead === true), true);
        assert.equal("internalSecret" in allPage1.items[0], false);

        const unreadOnlyRes = await service.getAlerts({
            schoolId: "1",
            userId: "3",
            unreadOnly: true,
            page: 2,
            limit: 5
        });

        assert.equal(unreadOnlyRes.pagination.total, 12);
        assert.equal(unreadOnlyRes.pagination.totalPages, 3);
        assert.equal(unreadOnlyRes.pagination.hasNextPage, true);
        assert.equal(unreadOnlyRes.pagination.hasPreviousPage, true);
        assert.equal(unreadOnlyRes.items.length, 5);
        assert.equal(unreadOnlyRes.items.every((a) => a.isRead === false), true);
    }
);

test(
    "getDashboardSummary queries count metrics without fetching heavy schedule/task/alert arrays",
    async () => {
        const listCalls = [];

        const service = createDashboardService({
            repository: createRepositoryMocks(),
            adapters: createUnavailableAdapterMocks({
                getDailySchedule: async () => {
                    listCalls.push("getDailySchedule");
                    return [];
                },
                getUpcomingSchedule: async () => {
                    listCalls.push("getUpcomingSchedule");
                    return [];
                },
                getRecentDrafts: async () => {
                    listCalls.push("getRecentDrafts");
                    return [];
                },
                getPendingGradingTasks: async () => {
                    listCalls.push("getPendingGradingTasks");
                    return [];
                },
                getRecentAlerts: async () => {
                    listCalls.push("getRecentAlerts");
                    return [];
                },
                getTodayMetrics: async () => ({ todayClasses: 3, upcomingClasses: 1 }),
                getTodaySessionMetrics: async () => ({ completedClasses: 2 }),
                getLessonMetrics: async () => ({ draftLessons: 4 }),
                getGradingMetrics: async () => ({ pendingGrading: 5 }),
                getUnreadCount: async () => 6
            })
        });

        const summary = await service.getDashboardSummary({
            schoolId: "1",
            teacherId: "3",
            userId: "3",
            date: "2026-12-09"
        });

        assert.deepEqual(listCalls, []);
        assert.deepEqual(summary.summary, {
            todayClasses: 3,
            completedClasses: 2,
            upcomingClasses: 1,
            pendingTasks: 9,
            unreadNotifications: 6,
            draftLessons: 4,
            pendingGrading: 5
        });
    }
);

test(
    "timezone and calendar helpers resolve school midnight boundaries, DST dates, invalid timezones, and empty pagination cleanly",
    () => {
        // UTC 2026-12-10 03:00 -> 2026-12-09 22:00 EST vs 2026-12-10 08:30 IST
        const utcInstant = new Date("2026-12-10T03:00:00.000Z");
        assert.equal(getSchoolDate("America/New_York", utcInstant), "2026-12-09");
        assert.equal(getSchoolDate("Asia/Kolkata", utcInstant), "2026-12-10");

        // Invalid IANA timezone falls back cleanly instead of throwing RangeError
        assert.equal(resolveSafeTimezone("Invalid/Timezone_XYZ"), "Asia/Kolkata");

        // UTC calendar date addition across month, year, and leap boundaries
        assert.equal(addDaysIsoDate("2026-12-30", 6), "2027-01-05");
        assert.equal(addDaysIsoDate("2024-02-28", 1), "2024-02-29");

        // BUG-TD-07: Empty pages never report hasPreviousPage=true
        assert.deepEqual(buildPaginationMeta(0, 5, 20), {
            page: 5,
            limit: 20,
            total: 0,
            totalPages: 0,
            hasNextPage: false,
            hasPreviousPage: false
        });
    }
);
