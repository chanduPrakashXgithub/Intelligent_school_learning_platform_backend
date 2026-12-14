import { ApiResponse } from "../../../core/http/response.js";
import { analyticsService } from "../services/teacher-analytics.service.js";

export const createAnalyticsController = (service = analyticsService) => ({
    async getOverview(req, res) {
        return ApiResponse.success(res, await service.getOverview({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            query: req.validated.query
        }));
    },

    async getClassesRollup(req, res) {
        return ApiResponse.success(res, await service.getClassesRollup({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            query: req.validated.query
        }));
    },

    async getSectionBreakdown(req, res) {
        return ApiResponse.success(res, await service.getSectionBreakdown({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            classId: req.validated.params.classId,
            sectionId: req.validated.params.sectionId,
            query: req.validated.query
        }));
    },

    async getSectionStudents(req, res) {
        return ApiResponse.success(res, await service.getSectionStudents({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            userId: req.user.userId,
            classId: req.validated.params.classId,
            sectionId: req.validated.params.sectionId,
            query: req.validated.query
        }));
    },

    async getStudentProfile(req, res) {
        return ApiResponse.success(res, await service.getStudentProfile({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            userId: req.user.userId,
            studentId: req.validated.params.studentId,
            query: req.validated.query
        }));
    },

    async getTopicsAnalytics(req, res) {
        return ApiResponse.success(res, await service.getTopicsAnalytics({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            query: req.validated.query
        }));
    },

    async getTopicDrilldown(req, res) {
        return ApiResponse.success(res, await service.getTopicDrilldown({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            topicId: req.validated.params.topicId,
            query: req.validated.query
        }));
    },

    async getAssessmentsAnalytics(req, res) {
        return ApiResponse.success(res, await service.getAssessmentsAnalytics({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            query: req.validated.query
        }));
    },

    async getAssignmentDrilldown(req, res) {
        return ApiResponse.success(res, await service.getAssignmentDrilldown({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            assignmentId: req.validated.params.assignmentId,
            query: req.validated.query
        }));
    },

    async getReviewQueue(req, res) {
        return ApiResponse.success(res, await service.getReviewQueue({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            query: req.validated.query
        }));
    },

    async getTrends(req, res) {
        return ApiResponse.success(res, await service.getTrends({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            query: req.validated.query
        }));
    },

    async getMetricDefinitions(req, res) {
        return ApiResponse.success(res, service.getMetricDefinitions());
    },

    async getDataStatus(req, res) {
        return ApiResponse.success(res, await service.getDataStatus({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId
        }));
    }
});

export const analyticsController = createAnalyticsController();
