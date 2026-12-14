import { withTransaction } from "../../../core/database/transaction.js";
import { teacherProfileRepository } from "../repositories/teacher-profile.repository.js";
import { mediaService } from "../../media/media.service.js";
import {
    changeUserPassword,
    getUserSessionsSummary
} from "../../auth/auth.service.js";
import {
    DEFAULT_DASHBOARD_PREFERENCES,
    validateDashboardPreferences
} from "../adapters/preferences.adapter.js";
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

export const PRIVACY_AND_FIELD_GOVERNANCE = Object.freeze({
    readOnlyInstitutionalFields: [
        { field: "name", owner: "SCHOOL_ADMIN", reason: "Managed centrally in institutional user directory" },
        { field: "email", owner: "SCHOOL_ADMIN", reason: "Institutional sign-in identity" },
        { field: "role", owner: "SYSTEM", reason: "Role-based access control boundary" },
        { field: "schoolName", owner: "SCHOOL_ADMIN", reason: "Institutional tenant metadata" },
        { field: "schoolTimezone", owner: "SCHOOL_ADMIN", reason: "Authoritative schedule and assessment clock" },
        { field: "assignments", owner: "SCHOOL_ADMIN", reason: "Class, section, and subject assignments managed by school admin" }
    ],
    selfEditableFields: [
        { field: "professionalBiography", maxLength: 2000 },
        { field: "qualifications", maxLength: 500 },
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
        "dashboard.widgets"
    ]
});

export function buildDefaultPreferences(schoolTimezone = "Asia/Kolkata") {
    return {
        "ui.theme": "system",
        "ui.language": "en",
        "ui.dateFormat": "YYYY-MM-DD",
        "ui.timeFormat": "12h",
        "ui.displayTimezone": schoolTimezone,
        "accessibility.highContrast": false,
        "accessibility.reducedMotion": false,
        "dashboard.widgets": {
            ...DEFAULT_DASHBOARD_PREFERENCES,
            visibleWidgets: [...DEFAULT_DASHBOARD_PREFERENCES.visibleWidgets]
        }
    };
}

export const createTeacherProfileService = ({
    repository = teacherProfileRepository,
    media = mediaService,
    authOps = { changeUserPassword, getUserSessionsSummary }
} = {}) => ({
    async getProfile({ schoolId, userId, teacherId }) {
        const identity = await repository.getTeacherIdentityAndSchool(schoolId, userId);
        if (!identity) {
            throw new NotFoundError("Teacher profile not found");
        }
        const [profileRow, assignments] = await Promise.all([
            repository.getTeacherProfileRow(schoolId, userId),
            repository.listTeacherAssignmentsSummary(schoolId, teacherId, identity.schoolTimezone)
        ]);

        let avatar = null;
        if (profileRow?.profileMediaAssetId) {
            try {
                const signed = await media.createSignedDownloadUrl({
                    schoolId,
                    mediaAssetId: profileRow.profileMediaAssetId,
                    expiresInSeconds: 300
                });
                avatar = {
                    mediaAssetId: String(profileRow.profileMediaAssetId),
                    downloadUrl: signed.url ?? signed.downloadUrl,
                    mimeType: signed.mimeType,
                    expiresInSeconds: signed.expiresInSeconds
                };
            } catch {
                avatar = {
                    mediaAssetId: String(profileRow.profileMediaAssetId),
                    downloadUrl: null,
                    unavailableReason: "AVATAR_ASSET_NOT_READY"
                };
            }
        }

        return {
            identity: {
                userId: String(identity.userId),
                name: identity.name,
                email: identity.email,
                role: identity.role,
                isActive: Boolean(identity.isActive),
                lastLoginAt: identity.lastLoginAt ? new Date(identity.lastLoginAt).toISOString() : null
            },
            school: {
                schoolId: String(identity.schoolId),
                schoolCode: identity.schoolCode,
                schoolName: identity.schoolName,
                schoolTimezone: identity.schoolTimezone
            },
            profile: {
                professionalBiography: profileRow?.professionalBiography ?? null,
                qualifications: profileRow?.qualifications ?? null,
                avatar,
                version: Number(profileRow?.version ?? 1),
                updatedAt: profileRow?.updatedAt ? new Date(profileRow.updatedAt).toISOString() : null
            },
            assignments
        };
    },

    async updateProfile({ schoolId, userId, teacherId, payload }) {
        const bio = payload.professionalBiography !== undefined
            ? sanitizePlainText(payload.professionalBiography)
            : undefined;
        const qual = payload.qualifications !== undefined
            ? sanitizePlainText(payload.qualifications)
            : undefined;

        if (typeof payload.professionalBiography === "string" && payload.professionalBiography.trim().length > 0 && !bio) {
            throw new ValidationError("professionalBiography must contain readable plain text");
        }
        if (typeof payload.qualifications === "string" && payload.qualifications.trim().length > 0 && !qual) {
            throw new ValidationError("qualifications must contain readable plain text");
        }

        await withTransaction(async (connection) => {
            const current = await repository.getTeacherProfileRow(schoolId, userId, connection, { forUpdate: true });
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
                professionalBiography: bio,
                qualifications: qual
            }, connection);

            await repository.appendProfileAudit({
                schoolId,
                userId,
                actorUserId: userId,
                action: "PROFILE_UPDATED",
                entityType: "TEACHER_PROFILE",
                entityId: updated.id,
                changeMetadata: {
                    updatedFields: [
                        bio !== undefined ? "professionalBiography" : null,
                        qual !== undefined ? "qualifications" : null
                    ].filter(Boolean),
                    newVersion: Number(updated.version)
                }
            }, connection);
        });

        return this.getProfile({ schoolId, userId, teacherId });
    },

    async getAssignments({ schoolId, userId, teacherId }) {
        const identity = await repository.getTeacherIdentityAndSchool(schoolId, userId);
        if (!identity) {
            throw new NotFoundError("Teacher not found");
        }
        const assignments = await repository.listTeacherAssignmentsSummary(schoolId, teacherId, identity.schoolTimezone);
        return {
            schoolTimezone: identity.schoolTimezone,
            assignments
        };
    },

    getPrivacySummary() {
        return PRIVACY_AND_FIELD_GOVERNANCE;
    },

    async requestAvatarUpload({ schoolId, userId, payload, idempotencyKey = null }) {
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
            const current = await repository.getTeacherProfileRow(schoolId, userId, connection, { forUpdate: true });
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
                entityType: "TEACHER_PROFILE",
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
        const previousAssetId = await withTransaction(async (connection) => {
            const current = await repository.getTeacherProfileRow(schoolId, userId, connection, { forUpdate: true });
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
                entityType: "TEACHER_PROFILE",
                entityId: updated.id,
                changeMetadata: { previousMediaAssetId: oldAssetId }
            }, connection);
            return oldAssetId;
        });

        if (previousAssetId) {
            try {
                await media.deleteMedia({ schoolId, userId, mediaAssetId: previousAssetId });
            } catch {
                // Safe cleanup if referenced elsewhere
            }
        }

        return { deleted: true };
    },

    async getPreferences({ schoolId, userId }) {
        const identity = await repository.getTeacherIdentityAndSchool(schoolId, userId);
        if (!identity) {
            throw new NotFoundError("Teacher not found");
        }
        const stored = await repository.getUserPreferencesMap(schoolId, userId);
        const defaults = buildDefaultPreferences(identity.schoolTimezone);
        const merged = { ...defaults };

        for (const key of PRIVACY_AND_FIELD_GOVERNANCE.selfEditablePreferences) {
            if (stored[key] !== undefined) {
                if (key === "dashboard.widgets") {
                    const validated = validateDashboardPreferences(stored[key]);
                    merged[key] = validated.valid
                        ? { ...validated.preferences, visibleWidgets: [...validated.preferences.visibleWidgets] }
                        : defaults[key];
                } else {
                    merged[key] = stored[key];
                }
            }
        }

        return {
            preferences: merged,
            schoolTimezone: identity.schoolTimezone
        };
    },

    async updatePreferences({ schoolId, userId, payload }) {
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
        // Audit event records only non-sensitive metadata (no passwords, no hashes, no tokens)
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
            // Password change already committed in auth service
        }
        return result;
    },

    async getDashboardPreferencesForTeacher(schoolId, userId) {
        const row = await repository.getSingleUserPreference(schoolId, userId, "dashboard.widgets");
        if (!row) {
            return {
                found: false,
                preferences: DEFAULT_DASHBOARD_PREFERENCES
            };
        }
        const validated = validateDashboardPreferences(row.value);
        return {
            found: true,
            preferences: validated.preferences
        };
    }
});

export const teacherProfileService = createTeacherProfileService();
