import crypto from "node:crypto";
import { executeMutation, executeQuery } from "../../../core/database/query.js";
import { getSchoolDate } from "../../../core/utils/date-timezone.js";

export const createAnalyticsRepository = (query = executeQuery, mutate = executeMutation) => ({
    async getSchoolContext(schoolId) {
        const rows = await query(
            `SELECT id, timezone
             FROM schools
             WHERE id = ? AND is_active = 1
             LIMIT 1`,
            [String(schoolId)]
        );
        return rows[0] ?? null;
    },

    async getAuthorizedSections(schoolId, teacherId, filters = {}) {
        const tz = (await this.getSchoolContext(schoolId))?.timezone ?? "Asia/Kolkata";
        const effectiveDate = getSchoolDate(tz);
        const where = [
            "ta.school_id = ?",
            "ta.teacher_id = ?",
            "ta.is_active = 1",
            "(ta.start_date IS NULL OR ta.start_date <= ?)",
            "(ta.end_date IS NULL OR ta.end_date >= ?)"
        ];
        const params = [String(schoolId), String(teacherId), effectiveDate, effectiveDate];

        if (filters.academicYearId) {
            where.push("sec.academic_year_id = ?");
            params.push(String(filters.academicYearId));
        } else {
            where.push("ay.is_current = 1");
        }
        if (filters.classId) {
            where.push("c.id = ?");
            params.push(String(filters.classId));
        }
        if (filters.sectionId) {
            where.push("sec.id = ?");
            params.push(String(filters.sectionId));
        }

        const rows = await query(
            `SELECT DISTINCT
                sec.id AS sectionId,
                sec.name AS sectionName,
                c.id AS classId,
                c.name AS className,
                c.display_order AS classDisplayOrder,
                sec.academic_year_id AS academicYearId,
                ay.name AS academicYearName
             FROM teacher_assignments ta
             INNER JOIN sections sec
                ON sec.id = ta.section_id AND sec.school_id = ta.school_id
             INNER JOIN classes c
                ON c.id = sec.class_id AND c.school_id = sec.school_id
             INNER JOIN academic_years ay
                ON ay.id = sec.academic_year_id AND ay.school_id = sec.school_id
             WHERE ${where.join(" AND ")}
             ORDER BY c.display_order ASC, c.name ASC, sec.name ASC`,
            params
        );
        return rows.map((r) => ({
            sectionId: String(r.sectionId),
            sectionName: r.sectionName,
            classId: String(r.classId),
            className: r.className,
            academicYearId: String(r.academicYearId),
            academicYearName: r.academicYearName
        }));
    },

    async findSectionInClass(schoolId, classId, sectionId) {
        const rows = await query(
            `SELECT sec.id AS sectionId, sec.name AS sectionName,
                    c.id AS classId, c.name AS className,
                    sec.academic_year_id AS academicYearId
             FROM sections sec
             INNER JOIN classes c ON c.id = sec.class_id AND c.school_id = sec.school_id
             WHERE sec.school_id = ? AND sec.class_id = ? AND sec.id = ?
             LIMIT 1`,
            [String(schoolId), String(classId), String(sectionId)]
        );
        return rows[0] ?? null;
    },

    async checkTeacherSectionAccess(schoolId, teacherId, sectionId) {
        const tz = (await this.getSchoolContext(schoolId))?.timezone ?? "Asia/Kolkata";
        const effectiveDate = getSchoolDate(tz);
        const rows = await query(
            `SELECT 1 AS ok
             FROM teacher_assignments ta
             WHERE ta.school_id = ?
               AND ta.teacher_id = ?
               AND ta.section_id = ?
               AND ta.is_active = 1
               AND (ta.start_date IS NULL OR ta.start_date <= ?)
               AND (ta.end_date IS NULL OR ta.end_date >= ?)
             LIMIT 1`,
            [String(schoolId), String(teacherId), String(sectionId), effectiveDate, effectiveDate]
        );
        if (rows.length > 0) return true;
        const hist = await query(
            `SELECT 1 AS ok
             FROM assessment_assignments aa
             WHERE aa.school_id = ? AND aa.teacher_id = ? AND aa.section_id = ?
             LIMIT 1`,
            [String(schoolId), String(teacherId), String(sectionId)]
        );
        return hist.length > 0;
    },

    async findStudentInSchool(schoolId, studentId) {
        const rows = await query(
            `SELECT u.id AS studentId, u.name AS studentName, sp.admission_number AS admissionNumber
             FROM users u
             LEFT JOIN student_profiles sp ON sp.user_id = u.id AND sp.school_id = u.school_id
             WHERE u.school_id = ? AND u.id = ? AND u.role = 'STUDENT'
             LIMIT 1`,
            [String(schoolId), String(studentId)]
        );
        return rows[0] ?? null;
    },

    async checkTeacherStudentAccess(schoolId, teacherId, studentId) {
        const tz = (await this.getSchoolContext(schoolId))?.timezone ?? "Asia/Kolkata";
        const effectiveDate = getSchoolDate(tz);
        const active = await query(
            `SELECT 1 AS ok
             FROM teacher_assignments ta
             INNER JOIN sections sec
                ON sec.id = ta.section_id AND sec.school_id = ta.school_id
             INNER JOIN student_enrollments se
                ON se.section_id = sec.id
               AND se.academic_year_id = sec.academic_year_id
               AND se.school_id = ta.school_id
             WHERE ta.school_id = ?
               AND ta.teacher_id = ?
               AND se.student_id = ?
               AND ta.is_active = 1
               AND se.status = 'ACTIVE'
               AND (ta.start_date IS NULL OR ta.start_date <= ?)
               AND (ta.end_date IS NULL OR ta.end_date >= ?)
             LIMIT 1`,
            [String(schoolId), String(teacherId), String(studentId), effectiveDate, effectiveDate]
        );
        if (active.length > 0) return true;

        const hist = await query(
            `SELECT 1 AS ok
             FROM assessment_attempts at1
             INNER JOIN assessment_assignments aa
                ON aa.id = at1.assignment_id AND aa.school_id = at1.school_id
             WHERE at1.school_id = ?
               AND at1.student_id = ?
               AND aa.teacher_id = ?
             LIMIT 1`,
            [String(schoolId), String(studentId), String(teacherId)]
        );
        return hist.length > 0;
    },

    async checkTeacherSubjectAccess(schoolId, teacherId, subjectId) {
        const rows = await query(
            `SELECT 1 AS ok
             FROM teacher_subject_assignments tsa
             WHERE tsa.school_id = ?
               AND tsa.teacher_id = ?
               AND tsa.subject_id = ?
               AND tsa.is_active = 1
             LIMIT 1`,
            [String(schoolId), String(teacherId), String(subjectId)]
        );
        if (rows.length > 0) return true;
        const hist = await query(
            `SELECT 1 AS ok
             FROM assessment_assignments aa
             WHERE aa.school_id = ? AND aa.teacher_id = ? AND aa.subject_id = ?
             LIMIT 1`,
            [String(schoolId), String(teacherId), String(subjectId)]
        );
        return hist.length > 0;
    },

    async findTopicInSchool(schoolId, topicId) {
        const rows = await query(
            `SELECT ct.id AS topicId, ct.title AS topicTitle,
                    cc.id AS chapterId, cc.title AS chapterTitle,
                    cu.id AS unitId, cu.title AS unitTitle, cu.subject_id AS subjectId
             FROM curriculum_topics ct
             INNER JOIN curriculum_chapters cc ON cc.id = ct.chapter_id AND cc.school_id = ct.school_id
             INNER JOIN curriculum_units cu ON cu.id = cc.unit_id AND cu.school_id = cc.school_id
             WHERE ct.school_id = ? AND ct.id = ?
             LIMIT 1`,
            [String(schoolId), String(topicId)]
        );
        return rows[0] ?? null;
    },

    async checkTeacherSubjectOrTopicAccess(schoolId, teacherId, subjectId, topicId) {
        const tz = (await this.getSchoolContext(schoolId))?.timezone ?? "Asia/Kolkata";
        const effectiveDate = getSchoolDate(tz);
        const rows = await query(
            `SELECT 1 AS ok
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
               AND tsa.subject_id = ?
               AND tsa.is_active = 1
               AND (tsa.start_date IS NULL OR tsa.start_date <= ?)
               AND (tsa.end_date IS NULL OR tsa.end_date >= ?)
             LIMIT 1`,
            [effectiveDate, effectiveDate, String(schoolId), String(teacherId), String(subjectId), effectiveDate, effectiveDate]
        );
        if (rows.length > 0) return true;
        const hist = await query(
            `SELECT 1 AS ok
             FROM assessment_assignments aa
             INNER JOIN assessment_version_questions avq
                ON avq.assessment_version_id = aa.assessment_version_id AND avq.school_id = aa.school_id
             INNER JOIN assessment_question_versions aqv
                ON aqv.id = avq.question_version_id AND aqv.school_id = avq.school_id
             WHERE aa.school_id = ? AND aa.teacher_id = ? AND aqv.topic_id = ?
             LIMIT 1`,
            [String(schoolId), String(teacherId), String(topicId)]
        );
        return hist.length > 0;
    },

    async findAssignmentForTeacher(schoolId, teacherId, assignmentId) {
        const rows = await query(
            `SELECT aa.id AS assignmentId, aa.public_id AS publicId, aa.teacher_id AS teacherId,
                    aa.class_id AS classId, c.name AS className,
                    aa.section_id AS sectionId, sec.name AS sectionName,
                    aa.subject_id AS subjectId, s.name AS subjectName,
                    aa.assessment_version_id AS assessmentVersionId,
                    av.title, av.assessment_type AS assessmentType, av.total_marks AS totalMarks,
                    aa.available_from AS availableFrom, aa.available_until AS availableUntil,
                    aa.assignment_status AS assignmentStatus
             FROM assessment_assignments aa
             INNER JOIN assessment_versions av
                ON av.id = aa.assessment_version_id AND av.school_id = aa.school_id
             INNER JOIN classes c ON c.id = aa.class_id AND c.school_id = aa.school_id
             INNER JOIN sections sec ON sec.id = aa.section_id AND sec.school_id = aa.school_id
             INNER JOIN subjects s ON s.id = aa.subject_id AND s.school_id = aa.school_id
             WHERE aa.school_id = ? AND aa.id = ?
             LIMIT 1`,
            [String(schoolId), String(assignmentId)]
        );
        return rows[0] ?? null;
    },

    async getAssessmentAggregateMetrics({
        schoolId,
        teacherId,
        sectionIds = null,
        filters = {},
        startUtc,
        endUtc,
        groupBySection = false
    }) {
        const where = [
            "aa.school_id = ?",
            "aa.teacher_id = ?",
            "aa.assignment_status <> 'CANCELLED'"
        ];
        const params = [String(schoolId), String(teacherId)];

        if (sectionIds && sectionIds.length > 0) {
            where.push(`aa.section_id IN (${sectionIds.map(() => "?").join(", ")})`);
            params.push(...sectionIds.map(String));
        }
        if (filters.academicYearId) {
            where.push("aa.academic_year_id = ?");
            params.push(String(filters.academicYearId));
        }
        if (filters.classId) {
            where.push("aa.class_id = ?");
            params.push(String(filters.classId));
        }
        if (filters.sectionId) {
            where.push("aa.section_id = ?");
            params.push(String(filters.sectionId));
        }
        if (filters.subjectId) {
            where.push("aa.subject_id = ?");
            params.push(String(filters.subjectId));
        }
        if (startUtc && endUtc) {
            where.push("aa.created_at BETWEEN ? AND ?");
            params.push(startUtc, endUtc);
        }

        const selectOuterGroup = groupBySection ? "aa_elig.sectionId," : "";
        const outerGroupSql = groupBySection ? "GROUP BY aa_elig.sectionId" : "";
        const selectSubGroup = groupBySection ? "aa.section_id AS sectionId," : "";
        const subGroupSql = groupBySection ? "GROUP BY aa.section_id" : "";

        // Denominator for completion: explicit assignment cohort when populated, else active section students.
        const completionRows = await query(
            `SELECT ${selectOuterGroup}
                COUNT(*) AS assignmentCount,
                COALESCE(SUM(aa_elig.eligibleCount), 0) AS eligibleAssignedCount
             FROM (
                SELECT
                    aa.id,
                    aa.section_id AS sectionId,
                    CASE
                        WHEN COALESCE(elig.cnt, 0) > 0 THEN elig.cnt
                        ELSE COALESCE(enr.cnt, 0)
                    END AS eligibleCount
                FROM assessment_assignments aa
                LEFT JOIN (
                    SELECT assignment_id, COUNT(DISTINCT student_id) AS cnt
                    FROM assessment_assignment_students
                    WHERE school_id = ? AND eligibility_status = 'ELIGIBLE'
                    GROUP BY assignment_id
                ) elig ON elig.assignment_id = aa.id
                LEFT JOIN (
                    SELECT section_id, academic_year_id, COUNT(DISTINCT student_id) AS cnt
                    FROM student_enrollments
                    WHERE school_id = ? AND status = 'ACTIVE'
                    GROUP BY section_id, academic_year_id
                ) enr ON enr.section_id = aa.section_id AND enr.academic_year_id = aa.academic_year_id
                WHERE ${where.join(" AND ")}
             ) aa_elig
             ${outerGroupSql}`,
            [String(schoolId), String(schoolId), ...params]
        );

        const submissionRows = await query(
            `SELECT ${selectSubGroup}
                COUNT(DISTINCT CASE WHEN at1.attempt_status IN ('SUBMITTED', 'AUTO_GRADED', 'PENDING_MANUAL_GRADING', 'GRADED') THEN CONCAT(aa.id, ':', at1.student_id) END) AS submittedStudentsCount,
                COUNT(DISTINCT CASE WHEN ares.result_status IN ('GRADED', 'RELEASED') THEN at1.id END) AS evaluatedAttemptCount,
                SUM(CASE WHEN ares.result_status IN ('GRADED', 'RELEASED') THEN ares.marks_awarded ELSE 0 END) AS totalMarksAwarded,
                SUM(CASE WHEN ares.result_status IN ('GRADED', 'RELEASED') THEN ares.total_marks ELSE 0 END) AS totalPossibleMarks
             FROM assessment_assignments aa
             LEFT JOIN assessment_attempts at1
                ON at1.assignment_id = aa.id
               AND at1.school_id = aa.school_id
               AND at1.attempt_status IN ('SUBMITTED', 'AUTO_GRADED', 'PENDING_MANUAL_GRADING', 'GRADED')
             LEFT JOIN assessment_results ares
                ON ares.attempt_id = at1.id
               AND ares.school_id = at1.school_id
             WHERE ${where.join(" AND ")}
             ${subGroupSql}`,
            params
        );

        return { completionRows, submissionRows };
    },

    async getLessonDeliveryStats({ schoolId, teacherId, filters = {}, startUtc, endUtc }) {
        const where = [
            "ls.school_id = ?",
            "ls.teacher_id = ?",
            "ls.schedule_status <> 'CANCELLED'"
        ];
        const params = [String(schoolId), String(teacherId)];
        if (filters.classId) {
            where.push("ls.class_id = ?");
            params.push(String(filters.classId));
        }
        if (filters.sectionId) {
            where.push("ls.section_id = ?");
            params.push(String(filters.sectionId));
        }
        if (filters.subjectId) {
            where.push("ls.subject_id = ?");
            params.push(String(filters.subjectId));
        }
        if (startUtc && endUtc) {
            where.push("ls.starts_at BETWEEN ? AND ?");
            params.push(startUtc, endUtc);
        }

        const rows = await query(
            `SELECT
                COUNT(*) AS totalScheduled,
                SUM(CASE WHEN ls.schedule_status = 'COMPLETED' OR EXISTS (
                    SELECT 1 FROM classroom_sessions cs
                    WHERE cs.school_id = ls.school_id
                      AND cs.lesson_schedule_id = ls.id
                      AND cs.session_status = 'COMPLETED'
                ) THEN 1 ELSE 0 END) AS deliveredCount
             FROM lesson_schedules ls
             WHERE ${where.join(" AND ")}`,
            params
        );
        return {
            totalScheduled: Number(rows[0]?.totalScheduled ?? 0),
            deliveredCount: Number(rows[0]?.deliveredCount ?? 0)
        };
    },

    async getParticipationStats({ schoolId, teacherId, filters = {}, startUtc, endUtc, studentId = null }) {
        const where = [
            "cs.school_id = ?",
            "cs.teacher_id = ?",
            "cs.session_status IN ('LIVE', 'RECONNECTING', 'COMPLETED')"
        ];
        const params = [String(schoolId), String(teacherId)];

        if (filters.classId) {
            where.push("cs.class_id = ?");
            params.push(String(filters.classId));
        }
        if (filters.sectionId) {
            where.push("cs.section_id = ?");
            params.push(String(filters.sectionId));
        }
        if (filters.subjectId) {
            where.push("cs.subject_id = ?");
            params.push(String(filters.subjectId));
        }
        if (startUtc && endUtc) {
            where.push("COALESCE(cs.actual_started_at, cs.scheduled_start_at, cs.created_at) BETWEEN ? AND ?");
            params.push(startUtc, endUtc);
        }

        const studentPartFilter = studentId ? " AND csp.user_id = ?" : "";
        const studentRespFilter = studentId ? " AND car.student_id = ?" : "";
        const extraParams = studentId ? [String(studentId)] : [];

        const rows = await query(
            `SELECT
                (
                    SELECT COUNT(DISTINCT CONCAT(cai.id, ':', csp.user_id))
                    FROM classroom_sessions cs
                    INNER JOIN classroom_activity_instances cai
                        ON cai.session_id = cs.id AND cai.school_id = cs.school_id
                    INNER JOIN classroom_session_participants csp
                        ON csp.session_id = cs.id
                       AND csp.school_id = cs.school_id
                       AND csp.participant_role = 'STUDENT'
                       AND csp.participant_status IN ('JOINED', 'LEFT')
                    WHERE ${where.join(" AND ")}${studentPartFilter}
                ) AS eligibleActivityOpportunities,
                (
                    SELECT COUNT(DISTINCT CONCAT(car.activity_instance_id, ':', car.student_id))
                    FROM classroom_sessions cs
                    INNER JOIN classroom_activity_instances cai
                        ON cai.session_id = cs.id AND cai.school_id = cs.school_id
                    INNER JOIN classroom_activity_responses car
                        ON car.activity_instance_id = cai.id AND car.school_id = cai.school_id
                    WHERE ${where.join(" AND ")}${studentRespFilter}
                ) AS deduplicatedResponses`,
            [...params, ...extraParams, ...params, ...extraParams]
        );

        return {
            eligibleOpportunities: Number(rows[0]?.eligibleActivityOpportunities ?? 0),
            deduplicatedResponses: Number(rows[0]?.deduplicatedResponses ?? 0)
        };
    },

    async listSectionStudentsMetrics({ schoolId, teacherId, sectionId, filters = {}, startUtc, endUtc, offset, limit }) {
        const enrollRows = await query(
            `SELECT u.id AS studentId, u.name AS studentName, se.roll_number AS rollNumber
             FROM student_enrollments se
             INNER JOIN sections sec
                ON sec.id = se.section_id AND sec.academic_year_id = se.academic_year_id AND sec.school_id = se.school_id
             INNER JOIN users u
                ON u.id = se.student_id AND u.school_id = se.school_id AND u.role = 'STUDENT' AND u.is_active = 1
             WHERE se.school_id = ? AND se.section_id = ? AND se.status = 'ACTIVE'
             ORDER BY CASE WHEN se.roll_number IS NULL THEN 1 ELSE 0 END ASC, LPAD(COALESCE(se.roll_number, ''), 12, '0') ASC, u.name ASC
             LIMIT ? OFFSET ?`,
            [String(schoolId), String(sectionId), Number(limit), Number(offset)]
        );
        const totalRows = await query(
            `SELECT COUNT(*) AS total
             FROM student_enrollments se
             INNER JOIN sections sec
                ON sec.id = se.section_id AND sec.academic_year_id = se.academic_year_id AND sec.school_id = se.school_id
             INNER JOIN users u
                ON u.id = se.student_id AND u.school_id = se.school_id AND u.role = 'STUDENT' AND u.is_active = 1
             WHERE se.school_id = ? AND se.section_id = ? AND se.status = 'ACTIVE'`,
            [String(schoolId), String(sectionId)]
        );

        const studentIds = enrollRows.map((r) => String(r.studentId));
        if (studentIds.length === 0) {
            return { rows: [], total: Number(totalRows[0]?.total ?? 0) };
        }

        const aaWhere = [
            "aa.school_id = ?",
            "aa.teacher_id = ?",
            "aa.section_id = ?",
            "aa.assignment_status <> 'CANCELLED'"
        ];
        const aaParams = [String(schoolId), String(teacherId), String(sectionId)];
        if (filters.subjectId) {
            aaWhere.push("aa.subject_id = ?");
            aaParams.push(String(filters.subjectId));
        }
        if (startUtc && endUtc) {
            aaWhere.push("aa.created_at BETWEEN ? AND ?");
            aaParams.push(startUtc, endUtc);
        }

        const totalAssignmentsRows = await query(
            `SELECT COUNT(*) AS totalAssignments FROM assessment_assignments aa WHERE ${aaWhere.join(" AND ")}`,
            aaParams
        );
        const totalAssignments = Number(totalAssignmentsRows[0]?.totalAssignments ?? 0);

        const scoreRows = await query(
            `SELECT
                at1.student_id AS studentId,
                COUNT(DISTINCT CASE WHEN at1.attempt_status IN ('SUBMITTED', 'AUTO_GRADED', 'PENDING_MANUAL_GRADING', 'GRADED') THEN aa.id END) AS submittedCount,
                COUNT(DISTINCT CASE WHEN ares.result_status IN ('GRADED', 'RELEASED') THEN at1.id END) AS evaluatedAttempts,
                SUM(CASE WHEN ares.result_status IN ('GRADED', 'RELEASED') THEN ares.marks_awarded ELSE 0 END) AS marksAwarded,
                SUM(CASE WHEN ares.result_status IN ('GRADED', 'RELEASED') THEN ares.total_marks ELSE 0 END) AS totalMarks
             FROM assessment_assignments aa
             INNER JOIN assessment_attempts at1
                ON at1.assignment_id = aa.id AND at1.school_id = aa.school_id
             LEFT JOIN assessment_results ares
                ON ares.attempt_id = at1.id AND ares.school_id = at1.school_id
             WHERE ${aaWhere.join(" AND ")}
               AND at1.student_id IN (${studentIds.map(() => "?").join(", ")})
             GROUP BY at1.student_id`,
            [...aaParams, ...studentIds]
        );
        const scoreMap = new Map(scoreRows.map((r) => [String(r.studentId), r]));

        const partWhere = [
            "cs.school_id = ?",
            "cs.teacher_id = ?",
            "cs.section_id = ?",
            "cs.session_status IN ('LIVE', 'RECONNECTING', 'COMPLETED')",
            `csp.user_id IN (${studentIds.map(() => "?").join(", ")})`
        ];
        const partParams = [String(schoolId), String(teacherId), String(sectionId), ...studentIds];
        if (startUtc && endUtc) {
            partWhere.push("COALESCE(cs.actual_started_at, cs.created_at) BETWEEN ? AND ?");
            partParams.push(startUtc, endUtc);
        }
        const partRows = await query(
            `SELECT
                csp.user_id AS studentId,
                COUNT(DISTINCT cai.id) AS opportunities,
                COUNT(DISTINCT car.activity_instance_id) AS responses
             FROM classroom_sessions cs
             INNER JOIN classroom_activity_instances cai
                ON cai.session_id = cs.id AND cai.school_id = cs.school_id
             INNER JOIN classroom_session_participants csp
                ON csp.session_id = cs.id AND csp.school_id = csp.school_id
               AND csp.participant_role = 'STUDENT' AND csp.participant_status IN ('JOINED', 'LEFT')
             LEFT JOIN classroom_activity_responses car
                ON car.activity_instance_id = cai.id AND car.school_id = cai.school_id AND car.student_id = csp.user_id
             WHERE ${partWhere.join(" AND ")}
             GROUP BY csp.user_id`,
            partParams
        );
        const partMap = new Map(partRows.map((r) => [String(r.studentId), r]));

        return {
            rows: enrollRows.map((r) => ({
                studentId: String(r.studentId),
                studentName: r.studentName,
                rollNumber: r.rollNumber ?? null,
                assignedCount: totalAssignments,
                score: scoreMap.get(String(r.studentId)) ?? null,
                participation: partMap.get(String(r.studentId)) ?? null
            })),
            total: Number(totalRows[0]?.total ?? 0)
        };
    },

    async getStudentTopicPerformance({ schoolId, teacherId, studentId = null, filters = {}, startUtc, endUtc }) {
        const where = [
            "aa.school_id = ?",
            "aa.teacher_id = ?",
            "aa.assignment_status <> 'CANCELLED'",
            "ares.result_status IN ('GRADED', 'RELEASED')",
            "aqv.topic_id IS NOT NULL"
        ];
        const params = [String(schoolId), String(teacherId)];

        if (studentId) {
            where.push("at1.student_id = ?");
            params.push(String(studentId));
        }
        if (filters.academicYearId) {
            where.push("aa.academic_year_id = ?");
            params.push(String(filters.academicYearId));
        }
        if (filters.classId) {
            where.push("aa.class_id = ?");
            params.push(String(filters.classId));
        }
        if (filters.sectionId) {
            where.push("aa.section_id = ?");
            params.push(String(filters.sectionId));
        }
        if (filters.subjectId) {
            where.push("aa.subject_id = ?");
            params.push(String(filters.subjectId));
        }
        if (filters.topicId) {
            where.push("aqv.topic_id = ?");
            params.push(String(filters.topicId));
        }
        if (startUtc && endUtc) {
            where.push("COALESCE(at1.submitted_at, at1.created_at) BETWEEN ? AND ?");
            params.push(startUtc, endUtc);
        }

        const rows = await query(
            `SELECT
                ct.id AS topicId,
                ct.title AS topicTitle,
                cc.title AS chapterTitle,
                cu.title AS unitTitle,
                cu.subject_id AS subjectId,
                COUNT(DISTINCT ar.id) AS sampleResponses,
                COUNT(DISTINCT at1.student_id) AS distinctStudents,
                SUM(COALESCE(ar.final_score, ar.manual_score, ar.auto_score, 0)) AS awardedMarks,
                SUM(COALESCE(avq.marks_override, aqv.marks, 0)) AS possibleMarks
             FROM assessment_attempts at1
             INNER JOIN assessment_assignments aa
                ON aa.id = at1.assignment_id AND aa.school_id = at1.school_id
             INNER JOIN assessment_results ares
                ON ares.attempt_id = at1.id AND ares.school_id = at1.school_id
             INNER JOIN assessment_responses ar
                ON ar.attempt_id = at1.id AND ar.school_id = at1.school_id
             INNER JOIN assessment_question_versions aqv
                ON aqv.id = ar.question_version_id AND aqv.school_id = ar.school_id
             LEFT JOIN assessment_version_questions avq
                ON avq.assessment_version_id = aa.assessment_version_id
               AND avq.question_version_id = aqv.id
               AND avq.school_id = aa.school_id
             INNER JOIN curriculum_topics ct
                ON ct.id = aqv.topic_id AND ct.school_id = aqv.school_id
             INNER JOIN curriculum_chapters cc
                ON cc.id = ct.chapter_id AND cc.school_id = ct.school_id
             INNER JOIN curriculum_units cu
                ON cu.id = cc.unit_id AND cu.school_id = cc.school_id
             WHERE ${where.join(" AND ")}
             GROUP BY ct.id, ct.title, cc.title, cu.title, cu.subject_id
             ORDER BY ct.title ASC`,
            params
        );

        return rows.map((r) => ({
            topicId: String(r.topicId),
            topicTitle: r.topicTitle,
            chapterTitle: r.chapterTitle,
            unitTitle: r.unitTitle,
            subjectId: String(r.subjectId),
            sampleResponses: Number(r.sampleResponses ?? 0),
            distinctStudents: Number(r.distinctStudents ?? 0),
            awardedMarks: Number(r.awardedMarks ?? 0),
            possibleMarks: Number(r.possibleMarks ?? 0)
        }));
    },

    async getTopicDrilldownStudents({ schoolId, teacherId, topicId, filters = {}, startUtc, endUtc }) {
        const where = [
            "aa.school_id = ?",
            "aa.teacher_id = ?",
            "aa.assignment_status <> 'CANCELLED'",
            "ares.result_status IN ('GRADED', 'RELEASED')",
            "aqv.topic_id = ?"
        ];
        const params = [String(schoolId), String(teacherId), String(topicId)];
        if (filters.sectionId) {
            where.push("aa.section_id = ?");
            params.push(String(filters.sectionId));
        }
        if (startUtc && endUtc) {
            where.push("COALESCE(at1.submitted_at, at1.created_at) BETWEEN ? AND ?");
            params.push(startUtc, endUtc);
        }

        const rows = await query(
            `SELECT
                u.id AS studentId,
                u.name AS studentName,
                COUNT(DISTINCT ar.id) AS sampleResponses,
                SUM(COALESCE(ar.final_score, ar.manual_score, ar.auto_score, 0)) AS awardedMarks,
                SUM(COALESCE(avq.marks_override, aqv.marks, 0)) AS possibleMarks
             FROM assessment_attempts at1
             INNER JOIN assessment_assignments aa
                ON aa.id = at1.assignment_id AND aa.school_id = at1.school_id
             INNER JOIN assessment_results ares
                ON ares.attempt_id = at1.id AND ares.school_id = at1.school_id
             INNER JOIN assessment_responses ar
                ON ar.attempt_id = at1.id AND ar.school_id = at1.school_id
             INNER JOIN assessment_question_versions aqv
                ON aqv.id = ar.question_version_id AND aqv.school_id = ar.school_id
             LEFT JOIN assessment_version_questions avq
                ON avq.assessment_version_id = aa.assessment_version_id
               AND avq.question_version_id = aqv.id
               AND avq.school_id = aa.school_id
             INNER JOIN users u ON u.id = at1.student_id AND u.school_id = at1.school_id
             WHERE ${where.join(" AND ")}
             GROUP BY u.id, u.name
             ORDER BY u.name ASC`,
            params
        );
        return rows.map((r) => ({
            studentId: String(r.studentId),
            studentName: r.studentName,
            sampleResponses: Number(r.sampleResponses ?? 0),
            awardedMarks: Number(r.awardedMarks ?? 0),
            possibleMarks: Number(r.possibleMarks ?? 0)
        }));
    },

    async getStudentAssessmentHistory({ schoolId, teacherId, studentId, filters = {}, startUtc, endUtc }) {
        const where = [
            "at1.school_id = ?",
            "at1.student_id = ?",
            "aa.teacher_id = ?",
            "at1.attempt_status <> 'VOIDED'"
        ];
        const params = [String(schoolId), String(studentId), String(teacherId)];
        if (filters.subjectId) {
            where.push("aa.subject_id = ?");
            params.push(String(filters.subjectId));
        }
        if (startUtc && endUtc) {
            where.push("COALESCE(at1.submitted_at, at1.created_at) BETWEEN ? AND ?");
            params.push(startUtc, endUtc);
        }

        const rows = await query(
            `SELECT
                aa.id AS assignmentId,
                av.title,
                av.assessment_type AS assessmentType,
                s.name AS subjectName,
                at1.id AS attemptId,
                at1.attempt_status AS attemptStatus,
                at1.submitted_at AS submittedAt,
                ares.total_marks AS totalMarks,
                ares.marks_awarded AS marksAwarded,
                ares.percentage,
                ares.grade_label AS gradeLabel,
                ares.result_status AS resultStatus
             FROM assessment_attempts at1
             INNER JOIN assessment_assignments aa ON aa.id = at1.assignment_id AND aa.school_id = at1.school_id
             INNER JOIN assessment_versions av ON av.id = aa.assessment_version_id AND av.school_id = aa.school_id
             INNER JOIN subjects s ON s.id = aa.subject_id AND s.school_id = aa.school_id
             LEFT JOIN assessment_results ares ON ares.attempt_id = at1.id AND ares.school_id = at1.school_id
             WHERE ${where.join(" AND ")}
             ORDER BY COALESCE(at1.submitted_at, at1.created_at) DESC, at1.id DESC
             LIMIT 50`,
            params
        );
        return rows.map((r) => ({
            assignmentId: String(r.assignmentId),
            attemptId: String(r.attemptId),
            title: r.title,
            assessmentType: r.assessmentType,
            subjectName: r.subjectName,
            attemptStatus: r.attemptStatus,
            submittedAt: r.submittedAt ? new Date(r.submittedAt).toISOString() : null,
            totalMarks: r.totalMarks !== null ? Number(r.totalMarks) : null,
            marksAwarded: r.marksAwarded !== null ? Number(r.marksAwarded) : null,
            percentage: r.percentage !== null ? Number(r.percentage) : null,
            gradeLabel: r.gradeLabel ?? null,
            resultStatus: r.resultStatus ?? null
        }));
    },

    async listAssignmentsAnalytics({ schoolId, teacherId, filters = {}, startUtc, endUtc, offset = 0, limit = 20 }) {
        const where = [
            "aa.school_id = ?",
            "aa.teacher_id = ?",
            "aa.assignment_status <> 'CANCELLED'"
        ];
        const params = [String(schoolId), String(teacherId)];
        if (filters.academicYearId) {
            where.push("aa.academic_year_id = ?");
            params.push(String(filters.academicYearId));
        }
        if (filters.classId) {
            where.push("aa.class_id = ?");
            params.push(String(filters.classId));
        }
        if (filters.sectionId) {
            where.push("aa.section_id = ?");
            params.push(String(filters.sectionId));
        }
        if (filters.subjectId) {
            where.push("aa.subject_id = ?");
            params.push(String(filters.subjectId));
        }
        if (startUtc && endUtc) {
            where.push("aa.created_at BETWEEN ? AND ?");
            params.push(startUtc, endUtc);
        }

        const whereSql = where.join(" AND ");
        const countRows = await query(`SELECT COUNT(*) AS total FROM assessment_assignments aa WHERE ${whereSql}`, params);
        const rows = await query(
            `SELECT
                aa.id AS assignmentId,
                aa.public_id AS publicId,
                av.title,
                av.assessment_type AS assessmentType,
                av.total_marks AS totalMarks,
                c.id AS classId,
                c.name AS className,
                sec.id AS sectionId,
                sec.name AS sectionName,
                s.id AS subjectId,
                s.name AS subjectName,
                aa.assignment_status AS assignmentStatus,
                aa.available_until AS availableUntil,
                COALESCE(
                    NULLIF((SELECT COUNT(DISTINCT aas.student_id)
                            FROM assessment_assignment_students aas
                            WHERE aas.school_id = aa.school_id AND aas.assignment_id = aa.id AND aas.eligibility_status = 'ELIGIBLE'), 0),
                    (SELECT COUNT(DISTINCT se.student_id)
                     FROM student_enrollments se
                     WHERE se.school_id = aa.school_id AND se.section_id = aa.section_id AND se.academic_year_id = aa.academic_year_id AND se.status = 'ACTIVE')
                ) AS eligibleCount,
                COUNT(DISTINCT CASE WHEN at1.attempt_status IN ('SUBMITTED','AUTO_GRADED','PENDING_MANUAL_GRADING','GRADED') THEN at1.student_id END) AS submittedCount,
                COUNT(DISTINCT CASE WHEN ares.result_status IN ('GRADED','RELEASED') THEN at1.id END) AS evaluatedCount,
                SUM(CASE WHEN ares.result_status IN ('GRADED','RELEASED') THEN ares.marks_awarded ELSE 0 END) AS awardedSum,
                SUM(CASE WHEN ares.result_status IN ('GRADED','RELEASED') THEN ares.total_marks ELSE 0 END) AS possibleSum,
                SUM(CASE WHEN ares.result_status IN ('GRADED','RELEASED') AND ares.percentage >= 90 THEN 1 ELSE 0 END) AS band90Plus,
                SUM(CASE WHEN ares.result_status IN ('GRADED','RELEASED') AND ares.percentage >= 75 AND ares.percentage < 90 THEN 1 ELSE 0 END) AS band75To89,
                SUM(CASE WHEN ares.result_status IN ('GRADED','RELEASED') AND ares.percentage >= 50 AND ares.percentage < 75 THEN 1 ELSE 0 END) AS band50To74,
                SUM(CASE WHEN ares.result_status IN ('GRADED','RELEASED') AND ares.percentage < 50 THEN 1 ELSE 0 END) AS bandBelow50
             FROM assessment_assignments aa
             INNER JOIN assessment_versions av ON av.id = aa.assessment_version_id AND av.school_id = aa.school_id
             INNER JOIN classes c ON c.id = aa.class_id AND c.school_id = aa.school_id
             INNER JOIN sections sec ON sec.id = aa.section_id AND sec.school_id = aa.school_id
             INNER JOIN subjects s ON s.id = aa.subject_id AND s.school_id = aa.school_id
             LEFT JOIN assessment_attempts at1 ON at1.assignment_id = aa.id AND at1.school_id = aa.school_id AND at1.attempt_status <> 'VOIDED'
             LEFT JOIN assessment_results ares ON ares.attempt_id = at1.id AND ares.school_id = at1.school_id
             WHERE ${whereSql}
             GROUP BY aa.id, aa.public_id, av.title, av.assessment_type, av.total_marks, c.id, c.name, sec.id, sec.name, s.id, s.name, aa.assignment_status, aa.available_until
             ORDER BY aa.created_at DESC, aa.id DESC
             LIMIT ? OFFSET ?`,
            [...params, Number(limit), Number(offset)]
        );

        return { rows, total: Number(countRows[0]?.total ?? 0) };
    },

    async getAssignmentQuestionBreakdown({ schoolId, assignmentId, startUtc = null, endUtc = null }) {
        const attemptDateFilter = startUtc && endUtc ? "AND COALESCE(at1.submitted_at, at1.created_at) BETWEEN ? AND ?" : "";
        const params = [String(schoolId), String(assignmentId)];
        if (startUtc && endUtc) {
            params.unshift(startUtc, endUtc);
        }
        const rows = await query(
            `SELECT
                avq.question_version_id AS questionVersionId,
                avq.sort_order AS sortOrder,
                aqv.question_type AS questionType,
                aqv.topic_id AS topicId,
                ct.title AS topicTitle,
                COALESCE(avq.marks_override, aqv.marks, 0) AS maxMarks,
                COUNT(DISTINCT CASE WHEN ares.result_status IN ('GRADED','RELEASED') THEN ar.id END) AS evaluatedResponses,
                SUM(CASE WHEN ares.result_status IN ('GRADED','RELEASED') THEN COALESCE(ar.final_score, ar.manual_score, ar.auto_score, 0) ELSE 0 END) AS awardedSum
             FROM assessment_assignments aa
             INNER JOIN assessment_version_questions avq
                ON avq.assessment_version_id = aa.assessment_version_id AND avq.school_id = aa.school_id
             INNER JOIN assessment_question_versions aqv
                ON aqv.id = avq.question_version_id AND aqv.school_id = avq.school_id
             LEFT JOIN curriculum_topics ct
                ON ct.id = aqv.topic_id AND ct.school_id = aqv.school_id
             LEFT JOIN assessment_attempts at1
                ON at1.assignment_id = aa.id AND at1.school_id = aa.school_id
               AND at1.attempt_status IN ('AUTO_GRADED', 'GRADED', 'SUBMITTED', 'PENDING_MANUAL_GRADING')
               ${attemptDateFilter}
             LEFT JOIN assessment_results ares
                ON ares.attempt_id = at1.id AND ares.school_id = at1.school_id
             LEFT JOIN assessment_responses ar
                ON ar.attempt_id = at1.id AND ar.question_version_id = avq.question_version_id AND ar.school_id = at1.school_id
             WHERE aa.school_id = ? AND aa.id = ?
             GROUP BY avq.question_version_id, avq.sort_order, aqv.question_type, aqv.topic_id, ct.title, avq.marks_override, aqv.marks
             ORDER BY avq.sort_order ASC`,
            params
        );
        return rows.map((r) => ({
            questionVersionId: String(r.questionVersionId),
            sortOrder: Number(r.sortOrder),
            questionType: r.questionType,
            topicId: r.topicId ? String(r.topicId) : null,
            topicTitle: r.topicTitle ?? null,
            maxMarks: Number(r.maxMarks ?? 0),
            evaluatedResponses: Number(r.evaluatedResponses ?? 0),
            awardedSum: Number(r.awardedSum ?? 0)
        }));
    },

    async getStudentNeedsReviewCandidates({ schoolId, teacherId, filters = {}, startUtc, endUtc }) {
        const where = [
            "aa.school_id = ?",
            "aa.teacher_id = ?",
            "aa.assignment_status <> 'CANCELLED'",
            "ares.result_status IN ('GRADED', 'RELEASED')"
        ];
        const params = [String(schoolId), String(teacherId)];
        if (filters.classId) {
            where.push("aa.class_id = ?");
            params.push(String(filters.classId));
        }
        if (filters.sectionId) {
            where.push("aa.section_id = ?");
            params.push(String(filters.sectionId));
        }
        if (filters.subjectId) {
            where.push("aa.subject_id = ?");
            params.push(String(filters.subjectId));
        }
        if (startUtc && endUtc) {
            where.push("COALESCE(at1.submitted_at, at1.created_at) BETWEEN ? AND ?");
            params.push(startUtc, endUtc);
        }

        const rows = await query(
            `SELECT
                u.id AS studentId,
                u.name AS studentName,
                sec.id AS sectionId,
                sec.name AS sectionName,
                c.name AS className,
                COUNT(DISTINCT at1.id) AS evaluatedAttempts,
                SUM(ares.marks_awarded) AS awardedSum,
                SUM(ares.total_marks) AS possibleSum
             FROM assessment_attempts at1
             INNER JOIN assessment_assignments aa ON aa.id = at1.assignment_id AND aa.school_id = at1.school_id
             INNER JOIN assessment_results ares ON ares.attempt_id = at1.id AND ares.school_id = at1.school_id
             INNER JOIN sections sec ON sec.id = aa.section_id AND sec.school_id = aa.school_id
             INNER JOIN classes c ON c.id = sec.class_id AND c.school_id = sec.school_id
             INNER JOIN users u ON u.id = at1.student_id AND u.school_id = at1.school_id
             WHERE ${where.join(" AND ")}
             GROUP BY u.id, u.name, sec.id, sec.name, c.name
             HAVING possibleSum > 0 AND (awardedSum / possibleSum) * 100 < 50
             ORDER BY (awardedSum / possibleSum) ASC, u.name ASC
             LIMIT 50`,
            params
        );
        return rows.map((r) => ({
            studentId: String(r.studentId),
            studentName: r.studentName,
            sectionId: String(r.sectionId),
            sectionName: r.sectionName,
            className: r.className,
            evaluatedAttempts: Number(r.evaluatedAttempts ?? 0),
            awardedSum: Number(r.awardedSum ?? 0),
            possibleSum: Number(r.possibleSum ?? 0)
        }));
    },

    async getTrendSeriesRows({ schoolId, teacherId, filters = {}, startUtc, endUtc, granularity = "WEEKLY" }) {
        const where = [
            "aa.school_id = ?",
            "aa.teacher_id = ?",
            "aa.assignment_status <> 'CANCELLED'"
        ];
        const params = [String(schoolId), String(teacherId)];
        if (filters.classId) {
            where.push("aa.class_id = ?");
            params.push(String(filters.classId));
        }
        if (filters.sectionId) {
            where.push("aa.section_id = ?");
            params.push(String(filters.sectionId));
        }
        if (filters.subjectId) {
            where.push("aa.subject_id = ?");
            params.push(String(filters.subjectId));
        }
        if (startUtc && endUtc) {
            where.push("COALESCE(at1.submitted_at, aa.created_at) BETWEEN ? AND ?");
            params.push(startUtc, endUtc);
        }

        const bucketExpr = granularity === "MONTHLY"
            ? "DATE_FORMAT(COALESCE(at1.submitted_at, aa.created_at), '%Y-%m')"
            : "DATE_FORMAT(DATE_SUB(DATE(COALESCE(at1.submitted_at, aa.created_at)), INTERVAL WEEKDAY(COALESCE(at1.submitted_at, aa.created_at)) DAY), '%Y-%m-%d')";

        return query(
            `SELECT
                ${bucketExpr} AS periodBucket,
                COUNT(DISTINCT CASE WHEN ares.result_status IN ('GRADED','RELEASED') THEN at1.id END) AS evaluatedAttempts,
                COUNT(DISTINCT CASE WHEN at1.attempt_status IN ('SUBMITTED','AUTO_GRADED','PENDING_MANUAL_GRADING','GRADED') THEN CONCAT(aa.id, ':', at1.student_id) END) AS submittedCount,
                SUM(CASE WHEN ares.result_status IN ('GRADED','RELEASED') THEN ares.marks_awarded ELSE 0 END) AS awardedSum,
                SUM(CASE WHEN ares.result_status IN ('GRADED','RELEASED') THEN ares.total_marks ELSE 0 END) AS possibleSum
             FROM assessment_assignments aa
             LEFT JOIN assessment_attempts at1
                ON at1.assignment_id = aa.id AND at1.school_id = aa.school_id AND at1.attempt_status <> 'VOIDED'
             LEFT JOIN assessment_results ares
                ON ares.attempt_id = at1.id AND ares.school_id = at1.school_id
             WHERE ${where.join(" AND ")}
             GROUP BY periodBucket
             ORDER BY periodBucket ASC`,
            params
        );
    },

    async getDataSourceFreshness(schoolId, teacherId) {
        const [assRows, sessRows, studioRows, schRows] = await Promise.all([
            query(`SELECT COUNT(*) AS cnt, MAX(at1.updated_at) AS latestAt FROM assessment_attempts at1 INNER JOIN assessment_assignments aa ON aa.id = at1.assignment_id AND aa.school_id = at1.school_id WHERE aa.school_id = ? AND aa.teacher_id = ?`, [String(schoolId), String(teacherId)]),
            query(`SELECT COUNT(*) AS cnt, MAX(updated_at) AS latestAt FROM classroom_sessions WHERE school_id = ? AND teacher_id = ?`, [String(schoolId), String(teacherId)]),
            query(`SELECT COUNT(*) AS cnt, MAX(updated_at) AS latestAt FROM lessons WHERE school_id = ? AND created_by = ? AND status = 'ACTIVE'`, [String(schoolId), String(teacherId)]),
            query(`SELECT COUNT(*) AS cnt, MAX(updated_at) AS latestAt FROM lesson_schedules WHERE school_id = ? AND teacher_id = ? AND schedule_status <> 'CANCELLED'`, [String(schoolId), String(teacherId)])
        ]);
        return {
            assessments: {
                recordCount: Number(assRows[0]?.cnt ?? 0),
                latestAt: assRows[0]?.latestAt ? new Date(assRows[0].latestAt).toISOString() : null
            },
            liveClassroom: {
                recordCount: Number(sessRows[0]?.cnt ?? 0),
                latestAt: sessRows[0]?.latestAt ? new Date(sessRows[0].latestAt).toISOString() : null
            },
            teachingStudio: {
                recordCount: Number(studioRows[0]?.cnt ?? 0),
                latestAt: studioRows[0]?.latestAt ? new Date(studioRows[0].latestAt).toISOString() : null
            },
            lessonSchedules: {
                recordCount: Number(schRows[0]?.cnt ?? 0),
                latestAt: schRows[0]?.latestAt ? new Date(schRows[0].latestAt).toISOString() : null
            }
        };
    },

    async recordAuditLog({ schoolId, actorUserId, actionType, targetType, targetReferenceId = null, metadata = null }) {
        try {
            await mutate(
                `INSERT INTO analytics_audit_logs (
                    public_id, school_id, actor_user_id, action_type, target_type, target_reference_id, metadata
                 ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [
                    crypto.randomUUID(),
                    String(schoolId),
                    String(actorUserId),
                    actionType,
                    targetType,
                    targetReferenceId ? String(targetReferenceId) : null,
                    metadata ? JSON.stringify(metadata) : null
                ]
            );
        } catch {
            // Non-blocking telemetry audit insert
        }
    }
});

export const analyticsRepository = createAnalyticsRepository();
