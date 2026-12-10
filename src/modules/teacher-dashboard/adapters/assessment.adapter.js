
import { assessmentsService } from "../../assessments/assessments.service.js";

function unavailableResult(operation, reason = "UPSTREAM_UNAVAILABLE") {
    return {
        status: "UNAVAILABLE",
        data: null,
        reason,
        operation
    };
}

export async function getGradingMetrics(schoolId, teacherId) {
    try {
        const data = await assessmentsService.getGradingMetricsForDashboard(schoolId, teacherId);
        return { status: "SUCCESS", data, operation: "getGradingMetrics" };
    } catch {
        return unavailableResult("getGradingMetrics");
    }
}

export async function getPendingGradingTasks(schoolId, teacherId, limit = 100, _options = {}) {
    try {
        const safeLimit = Math.max(1, Math.min(200, Number(limit ?? 100) || 100));
        const rows = await assessmentsService.getPendingGradingTasksForDashboard(schoolId, teacherId, safeLimit);
        const mapped = (rows || []).map((row) => ({
            id: String(row.assignmentId),
            publicId: `grading-assignment-${row.assignmentId}`,
            title: `${row.assessmentTitle} (${row.className} - ${row.sectionName}) - ${row.pendingCount} pending`,
            dueAt: row.dueDate ? new Date(row.dueDate).toISOString() : (row.oldestSubmittedAt ? new Date(row.oldestSubmittedAt).toISOString() : null),
            priority: "HIGH",
            status: "OPEN",
            actionPath: `/teacher/assessments/assignments/${row.assignmentId}/submissions`
        }));
        return { status: "SUCCESS", data: mapped, operation: "getPendingGradingTasks" };
    } catch {
        return unavailableResult("getPendingGradingTasks");
    }
}
