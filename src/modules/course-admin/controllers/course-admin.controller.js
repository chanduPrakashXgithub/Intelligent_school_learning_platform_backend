import { ApiResponse } from "../../../core/http/response.js";
import { courseAdminService } from "../services/course-admin.service.js";

export function createCourseAdminController(service = courseAdminService) {
    const ctx = (req, res) => ({
        schoolId: req.context.schoolId,
        userId: req.user.userId,
        requestId: res.locals.requestId
    });

    const wrap = (handler, status = 200) => async (req, res, next) => {
        try {
            const data = await handler(req, res);
            return ApiResponse.success(res, data, {}, status);
        } catch (err) {
            return next(err);
        }
    };

    return {
        getDashboard: wrap((req, res) => service.getDashboard(ctx(req, res))),
        getReferenceData: wrap((req, res) => service.getReferenceData(ctx(req, res))),
        getAnalytics: wrap((req, res) => service.getAnalytics({ ...ctx(req, res), query: req.validated.query })),
        listAuditLogs: wrap((req, res) => service.listAuditLogs({ ...ctx(req, res), query: req.validated.query })),

        listCourses: wrap((req, res) => service.listCourses({ ...ctx(req, res), query: req.validated.query })),
        getCourseDetail: wrap((req, res) => service.getCourseDetail({ ...ctx(req, res), courseId: req.validated.params.courseId })),
        createCourse: wrap((req, res) => service.createCourse({ ...ctx(req, res), body: req.validated.body }), 201),
        updateCourse: wrap((req, res) => service.updateCourse({ ...ctx(req, res), courseId: req.validated.params.courseId, body: req.validated.body })),
        publishCourse: wrap((req, res) => service.changeCourseStatus({ ...ctx(req, res), courseId: req.validated.params.courseId, status: "PUBLISHED" })),
        unpublishCourse: wrap((req, res) => service.changeCourseStatus({ ...ctx(req, res), courseId: req.validated.params.courseId, status: "DRAFT" })),
        archiveCourse: wrap((req, res) => service.changeCourseStatus({ ...ctx(req, res), courseId: req.validated.params.courseId, status: "ARCHIVED" })),

        getCurriculum: wrap((req, res) => service.getCurriculum({ ...ctx(req, res), courseId: req.validated.params.courseId, classId: req.validated.query.classId })),
        createUnit: wrap((req, res) => service.createUnit({ ...ctx(req, res), courseId: req.validated.params.courseId, body: req.validated.body }), 201),
        updateUnit: wrap((req, res) => service.updateUnit({ ...ctx(req, res), unitId: req.validated.params.unitId, body: req.validated.body })),
        deleteUnit: wrap((req, res) => service.deleteUnit({ ...ctx(req, res), unitId: req.validated.params.unitId })),
        createChapter: wrap((req, res) => service.createChapter({ ...ctx(req, res), unitId: req.validated.params.unitId, body: req.validated.body }), 201),
        updateChapter: wrap((req, res) => service.updateChapter({ ...ctx(req, res), chapterId: req.validated.params.chapterId, body: req.validated.body })),
        deleteChapter: wrap((req, res) => service.deleteChapter({ ...ctx(req, res), chapterId: req.validated.params.chapterId })),
        createTopic: wrap((req, res) => service.createTopic({ ...ctx(req, res), chapterId: req.validated.params.chapterId, body: req.validated.body }), 201),
        updateTopic: wrap((req, res) => service.updateTopic({ ...ctx(req, res), topicId: req.validated.params.topicId, body: req.validated.body })),
        deleteTopic: wrap((req, res) => service.deleteTopic({ ...ctx(req, res), topicId: req.validated.params.topicId })),
        createObjective: wrap((req, res) => service.createObjective({ ...ctx(req, res), topicId: req.validated.params.topicId, body: req.validated.body }), 201),
        deleteObjective: wrap((req, res) => service.deleteObjective({ ...ctx(req, res), objectiveId: req.validated.params.objectiveId })),

        listLessons: wrap((req, res) => service.listLessons({ ...ctx(req, res), query: req.validated.query })),
        getLessonDetail: wrap((req, res) => service.getLessonDetail({ ...ctx(req, res), lessonId: req.validated.params.lessonId })),
        createLesson: wrap((req, res) => service.createLesson({ ...ctx(req, res), body: req.validated.body }), 201),
        updateLesson: wrap((req, res) => service.updateLesson({ ...ctx(req, res), lessonId: req.validated.params.lessonId, body: req.validated.body })),
        addLessonStage: wrap((req, res) => service.addLessonStage({ ...ctx(req, res), lessonId: req.validated.params.lessonId, body: req.validated.body }), 201),
        addLessonBlock: wrap((req, res) => service.addLessonBlock({ ...ctx(req, res), lessonId: req.validated.params.lessonId, stageId: req.validated.params.stageId, body: req.validated.body }), 201),
        publishLesson: wrap((req, res) => service.publishLesson({ ...ctx(req, res), lessonId: req.validated.params.lessonId })),
        archiveLesson: wrap((req, res) => service.archiveLesson({ ...ctx(req, res), lessonId: req.validated.params.lessonId })),

        listResources: wrap((req, res) => service.listResources({ ...ctx(req, res), query: req.validated.query })),
        createResource: wrap((req, res) => service.createResource({ ...ctx(req, res), body: req.validated.body }), 201),
        updateResource: wrap((req, res) => service.updateResource({ ...ctx(req, res), contentItemId: req.validated.params.contentItemId, body: req.validated.body })),
        archiveResource: wrap((req, res) => service.archiveResource({ ...ctx(req, res), contentItemId: req.validated.params.contentItemId })),
        listResourceReviews: wrap((req, res) => service.listResourceReviews({ ...ctx(req, res), query: req.validated.query })),
        approveReview: wrap((req, res) => service.decideResourceReview({ ...ctx(req, res), reviewRequestId: req.validated.params.reviewRequestId, decision: "APPROVED", feedback: req.validated.body.feedback })),
        rejectReview: wrap((req, res) => service.decideResourceReview({ ...ctx(req, res), reviewRequestId: req.validated.params.reviewRequestId, decision: "REJECTED", feedback: req.validated.body.feedback })),

        listTeacherAssignments: wrap((req, res) => service.listTeacherAssignments({ ...ctx(req, res), query: req.validated.query })),
        createTeacherAssignment: wrap((req, res) => service.createTeacherAssignment({ ...ctx(req, res), body: req.validated.body }), 201),
        updateTeacherAssignment: wrap((req, res) => service.updateTeacherAssignment({ ...ctx(req, res), assignmentId: req.validated.params.assignmentId, body: req.validated.body })),
        deleteTeacherAssignment: wrap((req, res) => service.deleteTeacherAssignment({ ...ctx(req, res), assignmentId: req.validated.params.assignmentId })),

        listEnrollments: wrap((req, res) => service.listEnrollments({ ...ctx(req, res), query: req.validated.query })),
        createEnrollment: wrap((req, res) => service.createEnrollment({ ...ctx(req, res), body: req.validated.body }), 201),
        updateEnrollment: wrap((req, res) => service.updateEnrollment({ ...ctx(req, res), enrollmentId: req.validated.params.enrollmentId, body: req.validated.body })),

        listAnnouncements: wrap((req, res) => service.listAnnouncements({ ...ctx(req, res), query: req.validated.query })),
        createAnnouncement: wrap((req, res) => service.createAnnouncement({ ...ctx(req, res), body: req.validated.body }), 201),
        archiveAnnouncement: wrap((req, res) => service.archiveAnnouncement({ ...ctx(req, res), announcementId: req.validated.params.announcementId })),

        getProfile: wrap((req, res) => service.getProfile(ctx(req, res))),
        updateProfile: wrap((req, res) => service.updateProfile({ ...ctx(req, res), body: req.validated.body })),
        getPreferences: wrap((req, res) => service.getPreferences(ctx(req, res))),
        patchPreferences: wrap((req, res) => service.patchPreferences({ ...ctx(req, res), body: req.validated.body })),
        listSessions: wrap((req, res) => service.listSessions(ctx(req, res))),
        changePassword: wrap((req, res) => service.changePassword({ ...ctx(req, res), currentPassword: req.validated.body.currentPassword, newPassword: req.validated.body.newPassword }))
    };
}

export const courseAdminController = createCourseAdminController();
