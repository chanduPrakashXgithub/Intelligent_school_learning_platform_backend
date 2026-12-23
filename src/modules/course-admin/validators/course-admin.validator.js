import { z } from "zod";

const positiveId = z.string().regex(/^[1-9]\d*$/, "Must be a positive numeric ID");
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Must be YYYY-MM-DD");

const paginationQuery = {
    page: z.coerce.number().int().min(1).max(1000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20)
};

export const emptyCourseAdminSchema = z.object({
    params: z.object({}).strict().default({}),
    query: z.object({}).strict().default({}),
    body: z.object({}).strict().default({})
});

export const listCoursesSchema = z.object({
    params: z.object({}).strict().default({}),
    query: z.object({
        search: z.string().trim().max(120).optional(),
        status: z.enum(["ALL", "DRAFT", "PUBLISHED", "ARCHIVED"]).default("ALL"),
        category: z.string().trim().max(100).optional(),
        ...paginationQuery
    }).strict(),
    body: z.object({}).strict().default({})
});

export const courseIdParamSchema = z.object({
    params: z.object({ courseId: positiveId }).strict(),
    query: z.object({}).strict().default({}),
    body: z.object({}).strict().default({})
});

export const createCourseSchema = z.object({
    params: z.object({}).strict().default({}),
    query: z.object({}).strict().default({}),
    body: z.object({
        name: z.string().trim().min(2).max(100),
        code: z.string().trim().min(2).max(30).regex(/^[A-Za-z0-9_-]+$/, "Code may only contain letters, numbers, hyphens, and underscores"),
        description: z.string().trim().max(2000).nullable().optional(),
        category: z.string().trim().max(100).nullable().optional(),
        status: z.enum(["DRAFT", "PUBLISHED"]).default("DRAFT"),
        visibility: z.enum(["PRIVATE", "SCHOOL", "ALL_CLASSES"]).default("SCHOOL")
    }).strict()
});

export const updateCourseSchema = z.object({
    params: z.object({ courseId: positiveId }).strict(),
    query: z.object({}).strict().default({}),
    body: z.object({
        name: z.string().trim().min(2).max(100).optional(),
        code: z.string().trim().min(2).max(30).regex(/^[A-Za-z0-9_-]+$/).optional(),
        description: z.string().trim().max(2000).nullable().optional(),
        category: z.string().trim().max(100).nullable().optional(),
        visibility: z.enum(["PRIVATE", "SCHOOL", "ALL_CLASSES"]).optional()
    }).strict().refine((v) => Object.keys(v).length > 0, "At least one field must be provided")
});

export const getCurriculumSchema = z.object({
    params: z.object({ courseId: positiveId }).strict(),
    query: z.object({
        classId: positiveId.optional()
    }).strict(),
    body: z.object({}).strict().default({})
});

export const createUnitSchema = z.object({
    params: z.object({ courseId: positiveId }).strict(),
    query: z.object({}).strict().default({}),
    body: z.object({
        classId: positiveId,
        title: z.string().trim().min(2).max(200),
        code: z.string().trim().max(50).nullable().optional(),
        displayOrder: z.coerce.number().int().min(1).max(999).default(1)
    }).strict()
});

export const updateUnitSchema = z.object({
    params: z.object({ unitId: positiveId }).strict(),
    query: z.object({}).strict().default({}),
    body: z.object({
        title: z.string().trim().min(2).max(200).optional(),
        code: z.string().trim().max(50).nullable().optional(),
        displayOrder: z.coerce.number().int().min(1).max(999).optional(),
        isActive: z.boolean().optional()
    }).strict().refine((v) => Object.keys(v).length > 0, "At least one field must be provided")
});

export const unitIdParamSchema = z.object({
    params: z.object({ unitId: positiveId }).strict(),
    query: z.object({}).strict().default({}),
    body: z.object({}).strict().default({})
});

export const createChapterSchema = z.object({
    params: z.object({ unitId: positiveId }).strict(),
    query: z.object({}).strict().default({}),
    body: z.object({
        title: z.string().trim().min(2).max(200),
        displayOrder: z.coerce.number().int().min(1).max(999).default(1)
    }).strict()
});

export const updateChapterSchema = z.object({
    params: z.object({ chapterId: positiveId }).strict(),
    query: z.object({}).strict().default({}),
    body: z.object({
        title: z.string().trim().min(2).max(200).optional(),
        displayOrder: z.coerce.number().int().min(1).max(999).optional(),
        isActive: z.boolean().optional()
    }).strict().refine((v) => Object.keys(v).length > 0, "At least one field must be provided")
});

export const chapterIdParamSchema = z.object({
    params: z.object({ chapterId: positiveId }).strict(),
    query: z.object({}).strict().default({}),
    body: z.object({}).strict().default({})
});

export const createTopicSchema = z.object({
    params: z.object({ chapterId: positiveId }).strict(),
    query: z.object({}).strict().default({}),
    body: z.object({
        title: z.string().trim().min(2).max(200),
        description: z.string().trim().max(2000).nullable().optional(),
        displayOrder: z.coerce.number().int().min(1).max(999).default(1),
        estimatedMinutes: z.coerce.number().int().min(5).max(600).default(45)
    }).strict()
});

export const updateTopicSchema = z.object({
    params: z.object({ topicId: positiveId }).strict(),
    query: z.object({}).strict().default({}),
    body: z.object({
        title: z.string().trim().min(2).max(200).optional(),
        description: z.string().trim().max(2000).nullable().optional(),
        displayOrder: z.coerce.number().int().min(1).max(999).optional(),
        estimatedMinutes: z.coerce.number().int().min(5).max(600).optional(),
        isActive: z.boolean().optional()
    }).strict().refine((v) => Object.keys(v).length > 0, "At least one field must be provided")
});

export const topicIdParamSchema = z.object({
    params: z.object({ topicId: positiveId }).strict(),
    query: z.object({}).strict().default({}),
    body: z.object({}).strict().default({})
});

export const createObjectiveSchema = z.object({
    params: z.object({ topicId: positiveId }).strict(),
    query: z.object({}).strict().default({}),
    body: z.object({
        code: z.string().trim().max(50).nullable().optional(),
        objectiveText: z.string().trim().min(3).max(500),
        bloomLevel: z.string().trim().max(30).nullable().optional(),
        displayOrder: z.coerce.number().int().min(1).max(999).default(1)
    }).strict()
});

export const objectiveIdParamSchema = z.object({
    params: z.object({ objectiveId: positiveId }).strict(),
    query: z.object({}).strict().default({}),
    body: z.object({}).strict().default({})
});

export const listLessonsSchema = z.object({
    params: z.object({}).strict().default({}),
    query: z.object({
        courseId: positiveId.optional(),
        classId: positiveId.optional(),
        status: z.enum(["ALL", "ACTIVE", "PUBLISHED", "DRAFT", "ARCHIVED"]).default("ALL"),
        search: z.string().trim().max(120).optional(),
        ...paginationQuery
    }).strict(),
    body: z.object({}).strict().default({})
});

export const lessonIdParamSchema = z.object({
    params: z.object({ lessonId: positiveId }).strict(),
    query: z.object({}).strict().default({}),
    body: z.object({}).strict().default({})
});

export const createLessonSchema = z.object({
    params: z.object({}).strict().default({}),
    query: z.object({}).strict().default({}),
    body: z.object({
        courseId: positiveId,
        classId: positiveId,
        academicYearId: positiveId.optional(),
        primaryTopicId: positiveId.nullable().optional(),
        title: z.string().trim().min(2).max(255),
        description: z.string().trim().max(2000).nullable().optional(),
        durationMinutes: z.coerce.number().int().min(5).max(300).default(45),
        initialStageTitle: z.string().trim().min(2).max(200).default("Introduction & Overview")
    }).strict()
});

export const updateLessonSchema = z.object({
    params: z.object({ lessonId: positiveId }).strict(),
    query: z.object({}).strict().default({}),
    body: z.object({
        title: z.string().trim().min(2).max(255).optional(),
        description: z.string().trim().max(2000).nullable().optional(),
        primaryTopicId: positiveId.nullable().optional(),
        durationMinutes: z.coerce.number().int().min(5).max(300).optional()
    }).strict().refine((v) => Object.keys(v).length > 0, "At least one field must be provided")
});

export const createStageSchema = z.object({
    params: z.object({ lessonId: positiveId }).strict(),
    query: z.object({}).strict().default({}),
    body: z.object({
        stageType: z.string().trim().min(2).max(50).default("INSTRUCTION"),
        title: z.string().trim().min(2).max(200),
        description: z.string().trim().max(1000).nullable().optional(),
        estimatedDurationMinutes: z.coerce.number().int().min(1).max(180).default(10)
    }).strict()
});

export const createBlockSchema = z.object({
    params: z.object({ lessonId: positiveId, stageId: positiveId }).strict(),
    query: z.object({}).strict().default({}),
    body: z.object({
        blockType: z.enum(["TEXT", "IMAGE", "VIDEO", "AUDIO", "FORMULA", "DIAGRAM", "CHART", "PDF", "EXTERNAL_LINK", "PRESENTATION", "INTERACTIVE_ACTIVITY", "KNOWLEDGE_CHECK"]).default("TEXT"),
        title: z.string().trim().min(2).max(200),
        visibility: z.enum(["ALL", "TEACHER", "STUDENT"]).default("ALL"),
        durationMinutes: z.coerce.number().int().min(1).max(120).default(5),
        bodyText: z.string().trim().max(10000).optional(),
        externalUrl: z.string().trim().url().max(1000).optional()
    }).strict()
});

export const listResourcesSchema = z.object({
    params: z.object({}).strict().default({}),
    query: z.object({
        courseId: positiveId.optional(),
        approvalStatus: z.enum(["ALL", "DRAFT", "PENDING_REVIEW", "APPROVED", "REJECTED", "WITHDRAWN", "ARCHIVED"]).default("ALL"),
        resourceType: z.enum(["ALL", "DOCUMENT", "PDF", "WORKSHEET", "IMAGE", "VIDEO", "AUDIO", "PRESENTATION", "DIAGRAM", "CHART", "INTERACTIVE", "EXTERNAL_LINK", "REFERENCE"]).default("ALL"),
        search: z.string().trim().max(120).optional(),
        ...paginationQuery
    }).strict(),
    body: z.object({}).strict().default({})
});

export const createResourceSchema = z.object({
    params: z.object({}).strict().default({}),
    query: z.object({}).strict().default({}),
    body: z.object({
        courseId: positiveId,
        topicId: positiveId.nullable().optional(),
        ownershipType: z.enum(["SCHOOL", "SUBJECT", "PLATFORM"]).default("SUBJECT"),
        visibility: z.enum(["PRIVATE", "SCHOOL", "SUBJECT", "ASSIGNED_SCOPE"]).default("SUBJECT"),
        resourceType: z.enum(["DOCUMENT", "PDF", "WORKSHEET", "IMAGE", "VIDEO", "AUDIO", "PRESENTATION", "DIAGRAM", "CHART", "INTERACTIVE", "EXTERNAL_LINK", "REFERENCE"]),
        title: z.string().trim().min(2).max(255),
        description: z.string().trim().max(2000).nullable().optional(),
        externalUrl: z.string().trim().url().max(1000).nullable().optional(),
        language: z.string().trim().max(30).default("en"),
        difficultyLevel: z.string().trim().max(30).nullable().optional(),
        licenseInfo: z.string().trim().max(255).nullable().optional(),
        approvalStatus: z.enum(["DRAFT", "APPROVED"]).default("APPROVED")
    }).strict()
});

export const updateResourceSchema = z.object({
    params: z.object({ contentItemId: positiveId }).strict(),
    query: z.object({}).strict().default({}),
    body: z.object({
        title: z.string().trim().min(2).max(255).optional(),
        description: z.string().trim().max(2000).nullable().optional(),
        visibility: z.enum(["PRIVATE", "SCHOOL", "SUBJECT", "ASSIGNED_SCOPE"]).optional(),
        approvalStatus: z.enum(["DRAFT", "APPROVED", "REJECTED", "WITHDRAWN", "ARCHIVED"]).optional(),
        difficultyLevel: z.string().trim().max(30).nullable().optional(),
        licenseInfo: z.string().trim().max(255).nullable().optional()
    }).strict().refine((v) => Object.keys(v).length > 0, "At least one field must be provided")
});

export const contentItemIdParamSchema = z.object({
    params: z.object({ contentItemId: positiveId }).strict(),
    query: z.object({}).strict().default({}),
    body: z.object({}).strict().default({})
});

export const listReviewsSchema = z.object({
    params: z.object({}).strict().default({}),
    query: z.object({
        status: z.enum(["ALL", "PENDING_REVIEW", "APPROVED", "REJECTED"]).default("PENDING_REVIEW"),
        ...paginationQuery
    }).strict(),
    body: z.object({}).strict().default({})
});

export const reviewDecisionSchema = z.object({
    params: z.object({ reviewRequestId: positiveId }).strict(),
    query: z.object({}).strict().default({}),
    body: z.object({
        feedback: z.string().trim().max(1000).optional()
    }).strict().default({})
});

export const listTeacherAssignmentsSchema = z.object({
    params: z.object({}).strict().default({}),
    query: z.object({
        courseId: positiveId.optional(),
        teacherId: positiveId.optional(),
        sectionId: positiveId.optional(),
        activeOnly: z.enum(["true", "false"]).optional(),
        ...paginationQuery
    }).strict(),
    body: z.object({}).strict().default({})
});

export const createTeacherAssignmentSchema = z.object({
    params: z.object({}).strict().default({}),
    query: z.object({}).strict().default({}),
    body: z.object({
        teacherId: positiveId,
        courseId: positiveId,
        sectionId: positiveId,
        academicYearId: positiveId.optional(),
        startDate: isoDate.nullable().optional(),
        endDate: isoDate.nullable().optional()
    }).strict()
});

export const updateTeacherAssignmentSchema = z.object({
    params: z.object({ assignmentId: positiveId }).strict(),
    query: z.object({}).strict().default({}),
    body: z.object({
        isActive: z.boolean().optional(),
        startDate: isoDate.nullable().optional(),
        endDate: isoDate.nullable().optional()
    }).strict().refine((v) => Object.keys(v).length > 0, "At least one field must be provided")
});

export const assignmentIdParamSchema = z.object({
    params: z.object({ assignmentId: positiveId }).strict(),
    query: z.object({}).strict().default({}),
    body: z.object({}).strict().default({})
});

export const listEnrollmentsSchema = z.object({
    params: z.object({}).strict().default({}),
    query: z.object({
        sectionId: positiveId.optional(),
        classId: positiveId.optional(),
        status: z.enum(["ALL", "ACTIVE", "TRANSFERRED", "GRADUATED", "WITHDRAWN", "INACTIVE"]).default("ALL"),
        search: z.string().trim().max(120).optional(),
        ...paginationQuery
    }).strict(),
    body: z.object({}).strict().default({})
});

export const createEnrollmentSchema = z.object({
    params: z.object({}).strict().default({}),
    query: z.object({}).strict().default({}),
    body: z.object({
        studentId: positiveId,
        sectionId: positiveId,
        academicYearId: positiveId.optional(),
        rollNumber: z.string().trim().max(30).nullable().optional()
    }).strict()
});

export const updateEnrollmentSchema = z.object({
    params: z.object({ enrollmentId: positiveId }).strict(),
    query: z.object({}).strict().default({}),
    body: z.object({
        sectionId: positiveId.optional(),
        rollNumber: z.string().trim().max(30).nullable().optional(),
        status: z.enum(["ACTIVE", "TRANSFERRED", "GRADUATED", "WITHDRAWN", "INACTIVE"]).optional()
    }).strict().refine((v) => Object.keys(v).length > 0, "At least one field must be provided")
});

export const listAnnouncementsSchema = z.object({
    params: z.object({}).strict().default({}),
    query: z.object({
        status: z.enum(["ALL", "DRAFT", "PUBLISHED"]).default("ALL"),
        ...paginationQuery
    }).strict(),
    body: z.object({}).strict().default({})
});

export const createAnnouncementSchema = z.object({
    params: z.object({}).strict().default({}),
    query: z.object({}).strict().default({}),
    body: z.object({
        title: z.string().trim().min(3).max(200),
        body: z.string().trim().min(5).max(4000),
        audienceScope: z.enum(["SCHOOL_WIDE", "TEACHERS", "SECTION"]).default("SCHOOL_WIDE"),
        sectionId: positiveId.nullable().optional(),
        priority: z.enum(["LOW", "NORMAL", "HIGH", "URGENT"]).default("NORMAL"),
        publishNow: z.boolean().default(true)
    }).strict()
});

export const announcementIdParamSchema = z.object({
    params: z.object({ announcementId: positiveId }).strict(),
    query: z.object({}).strict().default({}),
    body: z.object({}).strict().default({})
});

export const analyticsQuerySchema = z.object({
    params: z.object({}).strict().default({}),
    query: z.object({
        courseId: positiveId.optional(),
        classId: positiveId.optional()
    }).strict(),
    body: z.object({}).strict().default({})
});

export const auditLogsQuerySchema = z.object({
    params: z.object({}).strict().default({}),
    query: z.object({
        entityType: z.string().trim().max(50).optional(),
        ...paginationQuery
    }).strict(),
    body: z.object({}).strict().default({})
});

export const updateProfileSchema = z.object({
    params: z.object({}).strict().default({}),
    query: z.object({}).strict().default({}),
    body: z.object({
        name: z.string().trim().min(2).max(150).optional(),
        jobTitle: z.string().trim().max(120).nullable().optional(),
        department: z.string().trim().max(120).nullable().optional(),
        bio: z.string().trim().max(500).nullable().optional(),
        expectedVersion: z.coerce.number().int().min(1).optional()
    }).strict().refine((v) => Object.keys(v).some((k) => k !== "expectedVersion"), "At least one profile field must be provided")
});

export const updatePreferencesSchema = z.object({
    params: z.object({}).strict().default({}),
    query: z.object({}).strict().default({}),
    body: z.record(z.string().min(1).max(100), z.unknown()).refine(
        (obj) => Object.keys(obj).length > 0 && Object.keys(obj).length <= 20,
        "Provide between 1 and 20 preference entries"
    )
});

export const changePasswordSchema = z.object({
    params: z.object({}).strict().default({}),
    query: z.object({}).strict().default({}),
    body: z.object({
        currentPassword: z.string().min(1).max(200),
        newPassword: z.string().min(8).max(200)
    }).strict()
});
