
import test from "node:test";
import assert from "node:assert/strict";

import {
    dashboardQuerySchema,
    todayQuerySchema,
    upcomingQuerySchema,
    pendingWorkQuerySchema,
    alertsQuerySchema
} from "../../src/modules/teacher-dashboard/dashboard.validator.js";

const emptyRequest = {
    body: {},
    params: {},
    query: {}
};

test("Dashboard validator applies default values", () => {
    const result = dashboardQuerySchema.safeParse(emptyRequest);

    assert.equal(result.success, true);

    assert.deepEqual(result.data.query, {
        upcomingDays: 7,
        taskLimit: 10,
        notificationLimit: 5
    });
});

test("Dashboard validator converts numeric query values", () => {
    const result = dashboardQuerySchema.safeParse({
        ...emptyRequest,
        query: {
            upcomingDays: "14",
            taskLimit: "20",
            notificationLimit: "10"
        }
    });

    assert.equal(result.success, true);

    assert.equal(typeof result.data.query.upcomingDays, "number");
    assert.equal(result.data.query.upcomingDays, 14);
});

test("Dashboard validator rejects invalid calendar dates", () => {
    const invalidDates = [
        "2026-02-30",
        "2026-13-01",
        "17-11-2026",
        "invalid-date"
    ];

    for (const date of invalidDates) {
        const result = dashboardQuerySchema.safeParse({
            ...emptyRequest,
            query: { date }
        });

        assert.equal(result.success, false, `Accepted ${date}`);
    }
});

test("Dashboard validator accepts a valid leap date", () => {
    const result = todayQuerySchema.safeParse({
        ...emptyRequest,
        query: { date: "2024-02-29" }
    });

    assert.equal(result.success, true);
});

test("Dashboard validator rejects upcomingDays outside range", () => {
    for (const upcomingDays of ["0", "31", "-1", "1.5"]) {
        const result = dashboardQuerySchema.safeParse({
            ...emptyRequest,
            query: { upcomingDays }
        });

        assert.equal(result.success, false);
    }
});

test("Upcoming validator applies pagination defaults", () => {
    const result = upcomingQuerySchema.safeParse(emptyRequest);

    assert.equal(result.success, true);
    assert.equal(result.data.query.days, 7);
    assert.equal(result.data.query.page, 1);
    assert.equal(result.data.query.limit, 20);
});

test("Pending work validator accepts supported filters", () => {
    const result = pendingWorkQuerySchema.safeParse({
        ...emptyRequest,
        query: {
            category: "ASSESSMENT_GRADING",
            priority: "HIGH"
        }
    });

    assert.equal(result.success, true);
});

test("Pending work validator rejects unsupported filters", () => {
    const result = pendingWorkQuerySchema.safeParse({
        ...emptyRequest,
        query: {
            category: "ATTENDANCE",
            priority: "URGENT"
        }
    });

    assert.equal(result.success, false);
});

test("Alerts validator applies unreadOnly default", () => {
    const result = alertsQuerySchema.safeParse(emptyRequest);

    assert.equal(result.success, true);
    assert.equal(result.data.query.unreadOnly, "true");
});

test("Alerts validator accepts unreadOnly false", () => {
    const result = alertsQuerySchema.safeParse({
        ...emptyRequest,
        query: {
            unreadOnly: "false"
        }
    });

    assert.equal(result.success, true);
    assert.equal(result.data.query.unreadOnly, "false");
});

test("All validators reject unexpected request properties", () => {
    const result = dashboardQuerySchema.safeParse({
        ...emptyRequest,
        query: {
            schoolId: "999"
        }
    });

    assert.equal(result.success, false);
});
