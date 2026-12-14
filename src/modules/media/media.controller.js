import { ApiResponse } from "../../core/http/response.js";
import { ValidationError } from "../../core/errors/validation.error.js";
import { mediaService } from "./media.service.js";

export const createMediaController = (service = mediaService) => ({
    async requestUpload(req, res) {
        const data = await service.requestUpload({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            payload: req.validated.body,
            idempotencyKey: req.headers["idempotency-key"] ?? null
        });
        return ApiResponse.success(res, data, {}, 201);
    },

    async receivePutUpload(req, res) {
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
            throw new ValidationError("Signed upload requires a raw binary payload matching the declared Content-Type");
        }
        const data = await service.receiveSignedPutUpload({
            token: req.params.token,
            buffer: req.body
        });
        return ApiResponse.success(res, data);
    },

    async serveSignedGet(req, res) {
        const file = await service.serveSignedDownload({ token: req.params.token });
        res.setHeader("Content-Type", file.mimeType);
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Cache-Control", "private, max-age=60");
        return res.status(200).send(file.buffer);
    },

    async completeUpload(req, res) {
        const data = await service.completeUpload({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            mediaAssetId: req.validated.params.mediaAssetId
        });
        return ApiResponse.success(res, data);
    },

    async getMediaStatus(req, res) {
        const data = await service.getMediaStatus({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            role: req.user.role,
            mediaAssetId: req.validated.params.mediaAssetId
        });
        return ApiResponse.success(res, data);
    },

    async deleteMedia(req, res) {
        const data = await service.deleteMedia({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            mediaAssetId: req.validated.params.mediaAssetId
        });
        return ApiResponse.success(res, data);
    }
});

export const mediaController = createMediaController();
