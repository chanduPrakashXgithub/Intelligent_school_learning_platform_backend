import { studentContextService } from "./student-context.service.js";
import { studentTimetableRepository } from "../repositories/student-timetable.repository.js";
import {
    addDaysIsoDate,
    enumerateDateRange,
    getIsoWeekday,
    getMonthRange,
    getSchoolDate,
    getWeekRange,
    isValidIsoDate,
    localDateTimeToUtcIso,
    resolveSafeTimezone
} from "../../../core/utils/date-timezone.js";
import { ForbiddenError } from "../../../core/errors/forbidden.error.js";
import { NotFoundError } from "../../../core/errors/not-found.error.js";

function parseOccurrenceParam(occurrenceId, fallbackDate) {
    const raw = String(occurrenceId);
    const isoMatch = raw.match(/^([1-9]\d*)[-_](\d{4}-\d{2}-\d{2})$/);
    if (isoMatch) {
        return { entryId: isoMatch[1], date: isoMatch[2] };
    }
    const compactMatch = raw.match(/^([1-9]\d*)[-_](\d{4})(\d{2})(\d{2})$/);
    if (compactMatch) {
        return {
            entryId: compactMatch[1],
            date: `${compactMatch[2]}-${compactMatch[3]}-${compactMatch[4]}`
        };
    }
    return { entryId: raw, date: fallbackDate };
}

function eventAppliesToStudentSlot(event, entry) {
    if (event.scope === "SCHOOL_WIDE") return true;
    if (event.scope === "CLASS" && String(event.classId) === String(entry.classId)) return true;
    if (event.scope === "SECTION" && String(event.sectionId) === String(entry.sectionId)) return true;
    return false;
}

function resolveYearMonth(query, schoolToday) {
    if (query.month && /^\d{4}-(0[1-9]|1[0-2])$/.test(query.month)) {
        return query.month;
    }
    if (query.year && query.month) {
        return `${query.year}-${String(query.month).padStart(2, "0")}`;
    }
    if (query.month) {
        const y = query.date ? query.date.slice(0, 4) : schoolToday.slice(0, 4);
        return `${y}-${String(query.month).padStart(2, "0")}`;
    }
    const baseDate = query.date || schoolToday;
    return baseDate.slice(0, 7);
}

export const createStudentTimetableService = ({
    contextService = studentContextService,
    repository = studentTimetableRepository
} = {}) => {
    function buildStudentOccurrences({
        dates,
        entries,
        exceptions,
        calendarEvents,
        schoolTimezone,
        lessonOverlays = [],
        sessionOverlays = []
    }) {
        const exceptionMap = new Map();
        for (const ex of exceptions) {
            exceptionMap.set(`${ex.timetableEntryId}_${ex.exceptionDate}`, ex);
        }

        const occurrences = [];
        for (const date of dates) {
            const dow = getIsoWeekday(date);
            const activeDateEvents = calendarEvents.filter(
                (ev) => ev.startDate <= date && ev.endDate >= date
            );

            for (const entry of entries) {
                if (Number(entry.dayOfWeek) !== dow) continue;
                if (entry.effectiveFrom && date < entry.effectiveFrom) continue;
                if (entry.effectiveTo && date > entry.effectiveTo) continue;

                const ex = exceptionMap.get(`${entry.entryId}_${date}`) ?? null;
                let scheduleStatus = "SCHEDULED";
                let effectiveStartTime = entry.startTime;
                let effectiveEndTime = entry.endTime;
                let effectiveRoomName = entry.roomName;
                let effectiveTeacherName = entry.teacherName;
                let isSubstituted = false;

                const blockingHoliday = activeDateEvents.find(
                    (ev) => (ev.eventType === "HOLIDAY" || ev.eventType === "CLOSURE") && eventAppliesToStudentSlot(ev, entry)
                );

                if (ex?.exceptionType === "CANCELLED") {
                    scheduleStatus = "CANCELLED";
                } else if (ex?.exceptionType === "SUBSTITUTED") {
                    scheduleStatus = "SUBSTITUTED";
                    isSubstituted = true;
                    effectiveTeacherName = ex.substituteTeacherName ?? entry.teacherName;
                } else if (ex?.exceptionType === "RESCHEDULED") {
                    scheduleStatus = "RESCHEDULED";
                    effectiveStartTime = ex.revisedStartTime || entry.startTime;
                    effectiveEndTime = ex.revisedEndTime || entry.endTime;
                    effectiveRoomName = ex.revisedRoomName ?? entry.roomName;
                } else if (ex?.exceptionType === "ROOM_CHANGED") {
                    scheduleStatus = "ROOM_CHANGED";
                    effectiveRoomName = ex.revisedRoomName ?? entry.roomName;
                }

                if (blockingHoliday && scheduleStatus !== "CANCELLED") {
                    scheduleStatus = "HOLIDAY_CLOSURE";
                }

                const startsAt = localDateTimeToUtcIso(date, effectiveStartTime, schoolTimezone);
                const endsAt = localDateTimeToUtcIso(date, effectiveEndTime, schoolTimezone);
                const occStartMs = new Date(startsAt).getTime();
                const occEndMs = new Date(endsAt).getTime();
                const occurrenceId = `${entry.entryId}_${date}`;

                const sameScopeLessons = lessonOverlays.filter(
                    (ls) => String(ls.subjectId) === String(entry.subjectId) && ls.date === date
                );
                const matchedLesson = sameScopeLessons.find((ls) => {
                    if (!ls.startsAt || !ls.endsAt) return false;
                    return new Date(ls.startsAt).getTime() < occEndMs && new Date(ls.endsAt).getTime() > occStartMs;
                }) ?? (sameScopeLessons.length === 1 ? sameScopeLessons[0] : null);

                const matchedSession = sessionOverlays.find(
                    (sess) =>
                        sess.timetableOccurrenceId &&
                        (String(sess.timetableOccurrenceId) === occurrenceId || String(sess.timetableOccurrenceId) === String(entry.entryId))
                ) ?? sessionOverlays.find(
                    (sess) =>
                        !sess.timetableOccurrenceId &&
                        String(sess.subjectId) === String(entry.subjectId) &&
                        sess.date === date
                ) ?? null;

                occurrences.push({
                    occurrenceId,
                    scheduleId: String(entry.entryId),
                    date,
                    dayOfWeek: dow,
                    periodNumber: Number(entry.periodNumber),
                    startTime: effectiveStartTime.slice(0, 5),
                    endTime: effectiveEndTime.slice(0, 5),
                    startsAt,
                    endsAt,
                    timezone: schoolTimezone,
                    classId: String(entry.classId),
                    className: entry.className,
                    sectionId: String(entry.sectionId),
                    sectionName: entry.sectionName,
                    subjectId: String(entry.subjectId),
                    subjectName: entry.subjectName,
                    subjectCode: entry.subjectCode,
                    teacherName: effectiveTeacherName,
                    room: effectiveRoomName ?? null,
                    scheduleStatus,
                    isActive: scheduleStatus !== "CANCELLED" && scheduleStatus !== "HOLIDAY_CLOSURE",
                    isSubstituted,
                    exception: ex ? {
                        exceptionId: String(ex.exceptionId),
                        type: ex.exceptionType,
                        reason: ex.reason ?? null
                    } : null,
                    lessonId: matchedLesson ? String(matchedLesson.lessonId) : null,
                    lessonVersionId: matchedLesson ? String(matchedLesson.lessonVersionId) : null,
                    lessonTitle: matchedLesson?.lessonTitle ?? null,
                    lessonStatus: matchedLesson?.status ?? null,
                    liveSessionId: matchedSession ? String(matchedSession.sessionId) : null,
                    sessionStatus: matchedSession?.sessionStatus ?? null
                });
            }
        }

        occurrences.sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.periodNumber - b.periodNumber);
        return occurrences;
    }

    async function resolveStudentWindow({ schoolId, studentId, fromDate, toDate, subjectId = null }) {
        const ctx = await contextService.getStudentContext({ schoolId, studentId });
        const tz = resolveSafeTimezone(ctx.school.timezone);
        if (!ctx.activeEnrollment) {
            return {
                accessStatus: ctx.accessStatus,
                section: null,
                timezone: tz,
                occurrences: [],
                calendarEvents: [],
                overlayStatus: { lessons: "AVAILABLE", liveSessions: "AVAILABLE" }
            };
        }

        const { sectionId, sectionName, classId, className, academicYearId, academicYearName } = ctx.activeEnrollment;
        const dates = enumerateDateRange(fromDate, toDate);

        const entries = await repository.getSectionEntriesForWindow({
            schoolId,
            sectionId,
            academicYearId,
            fromDate,
            toDate,
            subjectId
        });

        const entryIds = entries.map((e) => e.entryId);
        const fromUtcIso = localDateTimeToUtcIso(fromDate, "00:00:00", tz);
        const toUtcIso = new Date(Date.parse(localDateTimeToUtcIso(toDate, "23:59:59", tz)) + 999).toISOString();

        const [exceptions, calendarEvents, lessonOverlayResult, sessionOverlayResult] = await Promise.all([
            repository.getExceptionsForEntries({ schoolId, entryIds, fromDate, toDate }),
            repository.getCalendarEventsForStudent({ schoolId, classId, sectionId, academicYearId, fromDate, toDate }),
            repository.getSectionLessonOverlays({ schoolId, sectionId, academicYearId, fromUtcIso, toUtcIso })
                .then((rows) => ({
                    status: "AVAILABLE",
                    items: rows.map((r) => ({
                        ...r,
                        startsAt: new Date(r.startsAt).toISOString(),
                        endsAt: new Date(r.endsAt).toISOString(),
                        date: getSchoolDate(tz, new Date(r.startsAt))
                    }))
                }))
                .catch(() => ({ status: "UNAVAILABLE", items: [] })),
            repository.getSectionSessionOverlays({ schoolId, sectionId, academicYearId, fromUtcIso, toUtcIso })
                .then((rows) => ({
                    status: "AVAILABLE",
                    items: rows.map((r) => ({
                        ...r,
                        date: getSchoolDate(tz, new Date(r.refTime))
                    }))
                }))
                .catch(() => ({ status: "UNAVAILABLE", items: [] }))
        ]);

        const occurrences = buildStudentOccurrences({
            dates,
            entries,
            exceptions,
            calendarEvents,
            schoolTimezone: tz,
            lessonOverlays: lessonOverlayResult.items,
            sessionOverlays: sessionOverlayResult.items
        });

        return {
            accessStatus: ctx.accessStatus,
            section: { sectionId, sectionName, classId, className, academicYearId, academicYearName },
            timezone: tz,
            occurrences,
            calendarEvents: calendarEvents.map((ev) => ({
                eventId: String(ev.eventId),
                title: ev.title,
                description: ev.description ?? null,
                eventType: ev.eventType,
                startDate: ev.startDate,
                endDate: ev.endDate,
                scope: ev.scope,
                classId: ev.classId ? String(ev.classId) : null,
                sectionId: ev.sectionId ? String(ev.sectionId) : null
            })),
            overlayStatus: {
                lessons: lessonOverlayResult.status,
                liveSessions: sessionOverlayResult.status
            }
        };
    }

    return {
        async getDayTimetable({ schoolId, studentId, query = {} }) {
            const ctx = await contextService.getStudentContext({ schoolId, studentId });
            const tz = resolveSafeTimezone(ctx.school.timezone);
            const targetDate = query.date || getSchoolDate(tz);
            const data = await resolveStudentWindow({
                schoolId,
                studentId,
                fromDate: targetDate,
                toDate: targetDate,
                subjectId: query.subjectId ?? null
            });
            return {
                date: targetDate,
                timezone: data.timezone,
                accessStatus: data.accessStatus,
                section: data.section,
                occurrences: data.occurrences,
                calendarEvents: data.calendarEvents,
                overlayStatus: data.overlayStatus
            };
        },

        async getWeekTimetable({ schoolId, studentId, query = {} }) {
            const ctx = await contextService.getStudentContext({ schoolId, studentId });
            const tz = resolveSafeTimezone(ctx.school.timezone);
            const anchor = query.fromDate || query.date || getSchoolDate(tz);
            let fromDate;
            let toDate;
            if (query.fromDate) {
                fromDate = query.fromDate;
                toDate = addDaysIsoDate(fromDate, (query.days ?? 7) - 1);
            } else {
                const range = getWeekRange(anchor);
                fromDate = range.startDate;
                toDate = query.days ? addDaysIsoDate(fromDate, query.days - 1) : range.endDate;
            }

            const data = await resolveStudentWindow({
                schoolId,
                studentId,
                fromDate,
                toDate,
                subjectId: query.subjectId ?? null
            });

            const days = enumerateDateRange(fromDate, toDate).map((date) => ({
                date,
                dayOfWeek: getIsoWeekday(date),
                occurrences: data.occurrences.filter((o) => o.date === date),
                calendarEvents: data.calendarEvents.filter((ev) => ev.startDate <= date && ev.endDate >= date)
            }));

            return {
                fromDate,
                toDate,
                timezone: data.timezone,
                accessStatus: data.accessStatus,
                section: data.section,
                days,
                calendarEvents: data.calendarEvents,
                overlayStatus: data.overlayStatus
            };
        },

        async getMonthTimetable({ schoolId, studentId, query = {} }) {
            const ctx = await contextService.getStudentContext({ schoolId, studentId });
            const tz = resolveSafeTimezone(ctx.school.timezone);
            const schoolToday = getSchoolDate(tz);
            const month = resolveYearMonth(query, schoolToday);
            const { startDate, endDate } = getMonthRange(month);

            const data = await resolveStudentWindow({
                schoolId,
                studentId,
                fromDate: startDate,
                toDate: endDate,
                subjectId: query.subjectId ?? null
            });

            const days = enumerateDateRange(startDate, endDate).map((date) => {
                const dayOccurrences = data.occurrences.filter((o) => o.date === date);
                const dayEvents = data.calendarEvents.filter((ev) => ev.startDate <= date && ev.endDate >= date);
                return {
                    date,
                    classesCount: dayOccurrences.filter((o) => o.isActive).length,
                    cancelledCount: dayOccurrences.filter((o) => o.scheduleStatus === "CANCELLED").length,
                    eventsCount: dayEvents.length
                };
            });

            return {
                month,
                fromDate: startDate,
                toDate: endDate,
                timezone: data.timezone,
                accessStatus: data.accessStatus,
                section: data.section,
                days,
                calendarEvents: data.calendarEvents,
                overlayStatus: data.overlayStatus
            };
        },

        async getOccurrenceDetails({ schoolId, studentId, occurrenceId, date = null }) {
            const ctx = await contextService.getStudentContext({ schoolId, studentId });
            const tz = resolveSafeTimezone(ctx.school.timezone);
            const parsed = parseOccurrenceParam(occurrenceId, date || getSchoolDate(tz));
            if (!isValidIsoDate(parsed.date)) {
                throw new NotFoundError("Timetable occurrence not found");
            }

            const entry = await repository.getEntryByIdInSchool(schoolId, parsed.entryId);
            if (!entry || Number(entry.isActive) !== 1) {
                throw new NotFoundError("Timetable occurrence not found");
            }

            if (
                !ctx.activeEnrollment ||
                String(entry.sectionId) !== String(ctx.activeEnrollment.sectionId) ||
                String(entry.academicYearId) !== String(ctx.activeEnrollment.academicYearId)
            ) {
                throw new ForbiddenError("You do not have access to this timetable occurrence", "FORBIDDEN");
            }

            const data = await resolveStudentWindow({
                schoolId,
                studentId,
                fromDate: parsed.date,
                toDate: parsed.date
            });
            const match = data.occurrences.find((o) => String(o.scheduleId) === String(parsed.entryId));
            if (!match) {
                throw new NotFoundError("Timetable occurrence does not occur on this date");
            }
            return {
                ...match,
                calendarEvents: data.calendarEvents,
                overlayStatus: data.overlayStatus
            };
        },

        async getCalendarEventDetails({ schoolId, studentId, eventId }) {
            const ctx = await contextService.getStudentContext({ schoolId, studentId });
            const ev = await repository.getCalendarEventByIdInSchool(schoolId, eventId);
            if (!ev || Number(ev.isPublished) !== 1) {
                throw new NotFoundError("Calendar event not found");
            }
            if (!ctx.activeEnrollment) {
                throw new ForbiddenError("Active enrollment is required to access school calendar events", "ENROLLMENT_REQUIRED");
            }

            const { classId, sectionId, academicYearId } = ctx.activeEnrollment;
            const sameYear = String(ev.academicYearId) === String(academicYearId);
            const allowed = sameYear && (
                ev.scope === "SCHOOL_WIDE" ||
                (ev.scope === "CLASS" && String(ev.classId) === String(classId)) ||
                (ev.scope === "SECTION" && String(ev.sectionId) === String(sectionId))
            );
            if (!allowed) {
                throw new ForbiddenError("You do not have access to this calendar event", "FORBIDDEN");
            }

            return {
                eventId: String(ev.eventId),
                academicYearId: String(ev.academicYearId),
                title: ev.title,
                description: ev.description ?? null,
                eventType: ev.eventType,
                startDate: ev.startDate,
                endDate: ev.endDate,
                scope: ev.scope,
                classId: ev.classId ? String(ev.classId) : null,
                sectionId: ev.sectionId ? String(ev.sectionId) : null
            };
        },

        // Dashboard adapter helpers
        async getTodayScheduleForDashboard(schoolId, studentId, date) {
            const day = await this.getDayTimetable({ schoolId, studentId, query: { date } });
            return day.occurrences.filter((o) => o.isActive);
        },

        async getUpcomingScheduleForDashboard(schoolId, studentId, fromDate, days = 7) {
            const week = await this.getWeekTimetable({ schoolId, studentId, query: { fromDate, days } });
            return week.days.flatMap((d) => d.occurrences.filter((o) => o.isActive));
        }
    };
};

export const studentTimetableService = createStudentTimetableService();
