import crypto from "node:crypto";
import { withTransaction } from "../../core/database/transaction.js";
import { websocketGateway } from "../../core/realtime/websocket-gateway.js";
import { notificationsRepository } from "./notifications.repository.js";
import { buildPaginationMeta, toMysqlDatetime3 } from "../../core/utils/date-timezone.js";
import { NotFoundError } from "../../core/errors/not-found.error.js";
import { UnprocessableEntityError } from "../../core/errors/unprocessable-entity.error.js";
import { ValidationError } from "../../core/errors/validation.error.js";

function sanitizeAnnouncementText(value) {
    return String(value ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

export const createNotificationsService = ({
    repository = notificationsRepository,
    wsGateway = websocketGateway
} = {}) => {
    if (wsGateway?.registerNamespace) {
        wsGateway.registerNamespace("/ws/notifications", {
            authorizeUpgrade({ user }) {
                return {
                    roomKey: `school:${user.schoolId}:user:${user.userId}`
                };
            },
            async onConnect(client) {
                const unreadCount = await repository.countUnread(client.user.schoolId, client.user.userId).catch(() => 0);
                client.send({
                    eventType: "NOTIFICATION.SYNC",
                    type: "NOTIFICATION_SYNC",
                    payload: { unreadCount }
                });
            }
        });
    }

    return {
    async createAndDispatchNotification({
        schoolId,
        recipientUserIds = [],
        category = "SYSTEM",
        eventType,
        title,
        body,
        sourceType = null,
        sourceId = null,
        actionPath = null,
        sourceEventId = null
    }) {
        const uniqueRecipients = [...new Set(recipientUserIds.map(String))];
        if (uniqueRecipients.length === 0) {
            return { createdIds: [] };
        }

        const created = [];
        await withTransaction(async (connection) => {
            for (const userId of uniqueRecipients) {
                const prefs = await repository.getPreferences(schoolId, userId, connection);
                const categoryAllowed = category === "SYSTEM" ? true : prefs.categories[category] !== false;
                const inAppAllowed = prefs.channels.IN_APP !== false;

                if (!categoryAllowed || !inAppAllowed) {
                    continue;
                }

                const notifId = await repository.insertNotificationIgnoreDup(
                    {
                        publicId: crypto.randomUUID(),
                        schoolId,
                        recipientUserId: userId,
                        category,
                        eventType,
                        title,
                        body,
                        sourceType,
                        sourceId,
                        actionPath,
                        sourceEventId
                    },
                    connection
                );

                if (!notifId) {
                    continue;
                }

                await repository.insertDeliveryRecord(
                    {
                        schoolId,
                        notificationId: notifId,
                        channel: "IN_APP",
                        deliveryStatus: "DELIVERED"
                    },
                    connection
                );
                for (const externalChannel of ["EMAIL", "PUSH"]) {
                    if (prefs.channels[externalChannel] === false) {
                        await repository.insertDeliveryRecord(
                            {
                                schoolId,
                                notificationId: notifId,
                                channel: externalChannel,
                                deliveryStatus: "SKIPPED_BY_PREFERENCE"
                            },
                            connection
                        );
                    }
                }

                created.push({
                    notificationId: notifId,
                    userId,
                    category,
                    eventType,
                    title,
                    body,
                    sourceType,
                    sourceId: sourceId ? String(sourceId) : null,
                    actionPath
                });
            }
        });

        for (const item of created) {
            const notificationPayload = {
                id: item.notificationId,
                category: item.category,
                eventType: item.eventType,
                title: item.title,
                body: item.body,
                sourceType: item.sourceType,
                sourceId: item.sourceId,
                actionPath: item.actionPath
            };
            wsGateway.broadcastToRoom(`school:${schoolId}:user:${item.userId}`, {
                eventType: "NOTIFICATION.CREATED",
                type: "NOTIFICATION_CREATED",
                event: "NOTIFICATION_CREATED",
                payload: notificationPayload,
                notification: notificationPayload
            });
        }

        return { createdIds: created.map((c) => c.notificationId) };
    },

    async listNotifications({ schoolId, userId, query }) {
        const offset = (query.page - 1) * query.limit;
        const effectiveStatus = query.unreadOnly === "true"
            ? "UNREAD"
            : query.status;
        const { rows, total } = await repository.listNotifications({
            schoolId,
            userId,
            filters: { ...query, status: effectiveStatus },
            offset,
            limit: query.limit
        });
        return { items: rows, pagination: buildPaginationMeta(query.page, query.limit, total) };
    },

    async getUnreadCount({ schoolId, userId }) {
        const unreadCount = await repository.countUnread(schoolId, userId);
        return { unreadCount };
    },

    async getNotificationDetails({ schoolId, userId, notificationId }) {
        const item = await repository.findNotificationById(schoolId, userId, notificationId);
        if (!item) {
            throw new NotFoundError("Notification not found");
        }
        return item;
    },

    async markRead({ schoolId, userId, notificationId }) {
        const existing = await repository.findNotificationById(schoolId, userId, notificationId);
        if (!existing) {
            throw new NotFoundError("Notification not found");
        }
        return repository.markNotificationRead(schoolId, userId, notificationId);
    },

    async markAllRead({ schoolId, userId, payload = {} }) {
        const updatedCount = await repository.markAllNotificationsRead(schoolId, userId, payload.category ?? null);
        return { updatedCount, unreadCount: await repository.countUnread(schoolId, userId) };
    },

    async createAnnouncement({ schoolId, userId, payload }) {
        const cleanTitle = sanitizeAnnouncementText(payload.title);
        const cleanBody = sanitizeAnnouncementText(payload.body);
        if (!cleanTitle || !cleanBody) {
            throw new ValidationError("Announcement title and body cannot be empty after HTML sanitization");
        }
        if (payload.audienceScope === "SECTION" && !payload.sectionId) {
            throw new UnprocessableEntityError("sectionId is required when audienceScope is SECTION", "SECTION_ID_REQUIRED");
        }
        const year = payload.academicYearId
            ? { id: payload.academicYearId }
            : await repository.findActiveAcademicYear(schoolId);
        if (!year) {
            throw new NotFoundError("Active academic year not found");
        }
        if (payload.sectionId) {
            const sec = await repository.findSectionInSchool(schoolId, payload.sectionId);
            if (!sec) {
                throw new NotFoundError("Section not found");
            }
        }

        const announcementId = await repository.insertAnnouncement({
            publicId: crypto.randomUUID(),
            schoolId,
            academicYearId: year.id,
            createdBy: userId,
            title: cleanTitle,
            body: cleanBody,
            priority: payload.priority,
            audienceScope: payload.audienceScope,
            sectionId: payload.sectionId ?? null,
            requiresAcknowledgment: payload.requiresAcknowledgment,
            expiresAt: payload.expiresAt ? toMysqlDatetime3(payload.expiresAt) : null
        });

        const recipients = await repository.listUsersForAnnouncementScope({
            schoolId,
            audienceScope: payload.audienceScope,
            sectionId: payload.sectionId ?? null
        });
        await this.createAndDispatchNotification({
            schoolId,
            recipientUserIds: recipients.filter((id) => id !== String(userId)),
            category: "COMMUNICATION",
            eventType: "ANNOUNCEMENT_PUBLISHED",
            title: cleanTitle,
            body: cleanBody.slice(0, 240),
            sourceType: "ANNOUNCEMENT",
            sourceId: announcementId,
            actionPath: payload.audienceScope === "TEACHERS" ? `/teacher/announcements/${announcementId}` : null,
            sourceEventId: `announcement_${announcementId}`
        });

        return { id: announcementId };
    },

    async listAnnouncements({ schoolId, teacherId, query }) {
        const offset = (query.page - 1) * query.limit;
        const { rows, total } = await repository.listTeacherAnnouncements({
            schoolId,
            teacherId,
            filters: query,
            offset,
            limit: query.limit
        });
        return { items: rows, pagination: buildPaginationMeta(query.page, query.limit, total) };
    },

    async getAnnouncementDetails({ schoolId, teacherId, announcementId }) {
        const ann = await repository.findTeacherAnnouncementById({ schoolId, teacherId, announcementId });
        if (!ann) {
            throw new NotFoundError("Announcement not found");
        }
        return ann;
    },

    async acknowledgeAnnouncement({ schoolId, teacherId, announcementId }) {
        const ann = await repository.findTeacherAnnouncementById({ schoolId, teacherId, announcementId });
        if (!ann) {
            throw new NotFoundError("Announcement not found");
        }
        await repository.acknowledgeAnnouncement({ schoolId, userId: teacherId, announcementId });
        return repository.findTeacherAnnouncementById({ schoolId, teacherId, announcementId });
    },

    async listStudentAnnouncements({ schoolId, studentId, query }) {
        const offset = (query.page - 1) * query.limit;
        const { rows, total } = await repository.listStudentAnnouncements({
            schoolId,
            studentId,
            filters: query,
            offset,
            limit: query.limit
        });
        return { items: rows, pagination: buildPaginationMeta(query.page, query.limit, total) };
    },

    async getStudentAnnouncementDetails({ schoolId, studentId, announcementId }) {
        const ann = await repository.findStudentAnnouncementById({ schoolId, studentId, announcementId });
        if (!ann) {
            throw new NotFoundError("Announcement not found");
        }
        return ann;
    },

    async acknowledgeStudentAnnouncement({ schoolId, studentId, announcementId }) {
        const ann = await repository.findStudentAnnouncementById({ schoolId, studentId, announcementId });
        if (!ann) {
            throw new NotFoundError("Announcement not found");
        }
        await repository.acknowledgeAnnouncement({ schoolId, userId: studentId, announcementId });
        return repository.findStudentAnnouncementById({ schoolId, studentId, announcementId });
    },

    async getNotificationPreferences({ schoolId, userId }) {
        return repository.getPreferences(schoolId, userId);
    },

    async updateNotificationPreferences({ schoolId, userId, payload }) {
        if (payload.categories?.SYSTEM === false) {
            throw new UnprocessableEntityError(
                "Mandatory SYSTEM security and critical notifications cannot be disabled",
                "MANDATORY_NOTIFICATION_CATEGORY"
            );
        }
        if (payload.channels?.IN_APP === false) {
            throw new UnprocessableEntityError(
                "Primary IN_APP channel cannot be completely disabled",
                "MANDATORY_NOTIFICATION_CHANNEL"
            );
        }
        const current = await repository.getPreferences(schoolId, userId);
        const merged = {
            channels: { ...current.channels, ...(payload.channels ?? {}) },
            categories: { ...current.categories, ...(payload.categories ?? {}), SYSTEM: true }
        };
        return repository.upsertPreferences(schoolId, userId, merged);
    },

    // Mod 01 Dashboard adapters (strictly read-only on GET!)
    async getUnreadCountForDashboard(schoolId, userId) {
        return { unreadCount: await repository.countUnread(schoolId, userId) };
    },

    async getRecentAlertsForDashboard(schoolId, userId, limit = 10, options = {}) {
        const pageSize = Math.max(1, Number(limit ?? 10));
        const page = Math.max(1, Number(options.page ?? 1));
        const offset = (page - 1) * pageSize;
        const status = options.unreadOnly ? "UNREAD" : "ALL";
        const { rows, total } = await repository.listNotifications({
            schoolId,
            userId,
            filters: { status, category: "ALL" },
            offset,
            limit: pageSize
        });
        const unreadCount = await repository.countUnread(schoolId, userId);
        return {
            items: rows.map((r) => ({ ...r, priority: r.priority ?? "INFO" })),
            total,
            unreadCount
        };
    },

    // Mod 08 Communication Overview helper
    async countUnacknowledgedAnnouncements(schoolId, teacherId) {
        return repository.countUnacknowledgedAnnouncements({ schoolId, teacherId });
    }
    };
};

export const notificationsService = createNotificationsService();
