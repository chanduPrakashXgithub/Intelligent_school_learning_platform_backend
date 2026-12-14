import { ApiResponse } from "../../../core/http/response.js";
import { teacherProfileService } from "../services/teacher-profile.service.js";

export const createTeacherProfileController = (service = teacherProfileService) => ({
    async getProfile(req, res) {
        return ApiResponse.success(res, await service.getProfile({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            teacherId: req.user.teacherId
        }));
    },

    async updateProfile(req, res) {
        return ApiResponse.success(res, await service.updateProfile({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            teacherId: req.user.teacherId,
            payload: req.validated.body
        }));
    },

    async getAssignments(req, res) {
        return ApiResponse.success(res, await service.getAssignments({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            teacherId: req.user.teacherId
        }));
    },

    async getPrivacySummary(req, res) {
        return ApiResponse.success(res, service.getPrivacySummary());
    },

    async requestAvatarUpload(req, res) {
        const data = await service.requestAvatarUpload({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            payload: req.validated.body,
            idempotencyKey: req.headers["idempotency-key"] ?? null
        });
        return ApiResponse.success(res, data, {}, 201);
    },

    async completeAvatarUpload(req, res) {
        return ApiResponse.success(res, await service.completeAvatarUpload({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            mediaAssetId: req.validated.body.mediaAssetId
        }));
    },

    async deleteAvatar(req, res) {
        return ApiResponse.success(res, await service.deleteAvatar({
            schoolId: req.context.schoolId,
            userId: req.user.userId
        }));
    },

    async getPreferences(req, res) {
        return ApiResponse.success(res, await service.getPreferences({
            schoolId: req.context.schoolId,
            userId: req.user.userId
        }));
    },

    async updatePreferences(req, res) {
        return ApiResponse.success(res, await service.updatePreferences({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            payload: req.validated.body
        }));
    },

    async getAccountSecuritySummary(req, res) {
        return ApiResponse.success(res, await service.getAccountSecuritySummary({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            currentSessionJti: req.user.sessionJti ?? null
        }));
    },

    async changeAccountPassword(req, res) {
        return ApiResponse.success(res, await service.changeAccountPassword({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            payload: req.validated.body
        }));
    },

    async getAccountSessions(req, res) {
        return ApiResponse.success(res, await service.getAccountSecuritySummary({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            currentSessionJti: req.user.sessionJti ?? null
        }));
    }
});

export const teacherProfileController = createTeacherProfileController();
