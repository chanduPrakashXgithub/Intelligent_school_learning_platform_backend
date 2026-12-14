
import { z } from "zod";

/*
 * Validate a YYYY-MM-DD string as an actual calendar date.
 *
 * Regex alone is insufficient:
 * 2026-02-30 matches the regex but is not a valid date.
 */
const isoDateSchema = z
    .string()
    .regex(
        /^\d{4}-\d{2}-\d{2}$/,
        "Date must use YYYY-MM-DD format"
    )
    .refine((value) => {
        const [year, month, day] = value.split("-").map(Number);

        const date = new Date(
            Date.UTC(year, month - 1, day)
        );

        return (
            date.getUTCFullYear() === year &&
            date.getUTCMonth() === month - 1 &&
            date.getUTCDate() === day
        );
    }, {
        message: "Date must be a valid calendar date"
    });

/*
 * Common validation components.
 */
const emptyObjectSchema = z.object({}).strict();

const paginationSchema = {
    page: z.coerce
        .number()
        .int()
        .min(1)
        .default(1),

    limit: z.coerce
        .number()
        .int()
        .min(1)
        .max(50)
        .default(20)
};

/*
 * Every dashboard endpoint validates the same
 * HTTP request structure used by Module 0.
 */
function createRequestSchema(querySchema) {
    return z.object({
        body: emptyObjectSchema,
        params: emptyObjectSchema,
        query: querySchema
    }).strict();
}

/*
 * 1. Complete dashboard aggregation endpoint.
 *
 * GET /api/v1/teacher/dashboard
 */
export const dashboardQuerySchema = createRequestSchema(
    z.object({
        date: isoDateSchema.optional(),

        upcomingDays: z.coerce
            .number()
            .int()
            .min(1)
            .max(30)
            .default(7),

        taskLimit: z.coerce
            .number()
            .int()
            .min(1)
            .max(50)
            .default(10),

        notificationLimit: z.coerce
            .number()
            .int()
            .min(1)
            .max(20)
            .default(5)
    }).strict()
);

/*
 * 2. Today's classes endpoint.
 *
 * GET /api/v1/teacher/dashboard/today
 */
export const todayQuerySchema = createRequestSchema(
    z.object({
        date: isoDateSchema.optional()
    }).strict()
);

/*
 * 2b. Summary-only dashboard endpoint.
 *
 * GET /api/v1/teacher/dashboard/summary
 */
export const summaryQuerySchema = todayQuerySchema;

/*
 * 3. Upcoming classes endpoint.
 *
 * GET /api/v1/teacher/dashboard/upcoming
 */
export const upcomingQuerySchema = createRequestSchema(
    z.object({
        fromDate: isoDateSchema.optional(),

        days: z.coerce
            .number()
            .int()
            .min(1)
            .max(30)
            .default(7),

        ...paginationSchema
    }).strict()
);

/*
 * 4. Pending work endpoint.
 *
 * GET /api/v1/teacher/dashboard/pending-work
 */
export const pendingWorkQuerySchema = createRequestSchema(
    z.object({
        category: z.enum([
            "ASSESSMENT_GRADING",
            "LESSON_PREPARATION"
        ]).optional(),

        priority: z.enum([
            "HIGH",
            "MEDIUM",
            "LOW"
        ]).optional(),

        ...paginationSchema
    }).strict()
);

/*
 * 5. Alerts endpoint.
 *
 * GET /api/v1/teacher/dashboard/alerts
 */
export const alertsQuerySchema = createRequestSchema(
    z.object({
        unreadOnly: z.enum([
            "true",
            "false"
        ]).default("true"),

        ...paginationSchema
    }).strict()
);
