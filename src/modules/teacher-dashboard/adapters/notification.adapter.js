
/*
 * Notification Adapter
 *
 * Responsibility:
 * Integrate Teacher Dashboard with Notification Service.
 *
 * Current status:
 * Notification module has not been implemented yet.
 */

function unavailableResult(operation) {
    return {
        status: "UNAVAILABLE",
        data: null,
        reason: "UPSTREAM_MODULE_NOT_IMPLEMENTED",
        operation
    };
}

/*
 * Retrieve unread notification count.
 *
 * Note:
 * Notifications belong to a user, not directly
 * to a teacher entity.
 */
export async function getUnreadCount(
    schoolId,
    userId
) {
    return unavailableResult("getUnreadCount");
}

/*
 * Retrieve recent notifications.
 */
export async function getRecentAlerts(
    schoolId,
    userId,
    limit
) {
    return unavailableResult("getRecentAlerts");
}
