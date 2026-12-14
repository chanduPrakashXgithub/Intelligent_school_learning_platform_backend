import { ApiResponse } from "../../../core/http/response.js";
import { studentProgressService } from "../services/student-progress.service.js";

export const createStudentProgressController = (service = studentProgressService) => ({
    async getOverview(req, res) {
        return ApiResponse.success(res, await service.getOverview({
            schoolId: req.context.schoolId,
            studentId: req.user.userId,
            query: req.validated.query
        }));
    },

    async getSubjectsProgress(req, res) {
        return ApiResponse.success(res, await service.getSubjectsProgress({
            schoolId: req.context.schoolId,
            studentId: req.user.userId,
            query: req.validated.query
        }));
    },

    async getTopicProgress(req, res) {
        return ApiResponse.success(res, await service.getTopicProgress({
            schoolId: req.context.schoolId,
            studentId: req.user.userId,
            topicId: req.validated.params.topicId,
            query: req.validated.query
        }));
    }
});

export const studentProgressController = createStudentProgressController();
