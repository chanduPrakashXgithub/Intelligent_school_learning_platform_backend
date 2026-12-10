import crypto from "node:crypto";
import { executeMutation, executeQuery } from "../../core/database/query.js";

export const createMediaRepository = (query = executeQuery, mutate = executeMutation) => ({
    async createPendingAsset({
        schoolId,
        uploadedBy,
        assetType,
        originalFilename,
        storageProvider,
        storageKey,
        mimeType,
        expectedByteSize
    }, connection = null) {
        const publicId = crypto.randomUUID();
        const result = await mutate(
            `INSERT INTO media_assets (
                public_id,
                school_id,
                uploaded_by,
                asset_type,
                original_filename,
                storage_provider,
                storage_key,
                mime_type,
                expected_byte_size,
                processing_status,
                scan_status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_UPLOAD', 'PENDING')`,
            [
                publicId,
                String(schoolId),
                String(uploadedBy),
                assetType,
                originalFilename,
                storageProvider,
                storageKey,
                mimeType,
                Number(expectedByteSize)
            ],
            connection ?? undefined
        );
        return { id: String(result.insertId), publicId };
    },

    async findByIdInSchool(schoolId, mediaAssetId, connection = null) {
        const rows = await query(
            `SELECT
                id,
                public_id AS publicId,
                school_id AS schoolId,
                uploaded_by AS uploadedBy,
                asset_type AS assetType,
                original_filename AS originalFilename,
                storage_provider AS storageProvider,
                storage_key AS storageKey,
                mime_type AS mimeType,
                expected_byte_size AS expectedByteSize,
                byte_size AS byteSize,
                checksum,
                processing_status AS processingStatus,
                scan_status AS scanStatus,
                created_at AS createdAt,
                updated_at AS updatedAt
             FROM media_assets
             WHERE school_id = ? AND id = ?
             LIMIT 1`,
            [String(schoolId), String(mediaAssetId)],
            connection ?? undefined
        );
        return rows[0] ?? null;
    },

    async updateCompletion({
        schoolId,
        mediaAssetId,
        byteSize = null,
        checksum = null,
        processingStatus,
        scanStatus
    }, connection = null) {
        await mutate(
            `UPDATE media_assets
             SET byte_size = ?,
                 checksum = ?,
                 processing_status = ?,
                 scan_status = ?
             WHERE school_id = ? AND id = ?`,
            [byteSize, checksum, processingStatus, scanStatus, String(schoolId), String(mediaAssetId)],
            connection ?? undefined
        );
    },

    async isAssetReferenced(schoolId, mediaAssetId) {
        const tables = [
            "SELECT id FROM lesson_block_media_refs WHERE school_id = ? AND media_asset_id = ? LIMIT 1",
            "SELECT id FROM slide_element_media_refs WHERE school_id = ? AND media_asset_id = ? LIMIT 1",
            "SELECT id FROM content_item_versions WHERE school_id = ? AND media_asset_id = ? LIMIT 1",
            "SELECT id FROM communication_message_attachments WHERE school_id = ? AND media_asset_id = ? LIMIT 1",
            "SELECT id FROM teacher_profiles WHERE school_id = ? AND profile_media_asset_id = ? LIMIT 1"
        ];
        for (const sql of tables) {
            const rows = await query(sql, [String(schoolId), String(mediaAssetId)]);
            if (rows.length > 0) return true;
        }
        return false;
    },

    async markDeleted(schoolId, mediaAssetId) {
        await mutate(
            `UPDATE media_assets
             SET processing_status = 'DELETED'
             WHERE school_id = ? AND id = ?`,
            [String(schoolId), String(mediaAssetId)]
        );
    },

    async verifyAssetsReady(schoolId, mediaAssetIds = []) {
        if (mediaAssetIds.length === 0) return { valid: true, unreadyIds: [] };
        const uniqueIds = [...new Set(mediaAssetIds.map(String))];
        const placeholders = uniqueIds.map(() => "?").join(", ");
        const rows = await query(
            `SELECT id, processing_status AS processingStatus, scan_status AS scanStatus
             FROM media_assets
             WHERE school_id = ? AND id IN (${placeholders})`,
            [String(schoolId), ...uniqueIds]
        );
        const foundMap = new Map(rows.map((r) => [String(r.id), r]));
        const unreadyIds = uniqueIds.filter((id) => {
            const item = foundMap.get(id);
            return !item || item.processingStatus !== "READY" || item.scanStatus !== "CLEAN";
        });
        return {
            valid: unreadyIds.length === 0,
            unreadyIds
        };
    }
});

export const mediaRepository = createMediaRepository();
