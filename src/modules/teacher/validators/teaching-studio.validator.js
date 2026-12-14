import { z } from "zod";

const positiveIdSchema = z.string().trim().regex(/^[1-9]\d*$/, "Must be a positive integer string");
const emptyBody = z.object({}).strict();
const emptyParams = z.object({}).strict();

const DEFAULT_ALLOWED_ANIMATION_VISUALS = [
    "FRACTION_MODEL",
    "NUMBER_LINE",
    "GEOMETRY_SHAPE",
    "COORDINATE_GRAPH",
    "MOLECULE_VIEW",
    "FLOW_DIAGRAM",
    "CUSTOM_PRESET"
];

const SAFE_URL_CHECK = (val) => {
    try {
        const parsed = new URL(val);
        if (parsed.protocol !== "https:") return false;
        const host = parsed.hostname.toLowerCase();
        if (
            host === "localhost" ||
            host === "127.0.0.1" ||
            host === "::1" ||
            host.startsWith("10.") ||
            host.startsWith("192.168.") ||
            host.startsWith("169.254.") ||
            /^172\.(1[6-9]|2\d|3[01])\./.test(host)
        ) {
            return false;
        }
        return true;
    } catch {
        return false;
    }
};

export const safeExternalUrlSchema = z.string().trim().max(1000).refine(
    SAFE_URL_CHECK,
    "URL must be a safe public https:// URL"
);

export const animationConfigSchema = z.object({
    visualType: z.enum(DEFAULT_ALLOWED_ANIMATION_VISUALS),
    version: z.number().int().min(1).default(1),
    parameters: z.record(z.string(), z.unknown()).default({}),
    steps: z.array(
        z.object({
            stepId: z.string().trim().min(1).max(60),
            action: z.enum(["SHOW_WHOLE", "HIGHLIGHT", "FADE_IN", "MOVE", "REVEAL", "PULSE", "ANIMATE"]),
            trigger: z.enum(["ON_START", "AFTER_PREVIOUS", "TEACHER_CLICK", "AFTER_DELAY"]),
            durationMs: z.number().int().min(0).max(60_000).default(1000),
            delayMs: z.number().int().min(0).max(60_000).optional()
        }).strict()
    ).min(1).max(50)
}).strict();

export const activityConfigSchema = z.object({
    instructions: z.string().trim().min(1).max(2000),
    interactionType: z.enum([
        "MULTIPLE_CHOICE",
        "DRAG_AND_DROP",
        "MATCH_PAIRS",
        "ORDERING",
        "INTERACTIVE_DIAGRAM",
        "FRACTION_EXPLORER",
        "POLL",
        "SHORT_RESPONSE"
    ]),
    interactionConfig: z.record(z.string(), z.unknown()).default({}),
    evaluationMode: z.enum(["AUTO", "SELF_CHECK", "NONE", "TEACHER_REVIEW"]).default("AUTO"),
    correctAnswerOrRules: z.unknown().optional(),
    attempts: z.number().int().min(1).max(10).default(1),
    timeLimit: z.number().int().min(10).max(3600).nullable().optional(),
    feedback: z.record(z.string(), z.unknown()).optional(),
    objectiveMapping: z.array(positiveIdSchema).optional()
}).strict();

export const listLessonsSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        classId: positiveIdSchema.optional(),
        subjectId: positiveIdSchema.optional(),
        topicId: positiveIdSchema.optional(),
        status: z.enum(["ACTIVE", "ARCHIVED", "ALL"]).default("ACTIVE"),
        versionStatus: z.enum(["DRAFT", "PUBLISHED", "ALL"]).default("ALL"),
        search: z.string().trim().max(100).optional(),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        limit: z.coerce.number().int().min(1).max(50).default(20)
    }).strict()
});

export const createLessonSchema = z.object({
    body: z.object({
        academicYearId: positiveIdSchema,
        classId: positiveIdSchema,
        subjectId: positiveIdSchema,
        primaryTopicId: positiveIdSchema.nullable().optional(),
        title: z.string().trim().min(2).max(255),
        description: z.string().trim().max(2000).nullable().optional(),
        durationMinutes: z.coerce.number().int().min(5).max(300).default(45),
        objectives: z.array(z.object({
            curriculumObjectiveId: positiveIdSchema.nullable().optional(),
            text: z.string().trim().min(2).max(500)
        }).strict()).max(20).optional(),
        topicIds: z.array(positiveIdSchema).max(20).optional()
    }).strict(),
    params: emptyParams,
    query: emptyParams
});

export const lessonIdParamSchema = z.object({
    body: z.object({}).strict(),
    params: z.object({ lessonId: positiveIdSchema }).strict(),
    query: z.object({}).strict()
});

export const updateDraftMetadataSchema = z.object({
    body: z.object({
        expectedRevision: z.coerce.number().int().min(1).optional(),
        title: z.string().trim().min(2).max(255).optional(),
        description: z.string().trim().max(2000).nullable().optional(),
        durationMinutes: z.coerce.number().int().min(5).max(300).optional(),
        changeSummary: z.string().trim().max(500).nullable().optional(),
        primaryTopicId: positiveIdSchema.nullable().optional(),
        objectives: z.array(z.object({
            curriculumObjectiveId: positiveIdSchema.nullable().optional(),
            text: z.string().trim().min(2).max(500)
        }).strict()).max(20).optional(),
        topicIds: z.array(positiveIdSchema).max(20).optional()
    }).strict(),
    params: z.object({ lessonId: positiveIdSchema }).strict(),
    query: emptyParams
});

const blockInputSchema = z.object({
    id: positiveIdSchema.optional(),
    blockType: z.enum([
        "TEXT", "IMAGE", "VIDEO", "AUDIO", "FORMULA", "DIAGRAM", "CHART",
        "PDF", "EXTERNAL_LINK", "PRESENTATION", "ANIMATION",
        "INTERACTIVE_ACTIVITY", "KNOWLEDGE_CHECK"
    ]),
    title: z.string().trim().min(1).max(200),
    visibility: z.enum(["ALL", "TEACHER", "STUDENT"]).default("ALL"),
    durationMinutes: z.coerce.number().int().min(0).max(180).default(5),
    contentData: z.record(z.string(), z.unknown()).default({}),
    displayConfig: z.record(z.string(), z.unknown()).nullable().optional(),
    mediaAssetIds: z.array(positiveIdSchema).max(10).optional()
}).strict();

export const saveWholeDraftSchema = z.object({
    body: z.object({
        expectedRevision: z.coerce.number().int().min(1),
        title: z.string().trim().min(2).max(255).optional(),
        description: z.string().trim().max(2000).nullable().optional(),
        durationMinutes: z.coerce.number().int().min(5).max(300).optional(),
        changeSummary: z.string().trim().max(500).nullable().optional(),
        stages: z.array(z.object({
            id: positiveIdSchema.optional(),
            stageType: z.string().trim().min(1).max(50),
            title: z.string().trim().min(1).max(200),
            description: z.string().trim().max(1000).nullable().optional(),
            estimatedDurationMinutes: z.coerce.number().int().min(0).max(180).default(10),
            stageConfig: z.record(z.string(), z.unknown()).nullable().optional(),
            blocks: z.array(blockInputSchema).max(50).default([])
        }).strict()).min(1).max(20)
    }).strict(),
    params: z.object({ lessonId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const createStageSchema = z.object({
    body: z.object({
        expectedRevision: z.coerce.number().int().min(1).optional(),
        stageType: z.string().trim().min(1).max(50),
        title: z.string().trim().min(1).max(200),
        description: z.string().trim().max(1000).nullable().optional(),
        estimatedDurationMinutes: z.coerce.number().int().min(0).max(180).default(10),
        stageConfig: z.record(z.string(), z.unknown()).nullable().optional()
    }).strict(),
    params: z.object({ lessonId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const updateStageSchema = z.object({
    body: z.object({
        expectedRevision: z.coerce.number().int().min(1).optional(),
        stageType: z.string().trim().min(1).max(50).optional(),
        title: z.string().trim().min(1).max(200).optional(),
        description: z.string().trim().max(1000).nullable().optional(),
        estimatedDurationMinutes: z.coerce.number().int().min(0).max(180).optional(),
        stageConfig: z.record(z.string(), z.unknown()).nullable().optional()
    }).strict(),
    params: z.object({ lessonId: positiveIdSchema, stageId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const stageActionSchema = z.object({
    body: z.object({
        expectedRevision: z.coerce.number().int().min(1).optional(),
        confirmNonEmpty: z.boolean().optional()
    }).strict(),
    params: z.object({ lessonId: positiveIdSchema, stageId: positiveIdSchema }).strict(),
    query: z.object({ confirmNonEmpty: z.enum(["true", "false"]).optional() }).strict()
});

export const reorderStagesSchema = z.object({
    body: z.object({
        expectedRevision: z.coerce.number().int().min(1).optional(),
        stageIds: z.array(positiveIdSchema).min(1).max(30)
    }).strict(),
    params: z.object({ lessonId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const createBlockSchema = z.object({
    body: blockInputSchema.extend({
        expectedRevision: z.coerce.number().int().min(1).optional()
    }),
    params: z.object({ lessonId: positiveIdSchema, stageId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const updateBlockSchema = z.object({
    body: z.object({
        expectedRevision: z.coerce.number().int().min(1).optional(),
        title: z.string().trim().min(1).max(200).optional(),
        visibility: z.enum(["ALL", "TEACHER", "STUDENT"]).optional(),
        durationMinutes: z.coerce.number().int().min(0).max(180).optional(),
        contentData: z.record(z.string(), z.unknown()).optional(),
        displayConfig: z.record(z.string(), z.unknown()).nullable().optional(),
        mediaAssetIds: z.array(positiveIdSchema).max(10).optional()
    }).strict(),
    params: z.object({ lessonId: positiveIdSchema, blockId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const blockActionSchema = z.object({
    body: z.object({
        expectedRevision: z.coerce.number().int().min(1).optional()
    }).strict(),
    params: z.object({ lessonId: positiveIdSchema, blockId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const reorderBlocksSchema = z.object({
    body: z.object({
        expectedRevision: z.coerce.number().int().min(1).optional(),
        targetStageId: positiveIdSchema.optional(),
        blockIds: z.array(positiveIdSchema).min(1).max(50)
    }).strict(),
    params: z.object({ lessonId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const presentationIdParamSchema = z.object({
    body: emptyBody,
    params: z.object({ lessonId: positiveIdSchema, presentationId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const updatePresentationSchema = z.object({
    body: z.object({
        expectedRevision: z.coerce.number().int().min(1).optional(),
        title: z.string().trim().min(1).max(200).optional(),
        themeConfig: z.record(z.string(), z.unknown()).nullable().optional()
    }).strict(),
    params: z.object({ lessonId: positiveIdSchema, presentationId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const createSlideSchema = z.object({
    body: z.object({
        expectedRevision: z.coerce.number().int().min(1).optional(),
        title: z.string().trim().max(200).nullable().optional(),
        layout: z.string().trim().min(1).max(50).default("DEFAULT"),
        backgroundConfig: z.record(z.string(), z.unknown()).nullable().optional(),
        transitionConfig: z.record(z.string(), z.unknown()).nullable().optional(),
        speakerNotes: z.string().max(4000).nullable().optional(),
        isHidden: z.boolean().default(false)
    }).strict(),
    params: z.object({ lessonId: positiveIdSchema, presentationId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const updateSlideSchema = z.object({
    body: z.object({
        expectedRevision: z.coerce.number().int().min(1).optional(),
        title: z.string().trim().max(200).nullable().optional(),
        layout: z.string().trim().min(1).max(50).optional(),
        backgroundConfig: z.record(z.string(), z.unknown()).nullable().optional(),
        transitionConfig: z.record(z.string(), z.unknown()).nullable().optional(),
        speakerNotes: z.string().max(4000).nullable().optional(),
        isHidden: z.boolean().optional()
    }).strict(),
    params: z.object({ lessonId: positiveIdSchema, slideId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const slideActionSchema = z.object({
    body: z.object({ expectedRevision: z.coerce.number().int().min(1).optional() }).strict(),
    params: z.object({ lessonId: positiveIdSchema, slideId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const reorderSlidesSchema = z.object({
    body: z.object({
        expectedRevision: z.coerce.number().int().min(1).optional(),
        slideIds: z.array(positiveIdSchema).min(1).max(100)
    }).strict(),
    params: z.object({ lessonId: positiveIdSchema, presentationId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const createSlideElementSchema = z.object({
    body: z.object({
        expectedRevision: z.coerce.number().int().min(1).optional(),
        elementType: z.enum(["TEXT", "IMAGE", "SHAPE", "LINE", "DIAGRAM", "FORMULA", "VIDEO"]),
        x: z.number().int().min(-2000).max(4000).default(0),
        y: z.number().int().min(-2000).max(4000).default(0),
        width: z.number().int().min(1).max(4000).default(300),
        height: z.number().int().min(1).max(4000).default(120),
        rotation: z.number().min(-360).max(360).default(0),
        elementData: z.record(z.string(), z.unknown()).default({}),
        styleConfig: z.record(z.string(), z.unknown()).nullable().optional(),
        animationConfig: z.record(z.string(), z.unknown()).nullable().optional(),
        mediaAssetId: positiveIdSchema.optional()
    }).strict(),
    params: z.object({ lessonId: positiveIdSchema, slideId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const updateSlideElementSchema = z.object({
    body: z.object({
        expectedRevision: z.coerce.number().int().min(1).optional(),
        x: z.number().int().min(-2000).max(4000).optional(),
        y: z.number().int().min(-2000).max(4000).optional(),
        width: z.number().int().min(1).max(4000).optional(),
        height: z.number().int().min(1).max(4000).optional(),
        rotation: z.number().min(-360).max(360).optional(),
        elementData: z.record(z.string(), z.unknown()).optional(),
        styleConfig: z.record(z.string(), z.unknown()).nullable().optional(),
        animationConfig: z.record(z.string(), z.unknown()).nullable().optional(),
        mediaAssetId: positiveIdSchema.nullable().optional()
    }).strict(),
    params: z.object({ lessonId: positiveIdSchema, elementId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const elementActionSchema = z.object({
    body: z.object({ expectedRevision: z.coerce.number().int().min(1).optional() }).strict(),
    params: z.object({ lessonId: positiveIdSchema, elementId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const reorderElementsSchema = z.object({
    body: z.object({
        expectedRevision: z.coerce.number().int().min(1).optional(),
        elementIds: z.array(positiveIdSchema).min(1).max(100)
    }).strict(),
    params: z.object({ lessonId: positiveIdSchema, slideId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const blockAnimationSchema = z.object({
    body: z.object({
        expectedRevision: z.coerce.number().int().min(1).optional(),
        animation: animationConfigSchema
    }).strict(),
    params: z.object({ lessonId: positiveIdSchema, blockId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const blockActivitySchema = z.object({
    body: z.object({
        expectedRevision: z.coerce.number().int().min(1).optional(),
        activity: activityConfigSchema
    }).strict(),
    params: z.object({ lessonId: positiveIdSchema, blockId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const lockBodySchema = z.object({
    body: z.object({
        ttlSeconds: z.coerce.number().int().min(60).max(1800).default(300)
    }).strict(),
    params: z.object({ lessonId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const lockTokenBodySchema = z.object({
    body: z.object({
        lockToken: z.string().trim().min(8).max(200).optional()
    }).strict(),
    params: z.object({ lessonId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const publishDraftSchema = z.object({
    body: z.object({
        expectedRevision: z.coerce.number().int().min(1).optional(),
        changeSummary: z.string().trim().max(500).optional()
    }).strict(),
    params: z.object({ lessonId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const previewLessonSchema = z.object({
    body: emptyBody,
    params: z.object({ lessonId: positiveIdSchema }).strict(),
    query: z.object({
        versionId: positiveIdSchema.optional(),
        mode: z.enum(["teacher", "student"]).default("student"),
        stageId: positiveIdSchema.optional()
    }).strict()
});

export const versionIdParamSchema = z.object({
    body: z.object({}).strict(),
    params: z.object({ lessonId: positiveIdSchema, versionId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const compareVersionsSchema = z.object({
    body: emptyBody,
    params: z.object({ lessonId: positiveIdSchema }).strict(),
    query: z.object({
        fromVersionId: positiveIdSchema,
        toVersionId: positiveIdSchema
    }).strict()
});

export const cloneLessonSchema = z.object({
    body: z.object({
        title: z.string().trim().min(2).max(255).optional(),
        classId: positiveIdSchema.optional(),
        academicYearId: positiveIdSchema.optional(),
        subjectId: positiveIdSchema.optional()
    }).strict(),
    params: z.object({ lessonId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const conflictCheckSchema = z.object({
    body: z.object({
        sectionId: positiveIdSchema,
        startsAt: z.string().datetime(),
        endsAt: z.string().datetime()
    }).strict(),
    params: emptyParams,
    query: emptyParams
});

export const createScheduleSchema = z.object({
    body: z.object({
        lessonVersionId: positiveIdSchema,
        sectionId: positiveIdSchema,
        startsAt: z.string().datetime(),
        endsAt: z.string().datetime()
    }).strict(),
    params: z.object({ lessonId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const updateScheduleSchema = z.object({
    body: z.object({
        startsAt: z.string().datetime().optional(),
        endsAt: z.string().datetime().optional()
    }).strict(),
    params: z.object({ lessonId: positiveIdSchema, scheduleId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const scheduleIdParamSchema = z.object({
    body: z.object({}).strict(),
    params: z.object({ lessonId: positiveIdSchema, scheduleId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const curriculumQuerySchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        classId: positiveIdSchema.optional(),
        subjectId: positiveIdSchema.optional(),
        chapterId: positiveIdSchema.optional()
    }).strict()
});

export const topicIdParamSchema = z.object({
    body: emptyBody,
    params: z.object({ topicId: positiveIdSchema }).strict(),
    query: emptyParams
});

export const contentLibrarySearchSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        subjectId: positiveIdSchema.optional(),
        topicId: positiveIdSchema.optional(),
        resourceType: z.string().trim().max(40).optional(),
        search: z.string().trim().max(100).optional(),
        page: z.coerce.number().int().min(1).default(1),
        limit: z.coerce.number().int().min(1).max(50).default(20)
    }).strict()
});

export const contentVersionParamSchema = z.object({
    body: emptyBody,
    params: z.object({
        contentItemId: positiveIdSchema,
        versionId: positiveIdSchema
    }).strict(),
    query: emptyParams
});
