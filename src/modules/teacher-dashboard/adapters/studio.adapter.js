
import { studioService } from "../../teaching-studio/studio.service.js";

function unavailableResult(operation, reason = "UPSTREAM_UNAVAILABLE") {
    return {
        status: "UNAVAILABLE",
        data: null,
        reason,
        operation
    };
}

export async function getLessonMetrics(schoolId, teacherId) {
    try {
        const data = await studioService.getLessonMetricsForDashboard(schoolId, teacherId);
        return { status: "SUCCESS", data, operation: "getLessonMetrics" };
    } catch {
        return unavailableResult("getLessonMetrics");
    }
}

export async function getRecentDrafts(schoolId, teacherId, limit = 100, _options = {}) {
    try {
        const safeLimit = Math.max(1, Math.min(200, Number(limit ?? 100) || 100));
        const rows = await studioService.getRecentDraftsForDashboard(schoolId, teacherId, safeLimit);
        const mapped = (rows || []).map((row) => ({
            id: String(row.id),
            publicId: row.publicId ?? String(row.id),
            title: row.title,
            dueAt: row.dueAt ?? null,
            updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
            priority: row.priority ?? "MEDIUM",
            status: row.status === "OPEN" || row.status === "IN_PROGRESS" || row.status === "OVERDUE" ? row.status : "OPEN",
            actionPath: row.actionPath ?? null
        }));
        return { status: "SUCCESS", data: mapped, operation: "getRecentDrafts" };
    } catch {
        return unavailableResult("getRecentDrafts");
    }
}
