import { executeQuery } from "../../../core/database/query.js";

export const createTeacherTimetableRepository = (query = executeQuery) => ({
    async getSchoolTimezone(schoolId) {
        const rows = await query(
            `SELECT timezone
             FROM schools
             WHERE id = ? AND is_active = 1
             LIMIT 1`,
            [String(schoolId)]
        );
        return rows[0]?.timezone ?? "Asia/Kolkata";
    },

    async getTeacherEntriesForWindow({
        schoolId,
        teacherId,
        fromDate,
        toDate,
        subjectId = null,
        classId = null,
        sectionId = null,
        academicYearId = null
    }) {
        const where = [
            "te.school_id = ?",
            "te.is_active = 1",
            "(te.effective_from IS NULL OR te.effective_from <= ?)",
            "(te.effective_to IS NULL OR te.effective_to >= ?)",
            `(
                te.teacher_id = ?
                OR EXISTS (
                    SELECT 1 FROM timetable_exceptions tex_sub
                    WHERE tex_sub.school_id = te.school_id
                      AND tex_sub.timetable_entry_id = te.id
                      AND tex_sub.exception_type = 'SUBSTITUTED'
                      AND tex_sub.substitute_teacher_id = ?
                      AND tex_sub.exception_date BETWEEN ? AND ?
                )
            )`
        ];
        const params = [
            String(schoolId),
            toDate,
            fromDate,
            String(teacherId),
            String(teacherId),
            fromDate,
            toDate
        ];

        if (subjectId) {
            where.push("te.subject_id = ?");
            params.push(String(subjectId));
        }
        if (sectionId) {
            where.push("te.section_id = ?");
            params.push(String(sectionId));
        }
        if (classId) {
            where.push("sec.class_id = ?");
            params.push(String(classId));
        }
        if (academicYearId) {
            where.push("te.academic_year_id = ?");
            params.push(String(academicYearId));
        }

        return query(
            `SELECT
                te.id AS entryId,
                te.academic_year_id AS academicYearId,
                te.section_id AS sectionId,
                te.subject_id AS subjectId,
                te.teacher_id AS teacherId,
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
             INNER JOIN sections sec ON sec.id = te.section_id AND sec.school_id = te.school_id
             INNER JOIN classes c ON c.id = sec.class_id AND c.school_id = sec.school_id
             INNER JOIN subjects sub ON sub.id = te.subject_id AND sub.school_id = te.school_id
             WHERE te.school_id = ?
               AND te.id = ?
             LIMIT 1`,
            [String(schoolId), String(entryId)]
        );
        return rows[0] ?? null;
    },

    async getExceptionsForWindow({
        schoolId,
        entryIds = [],
        teacherId = null,
        fromDate,
        toDate,
        classId = null,
        sectionId = null,
        subjectId = null,
        academicYearId = null
    }) {
        if (entryIds.length === 0 && !teacherId) {
            return [];
        }

        const params = [String(schoolId), fromDate, toDate];
        let scopeClause = "";
        if (entryIds.length > 0 && teacherId) {
            const placeholders = entryIds.map(() => "?").join(", ");
            scopeClause = ` AND (tex.timetable_entry_id IN (${placeholders}) OR tex.substitute_teacher_id = ?)`;
            params.push(...entryIds.map(String), String(teacherId));
        } else if (entryIds.length > 0) {
            const placeholders = entryIds.map(() => "?").join(", ");
            scopeClause = ` AND tex.timetable_entry_id IN (${placeholders})`;
            params.push(...entryIds.map(String));
        } else {
            scopeClause = " AND (te.teacher_id = ? OR tex.substitute_teacher_id = ?)";
            params.push(String(teacherId), String(teacherId));
        }

        const extraFilters = [];
        if (classId) {
            extraFilters.push("c.id = ?");
            params.push(String(classId));
        }
        if (sectionId) {
            extraFilters.push("te.section_id = ?");
            params.push(String(sectionId));
        }
        if (subjectId) {
            extraFilters.push("te.subject_id = ?");
            params.push(String(subjectId));
        }
        if (academicYearId) {
            extraFilters.push("te.academic_year_id = ?");
            params.push(String(academicYearId));
        }
        const extraSql = extraFilters.length > 0 ? ` AND ${extraFilters.join(" AND ")}` : "";

        return query(
            `SELECT
                tex.id AS exceptionId,
                tex.timetable_entry_id AS timetableEntryId,
                tex.exception_date AS exceptionDate,
                tex.exception_type AS exceptionType,
                tex.substitute_teacher_id AS substituteTeacherId,
                TIME_FORMAT(tex.revised_start_time, '%H:%i:%s') AS revisedStartTime,
                TIME_FORMAT(tex.revised_end_time, '%H:%i:%s') AS revisedEndTime,
                tex.revised_room_name AS revisedRoomName,
                tex.reason AS reason,
                te.section_id AS sectionId,
                sec.name AS sectionName,
                c.id AS classId,
                c.name AS className,
                sub.id AS subjectId,
                sub.name AS subjectName
             FROM timetable_exceptions tex
             INNER JOIN timetable_entries te ON te.id = tex.timetable_entry_id AND te.school_id = tex.school_id
             INNER JOIN sections sec ON sec.id = te.section_id AND sec.school_id = te.school_id
             INNER JOIN classes c ON c.id = sec.class_id AND c.school_id = sec.school_id
             INNER JOIN subjects sub ON sub.id = te.subject_id AND sub.school_id = te.school_id
             WHERE tex.school_id = ?
               AND tex.exception_date BETWEEN ? AND ?
               ${scopeClause}
               ${extraSql}
             ORDER BY tex.exception_date ASC, tex.id ASC`,
            params
        );
    },

    async getCalendarEventsForTeacher({
        schoolId,
        teacherId,
        fromDate,
        toDate,
        classId = null,
        sectionId = null,
        academicYearId = null,
        eventType = null,
        schoolDate = null
    }) {
        const refDate = schoolDate || fromDate;
        const params = [
            String(schoolId),
            toDate,
            fromDate,
            String(teacherId),
            String(teacherId),
            refDate,
            refDate,
            String(teacherId),
            refDate,
            refDate
        ];
        const extra = [];

        if (classId) {
            extra.push("(ce.class_id IS NULL OR ce.class_id = ?)");
            params.push(String(classId));
        }
        if (sectionId) {
            extra.push(`(
                ce.scope IN ('SCHOOL_WIDE', 'TEACHER')
                OR ce.section_id = ?
                OR (ce.scope = 'CLASS' AND ce.class_id = (
                    SELECT s_flt.class_id FROM sections s_flt
                    WHERE s_flt.school_id = ce.school_id AND s_flt.id = ? LIMIT 1
                ))
            )`);
            params.push(String(sectionId), String(sectionId));
        }
        if (academicYearId) {
            extra.push("ce.academic_year_id = ?");
            params.push(String(academicYearId));
        }
        if (eventType) {
            extra.push("ce.event_type = ?");
            params.push(eventType);
        }

        const extraSql = extra.length > 0 ? ` AND ${extra.join(" AND ")}` : "";

        return query(
            `SELECT
                ce.id AS eventId,
                ce.academic_year_id AS academicYearId,
                ce.title AS title,
                ce.description AS description,
                ce.event_type AS eventType,
                ce.start_date AS startDate,
                ce.end_date AS endDate,
                ce.scope AS scope,
                ce.class_id AS classId,
                ce.section_id AS sectionId,
                ce.teacher_id AS teacherId
             FROM calendar_events ce
             WHERE ce.school_id = ?
               AND ce.is_published = 1
               AND ce.start_date <= ?
               AND ce.end_date >= ?
               AND (
                    ce.scope = 'SCHOOL_WIDE'
                    OR (ce.scope = 'TEACHER' AND ce.teacher_id = ?)
                    OR (
                        ce.scope = 'SECTION' AND EXISTS (
                            SELECT 1 FROM teacher_assignments ta
                            WHERE ta.school_id = ce.school_id
                              AND ta.teacher_id = ?
                              AND ta.section_id = ce.section_id
                              AND ta.is_active = 1
                              AND (ta.start_date IS NULL OR ta.start_date <= ?)
                              AND (ta.end_date IS NULL OR ta.end_date >= ?)
                        )
                    )
                    OR (
                        ce.scope = 'CLASS' AND EXISTS (
                            SELECT 1 FROM teacher_assignments ta
                            INNER JOIN sections sec ON sec.id = ta.section_id AND sec.school_id = ta.school_id
                            WHERE ta.school_id = ce.school_id
                              AND ta.teacher_id = ?
                              AND sec.class_id = ce.class_id
                              AND ta.is_active = 1
                              AND (ta.start_date IS NULL OR ta.start_date <= ?)
                              AND (ta.end_date IS NULL OR ta.end_date >= ?)
                        )
                    )
               )
               ${extraSql}
             ORDER BY ce.start_date ASC, ce.id ASC`,
            params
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
                teacher_id AS teacherId,
                is_published AS isPublished
             FROM calendar_events
             WHERE school_id = ?
               AND id = ?
             LIMIT 1`,
            [String(schoolId), String(eventId)]
        );
        return rows[0] ?? null;
    },

    async getFilterMetadata({ schoolId, teacherId, schoolDate }) {
        const sections = await query(
            `SELECT DISTINCT
                sec.id AS sectionId,
                sec.name AS sectionName,
                c.id AS classId,
                c.name AS className,
                c.display_order AS displayOrder,
                ay.id AS academicYearId,
                ay.name AS academicYearName
             FROM teacher_assignments ta
             INNER JOIN sections sec ON sec.id = ta.section_id AND sec.school_id = ta.school_id
             INNER JOIN classes c ON c.id = sec.class_id AND c.school_id = sec.school_id
             INNER JOIN academic_years ay ON ay.id = sec.academic_year_id AND ay.school_id = sec.school_id
             WHERE ta.school_id = ?
               AND ta.teacher_id = ?
               AND ta.is_active = 1
               AND (ta.start_date IS NULL OR ta.start_date <= ?)
               AND (ta.end_date IS NULL OR ta.end_date >= ?)
             ORDER BY c.display_order ASC, sec.name ASC`,
            [String(schoolId), String(teacherId), schoolDate, schoolDate]
        );

        const subjects = await query(
            `SELECT DISTINCT
                sub.id AS subjectId,
                sub.name AS subjectName,
                sub.code AS subjectCode
             FROM teacher_subject_assignments tsa
             INNER JOIN teacher_assignments ta
                ON ta.school_id = tsa.school_id
               AND ta.teacher_id = tsa.teacher_id
               AND ta.section_id = tsa.section_id
               AND ta.is_active = 1
               AND (ta.start_date IS NULL OR ta.start_date <= ?)
               AND (ta.end_date IS NULL OR ta.end_date >= ?)
             INNER JOIN subjects sub ON sub.id = tsa.subject_id AND sub.school_id = tsa.school_id
             WHERE tsa.school_id = ?
               AND tsa.teacher_id = ?
               AND tsa.is_active = 1
               AND (tsa.start_date IS NULL OR tsa.start_date <= ?)
               AND (tsa.end_date IS NULL OR tsa.end_date >= ?)
             ORDER BY sub.name ASC`,
            [schoolDate, schoolDate, String(schoolId), String(teacherId), schoolDate, schoolDate]
        );

        return { sections, subjects };
    }
});

export const teacherTimetableRepository = createTeacherTimetableRepository();
