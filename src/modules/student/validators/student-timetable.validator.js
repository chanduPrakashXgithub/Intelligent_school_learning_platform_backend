import { z } from "zod";
import { isValidIsoDate } from "../../../core/utils/date-timezone.js";

const positiveIdSchema = z.string().trim().regex(/^[1-9]\d*$/, "Must be a positive integer string");
const isoDateSchema = z.string().trim().refine(isValidIsoDate, "Must be a valid YYYY-MM-DD calendar date");
const emptyBody = z.object({}).strict();
const emptyParams = z.object({}).strict();

export const studentDayTimetableSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        date: isoDateSchema.optional(),
        subjectId: positiveIdSchema.optional()
    }).strict()
});

export const studentWeekTimetableSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        date: isoDateSchema.optional(),
        fromDate: isoDateSchema.optional(),
        days: z.coerce.number().int().min(1).max(14).optional(),
        subjectId: positiveIdSchema.optional()
    }).strict()
});

export const studentMonthTimetableSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        year: z.string().trim().regex(/^\d{4}$/, "year must be YYYY").optional(),
        month: z.union([
            z.string().trim().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "month must be YYYY-MM"),
            z.string().trim().regex(/^(0?[1-9]|1[0-2])$/, "month must be 1..12")
        ]).optional(),
        date: isoDateSchema.optional(),
        subjectId: positiveIdSchema.optional()
    }).strict()
});

export const studentOccurrenceDetailSchema = z.object({
    body: emptyBody,
    params: z.object({
        occurrenceId: z.string().trim().regex(/^([1-9]\d*)(?:[-_](\d{4}-\d{2}-\d{2}|\d{8}))?$/, "Invalid occurrenceId format")
    }).strict(),
    query: z.object({
        date: isoDateSchema.optional()
    }).strict()
});

export const studentCalendarEventDetailSchema = z.object({
    body: emptyBody,
    params: z.object({
        eventId: positiveIdSchema
    }).strict(),
    query: z.object({}).strict()
});
