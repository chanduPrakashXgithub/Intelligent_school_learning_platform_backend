export const DEFAULT_TIMEZONE = "Asia/Kolkata";

export function isValidId(value) {
    return /^[1-9]\d*$/.test(String(value ?? ""));
}

export function isValidIsoDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return false;
    }

    const [year, month, day] = value.split("-").map(Number);
    const utcDate = new Date(Date.UTC(year, month - 1, day));

    return (
        utcDate.getUTCFullYear() === year &&
        utcDate.getUTCMonth() === month - 1 &&
        utcDate.getUTCDate() === day
    );
}

export function resolveSafeTimezone(timeZone, fallback = DEFAULT_TIMEZONE) {
    if (typeof timeZone !== "string" || !timeZone.trim()) {
        return fallback;
    }

    const candidate = timeZone.trim();

    try {
        new Intl.DateTimeFormat("en-CA", { timeZone: candidate }).format(new Date());
        return candidate;
    } catch {
        return fallback;
    }
}

export function getSchoolDate(timeZone = DEFAULT_TIMEZONE, now = new Date()) {
    const safeTz = resolveSafeTimezone(timeZone);
    return new Intl.DateTimeFormat("en-CA", {
        timeZone: safeTz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }).format(now);
}

export function addDaysIsoDate(isoDate, deltaDays) {
    if (!isValidIsoDate(isoDate)) {
        throw new RangeError(`Invalid ISO date: ${isoDate}`);
    }

    const [year, month, day] = isoDate.split("-").map(Number);
    const date = new Date(Date.UTC(year, month - 1, day + Number(deltaDays)));

    return date.toISOString().slice(0, 10);
}

/**
 * Returns ISO weekday 1 (Monday) through 7 (Sunday) for a calendar date.
 */
export function getIsoWeekday(isoDate) {
    if (!isValidIsoDate(isoDate)) {
        throw new RangeError(`Invalid ISO date: ${isoDate}`);
    }
    const [year, month, day] = isoDate.split("-").map(Number);
    const utcDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    return utcDay === 0 ? 7 : utcDay;
}

/**
 * Computes Monday..Sunday ISO date range containing the target date.
 */
export function getWeekRange(isoDate) {
    const weekday = getIsoWeekday(isoDate);
    const startDate = addDaysIsoDate(isoDate, -(weekday - 1));
    const endDate = addDaysIsoDate(startDate, 6);
    return { startDate, endDate };
}

/**
 * Computes first and last ISO calendar dates for YYYY-MM.
 */
export function getMonthRange(yearMonth) {
    if (typeof yearMonth !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(yearMonth)) {
        throw new RangeError(`Invalid month format: ${yearMonth}`);
    }
    const [year, month] = yearMonth.split("-").map(Number);
    const startDate = `${year}-${String(month).padStart(2, "0")}-01`;
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const endDate = `${year}-${String(month).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
    return { startDate, endDate, daysInMonth: lastDay };
}

export function enumerateDateRange(fromDate, toDate) {
    const dates = [];
    let cursor = fromDate;
    while (cursor <= toDate) {
        dates.push(cursor);
        cursor = addDaysIsoDate(cursor, 1);
    }
    return dates;
}

export function buildPaginationMeta(page, limit, total) {
    const safeLimit = Math.max(1, Number(limit) || 20);
    const safePage = Math.max(1, Number(page) || 1);
    const safeTotal = Math.max(0, Number(total) || 0);
    const totalPages = safeTotal === 0 ? 0 : Math.ceil(safeTotal / safeLimit);

    return {
        page: safePage,
        limit: safeLimit,
        total: safeTotal,
        totalPages,
        hasNextPage: safePage < totalPages,
        hasPreviousPage: safePage > 1 && totalPages > 0
    };
}

export function paginateItems(items, page = 1, limit = 20) {
    const total = items.length;
    const pagination = buildPaginationMeta(page, limit, total);
    const startIndex = (pagination.page - 1) * pagination.limit;
    const pagedItems = items.slice(startIndex, startIndex + pagination.limit);

    return {
        items: pagedItems,
        pagination
    };
}

export function escapeLikePattern(value) {
    return String(value ?? "").replace(/[\\%_]/g, (match) => `\\${match}`);
}

export function toMysqlDatetime3(dateInput = new Date()) {
    const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
    if (Number.isNaN(date.getTime())) {
        throw new RangeError("Invalid date value");
    }
    return date.toISOString().replace("T", " ").replace("Z", "");
}

export function normalizeUtcIso(value) {
    if (!value) {
        return null;
    }
    if (value instanceof Date) {
        return value.toISOString();
    }
    const raw = String(value).trim();
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,3})?$/.test(raw)) {
        return new Date(`${raw.replace(" ", "T")}Z`).toISOString();
    }
    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? raw : parsed.toISOString();
}

/**
 * Converts a wall-clock YYYY-MM-DD + HH:MM(:SS) in an IANA school timezone into an exact UTC ISO string (DST-safe).
 */
export function localDateTimeToUtcIso(isoDate, timeHms = "00:00:00", timeZone = DEFAULT_TIMEZONE) {
    if (!isValidIsoDate(isoDate)) {
        throw new RangeError(`Invalid ISO date: ${isoDate}`);
    }
    const safeTz = resolveSafeTimezone(timeZone);
    const [year, month, day] = isoDate.split("-").map(Number);
    const [hour = 0, minute = 0, second = 0] = String(timeHms).split(":").map(Number);

    const naiveUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
    const getOffsetMs = (utcMs) => {
        const parts = new Intl.DateTimeFormat("en-CA", {
            timeZone: safeTz,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hour12: false
        }).formatToParts(new Date(utcMs));
        const lookup = Object.fromEntries(parts.map((p) => [p.type, p.value]));
        const h = Number(lookup.hour === "24" ? "00" : lookup.hour);
        const asUtcMs = Date.UTC(
            Number(lookup.year),
            Number(lookup.month) - 1,
            Number(lookup.day),
            h,
            Number(lookup.minute),
            Number(lookup.second)
        );
        return asUtcMs - utcMs;
    };

    const offset1 = getOffsetMs(naiveUtcMs);
    let resolvedMs = naiveUtcMs - offset1;
    const offset2 = getOffsetMs(resolvedMs);
    if (offset2 !== offset1) {
        resolvedMs = naiveUtcMs - offset2;
    }

    return new Date(resolvedMs).toISOString();
}

