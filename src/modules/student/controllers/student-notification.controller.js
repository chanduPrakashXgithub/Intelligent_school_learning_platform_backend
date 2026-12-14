import { ApiResponse } from "../../../core/http/response.js";
import { notificationsService } from "../../notifications/notifications.service.js";

export const createStudentNotificationsController = (service = notificationsService) => ({
    async listNotifications(req, res) {
        return ApiResponse.success(res, await service.listNotifications({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            query: req.validated.query
        }));
    },

    async getUnreadCount(req, res) {
        return ApiResponse.success(res, await service.getUnreadCount({
            schoolId: req.context.schoolId,
            userId: req.user.userId
        }));
    },

    async getNotificationDetails(req, res) {
        return ApiResponse.success(res, await service.getNotificationDetails({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            notificationId: req.validated.params.notificationId
        }));
    },

    async markRead(req, res) {
        return ApiResponse.success(res, await service.markRead({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            notificationId: req.validated.params.notificationId
        }));
    },

    async markAllRead(req, res) {
        return ApiResponse.success(res, await service.markAllRead({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            payload: req.validated.body
        }));
    },

    async listAnnouncements(req, res) {
        return ApiResponse.success(res, await service.listStudentAnnouncements({
            schoolId: req.context.schoolId,
            studentId: req.user.userId,
            query: req.validated.query
        }));
    },

    async getAnnouncementDetails(req, res) {
        return ApiResponse.success(res, await service.getStudentAnnouncementDetails({
            schoolId: req.context.schoolId,
            studentId: req.user.userId,
            announcementId: req.validated.params.announcementId
        }));
    },

    async acknowledgeAnnouncement(req, res) {
        return ApiResponse.success(res, await service.acknowledgeStudentAnnouncement({
            schoolId: req.context.schoolId,
            studentId: req.user.userId,
            announcementId: req.validated.params.announcementId
        }));
    },

    async getNotificationPreferences(req, res) {
        return ApiResponse.success(res, await service.getNotificationPreferences({
            schoolId: req.context.schoolId,
            userId: req.user.userId
        }));
    },

    async updateNotificationPreferences(req, res) {
        return ApiResponse.success(res, await service.updateNotificationPreferences({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            payload: req.validated.body
        }));
    }
});

export const studentNotificationsController = createStudentNotificationsController();
