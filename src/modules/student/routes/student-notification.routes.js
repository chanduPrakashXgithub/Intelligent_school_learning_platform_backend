import { Router } from "express";

import { authenticate } from "../../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../../middlewares/authorize.middleware.js";
import { validate } from "../../../middlewares/validate.middleware.js";
import { USER_ROLES } from "../../../config/constants.js";

import {
    emptyQuerySchema,
    listNotificationsSchema,
    notificationIdParamSchema,
    markAllReadSchema,
    listAnnouncementsSchema,
    announcementIdParamSchema,
    updateNotificationPreferencesSchema
} from "../../notifications/notifications.validator.js";
import { studentNotificationsController } from "../controllers/student-notification.controller.js";

export function createStudentNotificationsRouter(controller = studentNotificationsController, middlewareOverrides = {}) {
    const router = Router();
    const auth = middlewareOverrides.authenticate ?? authenticate;
    const tenant = middlewareOverrides.tenantContext ?? tenantContext;
    const authorizeStudent = middlewareOverrides.authorizeStudent ?? authorizeRole(USER_ROLES.STUDENT);

    const guard = [auth, tenant, authorizeStudent];

    router.get("/notifications", ...guard, validate(listNotificationsSchema), controller.listNotifications);
    router.get("/notifications/unread-count", ...guard, validate(emptyQuerySchema), controller.getUnreadCount);
    router.get("/notifications/:notificationId", ...guard, validate(notificationIdParamSchema), controller.getNotificationDetails);
    router.post("/notifications/:notificationId/read", ...guard, validate(notificationIdParamSchema), controller.markRead);
    router.post("/notifications/read-all", ...guard, validate(markAllReadSchema), controller.markAllRead);

    router.get("/announcements", ...guard, validate(listAnnouncementsSchema), controller.listAnnouncements);
    router.get("/announcements/:announcementId", ...guard, validate(announcementIdParamSchema), controller.getAnnouncementDetails);
    router.post("/announcements/:announcementId/acknowledge", ...guard, validate(announcementIdParamSchema), controller.acknowledgeAnnouncement);

    router.get("/notification-preferences", ...guard, validate(emptyQuerySchema), controller.getNotificationPreferences);
    router.patch("/notification-preferences", ...guard, validate(updateNotificationPreferencesSchema), controller.updateNotificationPreferences);

    return router;
}

export default createStudentNotificationsRouter();
