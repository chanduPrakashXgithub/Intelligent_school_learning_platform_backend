import { teacherTimetableRepository } from "../repositories/teacher-timetable.repository.js";
import { teacherClassesService } from "./teacher-classes.service.js";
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
import { NotFoundError } from "../../../core/errors/not-found.error.js";
import { ForbiddenError } from "../../../core/errors/forbidden.error.js";

const DEFAULT_OVERLAY_ADAPTER = {
    async getLessonOverlays() {
        return { status: "UNAVAILABLE", items: [] };
    },
    async getSessionOverlays() {
        return { status: "UNAVAILABLE", items: [] };
    }
};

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

function eventAppliesToSlot(event, entry) {
    if (event.scope === "SCHOOL_WIDE") return true;
    if (event.scope === "TEACHER" && String(event.teacherId) === String(entry.teacherId)) return true;
    if (event.scope === "CLASS" && String(event.classId) === String(entry.classId)) return true;
    if (event.scope === "SECTION" && String(event.sectionId) === String(entry.sectionId)) return true;
    return false;
}

export const createTeacherTimetableService = ({
    repository = teacherTimetableRepository,
    classesService = teacherClassesService,
    studioOverlayAdapter = DEFAULT_OVERLAY_ADAPTER,
    classroomOverlayAdapter = DEFAULT_OVERLAY_ADAPTER
} = {}) => {
    let dynamicStudioAdapter = studioOverlayAdapter;
    let dynamicClassroomAdapter = classroomOverlayAdapter;

    function buildOccurrencesForDates({
        dates,
        entries,
        exceptions,
        calendarEvents,
        teacherId,
        schoolTimezone,
        lessonOverlays = [],
        sessionOverlays = [],
        includeCancelled = true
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
                const isOriginalTeacher = String(entry.teacherId) === String(teacherId);
                const isSubstituteTeacher = ex?.exceptionType === "SUBSTITUTED" &&
                    String(ex.substituteTeacherId) === String(teacherId);

                if (!isOriginalTeacher && !isSubstituteTeacher) {
                    continue;
                }

                // Original teacher is relieved when another teacher substitutes on that date.
                let scheduleStatus = "SCHEDULED";
                let effectiveStartTime = entry.startTime;
                let effectiveEndTime = entry.endTime;
                let effectiveRoomName = entry.roomName;

                const blockingHoliday = activeDateEvents.find(
                    (ev) => (ev.eventType === "HOLIDAY" || ev.eventType === "CLOSURE") && eventAppliesToSlot(ev, entry)
                );

                if (ex?.exceptionType === "CANCELLED") {
                    scheduleStatus = "CANCELLED";
                } else if (ex?.exceptionType === "SUBSTITUTED") {
                    if (isOriginalTeacher && !isSubstituteTeacher) {
                        scheduleStatus = "SUBSTITUTED_OUT";
                    } else {
                        scheduleStatus = "SCHEDULED";
                    }
                } else if (ex?.exceptionType === "RESCHEDULED") {
                    scheduleStatus = "RESCHEDULED";
                    effectiveStartTime = ex.revisedStartTime || entry.startTime;
                    effectiveEndTime = ex.revisedEndTime || entry.endTime;
                    effectiveRoomName = ex.revisedRoomName ?? entry.roomName;
                } else if (ex?.exceptionType === "ROOM_CHANGED") {
                    scheduleStatus = "ROOM_CHANGED";
                    effectiveRoomName = ex.revisedRoomName ?? entry.roomName;
                }

                if (blockingHoliday && !["CANCELLED", "SUBSTITUTED_OUT"].includes(scheduleStatus)) {
                    scheduleStatus = "HOLIDAY_CLOSURE";
                }

                if (!includeCancelled && (scheduleStatus === "CANCELLED" || scheduleStatus === "SUBSTITUTED_OUT" || scheduleStatus === "HOLIDAY_CLOSURE")) {
                    continue;
                }

                const startsAt = localDateTimeToUtcIso(date, effectiveStartTime, schoolTimezone);
                const endsAt = localDateTimeToUtcIso(date, effectiveEndTime, schoolTimezone);
                const occStartMs = new Date(startsAt).getTime();
                const occEndMs = new Date(endsAt).getTime();
                const occurrenceId = `${entry.entryId}_${date}`;

                const sameScopeLessons = lessonOverlays.filter(
                    (ls) =>
                        String(ls.sectionId) === String(entry.sectionId) &&
                        String(ls.subjectId) === String(entry.subjectId) &&
                        ls.date === date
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
                        String(sess.sectionId) === String(entry.sectionId) &&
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
                    class: entry.className,
                    sectionId: String(entry.sectionId),
                    section: entry.sectionName,
                    subjectId: String(entry.subjectId),
                    subject: entry.subjectName,
                    subjectCode: entry.subjectCode,
                    room: effectiveRoomName ?? null,
                    scheduleStatus,
                    isActive: scheduleStatus !== "CANCELLED" && scheduleStatus !== "SUBSTITUTED_OUT" && scheduleStatus !== "HOLIDAY_CLOSURE",
                    isSubstituted: isSubstituteTeacher,
                    exception: ex ? {
                        exceptionId: String(ex.exceptionId),
                        type: ex.exceptionType,
                        reason: ex.reason ?? null
                    } : null,
                    lessonId: matchedLesson ? String(matchedLesson.lessonId) : null,
                    lessonVersionId: matchedLesson ? String(matchedLesson.lessonVersionId) : null,
                    lessonStatus: matchedLesson?.status ?? null,
                    liveSessionId: matchedSession ? String(matchedSession.sessionId) : null,
                    sessionStatus: matchedSession?.sessionStatus ?? null
                });
            }
        }

        occurrences.sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.periodNumber - b.periodNumber);
        return occurrences;
    }

    async function resolveWindowData({ schoolId, teacherId, fromDate, toDate, filters = {} }) {
        const rawTz = await repository.getSchoolTimezone(schoolId);
        const schoolTimezone = resolveSafeTimezone(rawTz);
        const schoolToday = getSchoolDate(schoolTimezone);
        const dates = enumerateDateRange(fromDate, toDate);

        const entries = await repository.getTeacherEntriesForWindow({
            schoolId,
            teacherId,
            fromDate,
            toDate,
            subjectId: filters.subjectId ?? null,
            classId: filters.classId ?? null,
            sectionId: filters.sectionId ?? null,
            academicYearId: filters.academicYearId ?? null
        });

        const entryIds = entries.map((e) => e.entryId);
        const exceptions = await repository.getExceptionsForWindow({
            schoolId,
            entryIds,
            teacherId,
            fromDate,
            toDate
        });

        const calendarEvents = await repository.getCalendarEventsForTeacher({
            schoolId,
            teacherId,
            fromDate,
            toDate,
            classId: filters.classId ?? null,
            sectionId: filters.sectionId ?? null,
            academicYearId: filters.academicYearId ?? null,
            eventType: filters.eventType ?? null,
            schoolDate: schoolToday
        });

        const [lessonOverlayResult, sessionOverlayResult] = await Promise.all([
            dynamicStudioAdapter.getLessonOverlays({ schoolId, teacherId, fromDate, toDate }).catch(() => ({ status: "UNAVAILABLE", items: [] })),
            dynamicClassroomAdapter.getSessionOverlays({ schoolId, teacherId, fromDate, toDate }).catch(() => ({ status: "UNAVAILABLE", items: [] }))
        ]);

        const occurrences = buildOccurrencesForDates({
            dates,
            entries,
            exceptions,
            calendarEvents,
            teacherId,
            schoolTimezone,
            lessonOverlays: lessonOverlayResult.items ?? [],
            sessionOverlays: sessionOverlayResult.items ?? []
        });

        return {
            schoolTimezone,
            schoolToday,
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
                lessons: lessonOverlayResult.status ?? "UNAVAILABLE",
                liveSessions: sessionOverlayResult.status ?? "UNAVAILABLE"
            }
        };
    }

    return {
        setOverlayAdapters({ studioAdapter = null, classroomAdapter = null } = {}) {
            if (studioAdapter) dynamicStudioAdapter = studioAdapter;
            if (classroomAdapter) dynamicClassroomAdapter = classroomAdapter;
        },

        async getDayTimetable({ schoolId, teacherId, query = {} }) {
            const tz = resolveSafeTimezone(await repository.getSchoolTimezone(schoolId));
            const targetDate = query.date || getSchoolDate(tz);
            const data = await resolveWindowData({
                schoolId,
                teacherId,
                fromDate: targetDate,
                toDate: targetDate,
                filters: query
            });

            return {
                date: targetDate,
                timezone: data.schoolTimezone,
                occurrences: data.occurrences,
                calendarEvents: data.calendarEvents,
                overlayStatus: data.overlayStatus
            };
        },

        async getWeekTimetable({ schoolId, teacherId, query = {} }) {
            const tz = resolveSafeTimezone(await repository.getSchoolTimezone(schoolId));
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

            const data = await resolveWindowData({
                schoolId,
                teacherId,
                fromDate,
                toDate,
                filters: query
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
                timezone: data.schoolTimezone,
                days,
                calendarEvents: data.calendarEvents,
                overlayStatus: data.overlayStatus
            };
        },

        async getMonthCalendar({ schoolId, teacherId, query = {} }) {
            const tz = resolveSafeTimezone(await repository.getSchoolTimezone(schoolId));
            const baseDate = query.date || getSchoolDate(tz);
            const month = query.month || baseDate.slice(0, 7);
            const { startDate, endDate } = getMonthRange(month);

            const data = await resolveWindowData({
                schoolId,
                teacherId,
                fromDate: startDate,
                toDate: endDate,
                filters: query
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
                timezone: data.schoolTimezone,
                days,
                calendarEvents: data.calendarEvents,
                overlayStatus: data.overlayStatus
            };
        },

        async getTimetableView({ schoolId, teacherId, query = {} }) {
            if (query.view === "week") {
                return this.getWeekTimetable({ schoolId, teacherId, query });
            }
            if (query.view === "month") {
                return this.getMonthCalendar({ schoolId, teacherId, query });
            }
            return this.getDayTimetable({ schoolId, teacherId, query });
        },

        async getOccurrenceDetails({ schoolId, teacherId, occurrenceId, date = null }) {
            const tz = resolveSafeTimezone(await repository.getSchoolTimezone(schoolId));
            const parsed = parseOccurrenceParam(occurrenceId, date || getSchoolDate(tz));
            if (!isValidIsoDate(parsed.date)) {
                throw new NotFoundError("Timetable occurrence not found");
            }

            const entry = await repository.getEntryByIdInSchool(schoolId, parsed.entryId);
            if (!entry || Number(entry.isActive) !== 1) {
                throw new NotFoundError("Timetable occurrence not found");
            }

            const data = await resolveWindowData({
                schoolId,
                teacherId,
                fromDate: parsed.date,
                toDate: parsed.date,
                filters: {}
            });

            const match = data.occurrences.find((o) => String(o.scheduleId) === String(parsed.entryId));
            if (!match) {
                const sameSchoolCheck = String(entry.teacherId) === String(teacherId);
                if (!sameSchoolCheck) {
                    throw new ForbiddenError(
                        "You do not have access to this timetable occurrence",
                        "FORBIDDEN"
                    );
                }
                throw new NotFoundError("Timetable occurrence does not occur on this date");
            }

            return {
                ...match,
                calendarEvents: data.calendarEvents,
                overlayStatus: data.overlayStatus
            };
        },

        async getExceptions({ schoolId, teacherId, query = {} }) {
            const tz = resolveSafeTimezone(await repository.getSchoolTimezone(schoolId));
            const fromDate = query.fromDate || getSchoolDate(tz);
            const toDate = query.toDate || addDaysIsoDate(fromDate, 13);

            const exceptions = await repository.getExceptionsForWindow({
                schoolId,
                teacherId,
                fromDate,
                toDate,
                classId: query.classId ?? null,
                sectionId: query.sectionId ?? null,
                subjectId: query.subjectId ?? null,
                academicYearId: query.academicYearId ?? null
            });

            return {
                fromDate,
                toDate,
                timezone: tz,
                exceptions: exceptions.map((ex) => ({
                    exceptionId: String(ex.exceptionId),
                    timetableEntryId: String(ex.timetableEntryId),
                    exceptionDate: ex.exceptionDate,
                    exceptionType: ex.exceptionType,
                    substituteTeacherId: ex.substituteTeacherId ? String(ex.substituteTeacherId) : null,
                    revisedStartTime: ex.revisedStartTime ? ex.revisedStartTime.slice(0, 5) : null,
                    revisedEndTime: ex.revisedEndTime ? ex.revisedEndTime.slice(0, 5) : null,
                    revisedRoomName: ex.revisedRoomName ?? null,
                    reason: ex.reason ?? null,
                    classId: String(ex.classId),
                    className: ex.className,
                    sectionId: String(ex.sectionId),
                    sectionName: ex.sectionName,
                    subjectId: String(ex.subjectId),
                    subjectName: ex.subjectName
                }))
            };
        },

        async getCalendarEventDetails({ schoolId, teacherId, eventId }) {
            const ev = await repository.getCalendarEventByIdInSchool(schoolId, eventId);
            if (!ev || Number(ev.isPublished) !== 1) {
                throw new NotFoundError("Calendar event not found");
            }

            let allowed = ev.scope === "SCHOOL_WIDE" || (ev.scope === "TEACHER" && String(ev.teacherId) === String(teacherId));
            if (!allowed && ev.scope === "SECTION" && ev.sectionId) {
                allowed = await classesService.isTeacherAssignedToSection(schoolId, teacherId, ev.sectionId);
            }
            if (!allowed && ev.scope === "CLASS" && ev.classId) {
                const schoolDate = getSchoolDate(await repository.getSchoolTimezone(schoolId));
                const meta = await repository.getFilterMetadata({ schoolId, teacherId, schoolDate });
                allowed = meta.sections.some((s) => String(s.classId) === String(ev.classId));
            }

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

        async getFilterMetadata({ schoolId, teacherId }) {
            const schoolDate = getSchoolDate(await repository.getSchoolTimezone(schoolId));
            const meta = await repository.getFilterMetadata({ schoolId, teacherId, schoolDate });
            return {
                sections: meta.sections.map((s) => ({
                    sectionId: String(s.sectionId),
                    sectionName: s.sectionName,
                    classId: String(s.classId),
                    className: s.className,
                    academicYearId: String(s.academicYearId),
                    academicYearName: s.academicYearName
                })),
                subjects: meta.subjects.map((sub) => ({
                    subjectId: String(sub.subjectId),
                    subjectName: sub.subjectName,
                    subjectCode: sub.subjectCode
                })),
                eventTypes: ["HOLIDAY", "EXAM", "EVENT", "CLOSURE"]
            };
        },

        // Authoritative integration methods for Dashboard (Mod 01) and Teaching Studio (Mod 04)
        async getDailyScheduleForDashboard(schoolId, teacherId, date) {
            const dayData = await this.getDayTimetable({
                schoolId,
                teacherId,
                query: { date }
            });
            return dayData.occurrences.filter((o) => o.isActive);
        },

        async getUpcomingScheduleForDashboard(schoolId, teacherId, fromDate, days = 7) {
            const safeDays = Math.max(1, Number(days) || 7);
            const toDate = addDaysIsoDate(fromDate, safeDays - 1);
            const data = await resolveWindowData({
                schoolId,
                teacherId,
                fromDate,
                toDate
            });
            return data.occurrences.filter((o) => o.isActive);
        },

        async getTodayMetricsForDashboard(schoolId, teacherId, date) {
            const [dayItems, upcomingItems] = await Promise.all([
                this.getDailyScheduleForDashboard(schoolId, teacherId, date),
                this.getUpcomingScheduleForDashboard(schoolId, teacherId, date, 7)
            ]);
            return {
                todayClasses: dayItems.length,
                upcomingClasses: upcomingItems.length
            };
        },

        async checkScheduleConflict({ schoolId, teacherId, sectionId, startsAt, endsAt }) {
            const tz = resolveSafeTimezone(await repository.getSchoolTimezone(schoolId));
            const targetDate = getSchoolDate(tz, new Date(startsAt));
            const dayData = await resolveWindowData({
                schoolId,
                teacherId,
                fromDate: targetDate,
                toDate: targetDate
            });

            const startMs = new Date(startsAt).getTime();
            const endMs = new Date(endsAt).getTime();
            const conflicts = dayData.occurrences.filter((occ) => {
                if (!occ.isActive) return false;
                const oStart = new Date(occ.startsAt).getTime();
                const oEnd = new Date(occ.endsAt).getTime();
                return startMs < oEnd && endMs > oStart;
            });

            const meta = await repository.getFilterMetadata({ schoolId, teacherId, schoolDate: targetDate });
            const targetSec = meta.sections.find((s) => String(s.sectionId) === String(sectionId)) ?? null;
            const holidays = dayData.calendarEvents.filter(
                (ev) => (ev.eventType === "HOLIDAY" || ev.eventType === "CLOSURE") && (
                    ev.scope === "SCHOOL_WIDE" ||
                    (ev.scope === "TEACHER" && String(ev.teacherId) === String(teacherId)) ||
                    (ev.scope === "SECTION" && String(ev.sectionId) === String(sectionId)) ||
                    (ev.scope === "CLASS" && targetSec && String(ev.classId) === String(targetSec.classId))
                )
            );

            return {
                date: targetDate,
                hasConflict: conflicts.length > 0 || holidays.length > 0,
                conflictingOccurrences: conflicts,
                blockingCalendarEvents: holidays
            };
        }
    };
};

export const teacherTimetableService = createTeacherTimetableService();
