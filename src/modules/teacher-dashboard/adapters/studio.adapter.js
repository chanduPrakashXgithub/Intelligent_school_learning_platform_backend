
/*
 * Teaching Studio Adapter
 *
 * Responsibility:
 * Integrate Teacher Dashboard with Teaching Studio.
 *
 * Current status:
 * Teaching Studio module has not been implemented yet.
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
 * Retrieve lesson statistics.
 *
 * Expected future data:
 * {
 *     draftLessons: number,
 *     publishedLessons: number
 * }
 */
export async function getLessonMetrics(
    schoolId,
    teacherId
) {
    return unavailableResult("getLessonMetrics");
}

/*
 * Retrieve recently updated draft lessons.
 */
export async function getRecentDrafts(
    schoolId,
    teacherId,
    limit
) {
    return unavailableResult("getRecentDrafts");
}
