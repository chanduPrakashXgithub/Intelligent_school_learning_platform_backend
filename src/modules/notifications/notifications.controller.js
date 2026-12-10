import { ApiResponse } from "../../core/http/response.js";
import { notificationsService } from "./notifications.service.js";

export const createNotificationsController = (service = notificationsService) => ({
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
    async createAnnouncement(req, res) {
        const data = await service.createAnnouncement({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            payload: req.validated.body
        });
        return ApiResponse.success(res, data, {}, 201);
    },
    async listAnnouncements(req, res) {
        return ApiResponse.success(res, await service.listAnnouncements({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            query: req.validated.query
        }));
    },
    async getAnnouncementDetails(req, res) {
        return ApiResponse.success(res, await service.getAnnouncementDetails({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            announcementId: req.validated.params.announcementId
        }));
    },
    async acknowledgeAnnouncement(req, res) {
        return ApiResponse.success(res, await service.acknowledgeAnnouncement({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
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

export const notificationsController = createNotificationsController();
