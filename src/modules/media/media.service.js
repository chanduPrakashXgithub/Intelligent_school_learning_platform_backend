import { mediaRepository } from "./media.repository.js";
import { AVATAR_MIME_TYPES, storageService } from "../../core/storage/storage.service.js";
import { executeIdempotent } from "../../core/utils/idempotency.js";
import { ConflictError } from "../../core/errors/conflict.error.js";
import { ForbiddenError } from "../../core/errors/forbidden.error.js";
import { NotFoundError } from "../../core/errors/not-found.error.js";
import { UnprocessableEntityError } from "../../core/errors/unprocessable-entity.error.js";

function sanitizeAssetDto(row) {
    return {
        mediaAssetId: String(row.id),
        publicId: row.publicId,
        assetType: row.assetType,
        originalFilename: row.originalFilename,
        mimeType: row.mimeType,
        expectedByteSize: row.expectedByteSize ? Number(row.expectedByteSize) : null,
        byteSize: row.byteSize ? Number(row.byteSize) : null,
        checksum: row.checksum ?? null,
        processingStatus: row.processingStatus,
        scanStatus: row.scanStatus,
        createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : null
    };
}

export const createMediaService = ({
    repository = mediaRepository,
    storage = storageService
} = {}) => ({
    async requestUpload({ schoolId, userId, payload, idempotencyKey = null }) {
        if (payload.assetType === "AVATAR") {
            if (!AVATAR_MIME_TYPES.has(payload.mimeType)) {
                throw new UnprocessableEntityError(
                    "Avatars only support image/jpeg, image/png, or image/webp",
                    "INVALID_AVATAR_MIME_TYPE"
                );
            }
            if (payload.expectedByteSize > 5 * 1024 * 1024) {
                throw new UnprocessableEntityError(
                    "Avatar exceeds maximum size of 5MB",
                    "AVATAR_TOO_LARGE"
                );
            }
        } else if (
            (payload.assetType === "IMAGE" && !payload.mimeType.startsWith("image/")) ||
            (payload.assetType === "VIDEO" && !payload.mimeType.startsWith("video/")) ||
            (payload.assetType === "AUDIO" && !payload.mimeType.startsWith("audio/")) ||
            ((payload.assetType === "PDF" || payload.assetType === "DOCUMENT") && payload.mimeType !== "application/pdf")
        ) {
            throw new UnprocessableEntityError(
                `MIME type ${payload.mimeType} is not compatible with assetType ${payload.assetType}`,
                "INVALID_MEDIA_MIME_TYPE"
            );
        }

        const op = await executeIdempotent({
            schoolId,
            userId,
            endpointKey: "POST:/teacher/media/upload-requests",
            idempotencyKey,
            requestPayload: payload,
            handler: async () => {
                const storageKey = storage.buildStorageKey({
                    schoolId,
                    assetType: payload.assetType,
                    originalFilename: payload.originalFilename
                });
                const created = await repository.createPendingAsset({
                    schoolId,
                    uploadedBy: userId,
                    assetType: payload.assetType,
                    originalFilename: payload.originalFilename,
                    storageProvider: storage.provider,
                    storageKey,
                    mimeType: payload.mimeType,
                    expectedByteSize: payload.expectedByteSize
                });

                const ticket = storage.createSignedUploadUrl({
                    schoolId,
                    assetId: created.id,
                    storageKey,
                    mimeType: payload.mimeType,
                    maxBytes: payload.expectedByteSize
                });

                return {
                    statusCode: 201,
                    body: {
                        mediaAssetId: created.id,
                        publicId: created.publicId,
                        assetType: payload.assetType,
                        mimeType: payload.mimeType,
                        processingStatus: "PENDING_UPLOAD",
                        uploadUrl: ticket.uploadUrl,
                        method: ticket.method,
                        expiresInSeconds: ticket.expiresInSeconds
                    }
                };
            }
        });

        return op.body;
    },

    async receiveSignedPutUpload({ token, buffer }) {
        const claims = storage.verifyTicket(token, "PUT");
        const asset = await repository.findByIdInSchool(claims.schoolId, claims.assetId);
        if (!asset || asset.processingStatus === "DELETED") {
            throw new NotFoundError("Media asset not found");
        }
        if (buffer.length > Number(claims.maxBytes || 52_428_800)) {
            throw new UnprocessableEntityError("Uploaded binary exceeds declared expectedByteSize", "MEDIA_SIZE_EXCEEDED");
        }
        await storage.writeObject(asset.storageKey, buffer);
        return { mediaAssetId: String(asset.id), uploadedBytes: buffer.length };
    },

    async completeUpload({ schoolId, userId, mediaAssetId }) {
        const asset = await repository.findByIdInSchool(schoolId, mediaAssetId);
        if (!asset || asset.processingStatus === "DELETED") {
            throw new NotFoundError("Media asset not found");
        }
        if (String(asset.uploadedBy) !== String(userId)) {
            throw new ForbiddenError("Only the uploader can finalize this media asset", "NOT_RESOURCE_OWNER");
        }

        try {
            const inspected = await storage.inspectObject(asset.storageKey, asset.mimeType);
            await repository.updateCompletion({
                schoolId,
                mediaAssetId,
                byteSize: inspected.byteSize,
                checksum: inspected.checksum,
                processingStatus: "READY",
                scanStatus: "CLEAN"
            });
        } catch (error) {
            if (error instanceof UnprocessableEntityError && error.code === "MEDIA_MIME_MISMATCH") {
                await repository.updateCompletion({
                    schoolId,
                    mediaAssetId,
                    byteSize: asset.expectedByteSize ?? 0,
                    checksum: null,
                    processingStatus: "QUARANTINED",
                    scanStatus: "QUARANTINED"
                });
            }
            throw error;
        }

        const updated = await repository.findByIdInSchool(schoolId, mediaAssetId);
        return sanitizeAssetDto(updated);
    },

    async getMediaStatus({ schoolId, userId, role, mediaAssetId }) {
        const asset = await repository.findByIdInSchool(schoolId, mediaAssetId);
        if (!asset || asset.processingStatus === "DELETED") {
            throw new NotFoundError("Media asset not found");
        }
        if (role !== "SCHOOL_ADMIN" && role !== "CONTENT_ADMIN" && String(asset.uploadedBy) !== String(userId)) {
            throw new ForbiddenError("You do not have access to this media asset", "FORBIDDEN");
        }
        return sanitizeAssetDto(asset);
    },

    async deleteMedia({ schoolId, userId, mediaAssetId }) {
        const asset = await repository.findByIdInSchool(schoolId, mediaAssetId);
        if (!asset || asset.processingStatus === "DELETED") {
            throw new NotFoundError("Media asset not found");
        }
        if (String(asset.uploadedBy) !== String(userId)) {
            throw new ForbiddenError("Only the uploader can delete this media asset", "NOT_RESOURCE_OWNER");
        }
        const referenced = await repository.isAssetReferenced(schoolId, mediaAssetId);
        if (referenced) {
            throw new ConflictError("Media asset is currently referenced and cannot be deleted", null, "MEDIA_IN_USE");
        }
        await repository.markDeleted(schoolId, mediaAssetId);
        await storage.deleteObject(asset.storageKey);
        return { mediaAssetId: String(mediaAssetId), deleted: true };
    },

    async createSignedDownloadUrl({ schoolId, mediaAssetId, expiresInSeconds = 300 }) {
        const asset = await repository.findByIdInSchool(schoolId, mediaAssetId);
        if (!asset || asset.processingStatus !== "READY" || asset.scanStatus !== "CLEAN") {
            throw new UnprocessableEntityError("Media asset is not ready for preview", "MEDIA_NOT_READY");
        }
        return {
            ...storage.createSignedReadUrl({
                schoolId,
                assetId: asset.id,
                storageKey: asset.storageKey,
                mimeType: asset.mimeType,
                maxBytes: asset.byteSize || 0,
                expiresInSeconds
            }),
            mimeType: asset.mimeType,
            originalFilename: asset.originalFilename,
            byteSize: Number(asset.byteSize || 0)
        };
    },

    async serveSignedDownload({ token }) {
        const claims = storage.verifyTicket(token, "GET");
        const asset = await repository.findByIdInSchool(claims.schoolId, claims.assetId);
        if (!asset || asset.processingStatus !== "READY" || asset.scanStatus !== "CLEAN") {
            throw new NotFoundError("Media asset not available");
        }
        const buffer = await storage.readObject(asset.storageKey);
        return {
            buffer,
            mimeType: asset.mimeType,
            filename: asset.originalFilename
        };
    },

    async verifyAssetsReady(schoolId, mediaAssetIds) {
        return repository.verifyAssetsReady(schoolId, mediaAssetIds);
    },

    async findByIdInSchool(schoolId, mediaAssetId) {
        return repository.findByIdInSchool(schoolId, mediaAssetId);
    }
});

export const mediaService = createMediaService();
