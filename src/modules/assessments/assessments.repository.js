import { executeMutation, executeQuery } from "../../core/database/query.js";
import { escapeLikePattern } from "../../core/utils/date-timezone.js";

function safeJsonParse(value, fallback = null) {
    if (value === null || value === undefined) return fallback;
    if (typeof value === "object") return value;
    try {
        return JSON.parse(value);
    } catch {
        return fallback;
    }
}

export const createAssessmentsRepository = (query = executeQuery, mutate = executeMutation) => ({
    async getSchoolTimezone(schoolId, executor = null) {
        const rows = await query(
            `SELECT timezone FROM schools WHERE id = ? AND is_active = 1 LIMIT 1`,
            [String(schoolId)],
            executor
        );
        return rows[0]?.timezone ?? "Asia/Kolkata";
    },

    async findActiveAcademicYear(schoolId, executor = null) {
        const rows = await query(
            `SELECT id, name, start_date AS startDate, end_date AS endDate
             FROM academic_years
             WHERE school_id = ? AND is_current = 1
             ORDER BY id DESC
             LIMIT 1`,
            [String(schoolId)],
            executor
        );
        return rows[0] ?? null;
    },

    async findAcademicYearInSchool(schoolId, academicYearId, executor = null) {
        const rows = await query(
            `SELECT id, name, is_current AS isCurrent, start_date AS startDate, end_date AS endDate
             FROM academic_years
             WHERE school_id = ? AND id = ?
             LIMIT 1`,
            [String(schoolId), String(academicYearId)],
            executor
        );
        return rows[0] ?? null;
    },

    async findClassSubjectInSchool(schoolId, classId, subjectId, executor = null) {
        const [classes, subjects] = await Promise.all([
            query(
                `SELECT id, name FROM classes WHERE school_id = ? AND id = ? LIMIT 1`,
                [String(schoolId), String(classId)],
                executor
            ),
            query(
                `SELECT id, name, code FROM subjects WHERE school_id = ? AND id = ? LIMIT 1`,
                [String(schoolId), String(subjectId)],
                executor
            )
        ]);
        if (!classes[0] || !subjects[0]) return null;
        return { classInfo: classes[0], subjectInfo: subjects[0] };
    },

    async findSubjectInSchool(schoolId, subjectId, executor = null) {
        const rows = await query(
            `SELECT id, name, code FROM subjects WHERE school_id = ? AND id = ? LIMIT 1`,
            [String(schoolId), String(subjectId)],
            executor
        );
        return rows[0] ?? null;
    },

    async findSectionInSchool(schoolId, sectionId, executor = null) {
        const rows = await query(
            `SELECT sec.id, sec.name, sec.class_id AS classId, sec.academic_year_id AS academicYearId,
                    c.name AS className, ay.name AS academicYearName
             FROM sections sec
             INNER JOIN classes c ON c.id = sec.class_id AND c.school_id = sec.school_id
             INNER JOIN academic_years ay ON ay.id = sec.academic_year_id AND ay.school_id = sec.school_id
             WHERE sec.school_id = ? AND sec.id = ?
             LIMIT 1`,
            [String(schoolId), String(sectionId)],
            executor
        );
        return rows[0] ?? null;
    },

    async isTeacherAuthorizedForClassSubject(schoolId, teacherId, classId, subjectId, schoolDate, executor = null) {
        const rows = await query(
            `SELECT tsa.id
             FROM teacher_subject_assignments tsa
             INNER JOIN sections sec
                ON sec.id = tsa.section_id AND sec.school_id = tsa.school_id
             INNER JOIN teacher_assignments ta
                ON ta.school_id = tsa.school_id
               AND ta.teacher_id = tsa.teacher_id
               AND ta.section_id = tsa.section_id
               AND ta.is_active = 1
               AND (ta.start_date IS NULL OR ta.start_date <= ?)
               AND (ta.end_date IS NULL OR ta.end_date >= ?)
             WHERE tsa.school_id = ?
               AND tsa.teacher_id = ?
               AND sec.class_id = ?
               AND tsa.subject_id = ?
               AND tsa.is_active = 1
               AND (tsa.start_date IS NULL OR tsa.start_date <= ?)
               AND (tsa.end_date IS NULL OR tsa.end_date >= ?)
             LIMIT 1`,
            [schoolDate, schoolDate, String(schoolId), String(teacherId), String(classId), String(subjectId), schoolDate, schoolDate],
            executor
        );
        return rows.length > 0;
    },

    async isTeacherAuthorizedForSubject(schoolId, teacherId, subjectId, schoolDate, executor = null) {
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
               AND tsa.subject_id = ?
               AND tsa.is_active = 1
               AND (tsa.start_date IS NULL OR tsa.start_date <= ?)
               AND (tsa.end_date IS NULL OR tsa.end_date >= ?)
             LIMIT 1`,
            [schoolDate, schoolDate, String(schoolId), String(teacherId), String(subjectId), schoolDate, schoolDate],
            executor
        );
        return rows.length > 0;
    },

    async findTeacherSectionSubjectAuthorization(schoolId, teacherId, sectionId, subjectId, schoolDate, executor = null) {
        const rows = await query(
            `SELECT ta.id AS teacherAssignmentId,
                    tsa.id AS teacherSubjectAssignmentId,
                    tsa.academic_year_id AS academicYearId,
                    sec.class_id AS classId
             FROM teacher_assignments ta
             INNER JOIN sections sec
                ON sec.id = ta.section_id AND sec.school_id = ta.school_id
             INNER JOIN teacher_subject_assignments tsa
                ON tsa.school_id = ta.school_id
               AND tsa.teacher_id = ta.teacher_id
               AND tsa.section_id = ta.section_id
               AND tsa.subject_id = ?
               AND tsa.is_active = 1
               AND (tsa.start_date IS NULL OR tsa.start_date <= ?)
               AND (tsa.end_date IS NULL OR tsa.end_date >= ?)
             WHERE ta.school_id = ?
               AND ta.teacher_id = ?
               AND ta.section_id = ?
               AND ta.is_active = 1
               AND (ta.start_date IS NULL OR ta.start_date <= ?)
               AND (ta.end_date IS NULL OR ta.end_date >= ?)
             LIMIT 1`,
            [
                String(subjectId),
                schoolDate,
                schoolDate,
                String(schoolId),
                String(teacherId),
                String(sectionId),
                schoolDate,
                schoolDate
            ],
            executor
        );
        return rows[0] ?? null;
    },

    async isTeacherAssignedToSection(schoolId, teacherId, sectionId, schoolDate, executor = null) {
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
            [String(schoolId), String(teacherId), String(sectionId), schoolDate, schoolDate],
            executor
        );
        return rows.length > 0;
    },

    async validateTopicsInSchool(schoolId, topicIds, { classId = null, subjectId = null } = {}, executor = null) {
        const unique = [...new Set((topicIds ?? []).map(String))];
        if (unique.length === 0) return [];
        const placeholders = unique.map(() => "?").join(", ");
        const params = [String(schoolId), ...unique];
        let scopeSql = "";
        if (classId) {
            scopeSql += " AND cc.class_id = ?";
            params.push(String(classId));
        }
        if (subjectId) {
            scopeSql += " AND cc.subject_id = ?";
            params.push(String(subjectId));
        }
        const rows = await query(
            `SELECT ct.id, ct.title, cc.class_id AS classId, cc.subject_id AS subjectId
             FROM curriculum_topics ct
             INNER JOIN curriculum_chapters cc
                ON cc.id = ct.chapter_id AND cc.school_id = ct.school_id
             WHERE ct.school_id = ?
               AND ct.id IN (${placeholders})
               ${scopeSql}`,
            params,
            executor
        );
        return rows;
    },

    async findRubricVersionInSchool(schoolId, rubricVersionId, executor = null) {
        const rows = await query(
            `SELECT arv.id, arv.rubric_id AS rubricId, arv.version_number AS versionNumber,
                    arv.criteria_data AS criteriaData, arv.total_marks AS totalMarks,
                    ar.title AS rubricTitle, ar.created_by AS createdBy
             FROM assessment_rubric_versions arv
             INNER JOIN assessment_rubrics ar
                ON ar.id = arv.rubric_id AND ar.school_id = arv.school_id
             WHERE arv.school_id = ? AND arv.id = ? AND ar.status = 'ACTIVE'
             LIMIT 1`,
            [String(schoolId), String(rubricVersionId)],
            executor
        );
        if (!rows[0]) return null;
        return {
            ...rows[0],
            criteriaData: safeJsonParse(rows[0].criteriaData, [])
        };
    },

    async findMediaAssetReadyInSchool(schoolId, mediaAssetId, executor = null) {
        const rows = await query(
            `SELECT id, public_id AS publicId, asset_type AS assetType, processing_status AS processingStatus,
                    scan_status AS scanStatus, mime_type AS mimeType
             FROM media_assets
             WHERE school_id = ? AND id = ?
             LIMIT 1`,
            [String(schoolId), String(mediaAssetId)],
            executor
        );
        return rows[0] ?? null;
    },

    async listActiveSectionStudents(schoolId, sectionId, academicYearId, executor = null) {
        return query(
            `SELECT se.id AS enrollmentId, se.student_id AS studentId, u.name AS studentName
             FROM student_enrollments se
             INNER JOIN users u
                ON u.id = se.student_id AND u.school_id = se.school_id
             WHERE se.school_id = ?
               AND se.section_id = ?
               AND se.academic_year_id = ?
               AND se.status = 'ACTIVE'
               AND u.role = 'STUDENT'
               AND u.is_active = 1
             ORDER BY se.id ASC`,
            [String(schoolId), String(sectionId), String(academicYearId)],
            executor
        );
    },

    async listAssessments({ schoolId, teacherId, filters, offset, limit }, executor = null) {
        const where = ["a.school_id = ?", "a.created_by = ?"];
        const params = [String(schoolId), String(teacherId)];

        if (filters.status && filters.status !== "ALL") {
            where.push("a.status = ?");
            params.push(filters.status);
        }
        if (filters.subjectId) {
            where.push("a.subject_id = ?");
            params.push(String(filters.subjectId));
        }
        if (filters.classId) {
            where.push("a.class_id = ?");
            params.push(String(filters.classId));
        }
        if (filters.academicYearId) {
            where.push("a.academic_year_id = ?");
            params.push(String(filters.academicYearId));
        }
        if (filters.assessmentType && filters.assessmentType !== "ALL") {
            where.push("COALESCE(dv.assessment_type, pv.assessment_type) = ?");
            params.push(filters.assessmentType);
        }
        if (filters.versionStatus && filters.versionStatus !== "ALL") {
            if (filters.versionStatus === "DRAFT" || filters.versionStatus === "READY") {
                where.push("dv.version_status = ?");
                params.push(filters.versionStatus);
            } else if (filters.versionStatus === "PUBLISHED") {
                where.push("pv.id IS NOT NULL");
            } else if (filters.versionStatus === "ARCHIVED") {
                where.push("(dv.version_status = 'ARCHIVED' OR pv.version_status = 'ARCHIVED' OR a.status = 'ARCHIVED')");
            }
        }
        if (filters.search) {
            const pat = `%${escapeLikePattern(filters.search)}%`;
            where.push("(COALESCE(dv.title, pv.title, '') LIKE ? ESCAPE '\\\\')");
            params.push(pat);
        }

        const whereSql = where.join(" AND ");

        const countRows = await query(
            `SELECT COUNT(*) AS total
             FROM assessments a
             LEFT JOIN assessment_versions dv
                ON dv.id = a.current_draft_version_id AND dv.school_id = a.school_id
             LEFT JOIN assessment_versions pv
                ON pv.id = a.current_published_version_id AND pv.school_id = a.school_id
             WHERE ${whereSql}`,
            params,
            executor
        );
        const total = Number(countRows[0]?.total ?? 0);

        const rows = await query(
            `SELECT a.id, a.public_id AS publicId, a.school_id AS schoolId, a.academic_year_id AS academicYearId,
                    a.created_by AS createdBy, a.class_id AS classId, c.name AS className,
                    a.subject_id AS subjectId, s.name AS subjectName, s.code AS subjectCode,
                    a.status, a.current_draft_version_id AS currentDraftVersionId,
                    a.current_published_version_id AS currentPublishedVersionId,
                    COALESCE(dv.title, pv.title) AS title,
                    COALESCE(dv.assessment_type, pv.assessment_type) AS assessmentType,
                    COALESCE(dv.total_marks, pv.total_marks, 0) AS totalMarks,
                    COALESCE(dv.duration_minutes, pv.duration_minutes) AS durationMinutes,
                    dv.version_status AS draftStatus,
                    dv.version_number AS draftVersionNumber,
                    pv.version_number AS publishedVersionNumber,
                    pv.published_at AS lastPublishedAt,
                    a.created_at AS createdAt, a.updated_at AS updatedAt
             FROM assessments a
             INNER JOIN classes c ON c.id = a.class_id AND c.school_id = a.school_id
             INNER JOIN subjects s ON s.id = a.subject_id AND s.school_id = a.school_id
             LEFT JOIN assessment_versions dv ON dv.id = a.current_draft_version_id AND dv.school_id = a.school_id
             LEFT JOIN assessment_versions pv ON pv.id = a.current_published_version_id AND pv.school_id = a.school_id
             WHERE ${whereSql}
             ORDER BY a.updated_at DESC, a.id DESC
             LIMIT ? OFFSET ?`,
            [...params, limit, offset],
            executor
        );

        return { rows, total };
    },

    async findAssessmentById(schoolId, assessmentId, executor = null, { forUpdate = false } = {}) {
        const lockSql = forUpdate ? " FOR UPDATE" : "";
        const rows = await query(
            `SELECT a.id, a.public_id AS publicId, a.school_id AS schoolId, a.academic_year_id AS academicYearId,
                    a.created_by AS createdBy, a.class_id AS classId, c.name AS className,
                    a.subject_id AS subjectId, s.name AS subjectName, s.code AS subjectCode,
                    ay.name AS academicYearName,
                    a.status, a.current_draft_version_id AS currentDraftVersionId,
                    a.current_published_version_id AS currentPublishedVersionId,
                    a.created_at AS createdAt, a.updated_at AS updatedAt
             FROM assessments a
             INNER JOIN classes c ON c.id = a.class_id AND c.school_id = a.school_id
             INNER JOIN subjects s ON s.id = a.subject_id AND s.school_id = a.school_id
             INNER JOIN academic_years ay ON ay.id = a.academic_year_id AND ay.school_id = a.school_id
             WHERE a.school_id = ? AND a.id = ?
             LIMIT 1${lockSql}`,
            [String(schoolId), String(assessmentId)],
            executor
        );
        return rows[0] ?? null;
    },

    async insertAssessment(data, executor) {
        const res = await mutate(
            `INSERT INTO assessments (
                public_id, school_id, academic_year_id, created_by, class_id, subject_id, status
             ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
                data.publicId,
                String(data.schoolId),
                String(data.academicYearId),
                String(data.createdBy),
                String(data.classId),
                String(data.subjectId),
                data.status ?? "ACTIVE"
            ],
            executor
        );
        return String(res.insertId);
    },

    async updateAssessmentFields(schoolId, assessmentId, fields, executor) {
        const updates = [];
        const params = [];
        if (fields.status !== undefined) {
            updates.push("status = ?");
            params.push(fields.status);
        }
        if (fields.currentDraftVersionId !== undefined) {
            updates.push("current_draft_version_id = ?");
            params.push(fields.currentDraftVersionId === null ? null : String(fields.currentDraftVersionId));
        }
        if (fields.currentPublishedVersionId !== undefined) {
            updates.push("current_published_version_id = ?");
            params.push(fields.currentPublishedVersionId === null ? null : String(fields.currentPublishedVersionId));
        }
        if (updates.length === 0) return;
        params.push(String(schoolId), String(assessmentId));
        await mutate(
            `UPDATE assessments SET ${updates.join(", ")} WHERE school_id = ? AND id = ?`,
            params,
            executor
        );
    },

    async getNextVersionNumber(schoolId, assessmentId, executor = null) {
        const rows = await query(
            `SELECT COALESCE(MAX(version_number), 0) + 1 AS nextNum
             FROM assessment_versions
             WHERE school_id = ? AND assessment_id = ?`,
            [String(schoolId), String(assessmentId)],
            executor
        );
        return Number(rows[0]?.nextNum ?? 1);
    },

    async findActiveDraftVersion(schoolId, assessmentId, executor = null) {
        const rows = await query(
            `SELECT id, public_id AS publicId, assessment_id AS assessmentId, version_number AS versionNumber,
                    revision_number AS revisionNumber, version_status AS versionStatus
             FROM assessment_versions
             WHERE school_id = ? AND assessment_id = ? AND version_status IN ('DRAFT', 'READY')
             LIMIT 1`,
            [String(schoolId), String(assessmentId)],
            executor
        );
        return rows[0] ?? null;
    },

    async listVersionsByAssessment(schoolId, assessmentId, executor = null) {
        const rows = await query(
            `SELECT av.id, av.public_id AS publicId, av.assessment_id AS assessmentId,
                    av.version_number AS versionNumber, av.revision_number AS revisionNumber,
                    av.version_status AS versionStatus, av.assessment_type AS assessmentType,
                    av.title, av.description, av.instructions, av.duration_minutes AS durationMinutes,
                    av.total_marks AS totalMarks, av.passing_marks AS passingMarks,
                    av.settings, av.change_summary AS changeSummary,
                    av.created_by AS createdBy, av.published_by AS publishedBy,
                    av.created_at AS createdAt, av.published_at AS publishedAt,
                    (SELECT COUNT(*) FROM assessment_version_questions avq WHERE avq.school_id = av.school_id AND avq.assessment_version_id = av.id) AS questionCount
             FROM assessment_versions av
             WHERE av.school_id = ? AND av.assessment_id = ?
             ORDER BY av.version_number DESC`,
            [String(schoolId), String(assessmentId)],
            executor
        );
        return rows.map((r) => ({
            ...r,
            totalMarks: Number(r.totalMarks),
            passingMarks: r.passingMarks !== null ? Number(r.passingMarks) : null,
            settings: safeJsonParse(r.settings, {})
        }));
    },

    async findVersionById(schoolId, assessmentId, versionId, executor = null, { forUpdate = false } = {}) {
        const lockSql = forUpdate ? " FOR UPDATE" : "";
        const rows = await query(
            `SELECT av.id, av.public_id AS publicId, av.school_id AS schoolId, av.assessment_id AS assessmentId,
                    av.version_number AS versionNumber, av.revision_number AS revisionNumber,
                    av.version_status AS versionStatus, av.assessment_type AS assessmentType,
                    av.title, av.description, av.instructions, av.duration_minutes AS durationMinutes,
                    av.total_marks AS totalMarks, av.passing_marks AS passingMarks,
                    av.settings, av.change_summary AS changeSummary,
                    av.created_by AS createdBy, av.published_by AS publishedBy,
                    av.created_at AS createdAt, av.published_at AS publishedAt
             FROM assessment_versions av
             WHERE av.school_id = ? AND av.assessment_id = ? AND av.id = ?
             LIMIT 1${lockSql}`,
            [String(schoolId), String(assessmentId), String(versionId)],
            executor
        );
        if (!rows[0]) return null;
        return {
            ...rows[0],
            totalMarks: Number(rows[0].totalMarks),
            passingMarks: rows[0].passingMarks !== null ? Number(rows[0].passingMarks) : null,
            settings: safeJsonParse(rows[0].settings, {})
        };
    },

    async findVersionByIdOnly(schoolId, versionId, executor = null) {
        const rows = await query(
            `SELECT id, public_id AS publicId, school_id AS schoolId, assessment_id AS assessmentId,
                    version_number AS versionNumber, revision_number AS revisionNumber,
                    version_status AS versionStatus, assessment_type AS assessmentType,
                    title, description, instructions, duration_minutes AS durationMinutes,
                    total_marks AS totalMarks, passing_marks AS passingMarks,
                    settings, change_summary AS changeSummary, created_at AS createdAt, published_at AS publishedAt
             FROM assessment_versions
             WHERE school_id = ? AND id = ?
             LIMIT 1`,
            [String(schoolId), String(versionId)],
            executor
        );
        if (!rows[0]) return null;
        return {
            ...rows[0],
            totalMarks: Number(rows[0].totalMarks),
            passingMarks: rows[0].passingMarks !== null ? Number(rows[0].passingMarks) : null,
            settings: safeJsonParse(rows[0].settings, {})
        };
    },

    async insertAssessmentVersion(data, executor) {
        const res = await mutate(
            `INSERT INTO assessment_versions (
                public_id, school_id, assessment_id, version_number, revision_number, version_status,
                assessment_type, title, description, instructions, duration_minutes,
                total_marks, passing_marks, settings, change_summary, created_by
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                data.publicId,
                String(data.schoolId),
                String(data.assessmentId),
                Number(data.versionNumber),
                Number(data.revisionNumber ?? 1),
                data.versionStatus ?? "DRAFT",
                data.assessmentType ?? "FORMATIVE",
                data.title,
                data.description ?? null,
                data.instructions ?? null,
                data.durationMinutes ?? 30,
                Number(data.totalMarks ?? 0),
                data.passingMarks !== undefined && data.passingMarks !== null ? Number(data.passingMarks) : null,
                JSON.stringify(data.settings ?? {}),
                data.changeSummary ?? null,
                String(data.createdBy)
            ],
            executor
        );
        return String(res.insertId);
    },

    async updateDraftVersionFields(schoolId, versionId, fields, executor) {
        const updates = ["revision_number = revision_number + 1"];
        const params = [];

        if (fields.assessmentType !== undefined) {
            updates.push("assessment_type = ?");
            params.push(fields.assessmentType);
        }
        if (fields.title !== undefined) {
            updates.push("title = ?");
            params.push(fields.title);
        }
        if (fields.description !== undefined) {
            updates.push("description = ?");
            params.push(fields.description);
        }
        if (fields.instructions !== undefined) {
            updates.push("instructions = ?");
            params.push(fields.instructions);
        }
        if (fields.durationMinutes !== undefined) {
            updates.push("duration_minutes = ?");
            params.push(fields.durationMinutes);
        }
        if (fields.passingMarks !== undefined) {
            updates.push("passing_marks = ?");
            params.push(fields.passingMarks === null ? null : Number(fields.passingMarks));
        }
        if (fields.settings !== undefined) {
            updates.push("settings = ?");
            params.push(JSON.stringify(fields.settings ?? {}));
        }
        if (fields.changeSummary !== undefined) {
            updates.push("change_summary = ?");
            params.push(fields.changeSummary);
        }
        if (fields.versionStatus !== undefined) {
            updates.push("version_status = ?");
            params.push(fields.versionStatus);
        }

        params.push(String(schoolId), String(versionId));
        await mutate(
            `UPDATE assessment_versions
             SET ${updates.join(", ")}
             WHERE school_id = ? AND id = ? AND version_status IN ('DRAFT', 'READY')`,
            params,
            executor
        );
    },

    async sealVersionPublished({ schoolId, assessmentId, versionId, publishedBy, totalMarks, changeSummary }, executor) {
        await mutate(
            `UPDATE assessment_versions
             SET version_status = 'PUBLISHED',
                 total_marks = ?,
                 change_summary = COALESCE(?, change_summary),
                 published_by = ?,
                 published_at = UTC_TIMESTAMP(3)
             WHERE school_id = ? AND assessment_id = ? AND id = ? AND version_status IN ('DRAFT', 'READY')`,
            [
                Number(totalMarks),
                changeSummary ?? null,
                String(publishedBy),
                String(schoolId),
                String(assessmentId),
                String(versionId)
            ],
            executor
        );
    },

    async replaceVersionTopics(schoolId, assessmentVersionId, topicIds, primaryTopicId, executor) {
        await mutate(
            `DELETE FROM assessment_version_topics WHERE school_id = ? AND assessment_version_id = ?`,
            [String(schoolId), String(assessmentVersionId)],
            executor
        );
        const allIds = [...new Set([...(topicIds ?? []), ...(primaryTopicId ? [primaryTopicId] : [])].map(String))];
        for (const tid of allIds) {
            await mutate(
                `INSERT INTO assessment_version_topics (school_id, assessment_version_id, topic_id, is_primary)
                 VALUES (?, ?, ?, ?)`,
                [String(schoolId), String(assessmentVersionId), tid, primaryTopicId && String(primaryTopicId) === tid ? 1 : 0],
                executor
            );
        }
    },

    async listVersionTopics(schoolId, assessmentVersionId, executor = null) {
        return query(
            `SELECT avt.topic_id AS topicId, avt.is_primary AS isPrimary, ct.title
             FROM assessment_version_topics avt
             INNER JOIN curriculum_topics ct ON ct.id = avt.topic_id AND ct.school_id = avt.school_id
             WHERE avt.school_id = ? AND avt.assessment_version_id = ?
             ORDER BY avt.is_primary DESC, ct.display_order ASC`,
            [String(schoolId), String(assessmentVersionId)],
            executor
        );
    },

    async countAssignmentsForAssessment(schoolId, assessmentId, executor = null) {
        const rows = await query(
            `SELECT COUNT(*) AS cnt FROM assessment_assignments WHERE school_id = ? AND assessment_id = ?`,
            [String(schoolId), String(assessmentId)],
            executor
        );
        return Number(rows[0]?.cnt ?? 0);
    },

    async listBankQuestions({ schoolId, teacherId, filters, offset, limit }, executor = null) {
        const where = ["aq.school_id = ?"];
        const params = [String(schoolId)];

        if (teacherId) {
            where.push("aq.created_by = ?");
            params.push(String(teacherId));
        }
        if (filters.status && filters.status !== "ALL") {
            where.push("aq.question_status = ?");
            params.push(filters.status);
        }
        if (filters.subjectId) {
            where.push("aq.subject_id = ?");
            params.push(String(filters.subjectId));
        }
        if (filters.classId) {
            where.push("aq.class_id = ?");
            params.push(String(filters.classId));
        }
        if (filters.topicId) {
            where.push("COALESCE(aqv.topic_id, aq.topic_id) = ?");
            params.push(String(filters.topicId));
        }
        if (filters.questionType && filters.questionType !== "ALL") {
            where.push("aqv.question_type = ?");
            params.push(filters.questionType);
        }
        if (filters.search) {
            const pat = `%${escapeLikePattern(filters.search)}%`;
            where.push("CAST(aqv.prompt_data AS CHAR) LIKE ? ESCAPE '\\\\'");
            params.push(pat);
        }

        const whereSql = where.join(" AND ");

        const countRows = await query(
            `SELECT COUNT(*) AS total
             FROM assessment_questions aq
             INNER JOIN assessment_question_versions aqv
                ON aqv.school_id = aq.school_id
               AND aqv.question_id = aq.id
               AND aqv.version_number = (
                   SELECT MAX(v2.version_number)
                   FROM assessment_question_versions v2
                   WHERE v2.school_id = aq.school_id AND v2.question_id = aq.id
               )
             WHERE ${whereSql}`,
            params,
            executor
        );
        const total = Number(countRows[0]?.total ?? 0);

        const rows = await query(
            `SELECT aq.id AS questionId, aq.public_id AS publicId, aq.subject_id AS subjectId,
                    s.name AS subjectName, aq.class_id AS classId, aq.topic_id AS topicId,
                    aq.question_status AS questionStatus, aq.created_by AS createdBy,
                    aqv.id AS latestVersionId, aqv.public_id AS versionPublicId,
                    aqv.version_number AS versionNumber, aqv.question_type AS questionType,
                    aqv.topic_id AS versionTopicId, aqv.rubric_version_id AS rubricVersionId,
                    aqv.prompt_data AS promptData, aqv.answer_config AS answerConfig,
                    aqv.evaluation_config AS evaluationConfig,
                    aqv.marks, aqv.negative_marks AS negativeMarks,
                    aq.created_at AS createdAt, aq.updated_at AS updatedAt
             FROM assessment_questions aq
             INNER JOIN subjects s ON s.id = aq.subject_id AND s.school_id = aq.school_id
             INNER JOIN assessment_question_versions aqv
                ON aqv.school_id = aq.school_id
               AND aqv.question_id = aq.id
               AND aqv.version_number = (
                   SELECT MAX(v2.version_number)
                   FROM assessment_question_versions v2
                   WHERE v2.school_id = aq.school_id AND v2.question_id = aq.id
               )
             WHERE ${whereSql}
             ORDER BY aq.updated_at DESC, aq.id DESC
             LIMIT ? OFFSET ?`,
            [...params, limit, offset],
            executor
        );

        return {
            rows: rows.map((r) => ({
                ...r,
                marks: Number(r.marks),
                negativeMarks: Number(r.negativeMarks),
                promptData: safeJsonParse(r.promptData, {}),
                answerConfig: safeJsonParse(r.answerConfig, null),
                evaluationConfig: safeJsonParse(r.evaluationConfig, null)
            })),
            total
        };
    },

    async findQuestionById(schoolId, questionId, executor = null) {
        const rows = await query(
            `SELECT id, public_id AS publicId, school_id AS schoolId, created_by AS createdBy,
                    subject_id AS subjectId, class_id AS classId, topic_id AS topicId,
                    question_status AS questionStatus, created_at AS createdAt, updated_at AS updatedAt
             FROM assessment_questions
             WHERE school_id = ? AND id = ?
             LIMIT 1`,
            [String(schoolId), String(questionId)],
            executor
        );
        return rows[0] ?? null;
    },

    async listQuestionVersions(schoolId, questionId, executor = null) {
        const rows = await query(
            `SELECT id, public_id AS publicId, question_id AS questionId, version_number AS versionNumber,
                    question_type AS questionType, topic_id AS topicId, rubric_version_id AS rubricVersionId,
                    prompt_data AS promptData, answer_config AS answerConfig, evaluation_config AS evaluationConfig,
                    marks, negative_marks AS negativeMarks, created_by AS createdBy, created_at AS createdAt
             FROM assessment_question_versions
             WHERE school_id = ? AND question_id = ?
             ORDER BY version_number DESC`,
            [String(schoolId), String(questionId)],
            executor
        );
        return rows.map((r) => ({
            ...r,
            marks: Number(r.marks),
            negativeMarks: Number(r.negativeMarks),
            promptData: safeJsonParse(r.promptData, {}),
            answerConfig: safeJsonParse(r.answerConfig, null),
            evaluationConfig: safeJsonParse(r.evaluationConfig, null)
        }));
    },

    async findQuestionVersionById(schoolId, questionVersionId, executor = null) {
        const rows = await query(
            `SELECT aqv.id, aqv.public_id AS publicId, aqv.school_id AS schoolId, aqv.question_id AS questionId,
                    aqv.version_number AS versionNumber, aqv.question_type AS questionType,
                    aqv.topic_id AS topicId, aqv.rubric_version_id AS rubricVersionId,
                    aqv.prompt_data AS promptData, aqv.answer_config AS answerConfig,
                    aqv.evaluation_config AS evaluationConfig, aqv.marks, aqv.negative_marks AS negativeMarks,
                    aqv.created_by AS createdBy, aqv.created_at AS createdAt,
                    aq.subject_id AS subjectId, aq.class_id AS classId, aq.question_status AS questionStatus
             FROM assessment_question_versions aqv
             INNER JOIN assessment_questions aq
                ON aq.id = aqv.question_id AND aq.school_id = aqv.school_id
             WHERE aqv.school_id = ? AND aqv.id = ?
             LIMIT 1`,
            [String(schoolId), String(questionVersionId)],
            executor
        );
        if (!rows[0]) return null;
        return {
            ...rows[0],
            marks: Number(rows[0].marks),
            negativeMarks: Number(rows[0].negativeMarks),
            promptData: safeJsonParse(rows[0].promptData, {}),
            answerConfig: safeJsonParse(rows[0].answerConfig, null),
            evaluationConfig: safeJsonParse(rows[0].evaluationConfig, null)
        };
    },

    async insertBankQuestion(data, executor) {
        const res = await mutate(
            `INSERT INTO assessment_questions (
                public_id, school_id, created_by, subject_id, class_id, topic_id, question_status
             ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
                data.publicId,
                String(data.schoolId),
                String(data.createdBy),
                String(data.subjectId),
                data.classId ? String(data.classId) : null,
                data.topicId ? String(data.topicId) : null,
                data.questionStatus ?? "ACTIVE"
            ],
            executor
        );
        return String(res.insertId);
    },

    async updateBankQuestion(schoolId, questionId, fields, executor) {
        const updates = [];
        const params = [];
        if (fields.topicId !== undefined) {
            updates.push("topic_id = ?");
            params.push(fields.topicId === null ? null : String(fields.topicId));
        }
        if (fields.classId !== undefined) {
            updates.push("class_id = ?");
            params.push(fields.classId === null ? null : String(fields.classId));
        }
        if (fields.questionStatus !== undefined) {
            updates.push("question_status = ?");
            params.push(fields.questionStatus);
        }
        if (updates.length === 0) return;
        params.push(String(schoolId), String(questionId));
        await mutate(
            `UPDATE assessment_questions SET ${updates.join(", ")} WHERE school_id = ? AND id = ?`,
            params,
            executor
        );
    },

    async getNextQuestionVersionNumber(schoolId, questionId, executor) {
        const rows = await query(
            `SELECT COALESCE(MAX(version_number), 0) + 1 AS nextNum
             FROM assessment_question_versions
             WHERE school_id = ? AND question_id = ?`,
            [String(schoolId), String(questionId)],
            executor
        );
        return Number(rows[0]?.nextNum ?? 1);
    },

    async insertQuestionVersion(data, executor) {
        const res = await mutate(
            `INSERT INTO assessment_question_versions (
                public_id, school_id, question_id, version_number, question_type,
                topic_id, rubric_version_id, prompt_data, answer_config, evaluation_config,
                marks, negative_marks, created_by
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                data.publicId,
                String(data.schoolId),
                String(data.questionId),
                Number(data.versionNumber),
                data.questionType,
                data.topicId ? String(data.topicId) : null,
                data.rubricVersionId ? String(data.rubricVersionId) : null,
                JSON.stringify(data.promptData ?? {}),
                data.answerConfig !== undefined && data.answerConfig !== null ? JSON.stringify(data.answerConfig) : null,
                data.evaluationConfig !== undefined && data.evaluationConfig !== null ? JSON.stringify(data.evaluationConfig) : null,
                Number(data.marks),
                Number(data.negativeMarks ?? 0),
                String(data.createdBy)
            ],
            executor
        );
        return String(res.insertId);
    },

    async listVersionQuestions(schoolId, assessmentVersionId, executor = null) {
        const rows = await query(
            `SELECT avq.id AS versionQuestionId, avq.assessment_version_id AS assessmentVersionId,
                    avq.question_version_id AS questionVersionId, avq.sort_order AS sortOrder,
                    avq.section_label AS sectionLabel, avq.marks_override AS marksOverride,
                    avq.is_required AS isRequired,
                    aqv.question_id AS questionId, aqv.version_number AS questionVersionNumber,
                    aqv.question_type AS questionType, aqv.topic_id AS topicId,
                    ct.title AS topicTitle, aqv.rubric_version_id AS rubricVersionId,
                    aqv.prompt_data AS promptData, aqv.answer_config AS answerConfig,
                    aqv.evaluation_config AS evaluationConfig,
                    aqv.marks AS baseMarks,
                    COALESCE(avq.marks_override, aqv.marks) AS effectiveMarks,
                    aqv.negative_marks AS negativeMarks
             FROM assessment_version_questions avq
             INNER JOIN assessment_question_versions aqv
                ON aqv.id = avq.question_version_id AND aqv.school_id = avq.school_id
             LEFT JOIN curriculum_topics ct
                ON ct.id = aqv.topic_id AND ct.school_id = aqv.school_id
             WHERE avq.school_id = ? AND avq.assessment_version_id = ?
             ORDER BY avq.sort_order ASC, avq.id ASC`,
            [String(schoolId), String(assessmentVersionId)],
            executor
        );
        return rows.map((r) => ({
            ...r,
            isRequired: Boolean(r.isRequired),
            baseMarks: Number(r.baseMarks),
            marksOverride: r.marksOverride !== null ? Number(r.marksOverride) : null,
            effectiveMarks: Number(r.effectiveMarks),
            negativeMarks: Number(r.negativeMarks),
            promptData: safeJsonParse(r.promptData, {}),
            answerConfig: safeJsonParse(r.answerConfig, null),
            evaluationConfig: safeJsonParse(r.evaluationConfig, null)
        }));
    },

    async findVersionQuestionById(schoolId, assessmentVersionId, versionQuestionId, executor = null) {
        const rows = await query(
            `SELECT avq.id AS versionQuestionId, avq.assessment_version_id AS assessmentVersionId,
                    avq.question_version_id AS questionVersionId, avq.sort_order AS sortOrder,
                    avq.section_label AS sectionLabel, avq.marks_override AS marksOverride,
                    avq.is_required AS isRequired,
                    aqv.question_id AS questionId, aqv.question_type AS questionType,
                    aqv.topic_id AS topicId, aqv.rubric_version_id AS rubricVersionId,
                    aqv.prompt_data AS promptData, aqv.answer_config AS answerConfig,
                    aqv.evaluation_config AS evaluationConfig, aqv.marks AS baseMarks,
                    COALESCE(avq.marks_override, aqv.marks) AS effectiveMarks,
                    aqv.negative_marks AS negativeMarks
             FROM assessment_version_questions avq
             INNER JOIN assessment_question_versions aqv
                ON aqv.id = avq.question_version_id AND aqv.school_id = avq.school_id
             WHERE avq.school_id = ? AND avq.assessment_version_id = ? AND avq.id = ?
             LIMIT 1`,
            [String(schoolId), String(assessmentVersionId), String(versionQuestionId)],
            executor
        );
        if (!rows[0]) return null;
        return {
            ...rows[0],
            isRequired: Boolean(rows[0].isRequired),
            baseMarks: Number(rows[0].baseMarks),
            marksOverride: rows[0].marksOverride !== null ? Number(rows[0].marksOverride) : null,
            effectiveMarks: Number(rows[0].effectiveMarks),
            negativeMarks: Number(rows[0].negativeMarks),
            promptData: safeJsonParse(rows[0].promptData, {}),
            answerConfig: safeJsonParse(rows[0].answerConfig, null),
            evaluationConfig: safeJsonParse(rows[0].evaluationConfig, null)
        };
    },

    async insertVersionQuestion(data, executor) {
        const res = await mutate(
            `INSERT INTO assessment_version_questions (
                school_id, assessment_version_id, question_version_id, sort_order,
                section_label, marks_override, is_required
             ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
                String(data.schoolId),
                String(data.assessmentVersionId),
                String(data.questionVersionId),
                Number(data.sortOrder),
                data.sectionLabel ?? null,
                data.marksOverride !== undefined && data.marksOverride !== null ? Number(data.marksOverride) : null,
                data.isRequired === false ? 0 : 1
            ],
            executor
        );
        return String(res.insertId);
    },

    async updateVersionQuestionFields(schoolId, versionQuestionId, fields, executor) {
        const updates = [];
        const params = [];
        if (fields.questionVersionId !== undefined) {
            updates.push("question_version_id = ?");
            params.push(String(fields.questionVersionId));
        }
        if (fields.sortOrder !== undefined) {
            updates.push("sort_order = ?");
            params.push(Number(fields.sortOrder));
        }
        if (fields.sectionLabel !== undefined) {
            updates.push("section_label = ?");
            params.push(fields.sectionLabel);
        }
        if (fields.marksOverride !== undefined) {
            updates.push("marks_override = ?");
            params.push(fields.marksOverride === null ? null : Number(fields.marksOverride));
        }
        if (fields.isRequired !== undefined) {
            updates.push("is_required = ?");
            params.push(fields.isRequired ? 1 : 0);
        }
        if (updates.length === 0) return;
        params.push(String(schoolId), String(versionQuestionId));
        await mutate(
            `UPDATE assessment_version_questions SET ${updates.join(", ")} WHERE school_id = ? AND id = ?`,
            params,
            executor
        );
    },

    async deleteVersionQuestion(schoolId, assessmentVersionId, versionQuestionId, executor) {
        const res = await mutate(
            `DELETE FROM assessment_version_questions
             WHERE school_id = ? AND assessment_version_id = ? AND id = ?`,
            [String(schoolId), String(assessmentVersionId), String(versionQuestionId)],
            executor
        );
        return res.affectedRows > 0;
    },

    async deleteAllVersionQuestions(schoolId, assessmentVersionId, executor) {
        await mutate(
            `DELETE FROM assessment_version_questions WHERE school_id = ? AND assessment_version_id = ?`,
            [String(schoolId), String(assessmentVersionId)],
            executor
        );
    },

    async recomputeVersionTotalMarks(schoolId, assessmentVersionId, executor) {
        const rows = await query(
            `SELECT ROUND(COALESCE(SUM(COALESCE(avq.marks_override, aqv.marks)), 0), 2) AS totalMarks
             FROM assessment_version_questions avq
             INNER JOIN assessment_question_versions aqv
                ON aqv.id = avq.question_version_id AND aqv.school_id = avq.school_id
             WHERE avq.school_id = ? AND avq.assessment_version_id = ?`,
            [String(schoolId), String(assessmentVersionId)],
            executor
        );
        const totalMarks = Number(rows[0]?.totalMarks ?? 0);
        await mutate(
            `UPDATE assessment_versions SET total_marks = ? WHERE school_id = ? AND id = ?`,
            [totalMarks, String(schoolId), String(assessmentVersionId)],
            executor
        );
        return totalMarks;
    },

    async listRubrics({ schoolId, offset, limit }, executor = null) {
        const countRows = await query(
            `SELECT COUNT(*) AS total FROM assessment_rubrics WHERE school_id = ? AND status = 'ACTIVE'`,
            [String(schoolId)],
            executor
        );
        const rows = await query(
            `SELECT ar.id, ar.public_id AS publicId, ar.title, ar.created_by AS createdBy, ar.status,
                    arv.id AS latestVersionId, arv.version_number AS versionNumber,
                    arv.criteria_data AS criteriaData, arv.total_marks AS totalMarks,
                    ar.created_at AS createdAt
             FROM assessment_rubrics ar
             INNER JOIN assessment_rubric_versions arv
                ON arv.rubric_id = ar.id AND arv.school_id = ar.school_id
               AND arv.version_number = (
                   SELECT MAX(v2.version_number) FROM assessment_rubric_versions v2
                   WHERE v2.school_id = ar.school_id AND v2.rubric_id = ar.id
               )
             WHERE ar.school_id = ? AND ar.status = 'ACTIVE'
             ORDER BY ar.id DESC
             LIMIT ? OFFSET ?`,
            [String(schoolId), limit, offset],
            executor
        );
        return {
            rows: rows.map((r) => ({
                ...r,
                totalMarks: Number(r.totalMarks),
                criteriaData: safeJsonParse(r.criteriaData, [])
            })),
            total: Number(countRows[0]?.total ?? 0)
        };
    },

    async insertRubric(data, executor) {
        const res = await mutate(
            `INSERT INTO assessment_rubrics (public_id, school_id, created_by, title, status)
             VALUES (?, ?, ?, ?, 'ACTIVE')`,
            [data.publicId, String(data.schoolId), String(data.createdBy), data.title],
            executor
        );
        return String(res.insertId);
    },

    async insertRubricVersion(data, executor) {
        const res = await mutate(
            `INSERT INTO assessment_rubric_versions (school_id, rubric_id, version_number, criteria_data, total_marks)
             VALUES (?, ?, ?, ?, ?)`,
            [String(data.schoolId), String(data.rubricId), Number(data.versionNumber), JSON.stringify(data.criteriaData), Number(data.totalMarks)],
            executor
        );
        return String(res.insertId);
    },

    async insertAssignment(data, executor) {
        const res = await mutate(
            `INSERT INTO assessment_assignments (
                public_id, school_id, academic_year_id, assessment_id, assessment_version_id,
                teacher_assignment_id, teacher_id, class_id, section_id, subject_id,
                available_from, available_until, assignment_status, attempt_limit,
                result_release_mode, include_correct_answers, include_teacher_feedback, created_by
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                data.publicId,
                String(data.schoolId),
                String(data.academicYearId),
                String(data.assessmentId),
                String(data.assessmentVersionId),
                String(data.teacherAssignmentId),
                String(data.teacherId),
                String(data.classId),
                String(data.sectionId),
                String(data.subjectId),
                data.availableFrom,
                data.availableUntil,
                data.assignmentStatus,
                Number(data.attemptLimit),
                data.resultReleaseMode,
                data.includeCorrectAnswers ? 1 : 0,
                data.includeTeacherFeedback ? 1 : 0,
                String(data.createdBy)
            ],
            executor
        );
        return String(res.insertId);
    },

    async bulkInsertAssignmentStudents(rows, executor) {
        if (!rows || rows.length === 0) return;
        const placeholders = rows.map(() => "(?, ?, ?, ?, ?)").join(", ");
        const params = [];
        for (const r of rows) {
            params.push(String(r.schoolId), String(r.assignmentId), String(r.studentId), String(r.enrollmentId), r.eligibilityStatus ?? "ELIGIBLE");
        }
        await mutate(
            `INSERT INTO assessment_assignment_students (school_id, assignment_id, student_id, enrollment_id, eligibility_status)
             VALUES ${placeholders}`,
            params,
            executor
        );
    },

    async listAssignments({ schoolId, teacherId, filters, offset, limit }, executor = null) {
        const where = ["aa.school_id = ?", "aa.teacher_id = ?"];
        const params = [String(schoolId), String(teacherId)];
        if (filters.status && filters.status !== "ALL") {
            where.push("aa.assignment_status = ?");
            params.push(filters.status);
        }
        if (filters.sectionId) {
            where.push("aa.section_id = ?");
            params.push(String(filters.sectionId));
        }
        if (filters.subjectId) {
            where.push("aa.subject_id = ?");
            params.push(String(filters.subjectId));
        }
        if (filters.assessmentId) {
            where.push("aa.assessment_id = ?");
            params.push(String(filters.assessmentId));
        }
        const whereSql = where.join(" AND ");

        const countRows = await query(
            `SELECT COUNT(*) AS total FROM assessment_assignments aa WHERE ${whereSql}`,
            params,
            executor
        );

        const rows = await query(
            `SELECT aa.id, aa.public_id AS publicId, aa.assessment_id AS assessmentId,
                    aa.assessment_version_id AS assessmentVersionId, av.version_number AS versionNumber,
                    av.title AS assessmentTitle, av.assessment_type AS assessmentType, av.total_marks AS totalMarks,
                    aa.class_id AS classId, c.name AS className,
                    aa.section_id AS sectionId, sec.name AS sectionName,
                    aa.subject_id AS subjectId, s.name AS subjectName,
                    aa.available_from AS availableFrom, aa.available_until AS availableUntil,
                    aa.assignment_status AS assignmentStatus, aa.attempt_limit AS attemptLimit,
                    aa.result_release_mode AS resultReleaseMode,
                    aa.include_correct_answers AS includeCorrectAnswers,
                    aa.include_teacher_feedback AS includeTeacherFeedback,
                    (SELECT COUNT(*) FROM assessment_assignment_students aas WHERE aas.school_id = aa.school_id AND aas.assignment_id = aa.id AND aas.eligibility_status = 'ELIGIBLE') AS eligibleStudentsCount,
                    (SELECT COUNT(*) FROM assessment_attempts at2 WHERE at2.school_id = aa.school_id AND at2.assignment_id = aa.id AND at2.attempt_status <> 'VOIDED') AS totalAttemptsCount,
                    (SELECT COUNT(*) FROM assessment_attempts at3 WHERE at3.school_id = aa.school_id AND at3.assignment_id = aa.id AND at3.attempt_status IN ('SUBMITTED', 'PENDING_MANUAL_GRADING')) AS pendingGradingCount,
                    aa.created_at AS createdAt
             FROM assessment_assignments aa
             INNER JOIN assessment_versions av ON av.id = aa.assessment_version_id AND av.school_id = aa.school_id
             INNER JOIN classes c ON c.id = aa.class_id AND c.school_id = aa.school_id
             INNER JOIN sections sec ON sec.id = aa.section_id AND sec.school_id = aa.school_id
             INNER JOIN subjects s ON s.id = aa.subject_id AND s.school_id = aa.school_id
             WHERE ${whereSql}
             ORDER BY aa.available_until DESC, aa.id DESC
             LIMIT ? OFFSET ?`,
            [...params, limit, offset],
            executor
        );

        return {
            rows: rows.map((r) => ({
                ...r,
                totalMarks: Number(r.totalMarks),
                includeCorrectAnswers: Boolean(r.includeCorrectAnswers),
                includeTeacherFeedback: Boolean(r.includeTeacherFeedback)
            })),
            total: Number(countRows[0]?.total ?? 0)
        };
    },

    async findAssignmentById(schoolId, assignmentId, executor = null, { forUpdate = false } = {}) {
        const lockSql = forUpdate ? " FOR UPDATE" : "";
        const rows = await query(
            `SELECT aa.id, aa.public_id AS publicId, aa.school_id AS schoolId, aa.academic_year_id AS academicYearId,
                    aa.assessment_id AS assessmentId, aa.assessment_version_id AS assessmentVersionId,
                    av.version_number AS versionNumber, av.title AS assessmentTitle,
                    av.assessment_type AS assessmentType, av.instructions, av.duration_minutes AS durationMinutes,
                    av.total_marks AS totalMarks, av.passing_marks AS passingMarks, av.settings AS versionSettings,
                    aa.teacher_assignment_id AS teacherAssignmentId, aa.teacher_id AS teacherId,
                    aa.class_id AS classId, c.name AS className,
                    aa.section_id AS sectionId, sec.name AS sectionName,
                    aa.subject_id AS subjectId, s.name AS subjectName,
                    aa.available_from AS availableFrom, aa.available_until AS availableUntil,
                    aa.assignment_status AS assignmentStatus, aa.attempt_limit AS attemptLimit,
                    aa.result_release_mode AS resultReleaseMode,
                    aa.include_correct_answers AS includeCorrectAnswers,
                    aa.include_teacher_feedback AS includeTeacherFeedback,
                    aa.created_by AS createdBy, aa.created_at AS createdAt
             FROM assessment_assignments aa
             INNER JOIN assessment_versions av ON av.id = aa.assessment_version_id AND av.school_id = aa.school_id
             INNER JOIN classes c ON c.id = aa.class_id AND c.school_id = aa.school_id
             INNER JOIN sections sec ON sec.id = aa.section_id AND sec.school_id = aa.school_id
             INNER JOIN subjects s ON s.id = aa.subject_id AND s.school_id = aa.school_id
             WHERE aa.school_id = ? AND aa.id = ?
             LIMIT 1${lockSql}`,
            [String(schoolId), String(assignmentId)],
            executor
        );
        if (!rows[0]) return null;
        return {
            ...rows[0],
            totalMarks: Number(rows[0].totalMarks),
            passingMarks: rows[0].passingMarks !== null ? Number(rows[0].passingMarks) : null,
            versionSettings: safeJsonParse(rows[0].versionSettings, {}),
            includeCorrectAnswers: Boolean(rows[0].includeCorrectAnswers),
            includeTeacherFeedback: Boolean(rows[0].includeTeacherFeedback)
        };
    },

    async updateAssignmentFields(schoolId, assignmentId, fields, executor) {
        const updates = [];
        const params = [];
        if (fields.availableFrom !== undefined) {
            updates.push("available_from = ?");
            params.push(fields.availableFrom);
        }
        if (fields.availableUntil !== undefined) {
            updates.push("available_until = ?");
            params.push(fields.availableUntil);
        }
        if (fields.assignmentStatus !== undefined) {
            updates.push("assignment_status = ?");
            params.push(fields.assignmentStatus);
        }
        if (fields.attemptLimit !== undefined) {
            updates.push("attempt_limit = ?");
            params.push(Number(fields.attemptLimit));
        }
        if (fields.resultReleaseMode !== undefined) {
            updates.push("result_release_mode = ?");
            params.push(fields.resultReleaseMode);
        }
        if (fields.includeCorrectAnswers !== undefined) {
            updates.push("include_correct_answers = ?");
            params.push(fields.includeCorrectAnswers ? 1 : 0);
        }
        if (fields.includeTeacherFeedback !== undefined) {
            updates.push("include_teacher_feedback = ?");
            params.push(fields.includeTeacherFeedback ? 1 : 0);
        }
        if (updates.length === 0) return;
        params.push(String(schoolId), String(assignmentId));
        await mutate(
            `UPDATE assessment_assignments SET ${updates.join(", ")} WHERE school_id = ? AND id = ?`,
            params,
            executor
        );
    },

    async listAssignmentStudents(schoolId, assignmentId, executor = null) {
        return query(
            `SELECT aas.id, aas.student_id AS studentId, u.name AS studentName,
                    aas.enrollment_id AS enrollmentId, se.roll_number AS rollNumber,
                    aas.eligibility_status AS eligibilityStatus, aas.created_at AS createdAt
             FROM assessment_assignment_students aas
             INNER JOIN users u ON u.id = aas.student_id AND u.school_id = aas.school_id
             INNER JOIN student_enrollments se ON se.id = aas.enrollment_id AND se.school_id = aas.school_id
             WHERE aas.school_id = ? AND aas.assignment_id = ?
             ORDER BY u.name ASC`,
            [String(schoolId), String(assignmentId)],
            executor
        );
    },

    async findAssignmentStudent(schoolId, assignmentId, studentId, executor = null) {
        const rows = await query(
            `SELECT aas.id, aas.student_id AS studentId, aas.enrollment_id AS enrollmentId,
                    aas.eligibility_status AS eligibilityStatus
             FROM assessment_assignment_students aas
             WHERE aas.school_id = ? AND aas.assignment_id = ? AND aas.student_id = ?
             LIMIT 1`,
            [String(schoolId), String(assignmentId), String(studentId)],
            executor
        );
        return rows[0] ?? null;
    },

    async listEligibleStudentUserIds(schoolId, assignmentId, executor = null) {
        const rows = await query(
            `SELECT student_id AS studentId
             FROM assessment_assignment_students
             WHERE school_id = ? AND assignment_id = ? AND eligibility_status = 'ELIGIBLE'`,
            [String(schoolId), String(assignmentId)],
            executor
        );
        return rows.map((r) => String(r.studentId));
    },

    async updateAssignmentStudentEligibility(schoolId, assignmentId, studentId, eligibilityStatus, executor) {
        const res = await mutate(
            `UPDATE assessment_assignment_students
             SET eligibility_status = ?
             WHERE school_id = ? AND assignment_id = ? AND student_id = ?`,
            [eligibilityStatus, String(schoolId), String(assignmentId), String(studentId)],
            executor
        );
        return res.affectedRows > 0;
    },

    async listStudentAssignments({ schoolId, studentId, filters, offset, limit }, executor = null) {
        const where = ["aas.school_id = ?", "aas.student_id = ?", "aas.eligibility_status = 'ELIGIBLE'", "aa.assignment_status <> 'CANCELLED'"];
        const params = [String(schoolId), String(studentId)];
        if (filters.status && filters.status !== "ALL") {
            where.push("aa.assignment_status = ?");
            params.push(filters.status);
        }
        if (filters.subjectId) {
            where.push("aa.subject_id = ?");
            params.push(String(filters.subjectId));
        }
        const whereSql = where.join(" AND ");

        const countRows = await query(
            `SELECT COUNT(*) AS total
             FROM assessment_assignment_students aas
             INNER JOIN assessment_assignments aa ON aa.id = aas.assignment_id AND aa.school_id = aas.school_id
             WHERE ${whereSql}`,
            params,
            executor
        );

        const rows = await query(
            `SELECT aa.id AS assignmentId, aa.public_id AS publicId, aa.assessment_id AS assessmentId,
                    aa.assessment_version_id AS assessmentVersionId, av.title, av.assessment_type AS assessmentType,
                    av.duration_minutes AS durationMinutes, av.total_marks AS totalMarks,
                    aa.class_id AS classId, c.name AS className, aa.section_id AS sectionId, sec.name AS sectionName,
                    aa.subject_id AS subjectId, s.name AS subjectName,
                    aa.available_from AS availableFrom, aa.available_until AS availableUntil,
                    aa.assignment_status AS assignmentStatus, aa.attempt_limit AS attemptLimit,
                    (SELECT COUNT(*) FROM assessment_attempts at2 WHERE at2.school_id = aa.school_id AND at2.assignment_id = aa.id AND at2.student_id = aas.student_id AND at2.attempt_status <> 'VOIDED') AS attemptsUsed
             FROM assessment_assignment_students aas
             INNER JOIN assessment_assignments aa ON aa.id = aas.assignment_id AND aa.school_id = aas.school_id
             INNER JOIN assessment_versions av ON av.id = aa.assessment_version_id AND av.school_id = aa.school_id
             INNER JOIN classes c ON c.id = aa.class_id AND c.school_id = aa.school_id
             INNER JOIN sections sec ON sec.id = aa.section_id AND sec.school_id = aa.school_id
             INNER JOIN subjects s ON s.id = aa.subject_id AND s.school_id = aa.school_id
             WHERE ${whereSql}
             ORDER BY aa.available_until ASC, aa.id DESC
             LIMIT ? OFFSET ?`,
            [...params, limit, offset],
            executor
        );

        return {
            rows: rows.map((r) => ({ ...r, totalMarks: Number(r.totalMarks), attemptsUsed: Number(r.attemptsUsed) })),
            total: Number(countRows[0]?.total ?? 0)
        };
    },

    async listStudentAttemptsForAssignment(schoolId, assignmentId, studentId, executor = null, { forUpdate = false } = {}) {
        const lockSql = forUpdate ? " FOR UPDATE" : "";
        const rows = await query(
            `SELECT id, public_id AS publicId, assignment_id AS assignmentId, student_id AS studentId,
                    attempt_number AS attemptNumber, assessment_version_id AS assessmentVersionId,
                    attempt_status AS attemptStatus, started_at AS startedAt, deadline_at AS deadlineAt,
                    submitted_at AS submittedAt, auto_score AS autoScore, manual_score AS manualScore,
                    final_score AS finalScore, submit_idempotency_key AS submitIdempotencyKey
             FROM assessment_attempts
             WHERE school_id = ? AND assignment_id = ? AND student_id = ?
             ORDER BY attempt_number ASC${lockSql}`,
            [String(schoolId), String(assignmentId), String(studentId)],
            executor
        );
        return rows.map((r) => ({
            ...r,
            autoScore: r.autoScore !== null ? Number(r.autoScore) : null,
            manualScore: r.manualScore !== null ? Number(r.manualScore) : null,
            finalScore: r.finalScore !== null ? Number(r.finalScore) : null
        }));
    },

    async insertAttempt(data, executor) {
        const res = await mutate(
            `INSERT INTO assessment_attempts (
                public_id, school_id, assignment_id, student_id, attempt_number,
                assessment_version_id, attempt_status, deadline_at
             ) VALUES (?, ?, ?, ?, ?, ?, 'IN_PROGRESS', ?)`,
            [
                data.publicId,
                String(data.schoolId),
                String(data.assignmentId),
                String(data.studentId),
                Number(data.attemptNumber),
                String(data.assessmentVersionId),
                data.deadlineAt
            ],
            executor
        );
        return String(res.insertId);
    },

    async findAttemptById(schoolId, attemptId, executor = null, { forUpdate = false } = {}) {
        const lockSql = forUpdate ? " FOR UPDATE" : "";
        const rows = await query(
            `SELECT at1.id, at1.public_id AS publicId, at1.school_id AS schoolId,
                    at1.assignment_id AS assignmentId, at1.student_id AS studentId, u.name AS studentName,
                    at1.attempt_number AS attemptNumber, at1.assessment_version_id AS assessmentVersionId,
                    at1.attempt_status AS attemptStatus, at1.started_at AS startedAt,
                    at1.deadline_at AS deadlineAt, at1.submitted_at AS submittedAt,
                    at1.auto_score AS autoScore, at1.manual_score AS manualScore, at1.final_score AS finalScore,
                    at1.submit_idempotency_key AS submitIdempotencyKey
             FROM assessment_attempts at1
             INNER JOIN users u ON u.id = at1.student_id AND u.school_id = at1.school_id
             WHERE at1.school_id = ? AND at1.id = ?
             LIMIT 1${lockSql}`,
            [String(schoolId), String(attemptId)],
            executor
        );
        if (!rows[0]) return null;
        return {
            ...rows[0],
            autoScore: rows[0].autoScore !== null ? Number(rows[0].autoScore) : null,
            manualScore: rows[0].manualScore !== null ? Number(rows[0].manualScore) : null,
            finalScore: rows[0].finalScore !== null ? Number(rows[0].finalScore) : null
        };
    },

    async updateAttemptFields(schoolId, attemptId, fields, executor) {
        const updates = [];
        const params = [];
        if (fields.attemptStatus !== undefined) {
            updates.push("attempt_status = ?");
            params.push(fields.attemptStatus);
        }
        if (fields.submittedAt !== undefined) {
            updates.push("submitted_at = ?");
            params.push(fields.submittedAt);
        }
        if (fields.autoScore !== undefined) {
            updates.push("auto_score = ?");
            params.push(fields.autoScore === null ? null : Number(fields.autoScore));
        }
        if (fields.manualScore !== undefined) {
            updates.push("manual_score = ?");
            params.push(fields.manualScore === null ? null : Number(fields.manualScore));
        }
        if (fields.finalScore !== undefined) {
            updates.push("final_score = ?");
            params.push(fields.finalScore === null ? null : Number(fields.finalScore));
        }
        if (fields.submitIdempotencyKey !== undefined) {
            updates.push("submit_idempotency_key = ?");
            params.push(fields.submitIdempotencyKey);
        }
        if (updates.length === 0) return;
        params.push(String(schoolId), String(attemptId));
        await mutate(
            `UPDATE assessment_attempts SET ${updates.join(", ")} WHERE school_id = ? AND id = ?`,
            params,
            executor
        );
    },

    async listAttemptResponses(schoolId, attemptId, executor = null) {
        const rows = await query(
            `SELECT id, attempt_id AS attemptId, question_version_id AS questionVersionId,
                    response_data AS responseData, answer_status AS answerStatus,
                    response_revision AS responseRevision, auto_score AS autoScore,
                    manual_score AS manualScore, final_score AS finalScore,
                    feedback, last_saved_at AS lastSavedAt, submitted_at AS submittedAt
             FROM assessment_responses
             WHERE school_id = ? AND attempt_id = ?
             ORDER BY id ASC`,
            [String(schoolId), String(attemptId)],
            executor
        );
        return rows.map((r) => ({
            ...r,
            responseData: safeJsonParse(r.responseData, null),
            autoScore: r.autoScore !== null ? Number(r.autoScore) : null,
            manualScore: r.manualScore !== null ? Number(r.manualScore) : null,
            finalScore: r.finalScore !== null ? Number(r.finalScore) : null
        }));
    },

    async findAttemptResponse(schoolId, attemptId, questionVersionId, executor = null) {
        const rows = await query(
            `SELECT id, attempt_id AS attemptId, question_version_id AS questionVersionId,
                    response_data AS responseData, answer_status AS answerStatus,
                    response_revision AS responseRevision, auto_score AS autoScore,
                    manual_score AS manualScore, final_score AS finalScore, feedback
             FROM assessment_responses
             WHERE school_id = ? AND attempt_id = ? AND question_version_id = ?
             LIMIT 1`,
            [String(schoolId), String(attemptId), String(questionVersionId)],
            executor
        );
        if (!rows[0]) return null;
        return {
            ...rows[0],
            responseData: safeJsonParse(rows[0].responseData, null),
            autoScore: rows[0].autoScore !== null ? Number(rows[0].autoScore) : null,
            manualScore: rows[0].manualScore !== null ? Number(rows[0].manualScore) : null,
            finalScore: rows[0].finalScore !== null ? Number(rows[0].finalScore) : null
        };
    },

    async findResponseById(schoolId, responseId, executor = null) {
        const rows = await query(
            `SELECT r.id, r.attempt_id AS attemptId, r.question_version_id AS questionVersionId,
                    r.response_data AS responseData, r.answer_status AS answerStatus,
                    r.response_revision AS responseRevision, r.auto_score AS autoScore,
                    r.manual_score AS manualScore, r.final_score AS finalScore, r.feedback,
                    at1.assignment_id AS assignmentId, at1.student_id AS studentId,
                    at1.attempt_status AS attemptStatus, at1.assessment_version_id AS assessmentVersionId,
                    aa.teacher_id AS teacherId, aa.section_id AS sectionId, aa.subject_id AS subjectId,
                    COALESCE(avq.marks_override, aqv.marks) AS maxMarks,
                    aqv.negative_marks AS negativeMarks, aqv.question_type AS questionType,
                    aqv.rubric_version_id AS rubricVersionId
             FROM assessment_responses r
             INNER JOIN assessment_attempts at1 ON at1.id = r.attempt_id AND at1.school_id = r.school_id
             INNER JOIN assessment_assignments aa ON aa.id = at1.assignment_id AND aa.school_id = at1.school_id
             INNER JOIN assessment_question_versions aqv ON aqv.id = r.question_version_id AND aqv.school_id = r.school_id
             LEFT JOIN assessment_version_questions avq
                ON avq.school_id = at1.school_id
               AND avq.assessment_version_id = at1.assessment_version_id
               AND avq.question_version_id = r.question_version_id
             WHERE r.school_id = ? AND r.id = ?
             LIMIT 1`,
            [String(schoolId), String(responseId)],
            executor
        );
        if (!rows[0]) return null;
        return {
            ...rows[0],
            responseData: safeJsonParse(rows[0].responseData, null),
            autoScore: rows[0].autoScore !== null ? Number(rows[0].autoScore) : null,
            manualScore: rows[0].manualScore !== null ? Number(rows[0].manualScore) : null,
            finalScore: rows[0].finalScore !== null ? Number(rows[0].finalScore) : null,
            maxMarks: Number(rows[0].maxMarks),
            negativeMarks: Number(rows[0].negativeMarks)
        };
    },

    async upsertResponse(data, executor) {
        const existing = await this.findAttemptResponse(data.schoolId, data.attemptId, data.questionVersionId, executor);
        if (existing) {
            await mutate(
                `UPDATE assessment_responses
                 SET response_data = ?, answer_status = ?, response_revision = response_revision + 1,
                     last_saved_at = UTC_TIMESTAMP(3),
                     submitted_at = COALESCE(?, submitted_at)
                 WHERE school_id = ? AND id = ?`,
                [
                    data.responseData === null ? null : JSON.stringify(data.responseData),
                    data.answerStatus,
                    data.submittedAt ?? null,
                    String(data.schoolId),
                    String(existing.id)
                ],
                executor
            );
            return { id: String(existing.id), responseRevision: existing.responseRevision + 1 };
        }
        const res = await mutate(
            `INSERT INTO assessment_responses (
                school_id, attempt_id, question_version_id, response_data, answer_status,
                response_revision, submitted_at
             ) VALUES (?, ?, ?, ?, ?, 1, ?)`,
            [
                String(data.schoolId),
                String(data.attemptId),
                String(data.questionVersionId),
                data.responseData === null ? null : JSON.stringify(data.responseData),
                data.answerStatus,
                data.submittedAt ?? null
            ],
            executor
        );
        return { id: String(res.insertId), responseRevision: 1 };
    },

    async updateResponseGrading(schoolId, responseId, fields, executor) {
        const updates = [];
        const params = [];
        if (fields.autoScore !== undefined) {
            updates.push("auto_score = ?");
            params.push(fields.autoScore === null ? null : Number(fields.autoScore));
        }
        if (fields.manualScore !== undefined) {
            updates.push("manual_score = ?");
            params.push(fields.manualScore === null ? null : Number(fields.manualScore));
        }
        if (fields.finalScore !== undefined) {
            updates.push("final_score = ?");
            params.push(fields.finalScore === null ? null : Number(fields.finalScore));
        }
        if (fields.feedback !== undefined) {
            updates.push("feedback = ?");
            params.push(fields.feedback);
        }
        if (fields.submittedAt !== undefined) {
            updates.push("submitted_at = ?");
            params.push(fields.submittedAt);
        }
        if (updates.length === 0) return;
        params.push(String(schoolId), String(responseId));
        await mutate(
            `UPDATE assessment_responses SET ${updates.join(", ")} WHERE school_id = ? AND id = ?`,
            params,
            executor
        );
    },

    async getNextGradingRevision(schoolId, responseId, executor) {
        const rows = await query(
            `SELECT COALESCE(MAX(grading_revision), 0) + 1 AS nextRev
             FROM assessment_grades
             WHERE school_id = ? AND response_id = ?`,
            [String(schoolId), String(responseId)],
            executor
        );
        return Number(rows[0]?.nextRev ?? 1);
    },

    async insertGradeRecord(data, executor) {
        const res = await mutate(
            `INSERT INTO assessment_grades (
                school_id, response_id, grader_id, grading_method, marks_awarded,
                feedback, rubric_breakdown, reason, grading_revision
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                String(data.schoolId),
                String(data.responseId),
                data.graderId ? String(data.graderId) : null,
                data.gradingMethod,
                Number(data.marksAwarded),
                data.feedback ?? null,
                data.rubricBreakdown !== undefined && data.rubricBreakdown !== null ? JSON.stringify(data.rubricBreakdown) : null,
                data.reason ?? null,
                Number(data.gradingRevision ?? 1)
            ],
            executor
        );
        return String(res.insertId);
    },

    async listGradesForAttempt(schoolId, attemptId, executor = null) {
        const rows = await query(
            `SELECT ag.id, ag.response_id AS responseId, ag.grader_id AS graderId,
                    ag.grading_method AS gradingMethod, ag.marks_awarded AS marksAwarded,
                    ag.feedback, ag.rubric_breakdown AS rubricBreakdown, ag.reason,
                    ag.grading_revision AS gradingRevision, ag.graded_at AS gradedAt
             FROM assessment_grades ag
             INNER JOIN assessment_responses r ON r.id = ag.response_id AND r.school_id = ag.school_id
             WHERE ag.school_id = ? AND r.attempt_id = ?
             ORDER BY ag.response_id ASC, ag.grading_revision DESC`,
            [String(schoolId), String(attemptId)],
            executor
        );
        return rows.map((r) => ({
            ...r,
            marksAwarded: Number(r.marksAwarded),
            rubricBreakdown: safeJsonParse(r.rubricBreakdown, null)
        }));
    },

    async upsertResult(data, executor) {
        await mutate(
            `INSERT INTO assessment_results (
                school_id, attempt_id, total_marks, marks_awarded, percentage,
                grade_label, result_status, is_released, released_by, released_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
                total_marks = VALUES(total_marks),
                marks_awarded = VALUES(marks_awarded),
                percentage = VALUES(percentage),
                grade_label = COALESCE(VALUES(grade_label), grade_label),
                result_status = VALUES(result_status),
                is_released = VALUES(is_released),
                released_by = COALESCE(VALUES(released_by), released_by),
                released_at = COALESCE(VALUES(released_at), released_at)`,
            [
                String(data.schoolId),
                String(data.attemptId),
                Number(data.totalMarks),
                Number(data.marksAwarded),
                Number(data.percentage),
                data.gradeLabel ?? null,
                data.resultStatus,
                data.isReleased ? 1 : 0,
                data.releasedBy ? String(data.releasedBy) : null,
                data.releasedAt ?? null
            ],
            executor
        );
    },

    async findResultByAttemptId(schoolId, attemptId, executor = null) {
        const rows = await query(
            `SELECT id, attempt_id AS attemptId, total_marks AS totalMarks, marks_awarded AS marksAwarded,
                    percentage, grade_label AS gradeLabel, result_status AS resultStatus,
                    is_released AS isReleased, released_by AS releasedBy, released_at AS releasedAt
             FROM assessment_results
             WHERE school_id = ? AND attempt_id = ?
             LIMIT 1`,
            [String(schoolId), String(attemptId)],
            executor
        );
        if (!rows[0]) return null;
        return {
            ...rows[0],
            totalMarks: Number(rows[0].totalMarks),
            marksAwarded: Number(rows[0].marksAwarded),
            percentage: Number(rows[0].percentage),
            isReleased: Boolean(rows[0].isReleased)
        };
    },

    async listSubmissionsForAssignment({ schoolId, assignmentId, filters, offset, limit }, executor = null) {
        const where = ["at1.school_id = ?", "at1.assignment_id = ?"];
        const params = [String(schoolId), String(assignmentId)];
        if (filters.status && filters.status !== "ALL") {
            where.push("at1.attempt_status = ?");
            params.push(filters.status);
        }
        if (filters.search) {
            const pat = `%${escapeLikePattern(filters.search)}%`;
            where.push("u.name LIKE ? ESCAPE '\\\\'");
            params.push(pat);
        }
        const whereSql = where.join(" AND ");

        const countRows = await query(
            `SELECT COUNT(*) AS total
             FROM assessment_attempts at1
             INNER JOIN users u ON u.id = at1.student_id AND u.school_id = at1.school_id
             WHERE ${whereSql}`,
            params,
            executor
        );

        const rows = await query(
            `SELECT at1.id AS attemptId, at1.public_id AS publicId, at1.student_id AS studentId,
                    u.name AS studentName, at1.attempt_number AS attemptNumber,
                    at1.attempt_status AS attemptStatus, at1.started_at AS startedAt,
                    at1.deadline_at AS deadlineAt, at1.submitted_at AS submittedAt,
                    at1.auto_score AS autoScore, at1.manual_score AS manualScore,
                    at1.final_score AS finalScore,
                    ares.result_status AS resultStatus, ares.is_released AS isReleased
             FROM assessment_attempts at1
             INNER JOIN users u ON u.id = at1.student_id AND u.school_id = at1.school_id
             LEFT JOIN assessment_results ares ON ares.attempt_id = at1.id AND ares.school_id = at1.school_id
             WHERE ${whereSql}
             ORDER BY FIELD(at1.attempt_status, 'PENDING_MANUAL_GRADING', 'SUBMITTED', 'AUTO_GRADED', 'GRADED', 'IN_PROGRESS', 'VOIDED'), at1.submitted_at ASC, at1.id DESC
             LIMIT ? OFFSET ?`,
            [...params, limit, offset],
            executor
        );

        return {
            rows: rows.map((r) => ({
                ...r,
                autoScore: r.autoScore !== null ? Number(r.autoScore) : null,
                manualScore: r.manualScore !== null ? Number(r.manualScore) : null,
                finalScore: r.finalScore !== null ? Number(r.finalScore) : null,
                isReleased: Boolean(r.isReleased)
            })),
            total: Number(countRows[0]?.total ?? 0)
        };
    },

    async listResultsForAssignment(schoolId, assignmentId, executor = null) {
        const rows = await query(
            `SELECT aas.student_id AS studentId, u.name AS studentName, aas.eligibility_status AS eligibilityStatus,
                    at1.id AS attemptId, at1.attempt_number AS attemptNumber, at1.attempt_status AS attemptStatus,
                    at1.submitted_at AS submittedAt,
                    ares.total_marks AS totalMarks, ares.marks_awarded AS marksAwarded,
                    ares.percentage, ares.grade_label AS gradeLabel, ares.result_status AS resultStatus,
                    ares.is_released AS isReleased, ares.released_at AS releasedAt
             FROM assessment_assignment_students aas
             INNER JOIN users u ON u.id = aas.student_id AND u.school_id = aas.school_id
             LEFT JOIN assessment_attempts at1
                ON at1.school_id = aas.school_id
               AND at1.assignment_id = aas.assignment_id
               AND at1.student_id = aas.student_id
               AND at1.attempt_status <> 'VOIDED'
             LEFT JOIN assessment_results ares
                ON ares.school_id = at1.school_id AND ares.attempt_id = at1.id
             WHERE aas.school_id = ? AND aas.assignment_id = ?
             ORDER BY u.name ASC, at1.attempt_number DESC`,
            [String(schoolId), String(assignmentId)],
            executor
        );
        return rows.map((r) => ({
            ...r,
            totalMarks: r.totalMarks !== null ? Number(r.totalMarks) : null,
            marksAwarded: r.marksAwarded !== null ? Number(r.marksAwarded) : null,
            percentage: r.percentage !== null ? Number(r.percentage) : null,
            isReleased: Boolean(r.isReleased)
        }));
    },

    async releaseResultsForAssignment(schoolId, assignmentId, releasedBy, executor) {
        const res = await mutate(
            `UPDATE assessment_results ares
             INNER JOIN assessment_attempts at1 ON at1.id = ares.attempt_id AND at1.school_id = ares.school_id
             SET ares.is_released = 1,
                 ares.result_status = 'RELEASED',
                 ares.released_by = ?,
                 ares.released_at = UTC_TIMESTAMP(3)
             WHERE ares.school_id = ?
               AND at1.assignment_id = ?
               AND at1.attempt_status IN ('AUTO_GRADED', 'GRADED')
               AND ares.result_status IN ('GRADED', 'RELEASED')`,
            [String(releasedBy), String(schoolId), String(assignmentId)],
            executor
        );
        return res.affectedRows;
    },

    async listReleasedStudentUserIdsForAssignment(schoolId, assignmentId, executor = null) {
        const rows = await query(
            `SELECT DISTINCT at1.student_id AS studentId
             FROM assessment_attempts at1
             INNER JOIN assessment_results ares ON ares.attempt_id = at1.id AND ares.school_id = at1.school_id
             WHERE at1.school_id = ? AND at1.assignment_id = ? AND ares.is_released = 1`,
            [String(schoolId), String(assignmentId)],
            executor
        );
        return rows.map((r) => String(r.studentId));
    },

    async insertAuditLog(data, executor) {
        await mutate(
            `INSERT INTO assessment_audit_logs (school_id, actor_user_id, action_type, entity_type, entity_id, metadata_json)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [
                String(data.schoolId),
                data.actorUserId ? String(data.actorUserId) : null,
                data.actionType,
                data.entityType,
                String(data.entityId),
                data.metadata ? JSON.stringify(data.metadata) : null
            ],
            executor
        );
    },

    // Cross-module queries for Dashboard (Mod 01) and My Classes (Mod 02)
    async getDashboardAssessmentCounts(schoolId, teacherId) {
        const [attemptRows, assessmentRows] = await Promise.all([
            query(
                `SELECT COUNT(*) AS pendingGrading
                 FROM assessment_attempts at1
                 INNER JOIN assessment_assignments aa
                    ON aa.id = at1.assignment_id AND aa.school_id = at1.school_id
                 WHERE at1.school_id = ?
                   AND aa.teacher_id = ?
                   AND aa.assignment_status <> 'CANCELLED'
                   AND at1.attempt_status IN ('SUBMITTED', 'PENDING_MANUAL_GRADING')`,
                [String(schoolId), String(teacherId)]
            ),
            query(
                `SELECT COUNT(CASE WHEN current_draft_version_id IS NOT NULL THEN 1 END) AS draftAssessments,
                        COUNT(CASE WHEN current_published_version_id IS NOT NULL THEN 1 END) AS publishedAssessments
                 FROM assessments
                 WHERE school_id = ? AND created_by = ? AND status = 'ACTIVE'`,
                [String(schoolId), String(teacherId)]
            )
        ]);
        return {
            pendingGrading: Number(attemptRows[0]?.pendingGrading ?? 0),
            draftAssessments: Number(assessmentRows[0]?.draftAssessments ?? 0),
            publishedAssessments: Number(assessmentRows[0]?.publishedAssessments ?? 0)
        };
    },

    async listPendingGradingQueueForDashboard(schoolId, teacherId, limit = 10) {
        const rows = await query(
            `SELECT aa.id AS assignmentId, av.title AS assessmentTitle,
                    aa.class_id AS classId, c.name AS className,
                    aa.section_id AS sectionId, sec.name AS sectionName,
                    aa.subject_id AS subjectId, s.name AS subjectName,
                    COUNT(at1.id) AS pendingCount,
                    MIN(at1.submitted_at) AS oldestSubmittedAt,
                    aa.available_until AS dueDate
             FROM assessment_attempts at1
             INNER JOIN assessment_assignments aa
                ON aa.id = at1.assignment_id AND aa.school_id = at1.school_id
             INNER JOIN assessment_versions av
                ON av.id = aa.assessment_version_id AND av.school_id = aa.school_id
             INNER JOIN classes c ON c.id = aa.class_id AND c.school_id = aa.school_id
             INNER JOIN sections sec ON sec.id = aa.section_id AND sec.school_id = aa.school_id
             INNER JOIN subjects s ON s.id = aa.subject_id AND s.school_id = aa.school_id
             WHERE at1.school_id = ?
               AND aa.teacher_id = ?
               AND aa.assignment_status <> 'CANCELLED'
               AND at1.attempt_status IN ('SUBMITTED', 'PENDING_MANUAL_GRADING')
             GROUP BY aa.id, av.title, aa.class_id, c.name, aa.section_id, sec.name, aa.subject_id, s.name, aa.available_until
             ORDER BY oldestSubmittedAt ASC, aa.id ASC
             LIMIT ?`,
            [String(schoolId), String(teacherId), Number(limit)]
        );
        return rows.map((r) => ({ ...r, pendingCount: Number(r.pendingCount) }));
    },

    async getStudentAssessmentSummaryForTeacher({ schoolId, studentId, teacherId, limit = 10 }) {
        const rows = await query(
            `SELECT aa.id AS assignmentId, av.title, av.assessment_type AS assessmentType,
                    s.name AS subjectName, at1.id AS attemptId, at1.attempt_status AS attemptStatus,
                    at1.submitted_at AS submittedAt,
                    ares.total_marks AS totalMarks, ares.marks_awarded AS marksAwarded,
                    ares.percentage, ares.grade_label AS gradeLabel, ares.result_status AS resultStatus
             FROM assessment_attempts at1
             INNER JOIN assessment_assignments aa
                ON aa.id = at1.assignment_id AND aa.school_id = at1.school_id
             INNER JOIN assessment_versions av
                ON av.id = aa.assessment_version_id AND av.school_id = aa.school_id
             INNER JOIN subjects s ON s.id = aa.subject_id AND s.school_id = aa.school_id
             LEFT JOIN assessment_results ares ON ares.attempt_id = at1.id AND ares.school_id = at1.school_id
             WHERE at1.school_id = ?
               AND at1.student_id = ?
               AND aa.teacher_id = ?
               AND at1.attempt_status <> 'VOIDED'
             ORDER BY at1.submitted_at DESC, at1.id DESC
             LIMIT ?`,
            [String(schoolId), String(studentId), String(teacherId), Number(limit)]
        );
        return rows.map((r) => ({
            ...r,
            totalMarks: r.totalMarks !== null ? Number(r.totalMarks) : null,
            marksAwarded: r.marksAwarded !== null ? Number(r.marksAwarded) : null,
            percentage: r.percentage !== null ? Number(r.percentage) : null
        }));
    },

    async listAdminMonitoring({ schoolId, filters, offset, limit }) {
        const where = ["aa.school_id = ?"];
        const params = [String(schoolId)];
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
        if (filters.status && filters.status !== "ALL") {
            where.push("aa.assignment_status = ?");
            params.push(filters.status);
        }
        const whereSql = where.join(" AND ");
        const countRows = await query(`SELECT COUNT(*) AS total FROM assessment_assignments aa WHERE ${whereSql}`, params);
        const rows = await query(
            `SELECT aa.id AS assignmentId, av.title, aa.assignment_status AS assignmentStatus,
                    u.name AS teacherName, c.name AS className, sec.name AS sectionName, s.name AS subjectName,
                    aa.available_from AS availableFrom, aa.available_until AS availableUntil,
                    (SELECT COUNT(*) FROM assessment_attempts at1 WHERE at1.school_id = aa.school_id AND at1.assignment_id = aa.id AND at1.attempt_status <> 'VOIDED') AS submittedOrActiveCount,
                    (SELECT COUNT(*) FROM assessment_attempts at2 WHERE at2.school_id = aa.school_id AND at2.assignment_id = aa.id AND at2.attempt_status IN ('SUBMITTED', 'PENDING_MANUAL_GRADING')) AS pendingGradingCount
             FROM assessment_assignments aa
             INNER JOIN assessment_versions av ON av.id = aa.assessment_version_id AND av.school_id = aa.school_id
             INNER JOIN users u ON u.id = aa.teacher_id AND u.school_id = aa.school_id
             INNER JOIN classes c ON c.id = aa.class_id AND c.school_id = aa.school_id
             INNER JOIN sections sec ON sec.id = aa.section_id AND sec.school_id = aa.school_id
             INNER JOIN subjects s ON s.id = aa.subject_id AND s.school_id = aa.school_id
             WHERE ${whereSql}
             ORDER BY aa.created_at DESC
             LIMIT ? OFFSET ?`,
            [...params, limit, offset]
        );
        return { rows, total: Number(countRows[0]?.total ?? 0) };
    }
});

export const assessmentsRepository = createAssessmentsRepository();
