import { z } from "zod";
import { safeExternalUrlSchema } from "../teaching-studio/studio.validator.js";

const positiveIdSchema = z.string().trim().regex(/^[1-9]\d*$/, "Must be a positive integer string");
const emptyBody = z.object({}).strict();
const emptyParams = z.object({}).strict();

const RESOURCE_TYPES = [
    "DOCUMENT", "PDF", "WORKSHEET", "IMAGE", "VIDEO", "AUDIO",
    "PRESENTATION", "DIAGRAM", "CHART", "INTERACTIVE", "EXTERNAL_LINK", "REFERENCE"
];

export const listResourcesSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        search: z.string().trim().max(100).optional(),
        subjectId: positiveIdSchema.optional(),
        topicId: positiveIdSchema.optional(),
        resourceType: z.enum(RESOURCE_TYPES).optional(),
        ownershipType: z.enum(["PLATFORM", "SUBJECT", "SCHOOL", "TEACHER_SHARED", "TEACHER_PRIVATE"]).optional(),
        approvalStatus: z.enum(["DRAFT", "PENDING_REVIEW", "APPROVED", "REJECTED", "WITHDRAWN", "ARCHIVED"]).optional(),
        language: z.string().trim().max(30).optional(),
        sort: z.enum(["recentlyAdded", "recentlyUpdated", "title", "mostUsed"]).default("recentlyUpdated"),
        page: z.coerce.number().int().min(1).default(1),
        limit: z.coerce.number().int().min(1).max(50).default(20)
    }).strict()
});

export const listMyResourcesSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        status: z.enum(["DRAFT", "PENDING_REVIEW", "APPROVED", "REJECTED", "WITHDRAWN", "ARCHIVED", "ALL"]).default("ALL"),
        resourceType: z.enum(RESOURCE_TYPES).optional(),
        search: z.string().trim().max(100).optional(),
        page: z.coerce.number().int().min(1).default(1),
        limit: z.coerce.number().int().min(1).max(50).default(20)
    }).strict()
});

export const contentItemParamSchema = z.object({
    body: emptyBody,
    params: z.object({ contentItemId: positiveIdSchema }).strict(),
    query: emptyBody
});

export const contentItemVersionParamSchema = z.object({
    body: emptyBody,
    params: z.object({
        contentItemId: positiveIdSchema,
        versionId: positiveIdSchema
    }).strict(),
    query: emptyBody
});

export const createMyResourceSchema = z.object({
    body: z.object({
        subjectId: positiveIdSchema,
        topicId: positiveIdSchema.nullable().optional(),
        resourceType: z.enum(RESOURCE_TYPES),
        title: z.string().trim().min(2).max(255),
        description: z.string().trim().max(2000).nullable().optional(),
        keywords: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
        language: z.string().trim().min(2).max(30).default("en"),
        difficultyLevel: z.string().trim().max(30).nullable().optional(),
        licenseInfo: z.string().trim().max(255).nullable().optional(),
        visibility: z.enum(["PRIVATE", "SCHOOL"]).default("PRIVATE"),
        mediaAssetId: positiveIdSchema.nullable().optional(),
        externalUrl: safeExternalUrlSchema.optional(),
        contentData: z.record(z.string(), z.unknown()).default({})
    }).strict(),
    params: emptyParams,
    query: emptyBody
});

export const updateResourceMetadataSchema = z.object({
    body: z.object({
        title: z.string().trim().min(2).max(255).optional(),
        description: z.string().trim().max(2000).nullable().optional(),
        keywords: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
        language: z.string().trim().min(2).max(30).optional(),
        difficultyLevel: z.string().trim().max(30).nullable().optional(),
        licenseInfo: z.string().trim().max(255).nullable().optional(),
        sharingMode: z.enum(["TEACHER_PRIVATE", "TEACHER_SHARED"]).optional()
    }).strict(),
    params: z.object({ contentItemId: positiveIdSchema }).strict(),
    query: emptyBody
});

export const collectionCreateSchema = z.object({
    body: z.object({
        title: z.string().trim().min(1).max(150),
        description: z.string().trim().max(500).nullable().optional()
    }).strict(),
    params: emptyParams,
    query: emptyBody
});

export const collectionUpdateSchema = z.object({
    body: z.object({
        title: z.string().trim().min(1).max(150).optional(),
        description: z.string().trim().max(500).nullable().optional()
    }).strict(),
    params: z.object({ collectionId: positiveIdSchema }).strict(),
    query: emptyBody
});

export const collectionIdParamSchema = z.object({
    body: emptyBody,
    params: z.object({ collectionId: positiveIdSchema }).strict(),
    query: emptyBody
});

export const collectionAddItemSchema = z.object({
    body: z.object({
        contentItemId: positiveIdSchema
    }).strict(),
    params: z.object({ collectionId: positiveIdSchema }).strict(),
    query: emptyBody
});

export const collectionItemDeleteSchema = z.object({
    body: emptyBody,
    params: z.object({
        collectionId: positiveIdSchema,
        itemId: positiveIdSchema
    }).strict(),
    query: emptyBody
});

export const favoriteCreateSchema = z.object({
    body: z.object({ contentItemId: positiveIdSchema }).strict(),
    params: emptyParams,
    query: emptyBody
});

export const attachResourceRefSchema = z.object({
    body: z.object({
        contentItemId: positiveIdSchema,
        contentItemVersionId: positiveIdSchema,
        lessonBlockId: positiveIdSchema.optional(),
        usageType: z.string().trim().min(1).max(50).default("REFERENCE"),
        displayConfig: z.record(z.string(), z.unknown()).nullable().optional(),
        expectedRevision: z.coerce.number().int().min(1).optional()
    }).strict(),
    params: z.object({ lessonId: positiveIdSchema }).strict(),
    query: emptyBody
});

export const reviewActionSchema = z.object({
    body: z.object({
        feedback: z.string().trim().max(1000).optional()
    }).strict(),
    params: z.object({ reviewRequestId: positiveIdSchema }).strict(),
    query: emptyBody
});
