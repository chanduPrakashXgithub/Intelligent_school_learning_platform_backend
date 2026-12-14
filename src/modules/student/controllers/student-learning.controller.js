import { ApiResponse } from "../../../core/http/response.js";
import { studentLearningService } from "../services/student-learning.service.js";

export const createStudentLearningController = (service = studentLearningService) => ({
    async listSubjects(req, res) {
        return ApiResponse.success(res, await service.listSubjects({
            schoolId: req.context.schoolId,
            studentId: req.user.userId,
            query: req.validated.query
        }));
    },

    async listSubjectChapters(req, res) {
        return ApiResponse.success(res, await service.listSubjectChapters({
            schoolId: req.context.schoolId,
            studentId: req.user.userId,
            subjectId: req.validated.params.subjectId,
            query: req.validated.query
        }));
    },

    async listSubjectTopics(req, res) {
        return ApiResponse.success(res, await service.listSubjectTopics({
            schoolId: req.context.schoolId,
            studentId: req.user.userId,
            subjectId: req.validated.params.subjectId,
            query: req.validated.query
        }));
    },

    async listLessons(req, res) {
        return ApiResponse.success(res, await service.listLessons({
            schoolId: req.context.schoolId,
            studentId: req.user.userId,
            query: req.validated.query
        }));
    },

    async getLessonDetail(req, res) {
        return ApiResponse.success(res, await service.getLessonDetail({
            schoolId: req.context.schoolId,
            studentId: req.user.userId,
            lessonId: req.validated.params.lessonId
        }));
    },

    async recordProgress(req, res) {
        return ApiResponse.success(res, await service.recordProgress({
            schoolId: req.context.schoolId,
            studentId: req.user.userId,
            lessonId: req.validated.params.lessonId,
            payload: req.validated.body
        }));
    },

    async getResumeItem(req, res) {
        return ApiResponse.success(res, await service.getResumeItem({
            schoolId: req.context.schoolId,
            studentId: req.user.userId
        }));
    }
});

export const studentLearningController = createStudentLearningController();
