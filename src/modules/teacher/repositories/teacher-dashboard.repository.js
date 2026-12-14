
import { executeQuery } from "../../../core/database/query.js";

/**
 * Fetch the authenticated teacher and their school details.
 *
 * schoolId and teacherId must come from the authenticated request context,
 * never from client-supplied query parameters or request bodies.
 *
 * Returns one row, or null if the teacher/school cannot be found.
 */
export const getTeacherProfileAndSchool = async (schoolId, teacherId) => {
    const sql = `
    SELECT
      u.id AS teacherId,
      u.name AS teacherName,
      u.email AS teacherEmail,
      u.school_id AS schoolId,
      s.name AS schoolName,
      s.code AS schoolCode,
      s.timezone AS schoolTimezone
    FROM users AS u
    INNER JOIN schools AS s
      ON s.id = u.school_id
    WHERE
      u.id = ?
      AND u.school_id = ?
      AND u.role = 'TEACHER'
      AND u.is_active = 1
      AND s.is_active = 1
    LIMIT 1
  `;

    const rows = await executeQuery(sql, [teacherId, schoolId]);

    return rows[0] ?? null;
};

/**
 * Fetch the school's current academic year.
 *
 * The migration defines is_current on academic_years.
 * A school should have at most one current academic year.
 *
 * Returns one row, or null if no current academic year is configured.
 */
export const getActiveAcademicYear = async (schoolId) => {
    const sql = `
    SELECT
      id AS academicYearId,
      name AS academicYearName,
      start_date AS startDate,
      end_date AS endDate
    FROM academic_years
    WHERE
      school_id = ?
      AND is_current = 1
    ORDER BY
      end_date DESC,
      id DESC
    LIMIT 1
  `;

    const rows = await executeQuery(sql, [schoolId]);

    return rows[0] ?? null;
};

/**
 * Fetch the teacher's active section assignments for the given
 * academic year and date.
 *
 * Assignment dates are checked against asOfDate:
 * - start_date must be null or on/before asOfDate
 * - end_date must be null or on/after asOfDate
 *
 * All joins are school-scoped to prevent cross-tenant data access.
 */
export const getTeacherAssignedSections = async (
    schoolId,
    teacherId,
    academicYearId,
    asOfDate
) => {
    const sql = `
    SELECT
      sec.id AS sectionId,
      sec.name AS sectionName,
      c.id AS classId,
      c.name AS className,
      c.display_order AS classDisplayOrder,
      sec.academic_year_id AS academicYearId,
      ta.id AS assignmentId,
      ta.start_date AS assignmentStartDate,
      ta.end_date AS assignmentEndDate
    FROM teacher_assignments AS ta
    INNER JOIN sections AS sec
      ON sec.id = ta.section_id
      AND sec.school_id = ta.school_id
    INNER JOIN classes AS c
      ON c.id = sec.class_id
      AND c.school_id = sec.school_id
    WHERE
      ta.school_id = ?
      AND ta.teacher_id = ?
      AND ta.is_active = 1
      AND sec.academic_year_id = ?
      AND (ta.start_date IS NULL OR ta.start_date <= ?)
      AND (ta.end_date IS NULL OR ta.end_date >= ?)
    ORDER BY
      c.display_order ASC,
      c.name ASC,
      sec.name ASC
  `;

    return executeQuery(sql, [
        schoolId,
        teacherId,
        academicYearId,
        asOfDate,
        asOfDate
    ]);
};
