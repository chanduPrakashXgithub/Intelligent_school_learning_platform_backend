import { executeQuery } from "../../../core/database/query.js";
import { resolveSafeTimezone } from "../../../core/utils/date-timezone.js";

export const createStudentContextRepository = (query = executeQuery) => ({
    async findStudentAndSchool(schoolId, studentId, executor = null) {
        const rows = await query(
            `SELECT
                u.id AS userId,
                u.school_id AS schoolId,
                u.name,
                u.email,
                u.role,
                u.is_active AS isActive,
                u.last_login_at AS lastLoginAt,
                s.code AS schoolCode,
                s.name AS schoolName,
                s.timezone AS schoolTimezone,
                s.is_active AS schoolIsActive,
                sp.admission_number AS admissionNumber,
                sp.preferred_name AS preferredName,
                sp.bio,
                sp.profile_media_asset_id AS profileMediaAssetId,
                sp.version AS profileVersion,
                sp.updated_at AS profileUpdatedAt
             FROM users u
             INNER JOIN schools s
                ON s.id = u.school_id
             LEFT JOIN student_profiles sp
                ON sp.school_id = u.school_id
               AND sp.user_id = u.id
             WHERE u.school_id = ?
               AND u.id = ?
               AND u.role = 'STUDENT'
               AND u.is_active = 1
               AND s.is_active = 1
             LIMIT 1`,
            [String(schoolId), String(studentId)],
            executor
        );
        return rows[0] ?? null;
    },

    async listStudentEnrollments(schoolId, studentId, executor = null) {
        const rows = await query(
            `SELECT
                se.id AS enrollmentId,
                se.academic_year_id AS academicYearId,
                ay.name AS academicYearName,
                ay.is_current AS isCurrentAcademicYear,
                ay.start_date AS academicYearStartDate,
                ay.end_date AS academicYearEndDate,
                sec.class_id AS classId,
                c.name AS className,
                c.display_order AS classDisplayOrder,
                se.section_id AS sectionId,
                sec.name AS sectionName,
                se.roll_number AS rollNumber,
                se.status,
                se.enrolled_at AS enrolledAt
             FROM student_enrollments se
             INNER JOIN sections sec
                ON sec.id = se.section_id
               AND sec.school_id = se.school_id
             INNER JOIN classes c
                ON c.id = sec.class_id
               AND c.school_id = sec.school_id
             INNER JOIN academic_years ay
                ON ay.id = se.academic_year_id
               AND ay.school_id = se.school_id
             WHERE se.school_id = ?
               AND se.student_id = ?
             ORDER BY ay.is_current DESC, ay.start_date DESC, se.id DESC`,
            [String(schoolId), String(studentId)],
            executor
        );
        return rows.map((r) => ({
            enrollmentId: String(r.enrollmentId),
            academicYearId: String(r.academicYearId),
            academicYearName: r.academicYearName,
            isCurrentAcademicYear: Boolean(r.isCurrentAcademicYear),
            classId: String(r.classId),
            className: r.className,
            classDisplayOrder: Number(r.classDisplayOrder),
            sectionId: String(r.sectionId),
            sectionName: r.sectionName,
            rollNumber: r.rollNumber ?? null,
            status: r.status,
            enrolledAt: r.enrolledAt ? String(r.enrolledAt).slice(0, 10) : null
        }));
    }
});

export const studentContextRepository = createStudentContextRepository();
