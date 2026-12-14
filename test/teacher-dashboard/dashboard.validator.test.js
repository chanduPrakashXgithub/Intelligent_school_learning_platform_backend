import test from "node:test";
import assert from "node:assert/strict";

import {
    dashboardQuerySchema,
    summaryQuerySchema,
    todayQuerySchema,
    upcomingQuerySchema,
    pendingWorkQuerySchema,
    alertsQuerySchema
} from "../../src/modules/teacher/validators/teacher-dashboard.validator.js";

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

test("Summary validator validates optional calendar date and rejects unknown keys", () => {
    const valid = summaryQuerySchema.safeParse({
        ...emptyRequest,
        query: { date: "2026-12-09" }
    });
    assert.equal(valid.success, true);

    const invalid = summaryQuerySchema.safeParse({
        ...emptyRequest,
        query: { date: "2026-12-09", teacherId: "9" }
    });
    assert.equal(invalid.success, false);
});

test("Dashboard validator rejects invalid calendar dates", () => {
    const invalidDates = [
        "2026-02-30",
        "2026-13-01",
        "17-11-2026",
        "invalid-date",
        "2026-12-09' OR 1=1--"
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

test("Upcoming validator applies pagination defaults and enforces bounds", () => {
    const result = upcomingQuerySchema.safeParse(emptyRequest);

    assert.equal(result.success, true);
    assert.equal(result.data.query.days, 7);
    assert.equal(result.data.query.page, 1);
    assert.equal(result.data.query.limit, 20);

    const exceeded = upcomingQuerySchema.safeParse({
        ...emptyRequest,
        query: { limit: "51", page: "0" }
    });
    assert.equal(exceeded.success, false);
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

test("Pending work validator rejects unsupported filters and SQL injection inputs", () => {
    const result = pendingWorkQuerySchema.safeParse({
        ...emptyRequest,
        query: {
            category: "ATTENDANCE",
            priority: "URGENT"
        }
    });

    assert.equal(result.success, false);

    const sqli = pendingWorkQuerySchema.safeParse({
        ...emptyRequest,
        query: {
            category: "ASSESSMENT_GRADING' OR '1'='1"
        }
    });

    assert.equal(sqli.success, false);
});

test("Alerts validator applies unreadOnly default", () => {
    const result = alertsQuerySchema.safeParse(emptyRequest);

    assert.equal(result.success, true);
    assert.equal(result.data.query.unreadOnly, "true");
});

test("Alerts validator accepts unreadOnly false and limit 50", () => {
    const result = alertsQuerySchema.safeParse({
        ...emptyRequest,
        query: {
            unreadOnly: "false",
            limit: "50",
            page: "2"
        }
    });

    assert.equal(result.success, true);
    assert.equal(result.data.query.unreadOnly, "false");
    assert.equal(result.data.query.limit, 50);
    assert.equal(result.data.query.page, 2);
});

test("All validators reject unexpected request properties and client identity overrides", () => {
    for (const schema of [
        dashboardQuerySchema,
        summaryQuerySchema,
        todayQuerySchema,
        upcomingQuerySchema,
        pendingWorkQuerySchema,
        alertsQuerySchema
    ]) {
        const q = schema.safeParse({
            ...emptyRequest,
            query: { teacherId: "999" }
        });
        assert.equal(q.success, false);

        const b = schema.safeParse({
            body: { schoolId: "999" },
            params: {},
            query: {}
        });
        assert.equal(b.success, false);
    }
});
