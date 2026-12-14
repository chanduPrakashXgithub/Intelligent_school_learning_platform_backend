import { z } from "zod";

const positiveIdSchema = z.string().trim().regex(/^[1-9]\d*$/, "Must be a positive integer string");
const emptyBody = z.object({}).strict();
const emptyParams = z.object({}).strict();
const emptyQuery = z.object({}).strict();

export const NOTIFICATION_CATEGORIES = ["TIMETABLE", "ASSESSMENT", "CLASSROOM", "COMMUNICATION", "SYSTEM", "RESOURCE"];

export const emptyQuerySchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: emptyQuery
});

export const listNotificationsSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        status: z.enum(["ALL", "UNREAD", "READ"]).default("ALL"),
        unreadOnly: z.enum(["true", "false"]).optional(),
        category: z.enum(["ALL", ...NOTIFICATION_CATEGORIES]).default("ALL"),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        limit: z.coerce.number().int().min(1).max(50).default(20)
    }).strict()
});

export const notificationIdParamSchema = z.object({
    body: emptyBody,
    params: z.object({
        notificationId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const markAllReadSchema = z.object({
    body: z.object({
        category: z.enum(NOTIFICATION_CATEGORIES).optional()
    }).strict().default({}),
    params: emptyParams,
    query: emptyQuery
});

export const listAnnouncementsSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        priority: z.enum(["ALL", "LOW", "NORMAL", "HIGH", "URGENT"]).default("ALL"),
        requiresAcknowledgment: z.enum(["ALL", "TRUE", "FALSE"]).default("ALL"),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        limit: z.coerce.number().int().min(1).max(50).default(20)
    }).strict()
});

export const announcementIdParamSchema = z.object({
    body: emptyBody,
    params: z.object({
        announcementId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const createAnnouncementSchema = z.object({
    body: z.object({
        academicYearId: positiveIdSchema.optional(),
        title: z.string().trim().min(2).max(255),
        body: z.string().trim().min(1).max(10000),
        priority: z.enum(["LOW", "NORMAL", "HIGH", "URGENT"]).default("NORMAL"),
        audienceScope: z.enum(["SCHOOL_WIDE", "TEACHERS", "SECTION"]).default("SCHOOL_WIDE"),
        sectionId: positiveIdSchema.nullable().optional(),
        requiresAcknowledgment: z.boolean().default(false),
        expiresAt: z.string().trim().optional().nullable()
    }).strict(),
    params: emptyParams,
    query: emptyQuery
});

export const updateNotificationPreferencesSchema = z.object({
    body: z.object({
        channels: z.object({
            IN_APP: z.boolean().optional(),
            EMAIL: z.boolean().optional(),
            PUSH: z.boolean().optional()
        }).strict().optional(),
        categories: z.object({
            TIMETABLE: z.boolean().optional(),
            ASSESSMENT: z.boolean().optional(),
            CLASSROOM: z.boolean().optional(),
            COMMUNICATION: z.boolean().optional(),
            SYSTEM: z.boolean().optional(),
            RESOURCE: z.boolean().optional()
        }).strict().optional()
    }).strict().refine((v) => v.channels !== undefined || v.categories !== undefined, "Provide channels or categories to update"),
    params: emptyParams,
    query: emptyQuery
});
