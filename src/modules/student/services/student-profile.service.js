import { withTransaction } from "../../../core/database/transaction.js";
import { studentContextService } from "./student-context.service.js";
import { studentProfileRepository } from "../repositories/student-profile.repository.js";
import {
    STUDENT_DASHBOARD_WIDGET_KEYS,
    studentDashboardPreferencesSchema
} from "../validators/student-profile.validator.js";
import { mediaService } from "../../media/media.service.js";
import {
    changeUserPassword,
    getUserSessionsSummary
} from "../../auth/auth.service.js";
import { ConflictError } from "../../../core/errors/conflict.error.js";
import { ForbiddenError } from "../../../core/errors/forbidden.error.js";
import { NotFoundError } from "../../../core/errors/not-found.error.js";
import { UnprocessableEntityError } from "../../../core/errors/unprocessable-entity.error.js";
import { ValidationError } from "../../../core/errors/validation.error.js";

function sanitizePlainText(value) {
    if (value === null) return null;
    if (typeof value !== "string") return null;
    return value
        .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, " ")
        .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/\r\n/g, "\n")
        .replace(/[ \t]+/g, " ")
        .trim();
}

export const STUDENT_PRIVACY_GOVERNANCE = Object.freeze({
    readOnlyInstitutionalFields: [
        { field: "name", owner: "SCHOOL_ADMIN", reason: "Managed centrally in institutional user directory" },
        { field: "email", owner: "SCHOOL_ADMIN", reason: "Institutional sign-in identity" },
        { field: "role", owner: "SYSTEM", reason: "Role-based access control boundary" },
        { field: "admissionNumber", owner: "SCHOOL_ADMIN", reason: "School-issued student admission identifier" },
        { field: "rollNumber", owner: "SCHOOL_ADMIN", reason: "Section-assigned student roll number" },
        { field: "activeEnrollment", owner: "SCHOOL_ADMIN", reason: "Class, section, and academic year managed by school admin" },
        { field: "schoolName", owner: "SCHOOL_ADMIN", reason: "Institutional tenant metadata" },
        { field: "schoolTimezone", owner: "SCHOOL_ADMIN", reason: "Authoritative schedule and assessment clock" }
    ],
    restrictedFieldsExcludedFromSelfProfile: [
        "guardianName",
        "guardianRelationship",
        "guardianPhone",
        "guardianEmail",
        "emergencyContact",
        "address",
        "bloodGroup"
    ],
    selfEditableFields: [
        { field: "preferredName", maxLength: 150 },
        { field: "bio", maxLength: 500 },
        { field: "profileAvatar", maxBytes: 5 * 1024 * 1024, allowedMimeTypes: ["image/jpeg", "image/png", "image/webp"] }
    ],
    selfEditablePreferences: [
        "ui.theme",
        "ui.language",
        "ui.dateFormat",
        "ui.timeFormat",
        "ui.displayTimezone",
        "accessibility.highContrast",
        "accessibility.reducedMotion",
        "student.dashboard.widgets"
    ]
});

export function buildDefaultStudentPreferences(schoolTimezone = "Asia/Kolkata") {
    return {
        "ui.theme": "system",
        "ui.language": "en",
        "ui.dateFormat": "YYYY-MM-DD",
        "ui.timeFormat": "12h",
        "ui.displayTimezone": schoolTimezone,
        "accessibility.highContrast": false,
        "accessibility.reducedMotion": false,
        "student.dashboard.widgets": {
            layoutMode: "STANDARD",
            visibleWidgets: [...STUDENT_DASHBOARD_WIDGET_KEYS],
            compactMode: false
        }
    };
}

export const createStudentProfileService = ({
    contextService = studentContextService,
    repository = studentProfileRepository,
    media = mediaService,
    authOps = { changeUserPassword, getUserSessionsSummary }
} = {}) => ({
    async getProfile({ schoolId, userId }) {
        const ctx = await contextService.getStudentContext({ schoolId, studentId: userId });

        let avatar = null;
        if (ctx.profileMeta.profileMediaAssetId) {
            try {
                const signed = await media.createSignedDownloadUrl({
                    schoolId,
                    mediaAssetId: ctx.profileMeta.profileMediaAssetId,
                    expiresInSeconds: 300
                });
                avatar = {
                    mediaAssetId: String(ctx.profileMeta.profileMediaAssetId),
                    downloadUrl: signed.url ?? signed.downloadUrl,
                    mimeType: signed.mimeType,
                    expiresInSeconds: signed.expiresInSeconds
                };
            } catch {
                avatar = {
                    mediaAssetId: String(ctx.profileMeta.profileMediaAssetId),
                    downloadUrl: null,
                    unavailableReason: "AVATAR_ASSET_NOT_READY"
                };
            }
        }

        return {
            identity: {
                userId: ctx.student.userId,
                name: ctx.student.name,
                email: ctx.student.email,
                role: "STUDENT",
                admissionNumber: ctx.student.admissionNumber,
                lastLoginAt: ctx.student.lastLoginAt
            },
            school: ctx.school,
            accessStatus: ctx.accessStatus,
            activeEnrollment: ctx.activeEnrollment,
            previousEnrollments: ctx.previousEnrollments,
            profile: {
                preferredName: ctx.student.preferredName,
                bio: ctx.profileMeta.bio,
                avatar,
                version: ctx.profileMeta.version,
                updatedAt: ctx.profileMeta.updatedAt
            }
        };
    },

    async updateProfile({ schoolId, userId, payload }) {
        const preferredName = payload.preferredName !== undefined
            ? sanitizePlainText(payload.preferredName)
            : undefined;
        const bio = payload.bio !== undefined
            ? sanitizePlainText(payload.bio)
            : undefined;

        if (typeof payload.preferredName === "string" && payload.preferredName.trim().length > 0 && !preferredName) {
            throw new ValidationError("preferredName must contain readable plain text");
        }
        if (typeof payload.bio === "string" && payload.bio.trim().length > 0 && !bio) {
            throw new ValidationError("bio must contain readable plain text");
        }

        await contextService.getStudentContext({ schoolId, studentId: userId });

        await withTransaction(async (connection) => {
            const current = await repository.getStudentProfileRow(schoolId, userId, connection, { forUpdate: true });
            const currentVersion = Number(current?.version ?? 1);
            if (payload.expectedVersion !== undefined && Number(payload.expectedVersion) !== currentVersion) {
                throw new ConflictError(
                    "Profile was modified concurrently; refresh before saving",
                    { currentVersion },
                    "PROFILE_VERSION_CONFLICT"
                );
            }

            const updated = await repository.ensureAndUpdateProfile({
                schoolId,
                userId,
                preferredName,
                bio
            }, connection);

            await repository.appendProfileAudit({
                schoolId,
                userId,
                actorUserId: userId,
                action: "PROFILE_UPDATED",
                entityType: "STUDENT_PROFILE",
                entityId: updated.id,
                changeMetadata: {
                    updatedFields: [
                        preferredName !== undefined ? "preferredName" : null,
                        bio !== undefined ? "bio" : null
                    ].filter(Boolean),
                    newVersion: Number(updated.version)
                }
            }, connection);
        });

        return this.getProfile({ schoolId, userId });
    },

    getPrivacySummary() {
        return STUDENT_PRIVACY_GOVERNANCE;
    },

    async requestAvatarUpload({ schoolId, userId, payload, idempotencyKey = null }) {
        await contextService.getStudentContext({ schoolId, studentId: userId });
        return media.requestUpload({
            schoolId,
            userId,
            payload: {
                assetType: "AVATAR",
                originalFilename: payload.originalFilename,
                mimeType: payload.mimeType,
                expectedByteSize: payload.expectedByteSize
            },
            idempotencyKey
        });
    },

    async completeAvatarUpload({ schoolId, userId, mediaAssetId }) {
        await contextService.getStudentContext({ schoolId, studentId: userId });

        const existingAsset = await media.findByIdInSchool(schoolId, mediaAssetId);
        if (!existingAsset || existingAsset.processingStatus === "DELETED") {
            throw new NotFoundError("Media asset not found");
        }
        if (String(existingAsset.uploadedBy) !== String(userId)) {
            throw new ForbiddenError("You can only link your own uploaded avatar asset", "NOT_RESOURCE_OWNER");
        }
        if (existingAsset.assetType !== "AVATAR") {
            throw new UnprocessableEntityError("Linked media asset must be of type AVATAR", "INVALID_AVATAR_ASSET_TYPE");
        }

        const completedAsset = existingAsset.processingStatus === "READY" && existingAsset.scanStatus === "CLEAN"
            ? existingAsset
            : await media.completeUpload({ schoolId, userId, mediaAssetId });

        const previousAssetId = await withTransaction(async (connection) => {
            const current = await repository.getStudentProfileRow(schoolId, userId, connection, { forUpdate: true });
            const oldAssetId = current?.profileMediaAssetId ? String(current.profileMediaAssetId) : null;
            const updated = await repository.ensureAndUpdateProfile({
                schoolId,
                userId,
                profileMediaAssetId: String(mediaAssetId)
            }, connection);

            await repository.appendProfileAudit({
                schoolId,
                userId,
                actorUserId: userId,
                action: "PROFILE_AVATAR_UPDATED",
                entityType: "STUDENT_PROFILE",
                entityId: updated.id,
                changeMetadata: { mediaAssetId: String(mediaAssetId) }
            }, connection);
            return oldAssetId;
        });

        if (previousAssetId && previousAssetId !== String(mediaAssetId)) {
            try {
                await media.deleteMedia({ schoolId, userId, mediaAssetId: previousAssetId });
            } catch {
                // Safe cleanup only; DB reference already detached
            }
        }

        const signed = await media.createSignedDownloadUrl({
            schoolId,
            mediaAssetId,
            expiresInSeconds: 300
        });

        return {
            mediaAssetId: String(mediaAssetId),
            processingStatus: completedAsset.processingStatus || "READY",
            scanStatus: completedAsset.scanStatus || "CLEAN",
            downloadUrl: signed.url ?? signed.downloadUrl,
            mimeType: signed.mimeType,
            expiresInSeconds: signed.expiresInSeconds
        };
    },

    async deleteAvatar({ schoolId, userId }) {
        await contextService.getStudentContext({ schoolId, studentId: userId });

        const previousAssetId = await withTransaction(async (connection) => {
            const current = await repository.getStudentProfileRow(schoolId, userId, connection, { forUpdate: true });
            const oldAssetId = current?.profileMediaAssetId ? String(current.profileMediaAssetId) : null;
            if (!oldAssetId) {
                return null;
            }
            const updated = await repository.ensureAndUpdateProfile({
                schoolId,
                userId,
                profileMediaAssetId: null
            }, connection);
            await repository.appendProfileAudit({
                schoolId,
                userId,
                actorUserId: userId,
                action: "PROFILE_AVATAR_REMOVED",
                entityType: "STUDENT_PROFILE",
                entityId: updated.id,
                changeMetadata: { previousMediaAssetId: oldAssetId }
            }, connection);
            return oldAssetId;
        });

        if (previousAssetId) {
            try {
                await media.deleteMedia({ schoolId, userId, mediaAssetId: previousAssetId });
            } catch {
                // Safe cleanup
            }
        }

        return { deleted: true };
    },

    async getPreferences({ schoolId, userId }) {
        const ctx = await contextService.getStudentContext({ schoolId, studentId: userId });
        const stored = await repository.getUserPreferencesMap(schoolId, userId);
        const defaults = buildDefaultStudentPreferences(ctx.school.timezone);
        const merged = { ...defaults };

        for (const key of STUDENT_PRIVACY_GOVERNANCE.selfEditablePreferences) {
            if (stored[key] !== undefined) {
                if (key === "student.dashboard.widgets") {
                    const parsed = studentDashboardPreferencesSchema.safeParse(stored[key]);
                    merged[key] = parsed.success
                        ? { ...parsed.data, visibleWidgets: [...parsed.data.visibleWidgets] }
                        : defaults[key];
                } else {
                    merged[key] = stored[key];
                }
            }
        }

        return {
            preferences: merged,
            schoolTimezone: ctx.school.timezone
        };
    },

    async updatePreferences({ schoolId, userId, payload }) {
        await contextService.getStudentContext({ schoolId, studentId: userId });
        await withTransaction(async (connection) => {
            const entries = Object.entries(payload);
            for (const [key, value] of entries) {
                await repository.upsertPreference({ schoolId, userId, key, value }, connection);
            }
            await repository.appendProfileAudit({
                schoolId,
                userId,
                actorUserId: userId,
                action: "PREFERENCES_UPDATED",
                entityType: "USER_PREFERENCES",
                entityId: userId,
                changeMetadata: { updatedKeys: entries.map(([k]) => k) }
            }, connection);
        });

        return this.getPreferences({ schoolId, userId });
    },

    async getAccountSecuritySummary({ schoolId, userId, currentSessionJti = null }) {
        return authOps.getUserSessionsSummary({ userId, schoolId, currentSessionJti });
    },

    async changeAccountPassword({ schoolId, userId, payload }) {
        const result = await authOps.changeUserPassword({
            userId,
            schoolId,
            currentPassword: payload.currentPassword,
            newPassword: payload.newPassword
        });
        try {
            await repository.appendProfileAudit({
                schoolId,
                userId,
                actorUserId: userId,
                action: "PASSWORD_CHANGED",
                entityType: "USER_SECURITY",
                entityId: userId,
                changeMetadata: { sessionsRevoked: true }
            });
        } catch {
            // Password change already committed
        }
        return result;
    }
});

export const studentProfileService = createStudentProfileService();
