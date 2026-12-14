import { executeQuery } from "../../../core/database/query.js";
import { escapeLikePattern } from "../../../core/utils/date-timezone.js";

const SORT_COLUMN_MAP = {
    rollNumber: "CASE WHEN se.roll_number IS NULL THEN 1 ELSE 0 END ASC, LPAD(COALESCE(se.roll_number, ''), 12, '0')",
    name: "u.name",
    admissionNumber: "sp.admission_number"
};

export const createTeacherClassesRepository = (query = executeQuery) => ({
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

    async findClassInSchool(schoolId, classId) {
        const rows = await query(
            `SELECT id, name, display_order AS displayOrder
             FROM classes
             WHERE school_id = ? AND id = ?
             LIMIT 1`,
            [String(schoolId), String(classId)]
        );
        return rows[0] ?? null;
    },

    async findSectionInSchool(schoolId, sectionId) {
        const rows = await query(
            `SELECT
                sec.id,
                sec.name,
                sec.class_id AS classId,
                sec.academic_year_id AS academicYearId,
                c.name AS className,
                c.display_order AS classDisplayOrder,
                ay.name AS academicYearName
             FROM sections sec
             INNER JOIN classes c
                ON c.id = sec.class_id AND c.school_id = sec.school_id
             INNER JOIN academic_years ay
                ON ay.id = sec.academic_year_id AND ay.school_id = sec.school_id
             WHERE sec.school_id = ? AND sec.id = ?
             LIMIT 1`,
            [String(schoolId), String(sectionId)]
        );
        return rows[0] ?? null;
    },

    async findStudentInSchool(schoolId, studentId) {
        const rows = await query(
            `SELECT u.id, u.name, u.is_active AS isActive
             FROM users u
             WHERE u.school_id = ?
               AND u.id = ?
               AND u.role = 'STUDENT'
             LIMIT 1`,
            [String(schoolId), String(studentId)]
        );
        return rows[0] ?? null;
    },

    async isTeacherAssignedToSection(schoolId, teacherId, sectionId, schoolDate) {
        const rows = await query(
            `SELECT id
             FROM teacher_assignments
             WHERE school_id = ?
               AND teacher_id = ?
               AND section_id = ?
               AND is_active = 1
               AND (start_date IS NULL OR start_date <= ?)
               AND (end_date IS NULL OR end_date >= ?)
             LIMIT 1`,
            [String(schoolId), String(teacherId), String(sectionId), schoolDate, schoolDate]
        );
        return rows.length > 0;
    },

    async isTeacherAssignedToClass(schoolId, teacherId, classId, schoolDate) {
        const rows = await query(
            `SELECT ta.id
             FROM teacher_assignments ta
             INNER JOIN sections sec
                ON sec.id = ta.section_id AND sec.school_id = ta.school_id
             WHERE ta.school_id = ?
               AND ta.teacher_id = ?
               AND sec.class_id = ?
               AND ta.is_active = 1
               AND (ta.start_date IS NULL OR ta.start_date <= ?)
               AND (ta.end_date IS NULL OR ta.end_date >= ?)
             LIMIT 1`,
            [String(schoolId), String(teacherId), String(classId), schoolDate, schoolDate]
        );
        return rows.length > 0;
    },

    async isTeacherAssignedToSubjectSection(schoolId, teacherId, sectionId, subjectId, schoolDate) {
        const rows = await query(
            `SELECT tsa.id
             FROM teacher_subject_assignments tsa
             INNER JOIN teacher_assignments ta
                ON ta.school_id = tsa.school_id
               AND ta.teacher_id = tsa.teacher_id
               AND ta.section_id = tsa.section_id
               AND ta.is_active = 1
               AND (ta.start_date IS NULL OR ta.start_date <= ?)
               AND (ta.end_date IS NULL OR ta.end_date >= ?)
             WHERE tsa.school_id = ?
               AND tsa.teacher_id = ?
               AND tsa.section_id = ?
               AND tsa.subject_id = ?
               AND tsa.is_active = 1
               AND (tsa.start_date IS NULL OR tsa.start_date <= ?)
               AND (tsa.end_date IS NULL OR tsa.end_date >= ?)
             LIMIT 1`,
            [
                schoolDate,
                schoolDate,
                String(schoolId),
                String(teacherId),
                String(sectionId),
                String(subjectId),
                schoolDate,
                schoolDate
            ]
        );
        return rows.length > 0;
    },

    async listAssignedClasses({ schoolId, teacherId, academicYearId = null, schoolDate }) {
        const params = [String(schoolId), String(teacherId), schoolDate, schoolDate];
        let yearClause = "";
        if (academicYearId) {
            yearClause = " AND sec.academic_year_id = ? ";
            params.push(String(academicYearId));
        }

        return query(
            `SELECT
                c.id AS classId,
                c.name AS className,
                c.display_order AS displayOrder,
                ay.id AS academicYearId,
                ay.name AS academicYearName,
                COUNT(DISTINCT sec.id) AS assignedSectionsCount
             FROM teacher_assignments ta
             INNER JOIN sections sec
                ON sec.id = ta.section_id AND sec.school_id = ta.school_id
             INNER JOIN classes c
                ON c.id = sec.class_id AND c.school_id = sec.school_id
             INNER JOIN academic_years ay
                ON ay.id = sec.academic_year_id AND ay.school_id = sec.school_id
             WHERE ta.school_id = ?
               AND ta.teacher_id = ?
               AND ta.is_active = 1
               AND (ta.start_date IS NULL OR ta.start_date <= ?)
               AND (ta.end_date IS NULL OR ta.end_date >= ?)
               ${yearClause}
             GROUP BY c.id, c.name, c.display_order, ay.id, ay.name
             ORDER BY c.display_order ASC, ay.end_date DESC`,
            params
        );
    },

    async listAssignedSectionsForClass({ schoolId, teacherId, classId, schoolDate }) {
        return query(
            `SELECT
                sec.id AS sectionId,
                sec.name AS sectionName,
                sec.class_id AS classId,
                c.name AS className,
                sec.academic_year_id AS academicYearId,
                ay.name AS academicYearName,
                (
                    SELECT COUNT(*)
                    FROM student_enrollments se
                    WHERE se.school_id = sec.school_id
                      AND se.section_id = sec.id
                      AND se.status = 'ACTIVE'
                ) AS enrolledStudentsCount
             FROM teacher_assignments ta
             INNER JOIN sections sec
                ON sec.id = ta.section_id AND sec.school_id = ta.school_id
             INNER JOIN classes c
                ON c.id = sec.class_id AND c.school_id = sec.school_id
             INNER JOIN academic_years ay
                ON ay.id = sec.academic_year_id AND ay.school_id = sec.school_id
             WHERE ta.school_id = ?
               AND ta.teacher_id = ?
               AND sec.class_id = ?
               AND ta.is_active = 1
               AND (ta.start_date IS NULL OR ta.start_date <= ?)
               AND (ta.end_date IS NULL OR ta.end_date >= ?)
             ORDER BY sec.name ASC, sec.id ASC`,
            [String(schoolId), String(teacherId), String(classId), schoolDate, schoolDate]
        );
    },

    async listAssignedSubjectsForScope({ schoolId, teacherId, classId = null, sectionId = null, schoolDate }) {
        const params = [schoolDate, schoolDate, String(schoolId), String(teacherId), schoolDate, schoolDate];
        const clauses = [];
        if (classId) {
            clauses.push("sec.class_id = ?");
            params.push(String(classId));
        }
        if (sectionId) {
            clauses.push("tsa.section_id = ?");
            params.push(String(sectionId));
        }
        const extra = clauses.length > 0 ? ` AND ${clauses.join(" AND ")}` : "";

        return query(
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
             INNER JOIN sections sec
                ON sec.id = tsa.section_id AND sec.school_id = tsa.school_id
             INNER JOIN subjects sub
                ON sub.id = tsa.subject_id AND sub.school_id = tsa.school_id
             WHERE tsa.school_id = ?
               AND tsa.teacher_id = ?
               AND tsa.is_active = 1
               AND (tsa.start_date IS NULL OR tsa.start_date <= ?)
               AND (tsa.end_date IS NULL OR tsa.end_date >= ?)
               ${extra}
             ORDER BY sub.name ASC, sub.id ASC`,
            params
        );
    },

    async queryAuthorizedStudents({
        schoolId,
        teacherId,
        schoolDate,
        classId = null,
        sectionId = null,
        subjectId = null,
        academicYearId = null,
        status = "ACTIVE",
        gender = null,
        search = null,
        sortBy = "rollNumber",
        sortOrder = "asc",
        page = 1,
        limit = 20
    }) {
        const joins = [
            "INNER JOIN users u ON u.id = se.student_id AND u.school_id = se.school_id",
            "INNER JOIN sections sec ON sec.id = se.section_id AND sec.school_id = se.school_id",
            "INNER JOIN classes c ON c.id = sec.class_id AND c.school_id = sec.school_id",
            "INNER JOIN academic_years ay ON ay.id = se.academic_year_id AND ay.school_id = se.school_id",
            "INNER JOIN teacher_assignments ta ON ta.school_id = se.school_id AND ta.section_id = se.section_id AND ta.teacher_id = ? AND ta.is_active = 1 AND (ta.start_date IS NULL OR ta.start_date <= ?) AND (ta.end_date IS NULL OR ta.end_date >= ?)",
            "LEFT JOIN student_profiles sp ON sp.school_id = se.school_id AND sp.user_id = se.student_id"
        ];
        const params = [String(teacherId), schoolDate, schoolDate];

        if (subjectId) {
            joins.push(
                "INNER JOIN teacher_subject_assignments tsa ON tsa.school_id = se.school_id AND tsa.section_id = se.section_id AND tsa.teacher_id = ? AND tsa.subject_id = ? AND tsa.is_active = 1 AND (tsa.start_date IS NULL OR tsa.start_date <= ?) AND (tsa.end_date IS NULL OR tsa.end_date >= ?)"
            );
            params.push(String(teacherId), String(subjectId), schoolDate, schoolDate);
        }

        const where = [
            "se.school_id = ?",
            "u.role = 'STUDENT'",
            "u.is_active = 1"
        ];
        params.push(String(schoolId));

        if (status && status !== "ALL") {
            where.push("se.status = ?");
            params.push(status);
        }
        if (sectionId) {
            where.push("se.section_id = ?");
            params.push(String(sectionId));
        }
        if (classId) {
            where.push("sec.class_id = ?");
            params.push(String(classId));
        }
        if (academicYearId) {
            where.push("se.academic_year_id = ?");
            params.push(String(academicYearId));
        }
        if (gender) {
            where.push("sp.gender = ?");
            params.push(gender);
        }
        if (search) {
            const pattern = `%${escapeLikePattern(search)}%`;
            where.push("(u.name LIKE ? ESCAPE '\\\\' OR COALESCE(sp.admission_number, '') LIKE ? ESCAPE '\\\\' OR COALESCE(se.roll_number, '') LIKE ? ESCAPE '\\\\')");
            params.push(pattern, pattern, pattern);
        }

        const fromSql = `FROM student_enrollments se ${joins.join(" ")} WHERE ${where.join(" AND ")}`;

        const countRows = await query(
            `SELECT COUNT(DISTINCT se.student_id, sec.id, ay.id) AS total ${fromSql}`,
            params
        );
        const total = Number(countRows[0]?.total ?? 0);

        const sortExpr = SORT_COLUMN_MAP[sortBy] ?? SORT_COLUMN_MAP.rollNumber;
        const direction = sortOrder === "desc" ? "DESC" : "ASC";
        const offset = (page - 1) * limit;

        const rows = await query(
            `SELECT DISTINCT
                se.student_id AS studentId,
                sp.admission_number AS admissionNumber,
                se.roll_number AS rollNumber,
                u.name AS name,
                sp.gender AS gender,
                se.status AS enrollmentStatus,
                se.enrolled_at AS enrolledAt,
                sec.id AS sectionId,
                sec.name AS sectionName,
                c.id AS classId,
                c.name AS className,
                ay.id AS academicYearId,
                ay.name AS academicYearName
             ${fromSql}
             ORDER BY ${sortExpr} ${direction}, studentId ASC
             LIMIT ? OFFSET ?`,
            [...params, Number(limit), Number(offset)]
        );

        return { total, rows };
    },

    async getStudentProfileForTeacher({ schoolId, teacherId, studentId, schoolDate }) {
        const rows = await query(
            `SELECT
                u.id AS studentId,
                u.name AS name,
                sp.admission_number AS admissionNumber,
                se.roll_number AS rollNumber,
                sp.gender AS gender,
                sp.date_of_birth AS dateOfBirth,
                sp.blood_group AS bloodGroup,
                sp.guardian_name AS guardianName,
                sp.guardian_relationship AS guardianRelationship,
                sp.guardian_phone AS guardianPhone,
                sp.guardian_email AS guardianEmail,
                sp.emergency_contact AS emergencyContact,
                se.status AS enrollmentStatus,
                se.enrolled_at AS enrolledAt,
                sec.id AS sectionId,
                sec.name AS sectionName,
                c.id AS classId,
                c.name AS className,
                ay.id AS academicYearId,
                ay.name AS academicYearName
             FROM student_enrollments se
             INNER JOIN users u
                ON u.id = se.student_id AND u.school_id = se.school_id
             INNER JOIN sections sec
                ON sec.id = se.section_id AND sec.school_id = se.school_id
             INNER JOIN classes c
                ON c.id = sec.class_id AND c.school_id = sec.school_id
             INNER JOIN academic_years ay
                ON ay.id = se.academic_year_id AND ay.school_id = se.school_id
             INNER JOIN teacher_assignments ta
                ON ta.school_id = se.school_id
               AND ta.section_id = se.section_id
               AND ta.teacher_id = ?
               AND ta.is_active = 1
               AND (ta.start_date IS NULL OR ta.start_date <= ?)
               AND (ta.end_date IS NULL OR ta.end_date >= ?)
             LEFT JOIN student_profiles sp
                ON sp.school_id = se.school_id AND sp.user_id = se.student_id
             WHERE se.school_id = ?
               AND se.student_id = ?
               AND se.status = 'ACTIVE'
               AND ay.is_current = 1
               AND u.role = 'STUDENT'
               AND u.is_active = 1
             ORDER BY sec.id ASC
             LIMIT 1`,
            [String(teacherId), schoolDate, schoolDate, String(schoolId), String(studentId)]
        );
        return rows[0] ?? null;
    }
});

export const teacherClassesRepository = createTeacherClassesRepository();
