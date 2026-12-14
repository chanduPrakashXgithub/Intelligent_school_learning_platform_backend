import { z } from "zod";

const positiveIdSchema = z.string().trim().regex(/^[1-9]\d*$/, "Must be a positive integer string");
const emptyBody = z.object({}).strict();
const emptyParams = z.object({}).strict();
const emptyQuery = z.object({}).strict();

export const STUDENT_DASHBOARD_WIDGET_KEYS = [
    "TODAY_CLASSES",
    "CONTINUE_LEARNING",
    "UPCOMING_ASSESSMENTS",
    "LIVE_SESSIONS",
    "NOTIFICATIONS",
    "PROGRESS_SUMMARY"
];

export const studentDashboardPreferencesSchema = z.object({
    layoutMode: z.enum(["STANDARD", "COMPACT"]).default("STANDARD"),
    visibleWidgets: z.array(z.enum(STUDENT_DASHBOARD_WIDGET_KEYS)).min(1).max(6).default(STUDENT_DASHBOARD_WIDGET_KEYS),
    compactMode: z.boolean().default(false)
}).strict();

function isValidIanaTimezone(value) {
    if (typeof value !== "string" || !value.trim()) return false;
    try {
        new Intl.DateTimeFormat("en-CA", { timeZone: value.trim() });
        return true;
    } catch {
        return false;
    }
}

export const getStudentProfileSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: emptyQuery
});

export const updateStudentProfileSchema = z.object({
    body: z.object({
        preferredName: z.string().trim().max(150).nullable().optional(),
        bio: z.string().trim().max(500).nullable().optional(),
        expectedVersion: z.number().int().min(1).optional()
    }).strict().refine((data) => (
        data.preferredName !== undefined || data.bio !== undefined
    ), {
        message: "At least one editable profile field must be provided"
    }),
    params: emptyParams,
    query: emptyQuery
});

export const studentAvatarUploadRequestSchema = z.object({
    body: z.object({
        originalFilename: z.string().trim().min(1).max(200),
        mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
        expectedByteSize: z.number().int().min(1).max(5 * 1024 * 1024)
    }).strict(),
    params: emptyParams,
    query: emptyQuery
});

export const studentAvatarCompleteSchema = z.object({
    body: z.object({
        mediaAssetId: positiveIdSchema
    }).strict(),
    params: emptyParams,
    query: emptyQuery
});

export const updateStudentPreferencesSchema = z.object({
    body: z.object({
        "ui.theme": z.enum(["light", "dark", "system"]).optional(),
        "ui.language": z.enum(["en", "hi", "es", "fr"]).optional(),
        "ui.dateFormat": z.enum(["YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY"]).optional(),
        "ui.timeFormat": z.enum(["12h", "24h"]).optional(),
        "ui.displayTimezone": z.string().trim().refine(isValidIanaTimezone, "Must be a valid IANA timezone").optional(),
        "accessibility.highContrast": z.boolean().optional(),
        "accessibility.reducedMotion": z.boolean().optional(),
        "student.dashboard.widgets": studentDashboardPreferencesSchema.optional()
    }).strict().refine((data) => Object.keys(data).length > 0, {
        message: "At least one allowlisted preference key must be provided"
    }),
    params: emptyParams,
    query: emptyQuery
});

export const studentChangePasswordSchema = z.object({
    body: z.object({
        currentPassword: z.string().min(1).max(128),
        newPassword: z.string()
            .min(10, "Password must be at least 10 characters")
            .max(128)
            .regex(/[A-Z]/, "Password must include an uppercase letter")
            .regex(/[a-z]/, "Password must include a lowercase letter")
            .regex(/\d/, "Password must include a digit")
            .regex(/[^A-Za-z0-9]/, "Password must include a special character")
    }).strict(),
    params: emptyParams,
    query: emptyQuery
});
