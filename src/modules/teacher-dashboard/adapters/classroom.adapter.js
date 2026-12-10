import { liveClassroomService } from "../../live-classroom/classroom.service.js";

function unavailableResult(operation, reason = "UPSTREAM_UNAVAILABLE") {
    return {
        status: "UNAVAILABLE",
        data: null,
        reason,
        operation
    };
}

export async function getTodaySessionMetrics(schoolId, teacherId, date) {
    try {
        const data = await liveClassroomService.getTodaySessionMetricsForDashboard(schoolId, teacherId, date);
        return { status: "SUCCESS", data, operation: "getTodaySessionMetrics" };
    } catch {
        return unavailableResult("getTodaySessionMetrics");
    }
}
