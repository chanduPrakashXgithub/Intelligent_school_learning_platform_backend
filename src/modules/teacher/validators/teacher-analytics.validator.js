import { z } from "zod";
import { isValidIsoDate } from "../../../core/utils/date-timezone.js";

const positiveIdSchema = z.string().trim().regex(/^[1-9]\d*$/, "Must be a positive integer string");
const emptyBody = z.object({}).strict();
const emptyParams = z.object({}).strict();
const isoDateSchema = z.string().trim().refine(isValidIsoDate, "Must be a valid YYYY-MM-DD date");

function withDateWindowValidation(shape) {
    return z.object(shape).strict().superRefine((q, ctx) => {
        if ((q.from && !q.to) || (!q.from && q.to)) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: [q.from ? "to" : "from"],
                message: "Both 'from' and 'to' dates must be provided together"
            });
            return;
        }
        if (q.from && q.to) {
            if (q.from > q.to) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ["from"],
                    message: "'from' date cannot be after 'to' date"
                });
                return;
            }
            const diffDays = (Date.parse(`${q.to}T00:00:00Z`) - Date.parse(`${q.from}T00:00:00Z`)) / 86_400_000;
            if (diffDays > 366) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ["to"],
                    message: "Analytics date window cannot exceed 366 days"
                });
            }
        }
    });
}

const baseFilterShape = {
    from: isoDateSchema.optional(),
    to: isoDateSchema.optional(),
    academicYearId: positiveIdSchema.optional(),
    classId: positiveIdSchema.optional(),
    sectionId: positiveIdSchema.optional(),
    subjectId: positiveIdSchema.optional()
};

export const overviewQuerySchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: withDateWindowValidation(baseFilterShape)
});

export const paginatedAnalyticsQuerySchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: withDateWindowValidation({
        ...baseFilterShape,
        topicId: positiveIdSchema.optional(),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        limit: z.coerce.number().int().min(1).max(50).default(20)
    })
});

export const sectionAnalyticsSchema = z.object({
    body: emptyBody,
    params: z.object({
        classId: positiveIdSchema,
        sectionId: positiveIdSchema
    }).strict(),
    query: withDateWindowValidation({
        from: isoDateSchema.optional(),
        to: isoDateSchema.optional(),
        subjectId: positiveIdSchema.optional()
    })
});

export const sectionStudentsAnalyticsSchema = z.object({
    body: emptyBody,
    params: z.object({
        classId: positiveIdSchema,
        sectionId: positiveIdSchema
    }).strict(),
    query: withDateWindowValidation({
        from: isoDateSchema.optional(),
        to: isoDateSchema.optional(),
        subjectId: positiveIdSchema.optional(),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        limit: z.coerce.number().int().min(1).max(50).default(20)
    })
});

export const studentAnalyticsSchema = z.object({
    body: emptyBody,
    params: z.object({
        studentId: positiveIdSchema
    }).strict(),
    query: withDateWindowValidation({
        from: isoDateSchema.optional(),
        to: isoDateSchema.optional(),
        subjectId: positiveIdSchema.optional()
    })
});

export const topicDetailAnalyticsSchema = z.object({
    body: emptyBody,
    params: z.object({
        topicId: positiveIdSchema
    }).strict(),
    query: withDateWindowValidation(baseFilterShape)
});

export const assignmentDetailAnalyticsSchema = z.object({
    body: emptyBody,
    params: z.object({
        assignmentId: positiveIdSchema
    }).strict(),
    query: withDateWindowValidation({
        from: isoDateSchema.optional(),
        to: isoDateSchema.optional()
    })
});

export const trendsAnalyticsSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: withDateWindowValidation({
        ...baseFilterShape,
        granularity: z.enum(["WEEKLY", "MONTHLY"]).default("WEEKLY")
    })
});

export const metadataSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({}).strict()
});
