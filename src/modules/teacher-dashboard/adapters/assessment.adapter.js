
/*
 * Assessment Adapter
 *
 * Responsibility:
 * Integrate Teacher Dashboard with Assessment Management.
 *
 * Current status:
 * Assessment module has not been implemented yet.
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
 * Retrieve pending grading statistics.
 *
 * Expected future data:
 * {
 *     pendingGrading: number
 * }
 */
export async function getGradingMetrics(
    schoolId,
    teacherId
) {
    return unavailableResult("getGradingMetrics");
}

/*
 * Retrieve student submissions awaiting grading.
 */
export async function getPendingGradingTasks(
    schoolId,
    teacherId,
    limit
) {
    return unavailableResult("getPendingGradingTasks");
}
