import { withTransaction } from "../../../core/database/transaction.js";
import { executeMutation, executeQuery } from "../../../core/database/query.js";
import { resourcesRepository } from "../repositories/teaching-resources.repository.js";
import { mediaService } from "../../media/media.service.js";
import { studioService } from "./teaching-studio.service.js";
import { buildPaginationMeta } from "../../../core/utils/date-timezone.js";
import { ConflictError } from "../../../core/errors/conflict.error.js";
import { ForbiddenError } from "../../../core/errors/forbidden.error.js";
import { NotFoundError } from "../../../core/errors/not-found.error.js";
import { UnprocessableEntityError } from "../../../core/errors/unprocessable-entity.error.js";

function canTeacherReadResource(item, teacherId) {
    if (!item || Number(item.is_archived) === 1) {
        return item && String(item.owner_teacher_id) === String(teacherId);
    }
    if (String(item.owner_teacher_id) === String(teacherId)) {
        return true;
    }
    if (item.ownership_type === "TEACHER_PRIVATE" || item.visibility === "PRIVATE") {
        return false;
    }
    return item.approval_status === "APPROVED";
}

export const createResourcesService = ({
    repository = resourcesRepository,
    media = mediaService,
    studio = studioService
} = {}) => ({
    async listResources({ schoolId, teacherId, query }) {
        const { total, items } = await repository.searchAccessibleResources({ schoolId, teacherId, ...query });
        return {
            resources: items.map((r) => repository.formatResourceDto(r)),
            pagination: buildPaginationMeta(query.page, query.limit, total)
        };
    },

    async listMyResources({ schoolId, teacherId, query }) {
        const { total, items } = await repository.listMyResources({ schoolId, teacherId, ...query });
        return {
            resources: items.map((r) => repository.formatResourceDto(r)),
            pagination: buildPaginationMeta(query.page, query.limit, total)
        };
    },

    async getResourceDetails({ schoolId, teacherId, contentItemId }) {
        const item = await repository.findContentItemInSchool(schoolId, contentItemId);
        if (!item) throw new NotFoundError("Resource not found");
        if (!canTeacherReadResource(item, teacherId)) {
            throw new ForbiddenError("You do not have permission to access this private resource", "RESOURCE_ACCESS_DENIED");
        }
        const versions = await repository.listVersions(schoolId, contentItemId);
        return {
            ...repository.formatResourceDto(item),
            versions: versions.map((v) => ({
                versionId: String(v.id),
                publicId: v.public_id,
                versionNumber: Number(v.version_number),
                versionStatus: v.version_status,
                mediaAssetId: v.media_asset_id ? String(v.media_asset_id) : null,
                publishedAt: v.published_at ? new Date(v.published_at).toISOString() : null
            }))
        };
    },

    async listResourceVersions({ schoolId, teacherId, contentItemId }) {
        const details = await this.getResourceDetails({ schoolId, teacherId, contentItemId });
        return details.versions;
    },

    async getResourceVersion({ schoolId, teacherId, contentItemId, versionId }) {
        const item = await repository.findContentItemInSchool(schoolId, contentItemId);
        if (!item) throw new NotFoundError("Resource not found");
        if (!canTeacherReadResource(item, teacherId)) {
            throw new ForbiddenError("You do not have permission to access this private resource", "RESOURCE_ACCESS_DENIED");
        }
        const version = await repository.findVersion(schoolId, contentItemId, versionId);
        if (!version) throw new NotFoundError("Resource version does not belong to this resource");
        return {
            versionId: String(version.id),
            publicId: version.public_id,
            contentItemId: String(version.content_item_id),
            versionNumber: Number(version.version_number),
            versionStatus: version.version_status,
            contentData: typeof version.content_data === "string" ? JSON.parse(version.content_data) : (version.content_data || {}),
            mediaAssetId: version.media_asset_id ? String(version.media_asset_id) : null,
            publishedAt: version.published_at ? new Date(version.published_at).toISOString() : null
        };
    },

    async createPreviewUrl({ schoolId, teacherId, contentItemId, versionId }) {
        const ver = await this.getResourceVersion({ schoolId, teacherId, contentItemId, versionId });
        if (ver.mediaAssetId) {
            const signed = await media.createSignedDownloadUrl({
                schoolId,
                mediaAssetId: ver.mediaAssetId,
                expiresInSeconds: 300
            });
            return {
                contentItemId: ver.contentItemId,
                versionId: ver.versionId,
                previewType: "SIGNED_MEDIA",
                signedUrl: signed.url,
                expiresInSeconds: signed.expiresInSeconds,
                mimeType: signed.mimeType
            };
        }
        return {
            contentItemId: ver.contentItemId,
            versionId: ver.versionId,
            previewType: "CONTENT_DATA",
            contentData: ver.contentData
        };
    },

    async createMyResource({ schoolId, teacherId, payload }) {
        if (payload.mediaAssetId) {
            const asset = await media.findByIdInSchool(schoolId, payload.mediaAssetId);
            if (!asset || String(asset.uploadedBy) !== String(teacherId)) {
                throw new ForbiddenError("Media asset must belong to your account", "NOT_RESOURCE_OWNER");
            }
            if (asset.processingStatus !== "READY" || asset.scanStatus !== "CLEAN") {
                throw new UnprocessableEntityError("Uploaded media must complete verification before linking to a resource", "MEDIA_NOT_READY");
            }
        }
        return withTransaction(async (connection) => {
            const sub = await executeQuery(`SELECT id FROM subjects WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(payload.subjectId)], connection);
            if (sub.length === 0) throw new NotFoundError("Subject not found in school");
            if (payload.topicId) {
                const top = await executeQuery(
                    `SELECT ct.id
                     FROM curriculum_topics ct
                     INNER JOIN curriculum_chapters cc ON cc.id = ct.chapter_id AND cc.school_id = ct.school_id
                     INNER JOIN curriculum_units cu ON cu.id = cc.unit_id AND cu.school_id = cc.school_id
                     WHERE ct.school_id = ? AND ct.id = ? AND cu.subject_id = ?
                     LIMIT 1`,
                    [String(schoolId), String(payload.topicId), String(payload.subjectId)],
                    connection
                );
                if (top.length === 0) throw new UnprocessableEntityError("Topic not found or does not belong to the selected subject", "INVALID_TOPIC_SCOPE");
            }
            const contentData = { ...(payload.contentData || {}) };
            if (payload.externalUrl) contentData.url = payload.externalUrl;

            const created = await repository.createMyResource({
                schoolId,
                teacherId,
                ...payload,
                contentData
            }, connection);
            const full = await repository.findContentItemInSchool(schoolId, created.contentItemId, connection);
            return repository.formatResourceDto(full);
        });
    },

    async updateResourceMetadata({ schoolId, teacherId, contentItemId, payload }) {
        const item = await repository.findContentItemInSchool(schoolId, contentItemId);
        if (!item) throw new NotFoundError("Resource not found");
        if (String(item.owner_teacher_id) !== String(teacherId)) {
            throw new ForbiddenError("Only the resource owner can modify metadata", "NOT_RESOURCE_OWNER");
        }
        if (!["TEACHER_PRIVATE", "TEACHER_SHARED"].includes(item.ownership_type)) {
            throw new ForbiddenError("Institutional resources cannot be modified by teachers", "NOT_RESOURCE_OWNER");
        }
        const nextOwnership = payload.sharingMode ?? item.ownership_type;
        const nextVisibility = nextOwnership === "TEACHER_SHARED" ? "SCHOOL" : (payload.sharingMode ? "PRIVATE" : item.visibility);

        await executeMutation(
            `UPDATE content_items
             SET title = COALESCE(?, title),
                 description = CASE WHEN ? THEN ? ELSE description END,
                 keywords_json = CASE WHEN ? THEN ? ELSE keywords_json END,
                 language = COALESCE(?, language),
                 difficulty_level = CASE WHEN ? THEN ? ELSE difficulty_level END,
                 license_info = CASE WHEN ? THEN ? ELSE license_info END,
                 ownership_type = ?,
                 visibility = ?
             WHERE school_id = ? AND id = ?`,
            [
                payload.title ?? null,
                payload.description !== undefined ? 1 : 0, payload.description ?? null,
                payload.keywords !== undefined ? 1 : 0, payload.keywords ? JSON.stringify(payload.keywords) : null,
                payload.language ?? null,
                payload.difficultyLevel !== undefined ? 1 : 0, payload.difficultyLevel ?? null,
                payload.licenseInfo !== undefined ? 1 : 0, payload.licenseInfo ?? null,
                nextOwnership,
                nextVisibility,
                String(schoolId),
                String(contentItemId)
            ]
        );
        const updated = await repository.findContentItemInSchool(schoolId, contentItemId);
        return repository.formatResourceDto(updated);
    },

    async archiveResource({ schoolId, teacherId, contentItemId }) {
        const item = await repository.findContentItemInSchool(schoolId, contentItemId);
        if (!item) throw new NotFoundError("Resource not found");
        if (String(item.owner_teacher_id) !== String(teacherId)) {
            throw new ForbiddenError("Only the resource owner can archive it", "NOT_RESOURCE_OWNER");
        }
        await executeMutation(`UPDATE content_items SET is_archived = 1 WHERE school_id = ? AND id = ?`, [String(schoolId), String(contentItemId)]);
        return { contentItemId: String(contentItemId), isArchived: true };
    },

    async submitForReview({ schoolId, teacherId, contentItemId }) {
        return withTransaction(async (connection) => {
            const item = await repository.findContentItemInSchool(schoolId, contentItemId, connection);
            if (!item) throw new NotFoundError("Resource not found");
            if (String(item.owner_teacher_id) !== String(teacherId)) {
                throw new ForbiddenError("Only the resource owner can submit for review", "NOT_RESOURCE_OWNER");
            }
            if (item.approval_status === "PENDING_REVIEW") {
                throw new ConflictError("Resource already has a pending review request", null, "INVALID_STATE_TRANSITION");
            }
            if (!item.current_published_version_id) {
                throw new UnprocessableEntityError("Resource must have an active version before review submission", "VALIDATION_FAILED");
            }
            const res = await executeMutation(
                `INSERT INTO resource_review_requests (school_id, content_item_id, content_item_version_id, submitted_by, review_status)
                 VALUES (?, ?, ?, ?, 'PENDING_REVIEW')`,
                [String(schoolId), String(contentItemId), String(item.current_published_version_id), String(teacherId)],
                connection
            );
            await executeMutation(
                `UPDATE content_items SET approval_status = 'PENDING_REVIEW' WHERE school_id = ? AND id = ?`,
                [String(schoolId), String(contentItemId)],
                connection
            );
            return { reviewRequestId: String(res.insertId), contentItemId: String(contentItemId), reviewStatus: "PENDING_REVIEW" };
        });
    },

    async reviewSubmission({ schoolId, reviewerId, reviewRequestId, decision, feedback = null }) {
        return withTransaction(async (connection) => {
            const rows = await executeQuery(
                `SELECT * FROM resource_review_requests WHERE school_id = ? AND id = ? LIMIT 1 FOR UPDATE`,
                [String(schoolId), String(reviewRequestId)],
                connection
            );
            if (rows.length === 0) throw new NotFoundError("Review request not found");
            const reqRow = rows[0];
            if (reqRow.review_status !== "PENDING_REVIEW") {
                throw new ConflictError("Review request already resolved", null, "INVALID_STATE_TRANSITION");
            }
            const nextStatus = decision === "APPROVE" ? "APPROVED" : "REJECTED";
            await executeMutation(
                `UPDATE resource_review_requests SET review_status = ?, reviewer_id = ?, feedback = ?, reviewed_at = UTC_TIMESTAMP(3) WHERE school_id = ? AND id = ?`,
                [nextStatus, String(reviewerId), feedback, String(schoolId), String(reviewRequestId)],
                connection
            );
            await executeMutation(
                `UPDATE content_items
                 SET approval_status = ?,
                     ownership_type = CASE WHEN ? = 'APPROVED' THEN 'TEACHER_SHARED' ELSE ownership_type END,
                     visibility = CASE WHEN ? = 'APPROVED' THEN 'SCHOOL' ELSE visibility END
                 WHERE school_id = ? AND id = ?`,
                [nextStatus, nextStatus, nextStatus, String(schoolId), String(reqRow.content_item_id)],
                connection
            );
            return { reviewRequestId: String(reviewRequestId), contentItemId: String(reqRow.content_item_id), reviewStatus: nextStatus };
        });
    },

    // Collections & Favorites
    async listCollections({ schoolId, teacherId }) {
        const rows = await executeQuery(
            `SELECT c.*, (SELECT COUNT(*) FROM teacher_resource_collection_items ci WHERE ci.collection_id = c.id) AS itemCount
             FROM teacher_resource_collections c
             WHERE c.school_id = ? AND c.owner_teacher_id = ?
             ORDER BY c.display_order ASC, c.id DESC`,
            [String(schoolId), String(teacherId)]
        );
        return rows.map((r) => ({ collectionId: String(r.id), title: r.title, description: r.description ?? null, itemCount: Number(r.itemCount ?? 0) }));
    },

    async createCollection({ schoolId, teacherId, payload }) {
        const res = await executeMutation(
            `INSERT INTO teacher_resource_collections (school_id, owner_teacher_id, title, description) VALUES (?, ?, ?, ?)`,
            [String(schoolId), String(teacherId), payload.title, payload.description ?? null]
        );
        return { collectionId: String(res.insertId), title: payload.title, description: payload.description ?? null };
    },

    async updateCollection({ schoolId, teacherId, collectionId, payload }) {
        const rows = await executeQuery(`SELECT * FROM teacher_resource_collections WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(collectionId)]);
        if (rows.length === 0) throw new NotFoundError("Resource collection not found");
        if (String(rows[0].owner_teacher_id) !== String(teacherId)) throw new ForbiddenError("Collection does not belong to you", "NOT_RESOURCE_OWNER");
        await executeMutation(
            `UPDATE teacher_resource_collections SET title = COALESCE(?, title), description = CASE WHEN ? THEN ? ELSE description END WHERE school_id = ? AND id = ?`,
            [payload.title ?? null, payload.description !== undefined ? 1 : 0, payload.description ?? null, String(schoolId), String(collectionId)]
        );
        return { collectionId: String(collectionId), title: payload.title ?? rows[0].title, description: payload.description !== undefined ? payload.description : rows[0].description };
    },

    async deleteCollection({ schoolId, teacherId, collectionId }) {
        const rows = await executeQuery(`SELECT owner_teacher_id FROM teacher_resource_collections WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(collectionId)]);
        if (rows.length === 0) throw new NotFoundError("Resource collection not found");
        if (String(rows[0].owner_teacher_id) !== String(teacherId)) throw new ForbiddenError("Collection does not belong to you", "NOT_RESOURCE_OWNER");
        await executeMutation(`DELETE FROM teacher_resource_collections WHERE school_id = ? AND id = ?`, [String(schoolId), String(collectionId)]);
        return { collectionId: String(collectionId), deleted: true };
    },

    async addItemToCollection({ schoolId, teacherId, collectionId, contentItemId }) {
        const rows = await executeQuery(`SELECT owner_teacher_id FROM teacher_resource_collections WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(collectionId)]);
        if (rows.length === 0) throw new NotFoundError("Resource collection not found");
        if (String(rows[0].owner_teacher_id) !== String(teacherId)) throw new ForbiddenError("Collection does not belong to you", "NOT_RESOURCE_OWNER");

        await this.getResourceDetails({ schoolId, teacherId, contentItemId });
        try {
            const res = await executeMutation(
                `INSERT INTO teacher_resource_collection_items (school_id, collection_id, content_item_id) VALUES (?, ?, ?)`,
                [String(schoolId), String(collectionId), String(contentItemId)]
            );
            return { itemId: String(res.insertId), collectionId: String(collectionId), contentItemId: String(contentItemId) };
        } catch (error) {
            if (error?.code === "ER_DUP_ENTRY") {
                throw new ConflictError("Resource is already in this collection", null, "DUPLICATE_COLLECTION_ITEM");
            }
            throw error;
        }
    },

    async removeItemFromCollection({ schoolId, teacherId, collectionId, itemId }) {
        const rows = await executeQuery(`SELECT owner_teacher_id FROM teacher_resource_collections WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(collectionId)]);
        if (rows.length === 0) throw new NotFoundError("Resource collection not found");
        if (String(rows[0].owner_teacher_id) !== String(teacherId)) throw new ForbiddenError("Collection does not belong to you", "NOT_RESOURCE_OWNER");
        const res = await executeMutation(
            `DELETE FROM teacher_resource_collection_items WHERE school_id = ? AND collection_id = ? AND id = ?`,
            [String(schoolId), String(collectionId), String(itemId)]
        );
        if (res.affectedRows === 0) {
            throw new NotFoundError("Resource collection item not found");
        }
        return { collectionId: String(collectionId), removed: true };
    },

    async listFavorites({ schoolId, teacherId }) {
        const rows = await executeQuery(
            `SELECT f.created_at AS favoritedAt, ci.*, sub.name AS subjectName
             FROM teacher_resource_favorites f
             INNER JOIN content_items ci ON ci.id = f.content_item_id AND ci.school_id = f.school_id
             INNER JOIN subjects sub ON sub.id = ci.subject_id AND sub.school_id = ci.school_id
             WHERE f.school_id = ? AND f.teacher_id = ? AND ci.is_archived = 0
             ORDER BY f.created_at DESC`,
            [String(schoolId), String(teacherId)]
        );
        return rows
            .filter((r) => canTeacherReadResource(r, teacherId))
            .map((r) => ({ ...repository.formatResourceDto(r), favoritedAt: new Date(r.favoritedAt).toISOString() }));
    },

    async addFavorite({ schoolId, teacherId, contentItemId }) {
        await this.getResourceDetails({ schoolId, teacherId, contentItemId });
        try {
            await executeMutation(
                `INSERT INTO teacher_resource_favorites (school_id, teacher_id, content_item_id) VALUES (?, ?, ?)`,
                [String(schoolId), String(teacherId), String(contentItemId)]
            );
            return { contentItemId: String(contentItemId), favorited: true };
        } catch (error) {
            if (error?.code === "ER_DUP_ENTRY") {
                throw new ConflictError("Resource already favorited", null, "DUPLICATE_FAVORITE");
            }
            throw error;
        }
    },

    async removeFavorite({ schoolId, teacherId, contentItemId }) {
        await executeMutation(
            `DELETE FROM teacher_resource_favorites WHERE school_id = ? AND teacher_id = ? AND content_item_id = ?`,
            [String(schoolId), String(teacherId), String(contentItemId)]
        );
        return { contentItemId: String(contentItemId), favorited: false };
    },

    async attachResourceToLessonDraft({ schoolId, teacherId, lessonId, payload, lockToken = null }) {
        // Validate read access & version ownership first, then delegate mutation to Teaching Studio!
        const ver = await this.getResourceVersion({
            schoolId,
            teacherId,
            contentItemId: payload.contentItemId,
            versionId: payload.contentItemVersionId
        });
        if (ver.versionStatus !== "PUBLISHED") {
            throw new UnprocessableEntityError("Only PUBLISHED resource versions can be attached to a lesson draft", "RESOURCE_VERSION_NOT_PUBLISHED");
        }

        return studio.attachResourceReference({
            schoolId,
            teacherId,
            lessonId,
            blockId: payload.lessonBlockId ?? null,
            contentItemId: payload.contentItemId,
            contentItemVersionId: payload.contentItemVersionId,
            usageType: payload.usageType,
            displayConfig: payload.displayConfig,
            expectedRevision: payload.expectedRevision,
            lockToken
        });
    }
});

export const resourcesService = createResourcesService();
