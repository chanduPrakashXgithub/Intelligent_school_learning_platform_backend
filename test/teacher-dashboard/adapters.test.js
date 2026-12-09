
import test from "node:test";
import assert from "node:assert/strict";

import {
    getDailySchedule,
    getUpcomingSchedule,
    getTodayMetrics
} from "../../src/modules/teacher-dashboard/adapters/timetable.adapter.js";

import {
    getLessonMetrics,
    getRecentDrafts
} from "../../src/modules/teacher-dashboard/adapters/studio.adapter.js";

import {
    getGradingMetrics,
    getPendingGradingTasks
} from "../../src/modules/teacher-dashboard/adapters/assessment.adapter.js";

import {
    getUnreadCount,
    getRecentAlerts
} from "../../src/modules/teacher-dashboard/adapters/notification.adapter.js";

const operations = [
    ["getDailySchedule", () =>
        getDailySchedule("1", "3", "2026-11-17")],

    ["getUpcomingSchedule", () =>
        getUpcomingSchedule("1", "3", "2026-11-17", 7)],

    ["getTodayMetrics", () =>
        getTodayMetrics("1", "3", "2026-11-17")],

    ["getLessonMetrics", () =>
        getLessonMetrics("1", "3")],

    ["getRecentDrafts", () =>
        getRecentDrafts("1", "3", 10)],

    ["getGradingMetrics", () =>
        getGradingMetrics("1", "3")],

    ["getPendingGradingTasks", () =>
        getPendingGradingTasks("1", "3", 10)],

    ["getUnreadCount", () =>
        getUnreadCount("1", "3")],

    ["getRecentAlerts", () =>
        getRecentAlerts("1", "3", 5)]
];

for (const [operation, execute] of operations) {
    test(`${operation} returns an unavailable result`, async () => {
        const result = await execute();

        assert.deepEqual(result, {
            status: "UNAVAILABLE",
            data: null,
            reason: "UPSTREAM_MODULE_NOT_IMPLEMENTED",
            operation
        });
    });
}
