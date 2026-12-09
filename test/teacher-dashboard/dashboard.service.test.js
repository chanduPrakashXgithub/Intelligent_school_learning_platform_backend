
import test from "node:test";
import assert from "node:assert/strict";

import {
    createDashboardService
} from "../../src/modules/teacher-dashboard/dashboard.service.js";

const unavailable = {
    status: "UNAVAILABLE",
    data: null,
    reason: "UPSTREAM_MODULE_NOT_IMPLEMENTED"
};

const createRepositoryMocks = () => ({
    getTeacherProfileAndSchool: async () => ({
        teacherId: 3,
        teacherName: "Pilot Teacher",
        teacherEmail: "teacher@pilotschool.example",
        schoolId: 1,
        schoolName: "Pilot School",
        schoolCode: "PILOT-001"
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
    ]
});

const createUnavailableAdapterMocks = () => ({
    getDailySchedule: async () => unavailable,
    getUpcomingSchedule: async () => unavailable,
    getTodayMetrics: async () => unavailable,

    getLessonMetrics: async () => unavailable,
    getRecentDrafts: async () => unavailable,

    getGradingMetrics: async () => unavailable,
    getPendingGradingTasks: async () => unavailable,

    getUnreadCount: async () => unavailable,
    getRecentAlerts: async () => unavailable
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
    "a rejected notification operation does not crash dashboard aggregation",
    async () => {
        const adapters = {
            ...createUnavailableAdapterMocks(),

            getDailySchedule: async () => [
                { scheduleId: "schedule-1" }
            ],

            getUpcomingSchedule: async () => [
                { scheduleId: "schedule-2" }
            ],

            getTodayMetrics: async () => ({
                todayClasses: 2,
                upcomingClasses: 1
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

            getUnreadCount: async () => 4,

            getRecentAlerts: async () => {
                throw new Error("Notification service unavailable");
            }
        };

        const service = createDashboardService({
            repository: createRepositoryMocks(),
            adapters
        });

        const result = await service.assembleDashboard({
            schoolId: "1",
            teacherId: "3",
            date: "2026-11-23"
        });

        assert.equal(result.summary.todayClasses, 2);
        assert.equal(result.summary.upcomingClasses, 1);
        assert.equal(result.summary.draftLessons, 2);
        assert.equal(result.summary.pendingGrading, 3);
        assert.equal(result.summary.pendingTasks, 5);
        assert.equal(result.summary.unreadNotifications, 4);

        assert.equal(result.sources.timetable, "SUCCESS");
        assert.equal(result.sources.teachingStudio, "SUCCESS");
        assert.equal(result.sources.assessment, "SUCCESS");

        // Count succeeded, but fetching the alert list failed.
        assert.equal(result.sources.notifications, "PARTIAL");

        assert.deepEqual(result.notifications, []);
        assert.equal(result.tasks.length, 1);
    }
);

test(
    "assembleDashboard rejects when mandatory teacher context is missing",
    async () => {
        const repository = {
            ...createRepositoryMocks(),

            getTeacherProfileAndSchool: async () => null
        };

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
            /Authenticated teacher context could not be resolved/
        );
    }
);
