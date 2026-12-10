import { z } from "zod";

const positiveIdSchema = z.string().trim().regex(/^[1-9]\d*$/, "Must be a positive integer string");
const optionalNullablePositiveIdSchema = z.union([positiveIdSchema, z.null()]).optional();
const emptyBody = z.object({}).strict();
const emptyParams = z.object({}).strict();
const emptyQuery = z.object({}).strict();

export const QUESTION_TYPES = [
    "MCQ",
    "MULTI_SELECT",
    "TRUE_FALSE",
    "FILL_BLANKS",
    "MATCHING",
    "SHORT_ANSWER",
    "LONG_ANSWER",
    "NUMERICAL",
    "IMAGE_BASED",
    "AUDIO_BASED",
    "ORDERING",
    "INTERACTIVE"
];

export const ASSESSMENT_TYPES = ["FORMATIVE", "PRACTICE", "SUMMATIVE", "DIAGNOSTIC"];

const isoDateTimeSchema = z.string().trim().refine((val) => {
    const ms = Date.parse(val);
    return Number.isFinite(ms);
}, "Must be a valid ISO-8601 datetime string");

const assessmentSettingsSchema = z.object({
    shuffleQuestions: z.boolean().optional(),
    shuffleOptions: z.boolean().optional(),
    showQuestionResultsOnSubmit: z.boolean().optional(),
    allowLateSubmission: z.boolean().optional(),
    negativeMarkingEnabled: z.boolean().optional()
}).strict();

export const assessmentIdParamSchema = z.object({
    body: emptyBody,
    params: z.object({
        assessmentId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const versionParamSchema = z.object({
    body: emptyBody,
    params: z.object({
        assessmentId: positiveIdSchema,
        versionId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const versionQuestionParamSchema = z.object({
    body: emptyBody,
    params: z.object({
        assessmentId: positiveIdSchema,
        versionId: positiveIdSchema,
        versionQuestionId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const listAssessmentsSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        status: z.enum(["ACTIVE", "ARCHIVED", "ALL"]).default("ACTIVE"),
        versionStatus: z.enum(["DRAFT", "READY", "PUBLISHED", "ARCHIVED", "ALL"]).default("ALL"),
        assessmentType: z.enum([...ASSESSMENT_TYPES, "ALL"]).default("ALL"),
        subjectId: positiveIdSchema.optional(),
        classId: positiveIdSchema.optional(),
        academicYearId: positiveIdSchema.optional(),
        search: z.string().trim().max(100).optional(),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        limit: z.coerce.number().int().min(1).max(50).default(20)
    }).strict()
});

export const createAssessmentSchema = z.object({
    body: z.object({
        academicYearId: positiveIdSchema.optional(),
        classId: positiveIdSchema,
        subjectId: positiveIdSchema,
        assessmentType: z.enum(ASSESSMENT_TYPES).default("FORMATIVE"),
        title: z.string().trim().min(2).max(255),
        description: z.string().trim().max(5000).nullable().optional(),
        instructions: z.string().trim().max(5000).nullable().optional(),
        durationMinutes: z.number().int().min(1).max(360).nullable().optional(),
        passingMarks: z.number().min(0).max(10000).nullable().optional(),
        settings: assessmentSettingsSchema.optional(),
        topicIds: z.array(positiveIdSchema).max(50).optional(),
        primaryTopicId: optionalNullablePositiveIdSchema
    }).strict(),
    params: emptyParams,
    query: emptyQuery
});

export const updateAssessmentSchema = z.object({
    body: z.object({
        status: z.enum(["ACTIVE", "ARCHIVED"]).optional(),
        title: z.string().trim().min(2).max(255).optional(),
        description: z.string().trim().max(5000).nullable().optional(),
        instructions: z.string().trim().max(5000).nullable().optional(),
        assessmentType: z.enum(ASSESSMENT_TYPES).optional(),
        durationMinutes: z.number().int().min(1).max(360).nullable().optional(),
        passingMarks: z.number().min(0).max(10000).nullable().optional(),
        settings: assessmentSettingsSchema.optional()
    }).strict().refine((v) => Object.keys(v).length > 0, "At least one field must be provided"),
    params: z.object({
        assessmentId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const duplicateAssessmentSchema = z.object({
    body: z.object({
        title: z.string().trim().min(2).max(255).optional(),
        sourceVersionId: positiveIdSchema.optional()
    }).strict(),
    params: z.object({
        assessmentId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const createVersionSchema = z.object({
    body: z.object({
        sourceVersionId: positiveIdSchema.optional(),
        changeSummary: z.string().trim().max(500).nullable().optional()
    }).strict(),
    params: z.object({
        assessmentId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

const inlineQuestionInputSchema = z.object({
    subjectId: positiveIdSchema.optional(),
    classId: optionalNullablePositiveIdSchema,
    topicId: optionalNullablePositiveIdSchema,
    questionType: z.enum(QUESTION_TYPES),
    rubricVersionId: optionalNullablePositiveIdSchema,
    promptData: z.record(z.string(), z.unknown()),
    answerConfig: z.record(z.string(), z.unknown()).nullable().optional(),
    evaluationConfig: z.record(z.string(), z.unknown()).nullable().optional(),
    marks: z.number().positive().max(1000),
    negativeMarks: z.number().min(0).max(1000).default(0),
    saveToBank: z.boolean().default(true)
}).strict();

export const saveWholeVersionSchema = z.object({
    body: z.object({
        expectedRevision: z.number().int().min(1),
        assessmentType: z.enum(ASSESSMENT_TYPES).optional(),
        title: z.string().trim().min(2).max(255),
        description: z.string().trim().max(5000).nullable().optional(),
        instructions: z.string().trim().max(5000).nullable().optional(),
        durationMinutes: z.number().int().min(1).max(360).nullable().optional(),
        passingMarks: z.number().min(0).max(10000).nullable().optional(),
        settings: assessmentSettingsSchema.optional(),
        changeSummary: z.string().trim().max(500).nullable().optional(),
        topicIds: z.array(positiveIdSchema).max(50).optional(),
        primaryTopicId: optionalNullablePositiveIdSchema,
        questions: z.array(
            z.object({
                questionVersionId: positiveIdSchema.optional(),
                question: inlineQuestionInputSchema.optional(),
                sortOrder: z.number().int().min(1).max(500).optional(),
                sectionLabel: z.string().trim().max(255).nullable().optional(),
                marksOverride: z.number().positive().max(1000).nullable().optional(),
                isRequired: z.boolean().default(true)
            }).strict().refine((q) => Boolean(q.questionVersionId) !== Boolean(q.question), "Provide either questionVersionId or inline question")
        ).max(200).optional()
    }).strict(),
    params: z.object({
        assessmentId: positiveIdSchema,
        versionId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const publishVersionSchema = z.object({
    body: z.object({
        changeSummary: z.string().trim().max(500).nullable().optional()
    }).strict(),
    params: z.object({
        assessmentId: positiveIdSchema,
        versionId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const listQuestionBankSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        subjectId: positiveIdSchema.optional(),
        classId: positiveIdSchema.optional(),
        topicId: positiveIdSchema.optional(),
        questionType: z.enum([...QUESTION_TYPES, "ALL"]).default("ALL"),
        status: z.enum(["ACTIVE", "ARCHIVED", "ALL"]).default("ACTIVE"),
        search: z.string().trim().max(100).optional(),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        limit: z.coerce.number().int().min(1).max(50).default(20)
    }).strict()
});

export const questionIdParamSchema = z.object({
    body: emptyBody,
    params: z.object({
        questionId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const createBankQuestionSchema = z.object({
    body: z.object({
        subjectId: positiveIdSchema,
        classId: optionalNullablePositiveIdSchema,
        topicId: optionalNullablePositiveIdSchema,
        questionType: z.enum(QUESTION_TYPES),
        rubricVersionId: optionalNullablePositiveIdSchema,
        promptData: z.record(z.string(), z.unknown()),
        answerConfig: z.record(z.string(), z.unknown()).nullable().optional(),
        evaluationConfig: z.record(z.string(), z.unknown()).nullable().optional(),
        marks: z.number().positive().max(1000),
        negativeMarks: z.number().min(0).max(1000).default(0)
    }).strict(),
    params: emptyParams,
    query: emptyQuery
});

export const updateBankQuestionSchema = z.object({
    body: z.object({
        topicId: optionalNullablePositiveIdSchema,
        classId: optionalNullablePositiveIdSchema,
        questionStatus: z.enum(["ACTIVE", "ARCHIVED"]).optional()
    }).strict().refine((v) => Object.keys(v).length > 0, "At least one field must be provided"),
    params: z.object({
        questionId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const createBankQuestionVersionSchema = z.object({
    body: z.object({
        questionType: z.enum(QUESTION_TYPES).optional(),
        topicId: optionalNullablePositiveIdSchema,
        rubricVersionId: optionalNullablePositiveIdSchema,
        promptData: z.record(z.string(), z.unknown()),
        answerConfig: z.record(z.string(), z.unknown()).nullable().optional(),
        evaluationConfig: z.record(z.string(), z.unknown()).nullable().optional(),
        marks: z.number().positive().max(1000),
        negativeMarks: z.number().min(0).max(1000).default(0)
    }).strict(),
    params: z.object({
        questionId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const addVersionQuestionSchema = z.object({
    body: z.object({
        questionVersionId: positiveIdSchema.optional(),
        question: inlineQuestionInputSchema.optional(),
        sortOrder: z.number().int().min(1).max(500).optional(),
        sectionLabel: z.string().trim().max(255).nullable().optional(),
        marksOverride: z.number().positive().max(1000).nullable().optional(),
        isRequired: z.boolean().default(true)
    }).strict().refine((v) => Boolean(v.questionVersionId) !== Boolean(v.question), "Provide either questionVersionId or inline question"),
    params: z.object({
        assessmentId: positiveIdSchema,
        versionId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const updateVersionQuestionSchema = z.object({
    body: z.object({
        sortOrder: z.number().int().min(1).max(500).optional(),
        sectionLabel: z.string().trim().max(255).nullable().optional(),
        marksOverride: z.number().positive().max(1000).nullable().optional(),
        isRequired: z.boolean().optional(),
        question: z.object({
            topicId: optionalNullablePositiveIdSchema,
            rubricVersionId: optionalNullablePositiveIdSchema,
            promptData: z.record(z.string(), z.unknown()).optional(),
            answerConfig: z.record(z.string(), z.unknown()).nullable().optional(),
            evaluationConfig: z.record(z.string(), z.unknown()).nullable().optional(),
            marks: z.number().positive().max(1000).optional(),
            negativeMarks: z.number().min(0).max(1000).optional()
        }).strict().optional()
    }).strict().refine((v) => Object.keys(v).length > 0, "At least one field must be provided"),
    params: z.object({
        assessmentId: positiveIdSchema,
        versionId: positiveIdSchema,
        versionQuestionId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const reorderVersionQuestionsSchema = z.object({
    body: z.object({
        orderedVersionQuestionIds: z.array(positiveIdSchema).min(1).max(200)
    }).strict(),
    params: z.object({
        assessmentId: positiveIdSchema,
        versionId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const createRubricSchema = z.object({
    body: z.object({
        title: z.string().trim().min(2).max(200),
        criteria: z.array(
            z.object({
                criterionId: z.string().trim().min(1).max(60),
                title: z.string().trim().min(1).max(200),
                description: z.string().trim().max(1000).optional(),
                maxMarks: z.number().positive().max(1000)
            }).strict()
        ).min(1).max(30)
    }).strict(),
    params: emptyParams,
    query: emptyQuery
});

export const listRubricsSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        page: z.coerce.number().int().min(1).max(10000).default(1),
        limit: z.coerce.number().int().min(1).max(50).default(20)
    }).strict()
});

export const createAssignmentSchema = z.object({
    body: z.object({
        sectionId: positiveIdSchema,
        availableFrom: isoDateTimeSchema,
        availableUntil: isoDateTimeSchema,
        assignmentStatus: z.enum(["SCHEDULED", "ACTIVE"]).optional(),
        attemptLimit: z.number().int().min(1).max(20).default(1),
        resultReleaseMode: z.enum(["MANUAL", "AUTO_AFTER_GRADING"]).default("MANUAL"),
        includeCorrectAnswers: z.boolean().default(false),
        includeTeacherFeedback: z.boolean().default(true),
        exemptStudentIds: z.array(positiveIdSchema).max(200).optional()
    }).strict(),
    params: z.object({
        assessmentId: positiveIdSchema,
        versionId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const listAssignmentsSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        status: z.enum(["SCHEDULED", "ACTIVE", "CLOSED", "CANCELLED", "ALL"]).default("ALL"),
        sectionId: positiveIdSchema.optional(),
        subjectId: positiveIdSchema.optional(),
        assessmentId: positiveIdSchema.optional(),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        limit: z.coerce.number().int().min(1).max(50).default(20)
    }).strict()
});

export const assignmentParamSchema = z.object({
    body: emptyBody,
    params: z.object({
        assignmentId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const updateAssignmentSchema = z.object({
    body: z.object({
        availableFrom: isoDateTimeSchema.optional(),
        availableUntil: isoDateTimeSchema.optional(),
        attemptLimit: z.number().int().min(1).max(20).optional(),
        resultReleaseMode: z.enum(["MANUAL", "AUTO_AFTER_GRADING"]).optional(),
        includeCorrectAnswers: z.boolean().optional(),
        includeTeacherFeedback: z.boolean().optional()
    }).strict().refine((v) => Object.keys(v).length > 0, "At least one field must be provided"),
    params: z.object({
        assignmentId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const updateAssignmentStudentSchema = z.object({
    body: z.object({
        eligibilityStatus: z.enum(["ELIGIBLE", "EXEMPT", "REMOVED"])
    }).strict(),
    params: z.object({
        assignmentId: positiveIdSchema,
        studentId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const listSubmissionsSchema = z.object({
    body: emptyBody,
    params: z.object({
        assignmentId: positiveIdSchema
    }).strict(),
    query: z.object({
        status: z.enum(["IN_PROGRESS", "SUBMITTED", "AUTO_GRADED", "PENDING_MANUAL_GRADING", "GRADED", "VOIDED", "ALL"]).default("ALL"),
        search: z.string().trim().max(100).optional(),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        limit: z.coerce.number().int().min(1).max(50).default(20)
    }).strict()
});

export const attemptParamSchema = z.object({
    body: emptyBody,
    params: z.object({
        attemptId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const gradeResponseSchema = z.object({
    body: z.object({
        marksAwarded: z.number().min(-1000).max(1000),
        feedback: z.string().trim().max(2000).nullable().optional(),
        rubricBreakdown: z.array(
            z.object({
                criterionId: z.string().trim().min(1).max(60),
                marksAwarded: z.number().min(0).max(1000),
                comment: z.string().trim().max(500).optional()
            }).strict()
        ).nullable().optional(),
        reason: z.string().trim().max(500).nullable().optional()
    }).strict(),
    params: z.object({
        responseId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const finalizeGradeSchema = z.object({
    body: z.object({
        gradeLabel: z.string().trim().max(20).nullable().optional(),
        releaseIfAllowed: z.boolean().optional()
    }).strict().default({}),
    params: z.object({
        attemptId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const regradeAttemptSchema = z.object({
    body: z.object({
        reason: z.string().trim().min(3).max(500),
        responseGrades: z.array(
            z.object({
                responseId: positiveIdSchema,
                marksAwarded: z.number().min(-1000).max(1000),
                feedback: z.string().trim().max(2000).nullable().optional(),
                rubricBreakdown: z.array(
                    z.object({
                        criterionId: z.string().trim().min(1).max(60),
                        marksAwarded: z.number().min(0).max(1000),
                        comment: z.string().trim().max(500).optional()
                    }).strict()
                ).nullable().optional()
            }).strict()
        ).max(200).optional(),
        recalculateAuto: z.boolean().default(false)
    }).strict(),
    params: z.object({
        attemptId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const releaseResultsSchema = z.object({
    body: z.object({
        includeCorrectAnswers: z.boolean().optional(),
        includeTeacherFeedback: z.boolean().optional()
    }).strict().default({}),
    params: z.object({
        assignmentId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const studentListAssessmentsSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        status: z.enum(["SCHEDULED", "ACTIVE", "CLOSED", "ALL"]).default("ALL"),
        subjectId: positiveIdSchema.optional(),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        limit: z.coerce.number().int().min(1).max(50).default(20)
    }).strict()
});

export const studentSaveResponseSchema = z.object({
    body: z.object({
        questionVersionId: positiveIdSchema,
        responseData: z.unknown(),
        expectedRevision: z.number().int().min(0).optional()
    }).strict(),
    params: z.object({
        attemptId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const studentSubmitAttemptSchema = z.object({
    body: z.object({
        responses: z.array(
            z.object({
                questionVersionId: positiveIdSchema,
                responseData: z.unknown()
            }).strict()
        ).max(200).optional()
    }).strict().default({}),
    params: z.object({
        attemptId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const adminMonitoringSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        classId: positiveIdSchema.optional(),
        sectionId: positiveIdSchema.optional(),
        subjectId: positiveIdSchema.optional(),
        status: z.enum(["SCHEDULED", "ACTIVE", "CLOSED", "CANCELLED", "ALL"]).default("ALL"),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        limit: z.coerce.number().int().min(1).max(50).default(20)
    }).strict()
});
