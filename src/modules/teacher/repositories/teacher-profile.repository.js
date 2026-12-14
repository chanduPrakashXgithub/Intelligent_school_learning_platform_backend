import { executeMutation, executeQuery } from "../../../core/database/query.js";
import { getSchoolDate } from "../../../core/utils/date-timezone.js";

function parseJson(val, fallback) {
    if (val === null || val === undefined) return fallback;
    if (typeof val === "object") return val;
    try {
        return JSON.parse(val);
    } catch {
        return fallback;
    }
}

export const createTeacherProfileRepository = (query = executeQuery, mutate = executeMutation) => ({
    async getTeacherIdentityAndSchool(schoolId, userId, executor = null) {
        const rows = await query(
            `SELECT
                u.id AS userId,
                u.school_id AS schoolId,
                u.name,
                u.email,
                u.role,
                u.is_active AS isActive,
                u.last_login_at AS lastLoginAt,
                u.created_at AS userCreatedAt,
                s.name AS schoolName,
                s.code AS schoolCode,
                s.timezone AS schoolTimezone,
                s.email AS schoolEmail
             FROM users u
             INNER JOIN schools s ON s.id = u.school_id
             WHERE u.school_id = ? AND u.id = ? AND u.role = 'TEACHER' AND u.is_active = 1 AND s.is_active = 1
             LIMIT 1`,
            [String(schoolId), String(userId)],
            executor
        );
        return rows[0] ?? null;
    },

    async getTeacherProfileRow(schoolId, userId, executor = null, { forUpdate = false } = {}) {
        const rows = await query(
            `SELECT
                id,
                school_id AS schoolId,
                user_id AS userId,
                professional_biography AS professionalBiography,
                qualifications,
                profile_media_asset_id AS profileMediaAssetId,
                version,
                created_at AS createdAt,
                updated_at AS updatedAt
             FROM teacher_profiles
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
        professionalBiography,
        qualifications,
        profileMediaAssetId
    }, executor) {
        const existing = await this.getTeacherProfileRow(schoolId, userId, executor, { forUpdate: true });
        if (!existing) {
            await mutate(
                `INSERT INTO teacher_profiles (
                    school_id, user_id, professional_biography, qualifications, profile_media_asset_id, version
                 ) VALUES (?, ?, ?, ?, ?, 2)`,
                [
                    String(schoolId),
                    String(userId),
                    professionalBiography ?? null,
                    qualifications ?? null,
                    profileMediaAssetId ?? null
                ],
                executor
            );
            return this.getTeacherProfileRow(schoolId, userId, executor);
        }

        const updates = ["version = version + 1"];
        const params = [];
        if (professionalBiography !== undefined) {
            updates.push("professional_biography = ?");
            params.push(professionalBiography);
        }
        if (qualifications !== undefined) {
            updates.push("qualifications = ?");
            params.push(qualifications);
        }
        if (profileMediaAssetId !== undefined) {
            updates.push("profile_media_asset_id = ?");
            params.push(profileMediaAssetId);
        }

        await mutate(
            `UPDATE teacher_profiles
             SET ${updates.join(", ")}
             WHERE school_id = ? AND user_id = ?`,
            [...params, String(schoolId), String(userId)],
            executor
        );
        return this.getTeacherProfileRow(schoolId, userId, executor);
    },

    async listTeacherAssignmentsSummary(schoolId, teacherId, schoolTimezone = "Asia/Kolkata") {
        const asOfDate = getSchoolDate(schoolTimezone);
        const sections = await query(
            `SELECT
                sec.id AS sectionId,
                sec.name AS sectionName,
                c.id AS classId,
                c.name AS className,
                ay.id AS academicYearId,
                ay.name AS academicYearName,
                ta.start_date AS startDate,
                ta.end_date AS endDate
             FROM teacher_assignments ta
             INNER JOIN sections sec ON sec.id = ta.section_id AND sec.school_id = ta.school_id
             INNER JOIN classes c ON c.id = sec.class_id AND c.school_id = sec.school_id
             INNER JOIN academic_years ay ON ay.id = sec.academic_year_id AND ay.school_id = sec.school_id
             WHERE ta.school_id = ?
               AND ta.teacher_id = ?
               AND ta.is_active = 1
               AND ay.is_current = 1
               AND (ta.start_date IS NULL OR ta.start_date <= ?)
               AND (ta.end_date IS NULL OR ta.end_date >= ?)
             ORDER BY c.display_order ASC, c.name ASC, sec.name ASC`,
            [String(schoolId), String(teacherId), asOfDate, asOfDate]
        );

        const subjects = await query(
            `SELECT
                tsa.section_id AS sectionId,
                sub.id AS subjectId,
                sub.name AS subjectName,
                sub.code AS subjectCode
             FROM teacher_subject_assignments tsa
             INNER JOIN teacher_assignments ta
                ON ta.school_id = tsa.school_id
               AND ta.teacher_id = tsa.teacher_id
               AND ta.section_id = tsa.section_id
               AND ta.is_active = 1
               AND (ta.start_date IS NULL OR ta.start_date <= ?)
               AND (ta.end_date IS NULL OR ta.end_date >= ?)
             INNER JOIN sections sec ON sec.id = tsa.section_id AND sec.school_id = tsa.school_id
             INNER JOIN academic_years ay ON ay.id = sec.academic_year_id AND ay.school_id = sec.school_id AND ay.is_current = 1
             INNER JOIN subjects sub ON sub.id = tsa.subject_id AND sub.school_id = tsa.school_id
             WHERE tsa.school_id = ?
               AND tsa.teacher_id = ?
               AND tsa.is_active = 1
               AND (tsa.start_date IS NULL OR tsa.start_date <= ?)
               AND (tsa.end_date IS NULL OR tsa.end_date >= ?)
             ORDER BY sub.name ASC`,
            [asOfDate, asOfDate, String(schoolId), String(teacherId), asOfDate, asOfDate]
        );

        const subjectMap = new Map();
        for (const s of subjects) {
            const k = String(s.sectionId);
            if (!subjectMap.has(k)) subjectMap.set(k, []);
            subjectMap.get(k).push({
                subjectId: String(s.subjectId),
                subjectName: s.subjectName,
                subjectCode: s.subjectCode
            });
        }

        return sections.map((sec) => ({
            sectionId: String(sec.sectionId),
            sectionName: sec.sectionName,
            classId: String(sec.classId),
            className: sec.className,
            academicYearId: String(sec.academicYearId),
            academicYearName: sec.academicYearName,
            startDate: sec.startDate ?? null,
            endDate: sec.endDate ?? null,
            subjects: subjectMap.get(String(sec.sectionId)) ?? []
        }));
    },

    async getUserPreferencesMap(schoolId, userId, executor = null) {
        const rows = await query(
            `SELECT preference_key AS preferenceKey, preference_value AS preferenceValue, updated_at AS updatedAt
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

    async getSingleUserPreference(schoolId, userId, preferenceKey, executor = null) {
        const rows = await query(
            `SELECT preference_value AS preferenceValue, updated_at AS updatedAt
             FROM user_preferences
             WHERE school_id = ? AND user_id = ? AND preference_key = ?
             LIMIT 1`,
            [String(schoolId), String(userId), preferenceKey],
            executor
        );
        if (!rows[0]) return null;
        return {
            value: parseJson(rows[0].preferenceValue, rows[0].preferenceValue),
            updatedAt: rows[0].updatedAt
        };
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
            `INSERT INTO teacher_profile_audit (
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

export const teacherProfileRepository = createTeacherProfileRepository();
