import { Router } from "express";

import { authenticate } from "../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../middlewares/authorize.middleware.js";
import { validate } from "../../middlewares/validate.middleware.js";
import { USER_ROLES } from "../../config/constants.js";

import {
    emptyQuerySchema,
    listNotificationsSchema,
    notificationIdParamSchema,
    markAllReadSchema,
    listAnnouncementsSchema,
    announcementIdParamSchema,
    createAnnouncementSchema,
    updateNotificationPreferencesSchema
} from "./notifications.validator.js";

import { notificationsController } from "./notifications.controller.js";

export function createNotificationsRouter(controller = notificationsController, middlewareOverrides = {}) {
    const router = Router();
    const auth = middlewareOverrides.authenticate ?? authenticate;
    const tenant = middlewareOverrides.tenantContext ?? tenantContext;
    const authorizeTeacher = middlewareOverrides.authorizeTeacher ?? authorizeRole(USER_ROLES.TEACHER);
    const authorizeAdmin = middlewareOverrides.authorizeAdmin ?? authorizeRole(USER_ROLES.ADMIN);

    const teacherGuard = [auth, tenant, authorizeTeacher];
    const adminGuard = [auth, tenant, authorizeAdmin];

    router.get("/teacher/notifications", ...teacherGuard, validate(listNotificationsSchema), controller.listNotifications);
    router.get("/teacher/notifications/unread-count", ...teacherGuard, validate(emptyQuerySchema), controller.getUnreadCount);
    router.get("/teacher/notifications/:notificationId", ...teacherGuard, validate(notificationIdParamSchema), controller.getNotificationDetails);
    router.post("/teacher/notifications/:notificationId/read", ...teacherGuard, validate(notificationIdParamSchema), controller.markRead);
    router.post("/teacher/notifications/read-all", ...teacherGuard, validate(markAllReadSchema), controller.markAllRead);

    router.get("/teacher/announcements", ...teacherGuard, validate(listAnnouncementsSchema), controller.listAnnouncements);
    router.get("/teacher/announcements/:announcementId", ...teacherGuard, validate(announcementIdParamSchema), controller.getAnnouncementDetails);
    router.post("/teacher/announcements/:announcementId/acknowledge", ...teacherGuard, validate(announcementIdParamSchema), controller.acknowledgeAnnouncement);

    router.get("/teacher/notification-preferences", ...teacherGuard, validate(emptyQuerySchema), controller.getNotificationPreferences);
    router.patch("/teacher/notification-preferences", ...teacherGuard, validate(updateNotificationPreferencesSchema), controller.updateNotificationPreferences);

    router.post("/admin/announcements", ...adminGuard, validate(createAnnouncementSchema), controller.createAnnouncement);

    return router;
}

export default createNotificationsRouter();
