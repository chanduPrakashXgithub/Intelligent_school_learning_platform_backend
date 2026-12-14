import { z } from "zod";
import { addDaysIsoDate, isValidIsoDate } from "../../../core/utils/date-timezone.js";

const positiveIdSchema = z.string().trim().regex(/^[1-9]\d*$/, "Must be a positive integer string");
const isoDateSchema = z.string().trim().refine(isValidIsoDate, "Invalid calendar date (expected YYYY-MM-DD)");
const monthSchemaValue = z.string().trim().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Expected YYYY-MM format");
const eventTypeSchema = z.enum(["HOLIDAY", "EXAM", "EVENT", "CLOSURE"]);

const emptyBody = z.object({}).strict();
const emptyParams = z.object({}).strict();

const sharedFilterFields = {
    subjectId: positiveIdSchema.optional(),
    classId: positiveIdSchema.optional(),
    sectionId: positiveIdSchema.optional(),
    academicYearId: positiveIdSchema.optional(),
    eventType: eventTypeSchema.optional()
};

export const timetableViewSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        view: z.enum(["day", "week", "month"]).default("day"),
        date: isoDateSchema.optional(),
        fromDate: isoDateSchema.optional(),
        toDate: isoDateSchema.optional(),
        month: monthSchemaValue.optional(),
        ...sharedFilterFields
    }).strict().superRefine((q, ctx) => {
        if (q.fromDate && q.toDate) {
            if (q.toDate < q.fromDate) {
                ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["toDate"], message: "toDate must be >= fromDate" });
            } else if (q.toDate > addDaysIsoDate(q.fromDate, 41)) {
                ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["toDate"], message: "Date range cannot exceed 42 days" });
            }
        }
    })
});

export const dayTimetableSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        date: isoDateSchema.optional(),
        ...sharedFilterFields
    }).strict()
});

export const weekTimetableSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        date: isoDateSchema.optional(),
        fromDate: isoDateSchema.optional(),
        days: z.coerce.number().int().min(1).max(31).optional(),
        ...sharedFilterFields
    }).strict()
});

export const monthTimetableSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        month: monthSchemaValue.optional(),
        date: isoDateSchema.optional(),
        ...sharedFilterFields
    }).strict()
});

export const occurrenceDetailSchema = z.object({
    body: emptyBody,
    params: z.object({
        occurrenceId: z.string().trim().regex(
            /^([1-9]\d*)(?:[-_](\d{4}-\d{2}-\d{2}|\d{8}))?$/,
            "Invalid occurrence identifier"
        )
    }).strict(),
    query: z.object({
        date: isoDateSchema.optional()
    }).strict()
});

export const exceptionsListSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        fromDate: isoDateSchema.optional(),
        toDate: isoDateSchema.optional(),
        ...sharedFilterFields
    }).strict().superRefine((q, ctx) => {
        if (q.fromDate && q.toDate) {
            if (q.toDate < q.fromDate) {
                ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["toDate"], message: "toDate must be >= fromDate" });
            } else if (q.toDate > addDaysIsoDate(q.fromDate, 41)) {
                ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["toDate"], message: "Range cannot exceed 42 days" });
            }
        }
    })
});

export const calendarEventDetailSchema = z.object({
    body: emptyBody,
    params: z.object({
        eventId: positiveIdSchema
    }).strict(),
    query: z.object({}).strict()
});

export const timetableFiltersSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({}).strict()
});
