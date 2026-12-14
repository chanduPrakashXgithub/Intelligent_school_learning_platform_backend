export const DEFAULT_TIMEZONE = "Asia/Kolkata";

const PRIORITY_WEIGHT = Object.freeze({
    HIGH: 0,
    MEDIUM: 1,
    LOW: 2
});

const ALLOWED_TASK_PRIORITIES = new Set(["HIGH", "MEDIUM", "LOW"]);
const ALLOWED_TASK_STATUSES = new Set(["OPEN", "IN_PROGRESS", "OVERDUE"]);

const INTERNAL_ACTION_PATH_PATTERN = /^\/teacher\/[a-z0-9/_-]+$/i;

export const isSafeInternalActionPath = (value) => {
    return typeof value === "string" && INTERNAL_ACTION_PATH_PATTERN.test(value);
};

export const resolveSafeTimezone = (candidateTimezone) => {
    if (typeof candidateTimezone !== "string" || !candidateTimezone.trim()) {
        return DEFAULT_TIMEZONE;
    }

    const trimmed = candidateTimezone.trim();

    try {
        new Intl.DateTimeFormat("en-CA", { timeZone: trimmed });
        return trimmed;
    } catch {
        console.warn({
            message: "Invalid school timezone configured; falling back to default",
            configuredTimezone: trimmed,
            fallbackTimezone: DEFAULT_TIMEZONE
        });
        return DEFAULT_TIMEZONE;
    }
};

export const getSchoolDate = (timeZone, date = new Date()) => {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: resolveSafeTimezone(timeZone),
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }).formatToParts(date);

    const values = Object.fromEntries(
        parts.map(({ type, value }) => [type, value])
    );

    return `${values.year}-${values.month}-${values.day}`;
};

/**
 * Calendar-safe YYYY-MM-DD day arithmetic in UTC without local-timezone drift.
 */
export const addDaysIsoDate = (isoDate, offsetDays) => {
    const [year, month, day] = String(isoDate).split("-").map(Number);
    const shifted = new Date(Date.UTC(year, month - 1, day + offsetDays));

    const y = shifted.getUTCFullYear();
    const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
    const d = String(shifted.getUTCDate()).padStart(2, "0");

    return `${y}-${m}-${d}`;
};

export const buildPaginationMeta = (total, page, limit) => {
    const totalPages = total === 0 ? 0 : Math.ceil(total / limit);

    return {
        page,
        limit,
        total,
        totalPages,
        hasNextPage: totalPages > 0 && page < totalPages,
        hasPreviousPage: totalPages > 0 && page > 1
    };
};

export const paginateItems = (items, page = 1, limit = 20) => {
    const total = items.length;
    const offset = (page - 1) * limit;

    return {
        items: items.slice(offset, offset + limit),
        pagination: buildPaginationMeta(total, page, limit)
    };
};

export const normalizeScheduleItems = (items, schoolTimezone) => {
    return items
        .filter((item) => {
            if (!item || typeof item !== "object") {
                return false;
            }
            if (item.isActive === false || item.is_active === 0) {
                return false;
            }
            const status = String(item.scheduleStatus ?? "SCHEDULED").toUpperCase();
            return status !== "CANCELLED";
        })
        .map((item) => ({
            scheduleId: String(item.scheduleId ?? item.id ?? ""),
            subject: item.subject ?? item.subjectName ?? null,
            class: item.class ?? item.className ?? null,
            section: item.section ?? item.sectionName ?? null,
            room: item.room ?? item.roomName ?? null,
            startsAt: item.startsAt ?? null,
            endsAt: item.endsAt ?? null,
            timezone: item.timezone ?? schoolTimezone,
            scheduleStatus: String(item.scheduleStatus ?? "SCHEDULED").toUpperCase(),
            sessionStatus: item.sessionStatus ?? null,
            lessonId: item.lessonId != null ? String(item.lessonId) : null,
            lessonStatus: item.lessonStatus ?? null
        }))
        .filter((item) => item.scheduleId !== "")
        .sort((a, b) => {
            const startA = a.startsAt ? Date.parse(a.startsAt) : Number.MAX_SAFE_INTEGER;
            const startB = b.startsAt ? Date.parse(b.startsAt) : Number.MAX_SAFE_INTEGER;

            if (startA !== startB) {
                return startA - startB;
            }
            return a.scheduleId.localeCompare(b.scheduleId);
        });
};

const normalizePriority = (value, fallback = "MEDIUM") => {
    const upper = String(value ?? "").toUpperCase();
    return ALLOWED_TASK_PRIORITIES.has(upper) ? upper : fallback;
};

const normalizeStatus = (value, fallback = "OPEN") => {
    const upper = String(value ?? "").toUpperCase();
    return ALLOWED_TASK_STATUSES.has(upper) ? upper : fallback;
};

export const normalizeDraftTasks = (drafts) => {
    return drafts
        .filter((draft) => draft && (draft.id != null || draft.publicId != null) && draft.title)
        .map((draft) => {
            const id = String(draft.publicId ?? draft.id);
            const fallbackPath = `/teacher/studio/lessons/${encodeURIComponent(String(draft.id ?? id))}`;
            const rawPath = draft.actionPath ?? fallbackPath;
            const actionPath = isSafeInternalActionPath(rawPath)
                ? rawPath
                : "/teacher/studio/create";

            return {
                publicId: id,
                title: String(draft.title),
                category: "LESSON_PREPARATION",
                sourceModule: "TEACHING_STUDIO",
                dueAt: draft.dueAt ?? null,
                priority: normalizePriority(draft.priority, "MEDIUM"),
                status: normalizeStatus(draft.status, "OPEN"),
                actionPath
            };
        });
};

export const normalizeGradingTasks = (gradingTasks) => {
    return gradingTasks
        .filter((task) => task && (task.publicId != null || task.id != null) && task.title)
        .map((task) => {
            const id = String(task.publicId ?? task.id);
            const fallbackPath = "/teacher/assessments/grading";
            const actionPath = isSafeInternalActionPath(task.actionPath)
                ? task.actionPath
                : fallbackPath;

            return {
                publicId: id,
                title: String(task.title),
                category: "ASSESSMENT_GRADING",
                sourceModule: "ASSESSMENT",
                dueAt: task.dueAt ?? null,
                priority: normalizePriority(task.priority, "HIGH"),
                status: normalizeStatus(task.status, "OPEN"),
                actionPath
            };
        });
};

export const deduplicateAndSortTasks = (tasks) => {
    const seen = new Set();
    const deduped = [];

    for (const task of tasks) {
        const key = `${task.sourceModule}:${task.publicId}`;
        if (!seen.has(key)) {
            seen.add(key);
            deduped.push(task);
        }
    }

    return deduped.sort((a, b) => {
        const weightDiff = PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority];
        if (weightDiff !== 0) {
            return weightDiff;
        }

        const dueA = a.dueAt ? Date.parse(a.dueAt) : Number.MAX_SAFE_INTEGER;
        const dueB = b.dueAt ? Date.parse(b.dueAt) : Number.MAX_SAFE_INTEGER;
        if (dueA !== dueB) {
            return dueA - dueB;
        }

        return a.publicId.localeCompare(b.publicId);
    });
};

export const normalizeAlertItems = (alerts) => {
    return alerts
        .filter((item) => item && item.id != null && item.title)
        .map((item) => ({
            id: String(item.id),
            title: String(item.title),
            category: String(item.category ?? "GENERAL"),
            priority: String(item.priority ?? "INFO"),
            isRead: item.isRead === true || item.isRead === 1,
            createdAt: item.createdAt ?? null,
            actionPath: isSafeInternalActionPath(item.actionPath) ? item.actionPath : null
        }));
};

export const buildQuickActions = (hasAssignedSections) => [
    {
        key: "PREPARE_LESSON",
        label: "Prepare Lesson",
        actionPath: "/teacher/studio/create",
        enabled: true
    },
    {
        key: "START_LIVE_CLASS",
        label: "Start Live Class",
        actionPath: "/teacher/classroom/start",
        enabled: Boolean(hasAssignedSections)
    },
    {
        key: "REVIEW_GRADING",
        label: "Review Grading",
        actionPath: "/teacher/assessments/grading",
        enabled: Boolean(hasAssignedSections)
    },
    {
        key: "VIEW_TIMETABLE",
        label: "View Timetable",
        actionPath: "/teacher/timetable",
        enabled: true
    }
];
