import { executeQuery } from "../../../core/database/query.js";
import { toMysqlDatetime3 } from "../../../core/utils/date-timezone.js";

export const createStudentProgressRepository = (query = executeQuery) => ({
    async getStudentAssessmentHistory({ schoolId, studentId, subjectId = null, startUtc = null, endUtc = null }) {
        const where = [
            "at1.school_id = ?",
            "at1.student_id = ?",
            "aa.assignment_status <> 'CANCELLED'",
            "at1.attempt_status <> 'VOIDED'"
        ];
        const params = [String(schoolId), String(studentId)];

        if (subjectId) {
            where.push("aa.subject_id = ?");
            params.push(String(subjectId));
        }
        if (startUtc && endUtc) {
            where.push("COALESCE(at1.submitted_at, at1.created_at) BETWEEN ? AND ?");
            params.push(toMysqlDatetime3(startUtc), toMysqlDatetime3(endUtc));
        }

        const rows = await query(
            `SELECT
                aa.id AS assignmentId,
                av.title,
                av.assessment_type AS assessmentType,
                aa.subject_id AS subjectId,
                s.name AS subjectName,
                s.code AS subjectCode,
                at1.id AS attemptId,
                at1.attempt_status AS attemptStatus,
                at1.submitted_at AS submittedAt,
                ares.total_marks AS totalMarks,
                ares.marks_awarded AS marksAwarded,
                ares.percentage,
                ares.grade_label AS gradeLabel,
                ares.result_status AS resultStatus,
                ares.is_released AS isReleased,
                ares.released_at AS releasedAt
             FROM assessment_attempts at1
             INNER JOIN assessment_assignments aa ON aa.id = at1.assignment_id AND aa.school_id = at1.school_id
             INNER JOIN assessment_versions av ON av.id = aa.assessment_version_id AND av.school_id = aa.school_id
             INNER JOIN subjects s ON s.id = aa.subject_id AND s.school_id = aa.school_id
             LEFT JOIN assessment_results ares ON ares.attempt_id = at1.id AND ares.school_id = at1.school_id
             WHERE ${where.join(" AND ")}
             ORDER BY COALESCE(at1.submitted_at, at1.created_at) DESC, at1.id DESC
             LIMIT 100`,
            params
        );

        return rows.map((r) => {
            const released = Boolean(r.isReleased) && r.resultStatus === "RELEASED";
            const safeStatus = released
                ? "RELEASED"
                : (r.attemptStatus === "PENDING_MANUAL_GRADING" || r.attemptStatus === "SUBMITTED"
                    ? "PENDING_MANUAL_GRADING"
                    : "NOT_RELEASED");

            return {
                assignmentId: String(r.assignmentId),
                attemptId: String(r.attemptId),
                title: r.title,
                assessmentType: r.assessmentType,
                subjectId: String(r.subjectId),
                subjectName: r.subjectName,
                subjectCode: r.subjectCode,
                attemptStatus: r.attemptStatus,
                submittedAt: r.submittedAt ? new Date(r.submittedAt).toISOString() : null,
                isReleased: released,
                resultStatus: safeStatus,
                // Never expose unreleased scores
                totalMarks: released && r.totalMarks !== null ? Number(r.totalMarks) : null,
                marksAwarded: released && r.marksAwarded !== null ? Number(r.marksAwarded) : null,
                percentage: released && r.percentage !== null ? Number(r.percentage) : null,
                gradeLabel: released ? (r.gradeLabel ?? null) : null,
                releasedAt: released && r.releasedAt ? new Date(r.releasedAt).toISOString() : null
            };
        });
    },

    async getStudentAssessmentCompletionStats({ schoolId, studentId, subjectId = null }) {
        const where = [
            "aas.school_id = ?",
            "aas.student_id = ?",
            "aas.eligibility_status = 'ELIGIBLE'",
            "aa.assignment_status <> 'CANCELLED'"
        ];
        const params = [String(schoolId), String(studentId)];
        if (subjectId) {
            where.push("aa.subject_id = ?");
            params.push(String(subjectId));
        }

        const rows = await query(
            `SELECT
                COUNT(DISTINCT aa.id) AS assignedCount,
                COUNT(DISTINCT CASE
                    WHEN EXISTS (
                        SELECT 1 FROM assessment_attempts at1
                        WHERE at1.school_id = aa.school_id
                          AND at1.assignment_id = aa.id
                          AND at1.student_id = aas.student_id
                          AND at1.attempt_status IN ('SUBMITTED', 'AUTO_GRADED', 'PENDING_MANUAL_GRADING', 'GRADED')
                    ) THEN aa.id ELSE NULL END
                ) AS submittedCount
             FROM assessment_assignment_students aas
             INNER JOIN assessment_assignments aa
                ON aa.id = aas.assignment_id AND aa.school_id = aas.school_id
             WHERE ${where.join(" AND ")}`,
            params
        );
        return {
            assignedCount: Number(rows[0]?.assignedCount ?? 0),
            submittedCount: Number(rows[0]?.submittedCount ?? 0)
        };
    },

    async getStudentReleasedTopicPerformance({ schoolId, studentId, subjectId = null, topicId = null, startUtc = null, endUtc = null }) {
        const where = [
            "at1.school_id = ?",
            "at1.student_id = ?",
            "aa.assignment_status <> 'CANCELLED'",
            "ares.is_released = 1",
            "ares.result_status = 'RELEASED'",
            "aqv.topic_id IS NOT NULL"
        ];
        const params = [String(schoolId), String(studentId)];

        if (subjectId) {
            where.push("aa.subject_id = ?");
            params.push(String(subjectId));
        }
        if (topicId) {
            where.push("aqv.topic_id = ?");
            params.push(String(topicId));
        }
        if (startUtc && endUtc) {
            where.push("COALESCE(at1.submitted_at, at1.created_at) BETWEEN ? AND ?");
            params.push(toMysqlDatetime3(startUtc), toMysqlDatetime3(endUtc));
        }

        const rows = await query(
            `SELECT
                ct.id AS topicId,
                ct.title AS topicTitle,
                cc.title AS chapterTitle,
                cu.title AS unitTitle,
                cu.subject_id AS subjectId,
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
            awardedMarks: Number(r.awardedMarks ?? 0),
            possibleMarks: Number(r.possibleMarks ?? 0)
        }));
    },

    async getStudentClassroomParticipation({ schoolId, studentId, subjectId = null, startUtc = null, endUtc = null }) {
        const where = [
            "cs.school_id = ?",
            "csp.user_id = ?",
            "csp.participant_role = 'STUDENT'",
            "csp.participant_status IN ('JOINED', 'LEFT')"
        ];
        const params = [String(schoolId), String(studentId)];
        if (subjectId) {
            where.push("cs.subject_id = ?");
            params.push(String(subjectId));
        }
        if (startUtc && endUtc) {
            where.push("COALESCE(cai.started_at, cs.created_at) BETWEEN ? AND ?");
            params.push(toMysqlDatetime3(startUtc), toMysqlDatetime3(endUtc));
        }

        const rows = await query(
            `SELECT
                COUNT(DISTINCT cai.id) AS opportunities,
                COUNT(DISTINCT car.activity_instance_id) AS responses
             FROM classroom_session_participants csp
             INNER JOIN classroom_sessions cs
                ON cs.id = csp.session_id AND cs.school_id = csp.school_id
             INNER JOIN classroom_activity_instances cai
                ON cai.session_id = cs.id AND cai.school_id = cs.school_id
             LEFT JOIN classroom_activity_responses car
                ON car.activity_instance_id = cai.id
               AND car.school_id = cai.school_id
               AND car.student_id = csp.user_id
             WHERE ${where.join(" AND ")}`,
            params
        );

        return {
            opportunities: Number(rows[0]?.opportunities ?? 0),
            responses: Number(rows[0]?.responses ?? 0)
        };
    },

    async findTopicWithHierarchy(schoolId, topicId) {
        const rows = await query(
            `SELECT
                ct.id AS topicId,
                ct.title AS topicTitle,
                ct.description,
                cc.id AS chapterId,
                cc.title AS chapterTitle,
                cu.id AS unitId,
                cu.title AS unitTitle,
                cu.class_id AS classId,
                cu.subject_id AS subjectId,
                sub.name AS subjectName,
                sub.code AS subjectCode
             FROM curriculum_topics ct
             INNER JOIN curriculum_chapters cc ON cc.id = ct.chapter_id AND cc.school_id = ct.school_id
             INNER JOIN curriculum_units cu ON cu.id = cc.unit_id AND cu.school_id = cc.school_id
             INNER JOIN subjects sub ON sub.id = cu.subject_id AND sub.school_id = cu.school_id
             WHERE ct.school_id = ? AND ct.id = ? AND ct.is_active = 1
             LIMIT 1`,
            [String(schoolId), String(topicId)]
        );
        if (!rows[0]) return null;
        const objectives = await query(
            `SELECT id AS objectiveId, code, objective_text AS text, bloom_level AS bloomLevel
             FROM learning_objectives
             WHERE school_id = ? AND topic_id = ?
             ORDER BY display_order ASC`,
            [String(schoolId), String(topicId)]
        );
        return {
            ...rows[0],
            topicId: String(rows[0].topicId),
            chapterId: String(rows[0].chapterId),
            unitId: String(rows[0].unitId),
            classId: String(rows[0].classId),
            subjectId: String(rows[0].subjectId),
            objectives: objectives.map((o) => ({
                objectiveId: String(o.objectiveId),
                code: o.code ?? null,
                text: o.text,
                bloomLevel: o.bloomLevel ?? null
            }))
        };
    }
});

export const studentProgressRepository = createStudentProgressRepository();
