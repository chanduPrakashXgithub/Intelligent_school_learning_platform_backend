import { Router } from "express";

import { authenticate } from "../../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../../middlewares/authorize.middleware.js";
import { validate } from "../../../middlewares/validate.middleware.js";
import { USER_ROLES } from "../../../config/constants.js";

import {
    listLessonsSchema,
    createLessonSchema,
    lessonIdParamSchema,
    updateDraftMetadataSchema,
    saveWholeDraftSchema,
    createStageSchema,
    updateStageSchema,
    stageActionSchema,
    reorderStagesSchema,
    createBlockSchema,
    updateBlockSchema,
    blockActionSchema,
    reorderBlocksSchema,
    presentationIdParamSchema,
    updatePresentationSchema,
    createSlideSchema,
    updateSlideSchema,
    slideActionSchema,
    reorderSlidesSchema,
    createSlideElementSchema,
    updateSlideElementSchema,
    elementActionSchema,
    reorderElementsSchema,
    blockAnimationSchema,
    blockActivitySchema,
    lockBodySchema,
    lockTokenBodySchema,
    publishDraftSchema,
    previewLessonSchema,
    versionIdParamSchema,
    compareVersionsSchema,
    cloneLessonSchema,
    conflictCheckSchema,
    createScheduleSchema,
    updateScheduleSchema,
    scheduleIdParamSchema,
    curriculumQuerySchema,
    topicIdParamSchema,
    contentLibrarySearchSchema,
    contentVersionParamSchema
} from "../validators/teaching-studio.validator.js";

import { studioController, createStudioController } from "../controllers/teaching-studio.controller.js";

export function createTeachingStudioRouter(controller = studioController, middlewareOverrides = {}) {
    const router = Router();
    const auth = middlewareOverrides.authenticate ?? authenticate;
    const tenant = middlewareOverrides.tenantContext ?? tenantContext;
    const authorizeTeacher = middlewareOverrides.authorizeTeacher ?? authorizeRole(USER_ROLES.TEACHER);
    const guard = [auth, tenant, authorizeTeacher];

    router.get("/teaching-context", ...guard, controller.getTeachingContext);
    router.get("/curriculum/chapters", ...guard, validate(curriculumQuerySchema), controller.listChapters);
    router.get("/curriculum/topics", ...guard, validate(curriculumQuerySchema), controller.listTopics);
    router.get("/curriculum/topics/:topicId", ...guard, validate(topicIdParamSchema), controller.getTopicDetail);
    router.get("/content-library", ...guard, validate(contentLibrarySearchSchema), controller.searchContentLibrary);
    router.get("/content-library/:contentItemId/versions/:versionId", ...guard, validate(contentVersionParamSchema), controller.getContentLibraryVersion);

    router.get("/lessons", ...guard, validate(listLessonsSchema), controller.listLessons);
    router.post("/lessons", ...guard, validate(createLessonSchema), controller.createLesson);
    router.get("/lessons/:lessonId", ...guard, validate(lessonIdParamSchema), controller.getLessonDetails);
    router.post("/lessons/:lessonId/archive", ...guard, validate(lessonIdParamSchema), controller.archiveLesson);
    router.post("/lessons/:lessonId/reactivate", ...guard, validate(lessonIdParamSchema), controller.reactivateLesson);
    router.post("/lessons/:lessonId/clone", ...guard, validate(cloneLessonSchema), controller.cloneLesson);

    router.get("/lessons/:lessonId/draft", ...guard, validate(lessonIdParamSchema), controller.getDraft);
    router.patch("/lessons/:lessonId/draft/metadata", ...guard, validate(updateDraftMetadataSchema), controller.updateDraftMetadata);
    router.put("/lessons/:lessonId/draft", ...guard, validate(saveWholeDraftSchema), controller.saveWholeDraft);

    router.post("/lessons/:lessonId/draft/stages", ...guard, validate(createStageSchema), controller.createStage);
    router.patch("/lessons/:lessonId/draft/stages/:stageId", ...guard, validate(updateStageSchema), controller.updateStage);
    router.delete("/lessons/:lessonId/draft/stages/:stageId", ...guard, validate(stageActionSchema), controller.deleteStage);
    router.post("/lessons/:lessonId/draft/stages/:stageId/duplicate", ...guard, validate(stageActionSchema), controller.duplicateStage);
    router.put("/lessons/:lessonId/draft/stage-order", ...guard, validate(reorderStagesSchema), controller.reorderStages);

    router.post("/lessons/:lessonId/draft/stages/:stageId/blocks", ...guard, validate(createBlockSchema), controller.createBlock);
    router.patch("/lessons/:lessonId/draft/blocks/:blockId", ...guard, validate(updateBlockSchema), controller.updateBlock);
    router.delete("/lessons/:lessonId/draft/blocks/:blockId", ...guard, validate(blockActionSchema), controller.deleteBlock);
    router.post("/lessons/:lessonId/draft/blocks/:blockId/duplicate", ...guard, validate(blockActionSchema), controller.duplicateBlock);
    router.put("/lessons/:lessonId/draft/block-order", ...guard, validate(reorderBlocksSchema), controller.reorderBlocks);

    router.get("/lessons/:lessonId/draft/presentations/:presentationId", ...guard, validate(presentationIdParamSchema), controller.getPresentation);
    router.put("/lessons/:lessonId/draft/presentations/:presentationId", ...guard, validate(updatePresentationSchema), controller.updatePresentation);
    router.post("/lessons/:lessonId/draft/presentations/:presentationId/slides", ...guard, validate(createSlideSchema), controller.createSlide);
    router.patch("/lessons/:lessonId/draft/slides/:slideId", ...guard, validate(updateSlideSchema), controller.updateSlide);
    router.delete("/lessons/:lessonId/draft/slides/:slideId", ...guard, validate(slideActionSchema), controller.deleteSlide);
    router.post("/lessons/:lessonId/draft/slides/:slideId/duplicate", ...guard, validate(slideActionSchema), controller.duplicateSlide);
    router.put("/lessons/:lessonId/draft/presentations/:presentationId/slide-order", ...guard, validate(reorderSlidesSchema), controller.reorderSlides);
    router.post("/lessons/:lessonId/draft/slides/:slideId/elements", ...guard, validate(createSlideElementSchema), controller.createSlideElement);
    router.patch("/lessons/:lessonId/draft/slide-elements/:elementId", ...guard, validate(updateSlideElementSchema), controller.updateSlideElement);
    router.delete("/lessons/:lessonId/draft/slide-elements/:elementId", ...guard, validate(elementActionSchema), controller.deleteSlideElement);
    router.put("/lessons/:lessonId/draft/slides/:slideId/element-order", ...guard, validate(reorderElementsSchema), controller.reorderSlideElements);

    router.put("/lessons/:lessonId/draft/blocks/:blockId/animation", ...guard, validate(blockAnimationSchema), controller.setBlockAnimation);
    router.post("/lessons/:lessonId/draft/blocks/:blockId/animation/validate", ...guard, validate(blockAnimationSchema), controller.validateBlockAnimation);
    router.put("/lessons/:lessonId/draft/blocks/:blockId/activity", ...guard, validate(blockActivitySchema), controller.setBlockActivity);
    router.post("/lessons/:lessonId/draft/blocks/:blockId/activity/validate", ...guard, validate(blockActivitySchema), controller.validateBlockActivity);

    router.post("/lessons/:lessonId/draft/lock", ...guard, validate(lockBodySchema), controller.acquireDraftLock);
    router.post("/lessons/:lessonId/draft/lock/heartbeat", ...guard, validate(lockTokenBodySchema), controller.heartbeatDraftLock);
    router.delete("/lessons/:lessonId/draft/lock", ...guard, validate(lockTokenBodySchema), controller.releaseDraftLock);

    router.post("/lessons/:lessonId/draft/validate", ...guard, validate(lessonIdParamSchema), controller.validateDraft);
    router.post("/lessons/:lessonId/draft/publish", ...guard, validate(publishDraftSchema), controller.publishDraft);
    router.get("/lessons/:lessonId/preview", ...guard, validate(previewLessonSchema), controller.previewLesson);

    router.get("/lessons/:lessonId/versions", ...guard, validate(lessonIdParamSchema), controller.listVersions);
    router.get("/lessons/:lessonId/versions/compare", ...guard, validate(compareVersionsSchema), controller.compareVersions);
    router.get("/lessons/:lessonId/versions/:versionId", ...guard, validate(versionIdParamSchema), controller.getVersionDetails);
    router.post("/lessons/:lessonId/versions/:versionId/restore", ...guard, validate(versionIdParamSchema), controller.restoreVersion);

    router.get("/scheduling/assignments", ...guard, controller.getTeachingContext);
    router.get("/scheduling/sections", ...guard, controller.getTeachingContext);
    router.post("/scheduling/conflicts/check", ...guard, validate(conflictCheckSchema), controller.checkSchedulingConflicts);
    router.post("/lessons/:lessonId/schedules", ...guard, validate(createScheduleSchema), controller.createSchedule);
    router.get("/lessons/:lessonId/schedules", ...guard, validate(lessonIdParamSchema), controller.listSchedules);
    router.patch("/lessons/:lessonId/schedules/:scheduleId", ...guard, validate(updateScheduleSchema), controller.updateSchedule);
    router.post("/lessons/:lessonId/schedules/:scheduleId/cancel", ...guard, validate(scheduleIdParamSchema), controller.cancelSchedule);

    return router;
}

export { createStudioController };
export default createTeachingStudioRouter();
