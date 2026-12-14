import test, { after } from "node:test";
import assert from "node:assert/strict";
import { closeDatabasePool } from "../../src/core/database/pool.js";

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

const arrayOperations = [
    ["getDailySchedule", () =>
        getDailySchedule("1", "3", "2026-11-17")],

    ["getUpcomingSchedule", () =>
        getUpcomingSchedule("1", "3", "2026-11-17", 7)],

    ["getRecentDrafts", () =>
        getRecentDrafts("1", "3", 10)],

    ["getPendingGradingTasks", () =>
        getPendingGradingTasks("1", "3", 10)]
];

for (const [operation, execute] of arrayOperations) {
    test(`${operation} resolves live array result from upstream module`, async () => {
        const result = await execute();

        assert.equal(result.status, "SUCCESS");
        assert.equal(result.operation, operation);
        assert.ok(Array.isArray(result.data));
    });
}

test("getTodayMetrics resolves numeric todayClasses and upcomingClasses", async () => {
    const result = await getTodayMetrics("1", "3", "2026-11-17");
    assert.equal(result.status, "SUCCESS");
    assert.equal(result.operation, "getTodayMetrics");
    assert.equal(typeof result.data.todayClasses, "number");
    assert.equal(typeof result.data.upcomingClasses, "number");
});

test("getTodaySessionMetrics resolves numeric completedClasses", async () => {
    const result = await getTodaySessionMetrics("1", "3", "2026-11-17");
    assert.equal(result.status, "SUCCESS");
    assert.equal(result.operation, "getTodaySessionMetrics");
    assert.equal(typeof result.data.completedClasses, "number");
});

test("getLessonMetrics resolves draftLessons and publishedLessons", async () => {
    const result = await getLessonMetrics("1", "3");
    assert.equal(result.status, "SUCCESS");
    assert.equal(result.operation, "getLessonMetrics");
    assert.equal(typeof result.data.draftLessons, "number");
    assert.equal(typeof result.data.publishedLessons, "number");
});

test("getGradingMetrics resolves pendingGrading counts", async () => {
    const result = await getGradingMetrics("1", "3");
    assert.equal(result.status, "SUCCESS");
    assert.equal(result.operation, "getGradingMetrics");
    assert.equal(typeof result.data.pendingGrading, "number");
});

test("getUnreadCount resolves numeric count", async () => {
    const result = await getUnreadCount("1", "3");
    assert.equal(result.status, "SUCCESS");
    assert.equal(result.operation, "getUnreadCount");
    assert.equal(typeof result.data, "number");
});

test("getRecentAlerts resolves paginated items and total", async () => {
    const result = await getRecentAlerts("1", "3", 5);
    assert.equal(result.status, "SUCCESS");
    assert.equal(result.operation, "getRecentAlerts");
    assert.ok(Array.isArray(result.data.items));
    assert.equal(typeof result.data.total, "number");
});

test("resolveDashboardPreferences resolves saved or default preferences", async () => {
    const result = await resolveDashboardPreferences("1", "3");

    assert.equal(result.status, "SUCCESS");
    assert.ok(["DEFAULT", "USER_PREFERENCES"].includes(result.source));
    assert.equal(result.operation, "resolveDashboardPreferences");
    assert.equal(result.data.layoutMode, DEFAULT_DASHBOARD_PREFERENCES.layoutMode);
    assert.ok(Array.isArray(result.data.visibleWidgets));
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

after(async () => {
    await closeDatabasePool();
});
