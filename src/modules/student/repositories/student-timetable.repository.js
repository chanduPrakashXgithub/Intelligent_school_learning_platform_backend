import { executeQuery } from "../../../core/database/query.js";
import { toMysqlDatetime3 } from "../../../core/utils/date-timezone.js";

export const createStudentTimetableRepository = (query = executeQuery) => ({
    async getSectionEntriesForWindow({
        schoolId,
        sectionId,
        academicYearId,
        fromDate,
        toDate,
        subjectId = null
    }) {
        const where = [
            "te.school_id = ?",
            "te.section_id = ?",
            "te.academic_year_id = ?",
            "te.is_active = 1",
            "(te.effective_from IS NULL OR te.effective_from <= ?)",
            "(te.effective_to IS NULL OR te.effective_to >= ?)"
        ];
        const params = [String(schoolId), String(sectionId), String(academicYearId), toDate, fromDate];

        if (subjectId) {
            where.push("te.subject_id = ?");
            params.push(String(subjectId));
        }

        return query(
            `SELECT
                te.id AS entryId,
                te.academic_year_id AS academicYearId,
                te.section_id AS sectionId,
                te.subject_id AS subjectId,
                te.teacher_id AS teacherId,
                u.name AS teacherName,
                te.day_of_week AS dayOfWeek,
                te.period_number AS periodNumber,
                TIME_FORMAT(te.start_time, '%H:%i:%s') AS startTime,
                TIME_FORMAT(te.end_time, '%H:%i:%s') AS endTime,
                te.room_name AS roomName,
                te.effective_from AS effectiveFrom,
                te.effective_to AS effectiveTo,
                sec.name AS sectionName,
                sec.class_id AS classId,
                c.name AS className,
                sub.name AS subjectName,
                sub.code AS subjectCode
             FROM timetable_entries te
             INNER JOIN users u ON u.id = te.teacher_id AND u.school_id = te.school_id
             INNER JOIN sections sec ON sec.id = te.section_id AND sec.school_id = te.school_id
             INNER JOIN classes c ON c.id = sec.class_id AND c.school_id = sec.school_id
             INNER JOIN subjects sub ON sub.id = te.subject_id AND sub.school_id = te.school_id
             WHERE ${where.join(" AND ")}
             ORDER BY te.day_of_week ASC, te.start_time ASC, te.period_number ASC, te.id ASC`,
            params
        );
    },

    async getEntryByIdInSchool(schoolId, entryId) {
        const rows = await query(
            `SELECT
                te.id AS entryId,
                te.academic_year_id AS academicYearId,
                te.section_id AS sectionId,
                te.subject_id AS subjectId,
                te.teacher_id AS teacherId,
                u.name AS teacherName,
                te.day_of_week AS dayOfWeek,
                te.period_number AS periodNumber,
                TIME_FORMAT(te.start_time, '%H:%i:%s') AS startTime,
                TIME_FORMAT(te.end_time, '%H:%i:%s') AS endTime,
                te.room_name AS roomName,
                te.effective_from AS effectiveFrom,
                te.effective_to AS effectiveTo,
                te.is_active AS isActive,
                sec.name AS sectionName,
                sec.class_id AS classId,
                c.name AS className,
                sub.name AS subjectName,
                sub.code AS subjectCode
             FROM timetable_entries te
             INNER JOIN users u ON u.id = te.teacher_id AND u.school_id = te.school_id
             INNER JOIN sections sec ON sec.id = te.section_id AND sec.school_id = te.school_id
             INNER JOIN classes c ON c.id = sec.class_id AND c.school_id = sec.school_id
             INNER JOIN subjects sub ON sub.id = te.subject_id AND sub.school_id = te.school_id
             WHERE te.school_id = ? AND te.id = ?
             LIMIT 1`,
            [String(schoolId), String(entryId)]
        );
        return rows[0] ?? null;
    },

    async getExceptionsForEntries({ schoolId, entryIds = [], fromDate, toDate }) {
        if (!entryIds || entryIds.length === 0) {
            return [];
        }
        const placeholders = entryIds.map(() => "?").join(", ");
        return query(
            `SELECT
                tex.id AS exceptionId,
                tex.timetable_entry_id AS timetableEntryId,
                tex.exception_date AS exceptionDate,
                tex.exception_type AS exceptionType,
                tex.substitute_teacher_id AS substituteTeacherId,
                sub_u.name AS substituteTeacherName,
                TIME_FORMAT(tex.revised_start_time, '%H:%i:%s') AS revisedStartTime,
                TIME_FORMAT(tex.revised_end_time, '%H:%i:%s') AS revisedEndTime,
                tex.revised_room_name AS revisedRoomName,
                tex.reason AS reason
             FROM timetable_exceptions tex
             LEFT JOIN users sub_u ON sub_u.id = tex.substitute_teacher_id AND sub_u.school_id = tex.school_id
             WHERE tex.school_id = ?
               AND tex.exception_date BETWEEN ? AND ?
               AND tex.timetable_entry_id IN (${placeholders})
             ORDER BY tex.exception_date ASC, tex.id ASC`,
            [String(schoolId), fromDate, toDate, ...entryIds.map(String)]
        );
    },

    async getCalendarEventsForStudent({
        schoolId,
        classId,
        sectionId,
        academicYearId,
        fromDate,
        toDate
    }) {
        return query(
            `SELECT
                ce.id AS eventId,
                ce.academic_year_id AS academicYearId,
                ce.title,
                ce.description,
                ce.event_type AS eventType,
                ce.start_date AS startDate,
                ce.end_date AS endDate,
                ce.scope,
                ce.class_id AS classId,
                ce.section_id AS sectionId
             FROM calendar_events ce
             WHERE ce.school_id = ?
               AND ce.academic_year_id = ?
               AND ce.is_published = 1
               AND ce.start_date <= ?
               AND ce.end_date >= ?
               AND (
                    ce.scope = 'SCHOOL_WIDE'
                    OR (ce.scope = 'CLASS' AND ce.class_id = ?)
                    OR (ce.scope = 'SECTION' AND ce.section_id = ?)
               )
             ORDER BY ce.start_date ASC, ce.id ASC`,
            [
                String(schoolId),
                String(academicYearId),
                toDate,
                fromDate,
                String(classId),
                String(sectionId)
            ]
        );
    },

    async getCalendarEventByIdInSchool(schoolId, eventId) {
        const rows = await query(
            `SELECT
                id AS eventId,
                academic_year_id AS academicYearId,
                title,
                description,
                event_type AS eventType,
                start_date AS startDate,
                end_date AS endDate,
                scope,
                class_id AS classId,
                section_id AS sectionId,
                is_published AS isPublished
             FROM calendar_events
             WHERE school_id = ? AND id = ?
             LIMIT 1`,
            [String(schoolId), String(eventId)]
        );
        return rows[0] ?? null;
    },

    async getSectionLessonOverlays({ schoolId, sectionId, academicYearId, fromUtcIso, toUtcIso }) {
        return query(
            `SELECT
                ls.id AS scheduleId,
                ls.lesson_id AS lessonId,
                ls.lesson_version_id AS lessonVersionId,
                ls.section_id AS sectionId,
                ls.subject_id AS subjectId,
                ls.starts_at AS startsAt,
                ls.ends_at AS endsAt,
                ls.schedule_status AS status,
                lv.title_snapshot AS lessonTitle
             FROM lesson_schedules ls
             INNER JOIN lessons l ON l.id = ls.lesson_id AND l.school_id = ls.school_id AND l.status = 'ACTIVE'
             INNER JOIN lesson_versions lv ON lv.id = ls.lesson_version_id AND lv.school_id = ls.school_id AND lv.version_status = 'PUBLISHED'
             WHERE ls.school_id = ?
               AND ls.section_id = ?
               AND ls.academic_year_id = ?
               AND ls.schedule_status <> 'CANCELLED'
               AND ls.starts_at >= ?
               AND ls.starts_at <= ?
             ORDER BY ls.starts_at ASC`,
            [String(schoolId), String(sectionId), String(academicYearId), toMysqlDatetime3(fromUtcIso), toMysqlDatetime3(toUtcIso)]
        );
    },

    async getSectionSessionOverlays({ schoolId, sectionId, academicYearId, fromUtcIso, toUtcIso }) {
        return query(
            `SELECT
                cs.id AS sessionId,
                cs.timetable_occurrence_id AS timetableOccurrenceId,
                cs.section_id AS sectionId,
                cs.subject_id AS subjectId,
                cs.session_status AS sessionStatus,
                COALESCE(cs.scheduled_start_at, cs.actual_started_at, cs.created_at) AS refTime
             FROM classroom_sessions cs
             WHERE cs.school_id = ?
               AND cs.section_id = ?
               AND cs.academic_year_id = ?
               AND cs.session_status <> 'CANCELLED'
               AND COALESCE(cs.scheduled_start_at, cs.actual_started_at, cs.created_at) BETWEEN ? AND ?`,
            [String(schoolId), String(sectionId), String(academicYearId), toMysqlDatetime3(fromUtcIso), toMysqlDatetime3(toUtcIso)]
        );
    }
});

export const studentTimetableRepository = createStudentTimetableRepository();
