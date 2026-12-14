import { z } from "zod";
import { isValidIsoDate } from "../../../core/utils/date-timezone.js";

const isoDateSchema = z.string().trim().refine(isValidIsoDate, "Must be a valid YYYY-MM-DD calendar date");
const emptyBody = z.object({}).strict();
const emptyParams = z.object({}).strict();

export const studentEnrollmentSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({}).strict()
});

export const studentDashboardSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        date: isoDateSchema.optional(),
        upcomingDays: z.coerce.number().int().min(1).max(14).default(7)
    }).strict()
});
