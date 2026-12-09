
/*
 * Timetable Adapter
 *
 * Responsibility:
 * Integrate Teacher Dashboard with the Timetable module.
 *
 * Current status:
 * Timetable module has not been implemented yet.
 *
 * Future responsibility:
 * Retrieve real timetable occurrences and metrics.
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
 * Retrieve the teacher's daily timetable.
 */
export async function getDailySchedule(
    schoolId,
    teacherId,
    date
) {
    return unavailableResult("getDailySchedule");
}

/*
 * Retrieve upcoming timetable occurrences.
 */
export async function getUpcomingSchedule(
    schoolId,
    teacherId,
    fromDate,
    days
) {
    return unavailableResult("getUpcomingSchedule");
}

/*
 * Retrieve today's timetable metrics.
 */
export async function getTodayMetrics(
    schoolId,
    teacherId,
    date
) {
    return unavailableResult("getTodayMetrics");
}
