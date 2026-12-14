import { ApiResponse } from "../../../core/http/response.js";
import { resourcesService } from "../services/teaching-resources.service.js";

export const createResourcesController = (service = resourcesService) => ({
    async listResources(req, res) {
        return ApiResponse.success(res, await service.listResources({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, query: req.validated.query }));
    },
    async getResourceDetails(req, res) {
        return ApiResponse.success(res, await service.getResourceDetails({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, contentItemId: req.validated.params.contentItemId }));
    },
    async listVersions(req, res) {
        return ApiResponse.success(res, await service.listResourceVersions({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, contentItemId: req.validated.params.contentItemId }));
    },
    async getVersion(req, res) {
        return ApiResponse.success(res, await service.getResourceVersion({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params }));
    },
    async previewVersion(req, res) {
        return ApiResponse.success(res, await service.createPreviewUrl({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params }));
    },
    async listMyResources(req, res) {
        return ApiResponse.success(res, await service.listMyResources({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, query: req.validated.query }));
    },
    async createMyResource(req, res) {
        return ApiResponse.success(res, await service.createMyResource({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, payload: req.validated.body }), {}, 201);
    },
    async updateMetadata(req, res) {
        return ApiResponse.success(res, await service.updateResourceMetadata({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, contentItemId: req.validated.params.contentItemId, payload: req.validated.body }));
    },
    async archiveResource(req, res) {
        return ApiResponse.success(res, await service.archiveResource({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, contentItemId: req.validated.params.contentItemId }));
    },
    async submitForReview(req, res) {
        return ApiResponse.success(res, await service.submitForReview({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, contentItemId: req.validated.params.contentItemId }), {}, 201);
    },
    async approveReview(req, res) {
        return ApiResponse.success(res, await service.reviewSubmission({ schoolId: req.context.schoolId, reviewerId: req.user.userId, reviewRequestId: req.validated.params.reviewRequestId, decision: "APPROVE", feedback: req.validated.body.feedback ?? null }));
    },
    async rejectReview(req, res) {
        return ApiResponse.success(res, await service.reviewSubmission({ schoolId: req.context.schoolId, reviewerId: req.user.userId, reviewRequestId: req.validated.params.reviewRequestId, decision: "REJECT", feedback: req.validated.body.feedback ?? null }));
    },
    async listCollections(req, res) {
        return ApiResponse.success(res, await service.listCollections({ schoolId: req.context.schoolId, teacherId: req.user.teacherId }));
    },
    async createCollection(req, res) {
        return ApiResponse.success(res, await service.createCollection({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, payload: req.validated.body }), {}, 201);
    },
    async updateCollection(req, res) {
        return ApiResponse.success(res, await service.updateCollection({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, collectionId: req.validated.params.collectionId, payload: req.validated.body }));
    },
    async deleteCollection(req, res) {
        return ApiResponse.success(res, await service.deleteCollection({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, collectionId: req.validated.params.collectionId }));
    },
    async addCollectionItem(req, res) {
        return ApiResponse.success(res, await service.addItemToCollection({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, collectionId: req.validated.params.collectionId, contentItemId: req.validated.body.contentItemId }), {}, 201);
    },
    async removeCollectionItem(req, res) {
        return ApiResponse.success(res, await service.removeItemFromCollection({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params }));
    },
    async listFavorites(req, res) {
        return ApiResponse.success(res, await service.listFavorites({ schoolId: req.context.schoolId, teacherId: req.user.teacherId }));
    },
    async addFavorite(req, res) {
        return ApiResponse.success(res, await service.addFavorite({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, contentItemId: req.validated.body.contentItemId }), {}, 201);
    },
    async removeFavorite(req, res) {
        return ApiResponse.success(res, await service.removeFavorite({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, contentItemId: req.validated.params.contentItemId }));
    },
    async attachResourceReference(req, res) {
        return ApiResponse.success(res, await service.attachResourceToLessonDraft({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            lessonId: req.validated.params.lessonId,
            payload: req.validated.body,
            lockToken: req.headers["x-edit-lock-token"] ?? null
        }), {}, 201);
    }
});

export const resourcesController = createResourcesController();
