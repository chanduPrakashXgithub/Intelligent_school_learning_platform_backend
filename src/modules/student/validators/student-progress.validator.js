import { z } from "zod";
import { isValidIsoDate } from "../../../core/utils/date-timezone.js";

const positiveIdSchema = z.string().trim().regex(/^[1-9]\d*$/, "Must be a positive integer string");
const isoDateSchema = z.string().trim().refine(isValidIsoDate, "Must be a valid YYYY-MM-DD calendar date");
const emptyBody = z.object({}).strict();
const emptyParams = z.object({}).strict();

const dateWindowQuery = z.object({
    from: isoDateSchema.optional(),
    to: isoDateSchema.optional(),
    subjectId: positiveIdSchema.optional()
}).strict().superRefine((data, ctx) => {
    if (data.from && data.to && data.to < data.from) {
        ctx.addIssue({
            code: "custom",
            path: ["to"],
            message: "to date must be on or after from date"
        });
    }
});

export const studentProgressOverviewSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: dateWindowQuery
});

export const studentProgressSubjectsSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        from: isoDateSchema.optional(),
        to: isoDateSchema.optional()
    }).strict().superRefine((data, ctx) => {
        if (data.from && data.to && data.to < data.from) {
            ctx.addIssue({
                code: "custom",
                path: ["to"],
                message: "to date must be on or after from date"
            });
        }
    })
});

export const studentProgressTopicSchema = z.object({
    body: emptyBody,
    params: z.object({
        topicId: positiveIdSchema
    }).strict(),
    query: z.object({
        from: isoDateSchema.optional(),
        to: isoDateSchema.optional()
    }).strict().superRefine((data, ctx) => {
        if (data.from && data.to && data.to < data.from) {
            ctx.addIssue({
                code: "custom",
                path: ["to"],
                message: "to date must be on or after from date"
            });
        }
    })
});
