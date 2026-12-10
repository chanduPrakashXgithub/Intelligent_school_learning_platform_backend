
import { teacherTimetableService } from "../../teacher-timetable/timetable.service.js";

function unavailableResult(operation, reason = "UPSTREAM_UNAVAILABLE") {
    return {
        status: "UNAVAILABLE",
        data: null,
        reason,
        operation
    };
}

export async function getDailySchedule(schoolId, teacherId, date) {
    try {
        const items = await teacherTimetableService.getDailyScheduleForDashboard(schoolId, teacherId, date);
        return {
            status: "SUCCESS",
            data: items,
            operation: "getDailySchedule"
        };
    } catch {
        return unavailableResult("getDailySchedule");
    }
}

export async function getUpcomingSchedule(schoolId, teacherId, fromDate, days, _options = {}) {
    try {
        const items = await teacherTimetableService.getUpcomingScheduleForDashboard(schoolId, teacherId, fromDate, days);
        return {
            status: "SUCCESS",
            data: items,
            operation: "getUpcomingSchedule"
        };
    } catch {
        return unavailableResult("getUpcomingSchedule");
    }
}

export async function getTodayMetrics(schoolId, teacherId, date) {
    try {
        const metrics = await teacherTimetableService.getTodayMetricsForDashboard(schoolId, teacherId, date);
        return {
            status: "SUCCESS",
            data: metrics,
            operation: "getTodayMetrics"
        };
    } catch {
        return unavailableResult("getTodayMetrics");
    }
}
