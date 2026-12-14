import { z } from "zod";

const positiveIdSchema = z.string().trim().regex(/^[1-9]\d*$/, "Must be a positive integer string");
const emptyBody = z.object({}).strict();
const emptyParams = z.object({}).strict();
const emptyQuery = z.object({}).strict();

export const listSubjectsSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        learningScope: z.enum(["CURRENT", "REVISION", "ALL"]).default("CURRENT")
    }).strict()
});

export const listSubjectTopicsSchema = z.object({
    body: emptyBody,
    params: z.object({
        subjectId: positiveIdSchema
    }).strict(),
    query: z.object({
        learningScope: z.enum(["CURRENT", "REVISION", "ALL"]).default("CURRENT")
    }).strict()
});

export const listSubjectChaptersSchema = listSubjectTopicsSchema;

export const listLessonsSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        subjectId: positiveIdSchema.optional(),
        topicId: positiveIdSchema.optional(),
        learningScope: z.enum(["CURRENT", "REVISION", "UNLOCKED", "ALL"]).default("CURRENT"),
        status: z.enum(["NOT_STARTED", "IN_PROGRESS", "COMPLETED", "ALL"]).default("ALL"),
        search: z.string().trim().max(100).optional(),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        limit: z.coerce.number().int().min(1).max(100).default(20)
    }).strict()
});

export const lessonIdParamSchema = z.object({
    body: emptyBody,
    params: z.object({
        lessonId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const recordProgressSchema = z.object({
    body: z.object({
        publishedVersionId: positiveIdSchema,
        stageId: positiveIdSchema.optional(),
        blockId: positiveIdSchema.optional(),
        position: z.object({
            slideNumber: z.number().int().min(1).max(1000).optional(),
            playbackMs: z.number().int().min(0).max(86_400_000).optional(),
            scrollRatio: z.number().min(0).max(1).optional()
        }).strict().optional(),
        eventType: z.enum(["STARTED", "PROGRESS", "STAGE_COMPLETED", "COMPLETED"]),
        clientEventId: z.string().trim().min(1).max(120)
    }).strict().superRefine((data, ctx) => {
        if (data.eventType === "STAGE_COMPLETED" && !data.stageId) {
            ctx.addIssue({
                code: "custom",
                path: ["stageId"],
                message: "stageId is required for STAGE_COMPLETED events"
            });
        }
    }),
    params: z.object({
        lessonId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const resumeLearningSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: emptyQuery
});
