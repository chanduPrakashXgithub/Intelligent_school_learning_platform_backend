import { Router } from "express";

import { authenticate } from "../../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../../middlewares/authorize.middleware.js";
import { validate } from "../../../middlewares/validate.middleware.js";
import { createRateLimiter } from "../../../middlewares/rate-limit.middleware.js";
import { USER_ROLES } from "../../../config/constants.js";
import { env } from "../../../config/env.js";

import { courseAdminController } from "../controllers/course-admin.controller.js";
import {
    emptyCourseAdminSchema,
    listCoursesSchema,
    courseIdParamSchema,
    createCourseSchema,
    updateCourseSchema,
    getCurriculumSchema,
    createUnitSchema,
    updateUnitSchema,
    unitIdParamSchema,
    createChapterSchema,
    updateChapterSchema,
    chapterIdParamSchema,
    createTopicSchema,
    updateTopicSchema,
    topicIdParamSchema,
    createObjectiveSchema,
    objectiveIdParamSchema,
    listLessonsSchema,
    lessonIdParamSchema,
    createLessonSchema,
    updateLessonSchema,
    createStageSchema,
    createBlockSchema,
    listResourcesSchema,
    createResourceSchema,
    updateResourceSchema,
    contentItemIdParamSchema,
    listReviewsSchema,
    reviewDecisionSchema,
    listTeacherAssignmentsSchema,
    createTeacherAssignmentSchema,
    updateTeacherAssignmentSchema,
    assignmentIdParamSchema,
    listEnrollmentsSchema,
    createEnrollmentSchema,
    updateEnrollmentSchema,
    listAnnouncementsSchema,
    createAnnouncementSchema,
    announcementIdParamSchema,
    analyticsQuerySchema,
    auditLogsQuerySchema,
    updateProfileSchema,
    updatePreferencesSchema,
    changePasswordSchema
} from "../validators/course-admin.validator.js";

export function createCourseAdminRouter(controller = courseAdminController, middlewareOverrides = {}) {
    const router = Router();
    const auth = middlewareOverrides.authenticate ?? authenticate;
    const tenant = middlewareOverrides.tenantContext ?? tenantContext;
    const authorizeAdmin = middlewareOverrides.authorizeCourseAdmin ?? authorizeRole(USER_ROLES.CONTENT_ADMIN);
    const guard = [auth, tenant, authorizeAdmin];

    const passwordLimiter = createRateLimiter({
        windowMs: 60_000,
        maxRequests: env.NODE_ENV === "production" ? 10 : 500,
        keyPrefix: "course-admin-password"
    });

    // Dashboard, Reference Data, Analytics & Audit
    router.get("/dashboard", ...guard, validate(emptyCourseAdminSchema), controller.getDashboard);
    router.get("/reference-data", ...guard, validate(emptyCourseAdminSchema), controller.getReferenceData);
    router.get("/analytics", ...guard, validate(analyticsQuerySchema), controller.getAnalytics);
    router.get("/audit-logs", ...guard, validate(auditLogsQuerySchema), controller.listAuditLogs);

    // Courses
    router.get("/courses", ...guard, validate(listCoursesSchema), controller.listCourses);
    router.post("/courses", ...guard, validate(createCourseSchema), controller.createCourse);
    router.get("/courses/:courseId", ...guard, validate(courseIdParamSchema), controller.getCourseDetail);
    router.patch("/courses/:courseId", ...guard, validate(updateCourseSchema), controller.updateCourse);
    router.post("/courses/:courseId/publish", ...guard, validate(courseIdParamSchema), controller.publishCourse);
    router.post("/courses/:courseId/unpublish", ...guard, validate(courseIdParamSchema), controller.unpublishCourse);
    router.post("/courses/:courseId/archive", ...guard, validate(courseIdParamSchema), controller.archiveCourse);

    // Curriculum hierarchy (Modules/Units -> Chapters -> Topics -> Objectives)
    router.get("/courses/:courseId/curriculum", ...guard, validate(getCurriculumSchema), controller.getCurriculum);
    router.post("/courses/:courseId/units", ...guard, validate(createUnitSchema), controller.createUnit);
    router.patch("/units/:unitId", ...guard, validate(updateUnitSchema), controller.updateUnit);
    router.delete("/units/:unitId", ...guard, validate(unitIdParamSchema), controller.deleteUnit);
    router.post("/units/:unitId/chapters", ...guard, validate(createChapterSchema), controller.createChapter);
    router.patch("/chapters/:chapterId", ...guard, validate(updateChapterSchema), controller.updateChapter);
    router.delete("/chapters/:chapterId", ...guard, validate(chapterIdParamSchema), controller.deleteChapter);
    router.post("/chapters/:chapterId/topics", ...guard, validate(createTopicSchema), controller.createTopic);
    router.patch("/topics/:topicId", ...guard, validate(updateTopicSchema), controller.updateTopic);
    router.delete("/topics/:topicId", ...guard, validate(topicIdParamSchema), controller.deleteTopic);
    router.post("/topics/:topicId/objectives", ...guard, validate(createObjectiveSchema), controller.createObjective);
    router.delete("/objectives/:objectiveId", ...guard, validate(objectiveIdParamSchema), controller.deleteObjective);

    // Lessons
    router.get("/lessons", ...guard, validate(listLessonsSchema), controller.listLessons);
    router.post("/lessons", ...guard, validate(createLessonSchema), controller.createLesson);
    router.get("/lessons/:lessonId", ...guard, validate(lessonIdParamSchema), controller.getLessonDetail);
    router.patch("/lessons/:lessonId", ...guard, validate(updateLessonSchema), controller.updateLesson);
    router.post("/lessons/:lessonId/stages", ...guard, validate(createStageSchema), controller.addLessonStage);
    router.post("/lessons/:lessonId/stages/:stageId/blocks", ...guard, validate(createBlockSchema), controller.addLessonBlock);
    router.post("/lessons/:lessonId/publish", ...guard, validate(lessonIdParamSchema), controller.publishLesson);
    router.post("/lessons/:lessonId/archive", ...guard, validate(lessonIdParamSchema), controller.archiveLesson);

    // Learning Resources & Review Queue
    router.get("/resources", ...guard, validate(listResourcesSchema), controller.listResources);
    router.post("/resources", ...guard, validate(createResourceSchema), controller.createResource);
    router.patch("/resources/:contentItemId", ...guard, validate(updateResourceSchema), controller.updateResource);
    router.post("/resources/:contentItemId/archive", ...guard, validate(contentItemIdParamSchema), controller.archiveResource);
    router.get("/resource-reviews", ...guard, validate(listReviewsSchema), controller.listResourceReviews);
    router.post("/resource-reviews/:reviewRequestId/approve", ...guard, validate(reviewDecisionSchema), controller.approveReview);
    router.post("/resource-reviews/:reviewRequestId/reject", ...guard, validate(reviewDecisionSchema), controller.rejectReview);

    // Teacher Assignments
    router.get("/teacher-assignments", ...guard, validate(listTeacherAssignmentsSchema), controller.listTeacherAssignments);
    router.post("/teacher-assignments", ...guard, validate(createTeacherAssignmentSchema), controller.createTeacherAssignment);
    router.patch("/teacher-assignments/:assignmentId", ...guard, validate(updateTeacherAssignmentSchema), controller.updateTeacherAssignment);
    router.delete("/teacher-assignments/:assignmentId", ...guard, validate(assignmentIdParamSchema), controller.deleteTeacherAssignment);

    // Student Enrollments
    router.get("/enrollments", ...guard, validate(listEnrollmentsSchema), controller.listEnrollments);
    router.post("/enrollments", ...guard, validate(createEnrollmentSchema), controller.createEnrollment);
    router.patch("/enrollments/:enrollmentId", ...guard, validate(updateEnrollmentSchema), controller.updateEnrollment);

    // Announcements
    router.get("/announcements", ...guard, validate(listAnnouncementsSchema), controller.listAnnouncements);
    router.post("/announcements", ...guard, validate(createAnnouncementSchema), controller.createAnnouncement);
    router.post("/announcements/:announcementId/archive", ...guard, validate(announcementIdParamSchema), controller.archiveAnnouncement);

    // Profile, Preferences & Account Security
    router.get("/profile", ...guard, validate(emptyCourseAdminSchema), controller.getProfile);
    router.patch("/profile", ...guard, validate(updateProfileSchema), controller.updateProfile);
    router.get("/preferences", ...guard, validate(emptyCourseAdminSchema), controller.getPreferences);
    router.patch("/preferences", ...guard, validate(updatePreferencesSchema), controller.patchPreferences);
    router.get("/account/sessions", ...guard, validate(emptyCourseAdminSchema), controller.listSessions);
    router.post("/account/security/change-password", ...guard, passwordLimiter, validate(changePasswordSchema), controller.changePassword);

    return router;
}

export const courseAdminRoutes = createCourseAdminRouter();
export default courseAdminRoutes;
