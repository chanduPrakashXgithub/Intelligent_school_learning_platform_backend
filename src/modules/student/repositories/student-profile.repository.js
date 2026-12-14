import { executeMutation, executeQuery } from "../../../core/database/query.js";

function parseJson(val, fallback) {
    if (val === null || val === undefined) return fallback;
    if (typeof val === "object") return val;
    try {
        return JSON.parse(val);
    } catch {
        return fallback;
    }
}

export const createStudentProfileRepository = (query = executeQuery, mutate = executeMutation) => ({
    async getStudentProfileRow(schoolId, userId, executor = null, { forUpdate = false } = {}) {
        const rows = await query(
            `SELECT
                id,
                school_id AS schoolId,
                user_id AS userId,
                admission_number AS admissionNumber,
                preferred_name AS preferredName,
                bio,
                profile_media_asset_id AS profileMediaAssetId,
                version,
                created_at AS createdAt,
                updated_at AS updatedAt
             FROM student_profiles
             WHERE school_id = ? AND user_id = ?
             LIMIT 1${forUpdate ? " FOR UPDATE" : ""}`,
            [String(schoolId), String(userId)],
            executor
        );
        return rows[0] ?? null;
    },

    async ensureAndUpdateProfile({
        schoolId,
        userId,
        preferredName,
        bio,
        profileMediaAssetId
    }, executor) {
        const existing = await this.getStudentProfileRow(schoolId, userId, executor, { forUpdate: true });
        if (!existing) {
            // Auto-provision student_profiles row only if missing, using deterministic admission fallback
            await mutate(
                `INSERT INTO student_profiles (
                    school_id, user_id, admission_number, preferred_name, bio, profile_media_asset_id, version
                 ) VALUES (?, ?, ?, ?, ?, ?, 2)`,
                [
                    String(schoolId),
                    String(userId),
                    `STU-${String(userId)}`,
                    preferredName ?? null,
                    bio ?? null,
                    profileMediaAssetId ?? null
                ],
                executor
            );
            return this.getStudentProfileRow(schoolId, userId, executor);
        }

        const updates = ["version = version + 1"];
        const params = [];
        if (preferredName !== undefined) {
            updates.push("preferred_name = ?");
            params.push(preferredName);
        }
        if (bio !== undefined) {
            updates.push("bio = ?");
            params.push(bio);
        }
        if (profileMediaAssetId !== undefined) {
            updates.push("profile_media_asset_id = ?");
            params.push(profileMediaAssetId);
        }

        await mutate(
            `UPDATE student_profiles
             SET ${updates.join(", ")}
             WHERE school_id = ? AND user_id = ?`,
            [...params, String(schoolId), String(userId)],
            executor
        );
        return this.getStudentProfileRow(schoolId, userId, executor);
    },

    async getUserPreferencesMap(schoolId, userId, executor = null) {
        const rows = await query(
            `SELECT preference_key AS preferenceKey, preference_value AS preferenceValue
             FROM user_preferences
             WHERE school_id = ? AND user_id = ?`,
            [String(schoolId), String(userId)],
            executor
        );
        const result = {};
        for (const r of rows) {
            result[r.preferenceKey] = parseJson(r.preferenceValue, r.preferenceValue);
        }
        return result;
    },

    async upsertPreference({ schoolId, userId, key, value }, executor) {
        await mutate(
            `INSERT INTO user_preferences (school_id, user_id, preference_key, preference_value)
             VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE preference_value = VALUES(preference_value)`,
            [String(schoolId), String(userId), key, JSON.stringify(value)],
            executor
        );
    },

    async appendProfileAudit({
        schoolId,
        userId,
        actorUserId,
        action,
        entityType,
        entityId = null,
        changeMetadata = null
    }, executor = null) {
        await mutate(
            `INSERT INTO student_profile_audit (
                school_id, user_id, actor_user_id, action, entity_type, entity_id, change_metadata
             ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
                String(schoolId),
                String(userId),
                String(actorUserId),
                action,
                entityType,
                entityId ? String(entityId) : null,
                changeMetadata ? JSON.stringify(changeMetadata) : null
            ],
            executor
        );
    }
});

export const studentProfileRepository = createStudentProfileRepository();
