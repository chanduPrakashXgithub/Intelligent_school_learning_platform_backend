import { z } from "zod";

const positiveIdSchema = z.string().trim().regex(/^[1-9]\d*$/, "Must be a positive integer string");
const emptyBody = z.object({}).strict();
const emptyParams = z.object({}).strict();
const emptyQuery = z.object({}).strict();

const attachmentIdsSchema = z.array(positiveIdSchema).max(5).default([]);

export const overviewSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: emptyQuery
});

export const listConversationsSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        type: z.enum(["ALL", "DIRECT", "CLASS_GROUP", "GUARDIAN", "SCHOOL_GROUP"]).default("ALL"),
        status: z.enum(["ALL", "ACTIVE", "ARCHIVED", "CLOSED", "RESTRICTED"]).default("ALL"),
        includeArchived: z.enum(["true", "false"]).default("false"),
        search: z.string().trim().max(120).optional(),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        limit: z.coerce.number().int().min(1).max(50).default(20)
    }).strict()
});

export const createConversationSchema = z.object({
    body: z.object({
        conversationType: z.enum(["DIRECT", "GUARDIAN"]).default("DIRECT"),
        recipientUserId: positiveIdSchema,
        sectionId: positiveIdSchema.optional(),
        title: z.string().trim().min(1).max(200).optional(),
        initialMessage: z.string().trim().min(1).max(4000).optional(),
        attachmentMediaAssetIds: attachmentIdsSchema
    }).strict(),
    params: emptyParams,
    query: emptyQuery
});

export const conversationIdParamSchema = z.object({
    body: emptyBody,
    params: z.object({
        conversationId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const updateConversationSchema = z.object({
    body: z.object({
        isMuted: z.boolean().optional(),
        isArchived: z.boolean().optional(),
        status: z.enum(["ACTIVE", "ARCHIVED"]).optional()
    }).strict().refine((data) => Object.keys(data).length > 0, {
        message: "At least one preference or status field must be provided"
    }),
    params: z.object({
        conversationId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const listMessagesSchema = z.object({
    body: emptyBody,
    params: z.object({
        conversationId: positiveIdSchema
    }).strict(),
    query: z.object({
        beforeId: positiveIdSchema.optional(),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        limit: z.coerce.number().int().min(1).max(100).default(30)
    }).strict()
});

export const sendMessageSchema = z.object({
    body: z.object({
        messageType: z.enum(["TEXT", "ATTACHMENT"]).default("TEXT"),
        body: z.string().trim().min(1).max(4000),
        replyToMessageId: positiveIdSchema.optional(),
        attachmentMediaAssetIds: attachmentIdsSchema
    }).strict(),
    params: z.object({
        conversationId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const markConversationReadSchema = z.object({
    body: z.object({
        lastReadMessageId: positiveIdSchema.optional()
    }).strict().default({}),
    params: z.object({
        conversationId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const createClassMessageSchema = z.object({
    body: z.object({
        sectionId: positiveIdSchema,
        title: z.string().trim().min(2).max(200).optional(),
        body: z.string().trim().min(1).max(4000),
        attachmentMediaAssetIds: attachmentIdsSchema
    }).strict(),
    params: emptyParams,
    query: emptyQuery
});

export const listRecipientsSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        sectionId: positiveIdSchema.optional(),
        search: z.string().trim().max(100).optional(),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        limit: z.coerce.number().int().min(1).max(50).default(20)
    }).strict()
});

export const reportMessageSchema = z.object({
    body: z.object({
        reasonCode: z.enum(["HARASSMENT", "SPAM", "INAPPROPRIATE_CONTENT", "PRIVACY_VIOLATION", "OTHER"]),
        explanation: z.string().trim().max(2000).optional()
    }).strict(),
    params: z.object({
        messageId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});
