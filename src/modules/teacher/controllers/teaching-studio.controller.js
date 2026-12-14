import { ApiResponse } from "../../../core/http/response.js";
import { studioService } from "../services/teaching-studio.service.js";

function lockTokenFrom(req) {
    return req.headers["x-edit-lock-token"] ?? req.body?.lockToken ?? null;
}

export const createStudioController = (service = studioService) => ({
    async getTeachingContext(req, res) {
        return ApiResponse.success(res, await service.getTeachingContext({ schoolId: req.context.schoolId, teacherId: req.user.teacherId }));
    },
    async listChapters(req, res) {
        return ApiResponse.success(res, await service.listCurriculumChapters({ schoolId: req.context.schoolId, query: req.validated.query }));
    },
    async listTopics(req, res) {
        return ApiResponse.success(res, await service.listCurriculumTopics({ schoolId: req.context.schoolId, query: req.validated.query }));
    },
    async getTopicDetail(req, res) {
        return ApiResponse.success(res, await service.getTopicDetail({ schoolId: req.context.schoolId, topicId: req.validated.params.topicId }));
    },
    async searchContentLibrary(req, res) {
        return ApiResponse.success(res, await service.searchContentLibrary({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, query: req.validated.query }));
    },
    async getContentLibraryVersion(req, res) {
        return ApiResponse.success(res, await service.getContentLibraryVersion({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params }));
    },
    async listLessons(req, res) {
        return ApiResponse.success(res, await service.listLessons({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, query: req.validated.query }));
    },
    async createLesson(req, res) {
        const data = await service.createLesson({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            payload: req.validated.body,
            idempotencyKey: req.headers["idempotency-key"] ?? null
        });
        return ApiResponse.success(res, data, {}, 201);
    },
    async getLessonDetails(req, res) {
        return ApiResponse.success(res, await service.getLessonDetails({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId }));
    },
    async archiveLesson(req, res) {
        return ApiResponse.success(res, await service.setLessonStatus({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId, nextStatus: "ARCHIVED" }));
    },
    async reactivateLesson(req, res) {
        return ApiResponse.success(res, await service.setLessonStatus({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId, nextStatus: "ACTIVE" }));
    },
    async cloneLesson(req, res) {
        const data = await service.cloneLesson({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId, payload: req.validated.body });
        return ApiResponse.success(res, data, {}, 201);
    },
    async getDraft(req, res) {
        return ApiResponse.success(res, await service.getDraft({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId }));
    },
    async updateDraftMetadata(req, res) {
        return ApiResponse.success(res, await service.updateDraftMetadata({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId, payload: req.validated.body, lockToken: lockTokenFrom(req) }));
    },
    async saveWholeDraft(req, res) {
        return ApiResponse.success(res, await service.saveWholeDraft({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId, payload: req.validated.body, lockToken: lockTokenFrom(req) }));
    },
    async createStage(req, res) {
        return ApiResponse.success(res, await service.createStage({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId, payload: req.validated.body, lockToken: lockTokenFrom(req) }), {}, 201);
    },
    async updateStage(req, res) {
        return ApiResponse.success(res, await service.updateStage({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId, stageId: req.validated.params.stageId, payload: req.validated.body, lockToken: lockTokenFrom(req) }));
    },
    async deleteStage(req, res) {
        const confirm = req.validated.body.confirmNonEmpty === true || req.validated.query.confirmNonEmpty === "true";
        return ApiResponse.success(res, await service.deleteStage({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId, stageId: req.validated.params.stageId, expectedRevision: req.validated.body.expectedRevision, confirmNonEmpty: confirm, lockToken: lockTokenFrom(req) }));
    },
    async duplicateStage(req, res) {
        return ApiResponse.success(res, await service.duplicateStage({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId, stageId: req.validated.params.stageId, expectedRevision: req.validated.body.expectedRevision, lockToken: lockTokenFrom(req) }), {}, 201);
    },
    async reorderStages(req, res) {
        return ApiResponse.success(res, await service.reorderStages({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId, stageIds: req.validated.body.stageIds, expectedRevision: req.validated.body.expectedRevision, lockToken: lockTokenFrom(req) }));
    },
    async createBlock(req, res) {
        return ApiResponse.success(res, await service.createBlock({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId, stageId: req.validated.params.stageId, payload: req.validated.body, lockToken: lockTokenFrom(req) }), {}, 201);
    },
    async updateBlock(req, res) {
        return ApiResponse.success(res, await service.updateBlock({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId, blockId: req.validated.params.blockId, payload: req.validated.body, lockToken: lockTokenFrom(req) }));
    },
    async deleteBlock(req, res) {
        return ApiResponse.success(res, await service.deleteBlock({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId, blockId: req.validated.params.blockId, expectedRevision: req.validated.body.expectedRevision, lockToken: lockTokenFrom(req) }));
    },
    async duplicateBlock(req, res) {
        return ApiResponse.success(res, await service.duplicateBlock({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId, blockId: req.validated.params.blockId, expectedRevision: req.validated.body.expectedRevision, lockToken: lockTokenFrom(req) }), {}, 201);
    },
    async reorderBlocks(req, res) {
        return ApiResponse.success(res, await service.reorderBlocks({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId, targetStageId: req.validated.body.targetStageId, blockIds: req.validated.body.blockIds, expectedRevision: req.validated.body.expectedRevision, lockToken: lockTokenFrom(req) }));
    },
    async getPresentation(req, res) {
        return ApiResponse.success(res, await service.getPresentation({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params }));
    },
    async updatePresentation(req, res) {
        return ApiResponse.success(res, await service.updatePresentation({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params, payload: req.validated.body, lockToken: lockTokenFrom(req) }));
    },
    async createSlide(req, res) {
        return ApiResponse.success(res, await service.createSlide({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params, payload: req.validated.body, lockToken: lockTokenFrom(req) }), {}, 201);
    },
    async updateSlide(req, res) {
        return ApiResponse.success(res, await service.updateSlide({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params, payload: req.validated.body, lockToken: lockTokenFrom(req) }));
    },
    async deleteSlide(req, res) {
        return ApiResponse.success(res, await service.deleteSlide({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params, expectedRevision: req.validated.body.expectedRevision, lockToken: lockTokenFrom(req) }));
    },
    async duplicateSlide(req, res) {
        return ApiResponse.success(res, await service.duplicateSlide({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params, expectedRevision: req.validated.body.expectedRevision, lockToken: lockTokenFrom(req) }), {}, 201);
    },
    async reorderSlides(req, res) {
        return ApiResponse.success(res, await service.reorderSlides({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params, slideIds: req.validated.body.slideIds, expectedRevision: req.validated.body.expectedRevision, lockToken: lockTokenFrom(req) }));
    },
    async createSlideElement(req, res) {
        return ApiResponse.success(res, await service.createSlideElement({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params, payload: req.validated.body, lockToken: lockTokenFrom(req) }), {}, 201);
    },
    async updateSlideElement(req, res) {
        return ApiResponse.success(res, await service.updateSlideElement({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params, payload: req.validated.body, lockToken: lockTokenFrom(req) }));
    },
    async deleteSlideElement(req, res) {
        return ApiResponse.success(res, await service.deleteSlideElement({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params, expectedRevision: req.validated.body.expectedRevision, lockToken: lockTokenFrom(req) }));
    },
    async reorderSlideElements(req, res) {
        return ApiResponse.success(res, await service.reorderSlideElements({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params, elementIds: req.validated.body.elementIds, expectedRevision: req.validated.body.expectedRevision, lockToken: lockTokenFrom(req) }));
    },
    async setBlockAnimation(req, res) {
        return ApiResponse.success(res, await service.setBlockAnimation({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params, payload: req.validated.body, lockToken: lockTokenFrom(req) }));
    },
    async validateBlockAnimation(req, res) {
        return ApiResponse.success(res, await service.validateBlockAnimation({ payload: req.validated.body }));
    },
    async setBlockActivity(req, res) {
        return ApiResponse.success(res, await service.setBlockActivity({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params, payload: req.validated.body, lockToken: lockTokenFrom(req) }));
    },
    async validateBlockActivity(req, res) {
        return ApiResponse.success(res, await service.validateBlockActivity({ payload: req.validated.body }));
    },
    async acquireDraftLock(req, res) {
        return ApiResponse.success(res, await service.acquireDraftLock({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId, ttlSeconds: req.validated.body.ttlSeconds }));
    },
    async heartbeatDraftLock(req, res) {
        return ApiResponse.success(res, await service.heartbeatDraftLock({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId, lockToken: lockTokenFrom(req) }));
    },
    async releaseDraftLock(req, res) {
        return ApiResponse.success(res, await service.releaseDraftLock({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId, lockToken: lockTokenFrom(req) }));
    },
    async validateDraft(req, res) {
        return ApiResponse.success(res, await service.validateDraft({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId }));
    },
    async publishDraft(req, res) {
        return ApiResponse.success(res, await service.publishDraft({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId, payload: req.validated.body, idempotencyKey: req.headers["idempotency-key"] ?? null, lockToken: lockTokenFrom(req) }));
    },
    async previewLesson(req, res) {
        return ApiResponse.success(res, await service.previewLesson({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId, ...req.validated.query }));
    },
    async listVersions(req, res) {
        return ApiResponse.success(res, await service.listVersions({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId }));
    },
    async compareVersions(req, res) {
        return ApiResponse.success(res, await service.compareVersions({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId, ...req.validated.query }));
    },
    async getVersionDetails(req, res) {
        return ApiResponse.success(res, await service.getVersionDetails({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params }));
    },
    async restoreVersion(req, res) {
        return ApiResponse.success(res, await service.restoreVersion({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params, idempotencyKey: req.headers["idempotency-key"] ?? null }), {}, 201);
    },
    async checkSchedulingConflicts(req, res) {
        return ApiResponse.success(res, await service.checkSchedulingConflicts({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.body }));
    },
    async createSchedule(req, res) {
        return ApiResponse.success(res, await service.createSchedule({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId, payload: req.validated.body, idempotencyKey: req.headers["idempotency-key"] ?? null }), {}, 201);
    },
    async listSchedules(req, res) {
        return ApiResponse.success(res, await service.listSchedules({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, lessonId: req.validated.params.lessonId }));
    },
    async updateSchedule(req, res) {
        return ApiResponse.success(res, await service.updateSchedule({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params, payload: req.validated.body }));
    },
    async cancelSchedule(req, res) {
        return ApiResponse.success(res, await service.cancelSchedule({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params }));
    }
});

export const studioController = createStudioController();
