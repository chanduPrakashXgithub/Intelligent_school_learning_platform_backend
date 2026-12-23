import { z } from "zod";

const positiveIdSchema = z.string().trim().regex(/^[1-9]\d*$/, "Must be a positive integer string");
const emptyBody = z.object({}).strict();
const emptyQuery = z.object({}).strict();
const emptyParams = z.object({}).strict();

export const createSessionSchema = z.object({
    body: z.object({
        sectionId: positiveIdSchema,
        subjectId: positiveIdSchema,
        topicId: positiveIdSchema.nullable().optional(),
        lessonId: positiveIdSchema.nullable().optional(),
        lessonVersionId: positiveIdSchema.nullable().optional(),
        lessonScheduleId: positiveIdSchema.nullable().optional(),
        timetableOccurrenceId: z.string().trim().max(64).nullable().optional(),
        sessionTitle: z.string().trim().min(2).max(200),
        description: z.string().trim().max(2000).nullable().optional(),
        meetingInstructions: z.string().trim().max(1000).nullable().optional(),
        waitingRoomEnabled: z.boolean().default(false),
        scheduledStartAt: z.string().datetime().nullable().optional(),
        expectedDurationMinutes: z.coerce.number().int().min(10).max(240).optional().default(45),
        recordingEnabled: z.boolean().optional().default(false),
        allowStudentMic: z.boolean().optional().default(true),
        allowStudentCamera: z.boolean().optional().default(true),
        allowStudentScreenShare: z.boolean().optional().default(false)
    }).strict(),
    params: emptyParams,
    query: emptyQuery
});

export const listSessionsSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        sectionId: positiveIdSchema.optional(),
        subjectId: positiveIdSchema.optional(),
        status: z.enum(["CREATED", "WAITING", "LIVE", "RECONNECTING", "COMPLETED", "CANCELLED", "ALL"]).default("ALL"),
        page: z.coerce.number().int().min(1).default(1),
        limit: z.coerce.number().int().min(1).max(50).default(20)
    }).strict()
});

export const sessionIdParamSchema = z.object({
    body: emptyBody,
    params: z.object({ sessionId: positiveIdSchema }).strict(),
    query: emptyQuery
});

export const updateSessionSchema = z.object({
    body: z.object({
        sessionTitle: z.string().trim().min(2).max(200).optional(),
        description: z.string().trim().max(2000).nullable().optional(),
        meetingInstructions: z.string().trim().max(1000).nullable().optional(),
        topicId: positiveIdSchema.nullable().optional(),
        waitingRoomEnabled: z.boolean().optional(),
        scheduledStartAt: z.string().datetime().nullable().optional(),
        expectedDurationMinutes: z.coerce.number().int().min(10).max(240).optional(),
        recordingEnabled: z.boolean().optional(),
        allowStudentMic: z.boolean().optional(),
        allowStudentCamera: z.boolean().optional(),
        allowStudentScreenShare: z.boolean().optional()
    }).strict().refine((data) => Object.keys(data).length > 0, {
        message: "At least one updatable session field must be provided"
    }),
    params: z.object({ sessionId: positiveIdSchema }).strict(),
    query: emptyQuery
});

export const sessionCommandRevisionSchema = z.object({
    body: z.object({
        expectedRevision: z.coerce.number().int().min(0).optional(),
        reason: z.string().trim().max(500).optional()
    }).strict(),
    params: z.object({ sessionId: positiveIdSchema }).strict(),
    query: emptyQuery
});

export const participantActionSchema = z.object({
    body: z.object({
        reason: z.string().trim().max(300).optional()
    }).strict(),
    params: z.object({
        sessionId: positiveIdSchema,
        participantId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const reconnectSessionSchema = z.object({
    body: z.object({
        lastAppliedSequence: z.coerce.number().int().min(0).default(0)
    }).strict(),
    params: z.object({ sessionId: positiveIdSchema }).strict(),
    query: emptyQuery
});

export const presentationCommandSchema = z.object({
    body: z.object({
        expectedRevision: z.coerce.number().int().min(0),
        stageId: positiveIdSchema.nullable().optional(),
        blockId: positiveIdSchema.nullable().optional(),
        slideId: positiveIdSchema.nullable().optional(),
        playbackPositionMs: z.coerce.number().int().min(0).optional()
    }).strict(),
    params: z.object({ sessionId: positiveIdSchema }).strict(),
    query: emptyQuery
});

export const startActivitySchema = z.object({
    body: z.object({
        activityType: z.string().trim().min(1).max(50).default("POLL"),
        activityConfig: z.object({
            prompt: z.string().trim().min(1).max(1000).optional(),
            question: z.string().trim().min(1).max(1000).optional(),
            options: z.array(z.union([z.string().trim().min(1).max(300), z.record(z.string(), z.unknown())])).max(20).optional(),
            allowMultiple: z.boolean().optional(),
            correctOption: z.unknown().optional(),
            showResultsToStudents: z.boolean().default(true)
        }).passthrough().optional()
    }).strict(),
    params: z.object({
        sessionId: positiveIdSchema,
        blockId: z.string().trim().regex(/^(0|[1-9]\d*)$/, "Invalid block identifier")
    }).strict(),
    query: emptyQuery
});

export const activityParamSchema = z.object({
    body: emptyBody,
    params: z.object({
        sessionId: positiveIdSchema,
        activityId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const submitActivityResponseSchema = z.object({
    body: z.object({
        submissionIdempotencyKey: z.string().trim().min(1).max(100).optional(),
        responsePayload: z.record(z.string(), z.unknown())
    }).strict(),
    params: z.object({
        sessionId: positiveIdSchema,
        activityId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const createQuestionSchema = z.object({
    body: z.object({
        questionText: z.string().trim().min(1).max(1000),
        visibility: z.enum(["PRIVATE", "CLASS"]).default("CLASS"),
        sourceStageId: positiveIdSchema.nullable().optional(),
        sourceBlockId: positiveIdSchema.nullable().optional()
    }).strict(),
    params: z.object({ sessionId: positiveIdSchema }).strict(),
    query: emptyQuery
});

export const questionStatusUpdateSchema = z.object({
    body: z.object({
        answerText: z.string().trim().max(2000).optional()
    }).strict(),
    params: z.object({
        sessionId: positiveIdSchema,
        questionId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const chatMessagesQuerySchema = z.object({
    body: emptyBody,
    params: z.object({ sessionId: positiveIdSchema }).strict(),
    query: z.object({
        page: z.coerce.number().int().min(1).default(1),
        limit: z.coerce.number().int().min(1).max(100).default(50)
    }).strict()
});

export const sendChatMessageSchema = z.object({
    body: z.object({
        messageType: z.enum(["CHAT", "ANNOUNCEMENT"]).default("CHAT"),
        messageText: z.string().trim().min(1).max(1000)
    }).strict(),
    params: z.object({ sessionId: positiveIdSchema }).strict(),
    query: emptyQuery
});

export const chatMessageParamSchema = z.object({
    body: z.object({ reason: z.string().trim().max(300).optional() }).strict(),
    params: z.object({
        sessionId: positiveIdSchema,
        messageId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const rescheduleSessionSchema = z.object({
    body: z.object({
        scheduledStartAt: z.string().datetime(),
        expectedDurationMinutes: z.coerce.number().int().min(10).max(240).optional()
    }).strict(),
    params: z.object({ sessionId: positiveIdSchema }).strict(),
    query: emptyQuery
});

export const presentationModeSchema = z.object({
    body: z.object({
        mode: z.enum(["CAMERA", "LESSON_STUDIO", "SCREEN_SHARE", "VIDEO"]),
        activeSectionIndex: z.coerce.number().int().min(0).max(200).optional(),
        zoomLevel: z.coerce.number().int().min(50).max(200).optional()
    }).strict(),
    params: z.object({ sessionId: positiveIdSchema }).strict(),
    query: emptyQuery
});

export const attachStudioLessonSchema = z.object({
    body: z.object({
        lessonId: positiveIdSchema,
        lessonVersionId: positiveIdSchema.nullable().optional(),
        startPresenting: z.boolean().optional().default(true)
    }).strict(),
    params: z.object({ sessionId: positiveIdSchema }).strict(),
    query: emptyQuery
});

export const mediaStateSchema = z.object({
    body: z.object({
        isMicMuted: z.boolean().optional(),
        isCameraOff: z.boolean().optional()
    }).strict().refine((d) => d.isMicMuted !== undefined || d.isCameraOff !== undefined, {
        message: "At least one media flag is required"
    }),
    params: z.object({ sessionId: positiveIdSchema }).strict(),
    query: emptyQuery
});

export const handStateSchema = z.object({
    body: z.object({
        raised: z.boolean(),
        targetUserId: positiveIdSchema.optional()
    }).strict(),
    params: z.object({ sessionId: positiveIdSchema }).strict(),
    query: emptyQuery
});

export const muteParticipantSchema = z.object({
    body: z.object({
        canSpeak: z.boolean().optional().default(false),
        muteMic: z.boolean().optional().default(true)
    }).strict(),
    params: z.object({
        sessionId: positiveIdSchema,
        participantId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const sessionPermissionsSchema = z.object({
    body: z.object({
        allowStudentMic: z.boolean().optional(),
        allowStudentCamera: z.boolean().optional(),
        allowStudentScreenShare: z.boolean().optional(),
        recordingEnabled: z.boolean().optional()
    }).strict().refine((d) => Object.keys(d).length > 0, {
        message: "At least one permission field is required"
    }),
    params: z.object({ sessionId: positiveIdSchema }).strict(),
    query: emptyQuery
});

export const recordingStartSchema = z.object({
    body: z.object({
        title: z.string().trim().min(2).max(200).optional(),
        consentConfirmed: z.boolean().default(false)
    }).strict(),
    params: z.object({ sessionId: positiveIdSchema }).strict(),
    query: emptyQuery
});

export const recordingParamSchema = z.object({
    body: z.object({}).strict().default({}),
    params: z.object({
        sessionId: positiveIdSchema,
        recordingId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});
