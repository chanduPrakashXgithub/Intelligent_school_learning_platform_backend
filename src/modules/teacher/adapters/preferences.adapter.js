import { z } from "zod";

export const DASHBOARD_LAYOUT_MODES = Object.freeze([
    "STANDARD",
    "COMPACT"
]);

export const ALLOWED_DASHBOARD_WIDGETS = Object.freeze([
    "SUMMARY",
    "TODAY_CLASSES",
    "UPCOMING_CLASSES",
    "PENDING_WORK",
    "ALERTS",
    "QUICK_ACTIONS"
]);

export const DEFAULT_DASHBOARD_PREFERENCES = Object.freeze({
    layoutMode: "STANDARD",
    visibleWidgets: Object.freeze([...ALLOWED_DASHBOARD_WIDGETS]),
    defaultUpcomingDays: 7,
    compactMode: false
});

export const dashboardPreferencesSchema = z.object({
    layoutMode: z.enum(DASHBOARD_LAYOUT_MODES),
    visibleWidgets: z.array(z.enum(ALLOWED_DASHBOARD_WIDGETS)).min(1).max(10),
    defaultUpcomingDays: z.number().int().min(1).max(30),
    compactMode: z.boolean()
}).strict();

/**
 * Validate raw stored/incoming dashboard preference structure.
 * Falls back safely to system defaults if malformed or missing.
 */
export function validateDashboardPreferences(rawPreferences) {
    if (!rawPreferences || typeof rawPreferences !== "object") {
        return {
            valid: false,
            preferences: DEFAULT_DASHBOARD_PREFERENCES
        };
    }

    const parsed = dashboardPreferencesSchema.safeParse(rawPreferences);

    if (!parsed.success) {
        return {
            valid: false,
            preferences: DEFAULT_DASHBOARD_PREFERENCES
        };
    }

    return {
        valid: true,
        preferences: Object.freeze({
            ...parsed.data,
            visibleWidgets: Object.freeze([...parsed.data.visibleWidgets])
        })
    };
}

export async function resolveDashboardPreferences(
    schoolId,
    userId
) {
    try {
        const { teacherProfileRepository } = await import("../repositories/teacher-profile.repository.js");
        const row = await teacherProfileRepository.getSingleUserPreference(schoolId, userId, "dashboard.widgets");
        if (!row) {
            return {
                status: "SUCCESS",
                data: DEFAULT_DASHBOARD_PREFERENCES,
                source: "DEFAULT",
                operation: "resolveDashboardPreferences"
            };
        }
        const validated = validateDashboardPreferences(row.value);
        return {
            status: "SUCCESS",
            data: validated.preferences,
            source: validated.valid ? "USER_PREFERENCES" : "DEFAULT",
            operation: "resolveDashboardPreferences"
        };
    } catch {
        return {
            status: "DEFERRED",
            data: DEFAULT_DASHBOARD_PREFERENCES,
            reason: "PREFERENCES_UNAVAILABLE",
            operation: "resolveDashboardPreferences"
        };
    }
}
