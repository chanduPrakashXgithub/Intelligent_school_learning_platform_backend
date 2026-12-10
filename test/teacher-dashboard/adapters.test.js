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

import {
    getTodaySessionMetrics
} from "../../src/modules/teacher-dashboard/adapters/classroom.adapter.js";

import {
    DEFAULT_DASHBOARD_PREFERENCES,
    resolveDashboardPreferences,
    validateDashboardPreferences
} from "../../src/modules/teacher-dashboard/adapters/preferences.adapter.js";

const operations = [
    ["getDailySchedule", () =>
        getDailySchedule("1", "3", "2026-11-17")],

    ["getUpcomingSchedule", () =>
        getUpcomingSchedule("1", "3", "2026-11-17", 7)],

    ["getTodayMetrics", () =>
        getTodayMetrics("1", "3", "2026-11-17")],

    ["getTodaySessionMetrics", () =>
        getTodaySessionMetrics("1", "3", "2026-11-17")],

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

test("resolveDashboardPreferences returns deferred status and safe defaults", async () => {
    const result = await resolveDashboardPreferences("1", "3");

    assert.equal(result.status, "DEFERRED");
    assert.equal(result.reason, "PREFERENCES_DEFERRED_TO_MODULE_10");
    assert.deepEqual(result.data, DEFAULT_DASHBOARD_PREFERENCES);
});

test("validateDashboardPreferences accepts valid allowlisted config and rejects unknown keys", () => {
    const valid = validateDashboardPreferences({
        layoutMode: "COMPACT",
        visibleWidgets: ["SUMMARY", "TODAY_CLASSES"],
        defaultUpcomingDays: 14,
        compactMode: true
    });

    assert.equal(valid.valid, true);
    assert.equal(valid.preferences.layoutMode, "COMPACT");
    assert.equal(valid.preferences.defaultUpcomingDays, 14);

    const invalidUnknown = validateDashboardPreferences({
        layoutMode: "STANDARD",
        visibleWidgets: ["SUMMARY"],
        defaultUpcomingDays: 7,
        compactMode: false,
        apiSecret: "should-be-rejected"
    });

    assert.equal(invalidUnknown.valid, false);
    assert.deepEqual(invalidUnknown.preferences, DEFAULT_DASHBOARD_PREFERENCES);

    const invalidCorrupt = validateDashboardPreferences("not-an-object");
    assert.equal(invalidCorrupt.valid, false);
    assert.deepEqual(invalidCorrupt.preferences, DEFAULT_DASHBOARD_PREFERENCES);
});
