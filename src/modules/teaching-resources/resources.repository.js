import crypto from "node:crypto";
import { executeMutation, executeQuery } from "../../core/database/query.js";
import { escapeLikePattern } from "../../core/utils/date-timezone.js";

function parseJson(v, fallback = null) {
    if (v === null || v === undefined) return fallback;
    if (typeof v === "object") return v;
    try {
        return JSON.parse(v);
    } catch {
        return fallback;
    }
}

const SORT_MAP = {
    recentlyAdded: "ci.created_at DESC, ci.id DESC",
    recentlyUpdated: "ci.updated_at DESC, ci.id DESC",
    title: "ci.title ASC, ci.id ASC",
    mostUsed: "usageCount DESC, ci.updated_at DESC"
};

export const createResourcesRepository = (query = executeQuery, mutate = executeMutation) => ({
    async findContentItemInSchool(schoolId, contentItemId, connection = null) {
        const rows = await query(
            `SELECT
                ci.*,
                sub.name AS subjectName,
                (
                    SELECT COUNT(*) FROM lesson_block_resource_refs lbrr
                    WHERE lbrr.school_id = ci.school_id AND lbrr.content_item_id = ci.id
                ) AS usageCount
             FROM content_items ci
             INNER JOIN subjects sub ON sub.id = ci.subject_id AND sub.school_id = ci.school_id
             WHERE ci.school_id = ? AND ci.id = ?
             LIMIT 1`,
            [String(schoolId), String(contentItemId)],
            connection ?? undefined
        );
        return rows[0] ?? null;
    },

    async searchAccessibleResources({
        schoolId,
        teacherId,
        search = null,
        subjectId = null,
        topicId = null,
        resourceType = null,
        ownershipType = null,
        approvalStatus = null,
        language = null,
        sort = "recentlyUpdated",
        page = 1,
        limit = 20
    }) {
        const where = [
            "ci.school_id = ?",
            "ci.is_archived = 0",
            `(
                ci.owner_teacher_id = ?
                OR (ci.ownership_type IN ('PLATFORM', 'SUBJECT', 'SCHOOL') AND ci.approval_status = 'APPROVED' AND ci.visibility != 'PRIVATE')
                OR (ci.ownership_type = 'TEACHER_SHARED' AND ci.visibility IN ('SCHOOL', 'SUBJECT', 'ASSIGNED_SCOPE', 'PLATFORM'))
            )`
        ];
        const params = [String(schoolId), String(teacherId)];

        if (subjectId) {
            where.push("ci.subject_id = ?");
            params.push(String(subjectId));
        }
        if (topicId) {
            where.push("ci.topic_id = ?");
            params.push(String(topicId));
        }
        if (resourceType) {
            where.push("ci.resource_type = ?");
            params.push(resourceType);
        }
        if (ownershipType) {
            where.push("ci.ownership_type = ?");
            params.push(ownershipType);
        }
        if (approvalStatus) {
            where.push("ci.approval_status = ?");
            params.push(approvalStatus);
        }
        if (language) {
            where.push("ci.language = ?");
            params.push(language);
        }
        if (search) {
            const p = `%${escapeLikePattern(search)}%`;
            where.push("(ci.title LIKE ? ESCAPE '\\\\' OR COALESCE(ci.description,'') LIKE ? ESCAPE '\\\\')");
            params.push(p, p);
        }

        const countRows = await query(`SELECT COUNT(*) AS total FROM content_items ci WHERE ${where.join(" AND ")}`, params);
        const total = Number(countRows[0]?.total ?? 0);
        const offset = (page - 1) * limit;
        const orderBy = SORT_MAP[sort] ?? SORT_MAP.recentlyUpdated;

        const items = await query(
            `SELECT
                ci.*,
                sub.name AS subjectName,
                (
                    SELECT COUNT(*) FROM lesson_block_resource_refs lbrr
                    WHERE lbrr.school_id = ci.school_id AND lbrr.content_item_id = ci.id
                ) AS usageCount
             FROM content_items ci
             INNER JOIN subjects sub ON sub.id = ci.subject_id AND sub.school_id = ci.school_id
             WHERE ${where.join(" AND ")}
             ORDER BY ${orderBy}
             LIMIT ? OFFSET ?`,
            [...params, Number(limit), Number(offset)]
        );
        return { total, items };
    },

    async listMyResources({ schoolId, teacherId, status = "ALL", resourceType = null, search = null, page = 1, limit = 20 }) {
        const where = ["ci.school_id = ?", "ci.owner_teacher_id = ?"];
        const params = [String(schoolId), String(teacherId)];
        if (status !== "ALL") {
            where.push("ci.approval_status = ?");
            params.push(status);
        }
        if (resourceType) {
            where.push("ci.resource_type = ?");
            params.push(resourceType);
        }
        if (search) {
            const p = `%${escapeLikePattern(search)}%`;
            where.push("(ci.title LIKE ? ESCAPE '\\\\' OR COALESCE(ci.description,'') LIKE ? ESCAPE '\\\\')");
            params.push(p, p);
        }
        const countRows = await query(`SELECT COUNT(*) AS total FROM content_items ci WHERE ${where.join(" AND ")}`, params);
        const total = Number(countRows[0]?.total ?? 0);
        const offset = (page - 1) * limit;
        const items = await query(
            `SELECT ci.*, sub.name AS subjectName
             FROM content_items ci
             INNER JOIN subjects sub ON sub.id = ci.subject_id AND sub.school_id = ci.school_id
             WHERE ${where.join(" AND ")}
             ORDER BY ci.updated_at DESC
             LIMIT ? OFFSET ?`,
            [...params, Number(limit), Number(offset)]
        );
        return { total, items };
    },

    async listVersions(schoolId, contentItemId) {
        return query(
            `SELECT * FROM content_item_versions WHERE school_id = ? AND content_item_id = ? ORDER BY version_number DESC`,
            [String(schoolId), String(contentItemId)]
        );
    },

    async findVersion(schoolId, contentItemId, versionId, connection = null) {
        const rows = await query(
            `SELECT * FROM content_item_versions WHERE school_id = ? AND content_item_id = ? AND id = ? LIMIT 1`,
            [String(schoolId), String(contentItemId), String(versionId)],
            connection ?? undefined
        );
        return rows[0] ?? null;
    },

    async createMyResource({
        schoolId,
        teacherId,
        subjectId,
        topicId = null,
        resourceType,
        title,
        description = null,
        keywords = [],
        language = "en",
        difficultyLevel = null,
        licenseInfo = null,
        visibility = "PRIVATE",
        mediaAssetId = null,
        contentData = {}
    }, connection) {
        const itemPublicId = crypto.randomUUID();
        const ownershipType = visibility === "SCHOOL" ? "TEACHER_SHARED" : "TEACHER_PRIVATE";
        const itemRes = await mutate(
            `INSERT INTO content_items (
                public_id, school_id, subject_id, topic_id, ownership_type, owner_teacher_id,
                visibility, resource_type, title, description, keywords_json, language,
                difficulty_level, license_info, approval_status, created_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?)`,
            [
                itemPublicId, String(schoolId), String(subjectId), topicId ? String(topicId) : null,
                ownershipType, String(teacherId), visibility, resourceType, title, description,
                JSON.stringify(keywords), language, difficultyLevel, licenseInfo, String(teacherId)
            ],
            connection
        );
        const contentItemId = String(itemRes.insertId);
        const verPublicId = crypto.randomUUID();
        const verRes = await mutate(
            `INSERT INTO content_item_versions (
                public_id, school_id, content_item_id, version_number, version_status,
                content_data, media_asset_id, created_by, published_by, published_at
            ) VALUES (?, ?, ?, 1, 'PUBLISHED', ?, ?, ?, ?, CURRENT_TIMESTAMP(3))`,
            [verPublicId, String(schoolId), contentItemId, JSON.stringify(contentData ?? {}), mediaAssetId ? String(mediaAssetId) : null, String(teacherId), String(teacherId)],
            connection
        );
        const versionId = String(verRes.insertId);
        await mutate(
            `UPDATE content_items SET current_published_version_id = ? WHERE school_id = ? AND id = ?`,
            [versionId, String(schoolId), contentItemId],
            connection
        );
        return { contentItemId, publicId: itemPublicId, currentPublishedVersionId: versionId };
    },

    formatResourceDto(row) {
        return {
            contentItemId: String(row.id),
            publicId: row.public_id,
            subjectId: String(row.subject_id),
            subjectName: row.subjectName ?? null,
            topicId: row.topic_id ? String(row.topic_id) : null,
            ownershipType: row.ownership_type,
            ownerTeacherId: row.owner_teacher_id ? String(row.owner_teacher_id) : null,
            visibility: row.visibility,
            resourceType: row.resource_type,
            title: row.title,
            description: row.description ?? null,
            keywords: parseJson(row.keywords_json, []),
            language: row.language,
            difficultyLevel: row.difficulty_level ?? null,
            licenseInfo: row.license_info ?? null,
            approvalStatus: row.approval_status,
            currentPublishedVersionId: row.current_published_version_id ? String(row.current_published_version_id) : null,
            isArchived: Boolean(row.is_archived),
            usageCount: row.usageCount !== undefined ? Number(row.usageCount) : undefined,
            createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
            updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null
        };
    }
});

export const resourcesRepository = createResourcesRepository();
