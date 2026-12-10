
import { notificationsService } from "../../notifications/notifications.service.js";

function unavailableResult(operation, reason = "UPSTREAM_UNAVAILABLE") {
    return {
        status: "UNAVAILABLE",
        data: null,
        reason,
        operation
    };
}

export async function getUnreadCount(schoolId, userId) {
    try {
        const res = await notificationsService.getUnreadCountForDashboard(schoolId, userId);
        return {
            status: "SUCCESS",
            data: Number(res?.unreadCount ?? 0),
            operation: "getUnreadCount"
        };
    } catch {
        return unavailableResult("getUnreadCount");
    }
}

export async function getRecentAlerts(schoolId, userId, limit = 20, options = {}) {
    try {
        const safeLimit = Math.max(1, Math.min(100, Number(limit ?? 20) || 20));
        const res = await notificationsService.getRecentAlertsForDashboard(schoolId, userId, safeLimit, options);
        return {
            status: "SUCCESS",
            data: {
                items: res?.items ?? [],
                total: Number(res?.total ?? 0)
            },
            operation: "getRecentAlerts"
        };
    } catch {
        return unavailableResult("getRecentAlerts");
    }
}
